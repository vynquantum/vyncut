# VynCut Presets & `edit-plan.json` Reference

Every VynCut edit is driven by a plain, inspectable `edit-plan.json` file. Tweaking any beat, timestamp, color theme, caption style, or SFX cue only requires editing this JSON and re-running `render` (existing Whisper transcripts and MODNet alpha mattes are cached and reused automatically).

## 8 Built-In Presets

| Preset ID | Matting? | Best For | Key Visual Elements |
|---|---|---|---|
| `bg-swap` | Yes (`modnet` or `--greenscreen`) | Messy wall → Studio / Beach / Cafe / Cosmic / Live Website | `bgStyle` or timed `bgScenes[]`, `bgFile` (or `capture-web` scrolling site), optional `chat-prompt` overlay |
| `hype-behind` | Yes | Viral hooks, ads, bold claims | `hype-slam` giant `Oswald` text + `#1` tag physically **behind** speaker's head + `polaroids` fanning behind shoulders |
| `orbit-captions` | Yes | Showstopper demos & AI reels | `orbit` 3D ring of badges split across `behind` and `front` layers so pills pass behind shoulders and across chest |
| `hand-pin` | No (fast) | Holding/pointing to logos, products, ideas | `track --auto face` or `--box x,y,w,h` + `pin` beats anchored to live motion coordinates |
| `chatgpt-split` | No (fast) | Teaching AI prompts & workflows | Top 44% dark `promptSplit` typing word-by-word; bottom 56% auto-framed speaker + `cta` keyword bar |
| `sticky-proof` | No (fast) | Authority breakdowns & IG growth reels | `stickyIcons` (top 3 icons: `play`, `layers`, `spark`, `chart`, `code`, `bolt`, `check`) + `proof-card` (real screenshot `image` or animated `bars`) |
| `checklist-numbers` | No (fast) | "3 rules", "5 mistakes", listicles | `topHeadline` + `topHeadlineHighlight` + `checklist.items[]` filling point-by-point synced to speech |
| `raw-vs-ai` | No (`wrap`) | Before/After transformation showcase | `wrap` command placing `raw` and `edited` side-by-side (`--layout side`) or stacked (`--layout stack`) |

## Themes, Captions, Backgrounds & CC0 SFX

- **Themes (`plan.theme`):** `obsidian-gold` (Obsidian `#141318` + Molten Gold `#D9A441`), `bold-yellow`, `coral-ad`, `editorial-light`, `emerald-pro`
- **Caption Styles (`plan.captions`):** `bold-yellow`, `pill-highlight`, `word-box`, `editorial-serif`, `none`
- **Built-In Procedural Backgrounds (`plan.bgStyle` / `bgScenes[].style`):** `obsidian-studio`, `warm-paper`, `sunset-beach`, `cozy-cafe`, `cosmic-motion`, `custom` (for `--bg` image/video/scrolling website), `none` (keeps original room behind speaker while placing text/orbit between room and speaker!)
- **Built-In Local CC0 SFX (`plan.sfx[].sound`):** `whoosh`, `pop`, `snap`, `impact`, `click`, `type`, `chime`, `riser` (keep `gain_db` between `-12` and `-18` so voice always dominates).

## Example `edit-plan.json` (Combining Multiple Moves!)

You can freely combine moves across beats in a single reel — for example, open with a `bg-swap` on a snap, slam a `hype-slam` behind the speaker's head, orbit 3D pills around them, and close with a `cta` bar:

```json
{
  "version": 1,
  "preset": "bg-swap",
  "theme": "obsidian-gold",
  "captions": "bold-yellow",
  "captionWordsPerLine": 3,
  "fps": 30,
  "bgScenes": [
    { "start": 0.0, "end": 2.5, "style": "none", "label": "Raw Wall" },
    { "start": 2.5, "end": 8.0, "style": "obsidian-studio", "label": "Studio" },
    { "start": 8.0, "end": 16.0, "style": "sunset-beach", "label": "Beach" }
  ],
  "beats": [
    { "kind": "chat-prompt", "start": 0.4, "end": 2.4, "text": "Cut pauses, swap background, put headlines behind me." },
    { "kind": "hype-slam", "start": 2.6, "end": 6.0, "tag": "#1", "headline": "FREE", "sub": "Zero Subscriptions" },
    { "kind": "proof-card", "start": 9.0, "end": 13.0, "title": "Export Metrics", "bars": [
      { "label": "Time Saved", "value": "92%", "pct": 92 },
      { "label": "Cloud Cost", "value": "$0", "pct": 6 }
    ]}
  ],
  "orbit": {
    "start": 6.0,
    "end": 9.0,
    "speed": 1.35,
    "items": ["NO TIMELINE", "100% LOCAL", "FREE SKILL", "ANY LANGUAGE"]
  },
  "sfx": [
    { "t": 0.4, "sound": "pop", "gain_db": -14 },
    { "t": 2.5, "sound": "snap", "gain_db": -12 },
    { "t": 2.6, "sound": "impact", "gain_db": -13 },
    { "t": 8.0, "sound": "whoosh", "gain_db": -14 }
  ],
  "cta": { "text": "COMMENT \"CUT\"" }
}
```
