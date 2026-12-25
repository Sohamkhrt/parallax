//! The X display: its pixels through shared memory, and keys and pointer through XTEST.

use std::collections::{BTreeSet, HashMap};

use anyhow::{Context, Result, bail};
use x11rb::connection::Connection;
use x11rb::protocol::shm::ConnectionExt as _;
use x11rb::protocol::xproto::{
    BUTTON_PRESS_EVENT, BUTTON_RELEASE_EVENT, ConnectionExt as _, ImageFormat, KEY_PRESS_EVENT, KEY_RELEASE_EVENT,
    MOTION_NOTIFY_EVENT, Window,
};
use x11rb::protocol::xtest::ConnectionExt as _;
use x11rb::rust_connection::RustConnection;

use crate::wire::Ask;

/// The screen's pixels, copied by the X server into memory this program shares with it.
pub struct Pixels {
    connection: RustConnection,
    root: Window,
    segment: u32,
    at: *const u8,
    pub width: u16,
    pub height: u16,
}

impl Pixels {
    pub fn open() -> Result<Self> {
        let (connection, number) = x11rb::connect(None).context("no X display")?;
        let screen = &connection.setup().roots[number];
        if screen.root_depth != 24 {
            bail!("the display has a depth of {}, and only 24 is supported", screen.root_depth);
        }
        // The encoder works on blocks of two by two pixels.
        let (width, height) = (screen.width_in_pixels & !1, screen.height_in_pixels & !1);
        let root = screen.root;
        let bytes = usize::from(width) * usize::from(height) * 4;

        // SAFETY: a new private segment of `bytes` bytes, attached for reading and never detached while `self` lives.
        // It is marked for removal once both sides have it, so that it goes away with them.
        let (id, at) = unsafe {
            let id = libc::shmget(libc::IPC_PRIVATE, bytes, libc::IPC_CREAT | 0o600);
            if id < 0 {
                return Err(std::io::Error::last_os_error()).context("shared memory for the screen");
            }
            let at = libc::shmat(id, std::ptr::null(), libc::SHM_RDONLY);
            if at as isize == -1 {
                return Err(std::io::Error::last_os_error()).context("attaching the shared memory");
            }
            (id, at.cast::<u8>())
        };
        let segment = connection.generate_id()?;
        let attached = connection.shm_attach(segment, id as u32, false)?.check();
        // SAFETY: `id` is the segment made above.
        unsafe { libc::shmctl(id, libc::IPC_RMID, std::ptr::null_mut()) };
        attached.context("the X server cannot attach the shared memory")?;
        Ok(Self { connection, root, segment, at, width, height })
    }

    /// The screen as it is now: rows of blue, green, red and an unused byte.
    pub fn now(&mut self) -> Result<&[u8]> {
        let all = u32::MAX;
        self.connection
            .shm_get_image(self.root, 0, 0, self.width, self.height, all, ImageFormat::Z_PIXMAP.into(), self.segment, 0)?
            .reply()
            .context("reading the screen")?;
        // SAFETY: the segment is this long, and the server writes to it only in the call above, which `&mut self`
        // keeps from being made while the slice lives.
        Ok(unsafe { std::slice::from_raw_parts(self.at, usize::from(self.width) * usize::from(self.height) * 4) })
    }
}

/// Keys and pointer, and what is held down now.
pub struct Input {
    connection: RustConnection,
    root: Window,
    keycodes: HashMap<u32, u8>,
    keys: BTreeSet<u8>,
    buttons: BTreeSet<u8>,
}

impl Input {
    pub fn open() -> Result<Self> {
        let (connection, number) = x11rb::connect(None).context("no X display")?;
        let root = connection.setup().roots[number].root;
        let (least, most) = (connection.setup().min_keycode, connection.setup().max_keycode);
        let mapping = connection.get_keyboard_mapping(least, most - least + 1)?.reply()?;
        let mut keycodes = HashMap::new();
        for (codes, keycode) in mapping.keysyms.chunks(usize::from(mapping.keysyms_per_keycode)).zip(least..=most) {
            // Only what a key gives without a modifier: the browser sends Shift as a key of its own.
            if let Some(&keysym) = codes.first().filter(|&&keysym| keysym != 0) {
                keycodes.entry(keysym).or_insert(keycode);
            }
        }
        Ok(Self { connection, root, keycodes, keys: BTreeSet::new(), buttons: BTreeSet::new() })
    }

    pub fn take(&mut self, ask: Ask) -> Result<()> {
        match ask {
            Ask::Key { down, keysym } => {
                if let Some(&keycode) = self.keycodes.get(&keysym) {
                    // A repeat from the browser is dropped: the X server makes its own.
                    if if down { self.keys.insert(keycode) } else { self.keys.remove(&keycode) } {
                        self.fake(if down { KEY_PRESS_EVENT } else { KEY_RELEASE_EVENT }, keycode, 0, 0)?;
                    }
                }
            }
            Ask::Button { down, button } if (1..=7).contains(&button) => {
                if if down { self.buttons.insert(button) } else { self.buttons.remove(&button) } {
                    self.fake(if down { BUTTON_PRESS_EVENT } else { BUTTON_RELEASE_EVENT }, button, 0, 0)?;
                }
            }
            Ask::Button { .. } => {}
            Ask::Pointer { x, y } => self.fake(MOTION_NOTIFY_EVENT, 0, x as i16, y as i16)?,
            Ask::Release => {
                for keycode in std::mem::take(&mut self.keys) {
                    self.fake(KEY_RELEASE_EVENT, keycode, 0, 0)?;
                }
                for button in std::mem::take(&mut self.buttons) {
                    self.fake(BUTTON_RELEASE_EVENT, button, 0, 0)?;
                }
            }
            Ask::Keyframe | Ask::Alone => {}
        }
        self.connection.flush()?;
        Ok(())
    }

    fn fake(&self, kind: u8, detail: u8, x: i16, y: i16) -> Result<()> {
        self.connection.xtest_fake_input(kind, detail, x11rb::CURRENT_TIME, self.root, x, y, 0)?;
        Ok(())
    }
}
