#!/usr/bin/env python3
"""VynCut local media engine: multi-take merge, Whisper word timestamps, smart pause/retake cleaning,
MODNet/greenscreen person matting, hand/face tracking, procedural CC0 SFX, audio mix, and export QA.

100% local, zero paid API keys, zero external CDNs. Cross-platform (macOS, Linux, Windows).
"""
import argparse
import difflib
import hashlib
import json
import math
import os
from pathlib import Path
import random
import re
import struct
import subprocess
import sys
import venv
import wave

SKILL_DIR = Path(__file__).resolve().parent
HOME = Path(os.environ.get('VYN_CUT_HOME', Path.home() / '.vyn-cut')).expanduser().resolve()
MODELS_DIR = Path(os.environ.get('VYN_CUT_MODELS', HOME / 'models')).expanduser().resolve()
SFX_DIR = Path(os.environ.get('VYN_CUT_SFX', HOME / 'sfx')).expanduser().resolve()

WHISPER_MODELS = {
    'tiny.en': 'Systran/faster-whisper-tiny.en',
    'base.en': 'Systran/faster-whisper-base.en',
    'base': 'Systran/faster-whisper-base',
    'small.en': 'Systran/faster-whisper-small.en',
    'small': 'Systran/faster-whisper-small',
    'medium': 'Systran/faster-whisper-medium',
}

# Apache-2.0 MODNet portrait matting ONNX (~25 MB, runs cleanly on CPU)
MODNET = dict(
    repo='Xenova/modnet',
    revision='fa2fa546052fba4c08921230a26cc69a333fca12',
    file='onnx/model.onnx',
)

PACE_PRESETS = {
    'snappy': dict(max_pause=0.18, speech_pad=0.05, min_cut=0.24, retake_pause=0.45, desc='High-energy ads & viral hooks'),
    'tight': dict(max_pause=0.32, speech_pad=0.08, min_cut=0.38, retake_pause=0.55, desc='Punchy creator reels (default)'),
    'natural': dict(max_pause=0.55, speech_pad=0.13, min_cut=0.65, retake_pause=0.60, desc='Calm storytelling & tutorials'),
}

FILLERS = {'um', 'umm', 'uh', 'uhh', 'er', 'erm', 'ah', 'hmm', 'mm', 'mhm'}
REJECTIONS = {'sorry', 'again', 'wait', 'scratch', 'redo', 'oops', 'cutoff'}

# Patterns for the "Things to Show" smart B-roll / asset detector
VISUAL_CUE_RULES = [
    ('website', re.compile(r'\b(website|webpage|landing page|homepage|portfolio|site|\.com|\.ai|\.io|link below)\b', re.I),
     'Live webpage or URL to scroll behind you (paste URL for automatic capture, or skip)'),
    ('prompt_screen', re.compile(r'\b(chatgpt|claude|prompt|typing|screen recording|chatting with|terminal|command|code)\b', re.I),
     'Prompt text or screen recording to show in split-screen (or let VynCut animate the prompt automatically)'),
    ('proof_stats', re.compile(r'\b(insights|analytics|views|stats|numbers|dashboard|reach|revenue|crores|lakhs|followers|skip rate|share rate|graph|chart)\b', re.I),
     'Screenshot of real stats / Insights / proof card to pop on screen'),
    ('checklist', re.compile(r'\b(steps|rules|mistakes|things|checklist|framework|hacks|ways|tips|places)\b', re.I),
     'Numbered list items to animate point-by-point on screen'),
    ('comparison', re.compile(r'\b(before and after|raw video|raw clip|instead of|versus|vs\.?|compare|old way|new way)\b', re.I),
     'Before/after comparison visual or Raw-vs-AI split wrapper'),
    ('background_scene', re.compile(r'\b(beach|cafe|coffee shop|studio|office|messy room|messy wall|background|behind me|green screen)\b', re.I),
     'Custom background image/video for bg-swap (or pick a built-in VynCut studio/beach/cafe/obsidian scene)'),
    ('brand_logo', re.compile(r'\b(logo|brand|app|icon|product|tool)\b', re.I),
     'Logo PNG/SVG to pin to your hand, corner, or closing card'),
]


def venv_python():
    override = os.environ.get('VYN_CUT_PYTHON')
    if override and Path(override).exists():
        return Path(override)
    if os.name == 'nt':
        return HOME / 'venv' / 'Scripts' / 'python.exe'
    return HOME / 'venv' / 'bin' / 'python'


def run(args, check=True):
    return subprocess.run(args, check=check, capture_output=True, text=True)


def run_bytes(args):
    return subprocess.run(args, check=True, capture_output=True).stdout


def ensure_venv():
    py = venv_python()
    cur = Path(sys.executable).resolve()
    if py.exists() and cur != py.resolve():
        # Re-exec inside the isolated venv only when needed
        os.execv(str(py), [str(py), str(Path(__file__).resolve()), *sys.argv[1:]])
    # Verify required packages exist even if running in a custom environment
    try:
        import faster_whisper  # noqa: F401
        import onnxruntime  # noqa: F401
        import cv2  # noqa: F401
        import numpy  # noqa: F401
    except ImportError as exc:
        raise RuntimeError(
            f'Local AI packages not installed ({exc.name}). Run: node vyn-cut.mjs setup'
        ) from exc


def probe(file_path):
    raw = run(['ffprobe', '-v', 'error', '-show_streams', '-show_format', '-of', 'json', str(file_path)]).stdout
    return json.loads(raw)


def video_dims(info):
    video = next(s for s in info['streams'] if s['codec_type'] == 'video')
    w, h = int(video['width']), int(video['height'])
    rot = 0
    for d in video.get('side_data_list', []):
        if 'rotation' in d:
            rot = abs(int(d['rotation']))
    if rot in (90, 270):
        w, h = h, w
    num, den = (int(x) for x in video.get('avg_frame_rate', '30/1').split('/'))
    fps = (num / den) if den else 30.0
    return w, h, fps


def tokens(text):
    return re.findall(r"[\w']+", text.lower(), re.UNICODE)


# ---------------------------------------------------------------------------
# 1. Procedural CC0 Studio SFX Generator (Zero external downloads, zero deps)
# ---------------------------------------------------------------------------
def _write_wav(path, samples_l, samples_r=None, rate=48000):
    if samples_r is None:
        samples_r = samples_l
    peak = max((max(abs(a), abs(b)) for a, b in zip(samples_l, samples_r)), default=1e-6)
    target = 10 ** (-1.0 / 20.0)  # -1 dBFS
    scale = (target / peak) if peak > 1e-6 else 1.0
    buf = bytearray()
    for a, b in zip(samples_l, samples_r):
        la = max(-1.0, min(1.0, a * scale))
        rb = max(-1.0, min(1.0, b * scale))
        buf += struct.pack('<hh', int(la * 32767), int(rb * 32767))
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), 'wb') as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(rate)
        wf.writeframes(bytes(buf))


def _one_pole_lp(seq, alpha):
    out, y = [], 0.0
    for x in seq:
        y = y + alpha * (x - y)
        out.append(y)
    return out


def _one_pole_hp(seq, alpha):
    out, y, prev = [], 0.0, 0.0
    for x in seq:
        y = alpha * (y + x - prev)
        prev = x
        out.append(y)
    return out


def generate_sfx_pack(out_dir=SFX_DIR):
    """Synthesize 8 clean, CC0 studio SFX WAV files locally (48 kHz stereo, -1 dBFS)."""
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    rate = 48000
    rng = random.Random(42)

    specs = {}

    # 1. whoosh.wav — filtered air sweep with gentle stereo movement (0.38s)
    n = int(0.38 * rate)
    raw = [rng.uniform(-1.0, 1.0) for _ in range(n)]
    lp = _one_pole_lp(_one_pole_lp(raw, 0.09), 0.12)
    bp = _one_pole_hp(lp, 0.94)
    wl, wr = [], []
    for i, v in enumerate(bp):
        u = i / n
        env = math.sin(math.pi * u) ** 1.7
        tone = 0.22 * math.sin(2 * math.pi * (140 + 420 * u) * (i / rate)) * env
        pan = 0.5 + 0.35 * (2 * u - 1)
        sig = (v * 2.4 + tone) * env
        wl.append(sig * (1.0 - pan * 0.45))
        wr.append(sig * (0.55 + pan * 0.45))
    _write_wav(out_dir / 'whoosh.wav', wl, wr, rate)
    specs['whoosh'] = dict(duration_s=0.38, peak_offset_s=0.19, role='transition / bg-swap / card slide')

    # 2. pop.wav — crisp pitch-bent bubble/card pop (0.14s)
    n = int(0.14 * rate)
    pop, phase = [], 0.0
    for i in range(n):
        t = i / rate
        freq = 560.0 * math.exp(-t * 22.0) + 195.0
        phase += 2 * math.pi * freq / rate
        env = math.exp(-t * 32.0) * min(1.0, i / (0.004 * rate))
        pop.append((math.sin(phase) + 0.28 * math.sin(2 * phase)) * env)
    _write_wav(out_dir / 'pop.wav', pop, pop, rate)
    specs['pop'] = dict(duration_s=0.14, peak_offset_s=0.012, role='badge / proof card / checklist item')

    # 3. snap.wav — sharp transient finger-snap burst (0.11s)
    n = int(0.11 * rate)
    noise = [rng.uniform(-1.0, 1.0) for _ in range(n)]
    hp = _one_pole_hp(noise, 0.80)
    bp = _one_pole_lp(hp, 0.45)
    snap = []
    for i, v in enumerate(bp):
        t = i / rate
        crack = v * math.exp(-t * 72.0)
        body = 0.55 * math.sin(2 * math.pi * 1650 * t) * math.exp(-t * 95.0)
        sub = 0.35 * math.sin(2 * math.pi * 240 * t) * math.exp(-t * 48.0)
        snap.append(crack + body + sub)
    _write_wav(out_dir / 'snap.wav', snap, snap, rate)
    specs['snap'] = dict(duration_s=0.11, peak_offset_s=0.006, role='instant background swap / finger snap')

    # 4. impact.wav — deep sub-bass boom + muted punch (0.55s)
    n = int(0.55 * rate)
    imp, phase = [], 0.0
    click_n = _one_pole_lp([rng.uniform(-1.0, 1.0) for _ in range(n)], 0.16)
    for i in range(n):
        t = i / rate
        freq = 105.0 * math.exp(-t * 7.5) + 38.0
        phase += 2 * math.pi * freq / rate
        sub = math.sin(phase) * math.exp(-t * 5.8) * min(1.0, i / (0.005 * rate))
        punch = 0.75 * click_n[i] * math.exp(-t * 42.0)
        imp.append(sub + punch)
    _write_wav(out_dir / 'impact.wav', imp, imp, rate)
    specs['impact'] = dict(duration_s=0.55, peak_offset_s=0.015, role='behind-head slam / hook drop')

    # 5. click.wav — crisp UI switch click (0.06s)
    n = int(0.06 * rate)
    clk = []
    for i in range(n):
        t = i / rate
        sig = (math.sin(2 * math.pi * 1900 * t) + 0.5 * math.sin(2 * math.pi * 3200 * t)) * math.exp(-t * 140.0)
        clk.append(sig)
    _write_wav(out_dir / 'click.wav', clk, clk, rate)
    specs['click'] = dict(duration_s=0.06, peak_offset_s=0.004, role='UI button / toggle / bullet')

    # 6. type.wav — soft tactile keystroke tap (0.05s)
    n = int(0.05 * rate)
    kn = _one_pole_lp(_one_pole_hp([rng.uniform(-1.0, 1.0) for _ in range(n)], 0.85), 0.35)
    typ = []
    for i, v in enumerate(kn):
        t = i / rate
        thock = 0.45 * math.sin(2 * math.pi * 620 * t) * math.exp(-t * 150.0)
        typ.append((v * 1.4 + thock) * math.exp(-t * 110.0))
    _write_wav(out_dir / 'type.wav', typ, typ, rate)
    specs['type'] = dict(duration_s=0.05, peak_offset_s=0.003, role='live prompt / terminal typing')

    # 7. chime.wav — warm two-tone harmonic bell (0.48s)
    n = int(0.48 * rate)
    chm = []
    for i in range(n):
        t = i / rate
        env1 = math.exp(-t * 7.5) * min(1.0, i / (0.006 * rate))
        n1 = (math.sin(2 * math.pi * 587.33 * t) + 0.3 * math.sin(2 * math.pi * 1174.66 * t)) * env1
        t2 = t - 0.085
        n2 = 0.0
        if t2 > 0:
            env2 = math.exp(-t2 * 7.2) * min(1.0, t2 / 0.006)
            n2 = (math.sin(2 * math.pi * 880.0 * t2) + 0.25 * math.sin(2 * math.pi * 1760.0 * t2)) * env2
        chm.append(0.6 * n1 + 0.65 * n2)
    _write_wav(out_dir / 'chime.wav', chm, chm, rate)
    specs['chime'] = dict(duration_s=0.48, peak_offset_s=0.095, role='payoff / CTA / completion')

    # 8. riser.wav — rising filtered swell (0.85s)
    n = int(0.85 * rate)
    rn = _one_pole_lp([rng.uniform(-1.0, 1.0) for _ in range(n)], 0.14)
    ris, phase = [], 0.0
    for i, v in enumerate(rn):
        u = i / n
        env = (u ** 2.1) * (1.0 if u < 0.94 else max(0.0, (1.0 - u) / 0.06))
        freq = 120.0 + 620.0 * (u ** 1.8)
        phase += 2 * math.pi * freq / rate
        ris.append((v * 1.4 + 0.32 * math.sin(phase)) * env)
    _write_wav(out_dir / 'riser.wav', ris, ris, rate)
    specs['riser'] = dict(duration_s=0.85, peak_offset_s=0.79, role='buildup before reveal')

    (out_dir / 'manifest.json').write_text(json.dumps(specs, indent=2) + '\n', encoding='utf-8')
    return dict(status='ok', dir=str(out_dir), sounds=list(specs.keys()))


# ---------------------------------------------------------------------------
# 2. Setup isolated local Python runtime + SFX pack
# ---------------------------------------------------------------------------
def cmd_setup(_args):
    HOME.mkdir(parents=True, exist_ok=True)
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    sfx_res = generate_sfx_pack(SFX_DIR)

    override = os.environ.get('VYN_CUT_PYTHON')
    if override and Path(override).exists():
        run([override, '-c', 'import faster_whisper, onnxruntime, cv2, numpy, PIL; cv2.TrackerCSRT.create'])
        print(json.dumps(dict(status='ok', python=override, sfx=sfx_res['sounds'], home=str(HOME)), indent=2))
        return

    req = SKILL_DIR / 'requirements.txt'
    stamp = hashlib.sha256(req.read_bytes() + sys.version.encode()).hexdigest()
    marker = HOME / 'installed.sha256'
    py = venv_python()
    if not py.exists():
        venv.create(HOME / 'venv', with_pip=True)
    if not marker.exists() or marker.read_text(encoding='utf-8').strip() != stamp:
        subprocess.run(
            [str(py), '-m', 'pip', 'install', '--disable-pip-version-check', '-r', str(req)],
            check=True,
        )
        marker.write_text(stamp + '\n', encoding='utf-8')
    run([str(py), '-c', 'import faster_whisper, onnxruntime, cv2, numpy, PIL; cv2.TrackerCSRT.create'])
    print(json.dumps(dict(status='ok', python=str(py), sfx=sfx_res['sounds'], home=str(HOME)), indent=2))


# ---------------------------------------------------------------------------
# 3. Multi-Take Concat & 9:16 Normalization
# ---------------------------------------------------------------------------
def cmd_concat(args):
    inputs = [Path(p).expanduser().resolve() for p in args.inputs]
    for p in inputs:
        if not p.exists():
            raise FileNotFoundError(f'Input video not found: {p}')
    out = Path(args.output).expanduser().resolve()
    out.parent.mkdir(parents=True, exist_ok=True)
    w, h, fps = args.width, args.height, args.fps

    cmd = ['ffmpeg', '-nostdin', '-v', 'error', '-y']
    chains = []
    clip_meta = []
    offset = 0.0
    for idx, src in enumerate(inputs):
        info = probe(src)
        dur = float(info['format']['duration'])
        has_audio = any(s['codec_type'] == 'audio' for s in info['streams'])
        cmd += ['-i', str(src)]
        chains.append(
            f'[{idx}:v]scale={w}:{h}:force_original_aspect_ratio=increase,'
            f'crop={w}:{h},fps={fps},format=yuv420p,setsar=1[v{idx}]'
        )
        if has_audio:
            chains.append(f'[{idx}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a{idx}]')
        else:
            chains.append(f'anullsrc=r=48000:cl=stereo,atrim=0:{dur:.4f}[a{idx}]')
        clip_meta.append(dict(file=src.name, start=round(offset, 3), end=round(offset + dur, 3), duration=round(dur, 3)))
        offset += dur

    concat_inputs = ''.join(f'[v{i}][a{i}]' for i in range(len(inputs)))
    chains.append(f'{concat_inputs}concat=n={len(inputs)}:v=1:a=1[vout][aout]')
    cmd += [
        '-filter_complex', ';'.join(chains),
        '-map', '[vout]', '-map', '[aout]',
        '-c:v', 'libx264', '-crf', '18', '-preset', 'medium', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', str(out),
    ]
    run(cmd)
    out_info = probe(out)
    res = dict(
        status='ok',
        output=str(out),
        duration=round(float(out_info['format']['duration']), 3),
        width=w,
        height=h,
        fps=fps,
        clips=clip_meta,
    )
    meta_path = out.with_suffix('.json')
    meta_path.write_text(json.dumps(res, indent=2) + '\n', encoding='utf-8')
    print(json.dumps(res, indent=2))


# ---------------------------------------------------------------------------
# 4. Local Whisper Word-Level Transcription
# ---------------------------------------------------------------------------
def cmd_transcribe(args):
    ensure_venv()
    import numpy as np
    from faster_whisper import WhisperModel

    src = Path(args.input).expanduser().resolve()
    out = Path(args.output).expanduser().resolve()
    out.parent.mkdir(parents=True, exist_ok=True)
    info = probe(src)
    dur = float(info['format']['duration'])

    pcm = run_bytes([
        'ffmpeg', '-nostdin', '-v', 'error', '-i', str(src),
        '-vn', '-ac', '1', '-ar', '16000', '-f', 'f32le', '-',
    ])
    audio = np.frombuffer(pcm, dtype=np.float32)

    repo = WHISPER_MODELS.get(args.model, args.model)
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    model = WhisperModel(repo, device='cpu', compute_type='int8', download_root=str(MODELS_DIR))
    kwargs = dict(word_timestamps=True, vad_filter=False)
    if args.language:
        kwargs['language'] = args.language
    segments, detected = model.transcribe(audio, **kwargs)
    words = []
    for seg in segments:
        for w in (seg.words or []):
            txt = w.word.strip()
            if not txt:
                continue
            # Merge Whisper detached punctuation/number suffixes like ",000" or "'s" onto previous word
            if words and (txt.startswith((',', '.', '!', '?', ';', ':', "'", '’')) or (txt.startswith('%') and len(txt) == 1)):
                words[-1]['text'] += txt
                words[-1]['end'] = round(float(w.end), 3)
                continue
            words.append(dict(
                text=txt,
                start=round(float(w.start), 3),
                end=round(float(w.end), 3),
                probability=round(float(w.probability), 3),
            ))
    res = dict(
        status='ok',
        source=src.name,
        duration=round(dur, 3),
        model=args.model,
        language=detected.language,
        language_probability=round(float(detected.language_probability), 3),
        text=' '.join(w['text'] for w in words),
        word_count=len(words),
        words=words,
    )
    out.write_text(json.dumps(res, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')
    print(json.dumps({k: v for k, v in res.items() if k != 'words'}, indent=2, ensure_ascii=False))


# ---------------------------------------------------------------------------
# 5. Smart Pause Removal + Retake Detector + "Things to Show" Asset Detector
# ---------------------------------------------------------------------------
def detect_things_to_show(words):
    """Scan spoken sentences for visual references (URLs, prompts, stats, checklists, bg-swaps)."""
    if not words:
        return []
    # Group into sentences / ~4s utterances
    chunks, cur = [], []
    for w in words:
        if cur and (w['start'] - cur[-1]['end'] > 0.7 or cur[-1]['text'].rstrip().endswith(('.', '!', '?'))):
            chunks.append(cur)
            cur = []
        cur.append(w)
    if cur:
        chunks.append(cur)

    found = []
    seen_kinds = set()
    for ch in chunks:
        line = ' '.join(w['text'] for w in ch)
        for kind, rx, prompt in VISUAL_CUE_RULES:
            m = rx.search(line)
            if m and (kind not in seen_kinds or len(found) < 8):
                seen_kinds.add(kind)
                found.append(dict(
                    kind=kind,
                    t=round(ch[0]['start'], 2),
                    end=round(ch[-1]['end'], 2),
                    trigger=m.group(0),
                    quote=line,
                    suggestion=prompt,
                ))
    return found


def analyze_transcript(transcript, pace='tight', script=None, drop_fillers=True):
    cfg = PACE_PRESETS[pace]
    dur = float(transcript.get('duration') or 0.0)
    words = [dict(w, tok=(tokens(w['text']) or [''])[0]) for w in transcript.get('words', [])]
    if not words:
        return dict(
            pace=pace, original_duration=round(dur, 3), clean_duration=round(dur, 3),
            saved_seconds=0.0, keep=[[0.0, round(dur, 3)]] if dur > 0 else [],
            retakes=[], fillers=[], things_to_show=[],
        )

    # 1. Detect phrase restarts / retakes
    pause_split = cfg['retake_pause']
    phrases = []
    for i, w in enumerate(words):
        if not phrases or w['start'] - words[i - 1]['end'] >= pause_split:
            phrases.append([])
        phrases[-1].append(w)

    script_tokens = tokens(re.sub(r'\[[^\]]*\]', ' ', script)) if script else None

    def phrase_info(ws):
        probs = [w.get('probability', 1.0) for w in ws]
        toks = [w['tok'] for w in ws if w['tok'] not in FILLERS]
        info = dict(
            text=' '.join(w['text'] for w in ws),
            start=ws[0]['start'],
            end=ws[-1]['end'],
            meanP=round(sum(probs) / len(probs), 2),
            minP=round(min(probs), 2),
            complete=ws[-1]['text'].rstrip().endswith(('.', '!', '?')),
        )
        if script_tokens and toks:
            blocks = difflib.SequenceMatcher(None, toks, script_tokens, autojunk=False).get_matching_blocks()
            info['scriptMatch'] = round(sum(b.size for b in blocks) / len(toks), 2)
        return info

    retakes, used = [], set()
    for j, later in enumerate(phrases):
        head = [w['tok'] for w in later if w['tok'] not in FILLERS][:6]
        if len(head) < 2:
            continue
        for i in range(j - 1, max(-1, j - 5), -1):
            if later[0]['start'] - phrases[i][-1]['end'] > 25.0 or i in used:
                break
            toks = [w['tok'] for w in phrases[i]]
            match = next((k for k in range(len(toks)) if toks[k:k + 2] == head[:2]), None)
            if match is None:
                continue
            first = phrase_info(phrases[i][match:] + [w for p in phrases[i + 1:j] for w in p])
            second = phrase_info(later)
            between = {w['tok'] for p in phrases[i + 1:j] for w in p}
            if first['complete'] and not (between & REJECTIONS) and difflib.SequenceMatcher(
                    None, tokens(first['text']), tokens(second['text'])).ratio() < 0.6:
                continue
            reasons, verdict = [], 'ask'
            same = tokens(first['text']) == tokens(second['text'])
            if same and first['complete'] and min(first['minP'], second['minP']) >= 0.6 \
                    and later[0]['start'] - phrases[j - 1][-1]['end'] < 0.8 and len(head) <= 4:
                verdict, reasons = 'keep-both', ['short deliberate emphasis repeat']
            else:
                if first['minP'] < 0.5:
                    reasons.append(f"unclear word in first take (p={first['minP']})")
                if not first['complete'] and second['complete']:
                    reasons.append('first take unfinished; later take finishes cleanly')
                if len(tokens(second['text'])) > len(tokens(first['text'])) and not same:
                    reasons.append('later take is fuller')
                if between & REJECTIONS:
                    reasons.append(f"spoken redo marker ({', '.join(sorted(between & REJECTIONS))})")
                if 'scriptMatch' in first and second['scriptMatch'] - first['scriptMatch'] >= 0.15:
                    reasons.append('later take matches script better')
                if reasons or (same and later[0]['start'] - first['end'] >= 0.8):
                    verdict = 'cut-first'
                    if not reasons:
                        reasons.append('repeated full take after pause')
            retakes.append(dict(
                type='restart', verdict=verdict, reasons=reasons,
                cut=dict(start=first['start'], end=later[0]['start']),
                first=first, second=second,
            ))
            used.add(i)
            break

    # Pass 2: intra-phrase restarts (speaker stumbles and restarts opening 2+ words with a >=0.15s breath dip)
    for idx_p, p in enumerate(phrases):
        if idx_p in used or len(p) < 5:
            continue
        for k in range(2, len(p) - 2):
            if p[k]['start'] - p[k - 1]['end'] < 0.15:
                continue
            after = [w['tok'] for w in p[k:] if w['tok'] not in FILLERS][:4]
            if len(after) < 2:
                continue
            before_toks = [w['tok'] for w in p[:k]]
            m0 = next((m for m in range(len(before_toks) - 1) if before_toks[m:m + 2] == after[:2]), None)
            if m0 is not None:
                first_part, second_part = phrase_info(p[m0:k]), phrase_info(p[k:])
                retakes.append(dict(
                    type='breath-dip-restart',
                    verdict='cut-first' if len(tokens(second_part['text'])) >= len(tokens(first_part['text'])) else 'ask',
                    reasons=['intra-phrase breath dip followed by restarted opening words'],
                    cut=dict(start=first_part['start'], end=p[k]['start']),
                    first=first_part,
                    second=second_part,
                ))
                break

    # Build dropped ranges from auto cut-first retakes + isolated fillers
    drop_ranges = [[r['cut']['start'], r['cut']['end']] for r in retakes if r['verdict'] == 'cut-first']
    fillers_found = []
    for idx, w in enumerate(words):
        if w['tok'] in FILLERS:
            prev_gap = w['start'] - words[idx - 1]['end'] if idx > 0 else 1.0
            next_gap = words[idx + 1]['start'] - w['end'] if idx + 1 < len(words) else 1.0
            isolated = prev_gap >= 0.12 and next_gap >= 0.12
            fillers_found.append(dict(text=w['text'], start=w['start'], end=w['end'], isolated=isolated))
            if drop_fillers and isolated:
                drop_ranges.append([max(0.0, w['start'] - 0.02), w['end'] + 0.02])

    # Keep surviving words
    def is_dropped(w):
        mid = 0.5 * (w['start'] + w['end'])
        return any(a <= mid <= b for a, b in drop_ranges)

    kept_words = [w for w in words if not is_dropped(w)]
    if not kept_words:
        kept_words = words

    # 2. Collapse pauses longer than max_pause while keeping speech_pad breath handles
    pad = cfg['speech_pad']
    min_cut = cfg['min_cut']
    keep = []
    seg_start = max(0.0, kept_words[0]['start'] - pad)
    seg_end = min(dur, kept_words[0]['end'] + pad) if dur > 0 else kept_words[0]['end'] + pad

    for prev_w, w in zip(kept_words, kept_words[1:]):
        gap = w['start'] - prev_w['end']
        was_retake_jump = any(prev_w['end'] <= b and w['start'] >= a for a, b in drop_ranges if b - a > 0.05)
        if was_retake_jump or gap >= min_cut:
            keep.append([round(seg_start, 3), round(min(dur, prev_w['end'] + pad) if dur else prev_w['end'] + pad, 3)])
            seg_start = max(0.0, w['start'] - pad)
        seg_end = min(dur, w['end'] + pad) if dur else w['end'] + pad

    keep.append([round(seg_start, 3), round(seg_end, 3)])

    # Merge any overlapping or tiny-gap intervals (<0.08s)
    merged_keep = []
    for a, b in keep:
        if b - a < 0.08:
            continue
        if merged_keep and a - merged_keep[-1][1] < 0.08:
            merged_keep[-1][1] = max(merged_keep[-1][1], b)
        else:
            merged_keep.append([a, b])

    clean_dur = round(sum(b - a for a, b in merged_keep), 3)
    things = detect_things_to_show(kept_words)
    return dict(
        status='ok',
        pace=pace,
        pace_config=cfg,
        original_duration=round(dur, 3),
        clean_duration=clean_dur,
        saved_seconds=round(max(0.0, dur - clean_dur), 3),
        segments=len(merged_keep),
        keep=merged_keep,
        retakes=retakes,
        fillers=fillers_found,
        things_to_show=things,
    )


def cmd_analyze(args):
    tr = json.loads(Path(args.transcript).expanduser().read_text(encoding='utf-8'))
    script = Path(args.script).expanduser().read_text(encoding='utf-8') if args.script else None
    res = analyze_transcript(tr, pace=args.pace, script=script, drop_fillers=not args.keep_fillers)
    out = Path(args.output).expanduser().resolve()
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(res, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')
    print(json.dumps({
        'status': 'ok',
        'pace': res['pace'],
        'original_duration': res['original_duration'],
        'clean_duration': res['clean_duration'],
        'saved_seconds': res['saved_seconds'],
        'segments': res['segments'],
        'retakes_auto_cut': sum(1 for r in res['retakes'] if r['verdict'] == 'cut-first'),
        'things_to_show': len(res['things_to_show']),
        'output': str(out),
    }, indent=2))


# ---------------------------------------------------------------------------
# 6. Apply Clean Cuts + Remap Word Timestamps to Cleaned Clock
# ---------------------------------------------------------------------------
def remap_words_to_clean(words, keep):
    """Map source word timestamps onto the concatenated kept-interval timeline."""
    remapped = []
    out_cursor = 0.0
    for a, b in keep:
        seg_len = b - a
        for w in words:
            mid = 0.5 * (w['start'] + w['end'])
            if a - 0.01 <= mid <= b + 0.01:
                ns = max(0.0, w['start'] - a) + out_cursor
                ne = min(seg_len, max(0.04, w['end'] - a)) + out_cursor
                if ne <= ns:
                    ne = ns + 0.05
                remapped.append(dict(
                    text=w['text'],
                    start=round(ns, 3),
                    end=round(ne, 3),
                    source_start=w['start'],
                    source_end=w['end'],
                    probability=w.get('probability', 1.0),
                ))
        out_cursor += seg_len
    return remapped, round(out_cursor, 3)


def cmd_clean(args):
    src = Path(args.input).expanduser().resolve()
    cuts = json.loads(Path(args.cuts).expanduser().read_text(encoding='utf-8'))
    out = Path(args.output).expanduser().resolve()
    out.parent.mkdir(parents=True, exist_ok=True)

    info = probe(src)
    dur = float(info['format']['duration'])
    has_video = any(s['codec_type'] == 'video' for s in info['streams'])
    keep = [[max(0.0, float(a)), min(dur, float(b))] for a, b in cuts.get('keep', []) if float(b) - float(a) > 0.08]
    if not keep:
        raise ValueError('No kept intervals in cuts JSON')

    cf = max(0.01, min(0.12, float(args.crossfade)))
    jc = max(-0.20, min(0.20, float(args.jcut)))
    n = len(keep)

    chains = []
    if has_video:
        for i, (a, b) in enumerate(keep):
            va = max(0.0, a + (jc if i > 0 else 0.0))
            vb = min(dur, b + (jc if i + 1 < n else 0.0))
            chains.append(f'[0:v]trim=start={va:.4f}:end={vb:.4f},setpts=PTS-STARTPTS[v{i}]')
        chains.append(''.join(f'[v{i}]' for i in range(n)) + f'concat=n={n}:v=1:a=0[vout]')

    for i, (a, b) in enumerate(keep):
        aa = max(0.0, a - (cf / 2 if i > 0 else 0.0))
        ab = min(dur, b + (cf / 2 if i + 1 < n else 0.0))
        chains.append(f'[0:a]atrim=start={aa:.4f}:end={ab:.4f},asetpts=PTS-STARTPTS[a{i}]')

    if n == 1:
        chains.append('[a0]loudnorm=I=-16:TP=-1.5:LRA=11[aout]')
    else:
        prev = 'a0'
        for i in range(1, n):
            nxt = f'ax{i}' if i + 1 < n else 'acf'
            chains.append(f'[{prev}][a{i}]acrossfade=d={cf:.3f}:c1=qsin:c2=qsin[{nxt}]')
            prev = nxt
        chains.append('[acf]loudnorm=I=-16:TP=-1.5:LRA=11[aout]')

    cmd = ['ffmpeg', '-nostdin', '-v', 'error', '-y', '-i', str(src), '-filter_complex', ';'.join(chains)]
    if has_video:
        cmd += [
            '-map', '[vout]', '-map', '[aout]',
            '-c:v', 'libx264', '-crf', '18', '-preset', 'medium', '-pix_fmt', 'yuv420p',
            '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', str(out),
        ]
    else:
        cmd += ['-map', '[aout]', '-ar', '48000', str(out)]
    run(cmd)

    clean_info = probe(out)
    clean_dur = round(float(clean_info['format']['duration']), 3)
    res = dict(
        status='ok',
        output=str(out),
        original_duration=round(dur, 3),
        clean_duration=clean_dur,
        saved_seconds=round(max(0.0, dur - clean_dur), 3),
        segments=n,
        crossfade_s=cf,
    )

    if args.transcript:
        tr = json.loads(Path(args.transcript).expanduser().read_text(encoding='utf-8'))
        remapped, mapped_dur = remap_words_to_clean(tr.get('words', []), keep)
        out_tr = Path(args.transcript_out).expanduser().resolve() if args.transcript_out else out.with_name('clean-transcript.json')
        clean_tr = dict(
            status='ok',
            source=out.name,
            duration=clean_dur,
            mapped_duration=mapped_dur,
            language=tr.get('language', 'en'),
            text=' '.join(w['text'] for w in remapped),
            word_count=len(remapped),
            words=remapped,
            things_to_show=detect_things_to_show(remapped),
        )
        out_tr.write_text(json.dumps(clean_tr, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')
        res['clean_transcript'] = str(out_tr)

    print(json.dumps(res, indent=2))


# ---------------------------------------------------------------------------
# 7. AI Foreground Person Matting (MODNet ONNX) or Fast Green Screen
# ---------------------------------------------------------------------------
def cmd_cutout(args):
    src = Path(args.input).expanduser().resolve()
    out = Path(args.output).expanduser().resolve()
    out.parent.mkdir(parents=True, exist_ok=True)
    info = probe(src)
    dur = float(info['format']['duration'])
    w, h, fps = video_dims(info)
    start = max(0.0, float(args.start)) if args.start is not None else 0.0
    end = min(dur, float(args.end)) if args.end is not None else dur
    if end <= start or end - start > 180.0:
        raise ValueError(f'Invalid cutout range {start:.2f}..{end:.2f}s (max 180s)')

    span = ['-ss', f'{start:.3f}', '-to', f'{end:.3f}', '-i', str(src)]

    if args.mode == 'greenscreen':
        # Ultra-fast FFmpeg green-screen alpha matte extraction (<2s on CPU)
        color = args.key_color
        sim = args.similarity
        blend = args.blend
        vf = (
            f'format=rgba,chromakey={color}:{sim}:{blend},'
            f'alphaextract,boxblur=1:1,format=gray'
        )
        run([
            'ffmpeg', '-nostdin', '-v', 'error', '-y', *span,
            '-an', '-vf', vf,
            '-c:v', 'libx264', '-crf', '14', '-preset', 'fast', '-pix_fmt', 'yuv420p',
            str(out),
        ])
        print(json.dumps(dict(
            status='ok', mode='greenscreen', output=str(out),
            start=round(start, 3), end=round(end, 3), width=w, height=h, fps=round(fps, 3),
        ), indent=2))
        return

    # AI Person Matting (Apache-2.0 MODNet ONNX — works on any messy room/wall)
    ensure_venv()
    import numpy as np
    import onnxruntime as ort
    from huggingface_hub import hf_hub_download

    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    model_path = hf_hub_download(
        MODNET['repo'], MODNET['file'], revision=MODNET['revision'], cache_dir=str(MODELS_DIR)
    )
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = max(2, min(4, os.cpu_count() or 2))
    session = ort.InferenceSession(model_path, opts, providers=['CPUExecutionProvider'])
    in_name = session.get_inputs()[0].name

    scale = 512.0 / min(w, h)
    sw = max(32, round(w * scale / 32) * 32)
    sh = max(32, round(h * scale / 32) * 32)

    dec = subprocess.Popen(
        ['ffmpeg', '-nostdin', '-v', 'error', '-threads', '2', *span, '-an',
         '-vf', f'scale={sw}:{sh}:flags=area,format=rgb24', '-f', 'rawvideo', '-'],
        stdout=subprocess.PIPE,
    )
    enc = subprocess.Popen(
        ['ffmpeg', '-nostdin', '-v', 'error', '-threads', '2', '-y',
         '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', f'{sw}x{sh}', '-r', f'{fps:.6f}', '-i', '-',
         '-vf', f'scale={w}:{h}:flags=bicubic,format=gray',
         '-an', '-c:v', 'libx264', '-crf', '14', '-preset', 'fast', '-pix_fmt', 'yuv420p', str(out)],
        stdin=subprocess.PIPE,
    )
    frame_bytes = sw * sh * 3
    prev_matte = None
    frames = 0
    while True:
        chunk = dec.stdout.read(frame_bytes)
        if not chunk or len(chunk) < frame_bytes:
            break
        img = np.frombuffer(chunk, dtype=np.uint8).reshape(sh, sw, 3).astype(np.float32)
        inp = ((img / 127.5) - 1.0).transpose(2, 0, 1)[None]
        matte = session.run(None, {in_name: inp})[0][0, 0]
        # Clean contrast push + gentle temporal EMA to eliminate edge flicker
        matte = np.clip((matte - 0.06) / 0.88, 0.0, 1.0)
        prev_matte = matte if prev_matte is None else (0.72 * matte + 0.28 * prev_matte)
        enc.stdin.write((np.clip(prev_matte, 0.0, 1.0) * 255.0).astype(np.uint8).tobytes())
        frames += 1

    enc.stdin.close()
    if dec.wait() or enc.wait() or not frames:
        raise RuntimeError('MODNet cutout failed; no matte frames written')
    print(json.dumps(dict(
        status='ok', mode='modnet', output=str(out), frames=frames,
        start=round(start, 3), end=round(end, 3), width=w, height=h, fps=round(fps, 3),
    ), indent=2))


# ---------------------------------------------------------------------------
# 8. Hand / Object / Auto-Face Tracker (OpenCV CSRT + Haar Face Auto-Init)
# ---------------------------------------------------------------------------
def cmd_track(args):
    ensure_venv()
    import cv2
    import numpy as np

    src = Path(args.input).expanduser().resolve()
    out = Path(args.output).expanduser().resolve()
    out.parent.mkdir(parents=True, exist_ok=True)
    info = probe(src)
    dur = float(info['format']['duration'])
    w, h, fps = video_dims(info)
    start = max(0.0, float(args.start)) if args.start is not None else 0.0
    end = min(dur, float(args.end)) if args.end is not None else dur

    # Downscale to 360px wide for 9x faster CPU tracking while preserving identical 0..1 normalized coords
    scale = min(1.0, 360.0 / max(w, 1))
    tw = max(32, int(round(w * scale / 2) * 2))
    th = max(32, int(round(h * scale / 2) * 2))
    sx, sy = tw / w, th / h

    box = None
    if args.box:
        raw_box = tuple(int(v) for v in args.box.split(','))
        if len(raw_box) != 4 or raw_box[2] < 4 or raw_box[3] < 4:
            raise ValueError('--box must be x,y,w,h in pixels')
        box = (int(raw_box[0] * sx), int(raw_box[1] * sy), max(4, int(raw_box[2] * sx)), max(4, int(raw_box[3] * sy)))

    cascade = None
    if args.auto == 'face':
        xml = Path(cv2.data.haarcascades) / 'haarcascade_frontalface_default.xml'
        cascade = cv2.CascadeClassifier(str(xml))

    dec = subprocess.Popen(
        ['ffmpeg', '-nostdin', '-v', 'error', '-threads', '2',
         '-ss', f'{start:.3f}', '-to', f'{end:.3f}', '-i', str(src),
         '-an', '-vf', f'scale={tw}:{th}:flags=area', '-pix_fmt', 'bgr24', '-f', 'rawvideo', '-'],
        stdout=subprocess.PIPE,
    )
    frame_size = tw * th * 3
    tracker = None
    points = []
    smooth = None
    idx = 0
    while True:
        chunk = dec.stdout.read(frame_size)
        if not chunk or len(chunk) < frame_size:
            break
        img = np.frombuffer(chunk, dtype=np.uint8).reshape(th, tw, 3)
        t = round(start + idx / fps, 3)

        if args.auto == 'face':
            # Haar detection every 3rd frame on 360px frame takes ~3ms/frame (no heavy CSRT needed for face!)
            if idx % 3 == 0 or not points:
                gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
                faces = cascade.detectMultiScale(gray, scaleFactor=1.15, minNeighbors=5, minSize=(int(tw * 0.14), int(tw * 0.14)))
                if len(faces) > 0:
                    fx, fy, fw, fh = max(faces, key=lambda r: r[2] * r[3])
                    found, found_box = True, (int(fx), int(fy), int(fw), int(fh))
                elif points:
                    found, found_box = False, None
                else:
                    found, found_box = True, (int(tw * 0.30), int(th * 0.22), int(tw * 0.40), int(tw * 0.40))
            else:
                found, found_box = False, None
        else:
            if tracker is None:
                if box is None:
                    raise ValueError('Provide --box x,y,w,h or --auto face')
                tracker = cv2.TrackerCSRT.create()
                tracker.init(img, box)
                found, found_box = True, box
            else:
                found, found_box = tracker.update(img)

        if found:
            bx, by, bw, bh = [float(v) for v in found_box]
            cur = [bx / tw, by / th, bw / tw, bh / th]
            smooth = cur if smooth is None else [0.35 * c + 0.65 * s for c, s in zip(cur, smooth)]
            nx, ny, nw, nh = smooth
            points.append(dict(
                t=t,
                x=round(nx, 4), y=round(ny, 4), w=round(nw, 4), h=round(nh, 4),
                cx=round(nx + nw * 0.5, 4), cy=round(ny + nh * 0.5, 4),
                headTopY=round(max(0.04, ny - nh * 0.22), 4),
            ))
        else:
            last = points[-1] if points else dict(x=0.32, y=0.22, w=0.36, h=0.22, cx=0.5, cy=0.33, headTopY=0.16)
            points.append(dict(last, t=t))
        idx += 1

    dec.wait()
    res = dict(
        status='ok',
        mode=args.auto or 'box',
        width=w, height=h, fps=round(fps, 3),
        frames=len(points),
        points=points,
    )
    out.write_text(json.dumps(res, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({k: v for k, v in res.items() if k != 'points'}, indent=2))


# ---------------------------------------------------------------------------
# 9. Broadcast Audio Mix (Voice + Beat-Synced SFX + Optional Music Bed)
# ---------------------------------------------------------------------------
def cmd_mix_audio(args):
    voice = Path(args.voice).expanduser().resolve()
    out = Path(args.output).expanduser().resolve()
    out.parent.mkdir(parents=True, exist_ok=True)
    plan = json.loads(Path(args.plan).expanduser().read_text(encoding='utf-8')) if args.plan else {}

    # Ensure procedural SFX pack exists
    if not (SFX_DIR / 'manifest.json').exists():
        generate_sfx_pack(SFX_DIR)

    info = probe(voice)
    dur = float(info['format']['duration'])

    cues = plan.get('sfx', [])
    cmd = ['ffmpeg', '-nostdin', '-v', 'error', '-y', '-i', str(voice)]
    chains = [f'[0:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad=whole_dur={dur:.4f}[v0]']
    mix_labels = ['[v0]']
    in_idx = 1

    music_path = args.music or plan.get('music')
    if music_path and Path(music_path).expanduser().exists():
        cmd += ['-stream_loop', '-1', '-i', str(Path(music_path).expanduser().resolve())]
        fade_st = max(0.0, dur - 1.2)
        mdb = float(args.music_db)
        chains.append(
            f'[{in_idx}:a]atrim=0:{dur:.4f},aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,'
            f'volume={mdb:.1f}dB,afade=t=in:st=0:d=0.4,afade=t=out:st={fade_st:.3f}:d=1.2[mus]'
        )
        mix_labels.append('[mus]')
        in_idx += 1

    for cue in cues:
        sound = str(cue.get('sound', 'pop')).strip()
        sfx_file = Path(sound) if Path(sound).exists() else (SFX_DIR / f'{sound}.wav')
        if not sfx_file.exists():
            continue
        t_ms = max(0, int(round(float(cue.get('t', 0.0)) * 1000)))
        gain = float(cue.get('gain_db', -15.0))
        cmd += ['-i', str(sfx_file)]
        chains.append(
            f'[{in_idx}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,'
            f'volume={gain:.1f}dB,adelay={t_ms}|{t_ms}[s{in_idx}]'
        )
        mix_labels.append(f'[s{in_idx}]')
        in_idx += 1

    if len(mix_labels) == 1:
        chains.append('[v0]loudnorm=I=-16:TP=-1.5:LRA=11[aout]')
    else:
        chains.append(
            ''.join(mix_labels) + f'amix=inputs={len(mix_labels)}:duration=first:normalize=0,'
            f'loudnorm=I=-16:TP=-1.5:LRA=11[aout]'
        )

    cmd += ['-filter_complex', ';'.join(chains), '-map', '[aout]', '-ar', '48000', '-ac', '2', str(out)]
    run(cmd)
    print(json.dumps(dict(status='ok', output=str(out), sfx_mixed=in_idx - (2 if music_path else 1), duration=round(dur, 3)), indent=2))


# ---------------------------------------------------------------------------
# 10. Automated Export QA + 3x3 Visual Storyboard Sheet
# ---------------------------------------------------------------------------
def cmd_verify(args):
    mp4 = Path(args.input).expanduser().resolve()
    info = probe(mp4)
    video = next((s for s in info['streams'] if s['codec_type'] == 'video'), None)
    audio = next((s for s in info['streams'] if s['codec_type'] == 'audio'), None)
    if not video or not audio:
        raise RuntimeError('Export missing video or audio stream')

    w, h, fps = video_dims(info)
    v_dur = float(video.get('duration') or info['format']['duration'])
    a_dur = float(audio.get('duration') or info['format']['duration'])
    av_delta = abs(v_dur - a_dur)

    # Loudness check via ebur128
    ebur = run(['ffmpeg', '-nostdin', '-i', str(mp4), '-af', 'ebur128=peak=true', '-f', 'null', '-'], check=False).stderr
    lufs_m = re.findall(r'I:\s+(-?[\d.]+)\s+LUFS', ebur)
    peak_m = re.findall(r'Peak:\s+(-?[\d.]+)\s+dBFS', ebur)
    lufs = float(lufs_m[-1]) if lufs_m else None
    peak = float(peak_m[-1]) if peak_m else None

    # Black frame check
    blk = run(['ffmpeg', '-nostdin', '-i', str(mp4), '-vf', 'blackdetect=d=0.4:pix_th=0.05', '-an', '-f', 'null', '-'], check=False).stderr
    black_spans = re.findall(r'black_duration:([\d.]+)', blk)

    issues = []
    if (w, h) != (1080, 1920):
        issues.append(f'Expected 1080x1920, got {w}x{h}')
    if av_delta > 0.25:
        issues.append(f'A/V duration delta too large: {av_delta:.3f}s')
    if lufs is not None and not (-22.0 <= lufs <= -11.0):
        issues.append(f'Loudness out of broadcast range: {lufs:.2f} LUFS')
    if peak is not None and peak > -0.3:
        issues.append(f'True peak clipping risk: {peak:.2f} dBFS')
    if black_spans:
        issues.append(f'Detected {len(black_spans)} black span(s) >= 0.4s')

    storyboard = Path(args.storyboard).expanduser().resolve() if args.storyboard else (mp4.parent / 'storyboard.jpg')
    storyboard.parent.mkdir(parents=True, exist_ok=True)
    # Render crisp 3x3 timestamped visual inspection sheet
    step_fps = max(0.08, 9.0 / max(v_dur, 1.0))
    vf = (
        f"fps={step_fps:.4f},scale=360:640,"
        f"drawbox=x=8:y=8:w=118:h=34:color=black@0.72:t=fill,"
        f"drawtext=text='%{{pts\\:hms}}':x=16:y=16:fontsize=18:fontcolor=white,"
        f"tile=3x3"
    )
    run(['ffmpeg', '-nostdin', '-v', 'error', '-y', '-i', str(mp4), '-vf', vf, '-frames:v', '1', str(storyboard)])

    res = dict(
        status='pass' if not issues else 'fail',
        file=str(mp4),
        size_mb=round(mp4.stat().st_size / (1024 * 1024), 2),
        width=w, height=h, fps=round(fps, 2),
        duration_s=round(v_dur, 3),
        av_delta_s=round(av_delta, 4),
        lufs=lufs,
        true_peak_db=peak,
        black_spans=len(black_spans),
        storyboard=str(storyboard),
        issues=issues,
    )
    if args.output:
        Path(args.output).expanduser().write_text(json.dumps(res, indent=2) + '\n', encoding='utf-8')
    print(json.dumps(res, indent=2))
    if issues:
        sys.exit(1)


def main():
    p = argparse.ArgumentParser(description='VynCut local media engine')
    sub = p.add_subparsers(dest='cmd', required=True)

    sub.add_parser('setup').set_defaults(func=cmd_setup)

    p_sfx = sub.add_parser('sfx')
    p_sfx.add_argument('--dir', default=str(SFX_DIR))
    p_sfx.set_defaults(func=lambda a: print(json.dumps(generate_sfx_pack(a.dir), indent=2)))

    p_cat = sub.add_parser('concat')
    p_cat.add_argument('--output', required=True)
    p_cat.add_argument('--width', type=int, default=1080)
    p_cat.add_argument('--height', type=int, default=1920)
    p_cat.add_argument('--fps', type=int, default=30)
    p_cat.add_argument('inputs', nargs='+')
    p_cat.set_defaults(func=cmd_concat)

    p_tr = sub.add_parser('transcribe')
    p_tr.add_argument('input')
    p_tr.add_argument('output')
    p_tr.add_argument('--model', default='small.en')
    p_tr.add_argument('--language', default=None)
    p_tr.set_defaults(func=cmd_transcribe)

    p_an = sub.add_parser('analyze')
    p_an.add_argument('transcript')
    p_an.add_argument('output')
    p_an.add_argument('--pace', choices=list(PACE_PRESETS.keys()), default='tight')
    p_an.add_argument('--script', default=None)
    p_an.add_argument('--keep-fillers', action='store_true')
    p_an.set_defaults(func=cmd_analyze)

    p_cl = sub.add_parser('clean')
    p_cl.add_argument('input')
    p_cl.add_argument('cuts')
    p_cl.add_argument('output')
    p_cl.add_argument('--transcript', default=None)
    p_cl.add_argument('--transcript-out', default=None)
    p_cl.add_argument('--crossfade', type=float, default=0.035)
    p_cl.add_argument('--jcut', type=float, default=0.0)
    p_cl.set_defaults(func=cmd_clean)

    p_co = sub.add_parser('cutout')
    p_co.add_argument('input')
    p_co.add_argument('output')
    p_co.add_argument('--mode', choices=['modnet', 'greenscreen'], default='modnet')
    p_co.add_argument('--start', type=float, default=None)
    p_co.add_argument('--end', type=float, default=None)
    p_co.add_argument('--key-color', default='0x00b140')
    p_co.add_argument('--similarity', type=float, default=0.18)
    p_co.add_argument('--blend', type=float, default=0.08)
    p_co.set_defaults(func=cmd_cutout)

    p_tk = sub.add_parser('track')
    p_tk.add_argument('input')
    p_tk.add_argument('output')
    p_tk.add_argument('--box', default=None)
    p_tk.add_argument('--auto', choices=['face'], default=None)
    p_tk.add_argument('--start', type=float, default=None)
    p_tk.add_argument('--end', type=float, default=None)
    p_tk.set_defaults(func=cmd_track)

    p_mx = sub.add_parser('mix-audio')
    p_mx.add_argument('voice')
    p_mx.add_argument('output')
    p_mx.add_argument('--plan', default=None)
    p_mx.add_argument('--music', default=None)
    p_mx.add_argument('--music-db', type=float, default=-22.0)
    p_mx.set_defaults(func=cmd_mix_audio)

    p_vf = sub.add_parser('verify')
    p_vf.add_argument('input')
    p_vf.add_argument('--storyboard', default=None)
    p_vf.add_argument('--output', default=None)
    p_vf.set_defaults(func=cmd_verify)

    args = p.parse_args()
    args.func(args)


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        sys.stderr.write(f'vyn-cut engine error: {exc}\n')
        sys.exit(1)
