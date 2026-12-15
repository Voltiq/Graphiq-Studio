//! The Windows clipboard, for images. Pixels cross the IPC as raw bytes:
//! straight RGBA, with the width and height as two little-endian u32s in
//! front (read) or in the `width` / `height` headers (write).

#[cfg(not(windows))]
use std::borrow::Cow;
use std::time::Duration;

use arboard::Clipboard;
#[cfg(not(windows))]
use arboard::ImageData;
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
    tauri::async_runtime::spawn_blocking(move || write_image(width, height, bytes))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(windows)]
fn write_image(width: usize, height: usize, rgba: Vec<u8>) -> Result<(), String> {
    win::write(width, height, rgba)
}

#[cfg(not(windows))]
fn write_image(width: usize, height: usize, rgba: Vec<u8>) -> Result<(), String> {
    let mut clipboard = Clipboard::new().map_err(describe)?;
    clipboard.set_image(ImageData { width, height, bytes: Cow::Owned(rgba) }).map_err(describe)
}

/// The image on the clipboard, in `clipboard_read_image`'s layout, or None when there is none.
fn read_bytes() -> Result<Option<Vec<u8>>, String> {
    wait_for_clipboard()?;
    #[cfg(windows)]
    if let Some(own) = win::read_own()? {
        return Ok(Some(own));
    }
    let mut clipboard = Clipboard::new().map_err(describe)?;
    let image = match clipboard.get_image() {
        Ok(image) => image,
        Err(arboard::Error::ContentNotAvailable) => return Ok(None),
        Err(e) => return Err(describe(e)),
    };
    let (width, height, bytes) = (image.width, image.height, image.bytes);
    let mut out = Vec::with_capacity(8 + bytes.len());
    out.extend_from_slice(&(width as u32).to_le_bytes());
    out.extend_from_slice(&(height as u32).to_le_bytes());
    out.extend_from_slice(&bytes);
    Ok(Some(out))
}

/// The image on the clipboard: [width u32 LE][height u32 LE] then straight
/// RGBA, or the error "empty".
#[tauri::command]
pub async fn clipboard_read_image() -> Result<Response, String> {
    let bytes = tauri::async_runtime::spawn_blocking(read_bytes).await.map_err(|e| e.to_string())??;
    bytes.map(Response::new).ok_or_else(|| "empty".to_string())
}

#[derive(serde::Serialize)]
pub struct SharedImage {
    id: u32,
    width: u32,
    height: u32,
}

/// The image on the clipboard, in a shared buffer posted to the page with
/// `{"graphiqClipboard": id}`; None when there is none.
#[tauri::command]
pub async fn clipboard_read_shared(webview: tauri::Webview) -> Result<Option<SharedImage>, String> {
    let Some(bytes) = tauri::async_runtime::spawn_blocking(read_bytes).await.map_err(|e| e.to_string())?? else {
        return Ok(None);
    };
    let width = u32::from_le_bytes(bytes[0..4].try_into().unwrap());
    let height = u32::from_le_bytes(bytes[4..8].try_into().unwrap());
    let id = shared::post_copy_of(&webview, bytes, 8).await?;
    Ok(Some(SharedImage { id, width, height }))
}

/// A shared buffer of `size` bytes for the page to put an image in, posted
/// with `{"graphiqClipboard": id}`. `clipboard_write_shared` takes it back.
#[tauri::command]
pub async fn clipboard_shared_begin(webview: tauri::Webview, size: u64) -> Result<u32, String> {
    shared::post_writable(&webview, size).await
}

/// Puts the image the page wrote into shared buffer `id` on the clipboard.
#[tauri::command]
pub async fn clipboard_write_shared(webview: tauri::Webview, id: u32, width: u32, height: u32) -> Result<(), String> {
    let (width, height) = (width as usize, height as usize);
    let rgba = shared::take(&webview, id, width * height * 4).await?;
    tauri::async_runtime::spawn_blocking(move || write_image(width, height, rgba))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(windows)]
mod shared {
    //! WebView2 shared buffers. Their COM objects live on the webview's
    //! thread, so everything that touches them runs there (`on_ui`).

    use std::cell::RefCell;
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicU32, Ordering};

    use tauri::webview::PlatformWebview;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Environment12, ICoreWebView2SharedBuffer, ICoreWebView2_17, COREWEBVIEW2_SHARED_BUFFER_ACCESS,
        COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY, COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_WRITE,
    };
    use windows_core::{Interface, PCWSTR};

    /// What the page falls back on: the IPC.
    const UNSUPPORTED: &str = "unsupported";

    thread_local! {
        /// Buffers the page is writing into, by id (the webview's thread only).
        static WRITING: RefCell<HashMap<u32, ICoreWebView2SharedBuffer>> = RefCell::new(HashMap::new());
    }
    static NEXT: AtomicU32 = AtomicU32::new(1);

    async fn on_ui<T: Send + 'static>(
        webview: &tauri::Webview,
        f: impl FnOnce(&PlatformWebview) -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        let (tx, rx) = std::sync::mpsc::channel();
        webview
            .with_webview(move |pw| {
                let _ = tx.send(f(&pw));
            })
            .map_err(|e| e.to_string())?;
        tauri::async_runtime::spawn_blocking(move || rx.recv().map_err(|_| "The window closed.".to_string()))
            .await
            .map_err(|e| e.to_string())??
    }

    fn create(pw: &PlatformWebview, size: u64) -> Result<ICoreWebView2SharedBuffer, String> {
        if size == 0 {
            return Err(UNSUPPORTED.into());
        }
        let env: ICoreWebView2Environment12 = pw.environment().cast().map_err(|_| UNSUPPORTED.to_string())?;
        // SAFETY: a WebView2 call on the webview's thread.
        unsafe { env.CreateSharedBuffer(size) }.map_err(|e| format!("There isn't memory for the image ({}).", e.message()))
    }

    fn post(pw: &PlatformWebview, buf: &ICoreWebView2SharedBuffer, access: COREWEBVIEW2_SHARED_BUFFER_ACCESS, id: u32) -> Result<(), String> {
        let json: Vec<u16> = format!("{{\"graphiqClipboard\":{id}}}").encode_utf16().chain(Some(0)).collect();
        // SAFETY: WebView2 calls on the webview's thread; `json` outlives the call.
        unsafe {
            let core: ICoreWebView2_17 =
                pw.controller().CoreWebView2().map_err(|e| e.message())?.cast().map_err(|_| UNSUPPORTED.to_string())?;
            core.PostSharedBufferToScript(buf, access, PCWSTR::from_raw(json.as_ptr())).map_err(|e| e.message())
        }
    }

    /// Where the buffer's memory is, and its size. Mapped until Close.
    fn memory(buf: &ICoreWebView2SharedBuffer) -> Result<(*mut u8, usize), String> {
        let mut ptr = std::ptr::null_mut();
        let mut size = 0u64;
        // SAFETY: WebView2 calls on the webview's thread.
        unsafe {
            buf.Buffer(&mut ptr).map_err(|e| e.message())?;
            buf.Size(&mut size).map_err(|e| e.message())?;
        }
        Ok((ptr, size as usize))
    }

    /// Posts a read-only buffer holding `bytes[skip..]`. The page releases it.
    pub async fn post_copy_of(webview: &tauri::Webview, bytes: Vec<u8>, skip: usize) -> Result<u32, String> {
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        on_ui(webview, move |pw| {
            let data = &bytes[skip..];
            let buf = create(pw, data.len() as u64)?;
            let (ptr, size) = memory(&buf)?;
            if size < data.len() {
                return Err("There isn't memory for the image.".into());
            }
            // SAFETY: the buffer is open and at least `data.len()` bytes, and
            // the page can't see it until it is posted.
            unsafe { std::ptr::copy_nonoverlapping(data.as_ptr(), ptr, data.len()) };
            post(pw, &buf, COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY, id)
        })
        .await?;
        Ok(id)
    }

    pub async fn post_writable(webview: &tauri::Webview, size: u64) -> Result<u32, String> {
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        on_ui(webview, move |pw| {
            let buf = create(pw, size)?;
            post(pw, &buf, COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_WRITE, id)?;
            WRITING.with(|w| w.borrow_mut().insert(id, buf));
            Ok(())
        })
        .await?;
        Ok(id)
    }

    /// The first `len` bytes of buffer `id`, which is then closed.
    pub async fn take(webview: &tauri::Webview, id: u32, len: usize) -> Result<Vec<u8>, String> {
        on_ui(webview, move |_| {
            let buf = WRITING.with(|w| w.borrow_mut().remove(&id)).ok_or("The image went missing.")?;
            let out = memory(&buf).and_then(|(ptr, size)| {
                if size < len {
                    return Err("The image arrived the wrong size.".to_string());
                }
                // SAFETY: the buffer is open and at least `len` bytes; the page
                // has finished writing (it waits for this command).
                Ok(unsafe { std::slice::from_raw_parts(ptr, len) }.to_vec())
            });
            // SAFETY: a WebView2 call on the webview's thread, after the copy.
            let _ = unsafe { buf.Close() };
            out
        })
        .await
    }
}

#[cfg(not(windows))]
mod shared {
    const UNSUPPORTED: &str = "unsupported";
    pub async fn post_copy_of(_: &tauri::Webview, _: Vec<u8>, _: usize) -> Result<u32, String> {
        Err(UNSUPPORTED.into())
    }
    pub async fn post_writable(_: &tauri::Webview, _: u64) -> Result<u32, String> {
        Err(UNSUPPORTED.into())
    }
    pub async fn take(_: &tauri::Webview, _: u32, _: usize) -> Result<Vec<u8>, String> {
        Err(UNSUPPORTED.into())
    }
}

#[cfg(windows)]
mod win {
    //! Writing the formats directly. Everything slow (the PNG, the bitmap)
    //! happens before the clipboard is opened, so it is held only while the
    //! bytes are copied in, not for the encoding. Pasting back into Graphiq
    //! Studio reads the private format: the raw pixels, as they were.

    use super::{wait_for_clipboard, BUSY};
    use clipboard_win::{formats, raw, register_format};

    /// Graphiq Studio's own format: width and height as little-endian u32s,
    /// then straight RGBA, top row first: the layout `clipboard_read_image` returns.
    const OWN: &str = "Graphiq Studio image";

    pub fn write(width: usize, height: usize, rgba: Vec<u8>) -> Result<(), String> {
        let (png, dib) = std::thread::scope(|s| {
            let png = s.spawn(|| encode_png(width, height, &rgba));
            let dib = dibv5(width, height, &rgba);
            (png.join(), dib)
        });
        let png = png.map_err(|_| "The image couldn't be encoded.".to_string())??;
        let mut own = Vec::with_capacity(8 + rgba.len());
        own.extend_from_slice(&(width as u32).to_le_bytes());
        own.extend_from_slice(&(height as u32).to_le_bytes());
        own.extend_from_slice(&rgba);
        drop(rgba);

        let png_format = register_format("PNG").ok_or("The PNG clipboard format isn't available.")?;
        let own_format = register_format(OWN).ok_or("The clipboard format isn't available.")?;
        wait_for_clipboard()?;
        let _open = clipboard_win::Clipboard::new_attempts(10).map_err(|_| BUSY.to_string())?;
        raw::empty().map_err(|e| e.to_string())?;
        // Programs take the first format they know: PNG keeps transparency.
        raw::set_without_clear(png_format.get(), &png).map_err(|e| e.to_string())?;
        raw::set_without_clear(formats::CF_DIBV5, &dib).map_err(|e| e.to_string())?;
        raw::set_without_clear(own_format.get(), &own).map_err(|e| e.to_string())?;
        Ok(())
    }

    /// The image Graphiq Studio put on the clipboard, if that is what is there.
    pub fn read_own() -> Result<Option<Vec<u8>>, String> {
        let Some(format) = register_format(OWN) else { return Ok(None) };
        if !raw::is_format_avail(format.get()) {
            return Ok(None);
        }
        let _open = clipboard_win::Clipboard::new_attempts(10).map_err(|_| BUSY.to_string())?;
        let mut out = Vec::new();
        if raw::get_vec(format.get(), &mut out).is_err() || out.len() < 8 {
            return Ok(None);
        }
        let w = u32::from_le_bytes(out[0..4].try_into().unwrap()) as usize;
        let h = u32::from_le_bytes(out[4..8].try_into().unwrap()) as usize;
        // The system may round the block up; anything shorter isn't ours.
        if out.len() < 8 + w * h * 4 {
            return Ok(None);
        }
        out.truncate(8 + w * h * 4);
        Ok(Some(out))
    }

    fn encode_png(width: usize, height: usize, rgba: &[u8]) -> Result<Vec<u8>, String> {
        let mut out = Vec::with_capacity(rgba.len() / 4);
        let mut encoder = png::Encoder::new(&mut out, width as u32, height as u32);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::Fast);
        let mut writer = encoder.write_header().map_err(|e| e.to_string())?;
        writer.write_image_data(rgba).map_err(|e| e.to_string())?;
        writer.finish().map_err(|e| e.to_string())?;
        Ok(out)
    }

    /// A BITMAPV5HEADER and the pixels: bottom row first, BGRA, straight alpha.
    /// (A negative height would mean top row first, but Word can't paste that.)
    fn dibv5(width: usize, height: usize, rgba: &[u8]) -> Vec<u8> {
        const HEADER: usize = 124;
        let mut out = vec![0u8; HEADER + rgba.len()];
        let mut h = Vec::with_capacity(HEADER);
        for v in [HEADER as u32, width as u32, height as u32] {
            h.extend_from_slice(&v.to_le_bytes());
        }
        h.extend_from_slice(&1u16.to_le_bytes()); // planes
        h.extend_from_slice(&32u16.to_le_bytes()); // bits per pixel
        for v in [
            3u32, // BI_BITFIELDS
            rgba.len() as u32,
            0,
            0,
            0,
            0,
            0x00ff_0000, // red
            0x0000_ff00, // green
            0x0000_00ff, // blue
            0xff00_0000, // alpha
            0x7352_4742, // LCS_sRGB
        ] {
            h.extend_from_slice(&v.to_le_bytes());
        }
        h.extend_from_slice(&[0u8; 36]); // endpoints, unused with sRGB
        for v in [0u32, 0, 0, 4 /* LCS_GM_IMAGES */, 0, 0, 0] {
            h.extend_from_slice(&v.to_le_bytes());
        }
        debug_assert_eq!(h.len(), HEADER);
        out[..HEADER].copy_from_slice(&h);

        let row = width * 4;
        if row == 0 || height == 0 {
            return out;
        }
        let threads = std::thread::available_parallelism().map_or(4, |n| n.get()).min(16);
        let rows_each = height.div_ceil(threads).max(1);
        std::thread::scope(|s| {
            for (i, dst) in out[HEADER..].chunks_mut(rows_each * row).enumerate() {
                s.spawn(move || {
                    for (j, d) in dst.chunks_exact_mut(row).enumerate() {
                        // Row y from the bottom holds source row height - 1 - y.
                        let y = i * rows_each + j;
                        let src = &rgba[(height - 1 - y) * row..][..row];
                        for (d, s) in d.as_chunks_mut::<4>().0.iter_mut().zip(src.as_chunks::<4>().0) {
                            *d = [s[2], s[1], s[0], s[3]];
                        }
                    }
                });
            }
        });
        out
    }

    #[cfg(test)]
    mod tests {
        #[test]
        fn dib_is_bottom_up_bgra() {
            // 2 × 2: top row red, green; bottom row blue, half-transparent white.
            let rgba = [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 128];
            let dib = super::dibv5(2, 2, &rgba);
            assert_eq!(dib.len(), 124 + 16);
            assert_eq!(&dib[124..132], &[255, 0, 0, 255, 255, 255, 255, 128]);
            assert_eq!(&dib[132..140], &[0, 0, 255, 255, 0, 255, 0, 255]);
            let png = super::encode_png(2, 2, &rgba).unwrap();
            assert_eq!(&png[1..4], b"PNG");
        }
    }
}
