# VynCut Setup Guide (5 Minutes, 100% Free)

VynCut needs four free tools on your computer: **Node.js 22+**, **FFmpeg**, **Python 3.10+**, and **Google Chrome** (or Chromium).

## macOS

Open Terminal and run (install [Homebrew](https://brew.sh) first if `brew` is missing):

```bash
brew install node ffmpeg python
```

Make sure **Google Chrome** is installed in `/Applications/Google Chrome.app`.

Then run:
```bash
node path/to/vyn-cut/vyn-cut.mjs check
node path/to/vyn-cut/vyn-cut.mjs setup
```

## Windows

Open PowerShell and run:

```powershell
winget install OpenJS.NodeJS.LTS
winget install Gyan.FFmpeg
winget install Python.Python.3.12
```

Make sure **Google Chrome** or **Microsoft Edge** is installed. Restart your terminal, then run:

```powershell
node path\to\vyn-cut\vyn-cut.mjs check
node path\to\vyn-cut\vyn-cut.mjs setup
```

## Ubuntu / Debian Linux

```bash
sudo apt-get update && sudo apt-get install -y ffmpeg python3 python3-venv python3-pip
```

> **Note on Python version:** Local `faster-whisper` and `onnxruntime` wheels support **Python 3.10–3.13**. If your Linux distro ships Python 3.14+ as default, install Python 3.12/3.13 (e.g., via `uv python install 3.12` or `pyenv`) or point `VYN_CUT_PYTHON` to a 3.12/3.13 interpreter.

Install **Node.js 22+** (via `nvm` or NodeSource) and **Chromium / Google Chrome**, then run:

```bash
node path/to/vyn-cut/vyn-cut.mjs check
node path/to/vyn-cut/vyn-cut.mjs setup
```

## Environment Variables (Optional)

| Variable | Default | Purpose |
|---|---|---|
| `VYN_CUT_HOME` | `~/.vyn-cut` | Where the isolated Python venv, models, and local CC0 SFX live |
| `VYN_CUT_MODELS` | `$VYN_CUT_HOME/models` | Shared folder for Whisper & MODNet ONNX model cache |
| `VYN_CUT_BROWSER` | Auto-detected | Explicit path to Chrome, Chromium, Brave, or Edge executable |
| `VYN_CUT_PYTHON` | `$VYN_CUT_HOME/venv/...` | Reuse an existing Python environment that already has `faster-whisper`, `onnxruntime`, `opencv-contrib-python-headless` |
