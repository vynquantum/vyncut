# VynCut

<p align="center">
  <img src="assets/vyncut-hero.png" alt="VynCut — Free Local AI Talking-Head Video Editor Skill" width="100%" />
</p>

**Free, 100% local AI talking-head video editor skill for Claude Code, Antigravity, OpenAI Codex, and Cursor.**

Drop raw phone takes, chat what you want in plain English, and export finished `1080×1920` 30fps Reels & Shorts — with **zero timelines, zero paid API keys, zero subscriptions, and zero `npm install` bloat.**

> Works on **macOS, Windows, and Linux** using only Node.js 22+, FFmpeg, Python 3.10–3.13, and Chrome/Chromium.

---

## Install in 10 Seconds

### Option A — Universal Skills CLI
```bash
npx skills add vynquantum/vyncut
```

### Option B — Clone directly into your AI coding agent

**Claude Code:**
```bash
git clone https://github.com/vynquantum/vyncut.git ~/.claude/skills/vyn-cut
```

**Antigravity / OpenAI Codex / Cursor:**
```bash
git clone https://github.com/vynquantum/vyncut.git ~/.agents/skills/vyn-cut
```

### First-Time Machine Check & Setup (Once)
```bash
node ~/.agents/skills/vyn-cut/vyn-cut.mjs check
node ~/.agents/skills/vyn-cut/vyn-cut.mjs setup
```
*(Need Node 22+, FFmpeg, Python, or Chrome? See [setup.md](setup.md).)*

---

## Just Chat With Your Agent

Drop one or more raw phone clips into your chat and say:

- *"Clean this video with snappy pace and recommend the best style."*
- *"Swap my messy room wall to a sunset beach at 0:03 and add bold yellow captions."*
- *"Slam giant headlines behind my head and spin 3D captions around me."*
- *"Turn this into a ChatGPT prompt split-screen reel and end on Comment 'SYSTEM'."*
- *"Wrap the before and after into a Raw vs AI split-screen."*

Your agent automatically runs the full **5-step creator workflow**:
1. **Drop & Merge** — Normalizes rotation, audio, and merges multiple raw phone takes.
2. **Clean & Detect** — Transcribes locally with `faster-whisper` (English, Hindi, Kannada, Tamil, Spanish, and 90+ languages), removes dead air (`snappy` / `tight` / `natural`) and fumbles/retakes with smooth 35ms equal-power crossfades (`-16 LUFS`), and spots spoken visual cues (**"Things to Show"** like websites, prompts, stats, or logos).
3. **Recommend Styles** — Suggests the Top 3 matching presets for your exact video.
4. **Approve Edit Plan First** — Prints a Beat-by-Beat Edit Plan table (`Time | Spoken Line | Visual Move | SFX`) before rendering so you can tweak anything in plain words.
5. **Render & Visual QA** — Renders transparent RGBA `behind` + `front` motion layers over your native crisp H.264 footage, mixes local CC0 studio SFX, checks broadcast loudness & A/V sync, and creates a `3×3` visual storyboard (`qa/storyboard.jpg`) so the agent inspects every export.

---

## 8 Built-In Presets

| Preset | Matting | What It Builds |
|---|---|---|
| `bg-swap` | AI (MODNet) or `--greenscreen` | Swaps messy walls to **Obsidian Studio**, **Sunset Beach**, **Cozy Cafe**, **Warm Paper**, **Cosmic Motion**, a custom image/video, or a **live scrolling website** (`capture-web`) |
| `hype-behind` | AI / Green Screen | Giant `Oswald` display headlines, `#1` tags, and Polaroid cards slam physically **behind** your head |
| `orbit-captions` | AI / Green Screen | True 3D Z-depth caption pills spinning **behind your shoulders and in front of your chest** |
| `hand-pin` | Fast (no matte) | Local OpenCV CSRT & auto-face tracking pins logos, badges, or thought-bubbles to your hand or head |
| `chatgpt-split` | Fast | Top 44% dark ChatGPT/Claude window typing a real prompt word-by-word; bottom 56% auto-framed speaker + comment CTA |
| `sticky-proof` | Fast | Persistent top topic icon strip (e.g., `Reels / Carousels / Stories`) + screenshots or animated Insights proof cards |
| `checklist-numbers` | Fast | Sticky top hook headline + numbered checklist board filling point-by-point + bold yellow/white captions |
| `raw-vs-ai` | Fast (`wrap`) | Side-by-side or stacked Before/After wrapper comparing your raw clip (`0:25 → 0:13`) against the finished edit |

- **5 Themes:** `obsidian-gold`, `bold-yellow`, `coral-ad`, `editorial-light`, `emerald-pro`
- **4 Caption Styles:** `bold-yellow`, `pill-highlight`, `word-box`, `editorial-serif` (or `none`)
- **8 Built-In CC0 Studio SFX:** `whoosh`, `pop`, `snap`, `impact`, `click`, `type`, `chime`, `riser` — synthesized locally from math, zero copyright issues or external audio downloads.

---

## Standalone CLI Cheatsheet

```bash
# Check computer readiness & list presets
node vyn-cut.mjs check
node vyn-cut.mjs presets

# 1. Initialize project from one or more raw clips
node vyn-cut.mjs init ~/vyn-cut-projects/demo take1.mov take2.mov

# 2. Transcribe locally, cut pauses/retakes, detect "Things to Show"
node vyn-cut.mjs clean ~/vyn-cut-projects/demo --pace snappy --model small.en

# Optional: record a live scrolling website to play behind you
node vyn-cut.mjs capture-web ~/vyn-cut-projects/demo "https://example.com" --duration 10

# Optional: auto-track head or hand box for pinned badges/logos
node vyn-cut.mjs track ~/vyn-cut-projects/demo --auto face

# 3. Scaffold edit-plan.json + Markdown approval table
node vyn-cut.mjs scaffold-plan ~/vyn-cut-projects/demo --preset hype-behind --theme obsidian-gold

# 4. Render 1080x1920 30fps MP4 + automatic loudness/sync/storyboard QA
node vyn-cut.mjs render ~/vyn-cut-projects/demo --out renders/v1.mp4

# 5. Optional: wrap into a side-by-side Raw-vs-AI showcase
node vyn-cut.mjs wrap ~/vyn-cut-projects/demo --edited renders/v1.mp4 --layout side
```

Full `edit-plan.json` schema and beat recipes live in [references/presets.md](references/presets.md).

---

## Roadmap — VynCut Studio

This repository (**VynCut**) is and will stay free and open-source.
Coming next: **VynCut Studio** — a point-and-click local browser UI (Descript-style clickable transcript deletion, real-video style preview gallery, visual storyboard approval, and Frame.io-style timestamped revision notes). Star this repo to follow updates!

---

## License & Credits

- **Code:** [MIT License](LICENSE) — Copyright (c) 2026 VynQuantum
- **Bundled offline fonts:** `Inter`, `Oswald`, `EB Garamond`, `JetBrains Mono` (SIL Open Font License 1.1)
- **Local AI models (downloaded once into `~/.vyn-cut/models`):** `faster-whisper` (MIT), `Xenova/modnet` (Apache-2.0), `onnxruntime` (MIT), `opencv-contrib-python-headless` (Apache-2.0)
