//! Several sources brought to one clock and added up. Every device counts time by its own crystal, and two of them drift
//! apart by a word an hour. One source leads: its samples go into the take untouched, one for one. The others follow it a
//! few hundredths of a second behind, read a hair faster or slower so that they stay there. While no source gives
//! anything (a program that has gone quiet), the computer's clock counts silence.

use crate::Frame;
use std::collections::VecDeque;
use std::time::Duration;

/// How far a following source stays behind, in seconds: room for the unevenness its packets arrive with.
const BEHIND: f64 = 0.04;
/// A source that gave nothing for this long isn't waited for.
const QUIET: Duration = Duration::from_millis(50);
/// Lighting a source or putting it out takes this long, in seconds, so that it doesn't click.
const FADE: f32 = 0.02;

/// One moment of the take: everything together, the computer's part of it and the microphone's.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Moment {
    pub all: Frame,
    pub computer: Frame,
    pub mic: f32,
}

pub struct Voice {
    pub mic: bool,
    waiting: VecDeque<Frame>,
    /// How far between two frames a following voice is read.
    part: f64,
    /// A following voice starts once it has enough behind it.
    going: bool,
    /// Frames a leading voice keeps back: what it was behind when it began to lead.
    keep: usize,
    gain: f32,
    lit: bool,
    heard: Duration,
}

impl Voice {
    /// `gain`: 1 for a voice there from the take's first moment, 0 for one that comes in later and swells.
    pub fn new(mic: bool, gain: f32, now: Duration) -> Voice {
        let waiting = VecDeque::new();
        Voice { mic, waiting, part: 0.0, going: false, keep: 0, gain, lit: true, heard: now }
    }
    pub fn give(&mut self, f: Frame) {
        self.waiting.push_back(f);
    }
    pub fn light(&mut self, on: bool) {
        self.lit = on;
    }
    /// Put out, and faded to nothing.
    pub fn over(&self) -> bool {
        !self.lit && self.gain <= 0.0
    }

    /// The next frame of a following voice, read `pace` frames on; silence when there is none.
    fn follow(&mut self, pace: f64) -> Frame {
        if !self.going {
            return [0.0; 2];
        }
        // between two frames, along the curve through the two before and the two after
        let at = |i: usize| self.waiting.get(i).copied();
        let f = match (at(0), at(1)) {
            (None, _) => {
                self.going = false;
                self.part = 0.0;
                return [0.0; 2];
            }
            (Some(a), _) if self.part == 0.0 => a,
            (Some(a), b) => {
                let b = b.unwrap_or(a);
                let c = at(2).unwrap_or(b);
                let t = self.part as f32;
                // the frame before is gone; the line through the next two stands in for it
                [0, 1].map(|s| {
                    let p = 2.0 * a[s] - b[s];
                    let (m0, m1) = ((b[s] - p) / 2.0, (c[s] - a[s]) / 2.0);
                    let (t2, t3) = (t * t, t * t * t);
                    a[s] * (2.0 * t3 - 3.0 * t2 + 1.0)
                        + m0 * (t3 - 2.0 * t2 + t)
                        + b[s] * (3.0 * t2 - 2.0 * t3)
                        + m1 * (t3 - t2)
                })
            }
        };
        self.part += pace;
        while self.part >= 1.0 {
            self.waiting.pop_front();
            self.part -= 1.0;
        }
        f
    }

    fn swell(&mut self, step: f32) -> f32 {
        self.gain = if self.lit { (self.gain + step).min(1.0) } else { (self.gain - step).max(0.0) };
        self.gain
    }
}

pub struct Mixer {
    rate: f64,
    behind: usize,
    lead: Option<u64>,
    /// Up to when the computer's clock has counted silence, while it does.
    counted: Option<Duration>,
}

impl Mixer {
    pub fn new(rate: u32) -> Mixer {
        Mixer { rate: rate as f64, behind: (rate as f64 * BEHIND) as usize, lead: None, counted: None }
    }

    /// Everything begins together: what the first sources heard while the last was still being opened goes.
    pub fn align(&self, voices: &mut [(u64, Voice)]) {
        if voices.len() > 1 {
            for (_, v) in voices {
                let much = v.waiting.len().saturating_sub(self.behind);
                v.waiting.drain(..much);
            }
        }
    }

    /// Time stood still until `now` (the recording was paused): nobody was quiet meanwhile.
    pub fn still(&mut self, voices: &mut [(u64, Voice)], now: Duration) {
        voices.iter_mut().for_each(|(_, v)| v.heard = now);
        if self.counted.is_some() {
            self.counted = Some(now);
        }
    }

    /// Adds up what has come since the last time into `out`. `came` says which voices were given something new.
    pub fn mix(&mut self, voices: &mut [(u64, Voice)], came: &[u64], now: Duration, out: &mut Vec<Moment>) {
        for (id, v) in voices.iter_mut() {
            if came.contains(id) {
                v.heard = now;
            }
        }
        let flows = |v: &Voice| now.saturating_sub(v.heard) < QUIET;
        // the leader stays while it gives sound; then the microphone leads if it is there, as it never goes quiet
        let leads = self.lead.is_some_and(|l| voices.iter().any(|(id, v)| *id == l && flows(v)));
        if !leads {
            let mut next: Vec<_> = voices.iter_mut().filter(|(_, v)| flows(v)).collect();
            next.sort_by_key(|(_, v)| !v.mic);
            match next.into_iter().next() {
                Some((id, v)) => {
                    // from the first moment a leader keeps nothing back; one that followed stays where it was
                    v.keep = if self.lead.is_none() && self.counted.is_none() {
                        0
                    } else {
                        v.waiting.len().min(self.behind)
                    };
                    v.part = 0.0;
                    v.going = false;
                    self.lead = Some(*id);
                }
                None => {
                    self.lead = None;
                    self.counted.get_or_insert(now);
                }
            }
        }
        let n = match self.lead {
            Some(l) => {
                self.counted = None;
                voices.iter().find(|(id, _)| *id == l).map_or(0, |(_, v)| v.waiting.len().saturating_sub(v.keep))
            }
            None => {
                let from = self.counted.unwrap_or(now);
                let n = (now.saturating_sub(from).as_secs_f64() * self.rate) as usize;
                self.counted = Some(from + Duration::from_secs_f64(n as f64 / self.rate));
                n
            }
        };
        if n == 0 {
            return;
        }
        let start = out.len();
        out.resize(start + n, Moment::default());
        let step = 1.0 / (FADE * self.rate as f32);
        let several = voices.len() > 1;
        for (id, v) in voices.iter_mut() {
            let leads = self.lead == Some(*id);
            let mut pace = 1.0;
            if !leads {
                // far behind (the disk stood still, or another led for a while): straight to where it should be
                if v.waiting.len() > n + self.behind * 5 {
                    let much = v.waiting.len() - n - self.behind;
                    v.waiting.drain(..much);
                }
                // it begins once it has enough, or has nothing more to come
                v.going = v.going || v.waiting.len() >= n + self.behind || (!v.waiting.is_empty() && !flows(v));
                let off = (v.waiting.len() as f64 - (n + self.behind) as f64) / self.rate;
                if off.abs() > BEHIND / 2.0 && flows(v) {
                    pace += (off * 0.05).clamp(-0.003, 0.003);
                }
            }
            for m in &mut out[start..] {
                let f = if leads { v.waiting.pop_front().unwrap_or_default() } else { v.follow(pace) };
                let g = v.swell(step);
                if v.mic {
                    m.mic += (f[0] + f[1]) / 2.0 * g;
                } else {
                    m.computer = [m.computer[0] + f[0] * g, m.computer[1] + f[1] * g];
                }
            }
        }
        for m in &mut out[start..] {
            m.all = m.computer.map(|c| c + m.mic);
            // one sound is kept as it is; several together can be more than a file holds, and are bent, not cut
            if several {
                m.all = m.all.map(bend);
                m.computer = m.computer.map(bend);
            }
        }
    }
}

/// The top tenth of the room taken by whatever is over it, smoothly.
fn bend(x: f32) -> f32 {
    const KNEE: f32 = 0.9;
    let a = x.abs();
    if a <= KNEE { x } else { (KNEE + (1.0 - KNEE) * ((a - KNEE) / (1.0 - KNEE)).tanh()).copysign(x) }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: u32 = 48000;
    fn ms(n: u64) -> Duration {
        Duration::from_millis(n)
    }
    fn wave(n: u64, hz: f64) -> f32 {
        (0.3 * (2.0 * std::f64::consts::PI * hz * n as f64 / RATE as f64).sin()) as f32
    }

    #[test]
    fn one_source_goes_in_untouched() {
        let mut m = Mixer::new(RATE);
        let mut voices = vec![(1, Voice::new(true, 1.0, ms(0)))];
        let mut out = Vec::new();
        for t in 0..100u64 {
            (t * 480..(t + 1) * 480).for_each(|n| voices[0].1.give([wave(n, 440.0); 2]));
            m.mix(&mut voices, &[1], ms(t * 10), &mut out);
        }
        assert_eq!(out.len(), 48000);
        assert!(out.iter().enumerate().all(|(n, x)| x.all == [wave(n as u64, 440.0); 2] && x.computer == [0.0; 2]));
    }

    #[test]
    fn a_source_with_another_clock_keeps_up() {
        // the computer's clock is a thousandth fast: over two minutes it would run 0.12 s ahead
        let mut m = Mixer::new(RATE);
        let mut voices = vec![(1, Voice::new(true, 1.0, ms(0))), (2, Voice::new(false, 1.0, ms(0)))];
        let (mut out, mut given, mut most, mut least) = (Vec::new(), 0u64, 0, usize::MAX);
        for t in 0..12_000u64 {
            (0..480).for_each(|_| voices[0].1.give([0.0; 2]));
            let due = ((t + 1) as f64 * 480.0 * 1.001) as u64;
            (given..due).for_each(|n| voices[1].1.give([wave(n, 100.0); 2]));
            given = due;
            out.clear();
            m.mix(&mut voices, &[1, 2], ms(t * 10), &mut out);
            assert_eq!(out.len(), 480, "the microphone's own pace");
            if t > 100 {
                most = most.max(voices[1].1.waiting.len());
                least = least.min(voices[1].1.waiting.len());
                // never a hole or a jump: 100 Hz at 0.3 moves 0.004 a frame at most
                let jump = out.windows(2).map(|w| (w[1].computer[0] - w[0].computer[0]).abs()).fold(0f32, f32::max);
                assert!(jump < 0.0045, "{jump} at {t}");
            }
        }
        assert!(least > 480 && most < 48000 / 10, "stays behind by a little: {least} to {most}");
    }

    #[test]
    fn a_quiet_program_leaves_silence_of_the_right_length() {
        let mut m = Mixer::new(RATE);
        let mut voices = vec![(1, Voice::new(false, 1.0, ms(0)))];
        let mut out = Vec::new();
        // half a second of sound, a second of nothing at all, half a second of sound
        for t in 0..200u64 {
            let on = !(50..150).contains(&t);
            if on {
                (0..480).for_each(|_| voices[0].1.give([0.5; 2]));
            }
            m.mix(&mut voices, if on { &[1] } else { &[] }, ms(t * 10), &mut out);
        }
        let seconds = out.len() as f64 / RATE as f64;
        assert!((seconds - 2.0).abs() < 0.07, "{seconds}");
        assert_eq!(out[24000 + 24000].all, [0.0; 2]);
        assert_eq!(out.last().unwrap().all, [0.5; 2]);
    }

    #[test]
    fn a_source_put_out_fades_and_the_other_takes_the_lead() {
        let mut m = Mixer::new(RATE);
        let mut voices = vec![(1, Voice::new(true, 1.0, ms(0))), (2, Voice::new(false, 1.0, ms(0)))];
        let mut out = Vec::new();
        for t in 0..100u64 {
            for (_, v) in &mut voices {
                (0..480).for_each(|_| v.give([0.25; 2]));
            }
            if t == 50 {
                voices[0].1.light(false);
            }
            let came: Vec<u64> = voices.iter().map(|(id, _)| *id).collect();
            m.mix(&mut voices, &came, ms(t * 10), &mut out);
            voices.retain(|(_, v)| !v.over());
        }
        assert_eq!(voices.len(), 1);
        assert!((out.len() as i64 - 48000).abs() <= 2000, "{}", out.len());
        // half way, both; at the end, the computer alone; the change between them is a slope, not a step
        assert_eq!((out[20000].mic, out[20000].computer), (0.25, [0.25; 2]));
        assert_eq!((out[47000].mic, out[47000].computer), (0.0, [0.25; 2]));
        assert!(out[4000..].windows(2).all(|w| (w[1].all[0] - w[0].all[0]).abs() < 0.002));
    }

    #[test]
    fn loud_things_together_are_bent_not_cut() {
        assert_eq!(bend(0.8), 0.8);
        assert!(bend(1.6) < 1.0 + f32::EPSILON && bend(1.6) > bend(1.0));
        assert_eq!(bend(-1.2), -bend(1.2));
    }
}
