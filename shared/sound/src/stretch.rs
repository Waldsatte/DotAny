//! Changing speed without changing pitch, by WSOLA (waveform-similarity overlap-add).
//!
//! Pieces of the sound 40 ms long are laid down half overlapping, every 20 ms, under a Hann window (two halves of it add
//! up to exactly one). They are taken from the input `speed` times as fast as they are laid down, so the sound gets
//! shorter or longer while each piece keeps its own frequencies. Each piece is moved up to 12 ms from where it would
//! fall, to where its start looks most like the way the piece before it carried on: that keeps the waveform continuous
//! where two pieces overlap, instead of two copies cancelling each other out. The search runs on a quarter-rate mix
//! first and is then refined at the full rate, which keeps a long save quick.
//!
//! Output frame `j` corresponds to input frame `j * speed`: the mapping never drifts, however long it runs.

const PIECE_SECONDS: f64 = 0.040;
const SEARCH_SECONDS: f64 = 0.012;
const DECIMATE: usize = 4;

pub struct Stretch {
    channels: usize,
    speed: f64,
    half: usize,
    window: Vec<f32>,
    search: usize,
    // the input not yet used up; input[c][0] is input frame `in_start`
    input: Vec<Vec<f32>>,
    in_start: i64,
    ended: bool,
    started: bool,
    // the next piece's number, and where the last one was taken from
    k: u64,
    prev: i64,
    // what the pieces laid down so far add up to, from the next output frame on (two halves long)
    acc: Vec<Vec<f32>>,
    // finished output, waiting to be taken
    ready: Vec<Vec<f32>>,
    mono: Vec<f32>,
    coarse: Vec<f32>,
    reference: Vec<f32>,
    reference_coarse: Vec<f32>,
}

impl Stretch {
    /// `speed` above 1 is faster and shorter; below 1 slower and longer.
    pub fn new(channels: usize, rate: u32, speed: f64) -> Self {
        let half = ((rate as f64 * PIECE_SECONDS / 2.0) as usize).max(16);
        let n = half * 2;
        // a periodic Hann window: window[i] + window[i + half] == 1
        let window =
            (0..n).map(|i| (0.5 - 0.5 * (2.0 * std::f64::consts::PI * i as f64 / n as f64).cos()) as f32).collect();
        let search = (((rate as f64 * SEARCH_SECONDS) as usize) / DECIMATE).max(1) * DECIMATE;
        Stretch {
            channels,
            speed,
            half,
            window,
            search,
            input: vec![Vec::new(); channels],
            in_start: 0,
            ended: false,
            started: false,
            k: 0,
            prev: 0,
            acc: vec![vec![0.0; n]; channels],
            ready: vec![Vec::new(); channels],
            mono: Vec::new(),
            coarse: Vec::new(),
            reference: Vec::new(),
            reference_coarse: Vec::new(),
        }
    }

    pub fn speed(&self) -> f64 {
        self.speed
    }

    /// Input frames held back before the output catches up with them: enough silence after the end pushes them out.
    pub fn latency(&self) -> u64 {
        (self.half * 2 + self.search * 2) as u64
    }

    /// Forget everything, as after jumping to another place: the next input is input frame 0 again.
    pub fn reset(&mut self) {
        self.input.iter_mut().for_each(Vec::clear);
        self.ready.iter_mut().for_each(Vec::clear);
        self.acc.iter_mut().for_each(|a| a.fill(0.0));
        self.in_start = 0;
        self.ended = false;
        self.started = false;
        self.k = 0;
        self.prev = 0;
    }

    pub fn push(&mut self, planar: &[Vec<f32>], n: usize) {
        for (i, p) in self.input.iter_mut().zip(planar) {
            i.extend_from_slice(&p[..n]);
        }
    }

    /// No more input: what's missing past the end is silence from now on.
    pub fn end(&mut self) {
        self.ended = true;
    }

    pub fn ready(&self) -> usize {
        self.ready[0].len()
    }

    /// Lays down pieces while there is input for them, and at most until `want` frames are waiting.
    pub fn run(&mut self, want: usize) {
        while self.ready() < want && self.step() {}
    }

    /// Moves up to `n` waiting frames into `out[c][at..]`, making more first if the input allows. Returns how many.
    pub fn pull(&mut self, out: &mut [Vec<f32>], at: usize, n: usize) -> usize {
        self.run(n);
        let take = n.min(self.ready());
        for (o, r) in out.iter_mut().zip(self.ready.iter_mut()) {
            o[at..at + take].copy_from_slice(&r[..take]);
            r.drain(..take);
        }
        take
    }

    /// Everything the input so far allows, into `out` (resized to fit). Returns how many frames.
    pub fn pull_all(&mut self, out: &mut Vec<Vec<f32>>) -> usize {
        self.run(usize::MAX);
        let take = self.ready();
        out.resize(self.channels, Vec::new());
        for (o, r) in out.iter_mut().zip(self.ready.iter_mut()) {
            o.clear();
            o.extend(r.drain(..));
        }
        take
    }

    fn have(&self) -> i64 {
        self.in_start + self.input[0].len() as i64
    }

    fn sample(&self, c: usize, i: i64) -> f32 {
        if i < self.in_start {
            return 0.0;
        }
        self.input[c].get((i - self.in_start) as usize).copied().unwrap_or(0.0)
    }

    // the channels mixed, from input frame `from`, `n` long
    fn mix(&self, from: i64, n: usize, out: &mut Vec<f32>) {
        out.clear();
        out.resize(n, 0.0);
        for c in 0..self.channels {
            for (f, o) in out.iter_mut().enumerate() {
                *o += self.sample(c, from + f as i64);
            }
        }
    }

    // one piece laid down; false when the input doesn't reach far enough yet
    fn step(&mut self) -> bool {
        let (half, n) = (self.half as i64, self.half as i64 * 2);
        let search = self.search as i64;
        let centre = (self.k as f64 * self.half as f64 * self.speed).round() as i64;
        if !self.ended && self.have() < centre + search + n {
            return false;
        }
        if !self.started {
            // as if a piece had been taken half a piece before the start: its second half is the input's beginning
            self.started = true;
            self.prev = -half;
            for c in 0..self.channels {
                for i in 0..self.half {
                    self.acc[c][i] = self.window[self.half + i] * self.sample(c, i as i64);
                }
            }
        }
        let at = self.best(centre);
        for c in 0..self.channels {
            for i in 0..n as usize {
                self.acc[c][i] += self.window[i] * self.sample(c, at + i as i64);
            }
            self.ready[c].extend_from_slice(&self.acc[c][..self.half]);
            self.acc[c].copy_within(self.half.., 0);
            self.acc[c][self.half..].fill(0.0);
        }
        self.prev = at;
        self.k += 1;
        // what no later piece can reach goes
        let next = (self.k as f64 * self.half as f64 * self.speed).round() as i64;
        let keep = (self.prev + half).min(next - search);
        if keep > self.in_start {
            let drop = ((keep - self.in_start) as usize).min(self.input[0].len());
            self.input.iter_mut().for_each(|i| {
                i.drain(..drop);
            });
            self.in_start += drop as i64;
        }
        true
    }

    // where, within `search` of `centre`, a piece's first half best continues the last piece
    fn best(&mut self, centre: i64) -> i64 {
        let half = self.half;
        let search = self.search as i64;
        let mut reference = std::mem::take(&mut self.reference);
        let mut mono = std::mem::take(&mut self.mono);
        self.mix(self.prev + half as i64, half, &mut reference);
        // the stretch searched: from centre - search to centre + search, plus a half after the last
        let from = centre - search;
        self.mix(from, self.search * 2 + half + DECIMATE, &mut mono);
        let mut coarse = std::mem::take(&mut self.coarse);
        let mut reference_coarse = std::mem::take(&mut self.reference_coarse);
        decimate(&reference, &mut reference_coarse);
        decimate(&mono, &mut coarse);
        let reach = self.search * 2 / DECIMATE;
        let len = reference_coarse.len();
        // the centre wins unless something else is clearly better: silence stays where it is
        let mut best_j = reach / 2;
        let mut best = score(&coarse[best_j..best_j + len], &reference_coarse);
        for j in 0..=reach {
            let s = score(&coarse[j..j + len], &reference_coarse);
            if s > best * 1.000_001 + 1e-12 {
                best = s;
                best_j = j;
            }
        }
        // then to the frame, around the coarse choice
        let rough = best_j * DECIMATE;
        let lo = rough.saturating_sub(DECIMATE);
        let hi = (rough + DECIMATE).min(self.search * 2);
        let mut best_i = rough;
        let mut best = score(&mono[rough..rough + half], &reference);
        for i in lo..=hi {
            let s = score(&mono[i..i + half], &reference);
            if s > best * 1.000_001 + 1e-12 {
                best = s;
                best_i = i;
            }
        }
        self.reference = reference;
        self.mono = mono;
        self.coarse = coarse;
        self.reference_coarse = reference_coarse;
        from + best_i as i64
    }
}

// averages of four: enough of the shape to line pieces up by
fn decimate(x: &[f32], out: &mut Vec<f32>) {
    out.clear();
    out.extend(x.chunks_exact(DECIMATE).map(|c| c.iter().sum::<f32>() / DECIMATE as f32));
}

// how alike, whatever the candidate's loudness
fn score(candidate: &[f32], reference: &[f32]) -> f32 {
    let (mut dot, mut energy) = (0f32, 0f32);
    for (a, b) in candidate.iter().zip(reference) {
        dot += a * b;
        energy += a * a;
    }
    dot / (energy + 1e-9).sqrt()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(rate: u32, hz: f64, frames: usize) -> Vec<f32> {
        (0..frames).map(|i| (2.0 * std::f64::consts::PI * hz * i as f64 / rate as f64).sin() as f32 * 0.5).collect()
    }

    fn stretch_all(input: &[f32], rate: u32, speed: f64) -> Vec<f32> {
        let mut s = Stretch::new(1, rate, speed);
        let want = (input.len() as f64 / speed).round() as usize;
        // pushed in uneven blocks, as a player would
        for part in input.chunks(1000) {
            s.push(&[part.to_vec()], part.len());
        }
        s.end();
        let mut out = vec![vec![0f32; want]];
        let got = s.pull(&mut out, 0, want);
        assert_eq!(got, want);
        out.remove(0)
    }

    // zero crossings per second, upward: the pitch of a plain tone
    fn pitch(x: &[f32], rate: u32) -> f64 {
        let ups = x.windows(2).filter(|w| w[0] < 0.0 && w[1] >= 0.0).count();
        ups as f64 * rate as f64 / x.len() as f64
    }

    fn rms(x: &[f32]) -> f64 {
        (x.iter().map(|v| (*v as f64).powi(2)).sum::<f64>() / x.len() as f64).sqrt()
    }

    #[test]
    fn length_follows_speed_and_pitch_stays() {
        let rate = 44100;
        let input = tone(rate, 440.0, rate as usize * 2);
        for speed in [0.5, 0.75, 1.25, 1.5, 2.0] {
            let out = stretch_all(&input, rate, speed);
            assert_eq!(out.len(), (input.len() as f64 / speed).round() as usize);
            // away from the very ends, where the input runs out
            let body = &out[rate as usize / 10..out.len() - rate as usize / 10];
            let p = pitch(body, rate);
            assert!((p - 440.0).abs() < 4.0, "speed {speed}: pitch {p}");
            // pieces that line up add to the same loudness: no dips where they meet
            let (a, b) = (rms(body), rms(&input));
            assert!((a / b - 1.0).abs() < 0.05, "speed {speed}: level {a} against {b}");
        }
    }

    #[test]
    fn the_start_is_the_start() {
        let rate = 48000;
        let input = tone(rate, 220.0, rate as usize);
        let out = stretch_all(&input, rate, 1.5);
        // the first piece lines up with the input's own beginning: no fade in
        for i in 0..200 {
            assert!((out[i] - input[i]).abs() < 0.02, "frame {i}: {} against {}", out[i], input[i]);
        }
    }

    #[test]
    fn silence_stays_silent_and_nothing_is_held_for_ever() {
        let rate = 44100;
        let mut s = Stretch::new(2, rate, 2.0);
        let zeros = vec![vec![0f32; 4096]; 2];
        let mut out = Vec::new();
        let mut total = 0;
        for _ in 0..20 {
            s.push(&zeros, 4096);
            total += s.pull_all(&mut out);
            assert!(out.iter().flatten().all(|v| *v == 0.0));
        }
        // twenty blocks in at double speed: about ten blocks out, less what's still waiting for more input
        let expected = 20 * 4096 / 2;
        assert!(total <= expected && total + s.latency() as usize >= expected, "{total} of {expected}");
    }

    #[test]
    fn a_reset_starts_again_from_nothing() {
        let rate = 44100;
        let input = tone(rate, 330.0, rate as usize / 2);
        let first = stretch_all(&input, rate, 0.75);
        let mut s = Stretch::new(1, rate, 0.75);
        s.push(&[tone(rate, 1000.0, 9000)], 9000);
        let mut junk = Vec::new();
        s.pull_all(&mut junk);
        s.reset();
        s.push(&[input.clone()], input.len());
        s.end();
        let mut out = vec![vec![0f32; first.len()]];
        s.pull(&mut out, 0, first.len());
        assert_eq!(out[0], first);
    }
}
