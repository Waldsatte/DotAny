//! Windows' sound system (WASAPI). A program's sound and the whole computer's come through process loopback (Windows 10
//! version 2004 on): the sound of a process and everything it started, or of everything but one, whichever device it
//! plays on. Windows brings every source to the asked rate itself. How loud a program is comes from the meters Windows
//! keeps for its volume mixer, so nothing is recorded to show it.

use crate::Mic;
use crate::stream::{Mouth, Want};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::mpsc::{Sender, channel};
use std::time::{Duration, Instant};
use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
use windows::Win32::Foundation::{CloseHandle, HANDLE, SIZE, WAIT_OBJECT_0};
use windows::Win32::Graphics::Gdi::{
    BI_RGB, BITMAP, BITMAPINFO, BITMAPINFOHEADER, DIB_RGB_COLORS, DeleteObject, GetDC, GetDIBits, GetObjectW, ReleaseDC,
};
use windows::Win32::Media::Audio::Endpoints::IAudioMeterInformation;
use windows::Win32::Media::Audio::*;
use windows::Win32::Storage::FileSystem::{GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW};
use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
use windows::Win32::System::Com::{
    BLOB, CLSCTX_ALL, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, STGM_READ,
};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::Threading::{
    CreateEventW, OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
    WaitForSingleObject,
};
use windows::Win32::System::Variant::VT_BLOB;
use windows::Win32::UI::Shell::{IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF_ICONONLY};
use windows::core::{HSTRING, Interface, PCWSTR, PWSTR, Ref, Result, implement, w};

pub const HEARS_PROGRAMS: bool = true;

/// Every take on Windows is made at this rate.
pub fn rate(_: Option<&str>) -> u32 {
    48000
}

/// COM, for as long as a thread uses it.
struct Com;
impl Com {
    fn new() -> Com {
        let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        Com
    }
}
impl Drop for Com {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

fn devices() -> Result<IMMDeviceEnumerator> {
    unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL) }
}

fn id_of(d: &IMMDevice) -> Option<String> {
    unsafe {
        let p = d.GetId().ok()?;
        let s = p.to_string().ok();
        CoTaskMemFree(Some(p.0 as *const _));
        s
    }
}

fn active(flow: EDataFlow) -> Vec<IMMDevice> {
    let list = || -> Result<Vec<IMMDevice>> {
        unsafe {
            let all = devices()?.EnumAudioEndpoints(flow, DEVICE_STATE_ACTIVE)?;
            Ok((0..all.GetCount()?).filter_map(|i| all.Item(i).ok()).collect())
        }
    };
    list().unwrap_or_default()
}

/// A microphone's id is the system's own, after this word: what the settings of earlier versions hold.
const PREFIX: &str = "wasapi:";

pub fn mics() -> Vec<Mic> {
    let _com = Com::new();
    let name = |d: &IMMDevice| unsafe {
        d.OpenPropertyStore(STGM_READ).and_then(|s| s.GetValue(&PKEY_Device_FriendlyName)).map(|v| v.to_string()).ok()
    };
    active(eCapture).iter().filter_map(|d| Some(Mic { id: PREFIX.to_string() + &id_of(d)?, name: name(d)? })).collect()
}

// ---------- one source ----------

#[implement(IActivateAudioInterfaceCompletionHandler, windows::Win32::System::Com::IAgileObject)]
struct Activated(Sender<()>);

impl windows::Win32::System::Com::IAgileObject_Impl for Activated_Impl {}
impl IActivateAudioInterfaceCompletionHandler_Impl for Activated_Impl {
    fn ActivateCompleted(&self, _: Ref<IActivateAudioInterfaceAsyncOperation>) -> Result<()> {
        let _ = self.0.send(());
        Ok(())
    }
}

/// The sound of a process and what it started, or of everything else.
fn process_client(pid: u32, all_but: bool) -> Result<IAudioClient> {
    let mode = if all_but {
        PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE
    } else {
        PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE
    };
    let mut ask = AUDIOCLIENT_ACTIVATION_PARAMS {
        ActivationType: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
        Anonymous: AUDIOCLIENT_ACTIVATION_PARAMS_0 {
            ProcessLoopbackParams: AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS {
                TargetProcessId: pid,
                ProcessLoopbackMode: mode,
            },
        },
    };
    // the question, wrapped as Windows wants it; it only points at `ask`, so it must not be freed as if it owned it
    let mut wrapped = std::mem::ManuallyDrop::new(PROPVARIANT::default());
    unsafe {
        let v = &mut wrapped.Anonymous.Anonymous;
        v.vt = VT_BLOB;
        v.Anonymous.blob =
            BLOB { cbSize: std::mem::size_of_val(&ask) as u32, pBlobData: &mut ask as *mut _ as *mut u8 };
        let (tx, rx) = channel();
        let done: IActivateAudioInterfaceCompletionHandler = Activated(tx).into();
        let doing = ActivateAudioInterfaceAsync(
            VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
            &IAudioClient::IID,
            Some(&*wrapped as *const PROPVARIANT),
            &done,
        )?;
        let _ = rx.recv_timeout(Duration::from_secs(5));
        let (mut how, mut got) = (windows::core::HRESULT(0), None);
        doing.GetActivateResult(&mut how, &mut got)?;
        how.ok()?;
        got.ok_or_else(windows::core::Error::empty)?.cast()
    }
}

const FLOAT: u16 = 3;

/// 32-bit float at `rate`: what every source is asked for.
fn float(rate: u32, channels: u16) -> WAVEFORMATEX {
    let block = channels * 4;
    WAVEFORMATEX {
        wFormatTag: FLOAT,
        nChannels: channels,
        nSamplesPerSec: rate,
        nAvgBytesPerSec: rate * block as u32,
        nBlockAlign: block,
        wBitsPerSample: 32,
        cbSize: 0,
    }
}

struct Event(HANDLE);
impl Drop for Event {
    fn drop(&mut self) {
        let _ = unsafe { CloseHandle(self.0) };
    }
}

struct Open {
    client: IAudioClient,
    capture: IAudioCaptureClient,
    event: Event,
    channels: usize,
}

/// Buffers of a fifth of a second, which nothing waits for: Windows says when each packet is there.
const BUFFER: i64 = 2_000_000;

fn begin(client: IAudioClient, flags: u32, rate: u32, channels: u16) -> Result<Open> {
    unsafe {
        let how = AUDCLNT_STREAMFLAGS_EVENTCALLBACK
            | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM
            | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY
            | flags;
        client.Initialize(AUDCLNT_SHAREMODE_SHARED, how, BUFFER, 0, &float(rate, channels), None)?;
        let event = Event(CreateEventW(None, false, false, None)?);
        client.SetEventHandle(event.0)?;
        let capture = client.GetService()?;
        client.Start()?;
        Ok(Open { client, capture, event, channels: channels as usize })
    }
}

fn open_mic(id: Option<&str>, rate: u32) -> Result<Open> {
    unsafe {
        let chosen = id.and_then(|id| {
            let id = id.strip_prefix(PREFIX).unwrap_or(id);
            active(eCapture).into_iter().find(|d| id_of(d).as_deref() == Some(id))
        });
        let device = match chosen {
            Some(d) => d,
            None => devices()?.GetDefaultAudioEndpoint(eCapture, eConsole)?,
        };
        let client: IAudioClient = device.Activate(CLSCTX_ALL, None)?;
        let own = client.GetMixFormat()?;
        let channels = (*own).nChannels;
        CoTaskMemFree(Some(own as *const _));
        // more than two channels (a microphone array) can't be asked for this plainly: Windows brings them to two
        begin(client, 0, rate, channels.clamp(1, 2))
    }
}

fn open(want: &Want, rate: u32) -> Result<Open> {
    match want {
        Want::Mic(id) => open_mic(id.as_deref(), rate),
        Want::Program(pid) => begin(process_client(*pid, false)?, AUDCLNT_STREAMFLAGS_LOOPBACK, rate, 2),
        // everything but this program itself, whose own small sounds aren't part of what is recorded. Where Windows is too
        // old for that, what the default device plays, from the device itself
        Want::Computer => process_client(std::process::id(), true)
            .and_then(|c| begin(c, AUDCLNT_STREAMFLAGS_LOOPBACK, rate, 2))
            .or_else(|_| unsafe {
                let d = devices()?.GetDefaultAudioEndpoint(eRender, eConsole)?;
                begin(d.Activate(CLSCTX_ALL, None)?, AUDCLNT_STREAMFLAGS_LOOPBACK, rate, 2)
            }),
    }
}

/// Moves what is there into the ring; an error means the device has gone.
fn drain(o: &Open, mic: bool, to: &mut Mouth) -> Result<()> {
    unsafe {
        while o.capture.GetNextPacketSize()? > 0 {
            let (mut data, mut frames, mut flags) = (std::ptr::null_mut::<u8>(), 0u32, 0u32);
            o.capture.GetBuffer(&mut data, &mut frames, &mut flags, None, None)?;
            if !to.paused() {
                let silent = flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0 || data.is_null();
                let samples =
                    (!silent).then(|| std::slice::from_raw_parts(data as *const f32, frames as usize * o.channels));
                for i in 0..frames as usize {
                    let f = match samples {
                        None => [0.0; 2],
                        Some(s) if o.channels == 1 => [s[i]; 2],
                        // a microphone is one voice, whichever side it came in on
                        Some(s) if mic => [(s[i * 2] + s[i * 2 + 1]) / 2.0; 2],
                        Some(s) => [s[i * 2], s[i * 2 + 1]],
                    };
                    to.push(f);
                }
            }
            o.capture.ReleaseBuffer(frames)?;
        }
    }
    Ok(())
}

/// A source's whole life, on its own thread. A device that goes is looked for again for three seconds (a headset taken
/// off, the default moved elsewhere) before a microphone is called lost; a program or the computer is looked for as long
/// as it is wanted.
pub fn listen(want: &Want, rate: u32, mut to: Mouth) {
    let _com = Com::new();
    let state = to.state.clone();
    let mic = matches!(want, Want::Mic(_));
    let mut now = match open(want, rate) {
        Ok(o) => {
            state.opened(true);
            Some(o)
        }
        Err(_) => return state.opened(false),
    };
    let mut gone: Option<Instant> = None;
    while !state.stopping() {
        let Some(o) = &now else {
            std::thread::sleep(Duration::from_millis(200));
            now = open(want, rate).ok();
            match (&now, gone) {
                (Some(_), _) => gone = None,
                (None, Some(at)) if mic && at.elapsed() > Duration::from_secs(3) => {
                    return state.lost.store(true, Ordering::Release);
                }
                _ => {}
            }
            continue;
        };
        let woke = unsafe { WaitForSingleObject(o.event.0, 100) } == WAIT_OBJECT_0;
        if (woke || mic) && drain(o, mic, &mut to).is_err() {
            now = None;
            gone = Some(Instant::now());
        }
    }
    if let Some(o) = now {
        let _ = unsafe { o.client.Stop() };
    }
}

// ---------- the programs that have opened a sound of their own ----------

struct Process {
    parent: u32,
    name: String,
}

fn processes() -> HashMap<u32, Process> {
    let mut all = HashMap::new();
    unsafe {
        let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return all };
        let mut e = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut more = Process32FirstW(snap, &mut e).is_ok();
        while more {
            let end = e.szExeFile.iter().position(|c| *c == 0).unwrap_or(e.szExeFile.len());
            let name = String::from_utf16_lossy(&e.szExeFile[..end]).to_lowercase();
            all.insert(e.th32ProcessID, Process { parent: e.th32ParentProcessID, name });
            more = Process32NextW(snap, &mut e).is_ok();
        }
        let _ = CloseHandle(snap);
    }
    all
}

pub fn path_of(pid: u32) -> Option<PathBuf> {
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let (mut buf, mut len) = ([0u16; 1024], 1024u32);
        let got = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len);
        let _ = CloseHandle(h);
        got.ok()?;
        Some(PathBuf::from(String::from_utf16_lossy(&buf[..len as usize])))
    }
}

/// The process a person would call the program: a browser's sound is made by a helper of the same name, and a page shown
/// by WebView2 belongs to the program showing it.
fn root_of(pid: u32, all: &HashMap<u32, Process>) -> u32 {
    let mut at = pid;
    // a process id used twice could make a circle
    for _ in 0..32 {
        let Some(me) = all.get(&at) else { break };
        match all.get(&me.parent) {
            Some(p) if me.parent != at && (p.name == me.name || me.name == "msedgewebview2.exe") => at = me.parent,
            _ => break,
        }
    }
    at
}

struct Program {
    id: String,
    root: u32,
    meters: Vec<IAudioMeterInformation>,
}

/// What the volume mixer knows: every program with a sound open, on every device, and how loud each is now.
pub struct Ears {
    _com: Com,
    computer: Vec<IAudioMeterInformation>,
    programs: Vec<Program>,
}

impl Ears {
    pub fn new() -> Ears {
        Ears { _com: Com::new(), computer: Vec::new(), programs: Vec::new() }
    }

    /// Looks again at what is open; whether the programs changed. This program itself is left out.
    pub fn look(&mut self) -> bool {
        let (all, own) = (processes(), std::process::id());
        let own_path = path_of(own);
        let (mut computer, mut found): (Vec<_>, Vec<Program>) = (Vec::new(), Vec::new());
        for d in active(eRender) {
            unsafe {
                if let Ok(m) = d.Activate::<IAudioMeterInformation>(CLSCTX_ALL, None) {
                    computer.push(m);
                }
                let sessions = d
                    .Activate::<IAudioSessionManager2>(CLSCTX_ALL, None)
                    .and_then(|m| m.GetSessionEnumerator())
                    .and_then(|s| Ok((s.GetCount()?, s)));
                let Ok((n, sessions)) = sessions else { continue };
                for i in 0..n {
                    let Ok(c) = sessions.GetSession(i).and_then(|s| s.cast::<IAudioSessionControl2>()) else {
                        continue;
                    };
                    // 0 is Windows' own sounds; an expired one is of a program that closed its sound
                    let pid = c.GetProcessId().unwrap_or(0);
                    if pid == 0 || c.GetState().is_ok_and(|s| s == AudioSessionStateExpired) {
                        continue;
                    }
                    let Ok(meter) = c.cast::<IAudioMeterInformation>() else { continue };
                    let root = root_of(pid, &all);
                    let Some(path) = path_of(root) else { continue };
                    if own_path.as_ref() == Some(&path) {
                        continue;
                    }
                    let id = path.to_string_lossy().into_owned();
                    match found.iter_mut().find(|p| p.id == id) {
                        Some(p) => p.meters.push(meter),
                        None => found.push(Program { id, root, meters: vec![meter] }),
                    }
                }
            }
        }
        let key = |l: &[Program]| {
            let mut k: Vec<_> = l.iter().map(|p| (p.id.clone(), p.root)).collect();
            k.sort();
            k
        };
        let changed = key(&found) != key(&self.programs);
        // those already known keep their places, so what was said about "the third" stays true until it is said anew
        let place = |id: &str| self.programs.iter().position(|p| p.id == id).unwrap_or(usize::MAX);
        found.sort_by_key(|p| place(&p.id));
        (self.computer, self.programs) = (computer, found);
        changed
    }

    /// Each program's id (its file) and its first process.
    pub fn programs(&self) -> Vec<(String, u32)> {
        self.programs.iter().map(|p| (p.id.clone(), p.root)).collect()
    }

    /// The loudest moment since a hundredth of a second ago, left and right.
    pub fn computer(&self) -> [f32; 2] {
        loudest(&self.computer)
    }

    pub fn program(&self, i: usize) -> [f32; 2] {
        self.programs.get(i).map_or([0.0; 2], |p| loudest(&p.meters))
    }
}

impl Default for Ears {
    fn default() -> Self {
        Ears::new()
    }
}

fn loudest(meters: &[IAudioMeterInformation]) -> [f32; 2] {
    let mut top = [0f32; 2];
    for m in meters {
        let mut each = [0f32; 8];
        let n = unsafe { m.GetMeteringChannelCount() }.unwrap_or(0).min(8) as usize;
        if n == 0 || unsafe { m.GetChannelsPeakValues(&mut each[..n]) }.is_err() {
            continue;
        }
        let (l, r) = (each[0], if n > 1 { each[1] } else { each[0] });
        top = [top[0].max(l), top[1].max(r)];
    }
    top
}

/// Every running process of the program at `path` that no other of its processes started.
pub fn roots(path: &Path) -> Vec<u32> {
    let all = processes();
    let Some(name) = path.file_name().map(|n| n.to_string_lossy().to_lowercase()) else { return Vec::new() };
    let mut out: Vec<u32> = all
        .iter()
        .filter(|(_, p)| p.name == name && all.get(&p.parent).is_none_or(|q| q.name != name))
        .map(|(pid, _)| *pid)
        .filter(|pid| path_of(*pid).as_deref() == Some(path))
        .collect();
    out.sort();
    out
}

/// Whether `pid` was started by `by`, or by something it started.
pub fn under(pid: u32, by: u32) -> bool {
    let all = processes();
    let mut at = pid;
    for _ in 0..64 {
        match all.get(&at).map(|p| p.parent) {
            Some(p) if p == by => return true,
            Some(p) if p != 0 && p != at => at = p,
            _ => return false,
        }
    }
    false
}

// ---------- a program's name and its icon ----------

/// What the program's file says it is called, or its file's name.
pub fn name_of(path: &Path) -> String {
    let said = || -> Option<String> {
        let p = HSTRING::from(path.as_os_str());
        unsafe {
            let size = GetFileVersionInfoSizeW(&p, None);
            if size == 0 {
                return None;
            }
            let mut buf = vec![0u8; size as usize];
            GetFileVersionInfoW(&p, None, size, buf.as_mut_ptr() as *mut _).ok()?;
            let (mut at, mut len) = (std::ptr::null_mut(), 0u32);
            if !VerQueryValueW(buf.as_ptr() as *const _, w!("\\VarFileInfo\\Translation"), &mut at, &mut len).as_bool()
                || len < 4
            {
                return None;
            }
            let lang = std::slice::from_raw_parts(at as *const u16, 2);
            let key = HSTRING::from(format!("\\StringFileInfo\\{:04x}{:04x}\\FileDescription", lang[0], lang[1]));
            if !VerQueryValueW(buf.as_ptr() as *const _, PCWSTR(key.as_ptr()), &mut at, &mut len).as_bool() || len == 0
            {
                return None;
            }
            let s = String::from_utf16_lossy(std::slice::from_raw_parts(at as *const u16, len as usize));
            Some(s.trim_end_matches('\0').trim().to_string()).filter(|s| !s.is_empty())
        }
    };
    said().unwrap_or_else(|| path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default())
}

/// The icon Explorer shows for it: width, height and its pixels, red first.
pub fn icon_of(path: &Path) -> Option<(u32, u32, Vec<u8>)> {
    let _com = Com::new();
    unsafe {
        let item: IShellItemImageFactory = SHCreateItemFromParsingName(&HSTRING::from(path.as_os_str()), None).ok()?;
        let bmp = item.GetImage(SIZE { cx: 48, cy: 48 }, SIIGBF_ICONONLY).ok()?;
        let mut info = BITMAP::default();
        GetObjectW(bmp.into(), std::mem::size_of::<BITMAP>() as i32, Some(&mut info as *mut _ as *mut _));
        let (w, h) = (info.bmWidth, info.bmHeight.abs());
        let mut px = vec![0u8; (w * h * 4) as usize];
        let mut head = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                // from the top down
                biHeight: -h,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let dc = GetDC(None);
        let rows = GetDIBits(dc, bmp, 0, h as u32, Some(px.as_mut_ptr() as *mut _), &mut head, DIB_RGB_COLORS);
        ReleaseDC(None, dc);
        let _ = DeleteObject(bmp.into());
        if rows != h || w == 0 {
            return None;
        }
        // blue first and already multiplied by how solid each is; a PNG wants neither
        for p in px.chunks_exact_mut(4) {
            let a = p[3] as u32;
            let plain = |c: u8| if a == 0 { 0 } else { (c as u32 * 255 / a).min(255) as u8 };
            (p[0], p[1], p[2]) = (plain(p[2]), plain(p[1]), plain(p[0]));
        }
        Some((w as u32, h as u32, px))
    }
}
