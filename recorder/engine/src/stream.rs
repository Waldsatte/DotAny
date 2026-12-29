//! One source's sound, arriving: a thread of its own opens it and puts what it hears into a ring, which the mixing
//! thread empties. Opening answers at once; `Stream::wait` says whether it worked.

use crate::{Frame, system};
use rtrb::{Consumer, Producer, RingBuffer};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU8, AtomicU64, Ordering};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

/// What to listen to.
#[derive(Clone, Debug, PartialEq)]
pub enum Want {
    /// A microphone by its id, or the system's default one.
    Mic(Option<String>),
    /// Everything the computer plays.
    Computer,
    /// A program, by its process, with every process it started.
    Program(u32),
}

/// Shared between a source's thread and the one reading it.
#[derive(Default)]
pub struct State {
    pub stop: AtomicBool,
    /// 0 while opening, 1 once sound can arrive, 2 when it couldn't be opened.
    ready: AtomicU8,
    /// It was open and has gone (a microphone pulled out).
    pub lost: AtomicBool,
    /// Frames that arrived while the ring was full: the disk fell more than two seconds behind. Counted, not hidden.
    pub dropped: AtomicU64,
}

impl State {
    pub fn opened(&self, ok: bool) {
        self.ready.store(if ok { 1 } else { 2 }, Ordering::Release);
    }
    pub fn stopping(&self) -> bool {
        self.stop.load(Ordering::Acquire)
    }
}

/// The writing end of the ring, for a source's thread: nothing goes in while the recording is paused.
pub struct Mouth {
    tx: Producer<Frame>,
    pub state: Arc<State>,
    paused: Arc<AtomicBool>,
}

impl Mouth {
    pub fn paused(&self) -> bool {
        self.paused.load(Ordering::Acquire)
    }
    pub fn push(&mut self, f: Frame) {
        if self.tx.push(f).is_err() {
            self.state.dropped.fetch_add(1, Ordering::Relaxed);
        }
    }
}

pub struct Stream {
    pub rx: Consumer<Frame>,
    pub state: Arc<State>,
    thread: Option<JoinHandle<()>>,
}

impl Stream {
    pub fn open(want: Want, rate: u32, paused: Arc<AtomicBool>) -> Stream {
        // two seconds of room between the source and the disk
        let (tx, rx) = RingBuffer::<Frame>::new(rate as usize * 2);
        let state = Arc::new(State::default());
        let mouth = Mouth { tx, state: state.clone(), paused };
        let run = move || {
            if crate::tones() { tone_run(&want, rate, mouth) } else { system::listen(&want, rate, mouth) }
        };
        let thread = std::thread::Builder::new().name("recorder-source".into()).spawn(run).ok();
        if thread.is_none() {
            state.opened(false);
        }
        Stream { rx, state, thread }
    }

    /// Whether it opened; waits for the answer, ten seconds at most.
    pub fn wait(&self) -> bool {
        let from = Instant::now();
        loop {
            match self.state.ready.load(Ordering::Acquire) {
                0 if from.elapsed() < Duration::from_secs(10) => std::thread::sleep(Duration::from_millis(2)),
                r => return r == 1,
            }
        }
    }

    /// Opening it failed, or it has gone since.
    pub fn dead(&self) -> bool {
        self.state.ready.load(Ordering::Acquire) == 2 || self.state.lost.load(Ordering::Acquire)
    }
}

impl Drop for Stream {
    fn drop(&mut self) {
        self.state.stop.store(true, Ordering::Release);
        // its thread sees that within a tenth of a second and closes the device; nothing here waits for it
        drop(self.thread.take());
    }
}

/// The microphone's test tone: 440 Hz under a slow swell, made from the frame number alone.
pub fn tone(n: u64, rate: u32) -> f32 {
    let t = n as f64 / rate as f64;
    let swell = 0.25 + 0.6 * (std::f64::consts::PI * 0.7 * t).sin().abs();
    (0.5 * swell * (2.0 * std::f64::consts::PI * 440.0 * t).sin()) as f32
}

/// The computer's: 330 Hz on the left, 550 Hz on the right.
pub fn tone_pc(n: u64, rate: u32) -> Frame {
    let s = |hz: f64| (0.3 * (2.0 * std::f64::consts::PI * hz * n as f64 / rate as f64).sin()) as f32;
    [s(330.0), s(550.0)]
}

/// A tone at a real source's pace: it doesn't wait for the disk, and stands still while paused.
fn tone_run(want: &Want, rate: u32, mut to: Mouth) {
    let mic = matches!(want, Want::Mic(_));
    to.state.opened(true);
    let (from, mut still, mut since, mut at) = (Instant::now(), Duration::ZERO, None::<Instant>, 0u64);
    while !to.state.stopping() {
        match (to.paused(), since) {
            (true, None) => since = Some(Instant::now()),
            (false, Some(s)) => {
                still += s.elapsed();
                since = None;
            }
            _ => {}
        }
        if since.is_none() {
            let due = ((from.elapsed() - still).as_secs_f64() * rate as f64) as u64;
            while at < due {
                let f = if mic { [tone(at, rate); 2] } else { tone_pc(at, rate) };
                to.push(f);
                at += 1;
            }
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}
