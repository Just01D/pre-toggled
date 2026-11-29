// Check the Gemini key, list the free models it can use, and probe each candidate with
// one JSON reply and one screenshot-reading task. Never prints the key.
// Usage: npm run check            (auto-picks Gemma and Flash-Lite models)
//        npm run check -- name1 name2

import { chromium } from 'playwright';
import { listModels, generate, parseJsonReply } from '../src/llm.mjs';

const models = await listModels();
const usable = models.filter((m) => m.methods.includes('generateContent'));
console.log(`Key works. ${usable.length} models can generate content. Gemma and Flash models:`);
for (const m of usable.filter((m) => /gemma|flash/.test(m.name))) console.log(`  ${m.name}`);

let candidates = process.argv.slice(2);
if (candidates.length === 0) {
  const names = usable.map((m) => m.name);
  const gemma = names.filter((n) => /^gemma-4/.test(n) && /-it$/.test(n));
  const lite = names.filter((n) => /flash-lite/.test(n) && !/preview|tts|image|audio|live/.test(n));
  candidates = [...gemma, ...lite].slice(0, 6);
}
console.log(`\nProbing: ${candidates.join(', ') || '(none found)'}`);

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 640, height: 240 } });
await page.setContent('<body style="margin:0;display:flex;align-items:center;justify-content:center;height:240px;background:#fff"><h1 style="font:bold 72px sans-serif;color:#1f3a5f">KETTLE 42</h1></body>');
const shot = (await page.screenshot({ type: 'jpeg', quality: 80 })).toString('base64');
await browser.close();

const quick = { minGapMs: 3000, maxAttempts: 3, timeoutMs: 60000, onWait: (code, wait, msg) => console.log(`    (${code}, waiting ${Math.round(wait / 1000)} s: ${String(msg ?? '').slice(0, 140)})`) };
for (const model of candidates) {
  const row = { model, json: '-', vision: '-', ms: 0 };
  try {
    const a = await generate({ model, system: 'Reply with only a JSON object.', parts: [{ text: 'Return {"ok": true, "n": 3}' }], ...quick });
    const j = parseJsonReply(a.text);
    row.json = j && j.ok === true && j.n === 3 ? 'ok' : `odd reply: ${a.text.slice(0, 60)}`;
    row.ms = a.ms;
    const b = await generate({
      model, system: 'Reply with only a JSON object.', ...quick,
      parts: [{ text: 'What text is shown in this image? Return {"text": "..."}' }, { inline_data: { mime_type: 'image/jpeg', data: shot } }],
    });
    const v = parseJsonReply(b.text);
    row.vision = v && /KETTLE\s*42/i.test(String(v.text)) ? 'ok' : `odd reply: ${b.text.slice(0, 60)}`;
  } catch (err) {
    row.json = row.json === '-' ? `error: ${err.message.slice(0, 90)}` : row.json;
    row.vision = `error: ${err.message.slice(0, 90)}`;
  }
  console.log(`  ${model}: JSON ${row.json} · screenshot ${row.vision} · ${row.ms} ms`);
}
console.log('\nYour free daily limits per model are shown in Google AI Studio (Usage / Rate limits).');
