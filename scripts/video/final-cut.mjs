// Final cut of the Pre-Toggled demo: the user's two camera recordings + our rendered video, time-warped to the voiceover.
//
//   node scripts/video/final-cut.mjs                       all steps (sync, render, bubbles, audio, final, srt, check)
//   node scripts/video/final-cut.mjs --steps sync          just the sync map (prints the table)
//   node scripts/video/final-cut.mjs --steps bubbles,audio,final,srt,check   reuse an existing main-warped.mp4
//   options: --ffmpeg <full ffmpeg with libx264/aac>  --intro <intro.mp4>  --expl <explanation.mp4>  --out <final.mp4>
//            --no-denoise (skip afftdn)
//
// Steps
//   sync     silencedetect on the explanation recording -> pitch/video/inbox/sync.json (recording time of every scene start,
//            and the piecewise-linear warp segments render.mjs uses)
//   render   node scripts/video/render.mjs --warp sync.json --codec h264 --ffmpeg <full ffmpeg> -> pitch/video/inbox/main-warped.mp4
//   bubbles  per scene, the four corners tested for a face bubble that covers nothing -> pitch/video/inbox/bubble-plan.json
//   audio    intro + explanation audio on their timestamps (start gap filled), highpass 80 Hz, afftdn (latency trimmed),
//            two-pass loudnorm (-16 LUFS, -1.5 dBTP, LRA 11) per part
//   final    intro card (rounded webcam + title) -> 0.4 s dip to black -> warped video with the lip-synced face bubble
//            -> pitch/video/Pre-Toggled-final.mp4 (H.264 High crf 18, AAC 192k, +faststart)
//   srt      pitch/video/Pre-Toggled-final.srt (cue lines from timeline.json re-timed through the warp, intro offset)
//   check    duration, streams, loudness per part, stills -> pitch/video/inbox/check/
//
// The recordings are read locally only. Nothing is uploaded; no network.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const VIDEO = path.join(ROOT, 'pitch', 'video');
const INBOX = path.join(VIDEO, 'inbox');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const v = argv[i + 1];
    if (v != null && !v.startsWith('--')) { out[a.slice(2)] = v; i++; } else out[a.slice(2)] = true;
  }
  return out;
}
const args = parseArgs(process.argv.slice(2));
const FF = path.resolve(typeof args.ffmpeg === 'string' ? args.ffmpeg : process.env.FULL_FFMPEG
  || path.join(process.env.APPDATA || '', 'Python', 'Python312', 'site-packages', 'imageio_ffmpeg', 'binaries', 'ffmpeg-win-x86_64-v9.0.2.exe'));
const INTRO = path.resolve(typeof args.intro === 'string' ? args.intro : path.join(os.homedir(), 'Downloads', 'Pre-Toggled intro.mp4'));
const EXPL = path.resolve(typeof args.expl === 'string' ? args.expl : path.join(os.homedir(), 'Downloads', 'Pre-toggled Video Explanation.mp4'));
const OUT = path.resolve(typeof args.out === 'string' ? args.out : path.join(VIDEO, 'Pre-Toggled-final.mp4'));
const STEPS = (typeof args.steps === 'string' ? args.steps : 'sync,render,bubbles,audio,final,srt,check').split(',').map((s) => s.trim());

// ---------- knobs ----------
const FPS = 30;
const REC_START = 1.2;          // recording time of S1's first frame (first word at ~1.71 s)
const TARGET_OFFSET = 1.0;      // look for each scene's pause near (our scene start + 1 s) in recording time
const WINDOW = 4.0;             // ... within +-4 s
const LEAD = 0.25;              // the cut lands 0.25 s before the pause ends (picture changes just before the next line)
const FMIN = 0.85, FMAX = 1.20; // allowed stretch per scene
const END_PAD = 0.8;            // keep 0.8 s after the last word
const SIL = { noise: -35, min: 0.2, merge: 0.1 };
const INTRO_DUR = 11.9;
const DIP = 0.2;                // half of the 0.4 s fade through black
const BUBBLE = { sizes: [300, 260], margin: 40, ring: 16, pad: 24, order: ['bottom-right', 'top-right', 'bottom-left', 'top-left'], fade: 0.25, sdMax: 4, rangeMax: 18, fps: 4 };
// 478x478 of the webcam around the face: in S10/S11 the face centre sits at x ~340-390 of 848, so the crop starts at 120
// (the geometric centre, 185, cut the ear and hair off on the left of the bubble).
const CAM = { w: 848, h: 478, crop: 478, cropX: 120, cropY: 0 };
const LOUD = { I: -16, TP: -1.5, LRA: 11 };
// Both recordings have a timestamp gap after their first AAC frame (intro 0.214 s, explanation 0.048 s). Players honour it,
// so the audio is resampled to its timestamps (gap filled with silence) before anything else; without this the intro's
// voice ran 0.21 s ahead of the lips. afftdn delays its output by 25 ms (1200 samples at 48 kHz, measured by
// cross-correlation); that is trimmed off after it so the voice stays on the recording's clock (bubble lip-sync).
const PTS_FIX = 'aresample=async=1:min_hard_comp=0.005:first_pts=0';
const DENOISE = 'afftdn=nr=10:nf=-30';
const DENOISE_DELAY = 0.025;

const SYNC_JSON = path.join(INBOX, 'sync.json');
const WARPED = path.join(INBOX, 'main-warped.mp4');
const PLAN_JSON = path.join(INBOX, 'bubble-plan.json');
const VOICE_WAV = path.join(INBOX, 'voice-final.wav');
const SRT = OUT.replace(/\.mp4$/i, '.srt');

const r3 = (v) => Math.round(v * 1000) / 1000;
const fmt = (v, d = 2) => Number(v).toFixed(d);
const tc = (s, sep = ',') => {
  const ms = Math.max(0, Math.round(s * 1000));
  const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, sec = Math.floor(ms / 1000) % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}${sep}${String(ms % 1000).padStart(3, '0')}`;
};

function ff(argv, { cwd = INBOX, quiet = true } = {}) {
  const res = spawnSync(FF, ['-hide_banner', '-nostats', ...argv], { cwd, encoding: 'utf8', maxBuffer: 1 << 28 });
  if (res.error) throw res.error;
  return { code: res.status, err: res.stderr || '', out: res.stdout || '', quiet };
}
function ffOk(argv, opts) {
  const r = ff(argv, opts);
  if (r.code !== 0) throw new Error(`ffmpeg failed (${r.code}):\n${r.err.split('\n').slice(-25).join('\n')}`);
  return r;
}
function mediaDuration(file) {
  const m = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(ff(['-i', file]).err);
  if (!m) throw new Error(`no duration for ${file}`);
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}
const fwd = (p) => p.replace(/\\/g, '/');
const timeline = () => JSON.parse(fs.readFileSync(path.join(VIDEO, 'timeline.json'), 'utf8'));
const loadSync = () => JSON.parse(fs.readFileSync(SYNC_JSON, 'utf8'));

// ---------- 1. sync map ----------
function detectPauses(file) {
  const r = ff(['-i', file, '-map', '0:a:0', '-af', `silencedetect=n=${SIL.noise}dB:d=${SIL.min}`, '-f', 'null', '-']);
  const raw = [];
  let cur = null;
  for (const line of r.err.split(/\r?\n/)) {
    let m = /silence_start: (-?[\d.]+)/.exec(line);
    if (m) { cur = { start: Math.max(0, Number(m[1])) }; continue; }
    m = /silence_end: ([\d.]+)/.exec(line);
    if (m && cur) { cur.end = Number(m[1]); raw.push(cur); cur = null; }
  }
  if (cur) raw.push({ start: cur.start, end: mediaDuration(file), open: true });
  const merged = [];
  for (const p of raw) {
    const last = merged[merged.length - 1];
    if (last && p.start - last.end < SIL.merge) { last.end = p.end; last.open = last.open || p.open; } else merged.push({ ...p });
  }
  return merged.map((p) => ({ start: r3(p.start), end: r3(p.end), dur: r3(p.end - p.start), ...(p.open ? { open: true } : {}) }));
}

function stepSync() {
  const tl = timeline();
  const recDur = mediaDuration(EXPL);
  const pauses = detectPauses(EXPL);
  const lead = pauses[0] && pauses[0].start < 0.1 ? pauses[0] : null;
  const firstWord = lead ? lead.end : 0;
  // Last word: the start of the final pause, when only a short blip (< 0.5 s, e.g. the stop click) follows it.
  const tail = pauses[pauses.length - 1];
  const lastWord = tail && (tail.open || recDur - tail.end < 0.5) ? tail.start : recDur;
  const scenes = tl.scenes;
  const bounds = [REC_START];
  const choices = [];
  for (let i = 1; i < scenes.length; i++) {
    const prev = scenes[i - 1];
    const prevOld = prev.end - prev.start;
    const target = scenes[i].start + TARGET_OFFSET;
    const dist = (p) => (target < p.start ? p.start - target : target > p.end ? target - p.end : 0);
    const cands = pauses.filter((p) => p !== lead && dist(p) <= WINDOW).sort((a, b) => dist(a) - dist(b) || b.dur - a.dur);
    const tried = [];
    let pick = null;
    for (const p of cands) {
      const b = r3(p.end - LEAD);
      const f = (b - bounds[i - 1]) / prevOld;
      const ok = b > bounds[i - 1] && f >= FMIN && f <= FMAX;
      tried.push({ pause: [p.start, p.end], dist: r3(dist(p)), boundary: b, prevFactor: r3(f), ok });
      if (ok) { pick = { p, b }; break; }
    }
    if (!pick) {
      const b = r3(bounds[i - 1] + prevOld);
      console.log(`  ${scenes[i].id}: no pause within +-${WINDOW} s keeps ${prev.id} within ${FMIN}-${FMAX}; cut at factor 1.00 (${b})`);
      bounds.push(b);
      choices.push({ id: scenes[i].id, target, pause: null, boundary: b, tried });
    } else {
      bounds.push(pick.b);
      choices.push({ id: scenes[i].id, target, pause: [pick.p.start, pick.p.end], boundary: pick.b, tried });
    }
  }
  const recEndWanted = Math.min(lastWord + END_PAD, recDur - 0.04);
  const mainFrames = Math.floor((recEndWanted - REC_START) * FPS + 1e-6);
  const mainDur = mainFrames / FPS;
  const recEnd = REC_START + mainDur;

  const rows = [];
  const segments = [];
  for (let i = 0; i < scenes.length; i++) {
    const sc = scenes[i];
    const oldDur = sc.end - sc.start;
    const newStart = r3(bounds[i] - REC_START);
    const newEnd = i + 1 < scenes.length ? r3(bounds[i + 1] - REC_START) : mainDur;
    const newDur = newEnd - newStart;
    let factor = newDur / oldDur;
    let hold = 0;
    let note = '';
    if (i === scenes.length - 1 && factor > FMAX) {
      // The recording runs on after our last scene (extra closing words). Play the last scene at 1.00 and hold its final
      // full frame (just before the closing fade) instead of stretching the motion; the fade to black still ends the video.
      const fade = (tl.fades || []).filter((f) => f.start >= sc.start && f.end <= sc.end).sort((a, b) => a.start - b.start)[0];
      const fadeStart = fade ? fade.start : sc.end;
      const fadeLen = sc.end - fadeStart;
      hold = newDur - oldDur;
      const holdAt = newStart + (fadeStart - sc.start);
      segments.push({ id: sc.id, oldStart: sc.start, oldEnd: fadeStart, newStart, newEnd: r3(holdAt) });
      segments.push({ id: `${sc.id}-hold`, oldStart: fadeStart - 0.001, oldEnd: fadeStart - 0.001, newStart: r3(holdAt), newEnd: r3(holdAt + hold) });
      if (fadeLen > 0) segments.push({ id: `${sc.id}-fade`, oldStart: fadeStart, oldEnd: sc.end, newStart: r3(holdAt + hold), newEnd: newEnd });
      else segments[segments.length - 1].newEnd = newEnd;
      note = `motion at 1.00, last frame held ${fmt(hold)} s before the closing fade (needed ${fmt(factor, 3)})`;
      factor = 1;
    } else {
      segments.push({ id: sc.id, oldStart: sc.start, oldEnd: sc.end, newStart, newEnd });
      if (factor < FMIN || factor > FMAX) note = 'OUT OF RANGE';
    }
    rows.push({ id: sc.id, title: sc.title, oldStart: sc.start, oldEnd: sc.end, oldDur, recStart: r3(bounds[i]), recEnd: r3(i + 1 < scenes.length ? bounds[i + 1] : recEnd), newStart, newEnd, newDur: r3(newDur), factor: r3(factor), hold: r3(hold), note });
  }
  // contiguity
  for (let i = 1; i < segments.length; i++) segments[i].newStart = segments[i - 1].newEnd;

  const sync = {
    recording: path.basename(EXPL), recordingDuration: r3(recDur), firstWord: r3(firstWord), lastWord: r3(lastWord),
    recStart: REC_START, recEnd: r3(recEnd), duration: r3(mainDur), frames: mainFrames, fps: FPS,
    rule: `pause nearest to (scene start + ${TARGET_OFFSET} s) within +-${WINDOW} s (silencedetect ${SIL.noise} dB, >= ${SIL.min} s, gaps < ${SIL.merge} s merged); cut ${LEAD} s before the pause ends; stretch ${FMIN}-${FMAX}`,
    scenes: rows, segments, choices, pauses,
  };
  fs.mkdirSync(INBOX, { recursive: true });
  fs.writeFileSync(SYNC_JSON, JSON.stringify(sync, null, 1));

  console.log(`\nSync map (recording ${path.basename(EXPL)}, ${fmt(recDur)} s; first word ${fmt(firstWord)} s, last word ends ${fmt(lastWord)} s)`);
  console.log('scene  title                      ours(s)  rec start  rec end   new(s)  factor  note');
  for (const r of rows) console.log(`${r.id.padEnd(6)} ${r.title.slice(0, 26).padEnd(26)} ${fmt(r.oldDur).padStart(7)} ${fmt(r.recStart).padStart(10)} ${fmt(r.recEnd).padStart(8)} ${fmt(r.newDur).padStart(8)} ${fmt(r.factor, 3).padStart(7)}  ${r.note}`);
  console.log(`main part: recording ${REC_START}-${fmt(recEnd, 3)} s = ${fmt(mainDur, 3)} s (${mainFrames} frames)`);
  for (const c of choices) {
    const skipped = c.tried.filter((t) => !t.ok);
    if (skipped.length) console.log(`  ${c.id}: skipped ${skipped.map((t) => `${t.pause[0]}-${t.pause[1]} (would make the previous scene x${t.prevFactor})`).join(', ')}; used ${c.pause ? c.pause.join('-') : 'none'}`);
  }
  console.log(`Wrote ${path.relative(ROOT, SYNC_JSON)}`);
  return sync;
}

// ---------- 2. warped render ----------
function stepRender() {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const p = spawn(process.execPath, [path.join(ROOT, 'scripts', 'video', 'render.mjs'), '--warp', SYNC_JSON, '--codec', 'h264', '--ffmpeg', FF, '--crf', '14', '--out', WARPED],
      { cwd: ROOT, stdio: 'inherit' });
    p.on('close', (code) => (code === 0 ? (console.log(`render step: ${((Date.now() - t0) / 60000).toFixed(1)} min`), resolve()) : reject(new Error(`render.mjs exited ${code}`))));
  });
}

// ---------- 3. face bubble placement ----------
function cornerBox(corner, size) {
  const { margin } = BUBBLE;
  const x0 = corner.endsWith('right') ? 1920 - margin - size : margin;
  const y0 = corner.startsWith('bottom') ? 1080 - margin - size : margin;
  return { x0, y0 };
}
async function stepBubbles() {
  const sync = loadSync();
  const W = 384, H = 216, S = W / 1920;
  const frameBytes = W * H;
  const frames = [];
  await new Promise((resolve, reject) => {
    const p = spawn(FF, ['-hide_banner', '-loglevel', 'error', '-i', WARPED, '-vf', `fps=${BUBBLE.fps},scale=${W}:${H}:flags=area,format=gray`, '-f', 'rawvideo', 'pipe:1'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let buf = Buffer.alloc(0);
    let err = '';
    p.stdout.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= frameBytes) { frames.push(Buffer.from(buf.subarray(0, frameBytes))); buf = buf.subarray(frameBytes); }
    });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err))));
  });
  const stats = (fr, x0, y0, x1, y1) => {
    let n = 0, s = 0, s2 = 0, mn = 255, mx = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const v = fr[y * W + x];
      n++; s += v; s2 += v * v; if (v < mn) mn = v; if (v > mx) mx = v;
    }
    const mean = s / n;
    return { sd: Math.sqrt(Math.max(0, s2 / n - mean * mean)), range: mx - mn };
  };
  const plan = [];
  for (const sc of sync.scenes) {
    const idx = [];
    for (let k = 0; k < frames.length; k++) { const t = k / BUBBLE.fps; if (t >= sc.newStart + 0.05 && t <= sc.newEnd - 0.05) idx.push(k); }
    let chosen = null;
    const tested = [];
    for (const size of BUBBLE.sizes) {
      for (const corner of BUBBLE.order) {
        const { x0, y0 } = cornerBox(corner, size);
        const rx0 = Math.max(0, Math.floor((x0 - BUBBLE.ring) * S)), ry0 = Math.max(0, Math.floor((y0 - BUBBLE.ring) * S));
        const rx1 = Math.min(W, Math.ceil((x0 + size + BUBBLE.ring) * S)), ry1 = Math.min(H, Math.ceil((y0 + size + BUBBLE.ring) * S));
        let worstSd = 0, worstRange = 0, bad = 0, firstBad = null;
        for (const k of idx) {
          const st = stats(frames[k], rx0, ry0, rx1, ry1);
          worstSd = Math.max(worstSd, st.sd); worstRange = Math.max(worstRange, st.range);
          if (st.sd >= BUBBLE.sdMax || st.range >= BUBBLE.rangeMax) { bad++; if (firstBad == null) firstBad = k / BUBBLE.fps; }
        }
        const free = idx.length > 0 && bad === 0;
        tested.push({ corner, size, free, worstSd: r3(worstSd), worstRange, busyFrames: bad, firstBusyAt: firstBad == null ? null : r3(firstBad) });
        if (free && !chosen) chosen = { corner, size, x0, y0 };
      }
      if (chosen) break;
    }
    plan.push({ scene: sc.id, title: sc.title, newStart: sc.newStart, newEnd: sc.newEnd, samples: idx.length, corner: chosen ? chosen.corner : 'none', size: chosen ? chosen.size : null, x: chosen ? chosen.x0 : null, y: chosen ? chosen.y0 : null, tested });
  }
  // Merge neighbouring scenes that use the same corner and size into one bubble interval (no blink at the cut).
  const intervals = [];
  for (const p of plan) {
    if (p.corner === 'none') continue;
    const last = intervals[intervals.length - 1];
    if (last && last.corner === p.corner && last.size === p.size && Math.abs(last.end - p.newStart) < 1e-6) { last.end = p.newEnd; last.scenes.push(p.scene); } else intervals.push({ scenes: [p.scene], corner: p.corner, size: p.size, x: p.x, y: p.y, start: p.newStart, end: p.newEnd });
  }
  // The closing fade: fade the bubble out with the picture.
  const fadeSeg = sync.segments.find((s) => s.id.endsWith('-fade'));
  for (const iv of intervals) {
    iv.fadeIn = BUBBLE.fade;
    iv.fadeOut = fadeSeg && Math.abs(iv.end - fadeSeg.newEnd) < 1e-6 ? r3(fadeSeg.newEnd - fadeSeg.newStart) : BUBBLE.fade;
  }
  fs.writeFileSync(PLAN_JSON, JSON.stringify({ rule: `corner free only if bubble box + ${BUBBLE.ring} px ring has sd < ${BUBBLE.sdMax} and max-min < ${BUBBLE.rangeMax} in every frame sampled at ${BUBBLE.fps} fps (384x216 gray)`, frames: frames.length, plan, intervals }, null, 1));
  console.log('\nBubble plan');
  for (const p of plan) {
    const best = p.tested.filter((t) => t.size === (p.size || BUBBLE.sizes[0])).map((t) => `${t.corner.replace('bottom', 'b').replace('top', 't').replace('-right', 'r').replace('-left', 'l')}:${t.free ? 'free' : `busy(sd ${fmt(t.worstSd, 1)}, range ${t.worstRange})`}`).join(' ');
    console.log(`${p.scene.padEnd(4)} ${p.title.slice(0, 24).padEnd(24)} ${p.corner === 'none' ? 'none' : `${p.corner} ${p.size}px`}   [${best}]`);
  }
  console.log(`intervals: ${intervals.map((iv) => `${iv.scenes.join('+')} ${iv.corner} ${iv.size} ${fmt(iv.start)}-${fmt(iv.end)}`).join('; ') || 'none'}`);
  console.log(`Wrote ${path.relative(ROOT, PLAN_JSON)}`);
}

// ---------- 4. audio ----------
function loudnormPart(label, inputArgs, preFilter, outWav, fades) {
  const chain = `${preFilter}${args['no-denoise'] ? '' : `,${DENOISE},asetpts=PTS-STARTPTS,atrim=start=${DENOISE_DELAY},asetpts=PTS-STARTPTS`}`;
  const p1 = ff([...inputArgs, '-af', `${chain},loudnorm=I=${LOUD.I}:TP=${LOUD.TP}:LRA=${LOUD.LRA}:print_format=json`, '-f', 'null', '-']);
  const j1 = JSON.parse(/\{[\s\S]*?\}/.exec(p1.err.slice(p1.err.lastIndexOf('[Parsed_loudnorm')))[0]);
  const ln = `loudnorm=I=${LOUD.I}:TP=${LOUD.TP}:LRA=${LOUD.LRA}:measured_I=${j1.input_i}:measured_TP=${j1.input_tp}:measured_LRA=${j1.input_lra}:measured_thresh=${j1.input_thresh}:offset=${j1.target_offset}:linear=true:print_format=json`;
  const p2 = ffOk(['-y', ...inputArgs, '-af', `${chain},${ln},aresample=48000,asetpts=N/SR/TB,aformat=sample_fmts=s16:channel_layouts=stereo${fades}`, '-c:a', 'pcm_s16le', outWav]);
  const j2 = JSON.parse(/\{[\s\S]*?\}/.exec(p2.err.slice(p2.err.lastIndexOf('[Parsed_loudnorm')))[0]);
  console.log(`  ${label}: in ${j1.input_i} LUFS / ${j1.input_tp} dBTP / LRA ${j1.input_lra} -> out ${j2.output_i} LUFS / ${j2.output_tp} dBTP (${j2.normalization_type})`);
  return { in: j1, out: j2 };
}
function stepAudio() {
  const sync = loadSync();
  const mainDur = sync.duration;
  const hp = 'highpass=f=80';
  console.log('\nAudio');
  const tail = args['no-denoise'] ? 0 : DENOISE_DELAY; // read a little further so the latency trim keeps the full length
  const a = loudnormPart('intro', ['-i', INTRO, '-map', '0:a:0'], `${PTS_FIX},atrim=0:${fmt(INTRO_DUR + tail, 6)},asetpts=PTS-STARTPTS,${hp}`, path.join(INBOX, 'intro-clean.wav'),
    `,apad=whole_dur=${INTRO_DUR},atrim=0:${INTRO_DUR},afade=t=in:d=0.03,afade=t=out:st=${fmt(INTRO_DUR - 0.3, 3)}:d=0.3`);
  const lastWordMain = sync.lastWord - REC_START;
  const outFadeSt = Math.max(lastWordMain + 0.05, mainDur - 0.6);
  const b = loudnormPart('explanation', ['-i', EXPL, '-map', '0:a:0'], `${PTS_FIX},atrim=${REC_START}:${fmt(REC_START + mainDur + tail, 6)},asetpts=PTS-STARTPTS,${hp}`, path.join(INBOX, 'main-clean.wav'),
    `,apad=whole_dur=${fmt(mainDur, 6)},atrim=0:${fmt(mainDur, 6)},afade=t=in:d=0.05,afade=t=out:st=${fmt(outFadeSt, 3)}:d=${fmt(mainDur - outFadeSt, 3)}`);
  ffOk(['-y', '-i', 'intro-clean.wav', '-i', 'main-clean.wav', '-filter_complex', '[0:a][1:a]concat=n=2:v=0:a=1[a]', '-map', '[a]', '-c:a', 'pcm_s16le', VOICE_WAV]);
  console.log(`  -> ${path.relative(ROOT, VOICE_WAV)} (${fmt(mediaDuration(VOICE_WAV), 3)} s)`);
  return { intro: a, main: b };
}

// ---------- 5. final composite ----------
function makeStills() {
  // circle masks and ring/shadow decor for each bubble size, intro rounded-corner mask, title text
  for (const size of BUBBLE.sizes) {
    const face = size - 4; // face image is (size-4) square at +2,+2 (even offsets for 4:2:0); its circle is size-6 wide -> 3 px ring
    const c = face / 2, rad = (size - 6) / 2;
    ffOk(['-y', '-f', 'lavfi', '-i', `color=c=black:s=${face}x${face}`, '-vf', `format=gray,geq=lum='255*clip(${rad}+0.5-hypot(X+0.5-${c},Y+0.5-${c}),0,1)'`, '-frames:v', '1', `bubble-mask-${size}.png`]);
    const C = size + 2 * BUBBLE.pad, cc = C / 2, R = size / 2;
    ffOk(['-y', '-f', 'lavfi', '-i', `color=c=black:s=${C}x${C}`, '-f', 'lavfi', '-i', `color=c=white:s=${C}x${C}`, '-filter_complex',
      `[0:v]format=rgba,geq=r=0:g=0:b=0:a='110*clip(${R + 1}+0.5-hypot(X+0.5-${cc},Y+0.5-${cc + 4}),0,1)',gblur=sigma=6[sh];` +
      `[1:v]format=rgba,geq=r=255:g=255:b=255:a='255*clip(${R}+0.5-hypot(X+0.5-${cc},Y+0.5-${cc}),0,1)'[ring];[sh][ring]overlay=format=auto,format=rgba`,
      '-frames:v', '1', `bubble-decor-${size}.png`]);
  }
  ffOk(['-y', '-f', 'lavfi', '-i', 'color=c=black:s=1600x902', '-vf', "format=gray,geq=lum='255*clip(28.5-hypot(max(max(28-X,X-(W-29)),0),max(max(28-Y,Y-(H-29)),0)),0,1)'", '-frames:v', '1', 'intro-mask.png']);
  fs.writeFileSync(path.join(INBOX, 'intro-title.txt'), 'Pre-Toggled \u00b7 Toggle Wars, Track 1');
}
function stepFinal() {
  const t0 = Date.now();
  const sync = loadSync();
  const plan = JSON.parse(fs.readFileSync(PLAN_JSON, 'utf8'));
  makeStills();
  const mainDur = sync.duration;
  const font = fs.existsSync('C:/Windows/Fonts/segoeuib.ttf') ? 'C\\:/Windows/Fonts/segoeuib.ttf' : 'C\\:/Windows/Fonts/arial.ttf';
  const inputs = ['-i', WARPED, '-i', INTRO, '-loop', '1', '-framerate', String(FPS), '-t', String(INTRO_DUR), '-i', 'intro-mask.png', '-i', VOICE_WAV];
  const g = [];
  // intro card
  g.push(`[1:v]fps=${FPS},trim=duration=${INTRO_DUR},setpts=PTS-STARTPTS,scale=1600:902:flags=lanczos,setsar=1,format=yuv420p[iv]`);
  g.push('[2:v]format=gray,setpts=PTS-STARTPTS[im]');
  g.push('[iv][im]alphamerge[iva]');
  g.push(`color=c=0x111111:s=1920x1080:r=${FPS}:d=${INTRO_DUR},format=yuv420p,setsar=1[bg]`);
  g.push(`[bg][iva]overlay=x=160:y=88:format=yuv420:eof_action=pass,drawtext=fontfile='${font}':textfile=intro-title.txt:fontsize=34:fontcolor=white:x=160:y=1035-ascent/2-6,` +
    `trim=duration=${INTRO_DUR},fade=t=out:st=${fmt(INTRO_DUR - DIP, 3)}:d=${DIP},setsar=1[introv]`);
  // main + bubbles
  g.push(`[0:v]setpts=PTS-STARTPTS,format=yuv420p,setsar=1[m0]`);
  let cur = 'm0';
  let n = 4;
  plan.intervals.forEach((iv, k) => {
    const dur = iv.end - iv.start;
    const face = iv.size - 4;
    inputs.push('-ss', fmt(REC_START + iv.start, 3), '-t', fmt(dur, 3), '-i', EXPL);
    inputs.push('-loop', '1', '-framerate', String(FPS), '-t', fmt(dur, 3), '-i', `bubble-mask-${iv.size}.png`);
    inputs.push('-loop', '1', '-framerate', String(FPS), '-t', fmt(dur, 3), '-i', `bubble-decor-${iv.size}.png`);
    const [ci, mi, di] = [n, n + 1, n + 2];
    n += 3;
    const fo = `fade=t=in:st=0:d=${iv.fadeIn}:alpha=1,fade=t=out:st=${fmt(dur - iv.fadeOut, 3)}:d=${iv.fadeOut}:alpha=1,setpts=PTS-STARTPTS+${fmt(iv.start, 4)}/TB`;
    g.push(`[${ci}:v]fps=${FPS},setpts=PTS-STARTPTS,crop=${CAM.crop}:${CAM.crop}:${CAM.cropX}:${CAM.cropY},scale=${face}:${face}:flags=lanczos,setsar=1,format=yuv420p[c${k}]`);
    g.push(`[${mi}:v]format=gray,setpts=PTS-STARTPTS[mk${k}]`);
    g.push(`[c${k}][mk${k}]alphamerge,${fo}[f${k}]`);
    g.push(`[${di}:v]format=rgba,setpts=PTS-STARTPTS,${fo}[d${k}]`);
    g.push(`[${cur}][d${k}]overlay=x=${iv.x - BUBBLE.pad}:y=${iv.y - BUBBLE.pad}:format=yuv420:eof_action=pass[md${k}]`);
    g.push(`[md${k}][f${k}]overlay=x=${iv.x + 2}:y=${iv.y + 2}:format=yuv420:eof_action=pass[mb${k}]`);
    cur = `mb${k}`;
  });
  g.push(`[${cur}]trim=duration=${fmt(mainDur, 6)},fade=t=in:st=0:d=${DIP},setsar=1[mainv]`);
  g.push('[introv][mainv]concat=n=2:v=1:a=0,format=yuv420p[v]');
  const script = path.join(INBOX, 'final-filter.txt');
  fs.writeFileSync(script, g.join(';\n'));
  console.log(`\nFinal: ${plan.intervals.length} bubble interval(s); encoding ${path.relative(ROOT, OUT)} ...`);
  ffOk(['-y', ...inputs, '-/filter_complex', 'final-filter.txt', '-map', '[v]', '-map', '3:a',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-r', String(FPS), '-g', String(FPS * 2),
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
    '-bsf:v', 'h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1',
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2', '-movflags', '+faststart', OUT]);
  console.log(`final step: ${((Date.now() - t0) / 60000).toFixed(1)} min, ${(fs.statSync(OUT).size / 1e6).toFixed(1)} MB`);
}

// ---------- 6. subtitles ----------
function stepSrt() {
  const sync = loadSync();
  const tl = timeline();
  const segs = sync.segments;
  const inv = (t) => { // timeline time -> main time (first segment that contains it)
    for (const s of segs) if (s.oldEnd > s.oldStart && t >= s.oldStart - 1e-9 && t <= s.oldEnd + 1e-9) return s.newStart + (t - s.oldStart) * (s.newEnd - s.newStart) / (s.oldEnd - s.oldStart);
    return t;
  };
  // Nudge each cue to the nearest real speech edge (pause end / pause start) within 1.0 s.
  const pauses = sync.pauses.map((p) => ({ start: p.start - REC_START, end: p.end - REC_START }));
  const snap = (t, key) => { let best = t, bd = 1.0; for (const p of pauses) { const d = Math.abs(p[key] - t); if (d < bd) { bd = d; best = p[key]; } } return best; };
  // the intro's last word ends at ~11.26 s on the recording's clock (after the start-gap fix); the cue runs to the audio fade
  const cues = [{ start: 0, end: INTRO_DUR - 0.3, text: '[Intro]' }];
  const chunks = tl.scenes.flatMap((s) => s.chunks);
  let prevEnd = INTRO_DUR;
  for (const c of chunks) {
    let a = INTRO_DUR + snap(inv(c.start), 'end');
    let b = INTRO_DUR + snap(inv(c.end), 'start');
    a = Math.max(a, prevEnd + 0.04);
    if (b < a + 0.8) b = a + Math.max(0.8, inv(c.end) - inv(c.start));
    cues.push({ start: a, end: b, text: c.text });
    prevEnd = b;
  }
  const total = INTRO_DUR + sync.duration;
  const srt = cues.map((c, i) => `${i + 1}\n${tc(c.start)} --> ${tc(Math.min(c.end, total))}\n${c.text}\n`).join('\n');
  fs.writeFileSync(SRT, srt);
  console.log(`\nWrote ${path.relative(ROOT, SRT)} (${cues.length} cues)`);
}

// ---------- 7. self-check ----------
function stepCheck() {
  const sync = loadSync();
  const dir = path.join(INBOX, 'check');
  fs.mkdirSync(dir, { recursive: true });
  const info = ff(['-i', OUT]).err.split(/\r?\n/).filter((l) => /Duration|Stream/.test(l)).map((l) => l.trim());
  console.log(`\nCheck ${path.relative(ROOT, OUT)}: ${(fs.statSync(OUT).size / 1e6).toFixed(1)} MB`);
  for (const l of info) console.log(`  ${l}`);
  const total = mediaDuration(OUT);
  for (const [label, a, b] of [['intro', 0, INTRO_DUR], ['main', INTRO_DUR, total]]) {
    const r = ff(['-ss', String(a), '-to', String(b), '-i', OUT, '-map', '0:a', '-af', 'ebur128=peak=true', '-f', 'null', '-']).err;
    const I = /I:\s+(-?[\d.]+) LUFS/.exec(r.slice(r.lastIndexOf('Summary')));
    const P = /Peak:\s+(-?[\d.]+) dBFS/.exec(r.slice(r.lastIndexOf('Summary')));
    console.log(`  loudness ${label}: ${I ? I[1] : '?'} LUFS, true peak ${P ? P[1] : '?'} dBFS`);
  }
  const sc = Object.fromEntries(sync.scenes.map((s) => [s.id, s]));
  const stills = [['intro-0005', 5], ['S2-start', INTRO_DUR + sc.S2.newStart + 0.6], ['S4-start', INTRO_DUR + sc.S4.newStart + 0.6], ['S6-start', INTRO_DUR + sc.S6.newStart + 0.6], ['S9-start', INTRO_DUR + sc.S9.newStart + 0.6], ['last-2s', total - 2]];
  for (const [name, t] of stills) ffOk(['-y', '-ss', fmt(t, 3), '-i', OUT, '-frames:v', '1', path.join(dir, `${name}.png`)]);
  console.log(`  stills: ${stills.map(([n, t]) => `${n} @ ${fmt(t)} s`).join(', ')} -> ${path.relative(ROOT, dir)}`);
  // Contact sheet: every scene at 1 s after its start and 1 s before its end (bubble fully visible there), 4 columns.
  const times = sync.scenes.flatMap((s) => [INTRO_DUR + s.newStart + 1, INTRO_DUR + s.newEnd - 1.2]);
  times.forEach((t, i) => ffOk(['-y', '-ss', fmt(t, 3), '-i', OUT, '-frames:v', '1', '-vf', 'scale=480:270', path.join(dir, `sheet-${String(i).padStart(2, '0')}.png`)]));
  const rows = Math.ceil(times.length / 4);
  ffOk(['-y', '-i', path.join(dir, 'sheet-%02d.png'), '-vf', `tile=4x${rows}:padding=4:color=gray`, '-frames:v', '1', path.join(dir, 'contact-sheet.png')]);
  console.log(`  contact sheet (each scene +1 s and -1.2 s): ${path.relative(ROOT, path.join(dir, 'contact-sheet.png'))}`);
}

async function main() {
  if (!fs.existsSync(FF)) throw new Error(`full ffmpeg not found: ${FF} (pass --ffmpeg)`);
  for (const f of [INTRO, EXPL]) if (!fs.existsSync(f)) throw new Error(`missing recording: ${f}`);
  fs.mkdirSync(INBOX, { recursive: true });
  const t0 = Date.now();
  for (const step of STEPS) {
    const ts = Date.now();
    if (step === 'sync') stepSync();
    else if (step === 'render') await stepRender();
    else if (step === 'bubbles') await stepBubbles();
    else if (step === 'audio') stepAudio();
    else if (step === 'final') stepFinal();
    else if (step === 'assets') makeStills();
    else if (step === 'srt') stepSrt();
    else if (step === 'check') stepCheck();
    else throw new Error(`unknown step ${step}`);
    console.log(`[${step}] ${((Date.now() - ts) / 1000).toFixed(1)} s`);
  }
  console.log(`\nAll done in ${((Date.now() - t0) / 60000).toFixed(1)} min.`);
}
main().catch((e) => { console.error(`final-cut failed: ${e.stack || e.message}`); process.exitCode = 1; });
