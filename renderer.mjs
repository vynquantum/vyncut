#!/usr/bin/env node
/**
 * VynCut zero-dependency headless Chrome CDP renderer, Z-depth FFmpeg compositor,
 * live webpage scroll recorder, and Raw-vs-AI before/after split wrapper.
 *
 * Requires Node.js 22+ (native WebSocket + fetch), FFmpeg, and Chrome/Chromium.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STAGE_HTML = path.join(HERE, 'stage.html');
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);

export function findBrowser() {
  const candidates = [
    process.env.VYN_CUT_BROWSER,
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

export function probeVideo(filePath) {
  const raw = execFileSync('ffprobe', [
    '-v', 'error', '-show_streams', '-show_format', '-of', 'json', filePath,
  ], { encoding: 'utf8' });
  const info = JSON.parse(raw);
  const v = info.streams.find(s => s.codec_type === 'video');
  const dur = Number(v?.duration || info.format?.duration || 0);
  const [n, d] = (v?.avg_frame_rate || '30/1').split('/').map(Number);
  const fps = d ? n / d : 30;
  return { duration: dur, width: v?.width || 1080, height: v?.height || 1920, fps };
}

class CDPBrowser {
  constructor(proc, ws, userDataDir) {
    this.proc = proc;
    this.ws = ws;
    this.userDataDir = userDataDir;
    this.nextId = 1;
    this.pending = new Map();
    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : ev.data.toString());
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`CDP ${msg.error.message}`));
        else resolve(msg.result || {});
      }
    };
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evalJs(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`Stage JS error: ${res.exceptionDetails.text}`);
    }
    return res.result?.value;
  }

  async close() {
    try { this.ws.close(); } catch {}
    try { this.proc.kill('SIGKILL'); } catch {}
    if (this.userDataDir) {
      try { fs.rmSync(this.userDataDir, { recursive: true, force: true }); } catch {}
    }
  }
}

async function launchChrome(width = 1080, height = 1920, scale = 1) {
  if (typeof WebSocket !== 'function' || typeof fetch !== 'function') {
    throw new Error('Node.js 22+ is required (built-in WebSocket + fetch). Run: node --version');
  }
  const bin = findBrowser();
  if (!bin) {
    throw new Error('Chrome or Chromium not found. Install Google Chrome or set VYN_CUT_BROWSER=/path/to/chrome');
  }
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vyn-cut-chrome-'));
  const proc = spawn(bin, [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--hide-scrollbars',
    '--mute-audio',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    `--window-size=${Math.round(width * scale)},${Math.round(height * scale)}`,
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  const wsUrl = await new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => reject(new Error(`Chrome startup timeout: ${stderr.slice(-400)}`)), 15000);
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (${code}): ${stderr.slice(-400)}`));
    });
  });

  const baseHttp = wsUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*/, '');
  const targets = await (await fetch(`${baseHttp}/json/list`)).json();
  const pageTarget = targets.find(t => t.type === 'page');
  if (!pageTarget?.webSocketDebuggerUrl) {
    proc.kill('SIGKILL');
    throw new Error('No Chrome page target found');
  }

  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = (e) => reject(new Error(`Chrome WS connect error: ${e.message || e}`));
  });

  const browser = new CDPBrowser(proc, ws, userDataDir);
  await browser.send('Page.enable');
  await browser.send('Runtime.enable');
  await browser.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: scale,
    mobile: false,
  });
  return browser;
}

function loadAssetsAsDataUris(plan, projectDir) {
  const assets = {};
  const refs = new Set();
  for (const b of (plan.beats || [])) {
    if (b.image) refs.add(b.image);
    if (Array.isArray(b.cards)) {
      for (const c of b.cards) if (c.image) refs.add(c.image);
    }
  }
  for (const ref of refs) {
    const abs = path.isAbsolute(ref) ? ref : path.resolve(projectDir, ref);
    if (!fs.existsSync(abs)) continue;
    const ext = path.extname(abs).toLowerCase().replace('.', '') || 'png';
    const mime = ext === 'svg' ? 'image/svg+xml' : (ext === 'jpg' ? 'image/jpeg' : `image/${ext}`);
    assets[ref] = `data:${mime};base64,${fs.readFileSync(abs).toString('base64')}`;
  }
  return assets;
}

async function waitForPageLoad(browser, url, extraMs = 400) {
  await browser.send('Page.navigate', { url });
  for (let i = 0; i < 60; i++) {
    const state = await browser.evalJs('document.readyState');
    if (state === 'complete') break;
    await new Promise(r => setTimeout(r, 100));
  }
  await browser.evalJs('document.fonts ? document.fonts.ready.then(() => true) : true');
  if (extraMs > 0) await new Promise(r => setTimeout(r, extraMs));
}

async function renderLayerToMov(browser, layerName, outMov, duration, fps, scale) {
  const totalFrames = Math.max(1, Math.round(duration * fps));
  const ff = spawn('ffmpeg', [
    '-nostdin', '-v', 'error', '-y',
    '-f', 'image2pipe', '-vcodec', 'png', '-r', String(fps), '-i', '-',
    ...(scale !== 1 ? ['-vf', 'scale=1080:1920:flags=bicubic'] : []),
    '-c:v', 'png', '-pix_fmt', 'rgba', outMov,
  ], { stdio: ['pipe', 'ignore', 'pipe'] });

  let ffErr = '';
  ff.stderr.on('data', d => { ffErr += d.toString(); });

  for (let i = 0; i < totalFrames; i++) {
    const t = i / fps;
    await browser.evalJs(`window.renderFrame(${t.toFixed(4)}, ${JSON.stringify(layerName)})`);
    const shot = await browser.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    const buf = Buffer.from(shot.data, 'base64');
    if (!ff.stdin.write(buf)) {
      await new Promise(r => ff.stdin.once('drain', r));
    }
  }
  ff.stdin.end();
  const code = await new Promise(r => ff.on('close', r));
  if (code !== 0) throw new Error(`FFmpeg layer ${layerName} failed (${code}): ${ffErr}`);
}

/**
 * Full render pipeline: renders behind/front RGBA layers via Chrome CDP and composites
 * with native speaker video, optional MODNet/greenscreen matte, custom background, and audio.
 */
export async function renderComposition({
  projectDir,
  speakerPath,
  planPath,
  transcriptPath,
  trackPath,
  mattePath,
  bgPath,
  audioPath,
  outputPath,
  preview = false,
}) {
  const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
  const transcript = transcriptPath && fs.existsSync(transcriptPath)
    ? JSON.parse(fs.readFileSync(transcriptPath, 'utf8'))
    : { words: [] };
  const track = trackPath && fs.existsSync(trackPath)
    ? JSON.parse(fs.readFileSync(trackPath, 'utf8'))
    : null;

  const spInfo = probeVideo(speakerPath);
  const duration = Number(plan.duration || spInfo.duration);
  const fps = preview ? 15 : Number(plan.fps || 30);
  const scale = preview ? 0.5 : 1;

  plan.duration = duration;
  const assets = loadAssetsAsDataUris(plan, projectDir);
  const workDir = path.join(projectDir, 'work');
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });

  const hasMatte = Boolean(mattePath && fs.existsSync(mattePath));
  const hasBehindElements = Boolean(
    hasMatte && (
      (plan.bgStyle && plan.bgStyle !== 'none')
      || (Array.isArray(plan.bgScenes) && plan.bgScenes.length > 0)
      || Boolean(bgPath && fs.existsSync(bgPath))
      || Boolean(plan.orbit && plan.orbit.items?.length)
      || (plan.beats || []).some(b => b.kind === 'hype-slam' || b.kind === 'polaroids')
    )
  );

  const browser = await launchChrome(1080, 1920, scale);
  try {
    await browser.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
    await waitForPageLoad(browser, pathToFileURL(STAGE_HTML).href, 250);
    await browser.evalJs(`window.initStage(${JSON.stringify({ plan, words: transcript.words || [], track, assets })})`);

    const behindMov = path.join(workDir, 'layer-behind.mov');
    const frontMov = path.join(workDir, 'layer-front.mov');

    if (hasBehindElements) {
      await renderLayerToMov(browser, 'behind', behindMov, duration, fps, scale);
    }
    await renderLayerToMov(browser, 'front', frontMov, duration, fps, scale);

    // Build unified single-pass FFmpeg composition
    const ffArgs = ['-nostdin', '-v', 'error', '-y', '-i', speakerPath];
    let idx = 1;
    let audioIn = 0;

    if (audioPath && fs.existsSync(audioPath)) {
      ffArgs.push('-i', audioPath);
      audioIn = idx++;
    }

    let matteIdx = -1;
    if (hasMatte && hasBehindElements) {
      ffArgs.push('-i', mattePath);
      matteIdx = idx++;
    }

    let bgIdx = -1;
    let bgIsImage = false;
    if (bgPath && fs.existsSync(bgPath)) {
      bgIsImage = IMAGE_EXTS.has(path.extname(bgPath).toLowerCase());
      if (bgIsImage) ffArgs.push('-loop', '1', '-i', bgPath);
      else ffArgs.push('-stream_loop', '-1', '-i', bgPath);
      bgIdx = idx++;
    }

    let behindIdx = -1;
    if (hasBehindElements) {
      ffArgs.push('-i', behindMov);
      behindIdx = idx++;
    }

    ffArgs.push('-i', frontMov);
    const frontIdx = idx++;

    const chains = [];
    const preset = plan.preset || 'bold-yellow';

    // Normalize speaker stream (for chatgpt-split, center speaker cleanly in bottom 1070px!)
    if (preset === 'chatgpt-split') {
      const cy = typeof plan.speakerCropY === 'number' ? Math.max(0, Math.min(1, plan.speakerCropY)) : 0.45;
      chains.push(
        `[0:v]scale=1080:1070:force_original_aspect_ratio=increase,`
        + `crop=1080:1070:(iw-1080)/2:(ih-1070)*${cy.toFixed(3)},`
        + `pad=1080:1920:0:850:color=0x17171A,fps=${fps},setsar=1[sp]`
      );
    } else {
      chains.push(`[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,fps=${fps},setsar=1[sp]`);
    }

    if (hasBehindElements && matteIdx >= 0) {
      if (bgIdx >= 0) {
        chains.push(`[${bgIdx}:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,fps=${fps},setsar=1,trim=0:${duration.toFixed(4)},setpts=PTS-STARTPTS[bg0]`);
      } else {
        // Keep real room as base so style:'none' reveals raw wall and opaque bgStyles seamlessly swap over it!
        chains.push(`[sp]split=2[bg0][sp_fg_src]`);
      }

      const spForFg = bgIdx >= 0 ? 'sp' : 'sp_fg_src';
      chains.push(`[bg0][${behindIdx}:v]overlay=0:0:shortest=1[bg_full]`);
      chains.push(`[${matteIdx}:v]scale=1080:1920:flags=bicubic,fps=${fps},format=gray[m_gray]`);
      chains.push(`[${spForFg}]format=rgba[sp_rgba];[sp_rgba][m_gray]alphamerge[fg_cut]`);
      chains.push(`[bg_full][fg_cut]overlay=0:0:shortest=1[mid]`);
      chains.push(`[mid][${frontIdx}:v]overlay=0:0:shortest=1,format=yuv420p[vout]`);
    } else {
      chains.push(`[sp][${frontIdx}:v]overlay=0:0:shortest=1,format=yuv420p[vout]`);
    }

    ffArgs.push(
      '-filter_complex', chains.join(';'),
      '-map', '[vout]',
      '-map', `${audioIn}:a`,
      '-t', duration.toFixed(4),
      '-c:v', 'libx264',
      '-crf', preview ? '23' : '18',
      '-preset', preview ? 'veryfast' : 'medium',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '192k',
      '-movflags', '+faststart',
      outputPath,
    );

    execFileSync('ffmpeg', ffArgs, { stdio: 'pipe' });
    return {
      status: 'ok',
      output: outputPath,
      duration: Number(duration.toFixed(3)),
      fps,
      preview,
      usedMatte: hasBehindElements,
    };
  } finally {
    await browser.close();
  }
}

/**
 * Live scrolling webpage recorder (for bg-swap behind the speaker).
 */
export async function captureScrollingWeb({ url, outputPath, duration = 8, fps = 30 }) {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const browser = await launchChrome(720, 1280, 1.5);
  try {
    await waitForPageLoad(browser, url, 1000);
    const maxScroll = await browser.evalJs('Math.max(0, document.documentElement.scrollHeight - window.innerHeight)');
    const totalFrames = Math.max(1, Math.round(duration * fps));
    const ff = spawn('ffmpeg', [
      '-nostdin', '-v', 'error', '-y',
      '-f', 'image2pipe', '-vcodec', 'mjpeg', '-r', String(fps), '-i', '-',
      '-vf', 'scale=1080:1920:flags=bicubic,format=yuv420p',
      '-c:v', 'libx264', '-crf', '18', '-preset', 'medium', '-movflags', '+faststart', outputPath,
    ], { stdio: ['pipe', 'ignore', 'pipe'] });

    let err = '';
    ff.stderr.on('data', d => { err += d.toString(); });

    for (let i = 0; i < totalFrames; i++) {
      const u = totalFrames > 1 ? i / (totalFrames - 1) : 0;
      // Smooth ease-in-out scroll down the webpage
      const eased = u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
      const y = Math.round(maxScroll * eased);
      await browser.evalJs(`window.scrollTo(0, ${y})`);
      const shot = await browser.send('Page.captureScreenshot', { format: 'jpeg', quality: 90, fromSurface: true });
      const buf = Buffer.from(shot.data, 'base64');
      if (!ff.stdin.write(buf)) {
        await new Promise(r => ff.stdin.once('drain', r));
      }
    }
    ff.stdin.end();
    const code = await new Promise(r => ff.on('close', r));
    if (code !== 0) throw new Error(`FFmpeg capture-web failed: ${err}`);
    return { status: 'ok', url, output: outputPath, duration, fps, maxScroll };
  } finally {
    await browser.close();
  }
}

/**
 * Raw-vs-AI split-screen Before/After wrapper (side-by-side or stacked).
 */
export async function wrapRawVsAi({
  rawPath,
  editedPath,
  outputPath,
  headline = 'Same Raw Clip. One Chat.',
  subhead = 'Built with VynCut (Free Local Skill)',
  badge = '',
  layout = 'side',
  theme = 'coral-ad',
}) {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const edInfo = probeVideo(editedPath);
  const rawInfo = probeVideo(rawPath);
  const dur = edInfo.duration;

  const palettes = {
    'coral-ad': { bg: '#E87373', text: '#141318', pill: '#141318', pillText: '#FFFFFF', accent: '#FFFFFF' },
    'obsidian-gold': { bg: '#141318', text: '#F8FAFC', pill: '#D9A441', pillText: '#141318', accent: '#D9A441' },
    'editorial-light': { bg: '#F4F0E8', text: '#141318', pill: '#7C5305', pillText: '#FFFFFF', accent: '#7C5305' },
  };
  const pal = palettes[theme] || palettes['coral-ad'];

  const esc = s => String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtDur = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
  const arrowSvg = '<svg width="26" height="22" viewBox="0 0 24 20" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-3px;margin:0 8px"><line x1="2" y1="10" x2="20" y2="10"/><polyline points="13 3 20 10 13 17"/></svg>';
  const cutHtml = badge ? esc(badge) : `${fmtDur(rawInfo.duration)}${arrowSvg}${fmtDur(edInfo.duration)}`;

  // Render crisp static 1080x1920 background frame with header/footer typography via Chrome CDP
  const tmpCard = path.join(os.tmpdir(), `vyn-cut-wrap-${Date.now()}.png`);
  const fontUrl = (f) => pathToFileURL(path.join(HERE, 'assets/fonts', f)).href;
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
    @font-face{font-family:VInter;src:url('${fontUrl('Inter-700.woff2')}') format('woff2');font-weight:700}
    @font-face{font-family:VOswald;src:url('${fontUrl('Oswald-700.woff2')}') format('woff2');font-weight:700}
    *{box-sizing:border-box;margin:0;padding:0}
    body{width:1080px;height:1920px;background:${pal.bg};font-family:VInter,sans-serif;color:${pal.text};position:relative}
    .hdr{position:absolute;top:150px;left:54px;right:54px;text-align:center}
    .hdr h1{font-family:VOswald,sans-serif;font-size:84px;line-height:1.06;letter-spacing:-0.01em}
    .hdr .cut{display:inline-flex;align-items:center;margin-top:24px;padding:12px 30px;border-radius:999px;background:${pal.pill};color:${pal.pillText};font-size:34px;font-weight:700}
    .ftr{position:absolute;bottom:168px;left:54px;right:54px;text-align:center}
    .ftr .sub{display:inline-block;padding:20px 40px;border-radius:18px;background:${pal.pill};color:${pal.pillText};font-size:38px;font-weight:700}
    .tag{position:absolute;padding:9px 22px;border-radius:10px;font-size:26px;font-weight:700;background:rgba(20,19,24,0.92);color:#FAF9F6;border:1px solid rgba(250,249,246,0.18)}
  </style></head><body>
    <div class="hdr"><h1>${esc(headline)}</h1><div class="cut">${cutHtml}</div></div>
    ${layout === 'side'
      ? '<div class="tag" style="top:492px;left:34px">RAW CLIP</div><div class="tag" style="top:492px;left:550px">VYN CUT</div>'
      : '<div class="tag" style="top:362px;left:108px">EDITED</div><div class="tag" style="top:1032px;left:108px">RAW CLIP</div>'}
    <div class="ftr"><div class="sub">${esc(subhead)}</div></div>
  </body></html>`;

  const browser = await launchChrome(1080, 1920, 1);
  try {
    await browser.send('Page.setDocumentContent', {
      frameId: (await browser.send('Page.getFrameTree')).frameTree.frame.id,
      html,
    });
    await browser.evalJs('document.fonts.ready.then(() => true)');
    await new Promise(r => setTimeout(r, 150));
    const shot = await browser.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    fs.writeFileSync(tmpCard, Buffer.from(shot.data, 'base64'));
  } finally {
    await browser.close();
  }

  try {
    let fc;
    if (layout === 'stack') {
      // Top = Edited (864x620), Bottom = Raw (864x620)
      fc = [
        `[1:v]scale=864:620:force_original_aspect_ratio=increase,crop=864:620,fps=30[ed]`,
        `[2:v]scale=864:620:force_original_aspect_ratio=increase,crop=864:620,fps=30,trim=0:${dur.toFixed(4)},setpts=PTS-STARTPTS[rw]`,
        `[0:v][ed]overlay=108:412:shortest=1[m1]`,
        `[m1][rw]overlay=108:1082:shortest=1,format=yuv420p[vout]`,
      ].join(';');
    } else {
      // Exact 9:16 side-by-side panels (496x882) so zero captions or cards clip horizontally!
      fc = [
        `[2:v]scale=496:882:force_original_aspect_ratio=decrease,pad=496:882:(ow-iw)/2:(oh-ih)/2:0x141318,fps=30,trim=0:${dur.toFixed(4)},setpts=PTS-STARTPTS[rw]`,
        `[1:v]scale=496:882:force_original_aspect_ratio=decrease,pad=496:882:(ow-iw)/2:(oh-ih)/2:0x141318,fps=30[ed]`,
        `[0:v][rw]overlay=34:548:shortest=1[m1]`,
        `[m1][ed]overlay=550:548:shortest=1,format=yuv420p[vout]`,
      ].join(';');
    }

    execFileSync('ffmpeg', [
      '-nostdin', '-v', 'error', '-y',
      '-loop', '1', '-framerate', '30', '-i', tmpCard,
      '-i', editedPath,
      '-stream_loop', '-1', '-i', rawPath,
      '-filter_complex', fc,
      '-map', '[vout]',
      '-map', '1:a',
      '-t', dur.toFixed(4),
      '-r', '30',
      '-c:v', 'libx264', '-crf', '18', '-preset', 'medium', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart',
      outputPath,
    ], { stdio: 'pipe' });

    return { status: 'ok', output: outputPath, layout, duration: Number(dur.toFixed(3)) };
  } finally {
    try { fs.unlinkSync(tmpCard); } catch {}
  }
}
