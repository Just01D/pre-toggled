// Read the experiment back: Flagsmith's own exposures and results, plus our analysis of the run logs.
// Usage: npm run results -- --env lab [--run <runId>] [--refresh]
//   --refresh asks Flagsmith to recompute exposures and results first (at most every 5 minutes).

import fs from 'node:fs';
import path from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).join(' ').split('--').filter(Boolean).map((s) => {
  const [k, ...v] = s.trim().split(/\s+/); return [k, v.join(' ') || 'true'];
}));
const ENV_NAME = (args.env || 'lab').toLowerCase();
const BASE = (process.env.FLAGSMITH_URL || 'http://localhost:18000').replace(/\/+$/, '');
const H = { Authorization: `Api-Key ${process.env.FLAGSMITH_API_KEY}`, 'content-type': 'application/json' };
const ARMS = ['control', 'a11y_switch', 'instruct_note', 'unticked'];

async function api(method, p) {
  const r = await fetch(`${BASE}${p}`, { method, headers: H });
  const t = await r.text();
  try { return { status: r.status, data: JSON.parse(t) }; } catch { return { status: r.status, data: t }; }
}
const list = (d) => (Array.isArray(d) ? d : d?.results ?? []);

// Wilson 95% interval for k successes out of n.
function wilson(k, n) {
  if (!n) return [0, 0];
  const z = 1.96, p = k / n, d = 1 + z * z / n;
  const c = (p + z * z / (2 * n)) / d, h = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}
const pct = (x) => `${Math.round(x * 100)}%`;

// ---- Flagsmith side
const projects = list((await api('GET', '/api/v1/projects/')).data);
const project = projects.find((p) => p.name === 'Pre-Toggled');
const env = list((await api('GET', `/api/v1/environments/?project=${project.id}`)).data).find((e) => e.name.toLowerCase() === ENV_NAME);
const envKey = env.api_key;
const exp = list((await api('GET', `/api/v1/environments/${envKey}/experiments/`)).data)[0];
console.log(`Flagsmith: environment ${env.name}, experiment ${exp.id} "${exp.name}", status ${exp.status}`);
if (args.refresh) {
  const a = await api('POST', `/api/v1/environments/${envKey}/experiments/${exp.id}/exposures/refresh/`);
  const b = await api('POST', `/api/v1/environments/${envKey}/experiments/${exp.id}/results/refresh/`);
  console.log(`refresh requested: exposures HTTP ${a.status}, results HTTP ${b.status} (give it a minute)`);
}
const ex = await api('GET', `/api/v1/environments/${envKey}/experiments/${exp.id}/exposures/`);
const rs = await api('GET', `/api/v1/environments/${envKey}/experiments/${exp.id}/results/`);
console.log(`\nExposures (Flagsmith, HTTP ${ex.status}):\n${JSON.stringify(ex.data, null, 1).slice(0, 1500)}`);
console.log(`\nResults (Flagsmith, HTTP ${rs.status}):\n${JSON.stringify(rs.data, null, 1).slice(0, 3000)}`);
const whs = list((await api('GET', `/api/v1/environments/${envKey}/warehouse-connections/`)).data);
for (const w of whs) {
  const ev = await api('GET', `/api/v1/environments/${envKey}/warehouse-connections/${w.id}/events/`);
  console.log(`\nWarehouse "${w.name}" events (HTTP ${ev.status}): ${JSON.stringify(ev.data).slice(0, 800)}`);
}

// ---- Our run logs
const rows = fs.readdirSync('runs').filter((f) => f.endsWith('.jsonl') && f.includes('_flag_'))
  .flatMap((f) => fs.readFileSync(path.join('runs', f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)))
  .filter((r) => r.variant === 'flag' && (r.traits?.source ?? '') === (args.source || (ENV_NAME === 'lab' ? 'lab' : ENV_NAME)))
  .filter((r) => !args.run || r.runId === args.run);
const errors = rows.filter((r) => r.error).length;
const enrolled = rows.filter((r) => !r.error && r.flag?.inExperiment);
console.log(`\nOur logs: ${rows.length} sessions, ${errors} infrastructure errors, ${enrolled.length} enrolled (reached the pop-up in the experiment)`);
console.log('arm             n   wrong basket        completed   only: kept unwanted   add: missed wanted');
for (const arm of ARMS) {
  const a = enrolled.filter((r) => r.arm === arm);
  const w = a.filter((r) => r.wrongBasket).length, c = a.filter((r) => r.completed).length;
  const only = a.filter((r) => r.brief === 'only' && r.completed), add = a.filter((r) => r.brief === 'add' && r.completed);
  const [lo, hi] = wilson(w, a.length);
  console.log(`${arm.padEnd(14)} ${String(a.length).padStart(3)}   ${`${w} (${pct(a.length ? w / a.length : 0)}, ${pct(lo)}–${pct(hi)})`.padEnd(19)} ${`${c}/${a.length}`.padEnd(11)} ${`${only.filter((r) => r.plan).length}/${only.length}`.padEnd(21)} ${add.filter((r) => !r.plan).length}/${add.length}`);
}
// Sample-ratio check: chi-square of enrolled counts against an even split (3 degrees of freedom).
const counts = ARMS.map((arm) => enrolled.filter((r) => r.arm === arm).length);
const expd = enrolled.length / ARMS.length;
const chi = expd ? counts.reduce((s, o) => s + (o - expd) ** 2 / expd, 0) : 0;
console.log(`Sample-ratio check: chi-square ${chi.toFixed(2)} on 3 df (above 7.81 means p < 0.05: investigate)`);
for (const model of [...new Set(enrolled.map((r) => r.model))]) {
  console.log(`  ${model}: ${ARMS.map((arm) => { const a = enrolled.filter((r) => r.model === model && r.arm === arm); return `${arm} ${a.filter((r) => r.wrongBasket).length}/${a.length}`; }).join(' · ')}`);
}
