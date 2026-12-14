//! A window's page printed to a PDF by WebView2 itself (`ICoreWebView2_7::PrintToPdf`), with no print panel: the
//! printer behind `print_pdf`.

use crate::print_pdf::Sheet;
use std::path::Path;
use tauri::WebviewWindow;

/// The page as its `@media print` rules lay it out, printed to `temp` on `sheet`. Returns when the file is whole.
pub fn print_to_pdf(window: &WebviewWindow, temp: &Path, sheet: Sheet) -> Result<(), String> {
    use std::sync::mpsc::channel;
    use std::time::Duration;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_COLOR, COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT, ICoreWebView2_7, ICoreWebView2Controller2,
        ICoreWebView2Environment6,
    };
    use webview2_com::PrintToPdfCompletedHandler;
    use windows::core::{HSTRING, Interface};
    let (tx, rx) = channel::<Result<(), String>>();
    let target = HSTRING::from(temp.as_os_str());
    window
        .with_webview(move |w| {
            let tx2 = tx.clone();
            let started = (|| unsafe {
                let env: ICoreWebView2Environment6 = w.environment().cast().map_err(|e| e.to_string())?;
                let settings = env.CreatePrintSettings().map_err(|e| e.to_string())?;
                let s = &settings;
                let e = |r: windows::core::Result<()>| r.map_err(|e| e.to_string());
                e(s.SetOrientation(COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT))?;
                e(s.SetPageWidth(sheet.width))?;
                e(s.SetPageHeight(sheet.height))?;
                e(s.SetMarginTop(sheet.top))?;
                e(s.SetMarginRight(sheet.right))?;
                e(s.SetMarginBottom(sheet.bottom))?;
                e(s.SetMarginLeft(sheet.left))?;
                e(s.SetScaleFactor(1.0))?;
                // the page's own colours (a table's shading, a code block's ground), as Print… puts them on paper
                e(s.SetShouldPrintBackgrounds(true))?;
                // no date, title or address along the sheet's edges: the file is the document, not a printout of a page
                e(s.SetShouldPrintHeaderAndFooter(false))?;
                e(s.SetShouldPrintSelectionOnly(false))?;
                let core: ICoreWebView2_7 =
                    w.controller().CoreWebView2().map_err(|e| e.to_string())?.cast().map_err(|e| e.to_string())?;
                // the printer fills the sheet's margins with the WebView's own background, which is the window's
                // (dark at night, so it never flashes white): white paper while it prints, the window's colour after
                let controller: Option<ICoreWebView2Controller2> = w.controller().cast().ok();
                let mut was = COREWEBVIEW2_COLOR::default();
                let paper = controller.as_ref().filter(|c| c.DefaultBackgroundColor(&mut was).is_ok());
                if let Some(c) = paper {
                    let _ = c.SetDefaultBackgroundColor(COREWEBVIEW2_COLOR { A: 255, R: 255, G: 255, B: 255 });
                }
                let back = paper.cloned();
                let handler = PrintToPdfCompletedHandler::create(Box::new(move |res, ok| {
                    if let Some(c) = &back {
                        let _ = c.SetDefaultBackgroundColor(was);
                    }
                    let _ = tx2.send(match (res, ok) {
                        (Ok(()), true) => Ok(()),
                        (Err(e), _) => Err(e.to_string()),
                        _ => Err("print failed".into()),
                    });
                    Ok(())
                }));
                let printing = core.PrintToPdf(&target, s, &handler);
                if let (Err(_), Some(c)) = (&printing, paper) {
                    let _ = c.SetDefaultBackgroundColor(was);
                }
                printing.map_err(|e| e.to_string())
            })();
            if let Err(e) = started {
                let _ = tx.send(Err(e));
            }
        })
        .map_err(|e| e.to_string())?;
    // a long document takes a while; past five minutes something is wrong
    rx.recv_timeout(Duration::from_secs(300)).map_err(|_| "slow".to_string())?
}
