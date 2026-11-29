// Render the Pre-Toggled demo video (silent, 1920x1080) from scripts/video/timeline.mjs through
// scripts/video/compositor.html in headless Chromium, piping JPEG frames to Playwright's own ffmpeg (VP9 WebM).
//
//   node scripts/video/render.mjs                         full video  -> pitch/video/pre-toggled.webm
//   node scripts/video/render.mjs --guide --draft         teleprompter version -> pitch/video/pre-toggled-guide-draft.webm
//   node scripts/video/render.mjs --from 0 --to 10        a range (seconds)
//   node scripts/video/render.mjs --stills every-5s       PNG stills to pitch/video/stills/ (no encoding)
//   node scripts/video/render.mjs --stills 3,12.5,40 --guide
//   options: --fps 30  --draft (fast encode)  --out file.webm  --link "text on the closing card"
//            --crf 26 (VP9 quality, lower = better)  --no-encode (render only, for timing)  --hashes file.json (per-frame SHA-1, for determinism checks)
//            --shot pw|cdp (screenshot path, default cdp)  --quality 92  --no-reuse (screenshot even identical frames)
//            --warp sync.json  time-warp to a recorded voiceover: output time maps piecewise-linearly to timeline time
//                              through sync.json's "segments" [{oldStart, oldEnd, newStart, newEnd}] (oldStart == oldEnd holds a frame);
//                              --from/--to/--stills are then in output (warped) time. Written by scripts/video/final-cut.mjs.
//            --codec h264 --ffmpeg <path to a full ffmpeg with libx264>  H.264 MP4 (yuv420p, BT.709) instead of VP9 (--crf default 14, --preset medium)
// Every run also writes pitch/video/voiceover.srt, pitch/video/CUE-SHEET.md and pitch/video/timeline.json.
// Never run two renders at once (memory). All traffic shown is simulated; no Gemini or Flagsmith calls here.

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { buildTimeline, makeSrt, makeCueSheet, sceneStats, timecode, DECK_MEASURE, ROOT, VIDEO_DIR, FPS, DEFAULT_LINK } from './timeline.mjs';

// ---------- arguments ----------
function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const k = a.slice(2);
    const v = argv[i + 1];
    if (v != null && !v.startsWith('--')) { out[k] = v; i++; } else out[k] = true;
  }
  return out;
}
const args = parseArgs(process.argv.slice(2));
const guide = Boolean(args.guide);
const draft = Boolean(args.draft);
const fps = Number(args.fps) > 0 ? Number(args.fps) : FPS;
const quality = Number(args.quality) > 0 ? Math.min(100, Number(args.quality)) : 92;
const link = typeof args.link === 'string' ? args.link : DEFAULT_LINK;
const shotMode = args.shot === 'pw' ? 'pw' : 'cdp';
const codec = args.codec === 'h264' ? 'h264' : 'vp9';

// ---------- optional time warp (output time -> timeline time) ----------
function loadWarp(file) {
  const w = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));
  const segs = (w.segments || []).map((s) => ({ ...s })).sort((a, b) => a.newStart - b.newStart);
  if (!segs.length) throw new Error(`--warp ${file}: no segments`);
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (!(s.newEnd > s.newStart) || !(s.oldEnd >= s.oldStart)) throw new Error(`--warp: bad segment ${JSON.stringify(s)}`);
    if (i && Math.abs(s.newStart - segs[i - 1].newEnd) > 1e-6) throw new Error(`--warp: segments must be contiguous (${segs[i - 1].newEnd} vs ${s.newStart})`);
  }
  const duration = segs[segs.length - 1].newEnd - segs[0].newStart;
  const map = (t) => {
    let s = segs[segs.length - 1];
    for (const x of segs) if (t < x.newEnd) { s = x; break; }
    if (s.oldEnd === s.oldStart) return s.oldStart;
    return s.oldStart + (Math.min(t, s.newEnd) - s.newStart) * ((s.oldEnd - s.oldStart) / (s.newEnd - s.newStart));
  };
  return { file, segs, duration, map };
}
const warp = typeof args.warp === 'string' ? loadWarp(args.warp) : null;

// ---------- Playwright's ffmpeg ----------
function findFfmpeg() {
  if (process.env.PW_FFMPEG && fs.existsSync(process.env.PW_FFMPEG)) return process.env.PW_FFMPEG;
  const base = process.env.PLAYWRIGHT_BROWSERS_PATH || (process.platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA || '', 'ms-playwright')
    : process.platform === 'darwin' ? path.join(process.env.HOME || '', 'Library', 'Caches', 'ms-playwright') : path.join(process.env.HOME || '', '.cache', 'ms-playwright'));
  let dirs = [];
  try { dirs = fs.readdirSync(base).filter((d) => d.startsWith('ffmpeg-')).sort().reverse(); } catch { /* none */ }
  for (const d of dirs) for (const exe of ['ffmpeg-win64.exe', 'ffmpeg-linux', 'ffmpeg-mac']) {
    const p = path.join(base, d, exe);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

// ---------- a tiny static server (only the folders the compositor needs; never dotfiles) ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8' };
const ALLOWED = ['scripts/video/', 'docs/visuals/', 'pitch/video/frames/'];
function serve() {
  const server = http.createServer((req, res) => {
    let rel;
    try { rel = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/\\/g, '/').split('/').filter(Boolean).join('/'); } catch { res.writeHead(400).end(); return; }
    const abs = path.resolve(ROOT, rel);
    const ok = ALLOWED.some((a) => rel.startsWith(a)) && !rel.split('/').some((seg) => seg.startsWith('.') || seg === '..')
      && abs.startsWith(ROOT + path.sep) && TYPES[path.extname(abs).toLowerCase()];
    if (!ok) { res.writeHead(404).end(); return; }
    fs.readFile(abs, (err, buf) => {
      if (err) { res.writeHead(404).end(); return; }
      res.writeHead(200, { 'content-type': TYPES[path.extname(abs).toLowerCase()], 'cache-control': 'no-store' });
      res.end(buf);
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

// ---------- measure the deck's key boxes live (normalised to the 1920x1080 stage) ----------
async function measureDeck(browser, base) {
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const out = {};
  try {
    await page.goto(`${base}/docs/visuals/index.html?theme=dark#1`, { waitUntil: 'load' });
    await page.waitForFunction(() => window.deck && window.RESULTS, null, { timeout: 10000 });
    for (const [file, spec] of Object.entries(DECK_MEASURE)) {
      out[file] = await page.evaluate(async (sp) => {
        window.deck.go(sp.go, { instant: true });
        if (sp.tab != null) window.deck.tab(sp.tab);
        const img = document.querySelector('#viewShot img');
        if (sp.go === 3 && img) {
          await new Promise((r) => { const tick = () => (img.complete ? r() : setTimeout(tick, 20)); tick(); });
          await new Promise((r) => setTimeout(r, 60)); // let the deck's own onload run first
        }
        const R4 = (v) => Math.round(v * 10000) / 10000;
        const norm = (x0, y0, x1, y1) => [R4(x0 / 1920), R4(y0 / 1080), R4((x1 - x0) / 1920), R4((y1 - y0) / 1080)];
        const rectOf = (v) => {
          const list = (Array.isArray(v) ? v : [v]).filter(Boolean);
          let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
          for (const e of list) {
            const r = e.getBoundingClientRect();
            if (!(r.width > 0 && r.height > 0)) continue;
            x0 = Math.min(x0, r.left); y0 = Math.min(y0, r.top); x1 = Math.max(x1, r.right); y1 = Math.max(y1, r.bottom);
          }
          return x1 > x0 ? norm(x0, y0, x1, y1) : null;
        };
        const boxes = {};
        for (const [label, expr] of Object.entries(sp.labels)) {
          try {
            if (expr.startsWith('shotFrac:')) {
              const [fx, fy, fw, fh] = expr.slice(9).split(',').map(Number);
              const im = document.querySelector('#viewShot img');
              const shot = document.querySelector('#viewShot');
              if (!im || !shot) continue;
              const r = im.getBoundingClientRect();
              const s = shot.getBoundingClientRect();
              const x0 = Math.max(s.left, r.left + fx * r.width), y0 = Math.max(s.top, r.top + fy * r.height);
              const x1 = Math.min(s.right, r.left + (fx + fw) * r.width), y1 = Math.min(s.bottom, r.top + (fy + fh) * r.height);
              if (x1 > x0 && y1 > y0) boxes[label] = norm(x0, y0, x1, y1);
            } else {
              const b = rectOf((0, eval)(expr)); // eslint-disable-line no-eval
              if (b) boxes[label] = b;
            }
          } catch (e) { /* a label that does not exist on this deck build */ }
        }
        return boxes;
      }, spec);
    }
  } finally {
    await ctx.close().catch(() => {});
  }
  return out;
}

// ---------- stills list ----------
function stillTimes(spec, duration) {
  const m = /^every-(\d+(?:\.\d+)?)s?$/.exec(String(spec));
  if (m) {
    const step = Number(m[1]);
    const out = [];
    for (let t = 0; t < duration - 1e-6; t += step) out.push(Math.round(t * 1000) / 1000);
    return out;
  }
  if (spec === true) return stillTimes('every-5s', duration);
  return String(spec).split(',').map((s) => Number(s.trim())).filter((v) => Number.isFinite(v) && v >= 0 && v < duration);
}

const fmtSec = (s) => (s >= 60 ? `${Math.floor(s / 60)}m${String(Math.round(s % 60)).padStart(2, '0')}s` : `${s.toFixed(1)}s`);

async function main() {
  const t0 = Date.now();
  fs.mkdirSync(VIDEO_DIR, { recursive: true });
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ headless: true, args: ['--disable-gpu', '--hide-scrollbars', '--force-color-profile=srgb', '--font-render-hinting=none'] });
  let ff = null;
  const cleanup = async () => {
    if (ff && ff.exitCode == null) { try { ff.stdin.destroy(); ff.kill(); } catch { /* gone */ } }
    await browser.close().catch(() => {});
    await new Promise((r) => server.close(() => r()));
  };
  process.once('SIGINT', async () => { console.log('\nStopped.'); await cleanup(); process.exit(130); });

  try {
    // 1. Timeline: deck boxes measured live, assets resolved, placeholders for anything missing.
    const measured = await measureDeck(browser, base);
    const tl = buildTimeline({ link, measured, fps });
    fs.writeFileSync(path.join(VIDEO_DIR, 'timeline.json'), JSON.stringify(tl, null, 1));
    fs.writeFileSync(path.join(VIDEO_DIR, 'voiceover.srt'), makeSrt(tl));
    fs.writeFileSync(path.join(VIDEO_DIR, 'CUE-SHEET.md'), makeCueSheet(tl));
    console.log(`Timeline: ${tl.scenes.length} scenes, ${tl.shots.length} shots, ${timecode(tl.duration)} at ${fps} fps. ${tl.missing.length} placeholder(s).`);
    for (const sc of tl.scenes) {
      const st = sceneStats(sc);
      if (st.flag !== 'ok') console.log(`  VO pace ${sc.id} ${sc.title}: ${st.wpm} wpm (${st.flag})`);
    }
    for (const m of tl.missing) console.log(`  placeholder ${m.shot} ${m.source}`);
    for (const n of tl.notes) console.log(`  note: ${n}`);
    console.log('Wrote pitch/video/voiceover.srt, pitch/video/CUE-SHEET.md, pitch/video/timeline.json');

    // 2. Compositor page.
    const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.error(`  compositor error: ${e.message}`));
    await page.goto(`${base}/scripts/video/compositor.html`, { waitUntil: 'load' });
    await page.evaluate((x) => window.loadTimeline(x), tl);
    const cdp = shotMode === 'cdp' ? await ctx.newCDPSession(page) : null;
    // With --warp, t is output time; the compositor always gets timeline time.
    const toTimeline = (t) => (warp ? Math.max(0, Math.min(tl.duration - 1e-6, warp.map(t))) : t);
    const render = (t) => page.evaluate(([tt, o]) => window.renderFrame(tt, o), [toTimeline(t), { guide }]);
    const outDuration = warp ? warp.duration : tl.duration;
    if (warp) console.log(`Warp: ${path.relative(ROOT, path.resolve(warp.file))}, ${warp.segs.length} segments, output ${timecode(outDuration)} (timeline ${timecode(tl.duration)}).`);

    // 3a. Stills.
    if (args.stills) {
      const dir = path.join(VIDEO_DIR, 'stills');
      fs.mkdirSync(dir, { recursive: true });
      const times = stillTimes(args.stills, outDuration);
      for (const t of times) {
        await render(t);
        const name = `${guide ? 'guide' : 'still'}-${t.toFixed(1).padStart(5, '0')}.png`;
        await page.screenshot({ path: path.join(dir, name), type: 'png' });
        process.stdout.write(`\r  still ${name}   `);
      }
      console.log(`\nWrote ${times.length} still(s) to pitch/video/stills/ in ${fmtSec((Date.now() - t0) / 1000)}.`);
      return;
    }

    // 3b. Frames -> ffmpeg.
    const from = Math.max(0, Number(args.from) || 0);
    const to = Math.min(outDuration, args.to != null ? Number(args.to) : outDuration);
    const f0 = Math.round(from * fps);
    const f1 = Math.round(to * fps);
    const total = f1 - f0;
    if (total <= 0) throw new Error(`nothing to render: --from ${from} --to ${to}`);
    const encode = !args['no-encode'];
    let outFile = null;
    if (encode) {
      const ffmpeg = typeof args.ffmpeg === 'string' ? path.resolve(args.ffmpeg) : findFfmpeg();
      if (!ffmpeg || !fs.existsSync(ffmpeg)) throw new Error(typeof args.ffmpeg === 'string' ? `--ffmpeg ${args.ffmpeg} not found` : 'Playwright\'s ffmpeg was not found (npx playwright install ffmpeg), or set PW_FFMPEG.');
      const range = from > 0 || to < outDuration ? `-${from}-${to}` : '';
      const ext = codec === 'h264' ? 'mp4' : 'webm';
      outFile = path.resolve(typeof args.out === 'string' ? args.out : path.join(VIDEO_DIR, `pre-toggled${guide ? '-guide' : ''}${warp ? '-warped' : ''}${range}${draft ? '-draft' : ''}.${ext}`));
      fs.mkdirSync(path.dirname(outFile), { recursive: true });
      const crfArg = Number(args.crf) >= 0 && args.crf !== true ? Number(args.crf) : null;
      const input = ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'mjpeg', '-i', 'pipe:0'];
      let ffArgs;
      let label;
      if (codec === 'h264') {
        // Chromium's JPEGs are full-range BT.601; convert explicitly to limited-range BT.709 and tag it.
        const preset = typeof args.preset === 'string' ? args.preset : draft ? 'veryfast' : 'medium';
        const crf = crfArg ?? (draft ? 20 : 14);
        ffArgs = [...input, '-vf', 'scale=in_color_matrix=bt601:in_range=pc:out_color_matrix=bt709:out_range=tv:flags=bicubic+accurate_rnd+full_chroma_int,format=yuv420p',
          '-c:v', 'libx264', '-preset', preset, '-crf', String(crf), '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-r', String(fps), '-g', String(fps * 2),
          '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv', '-movflags', '+faststart', '-an', outFile];
        label = `H.264 (${preset}, crf ${crf})`;
      } else {
        const speed = draft ? ['-deadline', 'realtime', '-cpu-used', '8'] : ['-deadline', 'good', '-cpu-used', '4'];
        ffArgs = [...input, '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuv420p', '-crf', String(crfArg ?? (draft ? 30 : 26)), '-b:v', '0', '-row-mt', '1', '-tile-columns', '2', '-threads', '6',
          ...speed, '-g', String(fps * 5), '-an', outFile];
        label = draft ? 'draft (realtime, cpu-used 8)' : 'final (good, cpu-used 4)';
      }
      ff = spawn(ffmpeg, ffArgs, { stdio: ['pipe', 'ignore', 'pipe'] });
      let ffErr = '';
      ff.stderr.on('data', (d) => { ffErr += d; });
      ff.on('error', (e) => { ffErr += e.message; });
      ff.errText = () => ffErr;
      console.log(`Encoding ${total} frames (${fmtSec(total / fps)}) ${label} -> ${path.relative(ROOT, outFile)}`);
    } else console.log(`Rendering ${total} frames without encoding (timing run).`);

    const hashes = args.hashes ? [] : null;
    const reuse = !args['no-reuse']; // --no-reuse: screenshot every frame (to check that reuse changes nothing)
    let prevSig = null;
    let prevBuf = null;
    let reused = 0;
    let tRender = 0, tShot = 0, tWrite = 0;
    const tStart = Date.now();
    for (let f = f0; f < f1; f++) {
      const t = f / fps;
      const a = Date.now();
      const sig = await render(t);
      const b = Date.now();
      let buf;
      if (reuse && sig === prevSig && prevBuf) { buf = prevBuf; reused++; }
      else if (cdp) buf = Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality, captureBeyondViewport: false })).data, 'base64');
      else buf = await page.screenshot({ type: 'jpeg', quality });
      const c = Date.now();
      if (ff) {
        if (ff.exitCode != null) throw new Error(`ffmpeg stopped: ${ff.errText()}`);
        if (!ff.stdin.write(buf)) await once(ff.stdin, 'drain');
      }
      const d = Date.now();
      tRender += b - a; tShot += c - b; tWrite += d - c;
      if (hashes) hashes.push({ f, t: Math.round(t * 1000) / 1000, sha1: crypto.createHash('sha1').update(buf).digest('hex'), reused: reuse && sig === prevSig });
      prevSig = sig;
      prevBuf = buf;
      const done = f - f0 + 1;
      if (done % 15 === 0 || done === total) {
        const el = (Date.now() - tStart) / 1000;
        const rate = done / el;
        process.stdout.write(`\r  frame ${done}/${total}  t=${timecode(t, true)}  ${rate.toFixed(1)} fps  reused ${reused}  eta ${fmtSec((total - done) / rate)}     `);
      }
    }
    if (ff) {
      ff.stdin.end();
      const [code] = await once(ff, 'close');
      if (code !== 0) throw new Error(`ffmpeg exited with ${code}: ${ff.errText()}`);
    }
    const el = (Date.now() - tStart) / 1000;
    console.log(`\nDone: ${total} frames in ${fmtSec(el)} (${(total / el).toFixed(2)} frames/s; ${reused} reused). Per frame: render ${(tRender / total).toFixed(0)} ms, screenshot ${(tShot / Math.max(1, total - reused)).toFixed(0)} ms, pipe ${(tWrite / total).toFixed(0)} ms.`);
    console.log(`Full 3:00 at this rate: about ${fmtSec((tl.duration * fps) / (total / el))}.`);
    if (outFile) console.log(`Video: ${outFile} (${(fs.statSync(outFile).size / 1e6).toFixed(1)} MB)`);
    if (hashes) { fs.writeFileSync(path.resolve(args.hashes), JSON.stringify(hashes)); console.log(`Frame hashes: ${path.resolve(args.hashes)}`); }
  } finally {
    await cleanup();
    console.log(`Total time ${fmtSec((Date.now() - t0) / 1000)}.`);
  }
}

main().catch((e) => { console.error(`Render failed: ${e.stack || e.message}`); process.exitCode = 1; });
