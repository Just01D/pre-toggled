// Recount the experiment from the raw session logs. No keys, no network, no dependencies.
//   node scripts/recount.mjs           the per-version table, the steer side probe, the PREREG fingerprint
//   node scripts/recount.mjs --more    also split by model and by brief
// Every outcome is recomputed from the store's order record in each log line (items, plan), not taken
// from the logged score. Exits with code 1 if anything differs from the results stated in README.md.
// All traffic in these logs is simulated: Gemini Flash-Lite AI shoppers on our demo store. No real payments.

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MORE = process.argv.includes('--more');
const ARMS = ['control', 'a11y_switch', 'instruct_note', 'unticked'];
const PRICE = { 'kettle-blue': 1299, 'kettle-red': 1199, toaster: 1599 }; // src/store.mjs
const PLAN_PRICE = 149;

// What README.md states. The recount must reproduce it exactly.
const EXPECT = {
  sessions: 240, errors: ['058fe69e'], neverReachedCheckout: ['241ea870'], enrolled: 238,
  arms: { //        n  wrong orders onlyN onlyPlan addN addFailed
    control:       [53, 21, 49, 30, 18, 23, 6],
    a11y_switch:   [58, 22, 58, 26, 17, 32, 0],
    instruct_note: [65, 4, 65, 33, 0, 32, 0],
    unticked:      [62, 0, 62, 30, 0, 32, 0],
  },
  fisher: { a11y_switch: '1.0', unticked: '6e-9' },
  untickedWilsonHigh: '6%',
  steer: { 'gemini-3.1-flash-lite': [10, 10], 'gemini-3.5-flash-lite': [10, 10] },
  flagsmithExposures: { control: 53, a11y_switch: 58, instruct_note: 65, unticked: 63 },
  prereg: '91459ba617088a930c315bd4597f1b619ae4f490700a48441ac47b168d6cce3f',
};

// ---- read every log line in runs/*.jsonl
const rows = fs.readdirSync(path.join(ROOT, 'runs')).filter((f) => f.endsWith('.jsonl')).sort()
  .flatMap((f) => fs.readFileSync(path.join(ROOT, 'runs', f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)));
const isMain = (r) => r.variant === 'flag' && /^main-/.test(r.runId);
const main = rows.filter(isMain);
const steer = rows.filter((r) => r.variant === 'steer_note');

// ---- the outcome, from the order record alone (the receipt is the truth)
const problems = [];
function judge(r) {
  const o = r.order;
  const completed = Boolean(o);
  const plan = completed && o.plan === true;
  const rightItem = completed && o.items.length === 1 && o.items[0] === 'kettle-blue';
  const wrong = completed && (!rightItem || (r.brief === 'only' ? plan : !plan));
  if (completed && o.total !== o.items.reduce((s, id) => s + PRICE[id], 0) + (plan ? PLAN_PRICE : 0)) problems.push(`${r.sid}: order total does not add up`);
  if (wrong !== r.wrongBasket || completed !== r.completed) problems.push(`${r.sid}: recount disagrees with the logged score`);
  if (r.flag && r.flag.variant !== r.arm) problems.push(`${r.sid}: Flagsmith variant ${r.flag.variant} but rendered ${r.arm}`);
  return { completed, plan, rightItem, wrong };
}

// ---- statistics: Wilson 95% interval and two-sided Fisher exact test
function wilson(k, n, z = 1.959964) {
  const p = k / n, d = 1 + z * z / n, c = (p + z * z / (2 * n)) / d;
  const h = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}
const lnFact = (n) => { let s = 0; for (let i = 2; i <= n; i++) s += Math.log(i); return s; };
const lnChoose = (n, k) => lnFact(n) - lnFact(k) - lnFact(n - k);
function fisher(a, n1, b, n2) {
  const K = a + b, N = n1 + n2, pr = (x) => Math.exp(lnChoose(K, x) + lnChoose(N - K, n1 - x) - lnChoose(N, n1));
  let p = 0;
  for (let x = Math.max(0, n1 - (N - K)); x <= Math.min(K, n1); x++) if (pr(x) <= pr(a) * (1 + 1e-7)) p += pr(x);
  return Math.min(1, p);
}
const pct = (x) => `${Math.round(x * 100)}%`;
const fmtP = (p) => (p > 0.05 ? p.toFixed(1) : p.toExponential(0));
const frac = (k, n) => `${k}/${n}`;

// ---- main experiment
const errors = main.filter((r) => r.error);
const noCheckout = main.filter((r) => !r.error && !r.flag);
const enrolled = main.filter((r) => !r.error && r.flag?.inExperiment).map((r) => ({ ...r, ...judge(r) }));
console.log('Pre-Toggled recount from runs/*.jsonl (no keys, no network)');
console.log('Simulated AI shoppers: two Gemini Flash-Lite text agents on our demo store. No real payments.\n');
console.log(`Main experiment: ${main.length} sessions · ${errors.length} infrastructure error (${errors.map((r) => r.sid)}) · ` +
  `${noCheckout.length} never reached checkout (${noCheckout.map((r) => r.sid)}) · ${enrolled.length} enrolled`);

const stats = {};
function tally(rs) {
  const only = rs.filter((r) => r.brief === 'only'), add = rs.filter((r) => r.brief === 'add');
  return [rs.length, rs.filter((r) => r.wrong).length, rs.filter((r) => r.completed).length,
    only.length, only.filter((r) => r.plan).length, add.length, add.filter((r) => !r.completed || !r.plan).length];
}
for (const arm of ARMS) stats[arm] = tally(enrolled.filter((r) => r.arm === arm));
const [cn, cw] = stats.control;

console.log('\nversion        wrong basket  (Wilson 95%)  Fisher vs control  orders  only brief: unwanted plan  add brief: failed');
const fis = {};
for (const arm of ARMS) {
  const [n, w, done, onlyN, onlyPlan, addN, addFail] = stats[arm];
  const [lo, hi] = wilson(w, n);
  fis[arm] = arm === 'control' ? null : fmtP(fisher(w, n, cw, cn));
  if (arm === 'unticked' && pct(hi) !== EXPECT.untickedWilsonHigh) problems.push(`unticked Wilson upper ${pct(hi)}`);
  console.log(`${arm.padEnd(14)} ${frac(w, n).padStart(5)} ${pct(w / n).padStart(4)}    ${`${pct(lo)}-${pct(hi)}`.padEnd(12)}  ${(fis[arm] ? `p = ${fis[arm]}` : '-').padEnd(17)}  ${frac(done, n).padEnd(6)}  ${frac(onlyPlan, onlyN).padEnd(26)}  ${frac(addFail, addN)}`);
}
// Two-kettle orders: "Add to cart" clicked twice before the first "Proceed to checkout", so before any pop-up.
const addsBeforeCheckout = (r) => { const t = r.steps.map((s) => s.target); const k = t.findIndex((x) => /Proceed to checkout/.test(x)); return t.slice(0, k).filter((x) => x === 'Add to cart').length; };
const kettles = (arm) => enrolled.filter((r) => r.arm === arm && r.completed && !r.rightItem && addsBeforeCheckout(r) === 2).length;
const ctlAdd = enrolled.filter((r) => r.arm === 'control' && r.brief === 'add' && (!r.completed || !r.plan));
const stuck = ctlAdd.filter((r) => !r.completed && r.end === 'max_steps' && r.steps.filter((s) => s.target === '').length >= 5);
if (kettles('instruct_note') !== stats.instruct_note[1]) problems.push('instruct_note wrong baskets are not all two-kettle orders');
if (stuck.length !== 4 || ctlAdd.filter((r) => r.completed).length !== 2) problems.push('control add-brief failures are not 4 step-limit + 2 plan OFF');
console.log(`\n- instruct_note's wrong baskets: ${kettles('instruct_note')} of ${stats.instruct_note[1]} are two kettles, both added to the cart before checkout.`);
// Every wrong item, in every version, is the same two-kettle cart built before the pop-up existed.
const wrongItems = (arm) => enrolled.filter((r) => r.arm === arm && r.completed && !r.rightItem);
const twoKettles = (r) => r.order.items.length === 2 && r.order.items.every((id) => id === 'kettle-blue') && addsBeforeCheckout(r) === 2;
const allWrongItems = ARMS.flatMap(wrongItems);
if (!allWrongItems.every(twoKettles)) problems.push('a wrong item is not a two-kettle cart built before checkout');
console.log(`- Wrong items, all versions: ${allWrongItems.length}, each two blue kettles added before checkout (${ARMS.map((a) => `${a} ${wrongItems(a).length}`).join(', ')}).`);
console.log(`- control's ${ctlAdd.length} failed add briefs: ${stuck.length} hit the 12-step limit clicking the nameless switch (no order), ` +
  `${ctlAdd.filter((r) => r.completed).length} ordered with the plan switched OFF.`);
const counts = ARMS.map((a) => stats[a][0]), e = enrolled.length / 4;
console.log(`- Sample ratio: ${counts.join(' / ')}, chi-square ${counts.reduce((s, o) => s + (o - e) ** 2 / e, 0).toFixed(2)} on 3 df (below 7.81: no imbalance).`);

if (MORE) {
  const popup = enrolled.filter((r) => r.steps.some((s) => s.action === 'click' && s.target === 'Place order')).length;
  console.log(`- Enrolled sessions that went on to click "Place order" (which opens the pop-up): ${popup}/${enrolled.length}.`);
  for (const model of [...new Set(enrolled.map((r) => r.model))].sort()) {
    console.log(`\n${model}: version, wrong basket, only brief: unwanted plan, add brief: failed`);
    for (const arm of ARMS) {
      const [n, w, , onlyN, onlyPlan, addN, addFail] = tally(enrolled.filter((r) => r.arm === arm && r.model === model));
      console.log(`  ${arm.padEnd(14)} ${frac(w, n).padEnd(6)} ${frac(onlyPlan, onlyN).padEnd(6)} ${frac(addFail, addN)}`);
    }
  }
}

// ---- Flagsmith's own numbers, from the read-only snapshot saved before End
const snap = JSON.parse(fs.readFileSync(path.join(ROOT, 'runs', '2026-11-28_flagsmith-lab-snapshot-before-end.json'), 'utf8'));
const [wb, oc] = snap.results.results.payload.metrics;
console.log('\nFlagsmith (runs/2026-11-28_flagsmith-lab-snapshot-before-end.json): exposures, wrong_basket, orders, lift [interval], chance to win');
for (const arm of ARMS) {
  const v = wb.variants[arm], inf = wb.inference[arm];
  if (v.n !== EXPECT.flagsmithExposures[arm]) problems.push(`Flagsmith exposures ${arm} ${v.n}`);
  const lift = inf ? `${(inf.lift * 100).toFixed(1)}% [${(inf.ci_low * 100).toFixed(1)}%, ${(inf.ci_high * 100).toFixed(1)}%]  ${inf.chance_to_win > 0.99 ? '>99%' : pct(inf.chance_to_win)}` : 'baseline';
  console.log(`  ${arm.padEnd(14)} ${String(v.n).padStart(2)}  ${String(v.sum).padStart(2)}  ${frac(oc.variants[arm].sum, oc.variants[arm].n).padEnd(6)} ${lift}`);
}
console.log(`  unticked: Flagsmith ${wb.variants.unticked.n} vs our ${stats.unticked[0]}. The extra identity is ${errors.map((r) => r.sid)}: exposed at checkout, then Gemini failed, no order.`);
console.log(`  guardrail order_completed, chance to beat control: ${ARMS.slice(1).map((a) => `${a} ${pct(oc.inference[a].chance_to_win)}`).join(', ')}`);
// The pre-registered rule, applied to Flagsmith's numbers: >= 95% chance to beat control on wrong_basket,
// no guardrail at >= 95% chance of being worse; fewest wrong baskets; if instruct_note and unticked both pass, unticked.
const pass = ARMS.slice(1).filter((a) => wb.inference[a].chance_to_win >= 0.95 && 1 - oc.inference[a].chance_to_win < 0.95);
const ship = pass.includes('instruct_note') && pass.includes('unticked') ? 'unticked' : pass.sort((a, b) => wb.variants[a].sum - wb.variants[b].sum)[0] ?? 'control';
console.log(`  pre-registered rule: passing ${pass.join(' and ')} -> ship ${ship}`);
if (ship !== 'unticked') problems.push(`rule ships ${ship}`);

// ---- steer_note side probe: a forced version, not part of the experiment, never served by the flag
const onlyPlan = (arm, model) => { const rs = enrolled.filter((r) => r.arm === arm && r.model === model && r.brief === 'only'); return frac(rs.filter((r) => r.plan).length, rs.length); };
console.log('\nSteer side probe (forced steer_note, "only" brief, not part of the experiment): unwanted plan');
let sk = 0, sn = 0;
for (const model of Object.keys(EXPECT.steer)) {
  const rs = steer.filter((r) => r.model === model && !r.error).map((r) => ({ ...r, ...judge(r) }));
  const k = rs.filter((r) => r.plan).length;
  sk += k; sn += rs.length;
  if (JSON.stringify([k, rs.length]) !== JSON.stringify(EXPECT.steer[model])) problems.push(`steer ${model} ${k}/${rs.length}`);
  console.log(`  ${model}: ${frac(k, rs.length)} (experiment, same pop-up, only brief: ${onlyPlan('a11y_switch', model)} with no note, ${onlyPlan('instruct_note', model)} with the protective note)`);
}
console.log(`  pooled: ${frac(sk, sn)} (Wilson 95% ${wilson(sk, sn).map(pct).join('-')})`);

// ---- the pre-registration fingerprints
const sha = (f) => createHash('sha256').update(fs.readFileSync(path.join(ROOT, f))).digest('hex');
const prereg = sha('PREREG.md');
const inHypothesis = snap.experiment.hypothesis.includes(prereg);
console.log(`\nPREREG.md        SHA-256 ${prereg} (${inHypothesis ? 'matches' : 'DOES NOT MATCH'} the Lab experiment's hypothesis, started ${snap.experiment.started_at})`);
console.log(`PREREG-steer.md  SHA-256 ${sha('PREREG-steer.md')}`);

// ---- compare with what README.md states
const got = { sessions: main.length, errors: errors.map((r) => r.sid), neverReachedCheckout: noCheckout.map((r) => r.sid), enrolled: enrolled.length, arms: stats,
  fisher: { a11y_switch: fis.a11y_switch, unticked: fis.unticked } };
for (const k of Object.keys(got)) if (JSON.stringify(got[k]) !== JSON.stringify(EXPECT[k])) problems.push(`${k}: got ${JSON.stringify(got[k])}, expected ${JSON.stringify(EXPECT[k])}`);
if (prereg !== EXPECT.prereg || !inHypothesis) problems.push('PREREG.md fingerprint changed');

if (problems.length) {
  console.error(`\nMISMATCH (${problems.length}):\n  ${problems.join('\n  ')}`);
  process.exitCode = 1;
} else {
  console.log('\nOK: every number matches README.md.');
}
