//! The one kind of file Recorder writes and reads back: WAV, 16-bit PCM. A take is written as it is recorded, so its
//! header can be behind its sound; `repair` brings it up to date from the file's real length.

use std::fs::{File, OpenOptions};
use std::io::{self, BufReader, Read, Seek, SeekFrom, Write};
use std::path::Path;

/// Where the sound starts in a file Recorder writes.
pub const HEADER: u64 = 44;

pub fn header(rate: u32, channels: u16, data_bytes: u64) -> [u8; 44] {
    let data = data_bytes.min(u32::MAX as u64 - 36) as u32;
    let block = channels as u32 * 2;
    let mut h = [0u8; 44];
    h[0..4].copy_from_slice(b"RIFF");
    h[4..8].copy_from_slice(&(36 + data).to_le_bytes());
    h[8..16].copy_from_slice(b"WAVEfmt ");
    h[16..20].copy_from_slice(&16u32.to_le_bytes());
    h[20..22].copy_from_slice(&1u16.to_le_bytes());
    h[22..24].copy_from_slice(&channels.to_le_bytes());
    h[24..28].copy_from_slice(&rate.to_le_bytes());
    h[28..32].copy_from_slice(&(rate * block).to_le_bytes());
    h[32..34].copy_from_slice(&(block as u16).to_le_bytes());
    h[34..36].copy_from_slice(&16u16.to_le_bytes());
    h[36..40].copy_from_slice(b"data");
    h[40..44].copy_from_slice(&data.to_le_bytes());
    h
}

/// What a WAV says about itself, and where its sound is.
#[derive(Clone, Copy, Debug)]
pub struct Info {
    pub rate: u32,
    pub channels: u16,
    pub data_at: u64,
    /// Bytes of sound as the header says, or to the end of the file when the header is behind.
    pub data_bytes: u64,
}

impl Info {
    pub fn frames(&self) -> u64 {
        self.data_bytes / (self.channels as u64 * 2)
    }
}

/// Reads the chunks up to the sound. Only 16-bit PCM with one or two channels: what Recorder itself makes.
pub fn read_info(f: &mut File) -> Option<Info> {
    let len = f.metadata().ok()?.len();
    f.seek(SeekFrom::Start(0)).ok()?;
    let mut head = [0u8; 12];
    f.read_exact(&mut head).ok()?;
    if &head[0..4] != b"RIFF" || &head[8..12] != b"WAVE" {
        return None;
    }
    let mut at = 12u64;
    let mut fmt: Option<(u16, u16, u32, u16)> = None;
    while at + 8 <= len {
        let mut c = [0u8; 8];
        f.seek(SeekFrom::Start(at)).ok()?;
        f.read_exact(&mut c).ok()?;
        let size = u32::from_le_bytes(c[4..8].try_into().unwrap()) as u64;
        match &c[0..4] {
            b"fmt " => {
                let mut b = [0u8; 16];
                f.read_exact(&mut b).ok()?;
                let tag = u16::from_le_bytes([b[0], b[1]]);
                let channels = u16::from_le_bytes([b[2], b[3]]);
                let rate = u32::from_le_bytes(b[4..8].try_into().unwrap());
                let bits = u16::from_le_bytes([b[14], b[15]]);
                fmt = Some((tag, channels, rate, bits));
            }
            b"data" => {
                let (tag, channels, rate, bits) = fmt?;
                if tag != 1 || bits != 16 || !(1..=2).contains(&channels) || rate < 8000 || rate > 192_000 {
                    return None;
                }
                let start = at + 8;
                let room = len.saturating_sub(start);
                // a header written before the sound caught up says less than is there, or nothing at all
                let said = if size == 0 || size == u32::MAX as u64 || size > room { room } else { size };
                let block = channels as u64 * 2;
                return Some(Info { rate, channels, data_at: start, data_bytes: said / block * block });
            }
            _ => {}
        }
        at += 8 + size + (size & 1);
    }
    None
}

pub fn open_info(path: &Path) -> Option<Info> {
    read_info(&mut File::open(path).ok()?)
}

/// Is this 44-byte header the kind Recorder writes: plain 16-bit PCM, one or two channels, `fmt ` then `data`?
fn is_take_header(head: &[u8; 44]) -> bool {
    let u16_at = |i: usize| u16::from_le_bytes([head[i], head[i + 1]]);
    let rate = u32::from_le_bytes(head[24..28].try_into().unwrap());
    &head[0..4] == b"RIFF"
        && &head[8..16] == b"WAVEfmt "
        && u32::from_le_bytes(head[16..20].try_into().unwrap()) == 16
        && u16_at(20) == 1
        && (1..=2).contains(&u16_at(22))
        && (8000..=192_000).contains(&rate)
        && u16_at(34) == 16
        && &head[36..40] == b"data"
}

/// Brings a take's header up to its real length, after a recording that didn't get to stop. Leaves the sound alone.
/// Only a header Recorder itself writes (16-bit PCM) is touched: any other WAV, 8-bit, 24-bit or float, is refused
/// and left exactly as it is, since cutting it to whole 16-bit samples would damage it.
pub fn repair(path: &Path) -> io::Result<Info> {
    let mut f = OpenOptions::new().read(true).write(true).open(path)?;
    let len = f.metadata()?.len();
    let mut head = [0u8; 44];
    let whole = len >= HEADER && f.read_exact(&mut head).is_ok();
    if !whole || !is_take_header(&head) {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "not a take"));
    }
    let channels = u16::from_le_bytes([head[22], head[23]]);
    let rate = u32::from_le_bytes(head[24..28].try_into().unwrap());
    let block = channels as u64 * 2;
    let data = (len - HEADER) / block * block;
    // half a sample at the end, from a write cut short, goes
    if HEADER + data < len {
        f.set_len(HEADER + data)?;
    }
    f.seek(SeekFrom::Start(0))?;
    f.write_all(&header(rate, channels, data))?;
    f.sync_all()?;
    Ok(Info { rate, channels, data_at: HEADER, data_bytes: data })
}

/// Cuts a take to `frames`, when it is longer.
pub fn shorten(path: &Path, frames: u64) -> io::Result<()> {
    let mut f = OpenOptions::new().read(true).write(true).open(path)?;
    let i = read_info(&mut f).ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "not a take"))?;
    if i.frames() > frames && i.data_at == HEADER {
        let data = frames * i.channels as u64 * 2;
        f.set_len(HEADER + data)?;
        f.seek(SeekFrom::Start(0))?;
        f.write_all(&header(i.rate, i.channels, data))?;
        f.sync_all()?;
    }
    Ok(())
}

/// The sound a block at a time, as floats, one Vec per channel.
pub struct Blocks {
    r: BufReader<File>,
    left: u64,
    channels: usize,
    raw: Vec<u8>,
}

impl Blocks {
    pub fn open(path: &Path) -> io::Result<(Info, Blocks)> {
        let mut f = File::open(path)?;
        let info = read_info(&mut f).ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "not 16-bit PCM WAV"))?;
        f.seek(SeekFrom::Start(info.data_at))?;
        Ok((
            info,
            Blocks {
                r: BufReader::with_capacity(1 << 16, f),
                left: info.data_bytes,
                channels: info.channels as usize,
                raw: Vec::new(),
            },
        ))
    }

    /// Up to `frames` frames into `out`; the number read, 0 at the end.
    pub fn next(&mut self, frames: usize, out: &mut [Vec<f32>]) -> io::Result<usize> {
        let block = self.channels * 2;
        let want = (frames as u64 * block as u64).min(self.left) as usize;
        if want == 0 {
            return Ok(0);
        }
        self.raw.resize(want, 0);
        self.r.read_exact(&mut self.raw)?;
        self.left -= want as u64;
        let n = want / block;
        for (c, o) in out.iter_mut().enumerate().take(self.channels) {
            o.clear();
            o.extend((0..n).map(|i| {
                let at = i * block + c * 2;
                i16::from_le_bytes([self.raw[at], self.raw[at + 1]]) as f32 / 32768.0
            }));
        }
        Ok(n)
    }
}

/// Bars of the drawn line in a second of sound.
pub const BARS: u64 = 14;
/// Times a second the loudness is measured.
pub const HOPS: u64 = 100;

/// The drawn line of a sound, as it comes: `C` channels, a bar of each `BARS` times a second. Loudness is followed as a
/// studio meter does it, up at once and down gently, then rounded a little, and each bar is what that shows at the bar's
/// middle: the line keeps the shape of the words and doesn't flicker. A take's line is the same whether it was made while
/// recording or read back from the file.
pub struct Line<const C: usize> {
    rate: u64,
    frames: u64,
    hops: u64,
    peak: [f32; C],
    now: [f32; C],
    /// The metered loudness of the last hops; the first one's number is `from`.
    seen: std::collections::VecDeque<[f32; C]>,
    from: u64,
    bars: u64,
}

impl<const C: usize> Line<C> {
    pub fn new(rate: u32) -> Self {
        let seen = Default::default();
        Line { rate: rate as u64, frames: 0, hops: 0, peak: [0.0; C], now: [0.0; C], seen, from: 0, bars: 0 }
    }

    pub fn push(&mut self, f: [f32; C], out: &mut Vec<[f32; C]>) {
        for (p, v) in self.peak.iter_mut().zip(f) {
            *p = p.max(v.abs());
        }
        self.frames += 1;
        if self.frames * HOPS >= (self.hops + 1) * self.rate {
            self.hop();
            while self.middle() + 2 < self.hops {
                out.push(self.bar());
            }
        }
    }

    /// The bars still to come once the sound has ended; the last part of a bar is a bar too.
    pub fn end(&mut self, out: &mut Vec<[f32; C]>) {
        while self.bars * self.rate < self.frames * BARS {
            while self.hops <= self.middle() + 2 {
                self.hop();
            }
            out.push(self.bar());
        }
    }

    fn hop(&mut self) {
        const UP: f32 = 1.0 / HOPS as f32 / 0.018;
        const DOWN: f32 = 1.0 / HOPS as f32 / 0.1;
        for (v, p) in self.now.iter_mut().zip(self.peak) {
            *v += (p - *v) * if p > *v { UP } else { DOWN };
        }
        self.peak = [0.0; C];
        self.seen.push_back(self.now);
        self.hops += 1;
    }

    /// The hop at the middle of the next bar.
    fn middle(&self) -> u64 {
        (self.bars * 2 + 1) * HOPS / (BARS * 2)
    }

    fn bar(&mut self) -> [f32; C] {
        let m = self.middle();
        let (mut sum, mut weight) = ([0f32; C], 0f32);
        for h in m.saturating_sub(2)..=m + 2 {
            let w = 3.0 - h.abs_diff(m) as f32;
            for (s, v) in sum.iter_mut().zip(self.seen[(h - self.from) as usize]) {
                *s += v * w;
            }
            weight += w;
        }
        self.bars += 1;
        while self.from + 2 < self.middle() {
            self.seen.pop_front();
            self.from += 1;
        }
        sum.map(|s| (s / weight).min(1.0))
    }
}

/// The drawn line of a file: left and right of every bar, the same twice when it has one channel.
pub fn line(path: &Path) -> io::Result<(Info, Vec<[f32; 2]>)> {
    let (info, mut blocks) = Blocks::open(path)?;
    let mut line = Line::<2>::new(info.rate);
    let mut out = Vec::with_capacity((info.frames() * BARS / info.rate as u64) as usize + 1);
    let mut bufs = vec![Vec::new(); info.channels as usize];
    loop {
        let n = blocks.next(1 << 14, &mut bufs)?;
        if n == 0 {
            break;
        }
        let (l, r) = (&bufs[0], &bufs[bufs.len() - 1]);
        for i in 0..n {
            line.push([l[i], r[i]], &mut out);
        }
    }
    line.end(&mut out);
    Ok((info, out))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn header_with(bits: u16, tag: u16) -> [u8; 44] {
        let mut h = header(48000, 1, 0);
        h[20..22].copy_from_slice(&tag.to_le_bytes());
        h[34..36].copy_from_slice(&bits.to_le_bytes());
        h
    }

    #[test]
    fn only_a_16_bit_take_is_repaired() {
        let dir = std::env::temp_dir().join(format!("dotany-recorder-repair-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        // 24-bit PCM, 32-bit float and 8-bit, with a stray byte at the end: refused, and untouched byte for byte
        for (name, h) in
            [("24.wav", header_with(24, 1)), ("float.wav", header_with(32, 3)), ("8.wav", header_with(8, 1))]
        {
            let p = dir.join(name);
            let body = [h.as_slice(), &[1, 2, 3, 4, 5, 6, 7, 8, 9]].concat();
            std::fs::write(&p, &body).unwrap();
            assert_eq!(repair(&p).unwrap_err().kind(), io::ErrorKind::InvalidData, "{name}");
            assert_eq!(std::fs::read(&p).unwrap(), body, "{name} left alone");
        }
        // a 16-bit take whose header is behind: brought up to its sound, the half sample at the end cut
        let p = dir.join("take.wav");
        std::fs::write(&p, [header(48000, 1, 0).as_slice(), &[1, 0, 2, 0, 3]].concat()).unwrap();
        let info = repair(&p).unwrap();
        assert_eq!((info.data_bytes, info.channels, info.rate), (4, 1, 48000));
        assert_eq!(std::fs::read(&p).unwrap().len(), 48);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_line_has_a_bar_for_every_fourteenth_of_a_second() {
        for (rate, frames, bars) in [(48000u32, 48000u64, 14), (48000, 48001, 15), (44100, 88200, 28), (48000, 10, 1)] {
            let (mut line, mut out) = (Line::<2>::new(rate), Vec::new());
            (0..frames).for_each(|_| line.push([0.5, 0.0], &mut out));
            line.end(&mut out);
            assert_eq!(out.len(), bars, "{frames} at {rate}");
        }
        // it follows the sound: quiet, then loud on the left alone
        let (mut line, mut out) = (Line::<2>::new(48000), Vec::new());
        (0..96000).for_each(|n| line.push([if n < 48000 { 0.0 } else { 0.5 }, 0.0], &mut out));
        line.end(&mut out);
        assert!(out[10][0] < 0.01 && (out[20][0] - 0.5).abs() < 0.01 && out[20][1] == 0.0, "{out:?}");
    }
}
