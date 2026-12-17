#!/usr/bin/env node
/**
 * VynCut — Free Local AI Talking-Head Video Editor Skill CLI
 * Works in Claude Code, Antigravity, OpenAI Codex, and Cursor.
 * Zero paid API keys. Zero npm dependencies. Runs 100% locally on Mac, Linux, and Windows.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { captureScrollingWeb, findBrowser, probeVideo, renderComposition, wrapRawVsAi } from './renderer.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_PY = path.join(HERE, 'engine.py');
const HOME = path.resolve(process.env.VYN_CUT_HOME || path.join(os.homedir(), '.vyn-cut'));

export const PRESETS = {
  'bg-swap': {
    name: 'Background Swap',
    needsMatte: true,
    defaultBgStyle: 'obsidian-studio',
    defaultCaptions: 'word-box',
    desc: 'Swaps a messy room/wall into a studio, sunset beach, cozy cafe, cosmic world, custom image/video, or live scrolling website (MODNet AI matting or green screen).',
  },
  'hype-behind': {
    name: 'Hype Behind-Head',
    needsMatte: true,
    defaultBgStyle: 'none',
    defaultCaptions: 'bold-yellow',
    desc: 'Slams giant Oswald headlines, #1 tags, and Polaroid post cards physically BEHIND your head while keeping you razor-sharp in front.',
  },
  'orbit-captions': {
    name: '3D Orbiting Captions',
    needsMatte: true,
    defaultBgStyle: 'none',
    defaultCaptions: 'bold-yellow',
    desc: 'Splits orbiting 3D pills across behind-body and front-body alpha layers so badges physically spin around your shoulders and chest.',
  },
  'hand-pin': {
    name: 'Hand & Head Pinning',
    needsMatte: false,
    defaultBgStyle: 'none',
    defaultCaptions: 'pill-highlight',
    desc: 'Tracks your hand, held object, or head with OpenCV CSRT / auto-face tracking to pin logos, thought-bubbles, and stat badges to motion.',
  },
  'chatgpt-split': {
    name: 'ChatGPT / Claude Prompt Split',
    needsMatte: false,
    defaultBgStyle: 'none',
    defaultCaptions: 'word-box',
    desc: 'Top 44% dark AI window typing a live prompt word-by-word synced to your voice; bottom 56% talking head + closing comment keyword bar.',
  },
  'sticky-proof': {
    name: 'Sticky Icons + Proof Cards',
    needsMatte: false,
    defaultBgStyle: 'none',
    defaultCaptions: 'pill-highlight',
    desc: 'Persistent top icon header (e.g., Reels / Carousels / Stories) + real screenshots or animated metric/Insights cards popping over mid-frame.',
  },
  'checklist-numbers': {
    name: 'Checklist & Headline Numbers',
    needsMatte: false,
    defaultBgStyle: 'none',
    defaultCaptions: 'bold-yellow',
    desc: 'Sticky top hook headline + numbered checklist board that fills point-by-point as you speak + high-contrast yellow/white keyword captions.',
  },
  'raw-vs-ai': {
    name: 'Raw vs AI Split Wrapper',
    needsMatte: false,
    defaultBgStyle: 'none',
    defaultCaptions: 'none',
    desc: 'Wraps any finished edit side-by-side or stacked against the untouched raw clip with duration cut pill (e.g. 2:55 → 0:33) for before/after showcases.',
  },
};

function findPython() {
  if (process.env.VYN_CUT_PYTHON && fs.existsSync(process.env.VYN_CUT_PYTHON)) {
    return process.env.VYN_CUT_PYTHON;
  }
  const venvPy = process.platform === 'win32'
    ? path.join(HOME, 'venv', 'Scripts', 'python.exe')
    : path.join(HOME, 'venv', 'bin', 'python');
  if (fs.existsSync(venvPy)) return venvPy;
  for (const bin of ['python3', 'python']) {
    const r = spawnSync(bin, ['--version'], { encoding: 'utf8' });
    if (r.status === 0) return bin;
  }
  return null;
}

function runPython(args, opts = {}) {
  const py = opts.systemPython ? (spawnSync('python3', ['--version']).status === 0 ? 'python3' : 'python') : findPython();
  if (!py) throw new Error('Python 3 not found. Follow setup.md to install Python 3.10+.');
  const env = { ...process.env, VYN_CUT_HOME: HOME };
  const res = execFileSync(py, [ENGINE_PY, ...args], { encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024 });
  return res.trim();
}

function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok.startsWith('--')) {
      const eq = tok.indexOf('=');
      if (eq > 0) {
        flags[tok.slice(2, eq)] = tok.slice(eq + 1);
      } else {
        const key = tok.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else {
      pos.push(tok);
    }
  }
  return { pos, flags };
}

function fmtTime(s) {
  const sec = Math.max(0, Number(s || 0));
  const m = Math.floor(sec / 60);
  const r = (sec % 60).toFixed(1).padStart(4, '0');
  return `${m}:${r}`;
}

export function recommendPresets(transcriptText, thingsToShow = []) {
  const t = (transcriptText || '').toLowerCase();
  const kinds = new Set(thingsToShow.map(x => x.kind));
  const scored = [
    {
      id: 'chatgpt-split',
      score: (kinds.has('prompt_screen') ? 5 : 0) + (/\b(prompt|chatgpt|claude|ai|copy|paste|script)\b/.test(t) ? 3 : 0),
      reason: 'Best when teaching an AI prompt or workflow — live typing panel grabs immediate attention.',
    },
    {
      id: 'bg-swap',
      score: (kinds.has('background_scene') || kinds.has('website') ? 5 : 0) + (/\b(messy|wall|beach|cafe|studio|website|background)\b/.test(t) ? 3 : 0),
      reason: 'Replaces a plain/messy background with a studio, beach, cafe, or your live scrolling website.',
    },
    {
      id: 'sticky-proof',
      score: (kinds.has('proof_stats') ? 5 : 0) + (/\b(views|insights|reach|followers|analytics|reels|carousels|stories)\b/.test(t) ? 3 : 0),
      reason: 'High-trust organic format — pins top topic icons and pops proof/Insights cards mid-frame.',
    },
    {
      id: 'checklist-numbers',
      score: (kinds.has('checklist') ? 5 : 0) + (/\b(first|second|third|steps|rules|mistakes|ways|tips|checklist)\b/.test(t) ? 3 : 0),
      reason: 'Ideal for lists ("3 mistakes", "5 steps") — fills a clean numbered board point-by-point.',
    },
    {
      id: 'hype-behind',
      score: 2 + (/\b(secret|stop|never|crazy|insane|hook|viral|nobody|warning)\b/.test(t) ? 3 : 0),
      reason: 'High-impact scroll-stopper — slams giant headlines and badges physically behind your head.',
    },
    {
      id: 'orbit-captions',
      score: 1 + (/\b(spin|around|3d|orbit|magic|edit|effects)\b/.test(t) ? 4 : 0),
      reason: 'Eye-catching demo move — 3D badges spin behind your shoulders and in front of your chest.',
    },
  ];
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 3);
}

export function buildPlanMarkdown(plan, transcript) {
  const rows = [];
  const dur = Number(plan.duration || transcript?.duration || 0);
  const words = transcript?.words || [];
  const snippetAt = (start, end) => {
    const ws = words.filter(w => w.start >= start - 0.15 && w.start < end);
    return ws.map(w => w.text).join(' ').slice(0, 68) || '—';
  };

  rows.push(`# VynCut Edit Plan — \`${plan.preset}\``);
  rows.push('');
  rows.push(`- **Preset:** \`${plan.preset}\` (${PRESETS[plan.preset]?.name || plan.preset})`);
  rows.push(`- **Theme:** \`${plan.theme || 'obsidian-gold'}\` · **Captions:** \`${plan.captions || 'bold-yellow'}\` · **Duration:** \`${dur.toFixed(1)}s\``);
  if (plan.bgStyle && plan.bgStyle !== 'none') rows.push(`- **Background:** \`${plan.bgStyle}\``);
  if (plan.cta?.text) rows.push(`- **Closing CTA:** "${plan.cta.text}"`);
  rows.push('');
  rows.push('| Time | Spoken Line | Visual / Preset Move | SFX |');
  rows.push('|---|---|---|---|');

  const beats = [...(plan.beats || [])].sort((a, b) => a.start - b.start);
  const sfxMap = new Map();
  for (const s of (plan.sfx || [])) {
    const key = Math.round(Number(s.t || 0) * 2) / 2;
    sfxMap.set(key, s.sound);
  }

  if (beats.length) {
    for (const b of beats) {
      const sfx = (plan.sfx || []).find(s => Math.abs(s.t - b.start) < 0.35)?.sound || '—';
      const detail = b.headline || b.title || b.text || b.label || b.kind;
      rows.push(`| ${fmtTime(b.start)}–${fmtTime(b.end)} | ${snippetAt(b.start, b.end)} | \`${b.kind}\`: ${detail} | ${sfx} |`);
    }
  } else {
    rows.push(`| 0:00.0–${fmtTime(dur)} | ${snippetAt(0, dur)} | Full-clip \`${plan.preset}\` + synced captions | whoosh / pop |`);
  }

  if (plan.orbit?.items?.length) {
    rows.push(`| ${fmtTime(plan.orbit.start || 0)}–${fmtTime(plan.orbit.end || dur)} | — | 3D Orbit behind/front: ${plan.orbit.items.join(', ')} | whoosh |`);
  }
  rows.push('');
  rows.push('> Reply **"go ahead"** to render, or tell me any timestamp tweaks in plain words (e.g., *"at 0:04 swap background to cozy-cafe and change headline to FREE"*).');
  return rows.join('\n') + '\n';
}

export function scaffoldPlanObject(transcript, opts = {}) {
  const preset = opts.preset || 'hype-behind';
  if (!PRESETS[preset]) throw new Error(`Unknown preset "${preset}". Run: node vyn-cut.mjs presets`);
  const pInfo = PRESETS[preset];
  const dur = Math.max(1, Number(transcript?.duration || 10));
  const words = transcript?.words || [];
  const firstWords = words.slice(0, 6).map(w => w.text).join(' ') || 'Watch this';
  const keyWord = (words.find(w => w.text.replace(/[^a-zA-Z0-9]/g, '').length >= 5)?.text || 'VIRAL')
    .replace(/[^a-zA-Z0-9]/g, '').toUpperCase();

  const plan = {
    version: 1,
    preset,
    theme: opts.theme || (preset === 'bg-swap' ? 'obsidian-gold' : 'bold-yellow'),
    captions: opts.captions || pInfo.defaultCaptions,
    captionWordsPerLine: 3,
    fps: 30,
    duration: Number(dur.toFixed(3)),
    bgStyle: opts.bgStyle || pInfo.defaultBgStyle,
    bgLabel: opts.bgLabel || '',
    beats: [],
    sfx: [],
    cta: opts.cta ? { text: opts.cta } : null,
  };

  if (preset === 'bg-swap') {
    const mid = Number((dur * 0.48).toFixed(2));
    plan.bgScenes = [
      { start: 0, end: mid, style: opts.bgStyle || 'obsidian-studio', label: 'Studio' },
      { start: mid, end: dur, style: 'sunset-beach', label: 'Beach' },
    ];
    plan.beats.push({
      kind: 'chat-prompt',
      start: 0.4,
      end: Math.min(dur, 3.2),
      text: 'Cut pauses, swap background, add captions & sound.',
    });
    plan.sfx.push({ t: 0.4, sound: 'pop', gain_db: -14 });
    plan.sfx.push({ t: mid, sound: 'snap', gain_db: -12 });
    plan.sfx.push({ t: mid + 0.06, sound: 'whoosh', gain_db: -15 });
  } else if (preset === 'hype-behind') {
    const t2 = Number((dur * 0.52).toFixed(2));
    plan.beats.push(
      { kind: 'hype-slam', start: 0.25, end: t2, tag: '#1', headline: keyWord, sub: firstWords.slice(0, 36) },
      {
        kind: 'polaroids',
        start: t2,
        end: dur,
        cards: [
          { title: 'Raw Take', caption: 'Before' },
          { title: 'One Chat', caption: 'VynCut' },
        ],
      },
    );
    plan.sfx.push({ t: 0.25, sound: 'impact', gain_db: -13 });
    plan.sfx.push({ t: t2, sound: 'whoosh', gain_db: -15 });
  } else if (preset === 'orbit-captions') {
    plan.orbit = {
      start: 0.2,
      end: dur,
      speed: 1.25,
      items: ['CUT PAUSES', 'AUTO CAPTIONS', 'ZERO TIMELINE', 'FREE SKILL'],
    };
    plan.sfx.push({ t: 0.2, sound: 'whoosh', gain_db: -15 });
  } else if (preset === 'hand-pin') {
    plan.beats.push({
      kind: 'pin',
      anchor: 'head',
      start: 0.4,
      end: dur,
      label: 'Tracked Idea',
      dark: true,
      offsetY: -36,
    });
    plan.sfx.push({ t: 0.4, sound: 'pop', gain_db: -14 });
  } else if (preset === 'chatgpt-split') {
    plan.promptSplit = {
      app: 'Claude',
      hint: 'Copy-paste prompt',
      start: 0.2,
      end: Math.max(2.0, dur - 1.5),
      prompt: `Act as my content strategist.\n\nAnalyze my last 10 posts, find my strongest hook pattern, and build a 7-day plan for my niche.`,
    };
    plan.sfx.push({ t: 0.3, sound: 'type', gain_db: -16 });
    plan.sfx.push({ t: 1.1, sound: 'type', gain_db: -16 });
    plan.sfx.push({ t: 1.9, sound: 'type', gain_db: -16 });
    if (!plan.cta) plan.cta = { text: 'COMMENT "SYSTEM"' };
  } else if (preset === 'sticky-proof') {
    const s2 = Number((dur * 0.35).toFixed(2));
    const s3 = Number((dur * 0.70).toFixed(2));
    plan.stickyIcons = [
      { icon: 'play', label: 'Reels', start: 0 },
      { icon: 'layers', label: 'Carousels', start: s2 },
      { icon: 'spark', label: 'Stories', start: s3 },
    ];
    plan.beats.push({
      kind: 'proof-card',
      start: 0.6,
      end: Math.min(dur, s3),
      title: 'Who viewed this reel',
      bars: [
        { label: 'Non-followers', value: '96.9%', pct: 97 },
        { label: 'Followers', value: '3.1%', pct: 12 },
      ],
    });
    plan.sfx.push({ t: 0.6, sound: 'pop', gain_db: -14 });
    plan.sfx.push({ t: s2, sound: 'click', gain_db: -15 });
    plan.sfx.push({ t: s3, sound: 'click', gain_db: -15 });
  } else if (preset === 'checklist-numbers') {
    const step = dur / 3.4;
    plan.topHeadline = '3 RULES TO STOP THE SCROLL';
    plan.topHeadlineHighlight = '3 RULES';
    plan.checklist = {
      items: [
        { start: 0.3, text: 'Open with visual proof in 1.5 seconds' },
        { start: Number((0.3 + step).toFixed(2)), text: 'Cut every pause & fumble cleanly' },
        { start: Number((0.3 + step * 2).toFixed(2)), text: 'End on one clear comment keyword' },
      ],
    };
    plan.sfx.push({ t: 0.3, sound: 'pop', gain_db: -14 });
    plan.sfx.push({ t: Number((0.3 + step).toFixed(2)), sound: 'pop', gain_db: -14 });
    plan.sfx.push({ t: Number((0.3 + step * 2).toFixed(2)), sound: 'chime', gain_db: -14 });
  }

  return plan;
}

function cmdCheck() {
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  const hasWs = typeof WebSocket === 'function' && typeof fetch === 'function';
  const ff = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' });
  const fp = spawnSync('ffprobe', ['-version'], { encoding: 'utf8' });
  const browser = findBrowser();
  const py = findPython();
  const sfxReady = fs.existsSync(path.join(HOME, 'sfx', 'manifest.json'));
  let pyAiOk = false;
  if (py) {
    const r = spawnSync(py, ['-c', 'import faster_whisper, onnxruntime, cv2, numpy'], { encoding: 'utf8' });
    pyAiOk = r.status === 0;
  }

  const lines = [
    `${nodeMajor >= 22 && hasWs ? '✅' : '❌'} Node.js ${process.versions.node} (need v22+ with built-in WebSocket)`,
    `${ff.status === 0 && fp.status === 0 ? '✅' : '❌'} FFmpeg & FFprobe ${ff.status === 0 ? ff.stdout.split('\n')[0] : '→ install FFmpeg (see setup.md)'}`,
    `${browser ? '✅' : '❌'} Chrome / Chromium ${browser || '→ install Google Chrome or set VYN_CUT_BROWSER'}`,
    `${py ? '✅' : '❌'} Python ${py || '→ install Python 3.10+ (see setup.md)'}`,
    `${pyAiOk ? '✅' : '⚠️'} Local AI engine (Whisper + MODNet + OpenCV) ${pyAiOk ? 'ready' : '→ run: node vyn-cut.mjs setup'}`,
    `${sfxReady ? '✅' : '⚠️'} Built-in CC0 SFX pack (8 sounds) ${sfxReady ? 'ready' : '→ auto-created on setup/render'}`,
  ];
  console.log(lines.join('\n'));
  const hardOk = nodeMajor >= 22 && hasWs && ff.status === 0 && fp.status === 0 && Boolean(browser) && Boolean(py);
  console.log(hardOk ? (pyAiOk ? '\nAll set! Ready to edit videos.' : '\nCore tools ready. Run "node vyn-cut.mjs setup" once to install local Whisper + MODNet.') : '\nFix ❌ items above (see setup.md).');
  if (!hardOk) process.exit(1);
}

async function main() {
  const { pos, flags } = parseArgs(process.argv.slice(2));
  const cmd = pos[0];

  if (!cmd || cmd === 'help' || flags.help) {
    console.log(`VynCut — Free Local AI Video Editor CLI

Usage:
  node vyn-cut.mjs check
  node vyn-cut.mjs setup
  node vyn-cut.mjs presets
  node vyn-cut.mjs init <project-dir> <raw1.mp4> [raw2.mp4 ...]
  node vyn-cut.mjs clean <project-dir> [--pace snappy|tight|natural] [--model small.en|small] [--language en] [--script file.txt]
  node vyn-cut.mjs cutout <project-dir> [--mode modnet|greenscreen] [--start S] [--end S]
  node vyn-cut.mjs track <project-dir> [--auto face | --box x,y,w,h]
  node vyn-cut.mjs capture-web <project-dir> <https://url> [--duration 10]
  node vyn-cut.mjs scaffold-plan <project-dir> --preset <id> [--theme obsidian-gold] [--bg-style obsidian-studio] [--captions bold-yellow] [--cta 'COMMENT "CUT"']
  node vyn-cut.mjs render <project-dir> [--plan edit-plan.json] [--bg file] [--music file] [--out renders/v1.mp4] [--preview]
  node vyn-cut.mjs wrap <project-dir> --edited renders/v1.mp4 [--raw work/merged.mp4] [--layout side|stack] [--headline "..."] [--subhead "..."] [--theme coral-ad] [--out renders/raw-vs-ai.mp4]
  node vyn-cut.mjs verify <video.mp4> [--storyboard qa/storyboard.jpg]`);
    return;
  }

  if (cmd === 'check') return cmdCheck();

  if (cmd === 'presets') {
    console.log('=== VynCut 8 Built-In Presets ===');
    for (const [id, info] of Object.entries(PRESETS)) {
      console.log(`  ${id.padEnd(20)} [${info.needsMatte ? 'matte' : 'fast '}] ${info.desc}`);
    }
    console.log('\nThemes:   obsidian-gold, bold-yellow, coral-ad, editorial-light, emerald-pro');
    console.log('Captions: bold-yellow, pill-highlight, word-box, editorial-serif, none');
    console.log('BG Worlds (for bg-swap): obsidian-studio, warm-paper, sunset-beach, cozy-cafe, cosmic-motion, custom');
    console.log('Paces:    snappy (0.18s), tight (0.32s, default), natural (0.55s)');
    console.log('SFX Pack: whoosh, pop, snap, impact, click, type, chime, riser (100% local CC0)');
    return;
  }

  if (cmd === 'setup') {
    console.log(runPython(['setup'], { systemPython: true }));
    return;
  }

  if (cmd === 'sfx') {
    console.log(runPython(['sfx'], { systemPython: true }));
    return;
  }

  if (cmd === 'verify') {
    const mp4 = pos[1];
    if (!mp4) throw new Error('Usage: vyn-cut.mjs verify <video.mp4>');
    const args = ['verify', mp4];
    if (flags.storyboard) args.push('--storyboard', flags.storyboard);
    if (flags.out) args.push('--output', flags.out);
    console.log(runPython(args, { systemPython: true }));
    return;
  }

  const projectDir = pos[1] ? path.resolve(pos[1]) : null;
  if (!projectDir) throw new Error(`Missing <project-dir> for command "${cmd}"`);

  if (cmd === 'init') {
    const rawInputs = pos.slice(2).map(p => path.resolve(p));
    if (!rawInputs.length) throw new Error('Usage: vyn-cut.mjs init <project-dir> <raw1.mp4> [raw2.mp4 ...]');
    for (const dir of ['raw', 'work', 'assets', 'renders', 'qa']) {
      fs.mkdirSync(path.join(projectDir, dir), { recursive: true });
    }
    const copied = [];
    for (let i = 0; i < rawInputs.length; i++) {
      const src = rawInputs[i];
      if (!fs.existsSync(src)) throw new Error(`Raw clip not found: ${src}`);
      const dst = path.join(projectDir, 'raw', `${String(i + 1).padStart(2, '0')}-${path.basename(src)}`);
      if (!fs.existsSync(dst)) fs.copyFileSync(src, dst);
      copied.push(dst);
    }
    const merged = path.join(projectDir, 'work', 'merged.mp4');
    const out = runPython(['concat', '--output', merged, ...copied], { systemPython: true });
    console.log(out);
    return;
  }

  if (cmd === 'clean') {
    const merged = path.join(projectDir, 'work', 'merged.mp4');
    if (!fs.existsSync(merged)) throw new Error(`No merged clip at ${merged}. Run "init" first.`);
    const trPath = path.join(projectDir, 'work', 'transcript.json');
    if (!fs.existsSync(trPath) || flags.retranscribe) {
      const tArgs = ['transcribe', merged, trPath, '--model', flags.model || 'small.en'];
      if (flags.language) tArgs.push('--language', flags.language);
      runPython(tArgs);
    }
    const cutsPath = path.join(projectDir, 'work', 'cuts.json');
    const aArgs = ['analyze', trPath, cutsPath, '--pace', flags.pace || 'tight'];
    if (flags.script) aArgs.push('--script', path.resolve(flags.script));
    if (flags['keep-fillers']) aArgs.push('--keep-fillers');
    runPython(aArgs, { systemPython: true });

    const cleanMp4 = path.join(projectDir, 'work', 'clean.mp4');
    const cleanTr = path.join(projectDir, 'work', 'clean-transcript.json');
    runPython([
      'clean', merged, cutsPath, cleanMp4,
      '--transcript', trPath,
      '--transcript-out', cleanTr,
      '--crossfade', String(flags.crossfade || '0.035'),
      '--jcut', String(flags.jcut || '0.0'),
    ], { systemPython: true });

    const cuts = JSON.parse(fs.readFileSync(cutsPath, 'utf8'));
    const cleanTrData = JSON.parse(fs.readFileSync(cleanTr, 'utf8'));
    const recs = recommendPresets(cleanTrData.text, cuts.things_to_show);
    console.log(JSON.stringify({
      status: 'ok',
      pace: cuts.pace,
      original_duration: cuts.original_duration,
      clean_duration: cuts.clean_duration,
      saved_seconds: cuts.saved_seconds,
      segments: cuts.segments,
      retakes_auto_cut: cuts.retakes.filter(r => r.verdict === 'cut-first').length,
      things_to_show: cuts.things_to_show,
      recommended_presets: recs,
      clean_video: cleanMp4,
      clean_transcript: cleanTr,
    }, null, 2));
    return;
  }

  if (cmd === 'cutout') {
    const src = flags.input ? path.resolve(flags.input) : path.join(projectDir, 'work', 'clean.mp4');
    const fallback = fs.existsSync(src) ? src : path.join(projectDir, 'work', 'merged.mp4');
    const out = path.join(projectDir, 'work', 'matte.mp4');
    const args = ['cutout', fallback, out, '--mode', flags.mode || 'modnet'];
    if (flags.start !== undefined) args.push('--start', String(flags.start));
    if (flags.end !== undefined) args.push('--end', String(flags.end));
    if (flags['key-color']) args.push('--key-color', flags['key-color']);
    console.log(runPython(args, { systemPython: flags.mode === 'greenscreen' }));
    return;
  }

  if (cmd === 'track') {
    const src = flags.input ? path.resolve(flags.input) : path.join(projectDir, 'work', 'clean.mp4');
    const fallback = fs.existsSync(src) ? src : path.join(projectDir, 'work', 'merged.mp4');
    const out = path.join(projectDir, 'work', 'track.json');
    const args = ['track', fallback, out];
    if (flags.box) args.push('--box', flags.box);
    else args.push('--auto', flags.auto || 'face');
    if (flags.start !== undefined) args.push('--start', String(flags.start));
    if (flags.end !== undefined) args.push('--end', String(flags.end));
    console.log(runPython(args));
    return;
  }

  if (cmd === 'capture-web') {
    const url = pos[2];
    if (!url) throw new Error('Usage: vyn-cut.mjs capture-web <project-dir> <https://url> [--duration 10]');
    const out = path.join(projectDir, 'work', flags.name || 'bg-web.mp4');
    const res = await captureScrollingWeb({
      url,
      outputPath: out,
      duration: Number(flags.duration || 10),
      fps: Number(flags.fps || 30),
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === 'scaffold-plan') {
    const trPath = path.join(projectDir, 'work', 'clean-transcript.json');
    const transcript = fs.existsSync(trPath) ? JSON.parse(fs.readFileSync(trPath, 'utf8')) : { duration: 10, words: [] };
    const plan = scaffoldPlanObject(transcript, {
      preset: flags.preset || 'hype-behind',
      theme: flags.theme,
      bgStyle: flags['bg-style'],
      bgLabel: flags['bg-label'],
      captions: flags.captions,
      cta: flags.cta,
    });
    const planPath = path.join(projectDir, 'edit-plan.json');
    const mdPath = path.join(projectDir, 'edit-plan.md');
    fs.writeFileSync(planPath, JSON.stringify(plan, null, 2) + '\n', 'utf8');
    const md = buildPlanMarkdown(plan, transcript);
    fs.writeFileSync(mdPath, md, 'utf8');
    console.log(md);
    console.log(`Saved: ${planPath}`);
    return;
  }

  if (cmd === 'render') {
    const planPath = path.resolve(projectDir, flags.plan || 'edit-plan.json');
    if (!fs.existsSync(planPath)) throw new Error(`Edit plan not found: ${planPath}. Run "scaffold-plan" first.`);
    const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
    const speakerPath = fs.existsSync(path.join(projectDir, 'work', 'clean.mp4'))
      ? path.join(projectDir, 'work', 'clean.mp4')
      : path.join(projectDir, 'work', 'merged.mp4');
    if (!fs.existsSync(speakerPath)) throw new Error(`No speaker clip found in ${projectDir}/work/`);

    const transcriptPath = path.join(projectDir, 'work', 'clean-transcript.json');
    const trackPath = path.join(projectDir, 'work', 'track.json');
    const mattePath = path.join(projectDir, 'work', 'matte.mp4');
    const bgPath = flags.bg
      ? path.resolve(flags.bg)
      : (plan.bgFile ? path.resolve(projectDir, plan.bgFile) : (fs.existsSync(path.join(projectDir, 'work', 'bg-web.mp4')) && plan.bgStyle === 'custom' ? path.join(projectDir, 'work', 'bg-web.mp4') : null));

    // Auto-run person matting if the chosen preset/plan uses behind-speaker compositing
    const needsMatte = Boolean(
      PRESETS[plan.preset]?.needsMatte
      || (plan.bgStyle && plan.bgStyle !== 'none')
      || (Array.isArray(plan.bgScenes) && plan.bgScenes.length)
      || Boolean(bgPath)
      || Boolean(plan.orbit?.items?.length)
      || (plan.beats || []).some(b => b.kind === 'hype-slam' || b.kind === 'polaroids')
    );
    if (needsMatte && !fs.existsSync(mattePath) && !flags['no-matte']) {
      runPython(['cutout', speakerPath, mattePath, '--mode', flags.greenscreen ? 'greenscreen' : 'modnet'], {
        systemPython: Boolean(flags.greenscreen),
      });
    }

    // Mix broadcast audio (voice + beat-synced CC0 SFX + optional music bed)
    const masterWav = path.join(projectDir, 'work', 'master.wav');
    const mixArgs = ['mix-audio', speakerPath, masterWav, '--plan', planPath];
    if (flags.music) mixArgs.push('--music', path.resolve(flags.music));
    if (flags['music-db']) mixArgs.push('--music-db', String(flags['music-db']));
    runPython(mixArgs, { systemPython: true });

    const outPath = path.resolve(projectDir, flags.out || (flags.preview ? 'renders/preview.mp4' : 'renders/v1.mp4'));
    const res = await renderComposition({
      projectDir,
      speakerPath,
      planPath,
      transcriptPath,
      trackPath,
      mattePath: needsMatte ? mattePath : null,
      bgPath,
      audioPath: masterWav,
      outputPath: outPath,
      preview: Boolean(flags.preview),
    });

    // Automatic QA + 3x3 visual storyboard
    const sbPath = path.join(projectDir, 'qa', `${path.basename(outPath, '.mp4')}-storyboard.jpg`);
    const qaPath = path.join(projectDir, 'qa', `${path.basename(outPath, '.mp4')}-verify.json`);
    const qaRaw = runPython(['verify', outPath, '--storyboard', sbPath, '--output', qaPath], { systemPython: true });
    console.log(JSON.stringify({ render: res, verify: JSON.parse(qaRaw) }, null, 2));
    return;
  }

  if (cmd === 'wrap') {
    const edited = flags.edited ? path.resolve(projectDir, flags.edited) : path.join(projectDir, 'renders', 'v1.mp4');
    const raw = flags.raw ? path.resolve(projectDir, flags.raw) : path.join(projectDir, 'work', 'merged.mp4');
    if (!fs.existsSync(edited)) throw new Error(`Edited clip not found: ${edited}`);
    if (!fs.existsSync(raw)) throw new Error(`Raw clip not found: ${raw}`);
    const outPath = path.resolve(projectDir, flags.out || 'renders/raw-vs-ai.mp4');
    const res = await wrapRawVsAi({
      rawPath: raw,
      editedPath: edited,
      outputPath: outPath,
      headline: flags.headline || 'Same Raw Clip. One Chat.',
      subhead: flags.subhead || 'Edited with VynCut (Free AI Skill)',
      badge: flags.badge || '',
      layout: flags.layout || 'side',
      theme: flags.theme || 'coral-ad',
    });
    const sbPath = path.join(projectDir, 'qa', `${path.basename(outPath, '.mp4')}-storyboard.jpg`);
    const qaRaw = runPython(['verify', outPath, '--storyboard', sbPath], { systemPython: true });
    console.log(JSON.stringify({ wrap: res, verify: JSON.parse(qaRaw) }, null, 2));
    return;
  }

  throw new Error(`Unknown command "${cmd}". Run: node vyn-cut.mjs --help`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`vyn-cut error: ${err.message}`);
    process.exit(1);
  });
}
