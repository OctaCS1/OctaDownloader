use std::path::PathBuf;
use std::fs::File;
use std::io::Write;
use tauri::{AppHandle, Emitter, Manager};
use futures_util::StreamExt;

#[derive(Clone, serde::Serialize)]
pub struct SetupProgress {
    pub status: String, // "idle", "downloading", "ready", "error"
    pub progress: f64,  // 0.0 to 100.0
    pub message: String,
}

#[cfg(target_os = "windows")]
const YTDLP_FILENAME: &str = "yt-dlp.exe";
#[cfg(target_os = "macos")]
const YTDLP_FILENAME: &str = "yt-dlp_macos";
#[cfg(not(any(target_os = "windows", target_os = "macos")))]
const YTDLP_FILENAME: &str = "yt-dlp";

#[cfg(target_os = "windows")]
const YTDLP_URL: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe";
#[cfg(target_os = "macos")]
const YTDLP_URL: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos";
#[cfg(not(any(target_os = "windows", target_os = "macos")))]
const YTDLP_URL: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp";

pub fn get_ytdlp_path(app: &AppHandle) -> Result<PathBuf, String> {
    let app_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    Ok(app_dir.join(YTDLP_FILENAME))
}

#[tauri::command]
pub async fn check_and_download_ytdlp(app: AppHandle) -> Result<String, String> {
    let ytdlp_path = get_ytdlp_path(&app)?;
    let app_dir = ytdlp_path.parent().unwrap().to_path_buf();

    // Ensure app directory exists
    if !app_dir.exists() {
        std::fs::create_dir_all(&app_dir).map_err(|e| format!("Failed to create app data directory: {}", e))?;
    }

    // Emit checking status
    let _ = app.emit(
        "ytdlp-setup",
        SetupProgress {
            status: "checking".to_string(),
            progress: 0.0,
            message: "Checking for yt-dlp dependency...".to_string(),
        },
    );

    // If it exists, let's verify it by running --version
    if ytdlp_path.exists() {
        let output = std::process::Command::new(&ytdlp_path)
            .arg("--version")
            .output();

        if let Ok(out) = output {
            if out.status.success() {
                let version = String::from_utf8_lossy(&out.stdout).trim().to_string();
                let _ = app.emit(
                    "ytdlp-setup",
                    SetupProgress {
                        status: "ready".to_string(),
                        progress: 100.0,
                        message: format!("yt-dlp is ready (version {})", version),
                    },
                );
                return Ok(ytdlp_path.to_string_lossy().to_string());
            }
        }
    }

    // If it doesn't exist or is broken, let's download it
    let _ = app.emit(
        "ytdlp-setup",
        SetupProgress {
            status: "downloading".to_string(),
            progress: 0.0,
            message: "Downloading yt-dlp backend...".to_string(),
        },
    );

    let client = reqwest::Client::new();
    let response = client
        .get(YTDLP_URL)
        .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
        .send()
        .await
        .map_err(|e| format!("Failed to send request: {}", e))?;

    let total_size = response
        .content_length()
        .ok_or_else(|| "Failed to get content length of download".to_string())?;

    let mut file = File::create(&ytdlp_path)
        .map_err(|e| format!("Failed to create file for yt-dlp: {}", e))?;

    let mut downloaded: u64 = 0;
    let mut stream = response.bytes_stream();

    while let Some(item) = stream.next().await {
        let chunk = item.map_err(|e| format!("Error while downloading chunk: {}", e))?;
        file.write_all(&chunk)
            .map_err(|e| format!("Failed to write chunk to file: {}", e))?;
        
        downloaded += chunk.len() as u64;
        let progress = (downloaded as f64 / total_size as f64) * 100.0;
        
        let _ = app.emit(
            "ytdlp-setup",
            SetupProgress {
                status: "downloading".to_string(),
                progress,
                message: format!("Downloading yt-dlp... {:.1}%", progress),
            },
        );
    }

    // Set executable permissions on Unix platforms
    #[cfg(unix)]
    {
        use std::fs::Permissions;
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&ytdlp_path, Permissions::from_mode(0o755))
            .map_err(|e| format!("Failed to set executable permissions: {}", e))?;
    }

    let _ = app.emit(
        "ytdlp-setup",
        SetupProgress {
            status: "ready".to_string(),
            progress: 100.0,
            message: "yt-dlp downloaded and ready!".to_string(),
        },
    );

    Ok(ytdlp_path.to_string_lossy().to_string())
}
