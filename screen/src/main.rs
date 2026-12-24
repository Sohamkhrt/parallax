//! Runs inside every machine: sends its screen as H.264 to whoever connects, and takes their keys and pointer.
//!
//! It is copied with the machine it runs in, encoder and all. A copy is told so with SIGUSR1: it lets go of the
//! connections and the keys it was copied with, and its next picture is one that a new viewer can start from.

mod clients;
mod display;
mod wire;

use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use openh264::encoder::{BitRate, Complexity, Encoder, EncoderConfig, FrameRate, RateControlMode, UsageType};
use openh264::formats::{BgraSliceU8, YUVBuffer};
use openh264::{OpenH264API, Timestamp};

use clients::Clients;
use display::{Input, Pixels};
use wire::Ask;

/// Set by SIGUSR1: this machine has just started as a copy of another.
static COPIED: AtomicBool = AtomicBool::new(false);

extern "C" fn copied(_: libc::c_int) {
    COPIED.store(true, Ordering::Relaxed);
}

fn setting<T: std::str::FromStr>(name: &str, otherwise: T) -> Result<T> {
    match std::env::var(name) {
        Ok(value) => value.parse().map_err(|_| anyhow::anyhow!("{name} cannot be {value:?}")),
        Err(_) => Ok(otherwise),
    }
}

fn main() -> Result<()> {
    let listen: String = setting("SCREEN_LISTEN", "0.0.0.0:7000".into())?;
    let rate: u32 = setting("SCREEN_FPS", 35)?;
    let bits: u32 = setting("SCREEN_BITRATE", 2_500_000)?;
    anyhow::ensure!((1..=120).contains(&rate), "SCREEN_FPS is from 1 to 120");

    let handler: extern "C" fn(libc::c_int) = copied;
    // SAFETY: the handler only stores to an atomic.
    unsafe { libc::signal(libc::SIGUSR1, handler as libc::sighandler_t) };

    let mut pixels = Pixels::open()?;
    let input = Arc::new(Mutex::new(Input::open()?));
    let clients = Arc::new(Clients::default());

    let hello = serde_json::json!({ "width": pixels.width, "height": pixels.height, "fps": rate }).to_string();
    let hello = wire::message(wire::HELLO, &[hello.as_bytes()]);
    let listener = TcpListener::bind(&listen).with_context(|| format!("listening on {listen}"))?;
    eprintln!("screen: {}x{} at {rate} frames a second on {listen}", pixels.width, pixels.height);
    std::thread::spawn({
        let (input, clients) = (input.clone(), clients.clone());
        move || {
            for stream in listener.incoming() {
                if let Err(error) = stream.map_err(Into::into).and_then(|stream| serve(stream, &hello, &input, &clients)) {
                    eprintln!("screen: a client was not taken in: {error:#}");
                }
            }
        }
    });

    let config = EncoderConfig::new()
        .usage_type(UsageType::CameraVideoRealTime)
        .rate_control_mode(RateControlMode::Bitrate)
        .bitrate(BitRate::from_bps(bits))
        .max_frame_rate(FrameRate::from_hz(rate as f32))
        .complexity(Complexity::Low)
        .skip_frames(false)
        .scene_change_detect(false)
        .num_threads(1);
    let mut encoder = Encoder::with_api_config(OpenH264API::from_source(), config)?;
    let size = (usize::from(pixels.width), usize::from(pixels.height));
    let mut picture = YUVBuffer::new(size.0, size.1);
    let mut before = Vec::new();
    let mut bytes = Vec::new();
    let every = Duration::from_secs(1) / rate;
    let start = Instant::now();
    let mut next = start;

    loop {
        if COPIED.swap(false, Ordering::Relaxed) {
            clients.drop_all();
            input.lock().unwrap().take(Ask::Release)?;
            clients.ask_keyframe();
        }
        if clients.none() {
            clients.wait();
            next = Instant::now();
            continue;
        }
        let key = clients.keyframe_asked();
        let now = pixels.now()?;
        // A screen that stands still costs neither encoding nor network.
        if key || now != before {
            before.clear();
            before.extend_from_slice(now);
            picture.read_bgra8(BgraSliceU8::new(now, size));
            if key {
                encoder.force_intra_frame();
            }
            let at = start.elapsed();
            bytes.clear();
            encoder.encode_at(&picture, Timestamp::from_millis(at.as_millis() as u64))?.write_vec(&mut bytes);
            if !bytes.is_empty() {
                clients.send(key, wire::video(key, at.as_micros() as u64, &bytes));
            } else if key {
                clients.ask_keyframe();
            }
        }
        // Late frames are not made up for: the next one is a whole step from now.
        next += every;
        match next.checked_duration_since(Instant::now()) {
            Some(rest) => std::thread::sleep(rest),
            None => next = Instant::now(),
        }
    }
}

/// Takes in one client: a thread that sends it what is queued, and one that reads what it asks.
fn serve(stream: TcpStream, hello: &[u8], input: &Arc<Mutex<Input>>, clients: &Arc<Clients>) -> Result<()> {
    stream.set_nodelay(true)?;
    let (mut reads, mut writes) = (stream.try_clone()?, stream.try_clone()?);
    // A client that takes nothing in this long is gone. Without it a copy would wait on connections that were never its.
    writes.set_write_timeout(Some(Duration::from_secs(5)))?;
    wire::send(&mut writes, hello)?;
    let queue = clients.join(stream);
    std::thread::spawn(move || {
        while let Ok(frame) = queue.recv() {
            if wire::send(&mut writes, &frame).is_err() {
                let _ = writes.shutdown(std::net::Shutdown::Both);
                return;
            }
        }
    });
    let (input, clients) = (input.clone(), clients.clone());
    std::thread::spawn(move || {
        loop {
            match wire::read_ask(&mut reads) {
                Ok(Some(Ask::Keyframe)) => clients.ask_keyframe(),
                Ok(Some(ask)) => {
                    if let Err(error) = input.lock().unwrap().take(ask) {
                        eprintln!("screen: input failed: {error:#}");
                    }
                }
                Ok(None) => break,
                Err(error) => {
                    eprintln!("screen: a client is let go: {error}");
                    break;
                }
            }
        }
        // Nobody is left holding a key on behalf of a client that went away.
        let _ = input.lock().unwrap().take(Ask::Release);
        let _ = reads.shutdown(std::net::Shutdown::Both);
    });
    Ok(())
}
