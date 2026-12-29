//! Dragging a take out of the window onto the desktop, into a folder or into another program: its file is handed to the
//! system's own drag and drop, which copies it from where it is. On Windows the pointer carries the picture the page drew
//! of it; on the Mac, the file's icon.

/// Finder's side is the one DotAny Archive drags its files with.
#[cfg(target_os = "macos")]
#[allow(dead_code)]
#[path = "../../../archive/src-tauri/src/dragout.rs"]
mod archive;
#[cfg(target_os = "macos")]
pub use archive::drag;

/// What the pointer carries: red, green, blue and how solid, for every point, and where the pointer holds it.
#[cfg(windows)]
pub struct Picture {
    pub width: u32,
    pub height: u32,
    pub pixels: Vec<u8>,
    pub at: (i32, i32),
}

/// Runs the system's drag and drop with the file at `path` from the window `hwnd`, until the button is let go or Escape
/// is pressed. Must run on the window's own thread: it holds the thread in the system's drag loop, which keeps the window
/// drawn.
#[cfg(windows)]
pub fn drag(
    hwnd: *mut core::ffi::c_void,
    path: &std::path::Path,
    picture: Option<Picture>,
) -> windows::core::Result<()> {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::Com::IDataObject;
    use windows::Win32::System::Ole::{DROPEFFECT_COPY, IDropSource};
    use windows::Win32::UI::Shell::{BHID_DataObject, IShellItem, SHCreateItemFromParsingName, SHDoDragDrop};
    use windows::core::HSTRING;

    unsafe {
        let item: IShellItem = SHCreateItemFromParsingName(&HSTRING::from(path.as_os_str()), None)?;
        let data: IDataObject = item.BindToHandler(None, &BHID_DataObject)?;
        // without it the shell draws the file's icon, which will do
        if let Some(p) = picture {
            let _ = carry(&data, p);
        }
        // the take stays where it is: it is only ever copied out, never moved
        SHDoDragDrop(Some(HWND(hwnd)), &data, None::<&IDropSource>, DROPEFFECT_COPY)?;
    }
    Ok(())
}

#[cfg(windows)]
unsafe fn carry(data: &windows::Win32::System::Com::IDataObject, p: Picture) -> windows::core::Result<()> {
    use windows::Win32::Foundation::{COLORREF, POINT, SIZE};
    use windows::Win32::Graphics::Gdi::{
        BI_RGB, BITMAPINFO, BITMAPINFOHEADER, CreateDIBSection, DIB_RGB_COLORS, DeleteObject,
    };
    use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance};
    use windows::Win32::UI::Shell::{CLSID_DragDropHelper, IDragSourceHelper, SHDRAGIMAGE};

    if p.width == 0 || p.height == 0 || p.pixels.len() != (p.width * p.height * 4) as usize {
        return Err(windows::core::Error::empty());
    }
    let head = BITMAPINFOHEADER {
        biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
        biWidth: p.width as i32,
        // from the top down
        biHeight: -(p.height as i32),
        biPlanes: 1,
        biBitCount: 32,
        biCompression: BI_RGB.0,
        ..Default::default()
    };
    unsafe {
        let mut bits = std::ptr::null_mut();
        let info = BITMAPINFO { bmiHeader: head, ..Default::default() };
        let bmp = CreateDIBSection(None, &info, DIB_RGB_COLORS, &mut bits, None, 0)?;
        // blue first, each colour already multiplied by how solid the point is
        let out = std::slice::from_raw_parts_mut(bits as *mut u8, p.pixels.len());
        for (o, i) in out.chunks_exact_mut(4).zip(p.pixels.chunks_exact(4)) {
            let by = |c: u8| (c as u32 * i[3] as u32 / 255) as u8;
            o.copy_from_slice(&[by(i[2]), by(i[1]), by(i[0]), i[3]]);
        }
        let image = SHDRAGIMAGE {
            sizeDragImage: SIZE { cx: p.width as i32, cy: p.height as i32 },
            ptOffset: POINT { x: p.at.0, y: p.at.1 },
            hbmpDragImage: bmp,
            crColorKey: COLORREF(u32::MAX),
        };
        let helper: IDragSourceHelper = CoCreateInstance(&CLSID_DragDropHelper, None, CLSCTX_INPROC_SERVER)?;
        // the helper owns the bitmap once it has taken it
        helper.InitializeFromBitmap(&image, data).inspect_err(|_| {
            let _ = DeleteObject(bmp.into());
        })
    }
}
