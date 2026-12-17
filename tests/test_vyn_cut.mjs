import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PRESETS, buildPlanMarkdown, recommendPresets, scaffoldPlanObject } from '../vyn-cut.mjs';
import { findBrowser } from '../renderer.mjs';

const SKILL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(SKILL_DIR, 'vyn-cut.mjs');
const ENGINE = path.join(SKILL_DIR, 'engine.py');

test('vyncut skill metadata, offline assets, syntax, and public-share hygiene', () => {
  const skillMd = fs.readFileSync(path.join(SKILL_DIR, 'SKILL.md'), 'utf8');
  assert.match(skillMd, /^name:\s*vyn-cut$/m, 'SKILL.md frontmatter name must be vyn-cut');
  assert.ok(fs.existsSync(path.join(SKILL_DIR, 'README.md')));
  assert.ok(fs.existsSync(path.join(SKILL_DIR, 'LICENSE')));
  assert.ok(fs.existsSync(path.join(SKILL_DIR, 'setup.md')));
  assert.ok(fs.existsSync(path.join(SKILL_DIR, 'requirements.txt')));
  assert.ok(fs.existsSync(path.join(SKILL_DIR, 'references/presets.md')));

  // Offline OFL fonts present & zero external CDN URLs in stage.html
  const stageHtml = fs.readFileSync(path.join(SKILL_DIR, 'stage.html'), 'utf8');
  assert.doesNotMatch(stageHtml, /https?:\/\//i, 'stage.html must have zero external CDN links');
  for (const font of ['Inter-400.woff2', 'Inter-700.woff2', 'Oswald-700.woff2', 'EBGaramond-700.woff2', 'JetBrainsMono-400.woff2']) {
    assert.ok(fs.statSync(path.join(SKILL_DIR, 'assets/fonts', font)).size > 5000, `Missing font ${font}`);
  }

  // Public shareability guard: zero hardcoded private paths
  const files = ['SKILL.md', 'README.md', 'setup.md', 'vyn-cut.mjs', 'renderer.mjs', 'engine.py', 'stage.html', 'references/presets.md'];
  for (const rel of files) {
    const body = fs.readFileSync(path.join(SKILL_DIR, rel), 'utf8');
    assert.doesNotMatch(body, /\/opt\/files|\/opt\/data|\/opt\/herk-edit-kit|vynstack-ws|\/home\/veera/i,
      `Shareable file ${rel} must not contain private server paths`);
  }

  // Python syntax check
  const pyCheck = spawnSync('python3', ['-m', 'py_compile', ENGINE], { encoding: 'utf8' });
  assert.equal(pyCheck.status, 0, pyCheck.stderr);

  // All 8 presets registered
  assert.deepEqual(Object.keys(PRESETS), [
    'bg-swap', 'hype-behind', 'orbit-captions', 'hand-pin',
    'chatgpt-split', 'sticky-proof', 'checklist-numbers', 'raw-vs-ai',
  ]);
});

test('vyncut analyze engine cuts retakes & pauses across snappy/tight/natural and detects Things to Show', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vyn-cut-an-'));
  try {
    const tr = {
      duration: 14.0,
      language: 'en',
      words: [
        { text: 'Stop', start: 1.2, end: 1.5, probability: 0.95 },
        { text: 'paying', start: 1.55, end: 1.9, probability: 0.95 },
        { text: 'for', start: 1.95, end: 2.1, probability: 0.42 },
        { text: 'sorry', start: 2.3, end: 2.6, probability: 0.95 },
        { text: 'Stop', start: 3.4, end: 3.7, probability: 0.98 },
        { text: 'paying', start: 3.72, end: 4.05, probability: 0.98 },
        { text: 'for', start: 4.08, end: 4.25, probability: 0.98 },
        { text: 'editors.', start: 4.28, end: 4.8, probability: 0.98 },
        { text: 'um', start: 5.2, end: 5.4, probability: 0.90 },
        { text: 'Check', start: 6.4, end: 6.7, probability: 0.98 },
        { text: 'this', start: 6.72, end: 6.9, probability: 0.98 },
        { text: 'ChatGPT', start: 6.92, end: 7.4, probability: 0.98 },
        { text: 'prompt', start: 7.42, end: 7.8, probability: 0.98 },
        { text: 'and', start: 7.82, end: 7.95, probability: 0.98 },
        { text: 'website', start: 7.98, end: 8.45, probability: 0.98 },
        { text: 'analytics.', start: 8.48, end: 9.1, probability: 0.98 },
      ],
    };
    const trPath = path.join(tmp, 'tr.json');
    fs.writeFileSync(trPath, JSON.stringify(tr));

    for (const pace of ['snappy', 'tight', 'natural']) {
      const outPath = path.join(tmp, `cuts-${pace}.json`);
      execFileSync('python3', [ENGINE, 'analyze', trPath, outPath, '--pace', pace], { encoding: 'utf8' });
      const res = JSON.parse(fs.readFileSync(outPath, 'utf8'));
      assert.equal(res.pace, pace);
      assert.ok(res.retakes.some(r => r.verdict === 'cut-first'), `${pace}: must auto-cut fumble retake`);
      assert.ok(res.saved_seconds > 5.0, `${pace}: must reclaim dead air + retake time`);
      const kinds = new Set(res.things_to_show.map(x => x.kind));
      assert.ok(kinds.has('prompt_screen'), 'Must detect ChatGPT prompt cue');
      assert.ok(kinds.has('website'), 'Must detect website cue');
      assert.ok(kinds.has('proof_stats'), 'Must detect analytics proof cue');
    }

    const recs = recommendPresets('Check this ChatGPT prompt and Instagram analytics', [{ kind: 'prompt_screen' }]);
    assert.equal(recs.length, 3);
    assert.equal(recs[0].id, 'chatgpt-split');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('vyncut procedural CC0 SFX pack, scaffold-plan, real Chrome CDP render, wrap, and verify', {
  skip: !findBrowser(),
}, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vyn-cut-e2e-'));
  const home = path.join(tmp, 'home');
  const proj = path.join(tmp, 'proj');
  const raw = path.join(tmp, 'raw.mp4');
  const env = { ...process.env, VYN_CUT_HOME: home };

  try {
    const sfxOut = JSON.parse(execFileSync(process.execPath, [CLI, 'sfx'], { env, encoding: 'utf8' }));
    assert.equal(sfxOut.sounds.length, 8);
    assert.ok(fs.statSync(path.join(home, 'sfx', 'whoosh.wav')).size > 10000);

    execFileSync('ffmpeg', [
      '-nostdin', '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=c=0x1e3a5f:s=1080x1920:r=30:d=2.2',
      '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000:duration=2.2',
      '-c:v', 'libx264', '-crf', '24', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '128k', raw,
    ]);

    execFileSync(process.execPath, [CLI, 'init', proj, raw], { env, encoding: 'utf8' });
    assert.ok(fs.existsSync(path.join(proj, 'work/merged.mp4')));

    const tr = {
      duration: 2.2,
      language: 'en',
      text: 'Free local AI video editor',
      words: [
        { text: 'Free', start: 0.1, end: 0.45 },
        { text: 'local', start: 0.5, end: 0.85 },
        { text: 'AI', start: 0.9, end: 1.2 },
        { text: 'video', start: 1.25, end: 1.65 },
        { text: 'editor', start: 1.7, end: 2.1 },
      ],
    };
    fs.writeFileSync(path.join(proj, 'work/clean-transcript.json'), JSON.stringify(tr));
    fs.copyFileSync(path.join(proj, 'work/merged.mp4'), path.join(proj, 'work/clean.mp4'));

    const planObj = scaffoldPlanObject(tr, { preset: 'chatgpt-split', theme: 'obsidian-gold' });
    const md = buildPlanMarkdown(planObj, tr);
    assert.match(md, /\| Time \| Spoken Line \| Visual \/ Preset Move \| SFX \|/);
    fs.writeFileSync(path.join(proj, 'edit-plan.json'), JSON.stringify(planObj, null, 2));

    const renderRes = JSON.parse(execFileSync(
      process.execPath, [CLI, 'render', proj, '--preview', '--out', 'renders/v1.mp4'],
      { env, encoding: 'utf8' },
    ));
    assert.equal(renderRes.render.status, 'ok');
    assert.equal(renderRes.verify.status, 'pass');
    assert.equal(renderRes.verify.width, 1080);
    assert.equal(renderRes.verify.height, 1920);
    assert.ok(fs.existsSync(renderRes.verify.storyboard));

    const wrapRes = JSON.parse(execFileSync(
      process.execPath, [CLI, 'wrap', proj, '--edited', 'renders/v1.mp4', '--layout', 'side', '--out', 'renders/raw-vs-ai.mp4'],
      { env, encoding: 'utf8' },
    ));
    assert.equal(wrapRes.wrap.status, 'ok');
    assert.equal(wrapRes.verify.status, 'pass');
    assert.equal(wrapRes.verify.fps, 30);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
