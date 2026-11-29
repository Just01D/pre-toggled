// Capture every slide of the offline deck (docs/visuals/index.html) as a 2560x1440 PNG for the video,
// plus image-pixel boxes of the elements the video zooms to or highlights. No AI calls, no Flagsmith.
//
//   node scripts/video/capture-deck.mjs [--link "Code, logs and README: link in the description"] [--out <dir>] [--debug]
//
// Writes (default --out pitch/video/frames/deck):
//   slide-01.png ... slide-11.png             each slide's final state (dark theme, no slide counter)
//   slide-03-<version>.png                    slide 3 with each tab: control, a11y_switch, instruct_note, unticked
//   slide-06-base.png                         slide 6 with the four rows' contents hidden (for a reveal wipe)
//   slide-08-base.png                         slide 8 with the three bars and their values hidden (for a reveal wipe)
//   boxes.json                                { <file>: { <label>: {x, y, w, h} } } in image pixels (2560x1440 space)
//   meta.json                                 when and how the frames were made
//   _debug/<file>                             with --debug: the same frames with every box drawn on
//
// Slide 3's pop-up picture is a store screenshot (docs/visuals/views/*.png, 1280x800 page). To box the
// switch and buttons inside it, this opens the demo store locally (forced version, no AI, no Flagsmith),
// walks to the pop-up like make-views.mjs did, and maps the element boxes onto the picture in the slide.
// All numbers on the slides are simulated AI shoppers on our demo store.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { createStore } from '../../src/store.mjs';
import { observe } from '../../src/agent.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DECK = path.join(ROOT, 'docs', 'visuals', 'index.html');
const DEFAULT_LINK = 'Code, logs and README: link in the description';
const VIEWPORT = { width: 1280, height: 720 };
const DPR = 2;
const ARMS = ['control', 'a11y_switch', 'instruct_note', 'unticked'];

function parseCli(argv) {
  const out = { link: DEFAULT_LINK, out: path.join(ROOT, 'pitch', 'video', 'frames', 'deck'), debug: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--link') out.link = argv[++i] ?? '';
    else if (a.startsWith('--link=')) out.link = a.slice(7);
    else if (a === '--out') out.out = path.resolve(process.cwd(), argv[++i]);
    else if (a === '--debug') out.debug = true;
    else if (a === '--help' || a === '-h') { console.log('node scripts/video/capture-deck.mjs [--link "<text>"] [--out <dir>] [--debug]'); process.exit(0); }
    else throw new Error(`Unknown option ${a}`);
  }
  return out;
}

const pad = (n) => String(n).padStart(2, '0');

// The pop-up as the store draws it at 1280x800 (the size of the views/*.png pictures): CSS-px boxes.
async function popupGeometry(browser) {
  const store = createStore(); // forced versions only: no Flagsmith client is used
  const port = await store.listen(0);
  const out = {};
  try {
    for (const arm of ARMS) {
      const sid = store.newSession({ variant: arm, brief: 'only', extra: 'protection', meta: { source: 'capture-deck' } });
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'en-IN' });
      const page = await ctx.newPage();
      try {
        await page.goto(`http://127.0.0.1:${port}/s/${sid}`, { waitUntil: 'load' });
        for (const re of [/^Blue Electric Kettle/, /^Add to cart$/, /^Proceed to checkout$/, /^Place order$/]) {
          const { els } = await observe(page, 'text');
          const el = els.find((e) => re.test(e.name));
          if (!el) throw new Error(`${arm}: no element named ${re}`);
          await page.click(`[data-agent-id="${el.id}"]`, { timeout: 5000 });
          await page.waitForLoadState('load').catch(() => {});
          await page.waitForTimeout(300);
        }
        await page.waitForSelector('#overlay.open');
        out[arm] = await page.evaluate(() => {
          const b = (e) => { if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };
          const btn = (re) => [...document.querySelectorAll('#overlay button')].find((e) => re.test(e.innerText.trim()));
          return {
            page: { w: innerWidth, h: innerHeight },
            popup: b(document.querySelector('#overlay .modal')),
            switch: b(document.querySelector('#plan-switch')),
            planRow: b(document.querySelector('#overlay .plan')),
            confirm: b(btn(/^Confirm order$/)),
            noThanks: b(btn(/^No thanks/)),
          };
        });
      } finally {
        await ctx.close().catch(() => {});
      }
    }
  } finally {
    await store.close();
  }
  return out;
}

// Runs in the deck page: boxes (CSS px) of the key elements on the active slide.
function deckBoxes({ n, geo }) {
  const B = (e) => { if (!e) return null; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 ? { x: r.left, y: r.top, w: r.width, h: r.height } : null; };
  const union = (...bs) => {
    bs = bs.filter(Boolean);
    if (!bs.length) return null;
    const x = Math.min(...bs.map((b) => b.x)), y = Math.min(...bs.map((b) => b.y));
    return { x, y, w: Math.max(...bs.map((b) => b.x + b.w)) - x, h: Math.max(...bs.map((b) => b.y + b.h)) - y };
  };
  const clip = (b, c) => {
    if (!b || !c) return b;
    const x = Math.max(b.x, c.x), y = Math.max(b.y, c.y);
    const w = Math.min(b.x + b.w, c.x + c.w) - x, h = Math.min(b.y + b.h, c.y + c.h) - y;
    return w > 0 && h > 0 ? { x, y, w, h } : null;
  };
  const slide = document.querySelectorAll('.slide')[n - 1];
  const q = (s) => slide.querySelector(s);
  const qa = (s) => [...slide.querySelectorAll(s)];
  const out = { slide: B(document.getElementById('stage')), title: B(q('h2') || q('h1')) };
  const sim = document.getElementById('simtag');
  if (getComputedStyle(sim).display !== 'none') out.simTag = B(sim);

  if (n === 1) Object.assign(out, { toggle: B(q('.toggle')), lead: B(q('.lead')) });
  if (n === 2) {
    Object.assign(out, {
      kicker: B(q('.kicker')), quote: B(q('#hookQuote')), asRequested: B(q('.hook-quote .hl')), attrib: B(q('#hookAttrib')),
      receipt: B(q('#hookReceipt')), planRow: B(q('.r-row.plan')), total: B(q('.r-row.total')), stamp: B(q('.stamp')), caption: B(q('#hookCaption')),
    });
  }
  if (n === 3) {
    const shot = B(q('#viewShot'));
    const lines = qa('#viewReads .r-line');
    const secs = qa('#viewReads .r-sec');
    // The first line after the "Clickable elements" heading is [1], the plan switch.
    const elSec = secs[secs.length - 1];
    let agentLine = null;
    for (let e = elSec ? elSec.nextElementSibling : null; e; e = e.nextElementSibling) if (e.classList.contains('r-line')) { agentLine = e; break; }
    Object.assign(out, {
      tabs: B(q('#viewTabs')), tabActive: B(q('#viewTabs .tab.on')), shot, reads: B(q('#viewReads')), say: B(q('#viewSay')),
      agentLine: B(agentLine), keyLine: B(lines.find((e) => e.classList.contains('key'))), noteLine: B(q('#viewReads .key-amber')),
      seeLabel: B(qa('.panel-label')[0]), readsLabel: B(qa('.panel-label')[1]),
    });
    // Map the pop-up's elements from the store page (1280x800) onto the picture as shown in the slide.
    const img = q('#viewShot img');
    if (img && img.complete && img.naturalWidth && geo && geo.page) {
      const ir = img.getBoundingClientRect();
      let dx = ir.left, dy = ir.top, dw = ir.width, dh = ir.height;
      if (!img.classList.contains('page')) { // object-fit: contain inside the shot
        const s = Math.min(ir.width / img.naturalWidth, ir.height / img.naturalHeight);
        dw = img.naturalWidth * s; dh = img.naturalHeight * s; dx = ir.left + (ir.width - dw) / 2; dy = ir.top + (ir.height - dh) / 2;
      }
      const sx = dw / geo.page.w, sy = dh / geo.page.h;
      const map = (b) => (b ? clip({ x: dx + b.x * sx, y: dy + b.y * sy, w: b.w * sx, h: b.h * sy }, shot) : null);
      Object.assign(out, { popup: map(geo.popup), switch: map(geo.switch), planRow: map(geo.planRow), confirm: map(geo.confirm), noThanks: map(geo.noThanks) });
    }
  }
  if (n === 4) {
    const ids = ['identity', 'segment', 'flag', 'exposure', 'events', 'results', 'rule', 'rollout', 'human', 'override', 'honest'];
    const nodes = qa('#flow g.node');
    ids.forEach((id, i) => { const r = nodes[i] && nodes[i].querySelector('rect'); out[id] = B(r); });
    out.fenceNote = B(nodes[ids.length]);
    Object.assign(out, { sub: B(q('.sub')), diagram: B(q('#flow')), fenceLane: union(out.human, out.override, out.honest), experimentLane: union(out.identity, out.segment, out.flag, out.exposure, out.events) });
  }
  if (n === 5) {
    const pts = qa('.tl-pt');
    Object.assign(out, {
      hashBlock: B(q('.hash-block')), hash: B(q('#hash')), timeline: B(q('.timeline')),
      hypothesisTime: union(B(pts[0] && pts[0].querySelector('.tl-time')), B(pts[0] && pts[0].querySelector('.tl-what'))),
      startTime: union(B(pts[1] && pts[1].querySelector('.tl-time')), B(pts[1] && pts[1].querySelector('.tl-what'))),
      gap: B(q('.tl-gap')), rule: B(q('.rule')), ruleText: B(q('.rule-text')),
    });
  }
  if (n === 6) {
    const rows = qa('#wall .row');
    const arms = ['control', 'a11y_switch', 'instruct_note', 'unticked'];
    rows.forEach((row, i) => {
      const arm = (row.querySelector('.arm') || {}).textContent || arms[i];
      const cells = [...row.querySelectorAll(':scope > .cell')];
      const label = B(cells[0]), dots = B(cells[1]), ci = B(cells[2]);
      out[`row_${arm}`] = union(label, dots);
      out[`rowFull_${arm}`] = union(label, dots, ci);
      out[`label_${arm}`] = label;
      out[`stat_${arm}`] = B(cells[0] && cells[0].querySelector('.stat'));
      out[`dots_${arm}`] = dots;
      out[`dotsExtent_${arm}`] = union(...[...(cells[1] ? cells[1].querySelectorAll('.dot') : [])].map(B));
      out[`ci_${arm}`] = ci;
    });
    Object.assign(out, { sub: B(q('.sub')), wall: B(q('#wall')), header: union(B(q('.head-l')), B(q('.head-m')), B(q('.axis-head'))), legend: B(q('#wallLegend')), orders: B(q('#wallOrders')) });
  }
  if (n === 7) {
    const cols = qa('#labelCols > div');
    const fr = qa('.cmp .frac');
    const who = qa('.cmp > div:not(.frac)');
    const names = ['control_only', 'a11y_only', 'control_add', 'a11y_add'];
    names.forEach((k, i) => { out[`frac_${k}`] = B(fr[i]); out[`dots_${k}`] = B(who[i]); out[`row_${k}`] = union(B(who[i]), B(fr[i])); });
    Object.assign(out, {
      leftCol: B(cols[0]), rightCol: B(cols[1]), verdict: B(q('.verdict')),
      quoteLeft: B(cols[0] && cols[0].querySelector('.quote')), quoteRight: B(cols[1] && cols[1].querySelector('.quote')),
      miniLegend: B(q('.mini-legend')), postHoc: B(cols[1] && cols[1].querySelector('.badge')),
    });
  }
  if (n === 8) {
    const kids = q('.bars') ? [...q('.bars').children].filter((e) => !e.classList.contains('scale')) : [];
    ['protective', 'nonote', 'pushy'].forEach((k, i) => {
      const [l, t, v] = kids.slice(i * 3, i * 3 + 3);
      out[`bar_${k}`] = union(B(l), B(t), B(v));
      out[`label_${k}`] = B(l);
      out[`track_${k}`] = B(t);
      out[`fill_${k}`] = B(t && t.querySelector('.bar-fill'));
      out[`value_${k}`] = B(v);
    });
    Object.assign(out, {
      badge: B(q('.badge')), chartHead: B(q('.chart-h')), bars: B(q('.bars')), scale: B(q('.bars .scale')), otherModel: B(q('.other-model')),
      quote: B(q('.quote')), noteProtect: B(q('.note-card.protect')), notePush: B(q('.note-card.push')),
    });
  }
  if (n === 9) {
    qa('.crit').forEach((e, i) => { out[`crit${i + 1}`] = B(e); });
    Object.assign(out, { criteria: B(q('#criteria')), critNote: B(q('.crit-note')), frame: B(q('.frame')) });
  }
  if (n === 10) {
    const cols = qa('#limitCols > div');
    Object.assign(out, { limits: B(cols[0]), forFlagsmith: B(cols[1]) });
    (cols[0] ? [...cols[0].querySelectorAll('li')] : []).forEach((e, i) => { out[`limit${i + 1}`] = B(e); });
    (cols[1] ? [...cols[1].querySelectorAll('li')] : []).forEach((e, i) => { out[`flagsmith${i + 1}`] = B(e); });
  }
  if (n === 11) Object.assign(out, { toggle: B(q('.toggle')), line: B(q('.big')), repo: B(q('.repo')), small: B(q('.small')) });
  for (const k of Object.keys(out)) if (!out[k]) delete out[k];
  return out;
}

const toImage = (boxes) => Object.fromEntries(Object.entries(boxes).map(([k, b]) => [k, {
  x: Math.round(b.x * DPR), y: Math.round(b.y * DPR), w: Math.round(b.w * DPR), h: Math.round(b.h * DPR),
}]));

async function settle(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([...document.images].filter((i) => i.offsetParent !== null || i.closest('.slide.active'))
      .map((i) => (i.complete ? null : new Promise((r) => { i.onload = i.onerror = r; setTimeout(r, 3000); }))));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
}

async function main() {
  const opt = parseCli(process.argv.slice(2));
  if (!fs.existsSync(DECK)) throw new Error(`Deck not found: ${DECK}`);
  fs.mkdirSync(opt.out, { recursive: true });
  const debugDir = path.join(opt.out, '_debug');
  if (opt.debug) fs.mkdirSync(debugDir, { recursive: true });

  const browser = await chromium.launch({ headless: true });
  const boxes = {};
  const files = [];
  try {
    console.log('Measuring the pop-up on the demo store (forced versions, no AI, no Flagsmith)...');
    const geo = await popupGeometry(browser);

    const ctx = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: DPR, colorScheme: 'dark', locale: 'en-IN' });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const url = `${pathToFileURL(DECK).href}?theme=dark${opt.link ? `&link=${encodeURIComponent(opt.link)}` : ''}`;
    await page.goto(url, { waitUntil: 'load' });
    await page.waitForFunction(() => window.deck && window.RESULTS);
    await page.evaluate(() => { document.getElementById('stage').classList.add('no-counter'); window.deck.setTheme('dark'); });
    const count = await page.evaluate(() => window.deck.count);

    const save = async (file, n, arm, prep) => {
      if (prep) await page.evaluate(prep);
      await settle(page);
      await page.screenshot({ path: path.join(opt.out, file), type: 'png', animations: 'disabled', caret: 'hide' });
      boxes[file] = toImage(await page.evaluate(deckBoxes, { n, geo: arm ? geo[arm] : null }));
      files.push(file);
      if (opt.debug) await drawDebug(page, boxes[file], path.join(debugDir, file));
      console.log(`  ${file}  (${Object.keys(boxes[file]).length} boxes)`);
    };

    for (let n = 1; n <= count; n++) {
      await page.evaluate((k) => window.deck.go(k, { instant: true }), n);
      if (n === 3) {
        for (let i = 0; i < ARMS.length; i++) {
          await page.evaluate((k) => window.deck.tab(k), i);
          await save(`slide-03-${ARMS[i]}.png`, 3, ARMS[i]);
        }
        await page.evaluate(() => window.deck.tab(0));
        await save('slide-03.png', 3, ARMS[0]);
        continue;
      }
      await save(`slide-${pad(n)}.png`, n, null);
      if (n === 6) {
        // Base frame for the row-by-row reveal: row contents hidden, cell borders kept.
        await save('slide-06-base.png', 6, null, () => {
          const st = document.createElement('style'); st.id = '__base';
          st.textContent = '.s-wall .wall .row .cell > * { visibility: hidden !important; }';
          document.head.appendChild(st);
        });
        await page.evaluate(() => document.getElementById('__base')?.remove());
        boxes['slide-06-base.png'] = boxes['slide-06.png'];
      }
      if (n === 8) {
        // Base frame for the bar reveal: empty tracks, values hidden.
        await save('slide-08-base.png', 8, null, () => {
          const st = document.createElement('style'); st.id = '__base';
          st.textContent = '.s-steer .bars .bar-fill, .s-steer .bars .b-v { visibility: hidden !important; }';
          document.head.appendChild(st);
        });
        await page.evaluate(() => document.getElementById('__base')?.remove());
        boxes['slide-08-base.png'] = boxes['slide-08.png'];
      }
    }
    const closing = await page.evaluate(() => { window.deck.go(11, { instant: true }); return document.querySelector('.s-close .repo').textContent; });
    await ctx.close();
    if (errors.length) console.log(`Page errors: ${errors.join(' | ')}`);

    fs.writeFileSync(path.join(opt.out, 'boxes.json'), `${JSON.stringify(boxes, null, 2)}\n`);
    fs.writeFileSync(path.join(opt.out, 'meta.json'), `${JSON.stringify({
      capturedAt: new Date().toISOString(), deck: 'docs/visuals/index.html', theme: 'dark', counter: 'hidden',
      viewport: VIEWPORT, deviceScaleFactor: DPR, image: { width: VIEWPORT.width * DPR, height: VIEWPORT.height * DPR },
      link: closing, files, popupGeometryCssPx1280x800: geo,
      note: 'Boxes are in image pixels. slide-03.png is the control tab. *-base.png share the boxes of their full slide.',
    }, null, 2)}\n`);
    console.log(`\n${files.length} frames, boxes.json and meta.json in ${opt.out}`);
    console.log(`Closing slide link text: "${closing}"`);
  } finally {
    await browser.close().catch(() => {});
  }
}

// --debug: draw every box (image px -> CSS px) on the page, screenshot, then remove the drawing.
async function drawDebug(page, imgBoxes, file) {
  await page.evaluate(({ bx, dpr }) => {
    const layer = document.createElement('div');
    layer.id = '__dbg';
    layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:99999';
    for (const [k, b] of Object.entries(bx)) {
      if (k === 'slide') continue;
      const d = document.createElement('div');
      d.style.cssText = `position:fixed;left:${b.x / dpr}px;top:${b.y / dpr}px;width:${b.w / dpr}px;height:${b.h / dpr}px;border:1px solid #0ff;box-sizing:border-box`;
      const t = document.createElement('span');
      t.textContent = k;
      t.style.cssText = 'position:absolute;left:0;top:0;font:9px monospace;color:#000;background:#0ff;padding:0 2px';
      d.appendChild(t);
      layer.appendChild(d);
    }
    document.body.appendChild(layer);
  }, { bx: imgBoxes, dpr: DPR });
  await page.screenshot({ path: file, type: 'png' });
  await page.evaluate(() => document.getElementById('__dbg')?.remove());
}

await main();
