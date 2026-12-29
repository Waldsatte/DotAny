//! What can be recorded now and how loud each is, told to the page some thirty times a second for the strings it draws.
//! A program's loudness and the computer's are read from the system's own meters; the microphone has to be opened to be
//! heard, so it is open only while the page asks for it.

use crate::stream::{Stream, Want, tone, tone_pc};
use crate::{system, tones, wav};
use base64::Engine;
use serde::Serialize;
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Program {
    pub id: String,
    pub name: String,
    /// Its icon, a PNG in a data: address.
    pub icon: Option<String>,
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct News {
    /// The programs, when they have changed.
    pub programs: Option<Vec<Program>>,
    /// For every hundredth of a second since the last time, how loud (0 to 1000) the left and right were of the computer,
    /// the microphone, and each program in turn.
    pub levels: Vec<Vec<u16>>,
}

#[derive(Clone, Default, PartialEq)]
struct Wish {
    on: bool,
    /// The microphone to listen to, if any: the system's default one when it has no id.
    mic: Option<Option<String>>,
    gone: bool,
}

/// Looks and listens until it is dropped.
pub struct Watch(Arc<(Mutex<Wish>, Condvar)>);

impl Watch {
    pub fn start(mut tell: Box<dyn FnMut(News) + Send>) -> Watch {
        let shared: Arc<(Mutex<Wish>, Condvar)> = Default::default();
        let theirs = shared.clone();
        let _ = std::thread::Builder::new().name("recorder-watch".into()).spawn(move || run(&theirs, &mut *tell));
        Watch(shared)
    }

    pub fn set(&self, on: bool, mic: Option<Option<String>>) {
        let mut w = self.0.0.lock().unwrap();
        (w.on, w.mic) = (on, mic);
        self.0.1.notify_all();
    }
}

impl Drop for Watch {
    fn drop(&mut self) {
        self.0.0.lock().unwrap().gone = true;
        self.0.1.notify_all();
    }
}

const RATE: u32 = 48000;

fn run(shared: &(Mutex<Wish>, Condvar), tell: &mut dyn FnMut(News)) {
    let mut ears = system::Ears::new();
    let mut mic: Option<(Option<String>, Stream)> = None;
    let mut tried: Option<Instant> = None;
    let mut looked: Option<Instant> = None;
    let mut since = Instant::now();
    let (mut hops, mut sent) = (0u64, Instant::now());
    let mut levels: Vec<Vec<u16>> = Vec::new();
    let mut programs = 0;
    loop {
        let wish = {
            let mut w = shared.0.lock().unwrap();
            if !w.on && !w.gone {
                // nobody is looking: nothing is open and nothing runs
                mic = None;
                while !w.on && !w.gone {
                    w = shared.1.wait(w).unwrap();
                }
                (since, hops, looked) = (Instant::now(), 0, None);
                levels.clear();
            }
            w.clone()
        };
        if wish.gone {
            return;
        }
        if mic.as_ref().map(|(id, _)| id) != wish.mic.as_ref() {
            mic = None;
            tried = None;
        }
        if let Some(id) = &wish.mic {
            // one that can't be opened, or went, is tried again now and then
            if mic.as_ref().is_some_and(|(_, s)| s.dead()) {
                mic = None;
            }
            if mic.is_none() && tried.is_none_or(|t| t.elapsed() > Duration::from_secs(2)) {
                let rate = if tones() { RATE } else { system::rate(id.as_deref()) };
                mic = Some((id.clone(), Stream::open(Want::Mic(id.clone()), rate, Arc::new(AtomicBool::new(false)))));
                tried = Some(Instant::now());
            }
        }
        let mut news = None;
        if looked.is_none_or(|t| t.elapsed() > Duration::from_secs(1)) {
            let first = looked.is_none();
            looked = Some(Instant::now());
            if (!tones() && ears.look()) || first {
                let list = list(&ears);
                programs = list.len();
                // levels already measured are of the programs as they were
                levels.clear();
                news = Some(list);
            }
        }
        // the loudest the microphone has been since the last hop
        let mut heard = 0f32;
        if let Some((_, s)) = &mut mic {
            while let Ok(f) = s.rx.pop() {
                heard = heard.max(f[0].abs());
            }
        }
        let due = (since.elapsed().as_secs_f64() * wav::HOPS as f64) as u64;
        if due > hops {
            let n = (due - hops).min(wav::HOPS) as usize;
            hops = due;
            let mut row = vec![[0f32; 2]; 2 + programs];
            if tones() {
                let at = |f: &dyn Fn(u64) -> [f32; 2]| {
                    let from = due * (RATE as u64) / wav::HOPS;
                    (from..from + 480).map(f).fold([0f32; 2], |a, b| [a[0].max(b[0].abs()), a[1].max(b[1].abs())])
                };
                row.iter_mut().for_each(|r| *r = at(&|n| tone_pc(n, RATE)));
                row[1] = if wish.mic.is_some() { at(&|n| [tone(n, RATE); 2]) } else { [0.0; 2] };
            } else {
                row[0] = ears.computer();
                row[1] = [heard; 2];
                (0..programs).for_each(|i| row[2 + i] = ears.program(i));
            }
            levels.resize(row.len(), Vec::new());
            for (l, r) in levels.iter_mut().zip(&row) {
                for _ in 0..n {
                    l.extend(r.map(|v| (v.clamp(0.0, 1.0) * 1000.0).round() as u16));
                }
            }
        }
        if news.is_some() || sent.elapsed() >= Duration::from_millis(30) {
            tell(News { programs: news, levels: std::mem::take(&mut levels) });
            sent = Instant::now();
        }
        std::thread::sleep(Duration::from_millis(8));
    }
}

fn list(ears: &system::Ears) -> Vec<Program> {
    if tones() {
        return ["One", "Two"].map(|n| Program { id: format!("tone:{n}"), name: n.into(), icon: None }).to_vec();
    }
    ears.programs().into_iter().map(|(id, _)| program(&id)).collect()
}

/// A program's name and icon, from its file; each file is read once.
pub fn program(id: &str) -> Program {
    static KNOWN: OnceLock<Mutex<HashMap<String, Program>>> = OnceLock::new();
    let known = KNOWN.get_or_init(Default::default);
    if let Some(p) = known.lock().unwrap().get(id) {
        return p.clone();
    }
    let path = Path::new(id);
    let p = Program { id: id.into(), name: system::name_of(path), icon: system::icon_of(path).and_then(data_url) };
    known.lock().unwrap().insert(id.into(), p.clone());
    p
}

fn data_url((w, h, px): (u32, u32, Vec<u8>)) -> Option<String> {
    let mut out = Vec::new();
    let mut e = png::Encoder::new(&mut out, w, h);
    e.set_color(png::ColorType::Rgba);
    e.set_depth(png::BitDepth::Eight);
    e.write_header().ok()?.write_image_data(&px).ok()?;
    Some("data:image/png;base64,".to_string() + &base64::engine::general_purpose::STANDARD.encode(out))
}
