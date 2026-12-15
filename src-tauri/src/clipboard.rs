//! The Windows clipboard, for images. Pixels cross the IPC as raw bytes:
//! straight RGBA, with the width and height as two little-endian u32s in
//! front (read) or in the `width` / `height` headers (write).

use std::borrow::Cow;
use std::time::Duration;

use arboard::{Clipboard, ImageData};
use tauri::ipc::{InvokeBody, Request, Response};

fn header_u32(request: &Request<'_>, name: &str) -> Result<usize, String> {
    request
        .headers()
        .get(name)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<usize>().ok())
        .ok_or_else(|| format!("The image's {name} didn't arrive."))
}

const BUSY: &str = "Another program is using the clipboard. Try again in a moment.";

/// Whether the clipboard can be opened, trying for about half a second. When
/// another program keeps it open, arboard would keep trying for many seconds.
fn wait_for_clipboard() -> Result<(), String> {
    #[cfg(windows)]
    {
        for _ in 0..10 {
            if clipboard_win::Clipboard::new().is_ok() {
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        Err(BUSY.to_string())
    }
    #[cfg(not(windows))]
    Ok(())
}

fn describe(e: arboard::Error) -> String {
    match e {
        arboard::Error::ContentNotAvailable => "empty".to_string(),
        arboard::Error::ClipboardOccupied => BUSY.to_string(),
        other => other.to_string(),
    }
}

#[tauri::command]
pub async fn clipboard_write_image(request: Request<'_>) -> Result<(), String> {
    let width = header_u32(&request, "width")?;
    let height = header_u32(&request, "height")?;
    let bytes = match request.body() {
        InvokeBody::Raw(b) => b.clone(),
        InvokeBody::Json(_) => return Err("The image didn't arrive.".into()),
    };
    if bytes.len() != width * height * 4 {
        return Err("The image arrived the wrong size.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        wait_for_clipboard()?;
        let mut clipboard = Clipboard::new().map_err(describe)?;
        clipboard.set_image(ImageData { width, height, bytes: Cow::Owned(bytes) }).map_err(describe)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The image on the clipboard, or an error naming why there is none.
#[tauri::command]
pub async fn clipboard_read_image() -> Result<Response, String> {
    tauri::async_runtime::spawn_blocking(|| {
        wait_for_clipboard()?;
        let mut clipboard = Clipboard::new().map_err(describe)?;
        let image = clipboard.get_image().map_err(describe)?;
        let (width, height, bytes) = (image.width, image.height, image.bytes);
        let mut out = Vec::with_capacity(8 + bytes.len());
        out.extend_from_slice(&(width as u32).to_le_bytes());
        out.extend_from_slice(&(height as u32).to_le_bytes());
        out.extend_from_slice(&bytes);
        Ok(Response::new(out))
    })
    .await
    .map_err(|e| e.to_string())?
}
