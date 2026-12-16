//! Graphiq Studio: the Tauri commands the interface calls, and start-up.
//!
//! The interface draws and edits on the GPU; Rust reads and writes files (raw
//! bytes both ways, never JSON-encoded pixels) and hands over the files the app
//! was started with.

mod clipboard;
mod files;
mod fonts;
mod wintab;

use tauri::{Emitter, Manager};

/// Files named on the command line ("Open with Graphiq Studio", or a drop on the icon).
fn paths_from_args(args: &[String]) -> Vec<String> {
    args.iter()
        .skip(1)
        .filter(|a| !a.starts_with('-'))
        .filter(|a| std::path::Path::new(a).is_file())
        .cloned()
        .collect()
}

#[tauri::command]
fn startup_files() -> Vec<String> {
    paths_from_args(&std::env::args().collect::<Vec<_>>())
}

fn bring_to_front(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            // A second launch with files opens them here instead.
            let files = paths_from_args(&args);
            if !files.is_empty() {
                let _ = app.emit("open-files", files);
            }
            bring_to_front(app);
        }))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            startup_files,
            files::read_file,
            files::write_file,
            files::file_stat,
            clipboard::clipboard_write_image,
            clipboard::clipboard_read_image,
            clipboard::clipboard_read_shared,
            clipboard::clipboard_shared_begin,
            clipboard::clipboard_write_shared,
            fonts::list_fonts,
            wintab::wintab_start,
            wintab::wintab_stop,
            wintab::wintab_focus,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Graphiq Studio");
}
