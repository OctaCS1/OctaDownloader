# OctaDownloader

A desktop media downloader built with Tauri, React, and TypeScript. It features a dark-themed glassmorphic user interface styled in black and champagne gold.

## Features

- **Media Downloads**: Download videos in various resolutions or extract audio directly.
- **Playlist Support**: Input a playlist URL to parse and selectively download tracks.
- **Concurrent Queue**: Manage active downloads with concurrent processing and real-time progress updates.
- **Download Control**: Cancel individual active downloads at any time.
- **Format Options**: Choose between MP4 and MKV containers for video, or extract audio to MP3, FLAC, or WAV.
- **Automatic Backend Management**: Automatically retrieves the latest compatible version of the backend engine (yt-dlp).

## Prerequisites

Before running the application, make sure you have the following installed on your system:

1. **Rust**: Required for the Tauri backend compilation.
2. **Node.js**: Necessary for the frontend build tools and JavaScript runtime support in the downloader.
3. **ffmpeg**: Required by yt-dlp to merge high-quality video and audio tracks, or convert audio formats.
   - On macOS (via Homebrew): `brew install ffmpeg`
   - On Windows (via winget): `winget install Gyan.FFmpeg`
   - On Linux (Debian/Ubuntu): `sudo apt install ffmpeg`

## Getting Started

### Installation

1. Clone or download the project repository.
2. Navigate to the project root directory and install dependencies:
   ```bash
   npm install
   ```

### Development

To run the application in development mode with hot-reloading:

```bash
npm run tauri dev
```

### Building for Production

To package the application into a standalone native executable:

```bash
npm run tauri build
```

The compiled binaries will be output to the `src-tauri/target/release/` or platform-specific bundle directory.

## Architecture

- **Frontend**: React, TypeScript, and CSS.
- **Backend**: Rust, Tauri commands, and child process management.
- **Engine**: yt-dlp is executed as a background process with stdout/stderr stream parsing to track progress. A system path enrichment mechanism is implemented on macOS to ensure that locally installed runtimes (Node.js) and utilities (ffmpeg) are accessible to GUI-spawned processes.
