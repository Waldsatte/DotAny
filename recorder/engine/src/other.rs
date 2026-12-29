//! Where only a microphone can be recorded: through cpal (Core Audio on the Mac). The system's question about hearing the
//! microphone is asked before this, by the program.

use crate::Mic;
use crate::stream::{Mouth, Want};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use std::path::Path;
use std::sync::atomic::Ordering;
use std::time::Duration;

pub const HEARS_PROGRAMS: bool = false;

pub fn mics() -> Vec<Mic> {
    let host = cpal::default_host();
    let Ok(devices) = host.input_devices() else { return Vec::new() };
    devices.filter_map(|d| Some(Mic { id: d.id().ok()?.to_string(), name: d.to_string() })).collect()
}

fn open_mic(id: Option<&str>) -> Option<(cpal::Device, cpal::SupportedStreamConfig)> {
    let host = cpal::default_host();
    let chosen =
        id.and_then(|id| host.input_devices().ok()?.find(|d| d.id().ok().is_some_and(|x| x.to_string() == id)));
    let device = chosen.or_else(|| host.default_input_device())?;
    let mut config = device.default_input_config().ok()?;
    // MP3 holds 48 kHz at most, and a voice needs no more: a device set higher is asked for 48 kHz when it can do it
    if config.sample_rate() > 48000 {
        if let Ok(ranges) = device.supported_input_configs() {
            let mut fits = ranges.filter(|r| {
                r.sample_format() == config.sample_format()
                    && r.min_sample_rate() <= 48000
                    && r.max_sample_rate() >= 48000
            });
            if let Some(r) = fits.next() {
                config = r.with_sample_rate(48000);
            }
        }
    }
    Some((device, config))
}

/// The rate a take with this microphone is recorded at: the microphone's own, as nothing else is mixed with it.
pub fn rate(mic: Option<&str>) -> u32 {
    open_mic(mic).map_or(48000, |(_, c)| c.sample_rate())
}

pub fn listen(want: &Want, rate: u32, mut to: Mouth) {
    let state = to.state.clone();
    let Want::Mic(id) = want else { return state.opened(false) };
    let Some((device, config)) = open_mic(id.as_deref()).filter(|(_, c)| c.sample_rate() == rate) else {
        return state.opened(false);
    };
    let (channels, format) = (config.channels() as usize, config.sample_format());
    let stream_config: cpal::StreamConfig = config.into();
    let gone = state.clone();
    macro_rules! build {
        ($t:ty) => {{
            device.build_input_stream(
                stream_config,
                move |data: &[$t], _: &cpal::InputCallbackInfo| {
                    if to.paused() {
                        return;
                    }
                    // one voice, whichever side of the microphone it came in on
                    for frame in data.chunks(channels) {
                        let sum: f32 = frame.iter().map(|s| <f32 as cpal::FromSample<$t>>::from_sample_(*s)).sum();
                        to.push([sum / channels as f32; 2]);
                    }
                },
                // a missed buffer or a rerouted default is a glitch, not a lost microphone: only a gone one counts
                move |e: cpal::Error| {
                    use cpal::ErrorKind::*;
                    if matches!(e.kind(), DeviceNotAvailable | HostUnavailable | StreamInvalidated | PermissionDenied) {
                        gone.lost.store(true, Ordering::Release);
                    }
                },
                None,
            )
        }};
    }
    let stream = match format {
        cpal::SampleFormat::F32 => build!(f32),
        cpal::SampleFormat::I16 => build!(i16),
        cpal::SampleFormat::I32 => build!(i32),
        cpal::SampleFormat::U16 => build!(u16),
        _ => return state.opened(false),
    };
    let Ok(stream) = stream else { return state.opened(false) };
    state.opened(stream.play().is_ok());
    while !state.stopping() {
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// Nothing here to list, and no loudness to read but a microphone's own.
pub struct Ears;

impl Ears {
    pub fn new() -> Ears {
        Ears
    }
    pub fn look(&mut self) -> bool {
        false
    }
    pub fn programs(&self) -> Vec<(String, u32)> {
        Vec::new()
    }
    pub fn computer(&self) -> [f32; 2] {
        [0.0; 2]
    }
    pub fn program(&self, _: usize) -> [f32; 2] {
        [0.0; 2]
    }
}

impl Default for Ears {
    fn default() -> Self {
        Ears::new()
    }
}

pub fn name_of(path: &Path) -> String {
    path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default()
}

pub fn icon_of(_: &Path) -> Option<(u32, u32, Vec<u8>)> {
    None
}
