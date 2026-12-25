//! What the screen program and the relay say to each other over one TCP connection.
//!
//! Every message is `length: u32 (big endian) | kind: u8 | body`, where the length counts the kind and the body.

use std::io::{self, Read, Write};

/// Longest message a relay may send. Input messages are a few bytes, so anything larger is a confused peer.
const LONGEST_IN: usize = 64;

pub const HELLO: u8 = 1;
pub const VIDEO: u8 = 2;

/// Something the relay asks for.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Ask {
    /// A key by its X keysym, pressed or let go.
    Key { down: bool, keysym: u32 },
    /// The pointer, in pixels of the screen.
    Pointer { x: u16, y: u16 },
    /// A mouse button by its X number, pressed or let go.
    Button { down: bool, button: u8 },
    /// The next frame must be one that a decoder can start from.
    Keyframe,
    /// Let go of everything that is held.
    Release,
    /// Let go of every other client. The first a copy of the machine is asked: the others are those it was copied with.
    Alone,
}

/// Reads one ask; `None` when the peer closed the connection between messages.
pub fn read_ask(from: &mut impl Read) -> io::Result<Option<Ask>> {
    let mut length = [0; 4];
    match from.read(&mut length[..1])? {
        0 => return Ok(None),
        _ => from.read_exact(&mut length[1..])?,
    }
    let length = u32::from_be_bytes(length) as usize;
    if length == 0 || length > LONGEST_IN {
        return Err(io::Error::new(io::ErrorKind::InvalidData, format!("a message of {length} bytes")));
    }
    let mut message = [0; LONGEST_IN];
    from.read_exact(&mut message[..length])?;
    match message[..length] {
        [16, down, a, b, c, d] => Ok(Some(Ask::Key { down: down != 0, keysym: u32::from_be_bytes([a, b, c, d]) })),
        [17, a, b, c, d] => Ok(Some(Ask::Pointer { x: u16::from_be_bytes([a, b]), y: u16::from_be_bytes([c, d]) })),
        [18, down, button] => Ok(Some(Ask::Button { down: down != 0, button })),
        [19] => Ok(Some(Ask::Keyframe)),
        [20] => Ok(Some(Ask::Release)),
        [21] => Ok(Some(Ask::Alone)),
        _ => Err(io::Error::new(io::ErrorKind::InvalidData, format!("an unknown message of kind {}", message[0]))),
    }
}

/// One whole message, ready to be sent to any number of clients.
pub fn message(kind: u8, parts: &[&[u8]]) -> Vec<u8> {
    let length = 1 + parts.iter().map(|part| part.len()).sum::<usize>();
    let mut whole = Vec::with_capacity(4 + length);
    whole.extend_from_slice(&(length as u32).to_be_bytes());
    whole.push(kind);
    parts.iter().for_each(|part| whole.extend_from_slice(part));
    whole
}

/// A frame of video: whether a decoder can start from it, its time in microseconds, and its Annex B bytes.
pub fn video(key: bool, micros: u64, bytes: &[u8]) -> Vec<u8> {
    message(VIDEO, &[&[u8::from(key)], &micros.to_be_bytes(), bytes])
}

pub fn send(to: &mut impl Write, whole: &[u8]) -> io::Result<()> {
    to.write_all(whole)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asked(kind: u8, body: &[u8]) -> io::Result<Option<Ask>> {
        read_ask(&mut message(kind, &[body]).as_slice())
    }

    #[test]
    fn every_ask_is_read_back() {
        assert_eq!(asked(16, &[1, 0, 0, 0xff, 0x53]).unwrap(), Some(Ask::Key { down: true, keysym: 0xff53 }));
        assert_eq!(asked(17, &[1, 0, 0, 200]).unwrap(), Some(Ask::Pointer { x: 256, y: 200 }));
        assert_eq!(asked(18, &[0, 3]).unwrap(), Some(Ask::Button { down: false, button: 3 }));
        assert_eq!(asked(19, &[]).unwrap(), Some(Ask::Keyframe));
        assert_eq!(asked(20, &[]).unwrap(), Some(Ask::Release));
        assert_eq!(asked(21, &[]).unwrap(), Some(Ask::Alone));
    }

    #[test]
    fn a_closed_connection_is_told_from_a_cut_message() {
        assert_eq!(read_ask(&mut [].as_slice()).unwrap(), None);
        assert_eq!(read_ask(&mut [0, 0].as_slice()).unwrap_err().kind(), io::ErrorKind::UnexpectedEof);
    }

    #[test]
    fn what_is_not_an_ask_is_refused() {
        assert!(asked(99, &[]).is_err());
        assert!(asked(16, &[1]).is_err());
        assert!(read_ask(&mut [0xff, 0xff, 0xff, 0xff, 1].as_slice()).is_err());
        assert!(read_ask(&mut [0, 0, 0, 0].as_slice()).is_err());
    }

    #[test]
    fn video_carries_its_key_mark_and_time() {
        let whole = video(true, 7, b"abc");
        assert_eq!(whole, [0, 0, 0, 13, VIDEO, 1, 0, 0, 0, 0, 0, 0, 0, 7, b'a', b'b', b'c']);
    }
}
