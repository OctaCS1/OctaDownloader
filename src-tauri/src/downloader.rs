use std::process::{Command, Stdio};
use std::io::{BufReader, BufRead};
use std::path::PathBuf;
use std::sync::{Mutex, Arc};
use std::collections::HashMap;
use std::env;
use tauri::{AppHandle, Emitter, Manager, State};
use regex::Regex;
use serde_json::Value;
use crate::dependency::get_ytdlp_path;

pub struct ProcessManager {
    pub active_pids: Arc<Mutex<HashMap<String, u32>>>,
}

#[derive(Clone, serde::Serialize)]
pub struct DownloadProgress {
    pub id: String,
    pub progress: f64,
    pub speed: String,
    pub eta: String,
    pub status: String, // "downloading", "merging", "finished", "error"
    pub message: String,
}

#[derive(serde::Deserialize)]
pub struct DownloadArgs {
    pub id: String,
    pub url: String,
    pub format_id: String,
    pub output_dir: String,
    pub audio_only: bool,
    pub audio_format: String,
    pub video_container: String,
}

/// Build a rich PATH that includes common macOS locations where
/// Homebrew, nvm, etc. install binaries. macOS GUI apps inherit a
/// very minimal PATH (/usr/bin:/bin:/usr/sbin:/sbin) so yt-dlp
/// can't find node, ffmpeg, etc. without this.
fn get_enriched_path() -> String {
    let current = env::var("PATH").unwrap_or_default();
    let extra_dirs = [
        "/opt/homebrew/bin",
        "/opt/homebrew/sbin",
        "/usr/local/bin",
        "/usr/local/sbin",
        // Common nvm/fnm paths
        &format!("{}/.nvm/versions/node/*/bin", env::var("HOME").unwrap_or_default()),
        &format!("{}/.local/bin", env::var("HOME").unwrap_or_default()),
    ];
    let mut parts: Vec<&str> = current.split(':').collect();
    for dir in &extra_dirs {
        if !parts.contains(dir) {
            parts.push(dir);
        }
    }
    parts.join(":")
}

/// Find ffmpeg in the enriched PATH
fn find_ffmpeg() -> Option<String> {
    let candidates = [
        "/opt/homebrew/bin/ffmpeg",
        "/usr/local/bin/ffmpeg",
    ];
    for c in &candidates {
        if std::path::Path::new(c).exists() {
            // Return the directory, not the binary – yt-dlp expects the folder
            return std::path::Path::new(c)
                .parent()
                .map(|p| p.to_string_lossy().to_string());
        }
    }
    None
}

/// Find node in the enriched PATH
fn find_node() -> Option<String> {
    let candidates = [
        "/opt/homebrew/bin/node",
        "/usr/local/bin/node",
    ];
    for c in &candidates {
        if std::path::Path::new(c).exists() {
            return Some(c.to_string());
        }
    }
    None
}

/// Apply common environment and flags to every yt-dlp Command so
/// it can locate node (JS runtime) and ffmpeg regardless of how
/// the process was launched.
fn apply_common_env(cmd: &mut Command) {
    cmd.env("PATH", get_enriched_path());

    // Tell yt-dlp to use node as its JS runtime (deno is default but
    // node is far more common on dev machines).
    if let Some(node_path) = find_node() {
        cmd.arg("--js-runtimes");
        cmd.arg(format!("node:{}", node_path));
    }

    // Point yt-dlp at ffmpeg so it can merge formats & convert audio
    if let Some(ffmpeg_dir) = find_ffmpeg() {
        cmd.arg("--ffmpeg-location");
        cmd.arg(&ffmpeg_dir);
    }
}

fn resolve_ytdlp_command(app: &AppHandle) -> Result<PathBuf, String> {
    let local_path = get_ytdlp_path(app)?;
    if local_path.exists() {
        return Ok(local_path);
    }
    
    // Check if ytdlp is in system PATH (use enriched PATH)
    let output = Command::new("yt-dlp")
        .env("PATH", get_enriched_path())
        .arg("--version")
        .output();

    if let Ok(out) = output {
        if out.status.success() {
            return Ok(PathBuf::from("yt-dlp"));
        }
    }

    Err("yt-dlp binary not found. Please wait for dependency setup to complete.".to_string())
}

#[tauri::command]
pub async fn get_video_info(app: AppHandle, url: String) -> Result<Value, String> {
    let ytdlp_path = resolve_ytdlp_command(&app)?;

    tokio::task::spawn_blocking(move || {
        let mut cmd = Command::new(&ytdlp_path);
        apply_common_env(&mut cmd);
        cmd.arg("-J")
            .arg("--flat-playlist")
            .arg(&url);
        let output = cmd.output()
            .map_err(|e| format!("Failed to execute command: {}", e))?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!("yt-dlp error: {}", stderr));
        }

        let stdout_str = String::from_utf8_lossy(&output.stdout);
        let parsed: Value = serde_json::from_str(&stdout_str)
            .map_err(|e| format!("Failed to parse JSON: {}", e))?;

        Ok(parsed)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub async fn download_media(
    app: AppHandle,
    state: State<'_, ProcessManager>,
    args: DownloadArgs
) -> Result<(), String> {
    let ytdlp_path = resolve_ytdlp_command(&app)?;
    let id = args.id.clone();
    
    let format_arg = if args.format_id.is_empty() {
        "bestvideo+bestaudio/best".to_string()
    } else {
        args.format_id.clone()
    };

    // Output template: output_dir/title.extension
    let output_path = PathBuf::from(&args.output_dir).join("%(title)s.%(ext)s");
    let output_template = output_path.to_string_lossy().to_string();

    let active_pids = state.active_pids.clone();

    tokio::task::spawn_blocking(move || {
        let mut cmd = Command::new(&ytdlp_path);
        apply_common_env(&mut cmd);
        cmd.arg("--newline");
        cmd.arg("--progress");
        
        if args.audio_only {
            cmd.arg("-x");
            cmd.arg("--audio-format");
            cmd.arg(&args.audio_format);
            cmd.arg("--audio-quality");
            cmd.arg("0");
        } else {
            cmd.arg("-f");
            cmd.arg(&format_arg);
            if !args.video_container.is_empty() {
                cmd.arg("--merge-output-format");
                cmd.arg(&args.video_container);
            }
        }
        
        cmd.arg("-o");
        cmd.arg(&output_template);
        cmd.arg(&args.url);

        cmd.stdout(Stdio::piped());
        cmd.stderr(Stdio::piped());

        let mut child = cmd.spawn().map_err(|e| format!("Failed to spawn download process: {}", e))?;
        let pid = child.id();

        // Register PID in active pids map
        if let Ok(mut pids) = active_pids.lock() {
            pids.insert(id.clone(), pid);
        }

        let stdout = child.stdout.take().ok_or("Failed to capture stdout")?;
        let stderr = child.stderr.take().ok_or("Failed to capture stderr")?;

        // Spawn a background thread to drain stderr concurrently and avoid pipe deadlocks!
        let err_accumulator = Arc::new(Mutex::new(String::new()));
        let err_accumulator_clone = err_accumulator.clone();
        std::thread::spawn(move || {
            let reader = BufReader::new(stderr);
            for line in reader.lines() {
                if let Ok(l) = line {
                    if let Ok(mut acc) = err_accumulator_clone.lock() {
                        acc.push_str(&l);
                        acc.push('\n');
                    }
                }
            }
        });

        let reader = BufReader::new(stdout);
        
        // Match progress output
        let progress_regex = Regex::new(
            r"\[download\]\s+([0-9.]+)%\s+of\s+~?([^\s]+)\s+at\s+([^\s]+)\s+ETA\s+([^\s]+)"
        ).unwrap();

        // Match destination file output
        let dest_regex = Regex::new(r"\[download\] Destination: (.+)").unwrap();

        for line in reader.lines() {
            if let Ok(l) = line {
                if let Some(caps) = progress_regex.captures(&l) {
                    let progress: f64 = caps.get(1).unwrap().as_str().parse().unwrap_or(0.0);
                    let size = caps.get(2).unwrap().as_str().to_string();
                    let speed = caps.get(3).unwrap().as_str().to_string();
                    let eta = caps.get(4).unwrap().as_str().to_string();

                    let _ = app.emit(
                        "download-progress",
                        DownloadProgress {
                            id: id.clone(),
                            progress,
                            speed,
                            eta,
                            status: "downloading".to_string(),
                            message: format!("Size: {}", size),
                        },
                    );
                } else if l.contains("[Merger]") || l.contains("Merging formats") {
                    let _ = app.emit(
                        "download-progress",
                        DownloadProgress {
                            id: id.clone(),
                            progress: 99.0,
                            speed: "0 B/s".to_string(),
                            eta: "00:00".to_string(),
                            status: "merging".to_string(),
                            message: "Merging audio and video...".to_string(),
                        },
                    );
                } else if let Some(caps) = dest_regex.captures(&l) {
                    let dest = caps.get(1).unwrap().as_str().to_string();
                    let filename = PathBuf::from(dest)
                        .file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .to_string();

                    let _ = app.emit(
                        "download-progress",
                        DownloadProgress {
                            id: id.clone(),
                            progress: 0.0,
                            speed: "Connecting...".to_string(),
                            eta: "--:--".to_string(),
                            status: "downloading".to_string(),
                            message: filename,
                        },
                    );
                }
            }
        }

        let status = child.wait().map_err(|e| format!("Failed to wait for process: {}", e))?;

        // Check if download was cancelled by looking if the PID was removed
        let was_cancelled = {
            if let Ok(pids) = active_pids.lock() {
                !pids.contains_key(&id)
            } else {
                false
            }
        };

        if was_cancelled {
            let _ = app.emit(
                "download-progress",
                DownloadProgress {
                    id: id.clone(),
                    progress: 0.0,
                    speed: "0 B/s".to_string(),
                    eta: "00:00".to_string(),
                    status: "error".to_string(),
                    message: "Download cancelled".to_string(),
                },
            );
            return Ok(());
        }

        // Clean up from active map since it finished normally
        if let Ok(mut pids) = active_pids.lock() {
            pids.remove(&id);
        }

        if status.success() {
            let _ = app.emit(
                "download-progress",
                DownloadProgress {
                    id: id.clone(),
                    progress: 100.0,
                    speed: "0 B/s".to_string(),
                    eta: "00:00".to_string(),
                    status: "finished".to_string(),
                    message: "Download complete".to_string(),
                },
            );
            Ok(())
        } else {
            // Get accumulated stderr contents
            let error_string = if let Ok(acc) = err_accumulator.lock() {
                let s = acc.trim().to_string();
                if s.is_empty() {
                    "Process exited with non-zero status".to_string()
                } else {
                    s
                }
            } else {
                "Process exited with non-zero status".to_string()
            };

            let _ = app.emit(
                "download-progress",
                DownloadProgress {
                    id: id.clone(),
                    progress: 0.0,
                    speed: "0 B/s".to_string(),
                    eta: "00:00".to_string(),
                    status: "error".to_string(),
                    message: error_string.clone(),
                },
            );
            Err(error_string)
        }
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub fn cancel_download(id: String, state: State<'_, ProcessManager>) -> Result<(), String> {
    let pid = {
        let mut pids = state.active_pids.lock().map_err(|e| e.to_string())?;
        pids.remove(&id)
    };

    if let Some(pid_val) = pid {
        #[cfg(target_os = "windows")]
        {
            let _ = Command::new("taskkill")
                .args(&["/F", "/PID", &pid_val.to_string()])
                .spawn();
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = Command::new("kill")
                .arg("-9")
                .arg(&pid_val.to_string())
                .spawn();
        }
        Ok(())
    } else {
        Err("Process not found or already finished".to_string())
    }
}

#[tauri::command]
pub async fn select_directory(app: AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let folder = app.dialog().file().blocking_pick_folder();
    match folder {
        Some(file_path) => {
            let path_buf = file_path.into_path().map_err(|e| e.to_string())?;
            Ok(Some(path_buf.to_string_lossy().to_string()))
        }
        None => Ok(None),
    }
}

#[tauri::command]
pub fn get_default_downloads_dir(app: AppHandle) -> Result<String, String> {
    let path = app.path().download_dir().map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn open_folder(path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}
