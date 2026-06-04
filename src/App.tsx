import { useState, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { 
  Download, 
  Settings as SettingsIcon, 
  List, 
  Link as LinkIcon, 
  Clipboard, 
  Folder, 
  CheckCircle2, 
  XCircle, 
  FolderOpen,
  RefreshCw,
  AlertCircle,
  ChevronDown,
  ChevronUp,
  Music,
  Film,
  Clock,
  Layers
} from "lucide-react";
import "./App.css";

interface SetupStatus {
  status: string;
  progress: number;
  message: string;
}

interface PlaylistEntry {
  title: string;
  url: string;
  duration?: number;
  id: string;
}

interface ResolvedUrlData {
  _type?: "playlist" | "video";
  title: string;
  thumbnail?: string;
  thumbnails?: { url: string }[];
  duration?: number;
  webpage_url?: string;
  uploader?: string;
  entries?: PlaylistEntry[];
}

interface QueueItem {
  id: string;
  url: string;
  title: string;
  thumbnail: string;
  progress: number;
  speed: string;
  eta: string;
  status: "pending" | "downloading" | "merging" | "finished" | "error";
  message: string;
  outputDir: string;
  // Format configurations
  audioOnly: boolean;
  audioFormat: string;
  videoContainer: string;
  resolution: string;
}

function App() {
  const [activeTab, setActiveTab] = useState<"home" | "queue" | "settings">("home");
  const [setupStatus, setSetupStatus] = useState<SetupStatus>({
    status: "idle",
    progress: 0,
    message: "Initializing..."
  });
  
  // Input URL and Info Resolution
  const [urlInput, setUrlInput] = useState("");
  const [resolving, setResolving] = useState(false);
  const [resolvedData, setResolvedData] = useState<ResolvedUrlData | null>(null);
  const [playlistExpanded, setPlaylistExpanded] = useState(false);
  
  // App Config Settings (States)
  const [outputDir, setOutputDir] = useState("");
  const [toastMessage, setToastMessage] = useState("");

  const [downloadType, setDownloadType] = useState<"video" | "audio">(() => {
    return (localStorage.getItem("octadownloader_download_type") as "video" | "audio") || "video";
  });
  const [videoResolution, setVideoResolution] = useState<string>(() => {
    return localStorage.getItem("octadownloader_video_resolution") || "best";
  });
  const [videoContainer, setVideoContainer] = useState<string>(() => {
    return localStorage.getItem("octadownloader_video_container") || "mp4";
  });
  const [audioFormat, setAudioFormat] = useState<string>(() => {
    return localStorage.getItem("octadownloader_audio_format") || "mp3";
  });
  const [maxConcurrent, setMaxConcurrent] = useState<number>(() => {
    const saved = localStorage.getItem("octadownloader_max_concurrent");
    return saved ? parseInt(saved, 10) : 2;
  });

  // Persist settings changes
  useEffect(() => {
    localStorage.setItem("octadownloader_download_type", downloadType);
    localStorage.setItem("octadownloader_video_resolution", videoResolution);
    localStorage.setItem("octadownloader_video_container", videoContainer);
    localStorage.setItem("octadownloader_audio_format", audioFormat);
    localStorage.setItem("octadownloader_max_concurrent", maxConcurrent.toString());
  }, [downloadType, videoResolution, videoContainer, audioFormat, maxConcurrent]);

  // Download Queue (saved to local storage)
  const [downloadQueue, setDownloadQueue] = useState<QueueItem[]>(() => {
    const saved = localStorage.getItem("octadownloader_queue");
    return saved ? JSON.parse(saved) : [];
  });

  // Persist download queue changes
  useEffect(() => {
    localStorage.setItem("octadownloader_queue", JSON.stringify(downloadQueue));
  }, [downloadQueue]);

  // Load output directory or fetch default on mount
  useEffect(() => {
    const savedDir = localStorage.getItem("octadownloader_output_dir");
    if (savedDir) {
      setOutputDir(savedDir);
    } else {
      invoke<string>("get_default_downloads_dir")
        .then((dir) => {
          setOutputDir(dir);
          localStorage.setItem("octadownloader_output_dir", dir);
        })
        .catch((err) => console.error("Error getting downloads directory:", err));
    }
  }, []);

  // Run Backend Dependency Check
  useEffect(() => {
    const setupListener = listen<SetupStatus>("ytdlp-setup", (event) => {
      setSetupStatus(event.payload);
    });

    invoke<string>("check_and_download_ytdlp")
      .then((path) => {
        console.log("yt-dlp initialized at path:", path);
        setSetupStatus({
          status: "ready",
          progress: 100,
          message: "Ready"
        });
      })
      .catch((err) => {
        console.error("Dependency check failed:", err);
        setSetupStatus({
          status: "error",
          progress: 0,
          message: `Setup failed: ${err}`
        });
      });

    return () => {
      setupListener.then((unlisten) => unlisten());
    };
  }, []);

  // Monitor Active Downloads Progress Events
  useEffect(() => {
    const progressListener = listen<{
      id: string;
      progress: number;
      speed: string;
      eta: string;
      status: "pending" | "downloading" | "merging" | "finished" | "error";
      message: string;
    }>("download-progress", (event) => {
      const payload = event.payload;
      setDownloadQueue((prevQueue) =>
        prevQueue.map((item) => {
          if (item.id === payload.id) {
            return {
              ...item,
              progress: payload.progress,
              speed: payload.speed,
              eta: payload.eta,
              status: payload.status,
              message: payload.message || item.message
            };
          }
          return item;
        })
      );
    });

    return () => {
      progressListener.then((unlisten) => unlisten());
    };
  }, []);

  // background download scheduler (concurrency monitor)
  useEffect(() => {
    // 1. Check how many are currently downloading/merging
    const activeCount = downloadQueue.filter(
      (item) => item.status === "downloading" || item.status === "merging"
    ).length;

    // 2. If room, grab next pending item
    if (activeCount < maxConcurrent) {
      const nextPending = downloadQueue.find((item) => item.status === "pending");
      if (nextPending) {
        // Change status to downloading immediately to block scheduler overlap
        setDownloadQueue((prev) =>
          prev.map((item) =>
            item.id === nextPending.id
              ? { ...item, status: "downloading", message: "Connecting to media stream..." }
              : item
          )
        );

        // Start backend command execution asynchronously
        triggerBackendDownload(nextPending);
      }
    }
  }, [downloadQueue, maxConcurrent]);

  // Execute download_media subcommand
  const triggerBackendDownload = async (item: QueueItem) => {
    // Generate resolution string
    let formatArg = "bestvideo+bestaudio/best";
    if (!item.audioOnly) {
      if (item.resolution === "2160p") formatArg = "bestvideo[height<=2160]+bestaudio/best";
      else if (item.resolution === "1440p") formatArg = "bestvideo[height<=1440]+bestaudio/best";
      else if (item.resolution === "1080p") formatArg = "bestvideo[height<=1080]+bestaudio/best";
      else if (item.resolution === "720p") formatArg = "bestvideo[height<=720]+bestaudio/best";
      else if (item.resolution === "480p") formatArg = "bestvideo[height<=480]+bestaudio/best";
    }

    try {
      await invoke("download_media", {
        args: {
          id: item.id,
          url: item.url,
          format_id: formatArg,
          output_dir: item.outputDir,
          audio_only: item.audioOnly || false,
          audio_format: item.audioFormat || "mp3",
          video_container: item.videoContainer || "mp4"
        }
      });
    } catch (err) {
      console.error("Failed executing download in backend:", err);
      setDownloadQueue((prev) =>
        prev.map((q) =>
          q.id === item.id
            ? { ...q, status: "error", message: `Startup failed: ${String(err)}` }
            : q
        )
      );
    }
  };

  // Format Duration helper
  const formatDuration = (seconds?: number) => {
    if (!seconds) return "0:00";
    const hrs = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);
    if (hrs > 0) {
      return `${hrs}:${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
    }
    return `${mins}:${secs.toString().padStart(2, "0")}`;
  };

  // Read from Clipboard helper
  const handlePaste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      setUrlInput(text);
      showToast("URL pasted from clipboard");
    } catch (err) {
      showToast("Failed to read clipboard");
    }
  };

  // Toast notifier
  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage("");
    }, 3000);
  };

  // Pick folder dialogue
  const selectDirectory = async () => {
    try {
      const result = await invoke<string | null>("select_directory");
      if (result) {
        setOutputDir(result);
        localStorage.setItem("octadownloader_output_dir", result);
        showToast("Output directory updated");
      }
    } catch (err) {
      showToast(`Error choosing folder: ${err}`);
    }
  };

  // Analyze URL Command
  const resolveUrl = async () => {
    if (!urlInput.trim()) return;
    setResolving(true);
    setResolvedData(null);
    setPlaylistExpanded(false);
    try {
      const info = await invoke<ResolvedUrlData>("get_video_info", { url: urlInput });
      setResolvedData(info);
      showToast(info._type === "playlist" ? "Playlist resolved" : "Video resolved");
    } catch (err) {
      showToast(`Analysis failed: ${err}`);
    } finally {
      setResolving(false);
    }
  };

  // Start single video download (adds it as pending)
  const queueVideoDownload = () => {
    if (!resolvedData || !outputDir) return;

    const downloadId = Date.now().toString();
    const newQueueItem: QueueItem = {
      id: downloadId,
      url: resolvedData.webpage_url || urlInput,
      title: resolvedData.title,
      thumbnail: resolvedData.thumbnail || resolvedData.thumbnails?.[0]?.url || "",
      progress: 0,
      speed: "In Queue...",
      eta: "--:--",
      status: "pending",
      message: "Pending download slot...",
      outputDir: outputDir,
      audioOnly: downloadType === "audio",
      audioFormat,
      videoContainer,
      resolution: videoResolution
    };

    setDownloadQueue((prev) => [newQueueItem, ...prev]);
    setActiveTab("queue");
    setResolvedData(null);
    setUrlInput("");
    showToast("Added to download queue");
  };

  // Start playlist download (adds all entries as pending)
  const queuePlaylistDownload = () => {
    if (!resolvedData || !resolvedData.entries || !outputDir) return;

    const entries = resolvedData.entries;
    const fallbackThumbnail = resolvedData.thumbnail || resolvedData.thumbnails?.[0]?.url || "";
    const playlistTimestamp = Date.now();

    const newQueueItems: QueueItem[] = entries.map((entry, index) => ({
      id: `${playlistTimestamp}-${index}`,
      url: entry.url,
      title: entry.title,
      thumbnail: fallbackThumbnail,
      progress: 0,
      speed: "In Queue...",
      eta: "--:--",
      status: "pending",
      message: "Pending download slot...",
      outputDir: outputDir,
      audioOnly: downloadType === "audio",
      audioFormat,
      videoContainer,
      resolution: videoResolution
    }));

    setDownloadQueue((prev) => [...newQueueItems, ...prev]);
    setActiveTab("queue");
    setResolvedData(null);
    setUrlInput("");
    showToast(`Added ${entries.length} videos to queue`);
  };

  // Open directory containing downloaded file
  const handleOpenFolder = async (path: string) => {
    try {
      await invoke("open_folder", { path });
      showToast("Opening folder...");
    } catch (err) {
      showToast(`Failed to open folder: ${err}`);
    }
  };

  // Clear item from list
  const handleRemoveQueueItem = (id: string) => {
    setDownloadQueue((prev) => prev.filter((item) => item.id !== id));
    showToast("Removed from queue list");
  };

  const handleCancelDownload = async (id: string) => {
    try {
      await invoke("cancel_download", { id });
      showToast("Download cancelled");
    } catch (err) {
      console.warn("Failed to cancel process in backend (it might not be active):", err);
      showToast("Process not running. Clearing card...");
    } finally {
      // Force transition to error/cancelled status in UI to allow user to clear the card
      setDownloadQueue((prev) =>
        prev.map((item) =>
          item.id === id
            ? { ...item, status: "error", message: "Download cancelled" }
            : item
        )
      );
    }
  };

  // Clear all completed downloads
  const handleClearFinished = () => {
    setDownloadQueue((prev) => prev.filter((item) => item.status !== "finished" && item.status !== "error"));
    showToast("Completed items cleared");
  };

  return (
    <div className="app-container">
      {/* 1. Setup Dependency Overlay on First Launch */}
      {setupStatus.status !== "ready" && (
        <div className="setup-overlay">
          <div className="setup-logo">OctaDownloader</div>
          {setupStatus.status === "error" ? (
            <div style={{ maxWidth: "450px" }}>
              <AlertCircle size={40} color="var(--color-error)" style={{ marginBottom: "1rem" }} />
              <p style={{ color: "var(--color-error)", marginBottom: "1.5rem" }}>{setupStatus.message}</p>
              <button 
                className="resolve-btn" 
                style={{ margin: "0 auto" }} 
                onClick={() => window.location.reload()}
              >
                <RefreshCw size={16} /> Retry Setup
              </button>
            </div>
          ) : (
            <>
              <div className="setup-progress-container">
                <div 
                  className="setup-progress-bar" 
                  style={{ width: `${setupStatus.progress}%` }}
                ></div>
              </div>
              <div className="setup-message">{setupStatus.message}</div>
            </>
          )}
        </div>
      )}

      {/* 2. Main Desktop UI */}
      <header className="app-header">
        <div className="brand-title">OctaDownloader</div>
        <nav className="nav-tabs">
          <button 
            className={`nav-tab ${activeTab === "home" ? "active" : ""}`}
            onClick={() => setActiveTab("home")}
          >
            <LinkIcon size={14} style={{ marginRight: "6px", verticalAlign: "middle" }} />
            Download
          </button>
          <button 
            className={`nav-tab ${activeTab === "queue" ? "active" : ""}`}
            onClick={() => setActiveTab("queue")}
          >
            <List size={14} style={{ marginRight: "6px", verticalAlign: "middle" }} />
            Queue
            {downloadQueue.filter((item) => item.status === "pending" || item.status === "downloading" || item.status === "merging").length > 0 && (
              <span style={{
                marginLeft: "6px",
                background: "var(--color-champagne-primary)",
                color: "var(--color-bg-pure)",
                fontSize: "0.65rem",
                padding: "1px 6px",
                borderRadius: "10px",
                fontWeight: "bold"
              }}>
                {downloadQueue.filter((item) => item.status === "pending" || item.status === "downloading" || item.status === "merging").length}
              </span>
            )}
          </button>
          <button 
            className={`nav-tab ${activeTab === "settings" ? "active" : ""}`}
            onClick={() => setActiveTab("settings")}
          >
            <SettingsIcon size={14} style={{ marginRight: "6px", verticalAlign: "middle" }} />
            Settings
          </button>
        </nav>
      </header>

      <main className="app-body">
        {/* Toast Notifier */}
        {toastMessage && <div className="toast">{toastMessage}</div>}

        {/* HOME VIEW: URL RESOLVER */}
        {activeTab === "home" && (
          <div style={{ animation: "fadeIn 0.3s ease" }}>
            <div className="input-row">
              <div className="url-input-container">
                <input 
                  type="text" 
                  className="url-input"
                  placeholder="Paste URL (video or playlist) here..." 
                  value={urlInput}
                  onChange={(e) => setUrlInput(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && resolveUrl()}
                  disabled={resolving}
                />
                <LinkIcon className="url-icon" />
              </div>
              <button className="paste-btn" onClick={handlePaste} disabled={resolving} title="Paste from clipboard">
                <Clipboard size={16} /> Paste
              </button>
              <button 
                className="resolve-btn" 
                onClick={resolveUrl} 
                disabled={resolving || !urlInput.trim()}
              >
                {resolving ? (
                  <div className="loading-spinner"></div>
                ) : (
                  <>Analyze</>
                )}
              </button>
            </div>

            {/* Resolved Metadata Card */}
            {resolvedData && (
              <div className="video-card">
                <div className="video-card-main">
                  <div className="thumbnail-container">
                    <img 
                      src={resolvedData.thumbnail || resolvedData.thumbnails?.[0]?.url || ""} 
                      alt={resolvedData.title} 
                      className="thumbnail-img" 
                    />
                    {resolvedData._type !== "playlist" && (
                      <span className="duration-tag">{formatDuration(resolvedData.duration)}</span>
                    )}
                  </div>
                  
                  <div className="video-details">
                    <div>
                      <h3 className="video-title">{resolvedData.title}</h3>
                      <div className="video-uploader">
                        {resolvedData._type === "playlist" ? "Playlist" : "Video"} • {resolvedData.uploader || "Unknown Creator"}
                      </div>
                    </div>

                    {/* Active Formats Summary */}
                    <div style={{ display: "flex", gap: "0.5rem", marginBottom: "1rem" }}>
                      <span className="queue-status-tag" style={{ display: "inline-flex", alignItems: "center", gap: "0.25rem", fontSize: "0.7rem", padding: "0.15rem 0.4rem" }}>
                        {downloadType === "video" ? <Film size={12} /> : <Music size={12} />}
                        {downloadType.toUpperCase()}
                      </span>
                      {downloadType === "video" ? (
                        <>
                          <span className="queue-status-tag" style={{ fontSize: "0.7rem", padding: "0.15rem 0.4rem" }}>
                            {videoResolution === "best" ? "Best Quality" : videoResolution}
                          </span>
                          <span className="queue-status-tag" style={{ fontSize: "0.7rem", padding: "0.15rem 0.4rem" }}>
                            {videoContainer.toUpperCase()}
                          </span>
                        </>
                      ) : (
                        <span className="queue-status-tag" style={{ fontSize: "0.7rem", padding: "0.15rem 0.4rem" }}>
                          {audioFormat.toUpperCase()} (Converted)
                        </span>
                      )}
                    </div>

                    <div className="download-controls">
                      {resolvedData._type === "playlist" ? (
                        <button className="resolve-btn" onClick={queuePlaylistDownload}>
                          <Layers size={16} /> Download Playlist ({resolvedData.entries?.length || 0} items)
                        </button>
                      ) : (
                        <button className="resolve-btn" onClick={queueVideoDownload}>
                          <Download size={16} /> Download Video
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Collapsible Playlist Items Index */}
                {resolvedData._type === "playlist" && resolvedData.entries && (
                  <div className="playlist-details">
                    <div 
                      className="playlist-toggle"
                      onClick={() => setPlaylistExpanded(!playlistExpanded)}
                    >
                      <span>Show Playlist Index ({resolvedData.entries.length} items)</span>
                      {playlistExpanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                    </div>

                    {playlistExpanded && (
                      <div className="playlist-entries">
                        {resolvedData.entries.map((entry, index) => (
                          <div className="playlist-entry-row" key={entry.id || index}>
                            <span className="playlist-entry-index">{index + 1}</span>
                            <span className="playlist-entry-title">{entry.title}</span>
                            {entry.duration && (
                              <span className="playlist-entry-duration">{formatDuration(entry.duration)}</span>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {!resolvedData && !resolving && (
              <div className="queue-empty" style={{ height: "35vh" }}>
                <LinkIcon className="queue-empty-icon" style={{ opacity: 0.2 }} />
                <p style={{ fontSize: "0.9rem", opacity: 0.5 }}>Enter a link from YouTube, Vimeo, SoundCloud or other networks.</p>
              </div>
            )}
          </div>
        )}

        {/* QUEUE VIEW: PROGRESS LIST */}
        {activeTab === "queue" && (
          <div className="queue-container" style={{ animation: "fadeIn 0.3s ease" }}>
            {downloadQueue.length > 0 && (
              <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: "0.5rem" }}>
                <button 
                  className="settings-btn" 
                  onClick={handleClearFinished}
                  style={{ padding: "0.4rem 0.8rem", fontSize: "0.75rem" }}
                >
                  Clear Completed
                </button>
              </div>
            )}

            {downloadQueue.length === 0 ? (
              <div className="queue-empty">
                <List className="queue-empty-icon" />
                <p>Your download queue is empty.</p>
              </div>
            ) : (
              downloadQueue.map((item) => (
                <div className="queue-card" key={item.id}>
                  <div className="queue-thumbnail">
                    <img src={item.thumbnail} alt={item.title} />
                  </div>
                  <div className="queue-info">
                    <h4 className="queue-title">{item.title}</h4>
                    <p className="queue-message">{item.message}</p>
                    
                    {/* Live Progress Bar */}
                    {(item.status === "downloading" || item.status === "merging") && (
                      <div className="queue-progress-wrapper">
                        <div className="queue-progress-info">
                          <span>{item.speed}</span>
                          <span>{item.progress.toFixed(1)}%</span>
                          <span>ETA: {item.eta}</span>
                        </div>
                        <div className="queue-progress-bar-container">
                          <div 
                            className="queue-progress-bar"
                            style={{ width: `${item.progress}%` }}
                          ></div>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Actions & Badges */}
                  <div style={{ display: "flex", alignItems: "center", gap: "1rem" }}>
                    {item.status === "pending" ? (
                      <div className="queue-status-tag" style={{ display: "flex", alignItems: "center", gap: "0.25rem", color: "var(--color-text-muted)" }}>
                        <Clock size={12} /> Pending
                      </div>
                    ) : (
                      <div className={`queue-status-tag ${item.status}`}>
                        {item.status}
                      </div>
                    )}

                    <div className="queue-actions">
                      {item.status === "finished" && (
                        <button 
                          className="queue-action-btn"
                          onClick={() => handleOpenFolder(item.outputDir)}
                          title="Show File in Folder"
                        >
                          <FolderOpen size={16} />
                        </button>
                      )}
                      
                      {item.status === "downloading" || item.status === "merging" ? (
                        <button 
                          className="queue-action-btn"
                          onClick={() => handleCancelDownload(item.id)}
                          title="Cancel Download"
                          style={{ color: "var(--color-error)" }}
                        >
                          <XCircle size={16} />
                        </button>
                      ) : (
                        <button 
                          className="queue-action-btn"
                          onClick={() => handleRemoveQueueItem(item.id)}
                          title="Remove from List"
                        >
                          <XCircle size={16} />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* SETTINGS VIEW */}
        {activeTab === "settings" && (
          <div className="settings-container" style={{ animation: "fadeIn 0.3s ease" }}>
            <h3 className="settings-title">Preferences</h3>
            
            {/* Download Location */}
            <div className="settings-group">
              <label className="settings-label">DOWNLOAD LOCATION</label>
              <div className="settings-input-row">
                <input 
                  type="text" 
                  className="settings-input" 
                  value={outputDir} 
                  onChange={(e) => {
                    setOutputDir(e.target.value);
                    localStorage.setItem("octadownloader_output_dir", e.target.value);
                  }}
                  placeholder="/Users/username/Downloads"
                />
                <button className="settings-btn" onClick={selectDirectory}>
                  <Folder size={15} /> Browse
                </button>
              </div>
            </div>

            {/* Media Formats Preferences */}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "1.5rem" }}>
              
              {/* Left Column: Download Type and Limits */}
              <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
                <div className="settings-group">
                  <label className="settings-label">DOWNLOAD TYPE</label>
                  <select 
                    className="settings-input" 
                    value={downloadType}
                    onChange={(e) => setDownloadType(e.target.value as "video" | "audio")}
                  >
                    <option value="video">Video (Includes Audio)</option>
                    <option value="audio">Audio Only (Extract stream)</option>
                  </select>
                </div>

                {downloadType === "video" ? (
                  <div className="settings-group">
                    <label className="settings-label">MAX RESOLUTION LIMIT</label>
                    <select 
                      className="settings-input" 
                      value={videoResolution}
                      onChange={(e) => setVideoResolution(e.target.value)}
                    >
                      <option value="best">Best Quality (No Cap)</option>
                      <option value="2160p">2160p (4K UHD)</option>
                      <option value="1440p">1440p (2K)</option>
                      <option value="1080p">1080p (Full HD)</option>
                      <option value="720p">720p (HD)</option>
                      <option value="480p">480p (SD)</option>
                    </select>
                  </div>
                ) : (
                  <div className="settings-group">
                    <label className="settings-label">AUDIO EXTRACT FORMAT</label>
                    <select 
                      className="settings-input" 
                      value={audioFormat}
                      onChange={(e) => setAudioFormat(e.target.value)}
                    >
                      <option value="mp3">MP3 (Compressed, High Compatibility)</option>
                      <option value="m4a">M4A (Apple AAC Audio)</option>
                      <option value="flac">FLAC (Lossless Quality)</option>
                      <option value="wav">WAV (Raw Audio)</option>
                    </select>
                  </div>
                )}
              </div>

              {/* Right Column: Containers and Concurrency */}
              <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
                {downloadType === "video" && (
                  <div className="settings-group">
                    <label className="settings-label">VIDEO FILE CONTAINER</label>
                    <select 
                      className="settings-input" 
                      value={videoContainer}
                      onChange={(e) => setVideoContainer(e.target.value)}
                    >
                      <option value="mp4">MP4 (Default compatibility)</option>
                      <option value="mkv">MKV (Best for multi-track audio/subtitles)</option>
                      <option value="webm">WebM (Optimized for web)</option>
                    </select>
                  </div>
                )}

                <div className="settings-group">
                  <label className="settings-label">MAX CONCURRENT DOWNLOADS</label>
                  <select 
                    className="settings-input" 
                    value={maxConcurrent}
                    onChange={(e) => setMaxConcurrent(parseInt(e.target.value, 10))}
                  >
                    <option value={1}>1 download at a time</option>
                    <option value={2}>2 downloads at a time</option>
                    <option value={3}>3 downloads at a time</option>
                    <option value={5}>5 downloads at a time</option>
                  </select>
                </div>
              </div>
            </div>

            {/* Dependency details */}
            <div className="settings-group" style={{ marginTop: "0.5rem" }}>
              <label className="settings-label">DEPENDENCY DIAGNOSTICS</label>
              <div style={{ display: "flex", gap: "1rem", marginTop: "0.25rem" }}>
                <span className="queue-status-tag finished" style={{ display: "inline-flex", alignItems: "center", gap: "0.25rem" }}>
                  <CheckCircle2 size={12} /> yt-dlp: Active
                </span>
                <span className="queue-status-tag" style={{ display: "inline-flex", alignItems: "center", gap: "0.25rem", color: "var(--color-text-muted)" }}>
                  FFmpeg: System Linked
                </span>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

export default App;
