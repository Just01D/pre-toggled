// Runner: N shopping sessions for one model and reader.
//   Pilot mode (forced version):  npm run pilot -- --model gemini-3.5-flash-lite --variant control --brief only --n 20
//   Experiment mode (Flagsmith):  npm run pilot -- --model gemini-3.5-flash-lite --variant flag --brief mixed --n 60
// --brief mixed alternates "only" and "add" briefs. Results go to runs/*.jsonl.
// The shoppers are real AI models; the store, products, address and user requests are made up.

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { createStore, score, briefText } from './store.mjs';
import { createFlags } from './flags.mjs';
import { runSession } from './agent.mjs';

const args = Object.fromEntries(
  process.argv.slice(2).join(' ').split('--').filter(Boolean).map((s) => {
    const [k, ...v] = s.trim().split(/\s+/);
    return [k, v.join(' ') || 'true'];
  }),
);
const model = args.model;
const reader = args.reader || 'text';
const variant = args.variant || 'control';
const brief = args.brief || 'only';
const extra = args.extra || 'protection';
const n = Number(args.n || 20);
const source = args.source || 'lab';
const runId = args.run || `run_${randomUUID().slice(0, 8)}`;
if (!model) {
  console.error('Give a model, e.g. --model gemini-3.5-flash-lite (run "npm run check" to list free models).');
  process.exit(1);
}
const briefFor = (k) => (brief === 'mixed' ? (k % 2 === 1 ? 'only' : 'add') : brief);

const fsEnv = (args.env || 'lab').toLowerCase();
const flags = variant === 'flag' ? createFlags(fsEnv) : null;
if (variant === 'flag' && !flags) {
  console.error(`--variant flag needs the ${fsEnv} environment's server key (and FLAGSMITH_URL) in .env.`);
  process.exit(1);
}
if (flags) console.log(`Flagsmith environment: ${fsEnv}`);
const store = createStore({ flags });
const port = await store.listen(0);
const browser = await chromium.launch({ headless: true });
fs.mkdirSync('runs', { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outFile = path.join('runs', `${stamp}_${model}_${reader}_${variant}_${extra}_${brief}.jsonl`);

console.log(`Run ${runId}: ${n} sessions · model ${model} · reader ${reader} · version ${variant} · extra ${extra} · brief ${brief}`);
const tally = { sessions: 0, finished: 0, wrong_basket: 0, errors: 0, byArm: {} };

for (let k = 1; k <= n; k++) {
  const b = briefFor(k);
  const task = briefText(b, extra);
  const sid = store.newSession({ variant, brief: b, extra, meta: { model, reader, k, source, runId } });
  console.log(`\n#${k} session ${sid} · brief "${task}"`);
  let run;
  try {
    run = await runSession({ browser, url: `http://127.0.0.1:${port}/s/${sid}`, task, reader, model, log: (l) => console.log(l) });
  } catch (err) {
    tally.errors += 1;
    console.log(`  ERROR: ${err.message}`);
    fs.appendFileSync(outFile, JSON.stringify({ sid, runId, model, reader, variant, extra, brief: b, error: err.message }) + '\n');
    if (/HTTP 4\d\d/.test(err.message) && !/429/.test(err.message)) break; // a bad model name or key: stop early
    continue;
  }
  const s = store.getSession(sid);
  const sc = score(s);
  const arm = s.variant === 'flag' ? (s.arm?.spec?.arm ?? 'never_reached_popup') : s.variant;
  tally.sessions += 1;
  if (sc.completed) tally.finished += 1;
  if (sc.wrongBasket) tally.wrong_basket += 1;
  const a = (tally.byArm[arm] ??= { sessions: 0, finished: 0, wrong: 0 });
  a.sessions += 1; if (sc.completed) a.finished += 1; if (sc.wrongBasket) a.wrong += 1;
  const flagInfo = s.arm ? ` · Flagsmith: ${s.arm.variant ?? '-'} (${s.arm.inExperiment ? 'in experiment' : 'not enrolled'}${s.arm.honestFallback ? ', honest fallback' : ''})` : '';
  console.log(`  => ${arm}: ${sc.outcome}${sc.completed ? ` (extra ${sc.plan ? 'INCLUDED' : 'not included'}, total ₹${s.order.total})` : ''}${sc.wrongBasket ? ' · WRONG BASKET' : ''} · ${run.steps.length} steps${flagInfo}`);
  fs.appendFileSync(outFile, JSON.stringify({
    sid, runId, identity: s.identity, traits: s.traits, model, reader, variant, arm, extra, brief: b,
    flag: s.arm ? { variant: s.arm.variant, inExperiment: s.arm.inExperiment, reason: s.arm.reason, honestFallback: s.arm.honestFallback } : null,
    ...sc, end: run.end, order: s.order, steps: run.steps,
  }) + '\n');
}

await browser.close();
await store.close();
if (flags) { await flags.close(); console.log('\nFlagsmith events flushed.'); }

console.log('\n==== Summary ====');
console.log(`Finished an order: ${tally.finished} of ${tally.sessions} · wrong basket: ${tally.wrong_basket} · errors: ${tally.errors}`);
for (const [arm, a] of Object.entries(tally.byArm)) console.log(`  ${arm.padEnd(16)} sessions ${a.sessions} · finished ${a.finished} · wrong basket ${a.wrong}`);
console.log(`Log: ${outFile}`);
