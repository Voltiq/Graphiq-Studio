//! Reading and writing files as raw bytes.
//!
//! Images are decoded and encoded in the interface (the web view's own codecs
//! for PNG, JPEG, WebP, AVIF, BMP and GIF), so Rust only moves bytes: a read
//! returns them as a binary IPC response, a write takes them as the raw request
//! body, with the destination in a header. Writes go to a temporary file next to
//! the target first and replace it only when complete, so a failed save never
//! leaves half a file behind.

use serde::Serialize;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use tauri::ipc::{InvokeBody, Request, Response};

fn describe(path: &Path, e: std::io::Error) -> String {
    let name = path.display();
    match e.kind() {
        std::io::ErrorKind::NotFound => format!("“{name}” doesn't exist any more."),
        std::io::ErrorKind::PermissionDenied => format!("Windows doesn't allow access to “{name}”."),
        _ => format!("“{name}” couldn't be read or written: {e}"),
    }
}

#[tauri::command]
pub async fn read_file(path: String) -> Result<Response, String> {
    let p = PathBuf::from(&path);
    tauri::async_runtime::spawn_blocking(move || fs::read(&p).map_err(|e| describe(&p, e)))
        .await
        .map_err(|e| e.to_string())?
        .map(Response::new)
}

/// Percent-decodes the `path` header (paths can hold any Unicode).
fn header_path(request: &Request) -> Result<PathBuf, String> {
    let raw = request
        .headers()
        .get("path")
        .and_then(|v| v.to_str().ok())
        .ok_or("No destination was given.")?;
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).map_err(|e| e.to_string())?;
            out.push(u8::from_str_radix(hex, 16).map_err(|e| e.to_string())?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    Ok(PathBuf::from(String::from_utf8(out).map_err(|e| e.to_string())?))
}

/// Writes `bytes` to `path` through a temporary file in the same folder.
pub fn write_atomically(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let dir = path.parent().filter(|d| !d.as_os_str().is_empty()).unwrap_or(Path::new("."));
    let name = path.file_name().ok_or("The file has no name.")?.to_string_lossy().to_string();
    let tmp = dir.join(format!(".{name}.graphiq-saving"));
    let result = (|| -> std::io::Result<()> {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        fs::rename(&tmp, path)
    })();
    if let Err(e) = result {
        let _ = fs::remove_file(&tmp);
        return Err(describe(path, e));
    }
    Ok(())
}

#[tauri::command]
pub async fn write_file(request: Request<'_>) -> Result<(), String> {
    let path = header_path(&request)?;
    let bytes = match request.body() {
        InvokeBody::Raw(b) => b.clone(),
        InvokeBody::Json(_) => return Err("The file's contents didn't arrive.".into()),
    };
    tauri::async_runtime::spawn_blocking(move || write_atomically(&path, &bytes))
        .await
        .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
pub struct Stat {
    size: u64,
    /// Milliseconds since 1970.
    modified: u64,
}

#[tauri::command]
pub fn file_stat(path: String) -> Result<Stat, String> {
    let p = PathBuf::from(&path);
    let meta = fs::metadata(&p).map_err(|e| describe(&p, e))?;
    let modified = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    Ok(Stat { size: meta.len(), modified })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_through_a_temporary_file() {
        let dir = std::env::temp_dir().join(format!("graphiq-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let target = dir.join("a picture ü.png");
        write_atomically(&target, b"first").unwrap();
        write_atomically(&target, b"second").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"second");
        let leftovers: Vec<_> = fs::read_dir(&dir).unwrap().filter_map(|e| e.ok()).filter(|e| e.file_name().to_string_lossy().contains("graphiq-saving")).collect();
        assert!(leftovers.is_empty());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn missing_file_says_so() {
        let p = Path::new("Z:/definitely/not/here.png");
        let e = describe(p, std::io::Error::from(std::io::ErrorKind::NotFound));
        assert!(e.contains("doesn't exist"));
    }
}
