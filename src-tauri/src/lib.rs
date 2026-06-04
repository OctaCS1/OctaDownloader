mod dependency;
mod downloader;

use dependency::check_and_download_ytdlp;
use downloader::{
    get_video_info, download_media, select_directory, 
    get_default_downloads_dir, open_folder, cancel_download, ProcessManager
};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(ProcessManager {
            active_pids: std::sync::Arc::new(std::sync::Mutex::new(std::collections::HashMap::new())),
        })
        .invoke_handler(tauri::generate_handler![
            check_and_download_ytdlp,
            get_video_info,
            download_media,
            select_directory,
            get_default_downloads_dir,
            open_folder,
            cancel_download
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
