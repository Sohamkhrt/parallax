//! The relays connected now, each with a queue of its own so that a slow one never holds up the encoder.

use std::net::{Shutdown, TcpStream};
use std::sync::mpsc::{Receiver, SyncSender, TrySendError, sync_channel};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

/// How many frames may wait for one client: about two seconds. One that falls further behind is let go, and connects
/// again to a fresh picture.
const WAITING: usize = 70;

struct Client {
    number: u64,
    stream: TcpStream,
    queue: SyncSender<Arc<Vec<u8>>>,
    /// Whether it has had a frame that a decoder can start from.
    started: bool,
}

#[derive(Default)]
struct Inside {
    came: u64,
    /// The last client that was to be alone. Those that came before it are gone, and so are the keys they held.
    alone: u64,
    clients: Vec<Client>,
    keyframe: bool,
}

#[derive(Default)]
pub struct Clients {
    inside: Mutex<Inside>,
    came: Condvar,
}

impl Clients {
    /// Takes in a client, and answers its number and the queue of what to send it.
    pub fn join(&self, stream: TcpStream) -> (u64, Receiver<Arc<Vec<u8>>>) {
        let (queue, waiting) = sync_channel(WAITING);
        let mut inside = self.inside.lock().unwrap();
        inside.came += 1;
        let number = inside.came;
        inside.clients.push(Client { number, stream, queue, started: false });
        inside.keyframe = true;
        self.came.notify_all();
        (number, waiting)
    }

    /// Waits until somebody is there to watch.
    pub fn wait(&self) {
        let inside = self.inside.lock().unwrap();
        // The timeout lets the caller look at what else it waits for.
        let _ = self.came.wait_timeout_while(inside, Duration::from_millis(200), |inside| inside.clients.is_empty()).unwrap();
    }

    pub fn none(&self) -> bool {
        self.inside.lock().unwrap().clients.is_empty()
    }

    pub fn ask_keyframe(&self) {
        self.inside.lock().unwrap().keyframe = true;
    }

    /// Whether a frame that a decoder can start from was asked for since the last time.
    pub fn keyframe_asked(&self) -> bool {
        std::mem::take(&mut self.inside.lock().unwrap().keyframe)
    }

    /// Gives a frame to every client that can use it, and lets go of those that are gone or too far behind.
    pub fn send(&self, key: bool, frame: Vec<u8>) {
        let frame = Arc::new(frame);
        self.inside.lock().unwrap().clients.retain_mut(|client| {
            client.started |= key;
            if !client.started {
                return true;
            }
            match client.queue.try_send(frame.clone()) {
                Ok(()) => true,
                Err(TrySendError::Full(_) | TrySendError::Disconnected(_)) => {
                    let _ = client.stream.shutdown(Shutdown::Both);
                    false
                }
            }
        });
    }

    /// Lets go of every client but this one.
    pub fn only(&self, number: u64) {
        let mut inside = self.inside.lock().unwrap();
        inside.alone = number;
        inside.clients.retain(|client| {
            let stays = client.number == number;
            if !stays {
                let _ = client.stream.shutdown(Shutdown::Both);
            }
            stays
        });
    }

    /// Whether what this client held was let go already, when a later one was to be alone.
    pub fn replaced(&self, number: u64) -> bool {
        number < self.inside.lock().unwrap().alone
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    fn pair() -> (TcpStream, TcpStream) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let out = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        (listener.accept().unwrap().0, out)
    }

    #[test]
    fn a_client_starts_at_a_keyframe() {
        let clients = Clients::default();
        let (ours, _theirs) = pair();
        let (_, queue) = clients.join(ours);
        assert!(clients.keyframe_asked());
        assert!(!clients.keyframe_asked());
        clients.send(false, vec![1]);
        clients.send(true, vec![2]);
        clients.send(false, vec![3]);
        assert_eq!(queue.try_iter().map(|frame| frame[0]).collect::<Vec<_>>(), [2, 3]);
    }

    #[test]
    fn a_client_too_far_behind_is_let_go_and_the_others_stay() {
        let clients = Clients::default();
        let ((slow, _a), (quick, _b)) = (pair(), pair());
        let ((_, _slow), (_, quick)) = (clients.join(slow), clients.join(quick));
        for _ in 0..=WAITING {
            clients.send(true, vec![0]);
            quick.recv().unwrap();
        }
        assert_eq!(clients.inside.lock().unwrap().clients.len(), 1);
    }

    #[test]
    fn a_client_that_is_to_be_alone_is_the_only_one_to_stay() {
        let clients = Clients::default();
        let ((theirs, _a), (ours, _b)) = (pair(), pair());
        let (_, old) = clients.join(theirs);
        let (number, new) = clients.join(ours);
        clients.only(number);
        assert!(clients.replaced(number - 1) && !clients.replaced(number));
        clients.send(true, vec![1]);
        assert!(old.recv().is_err());
        assert_eq!(new.recv().unwrap()[0], 1);
    }
}
