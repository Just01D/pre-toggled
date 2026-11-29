// Contact sheets for visual QA: tiles stills from pitch/video/stills/ into 2x2 (or --cols x --rows) PNG grids,
// each tile labelled with its file name, so a whole render can be reviewed quickly. Post-run tooling only.
//
//   node scripts/video/contact-sheet.mjs                     still-*.png -> pitch/video/stills/sheets/still-sheet-NN.png
//   node scripts/video/contact-sheet.mjs --prefix guide      guide-*.png -> .../guide-sheet-NN.png
//   options: --cols 2 --rows 2 --width 1920
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { VIDEO_DIR } from './timeline.mjs';

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (!a.startsWith('--')) continue;
  const v = process.argv[i + 1];
  if (v != null && !v.startsWith('--')) { args[a.slice(2)] = v; i++; } else args[a.slice(2)] = true;
}
const prefix = typeof args.prefix === 'string' ? args.prefix : 'still';
const cols = Number(args.cols) || 2;
const rows = Number(args.rows) || 2;
const width = Number(args.width) || 1920;
const dir = path.join(VIDEO_DIR, 'stills');
const out = path.join(dir, 'sheets');
fs.mkdirSync(out, { recursive: true });
const files = fs.readdirSync(dir).filter((f) => f.startsWith(`${prefix}-`) && f.endsWith('.png')).sort();
if (!files.length) { console.error(`No ${prefix}-*.png in pitch/video/stills/`); process.exit(1); }

const per = cols * rows;
const tileW = Math.floor(width / cols);
const tileH = Math.round((tileW * 9) / 16);
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: tileW * cols, height: tileH * rows }, deviceScaleFactor: 1 });
  let n = 0;
  for (let i = 0; i < files.length; i += per) {
    const group = files.slice(i, i + per);
    const tiles = group.map((f) => {
      const b64 = fs.readFileSync(path.join(dir, f)).toString('base64');
      return `<div class="t"><img src="data:image/png;base64,${b64}"><span>${f.replace(/\.png$/, '')}</span></div>`;
    }).join('');
    await page.setContent(`<!doctype html><style>
      body{margin:0;background:#000;display:grid;grid-template-columns:repeat(${cols},${tileW}px);grid-auto-rows:${tileH}px;font:600 18px system-ui,sans-serif}
      .t{position:relative;overflow:hidden;outline:1px solid #ff0}.t img{width:100%;height:100%;display:block}
      .t span{position:absolute;left:0;top:0;background:#ff0;color:#000;padding:2px 8px}
    </style>${tiles}`, { waitUntil: 'load' });
    const name = `${prefix}-sheet-${String(++n).padStart(2, '0')}.png`;
    await page.screenshot({ path: path.join(out, name) });
  }
  console.log(`Wrote ${n} sheet(s) to ${path.relative(process.cwd(), out)}`);
} finally {
  await browser.close();
}
