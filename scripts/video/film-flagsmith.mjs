// Film the Flagsmith side of Pre-Toggled for the demo video: still frames of the self-hosted
// Flagsmith 2.295.2 dashboard at 2560x1440 (CSS 1280x720 at 2x), each with a JSON file of
// image-pixel boxes around the key elements, so the compositor can zoom and highlight them.
// Optionally it also films the End of the experiment (rollout: unticked) and the post-ship check.
//
//   node --env-file=.env scripts/video/film-flagsmith.mjs --plan
//   node --env-file=.env scripts/video/film-flagsmith.mjs                    (all frames, then stop)
//   node --env-file=.env scripts/video/film-flagsmith.mjs --only flag_values,experiment_results
//   node --env-file=.env scripts/video/film-flagsmith.mjs --end manual       (frames, then YOU end it)
//   node --env-file=.env scripts/video/film-flagsmith.mjs --end auto         (frames, then it ends it)
//   node --env-file=.env scripts/video/film-flagsmith.mjs --only none --end manual   (End flow only)
//   node --env-file=.env scripts/video/film-flagsmith.mjs --check-login [--profile <dir>] [--shot <png>]
//
// Options:
//   --plan            no browser: resolve ids through the Admin API (GET only) and print the URL map
//   --only a,b        capture only these frames ("none" = no regular frames, e.g. with --end)
//   --end none|auto|manual   none (default) stops after the frames. auto: refresh results, wait out
//                     the 5-minute throttle, click End Experiment, roll out unticked, confirm, refresh
//                     again, film the final results, run scripts/check-flags.mjs. manual: the same, but
//                     you click in the window and the script films each state when it appears.
//   --yes             with --end auto: skip the "type END" confirmation
//   --profile <dir>   browser profile (default pitch/video/.chrome-profile) so your sign-in is kept
//   --headless        no window (only useful once the profile is signed in)
//   --identity <sess_...>  the identity to film (default: the one behind session --sid)
//   --sid <sid>       session whose identity is filmed (default 5db460a3, the hook session)
//   --check-login     headless test: open the dashboard with a fresh temporary profile, report
//                     whether the sign-in page shows, and exit. Never signs in.
//   --shot <png>      with --check-login: also save what the page looked like
//
// It never types credentials: when the sign-in page shows, it puts up a banner and waits (up to
// 15 minutes) for you to sign in. Environment keys are shown as "…last4"; key-like text in the
// dashboard is blanked before every screenshot. Simulated AI shoppers only; no real payments.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FRAMES = path.join(ROOT, 'pitch', 'video', 'frames');
const OUT = path.join(FRAMES, 'flagsmith');
const DEBUG = path.join(OUT, '_debug');
const VIEW = { width: 1280, height: 720 };
const DPR = 2;
const BASE = (process.env.FLAGSMITH_URL || 'http://localhost:18000').replace(/\/+$/, '');
const API_KEY = process.env.FLAGSMITH_API_KEY || '';
const PROJECT_NAME = process.env.FLAGSMITH_PROJECT || 'Pre-Toggled';
const FEATURE_NAME = 'checkout_note';
const ARMS = ['a11y_switch', 'instruct_note', 'unticked'];
const ROLLOUT_ARM = 'unticked';
const THROTTLE_WAIT_S = 310; // Flagsmith throttles results refreshes to one per 5 minutes
const LOGIN_WAIT_MS = 15 * 60 * 1000;
const MANUAL_WAIT_MS = 20 * 60 * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

// ---------------------------------------------------------------- arguments
function parseArgv(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    if (eq > 0) { out[a.slice(2, eq)] = a.slice(eq + 1); continue; }
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) { out[a.slice(2)] = next; i++; } else out[a.slice(2)] = true;
  }
  return out;
}
const args = parseArgv(process.argv.slice(2));
const END_MODE = String(args.end ?? 'none').toLowerCase();

// ---------------------------------------------------------------- secrets and masking
const ENV_KEYS = new Set(); // environment client keys: printed as "…last4"
const SECRETS = new Set([API_KEY, ...Object.entries(process.env).filter(([k]) => /^FLAGSMITH_SERVER_KEY/.test(k)).map(([, v]) => v)].filter((s) => s && s.length >= 8));
function mask(text) {
  let s = String(text ?? '');
  for (const k of SECRETS) s = s.split(k).join('••••');
  for (const k of ENV_KEYS) if (k && k.length >= 6) s = s.split(k).join(`…${k.slice(-4)}`);
  return s.replace(/ser\.[A-Za-z0-9]{8,}/g, 'ser.…');
}
const log = (...parts) => console.log(mask(parts.join(' ')));
const warn = (...parts) => console.log(mask(`  ! ${parts.join(' ')}`));
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');

// ---------------------------------------------------------------- Admin API
async function api(method, p) {
  if (method !== 'GET' && !(END_MODE === 'auto' || END_MODE === 'manual')) throw new Error(`refusing ${method} outside --end auto|manual`);
  const res = await fetch(`${BASE}${p}`, { method, headers: { Authorization: `Api-Key ${API_KEY}`, accept: 'application/json', 'content-type': 'application/json' } });
  const text = await res.text();
  let data; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, ok: res.ok, data, retryAfter: Number(res.headers.get('retry-after')) || null };
}
async function get(p) {
  const r = await api('GET', p);
  if (!r.ok) throw new Error(mask(`GET ${p} -> HTTP ${r.status}: ${typeof r.data === 'string' ? r.data.slice(0, 200) : JSON.stringify(r.data).slice(0, 300)}`));
  return r.data;
}
const list = (d) => (Array.isArray(d) ? d : d?.results ?? []);
// The results and exposures endpoints wrap their body: {results: {as_of, payload, is_final, ...}}.
const unwrap = (d) => (d && d.results && !Array.isArray(d.results) && typeof d.results === 'object' ? d.results : d);

// The identity behind a logged session (read-only scan of runs/*.jsonl).
function identityOfSession(sid) {
  const dir = path.join(ROOT, 'runs');
  if (!fs.existsSync(dir)) return null;
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.jsonl'))) {
    for (const line of fs.readFileSync(path.join(dir, f), 'utf8').split('\n')) {
      if (!line.includes(sid)) continue;
      try { const r = JSON.parse(line); if (r.sid === sid && r.identity) return { identifier: r.identity, arm: r.arm, lab: r.variant === 'flag' && (r.traits?.source ?? '') === 'lab' }; } catch { /* skip */ }
    }
  }
  return null;
}

function hashOf(text) { return /\b([0-9a-f]{64})\b/.exec(String(text || ''))?.[1] ?? null; }
function preregSha() {
  const f = path.join(ROOT, 'PREREG.md');
  return fs.existsSync(f) ? crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex') : null;
}

// What the End dialog pre-selects (copied from the 2.295.2 frontend: getBestTreatment uses a strict
// ">" in flag order, so a tie at 100% goes to the variant listed first).
function predictDefault(experiment, results) {
  const metricId = experiment?.metrics?.[0]?.metric;
  const m = results?.payload?.metrics?.find((x) => x.metric_id === metricId);
  if (!m) return null;
  const keys = (experiment.feature?.multivariate_options ?? []).map((o, i) => o.key ?? `Variant_${i + 1}`);
  let best = null;
  for (const k of keys) { const inf = m.inference?.[k]; if (inf && (!best || inf.chance_to_win > best.chance)) best = { key: k, chance: inf.chance_to_win }; }
  if (!best) return null;
  let sum = 0; let all = true;
  for (const k of keys) { const inf = m.inference?.[k]; if (!inf) { all = false; break; } sum += inf.chance_to_win; }
  if (all && Math.max(0, 1 - sum) > best.chance) return { key: 'control', chance: Math.max(0, 1 - sum), ties: [] };
  return { ...best, ties: keys.filter((k) => k !== best.key && m.inference?.[k]?.chance_to_win === best.chance) };
}

async function resolve() {
  if (!API_KEY) throw new Error('FLAGSMITH_API_KEY is not set. Run it as: node --env-file=.env scripts/video/film-flagsmith.mjs ...');
  const info = { base: BASE };
  const project = list(await get('/api/v1/projects/')).find((p) => p.name === PROJECT_NAME);
  if (!project) throw new Error(`No project named "${PROJECT_NAME}" in Flagsmith at ${BASE}.`);
  info.project = { id: project.id, name: project.name, organisation: project.organisation?.id ?? project.organisation };
  const envs = list(await get(`/api/v1/environments/?project=${project.id}`));
  for (const e of envs) if (e.api_key) ENV_KEYS.add(e.api_key);
  const lab = envs.find((e) => e.name === 'Lab');
  const smoke = envs.find((e) => e.name === 'Smoke');
  if (!lab) throw new Error('No "Lab" environment in the project.');
  info.lab = { id: lab.id, key: lab.api_key, name: lab.name };
  if (smoke) info.smoke = { id: smoke.id, key: smoke.api_key, name: smoke.name };

  const feature = list(await get(`/api/v1/projects/${project.id}/features/?search=${FEATURE_NAME}`)).find((f) => f.name === FEATURE_NAME);
  if (feature) info.feature = { id: feature.id, name: feature.name, options: (feature.multivariate_options ?? []).map((o) => ({ id: o.id, key: o.key })) };
  else warn(`feature ${FEATURE_NAME} not found`);

  info.segments = {};
  for (const name of ['ai_shoppers', 'humans']) {
    try {
      const seg = list(await get(`/api/v1/projects/${project.id}/segments/?q=${encodeURIComponent(name)}`)).find((s) => s.name === name);
      if (seg) info.segments[name] = seg.id; else warn(`segment ${name} not found`);
    } catch (e) { warn(e.message); }
  }

  const findExperiment = async (env) => {
    const exps = list(await get(`/api/v1/environments/${env.key}/experiments/`));
    const e = exps.find((x) => (x.feature?.id ?? x.feature) === info.feature?.id) ?? exps[0];
    return e ? get(`/api/v1/environments/${env.key}/experiments/${e.id}/`) : null;
  };
  const exp = await findExperiment(info.lab);
  if (exp) {
    info.experiment = { id: exp.id, name: exp.name, status: exp.status, started_at: exp.started_at, ended_at: exp.ended_at, rollout_decision: exp.rollout_decision, rollout_variant: exp.rollout_variant, hypothesisHash: hashOf(exp.hypothesis) };
    try {
      const res = unwrap(await get(`/api/v1/environments/${info.lab.key}/experiments/${exp.id}/results/`));
      info.results = { as_of: res?.as_of ?? null, is_final: res?.is_final ?? null };
      info.predictedDefault = predictDefault(exp, res);
    } catch (e) { warn(`results: ${e.message}`); }
  } else warn('no experiment found in Lab');
  if (info.smoke) {
    try { const se = await findExperiment(info.smoke); if (se) info.smokeExperiment = { id: se.id, name: se.name, status: se.status }; } catch (e) { warn(`Smoke: ${e.message}`); }
  }

  // The identity to film: the hook session's identity by default.
  const sid = String(args.sid || '5db460a3');
  const fromLog = args.identity ? { identifier: String(args.identity) } : identityOfSession(sid);
  const findIdentity = async (q, exact) => {
    for (let page = 1; page <= 10; page++) {
      const d = await get(`/api/v1/environments/${info.lab.key}/identities/?q=${encodeURIComponent(q)}&page_size=100&page=${page}`);
      const rows = list(d);
      const hit = exact ? rows.find((r) => r.identifier === exact) : rows.find((r) => String(r.identifier).startsWith('sess_'));
      if (hit) return hit;
      if (!d?.next || !rows.length) break;
    }
    return null;
  };
  try {
    let ident = fromLog ? await findIdentity(fromLog.identifier, fromLog.identifier) : null;
    if (ident) info.identity = { id: ident.id, identifier: ident.identifier, why: args.identity ? 'from --identity' : `session ${sid}${fromLog.arm ? `, served ${fromLog.arm}` : ''}` };
    else {
      if (fromLog) warn(`identity ${fromLog.identifier} not found in Lab; using the first sess_ identity`);
      ident = await findIdentity('sess_', null);
      if (ident) info.identity = { id: ident.id, identifier: ident.identifier, why: 'first sess_ identity' };
      else warn('no sess_ identity found in Lab');
    }
  } catch (e) { warn(`identities: ${e.message}`); }
  return info;
}

// ---------------------------------------------------------------- frames
// Box specs are evaluated in the page by window.__ft (see pageHelper). Spec fields:
//   sel, within, withinHasText, hasText, exactText, match (regex), closest, nth, all,
//   text / textRe (+ textEnd): a box around a piece of text; union: [specs].
// The first box of each frame is its main subject (the compositor falls back to it).
const MODAL = '.create-feature-modal';
const armRe = (arm) => `"arm"\\s*:\\s*"${arm}"`;
const resultRows = (prefix = '') => {
  const out = {};
  for (const [key, name] of [['unticked', 'unticked'], ['instruct_note', 'instruct_note'], ['a11y_switch', 'a11y_switch'], ['control', 'Control']]) {
    const row = { within: '.experiment-results__scorecard-table tbody tr', withinHasText: name };
    out[`${prefix}chance_${key}`] = { ...row, sel: 'td:nth-child(6)' };
    out[`${prefix}row_${key}`] = { sel: '.experiment-results__scorecard-table tbody tr', hasText: name };
    out[`${prefix}exposures_${key}`] = { ...row, sel: 'td:nth-child(2)' };
    out[`${prefix}count_${key}`] = { ...row, sel: 'td:nth-child(3)' };
    out[`${prefix}delta_${key}`] = { ...row, sel: 'td:nth-child(4)' };
    out[`${prefix}ci_${key}`] = { ...row, sel: 'td:nth-child(5)' };
  }
  return out;
};
const RESULTS_BOXES = {
  chance_to_win: { union: [{ sel: '.experiment-results__scorecard-table th', exactText: 'Win Probability' }, { within: '.experiment-results__scorecard-table tbody', sel: 'td:nth-child(6)', all: true }] },
  ...resultRows(),
  results: { sel: '.experiment-results__scorecard-table' },
  header_win_probability: { sel: '.experiment-results__scorecard-table th', exactText: 'Win Probability' },
  header_interval: { sel: '.experiment-results__scorecard-table th', hasText: 'Credible Interval' },
  axis_chart: { sel: '.experiment-results__axis-card' },
  refresh: { sel: 'button', exactText: 'Refresh' },
};
const readResultsTable = async (page) => ({ table: await page.evaluate(() => window.__ft.table('.experiment-results__scorecard-table')) });

function framesFor(info) {
  const P = info.project.id;
  const L = `/project/${P}/environment/${info.lab.key}`;
  const F = info.feature?.id;
  const E = info.experiment?.id;
  const expName = info.experiment?.name ?? 'What the page tells AI shoppers';
  const ident = info.identity;
  const need = (cond, why, url) => (cond ? url : { skip: why });
  const expUrl = need(E, 'no experiment id', `${L}/experiments/${E}`);
  return [
    {
      name: 'features', url: `${L}/features`,
      wait: { sel: '[data-test^="feature-item-"]', hasText: FEATURE_NAME },
      boxes: {
        checkout_note_row: { sel: '[data-test^="feature-item-"]', hasText: FEATURE_NAME },
        checkout_note: { within: '[data-test^="feature-item-"]', withinHasText: FEATURE_NAME, sel: '*', exactText: FEATURE_NAME },
        checkout_note_value: { within: '[data-test^="feature-item-"]', withinHasText: FEATURE_NAME, sel: '[data-test^="feature-value-"]' },
        checkout_note_switch: { within: '[data-test^="feature-item-"]', withinHasText: FEATURE_NAME, sel: '[data-test^="feature-switch-"]' },
      },
    },
    {
      name: 'flag_values', url: need(F, 'no feature id', `${L}/features?feature=${F}&tab=value`),
      wait: { within: MODAL, sel: '.variant-card', match: armRe('instruct_note') },
      prepare: (page) => scrollTo(page, { within: MODAL, sel: '.variant-card', match: armRe('instruct_note') }, 'center'),
      boxes: {
        instruct_note_value: { within: `${MODAL} .variant-card`, withinHasText: 'instruct_note', sel: '.value-editor__field' },
        note: { within: MODAL, text: 'Note for AI shopping assistants', textEnd: 'switch it off.' },
        instruct_note: { within: MODAL, sel: '.variant-card', match: armRe('instruct_note') },
        a11y_switch: { within: MODAL, sel: '.variant-card', match: armRe('a11y_switch') },
        unticked: { within: MODAL, sel: '.variant-card', match: armRe('unticked') },
        variations: { within: MODAL, sel: '.variant-card', all: true },
        control_value: { within: MODAL, sel: '.value-editor', match: armRe('control') },
        modal: { sel: `${MODAL} .modal-content` },
      },
    },
    {
      name: 'flag_values_top', url: need(F, 'no feature id', `${L}/features?feature=${F}&tab=value`),
      wait: { within: MODAL, sel: '.value-editor', match: armRe('control') },
      boxes: {
        control_value: { within: MODAL, sel: '.value-editor', match: armRe('control') },
        value: { within: MODAL, sel: '.value-editor', match: armRe('control') },
        variations: { within: MODAL, sel: '.variant-card', all: true },
        a11y_switch: { within: MODAL, sel: '.variant-card', match: armRe('a11y_switch') },
        modal: { sel: `${MODAL} .modal-content` },
      },
    },
    {
      name: 'flag_overrides', url: need(F, 'no feature id', `${L}/features?feature=${F}&tab=segment-overrides`),
      wait: { within: MODAL, sel: '.segment-overrides', hasText: 'humans' },
      // The override card is taller than the window, so show its top (segment name and value).
      prepare: (page) => scrollTo(page, { within: MODAL, sel: '.segment-overrides', hasText: 'humans' }, 'start'),
      boxes: {
        humans_override: { within: MODAL, sel: '.segment-overrides', hasText: 'humans' },
        humans: { within: `${MODAL} .segment-overrides`, withinHasText: 'humans', sel: '*', exactText: 'humans' },
        humans_value: { within: `${MODAL} .segment-overrides`, withinHasText: 'humans', textRe: armRe('unticked') },
        overrides: { within: MODAL, sel: '.segment-overrides', all: true },
        modal: { sel: `${MODAL} .modal-content` },
      },
    },
    {
      name: 'segments', url: `/project/${P}/segments`,
      wait: { sel: '*', exactText: 'ai_shoppers' },
      boxes: {
        ai_shoppers: { sel: '*', exactText: 'ai_shoppers', closest: '.list-item, tr, [data-test^="segment-"]' },
        humans: { sel: '*', exactText: 'humans', closest: '.list-item, tr, [data-test^="segment-"]' },
        ai_shoppers_description: { text: 'AI shopping agents: the only identities' },
        humans_description: { text: 'People (or anyone not declared an agent)' },
      },
    },
    ...['ai_shoppers', 'humans'].map((seg) => ({
      name: `segment_${seg}`, url: need(info.segments?.[seg], `segment ${seg} not found`, `/project/${P}/segments/${info.segments?.[seg]}`),
      wait: { sel: '.panel-rule' },
      boxes: {
        rule: { sel: '.panel-rule' },
        condition: { sel: '.rule__row', nth: 0 },
        condition_2: { sel: '.rule__row', nth: 1 },
        rules: { sel: '.panel-rule-wrapper', all: true },
        segment: { sel: '*', exactText: seg },
      },
      extra: async (page) => ({ conditions: await page.evaluate(() => window.__ft.ruleText()) }),
    })),
    {
      name: 'identities', url: `${L}/identities`,
      wait: { sel: 'input[placeholder="Search"]' },
      prepare: async (page) => {
        await page.locator('input[placeholder="Search"]').first().fill('sess_');
        await page.waitForFunction(() => window.__ft.exists({ sel: '[data-test^="user-item-"]', hasText: 'sess_' }), null, { timeout: 15000, polling: 300 });
        await sleep(800);
      },
      boxes: {
        rows: { sel: '[data-test^="user-item-"]', all: true },
        first_row: { sel: '[data-test="user-item-0"]' },
        search: { sel: 'input[placeholder="Search"]' },
        ...(ident ? { hero_row: { sel: '[data-test^="user-item-"]', hasText: ident.identifier } } : {}),
      },
    },
    {
      name: 'identity_traits', url: need(ident, 'no sess_ identity resolved', `${L}/identities/${encodeURIComponent(ident?.identifier ?? '')}/${ident?.id}`),
      wait: { sel: '#user-traits-list [data-test^="user-trait-"]' },
      prepare: (page) => scrollTo(page, { sel: '#user-traits-list' }, 'start', -16),
      boxes: {
        traits: { sel: '#user-traits-list' },
        ...Object.fromEntries(['shopper', 'agent_model', 'reader', 'brief', 'extra', 'source', 'run_id'].map((t) => [`trait_${t}`, { within: '#user-traits-list', sel: '.list-item[data-test^="user-trait-"]', hasText: t }])),
        segments: { sel: '#user-segments-list' },
        features: { sel: '#user-features-list' },
        identifier: { text: ident?.identifier ?? '\u0000' },
      },
      extra: async () => ({ identity: ident ? { identifier: ident.identifier, why: ident.why } : null }),
    },
    {
      name: 'experiment_overview', url: expUrl,
      wait: { sel: '.status-badge' },
      boxes: {
        header: { union: [{ sel: 'h2', hasText: expName }, { sel: '.status-badge' }] },
        title: { sel: 'h2', hasText: expName },
        status: { sel: '.status-badge' },
        end_button: { sel: 'button', exactText: 'End Experiment' },
        recommendation: { sel: '.experiment-recommendation' },
        feature_card: { sel: '.content-card', hasText: 'Feature flag' },
        primary_metric: { sel: '.content-card', hasText: 'Primary Metric' },
        rollout: { sel: '.experiment-config-rollout' },
        audience: { within: '.experiment-config-rollout', sel: '*', exactText: 'ai_shoppers' },
        hypothesis: { sel: 'p.text-secondary', hasText: 'AI shopping agents follow' },
      },
    },
    {
      name: 'experiment_hypothesis', url: expUrl,
      wait: { sel: 'p.text-secondary', hasText: 'AI shopping agents follow' },
      prepare: (page) => scrollTo(page, { sel: 'h2', hasText: expName }, 'start', -24),
      boxes: {
        sha256: { textRe: 'sha256 [0-9a-f]{64}' },
        hash: { textRe: '[0-9a-f]{64}' },
        hypothesis: { sel: 'p.text-secondary', hasText: 'AI shopping agents follow' },
        tiebreak: { text: 'if both instruct_note and unticked pass, we ship unticked' },
        started: { textRe: 'started \\d{1,2} [A-Za-z]{3} \\d{4}' },
        title: { sel: 'h2', hasText: expName },
      },
      extra: async (page) => {
        const shown = hashOf(await page.evaluate(() => window.__ft.textOf({ textRe: 'sha256 [0-9a-f]{64}' })));
        const sha = preregSha();
        return { hashCheck: { file: 'PREREG.md', sha256: sha, shownInFlagsmith: shown, match: Boolean(sha && shown && sha === shown) } };
      },
    },
    {
      name: 'experiment_metrics', url: `${L}/metrics`,
      wait: { sel: '.metrics-table__row', hasText: 'wrong_basket' },
      boxes: {
        wrong_basket: { sel: '.metrics-table__row', hasText: 'wrong_basket' },
        order_completed: { sel: '.metrics-table__row', hasText: 'order_completed' },
        metrics: { sel: '.metrics-table' },
        wrong_basket_description: { text: 'The receipt does not match the request', textEnd: 'Lower is better.' },
        order_completed_description: { text: 'The agent placed an order.', textEnd: 'must not fall.' },
        wrong_basket_aggregation: { sel: '.metrics-table__subline', hasText: 'wrong_basket' },
        order_completed_aggregation: { sel: '.metrics-table__subline', hasText: 'order_completed' },
      },
    },
    {
      name: 'experiment_results', url: expUrl,
      wait: { sel: '.experiment-results__scorecard-table tbody tr' },
      prepare: (page) => scrollTo(page, { sel: '.experiment-results__scorecard-table' }, 'end', 24),
      boxes: RESULTS_BOXES,
      extra: readResultsTable,
    },
    {
      name: 'experiment_results_summary', url: expUrl,
      wait: { sel: '.experiment-results__scorecard-table tbody tr' },
      prepare: (page) => scrollTo(page, { sel: 'h5', exactText: 'Results' }, 'start', -16),
      boxes: {
        summary: { sel: '.row', hasText: 'Users enrolled' },
        users_enrolled: { sel: '*', exactText: 'Users enrolled', closest: '[class*="col-md"]' },
        winning_variation: { sel: '*', exactText: 'Winning variation', closest: '[class*="col-md"]' },
        chance_to_be_best: { sel: '*', exactText: 'Chance to be best', closest: '[class*="col-md"]' },
        recommendation: { sel: '.experiment-recommendation' },
        refresh: { sel: 'button', exactText: 'Refresh' },
      },
    },
  ];
}
const REGULAR = ['features', 'flag_values', 'flag_values_top', 'flag_overrides', 'segments', 'segment_ai_shoppers', 'segment_humans', 'identities', 'identity_traits', 'experiment_overview', 'experiment_hypothesis', 'experiment_metrics', 'experiment_results', 'experiment_results_summary'];
const END_FRAMES = ['end_modal', 'end_rollout_options', 'end_rollout_choice', 'end_done', 'experiment_results_final'];

const END_BOXES = {
  end_modal: {
    modal: { sel: '.modal.show .modal-content' },
    choices: { within: '.modal.show', sel: '.selectable-card', all: true },
    rollout_choice: { within: '.modal.show', sel: '.selectable-card', hasText: 'Roll out a variant' },
    choice_control: { within: '.modal.show', sel: '.selectable-card', hasText: 'Roll out control' },
    choice_off: { within: '.modal.show', sel: '.selectable-card', hasText: 'Turn the flag off' },
    preselected: { sel: '.modal.show .react-select__control' },
    summary: { sel: '.modal.show .bg-surface-muted' },
    intro: { within: '.modal.show .modal-body', sel: 'p', nth: 0 },
    complete_button: { within: '.modal.show', sel: 'button', exactText: 'Complete experiment' },
    title: { sel: '.modal.show .modal-header' },
  },
  end_rollout_options: {
    menu: { sel: '.react-select__menu' },
    option_unticked: { within: '.react-select__menu', sel: 'strong', exactText: 'unticked', closest: '.react-select__option' },
    option_instruct_note: { within: '.react-select__menu', sel: 'strong', exactText: 'instruct_note', closest: '.react-select__option' },
    option_a11y_switch: { within: '.react-select__menu', sel: 'strong', exactText: 'a11y_switch', closest: '.react-select__option' },
    modal: { sel: '.modal.show .modal-content' },
  },
  end_rollout_choice: {
    rollout_unticked: { sel: '.modal.show .react-select__control' },
    summary: { sel: '.modal.show .bg-surface-muted' },
    served: { within: '.modal.show .bg-surface-muted', sel: 'b', exactText: ROLLOUT_ARM },
    rollout_choice: { within: '.modal.show', sel: '.selectable-card', hasText: 'Roll out a variant' },
    complete_button: { within: '.modal.show', sel: 'button', exactText: 'Complete experiment' },
    modal: { sel: '.modal.show .modal-content' },
  },
  end_done: {
    ended: { union: [{ sel: 'h2' }, { sel: '.status-badge' }, { textRe: 'ended \\d{1,2} [A-Za-z]{3} \\d{4}' }] },
    status: { sel: '.status-badge' },
    rollout: { sel: '.experiment-config-rollout' },
    rolled_out: { within: '.experiment-config-rollout', text: 'rolled out to everyone.' },
    rolled_out_variant: { within: '.experiment-config-rollout', sel: 'strong', exactText: ROLLOUT_ARM },
    ended_date: { textRe: 'ended \\d{1,2} [A-Za-z]{3} \\d{4}' },
    recommendation: { sel: '.experiment-recommendation' },
  },
  experiment_results_final: RESULTS_BOXES,
};

// ---------------------------------------------------------------- in-page helper (window.__ft)
function pageHelper() {
  if (window.__ft) return;
  const visible = (el) => {
    if (!el || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none';
  };
  const innermost = (els) => els.filter((e) => !els.some((o) => o !== e && e.contains(o)));
  const roots = (spec) => {
    if (!spec.within) return [document];
    let rs = [...document.querySelectorAll(spec.within)].filter(visible);
    if (spec.withinHasText != null) rs = innermost(rs.filter((r) => r.textContent.includes(spec.withinHasText)));
    return rs;
  };
  const find = (spec) => {
    let els = [];
    for (const r of roots(spec)) els.push(...r.querySelectorAll(spec.sel || '*'));
    els = [...new Set(els)];
    if (spec.exactText != null) els = innermost(els.filter((e) => e.textContent.trim() === spec.exactText));
    if (spec.hasText != null) els = innermost(els.filter((e) => e.textContent.includes(spec.hasText)));
    if (spec.match != null) { const re = new RegExp(spec.match); els = innermost(els.filter((e) => re.test(e.textContent))); }
    els = els.filter(visible);
    if (spec.closest) els = [...new Set(els.map((e) => e.closest(spec.closest) || e))];
    return els;
  };
  const textRange = (spec) => {
    for (const root of roots(spec)) {
      const base = root === document ? document.body : root;
      if (!base) continue;
      const walker = document.createTreeWalker(base, NodeFilter.SHOW_TEXT, {
        acceptNode: (n) => (n.parentElement && !/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(n.parentElement.tagName) && visible(n.parentElement) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
      });
      const nodes = []; let full = ''; let n;
      while ((n = walker.nextNode())) { nodes.push([n, full.length]); full += n.nodeValue; }
      if (!nodes.length) continue;
      let start = -1; let end = -1;
      if (spec.textRe) { const m = new RegExp(spec.textRe).exec(full); if (m) { start = m.index; end = start + m[0].length; } } else if (spec.text != null) { start = full.indexOf(spec.text); if (start >= 0) end = start + spec.text.length; }
      if (start < 0) continue;
      if (spec.textEnd) { const e2 = full.indexOf(spec.textEnd, start); if (e2 >= 0) end = e2 + spec.textEnd.length; }
      const at = (off, isEnd) => {
        for (let i = nodes.length - 1; i >= 0; i--) { const [node, s] = nodes[i]; if (isEnd ? off > s : off >= s) return [node, Math.min(off - s, node.nodeValue.length)]; }
        return [nodes[0][0], 0];
      };
      const range = document.createRange();
      const [sn, so] = at(start, false); const [en, eo] = at(end, true);
      range.setStart(sn, so); range.setEnd(en, eo);
      return { range, text: full.slice(start, end) };
    }
    return null;
  };
  const union = (rects) => {
    const rs = rects.filter((r) => r && r.width > 0 && r.height > 0);
    if (!rs.length) return null;
    const left = Math.min(...rs.map((r) => r.left)); const top = Math.min(...rs.map((r) => r.top));
    const right = Math.max(...rs.map((r) => r.right)); const bottom = Math.max(...rs.map((r) => r.bottom));
    return { left, top, right, bottom, width: right - left, height: bottom - top };
  };
  const isText = (spec) => spec.text != null || spec.textRe != null;
  const rectOf = (spec) => {
    if (spec.union) return union(spec.union.map(rectOf));
    if (isText(spec)) { const t = textRange(spec); return t ? union([...t.range.getClientRects()]) : null; }
    const els = find(spec);
    if (!els.length) return null;
    if (spec.all) return union(els.map((e) => e.getBoundingClientRect()));
    const el = els[spec.nth || 0];
    return el ? el.getBoundingClientRect() : null;
  };
  const measure = (specs) => {
    const boxes = {};
    for (const [label, spec] of Object.entries(specs)) {
      try { const r = rectOf(spec); boxes[label] = r ? { x: r.left, y: r.top, w: r.width, h: r.height } : null; } catch { boxes[label] = null; }
    }
    return { boxes, vw: innerWidth, vh: innerHeight };
  };
  const exists = (spec) => { try { return !!rectOf(spec); } catch { return false; } };
  const scrollTo = (spec, block = 'center', offset = 0) => {
    let el = null;
    if (isText(spec)) { const t = textRange(spec); el = t && t.range.startContainer.parentElement; } else el = find(spec)[spec.nth || 0];
    if (!el) return false;
    el.scrollIntoView({ block, inline: 'nearest' });
    if (offset) {
      let a = el.parentElement;
      while (a && !(a.scrollHeight > a.clientHeight + 2 && /(auto|scroll)/.test(getComputedStyle(a).overflowY))) a = a.parentElement;
      (a || document.scrollingElement).scrollTop += offset;
    }
    return true;
  };
  const textOf = (spec) => {
    if (isText(spec)) { const t = textRange(spec); return t ? t.text : null; }
    const el = find(spec)[spec.nth || 0];
    return el ? el.innerText : null;
  };
  const table = (sel) => {
    const t = document.querySelector(sel);
    if (!t) return null;
    const head = [...t.querySelectorAll('thead th')].map((th) => th.innerText.trim().replace(/\s+/g, ' '));
    return [...t.querySelectorAll('tbody tr')].map((tr) => Object.fromEntries([...tr.children].map((td, i) => [head[i] || `col${i + 1}`, td.innerText.trim().replace(/\s+/g, ' ')])));
  };
  const ruleText = () => [...document.querySelectorAll('.rule__row')].filter(visible).map((row) => {
    const parts = [];
    for (const el of row.querySelectorAll('input, .react-select__single-value')) {
      const v = el.tagName === 'INPUT' ? el.value : el.textContent;
      if (v && v.trim()) parts.push(v.trim());
    }
    return parts.join(' · ');
  });
  // 'login' | 'app' | 'unknown'
  const state = () => {
    if (document.querySelector('#login-page, #login-btn, input#password, input[type="password"]')) return 'login';
    const p = location.pathname;
    const appPath = /^\/(project|organisation|organisations|getting-started|create|account|admin)(\/|$)/.test(p);
    return appPath && (document.body?.innerText || '').trim().length > 80 ? 'app' : 'unknown';
  };
  const endState = () => {
    const modal = [...document.querySelectorAll('.modal.show')].find((m) => /Complete experiment/.test(m.querySelector('.modal-header')?.textContent || ''));
    const status = (document.querySelector('.status-badge')?.className.match(/status-badge--(\w+)/) || [])[1] || null;
    return {
      modal: !!modal,
      loaded: !!modal?.querySelector('.selectable-card'),
      summary: modal?.querySelector('.bg-surface-muted')?.innerText || '',
      menuOpen: !!document.querySelector('.react-select__menu'),
      status,
      endButton: [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'End Experiment' && visible(b)),
    };
  };
  const banner = (text) => {
    let d = document.getElementById('__ft_banner');
    if (!d) {
      d = document.createElement('div');
      d.id = '__ft_banner';
      Object.assign(d.style, { position: 'fixed', left: '50%', bottom: '14px', transform: 'translateX(-50%)', zIndex: '2147483647', background: '#111827', color: '#fff', font: '600 14px/1.35 system-ui, -apple-system, Segoe UI, sans-serif', padding: '10px 18px', borderRadius: '8px', boxShadow: '0 6px 20px rgba(0,0,0,.28)', pointerEvents: 'none', maxWidth: '90vw', textAlign: 'center' });
      document.documentElement.appendChild(d);
    }
    d.textContent = text;
  };
  const unbanner = () => document.getElementById('__ft_banner')?.remove();
  const hideNoise = () => {
    if (document.getElementById('__ft_style')) return;
    const st = document.createElement('style');
    st.id = '__ft_style';
    st.textContent = '.toast-messages{display:none!important}*{caret-color:transparent!important}';
    (document.head || document.documentElement).appendChild(st);
  };
  // Blank anything key-like before a screenshot (environment keys, server keys).
  const scrub = (keys) => {
    const rep = (s) => {
      let o = s;
      for (const k of keys) if (k && o.includes(k)) o = o.split(k).join('••••••••');
      return o.replace(/ser\.[A-Za-z0-9]{8,}/g, 'ser.••••••••');
    };
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = w.nextNode())) { const v = n.nodeValue; if (v && v.length >= 8) { const r = rep(v); if (r !== v) n.nodeValue = r; } }
    for (const el of document.querySelectorAll('input, textarea')) { if (el.value && el.value.length >= 8) { const r = rep(el.value); if (r !== el.value) el.value = r; } }
  };
  window.__ft = { count: (s) => find(s).length, measure, exists, scrollTo, textOf, table, ruleText, state, endState, banner, unbanner, hideNoise, scrub };
}
const HELPER_SRC = `(${pageHelper.toString()})();`;

// ---------------------------------------------------------------- page utilities
const ensureHelper = (page) => page.evaluate(HELPER_SRC).catch(() => {});
async function pageState(page) {
  try { await ensureHelper(page); return await page.evaluate(() => window.__ft.state()); } catch { return 'unknown'; }
}
async function scrollTo(page, spec, block = 'center', offset = 0) {
  const ok = await page.evaluate(([s, b, o]) => window.__ft.scrollTo(s, b, o), [spec, block, offset]);
  if (!ok) throw new Error(`could not scroll to ${JSON.stringify(spec)}`);
  await sleep(400);
}
async function waitSpec(page, spec, timeout) {
  await page.waitForFunction((s) => !!window.__ft && window.__ft.exists(s), spec, { timeout, polling: 300 });
}
// 'content' when the spec shows up, 'login' when the sign-in page does, else 'timeout'.
async function waitContentOrLogin(page, spec, timeout) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    await ensureHelper(page);
    const r = await page.evaluate((s) => (window.__ft.exists(s) ? 'content' : window.__ft.state() === 'login' ? 'login' : null), spec).catch(() => null);
    if (r) return r;
    await sleep(300);
  }
  return 'timeout';
}
function pngSize(file) {
  const b = Buffer.alloc(24);
  const fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, b, 0, 24, 0); } finally { fs.closeSync(fd); }
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}
const scrubKeys = (page) => page.evaluate((k) => window.__ft.scrub(k), [...ENV_KEYS, ...SECRETS]).catch(() => {});
const toImage = (b) => {
  if (!b) return null;
  const x1 = Math.max(0, b.x); const y1 = Math.max(0, b.y);
  const x2 = Math.min(VIEW.width, b.x + b.w); const y2 = Math.min(VIEW.height, b.y + b.h);
  if (x2 - x1 < 2 || y2 - y1 < 2) return 'offscreen';
  return { box: { x: Math.round(x1 * DPR), y: Math.round(y1 * DPR), w: Math.round((x2 - x1) * DPR), h: Math.round((y2 - y1) * DPR) }, partial: x1 !== b.x || y1 !== b.y || x2 !== b.x + b.w || y2 !== b.y + b.h };
};

const captureLog = { startedAt: new Date().toISOString(), base: BASE, frames: {} };
function writeCaptureLog() {
  const file = path.join(OUT, '_capture-log.json');
  let old = {};
  try { old = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first run */ }
  const merged = { ...captureLog, finishedAt: new Date().toISOString(), frames: { ...(old.frames || {}), ...captureLog.frames } };
  fs.writeFileSync(file, JSON.stringify(merged, null, 2));
}

async function saveDebug(page, name, reason) {
  fs.mkdirSync(DEBUG, { recursive: true });
  try { await ensureHelper(page); await scrubKeys(page); await page.screenshot({ path: path.join(DEBUG, `${name}.png`) }); } catch { /* page may be gone */ }
  try { fs.writeFileSync(path.join(DEBUG, `${name}.html`), mask(`<!-- ${reason} | ${page.url()} | ${new Date().toISOString()} -->\n${await page.content()}`)); } catch { /* ignore */ }
  warn(`${reason}. Debug: ${rel(path.join(DEBUG, name))}.png/.html`);
}

// Screenshot the page as it is now, with boxes. Writes <name>.png and <name>.json.
async function snap(page, name, boxSpecs, { url, extra, moveMouse = true, note } = {}) {
  await ensureHelper(page);
  await page.evaluate(() => { window.__ft.hideNoise(); window.__ft.unbanner(); });
  await page.evaluate(() => document.fonts && document.fonts.ready).catch(() => {});
  if (moveMouse) await page.mouse.move(VIEW.width - 3, VIEW.height - 3).catch(() => {});
  await sleep(500);
  await scrubKeys(page);
  const { boxes: raw } = await page.evaluate((s) => window.__ft.measure(s), boxSpecs);
  const file = path.join(OUT, `${name}.png`);
  await page.screenshot({ path: file, animations: 'disabled' });
  const image = pngSize(file);
  if (image.width !== VIEW.width * DPR || image.height !== VIEW.height * DPR) warn(`${name}.png is ${image.width}x${image.height}, expected ${VIEW.width * DPR}x${VIEW.height * DPR}`);
  const boxes = {}; const missing = []; const offscreen = []; const partial = [];
  for (const [label, b] of Object.entries(raw)) {
    if (!b) { missing.push(label); continue; }
    const t = toImage(b);
    if (t === 'offscreen') { offscreen.push(label); continue; }
    boxes[label] = t.box;
    if (t.partial) partial.push(label);
  }
  let more = {};
  if (extra) { try { more = (await extra(page)) || {}; } catch (e) { more = { extraError: e.message }; } }
  const meta = { url: mask(url ?? page.url()), capturedAt: new Date().toISOString(), image, viewport: { ...VIEW, deviceScaleFactor: DPR }, boxes };
  if (missing.length) meta.missing = missing;
  if (offscreen.length) meta.offscreen = offscreen;
  if (partial.length) meta.partial = partial;
  if (note) meta.note = note;
  Object.assign(meta, more);
  fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify(meta, null, 2));
  captureLog.frames[name] = { ok: true, file: `${name}.png`, at: meta.capturedAt, missing: missing.length ? missing : undefined };
  log(`  saved ${rel(file)} (${Object.keys(boxes).length} boxes${missing.length ? `; not found: ${missing.join(', ')}` : ''}${offscreen.length ? `; off screen: ${offscreen.join(', ')}` : ''})`);
  if (missing.length && Object.keys(boxes).length === 0) await saveDebug(page, `${name}-boxes`, `${name}: no box found`);
  return meta;
}

// ---------------------------------------------------------------- sign-in
async function measureScreen(page) {
  try {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.clearDeviceMetricsOverride');
    const scr = await page.evaluate(() => ({ w: screen.availWidth, h: screen.availHeight, dpr: devicePixelRatio }));
    await cdp.detach().catch(() => {});
    await page.setViewportSize(VIEW); // puts Playwright's 1280x720 @2x emulation back
    return scr;
  } catch { return null; }
}

async function waitForState(page, ms) {
  const end = Date.now() + ms;
  let last = 'unknown'; let appSeen = 0;
  while (Date.now() < end) {
    last = await pageState(page);
    if (last === 'login') return 'login';
    if (last === 'app') { if (++appSeen >= 2) return 'app'; } else appSeen = 0;
    await sleep(1500);
  }
  return last;
}

const BANNER = 'Sign in, then this script continues by itself';
async function ensureSignedIn(page, url, room) {
  await page.goto(BASE + url, { waitUntil: 'domcontentloaded', timeout: 45000 });
  let st = await waitForState(page, 45000);
  if (st === 'app') return true;
  if (st === 'unknown') warn(`the dashboard did not show a page I recognise at ${page.url()} (is Docker running Flagsmith at ${BASE}?). Waiting anyway.`);
  if (args.headless) { warn('sign-in needed, but the browser is headless. Run once without --headless to sign in.'); return false; }
  log('\n>>> Sign in to Flagsmith in the browser window. This script never types credentials.');
  log('    It continues by itself once a signed-in page appears (waiting up to 15 minutes).');
  if (room && (room.width < VIEW.width || room.height < VIEW.height)) await page.setViewportSize({ width: Math.max(800, Math.min(VIEW.width, room.width)), height: Math.max(450, Math.min(VIEW.height, room.height)) });
  const end = Date.now() + LOGIN_WAIT_MS;
  let appSeen = 0; let lastNote = Date.now();
  while (Date.now() < end) {
    st = await pageState(page);
    if (st === 'app') { if (++appSeen >= 2) break; } else {
      appSeen = 0;
      if (st === 'login') await page.evaluate((t) => window.__ft.banner(t), BANNER).catch(() => {});
    }
    if (Date.now() - lastNote > 60000) { lastNote = Date.now(); log(`    still waiting for sign-in (${Math.ceil((end - Date.now()) / 60000)} min left)`); }
    await sleep(1500);
  }
  await page.evaluate(() => window.__ft && window.__ft.unbanner()).catch(() => {});
  await page.setViewportSize(VIEW);
  if (st !== 'app') { warn('no signed-in page appeared in 15 minutes; stopping.'); return false; }
  log('    Signed in. Filming starts.\n');
  return true;
}

// ---------------------------------------------------------------- one frame
async function capture(page, frame) {
  const name = frame.name;
  if (frame.url && typeof frame.url === 'object' && frame.url.skip) {
    warn(`${name}: skipped (${frame.url.skip}); the compositor will show its placeholder`);
    captureLog.frames[name] = { ok: false, reason: frame.url.skip };
    return false;
  }
  const url = BASE + frame.url;
  log(`[${name}] ${url}`);
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    let got = await waitContentOrLogin(page, frame.wait, 25000);
    if (got === 'login') {
      warn('the sign-in page is showing again');
      if (!(await ensureSignedIn(page, frame.url))) throw new Error('not signed in');
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      got = await waitContentOrLogin(page, frame.wait, 25000);
    }
    if (got !== 'content') throw new Error(`waited 25 s for ${JSON.stringify(frame.wait)}`);
    await page.evaluate(() => window.__ft.hideNoise()).catch(() => {});
  } catch (e) {
    await saveDebug(page, name, `${name}: page or content not found (${String(e.message).split('\n')[0]})`);
    captureLog.frames[name] = { ok: false, reason: 'content not found' };
    return false;
  }
  if (frame.prepare) {
    try { await frame.prepare(page); } catch (e) { await saveDebug(page, `${name}-prepare`, `${name}: ${String(e.message).split('\n')[0]} (filming it as it is)`); }
  }
  await sleep(600);
  try {
    await snap(page, name, frame.boxes, { url, extra: frame.extra });
    return true;
  } catch (e) {
    await saveDebug(page, name, `${name}: screenshot failed (${e.message})`);
    captureLog.frames[name] = { ok: false, reason: e.message };
    return false;
  }
}

// ---------------------------------------------------------------- End flow
function ask(question) {
  if (!process.stdin.isTTY) return Promise.resolve('');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((r) => rl.question(question, (a) => { rl.close(); r(a.trim()); }));
}
const fmtTime = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
async function countdown(seconds, label) {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    const left = Math.ceil((end - Date.now()) / 1000);
    process.stdout.write(`\r    ${label}: ${fmtTime(left)} left   `);
    await sleep(Math.min(1000, end - Date.now()));
  }
  process.stdout.write(`\r    ${label}: done.            \n`);
}

async function refreshBoth(info, why) {
  const base = `/api/v1/environments/${info.lab.key}/experiments/${info.experiment.id}`;
  log(`    POST exposures/refresh and results/refresh (${why})`);
  for (const what of ['exposures', 'results']) {
    let r = await api('POST', `${base}/${what}/refresh/`);
    if (r.status === 429) {
      const said = Number(/(\d+)\s*second/.exec(JSON.stringify(r.data))?.[1]);
      const wait = r.retryAfter || (Number.isFinite(said) ? said : 300);
      warn(`${what} refresh is throttled; waiting ${wait} s and trying once more`);
      await countdown(wait + 5, `throttle (${what})`);
      r = await api('POST', `${base}/${what}/refresh/`);
    }
    log(`    ${what} refresh: HTTP ${r.status}${r.ok ? '' : ` ${mask(JSON.stringify(r.data)).slice(0, 200)}`}`);
  }
  return Date.now();
}

async function waitForResults(info, sinceMs, maxMs = 4 * 60 * 1000) {
  const p = `/api/v1/environments/${info.lab.key}/experiments/${info.experiment.id}/results/`;
  const end = Date.now() + maxMs;
  let r = null;
  while (Date.now() < end) {
    try { r = unwrap(await get(p)); } catch (e) { warn(e.message); }
    const t = (iso) => (iso ? Date.parse(iso) : 0);
    const asked = t(r?.refresh_requested_at);
    const ours = asked >= sinceMs - 120000; // the refresh we just asked for (same machine clock)
    if (ours && t(r?.last_error_at) > asked) { process.stdout.write('\n'); warn(`Flagsmith reported an error computing results (last_error_at ${r.last_error_at}); filming what the page shows`); return r; }
    if (r?.is_final || (ours && t(r?.as_of) >= asked) || (!asked && t(r?.as_of) >= sinceMs - 2000)) { process.stdout.write('\n'); log(`    results as of ${r?.as_of ?? '?'} · is_final ${r?.is_final}`); return r; }
    process.stdout.write(`\r    waiting for Flagsmith to recompute results (as_of ${r?.as_of ?? 'none'})   `);
    await sleep(10000);
  }
  process.stdout.write('\n');
  warn('results did not refresh within 4 minutes; filming what the page shows');
  return r;
}

function servedIn(summary) {
  if (/turned off for everyone/i.test(summary)) return 'off';
  return /get\s+([A-Za-z0-9_-]+)\s*\./.exec(summary)?.[1] ?? null;
}

async function openExperiment(page, info) {
  const url = `${BASE}/project/${info.project.id}/environment/${info.lab.key}/experiments/${info.experiment.id}`;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await ensureHelper(page);
  await page.evaluate(() => window.__ft.hideNoise()).catch(() => {});
  await waitSpec(page, { sel: '.status-badge' }, 30000);
  return url;
}

async function filmResultsFinal(page, info) {
  const url = await openExperiment(page, info);
  try {
    await waitSpec(page, { sel: '.experiment-results__scorecard-table tbody tr' }, 30000);
    await scrollTo(page, { sel: '.experiment-results__scorecard-table' }, 'end', 24);
    let res = null;
    try { res = unwrap(await get(`/api/v1/environments/${info.lab.key}/experiments/${info.experiment.id}/results/`)); } catch { /* optional */ }
    await snap(page, 'experiment_results_final', END_BOXES.experiment_results_final, { url, extra: async (p) => ({ ...(await readResultsTable(p)), resultsAsOf: res?.as_of ?? null, isFinal: res?.is_final ?? null }) });
  } catch (e) { await saveDebug(page, 'experiment_results_final', `final results: ${e.message}`); }
}

function runPostShipCheck() {
  log('\nStep 6 · post-ship check: node --env-file=.env scripts/check-flags.mjs lab');
  const envFile = fs.existsSync(path.join(ROOT, '.env'));
  const r = spawnSync(process.execPath, [...(envFile ? ['--env-file=.env'] : []), path.join('scripts', 'check-flags.mjs'), 'lab'], { cwd: ROOT, encoding: 'utf8', timeout: 120000 });
  const lines = String(r.stdout || '').split(/\r?\n/).map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim());
  for (const l of lines) log(`    ${l}`);
  if (r.status !== 0) warn(`check-flags exited with ${r.status}${r.stderr ? `: ${mask(r.stderr).slice(0, 400)}` : ''}`);
  const out = { capturedAt: new Date().toISOString(), command: 'node --env-file=.env scripts/check-flags.mjs lab', exitCode: r.status, lines: lines.map(mask) };
  fs.writeFileSync(path.join(FRAMES, 'postship.json'), JSON.stringify(out, null, 2));
  log(`    saved ${rel(path.join(FRAMES, 'postship.json'))}`);
  const bad = lines.filter((l) => /arm=/.test(l) && !/arm=unticked\b/.test(l));
  if (bad.length) warn(`${bad.length} line(s) did not get arm=unticked; check before saying it shipped`);
}

async function endFlow(page, info) {
  if (!info.experiment) { warn('no experiment to end'); return; }
  const expPath = `/api/v1/environments/${info.lab.key}/experiments/${info.experiment.id}/`;
  const exp = await get(expPath);
  log(`\n=== End flow (${END_MODE}) · experiment ${exp.id} "${exp.name}" · status ${exp.status}`);
  if (exp.status === 'completed') {
    warn(`already completed (ended ${exp.ended_at}, rollout ${exp.rollout_decision}${exp.rollout_variant ? ` #${exp.rollout_variant}` : ''}); filming the ended state only`);
    const url = await openExperiment(page, info);
    await snap(page, 'end_done', END_BOXES.end_done, { url, note: 'experiment was already completed before this run' });
    await filmResultsFinal(page, info);
    runPostShipCheck();
    return;
  }
  if (exp.status !== 'running') { warn(`status is "${exp.status}", not running; nothing to end`); return; }
  const target = (exp.feature?.multivariate_options ?? []).find((o) => o.key === ROLLOUT_ARM);
  if (END_MODE === 'auto' && !args.yes) {
    log(`This ENDS experiment ${exp.id} in Lab and rolls out "${ROLLOUT_ARM}" (option #${target?.id ?? '?'}) to everyone in Lab. It cannot be undone.`);
    const a = await ask('Type END and press Enter to go on (anything else stops): ');
    if (a !== 'END') { log('Stopped before ending anything.'); return; }
  }

  log('\nStep 1 · ask Flagsmith to recompute exposures and results first (Flagsmith #9129: results do not finalise at End)');
  const t0 = await refreshBoth(info, 'before End');
  const url = await openExperiment(page, info);
  log('\nStep 2 · wait out the 5-minute refresh throttle, so results can be refreshed again right after End');
  await countdown(Math.max(0, THROTTLE_WAIT_S - Math.round((Date.now() - t0) / 1000)), 'waiting');
  await openExperiment(page, info);
  try { await waitSpec(page, { sel: 'button', exactText: 'End Experiment' }, 20000); } catch { await saveDebug(page, 'end_button', 'End Experiment button not found'); return; }

  if (END_MODE === 'auto') {
    log('\nStep 3 · clicking "End Experiment"');
    await page.getByRole('button', { name: 'End Experiment', exact: true }).click();
    const modal = page.locator('.modal.show').filter({ has: page.locator('.modal-header', { hasText: 'Complete experiment' }) });
    try { await modal.locator('.selectable-card').first().waitFor({ timeout: 20000 }); } catch { await saveDebug(page, 'end_modal', 'the Complete experiment dialog did not load'); return; }
    await sleep(800);
    await snap(page, 'end_modal', END_BOXES.end_modal, { url });
    const pre = servedIn(await modal.locator('.bg-surface-muted').innerText().catch(() => ''));
    log(`    the dialog pre-selected: ${pre ?? 'unknown'}`);

    log(`Step 4 · choosing "Roll out a variant" -> ${ROLLOUT_ARM}`);
    const variantCard = modal.locator('.selectable-card').filter({ hasText: 'Roll out a variant' });
    if (!(await variantCard.evaluate((e) => e.classList.contains('selectable-card--selected')))) await variantCard.locator('.selectable-card__body').click();
    const select = modal.locator('.react-select__control');
    try {
      await select.waitFor({ timeout: 5000 });
      await select.click();
      const option = page.locator('.react-select__option').filter({ has: page.locator('strong', { hasText: new RegExp(`^${ROLLOUT_ARM}$`) }) }).first();
      await option.waitFor({ timeout: 5000 });
      await sleep(500);
      await snap(page, 'end_rollout_options', END_BOXES.end_rollout_options, { url, moveMouse: false });
      await option.click();
      await page.waitForFunction((arm) => new RegExp(`get\\s+${arm}\\s*\\.`).test(document.querySelector('.modal.show .bg-surface-muted')?.innerText || ''), ROLLOUT_ARM, { timeout: 5000 });
    } catch (e) {
      await saveDebug(page, 'end_rollout_choice', `could not select ${ROLLOUT_ARM} (${String(e.message).split('\n')[0]})`);
      log('    Nothing was completed. Finish it by hand in the window, or re-run with --end manual.');
      await sleep(3000);
      return;
    }
    await sleep(700);
    await snap(page, 'end_rollout_choice', END_BOXES.end_rollout_choice, { url });
    const served = servedIn(await modal.locator('.bg-surface-muted').innerText());
    if (served !== ROLLOUT_ARM) { warn(`the dialog would roll out "${served}", not ${ROLLOUT_ARM}; NOT confirming`); return; }

    log('Step 5 · clicking "Complete experiment"');
    await modal.getByRole('button', { name: 'Complete experiment', exact: true }).click();
    try {
      await page.waitForFunction(() => !document.querySelector('.modal.show'), null, { timeout: 30000 });
    } catch { await saveDebug(page, 'end_complete', 'the dialog did not close after "Complete experiment"'); return; }
  } else {
    log('\nStep 3 · YOUR TURN in the browser window:');
    log('    1. Click "End Experiment" (top right).');
    log(`    2. In "Complete experiment", pick "Roll out a variant" and choose ${ROLLOUT_ARM} in the list.`);
    log('       (Flagsmith pre-selects instruct_note: it ties with unticked at 100% and is listed first.)');
    log('    3. Click "Complete experiment".');
    log('    The script films the dialog, your choice and the ended page as they appear (waiting up to 20 minutes).');
    const end = Date.now() + MANUAL_WAIT_MS;
    const got = { modal: false, options: false, choice: false };
    let closedAt = 0; let warned = null; let done = false;
    while (Date.now() < end) {
      const st = await page.evaluate(() => window.__ft && window.__ft.endState()).catch(() => null);
      if (!st) { await ensureHelper(page); await sleep(500); continue; }
      if (!st.modal && st.status === 'completed') { done = true; break; }
      if (st.modal && st.loaded) {
        closedAt = 0;
        const served = servedIn(st.summary);
        if (!got.modal && !st.menuOpen) { await sleep(700); await snap(page, 'end_modal', END_BOXES.end_modal, { url, moveMouse: false }); got.modal = true; log(`    filmed the dialog (pre-selected: ${served}). Now choose ${ROLLOUT_ARM}.`); }
        if (st.menuOpen && !got.options) { await sleep(400); await snap(page, 'end_rollout_options', END_BOXES.end_rollout_options, { url, moveMouse: false }); got.options = true; }
        if (got.modal && !got.choice && !st.menuOpen && served === ROLLOUT_ARM) {
          await sleep(900);
          const again = await page.evaluate(() => window.__ft.endState()).catch(() => null);
          if (again?.modal && !again.menuOpen && servedIn(again.summary) === ROLLOUT_ARM) { await snap(page, 'end_rollout_choice', END_BOXES.end_rollout_choice, { url, moveMouse: false }); got.choice = true; log('    filmed your choice. Click "Complete experiment" when ready.'); }
        }
        if (served && served !== ROLLOUT_ARM && warned !== served && got.modal) { warned = served; log(`    note: the dialog currently rolls out "${served}". The pre-registered rule says ${ROLLOUT_ARM}.`); }
      } else if (!st.modal && got.modal) {
        if (!closedAt) closedAt = Date.now();
        if (Date.now() - closedAt > 6000 && st.status !== 'completed') { log('    the dialog closed without completing. Click "End Experiment" again when ready.'); got.modal = false; got.options = false; got.choice = false; closedAt = 0; }
      }
      await sleep(400);
    }
    if (!done) { warn('the experiment was not completed within 20 minutes; stopping here'); return; }
    if (!got.choice) warn(`your ${ROLLOUT_ARM} choice was not filmed (it went by too fast); the other frames are fine`);
  }

  // The ended page
  try { await waitSpec(page, { sel: '.status-badge--completed' }, 20000); } catch { await openExperiment(page, info); }
  await sleep(1000);
  const after = await get(expPath).catch(() => null);
  const rolledKey = (after?.feature?.multivariate_options ?? exp.feature?.multivariate_options ?? []).find((o) => o.id === after?.rollout_variant)?.key ?? null;
  log(`    Flagsmith: status ${after?.status}, rollout ${after?.rollout_decision}${rolledKey ? ` -> ${rolledKey}` : ''}`);
  if (after?.status === 'completed' && rolledKey && rolledKey !== ROLLOUT_ARM) warn(`the rollout went to "${rolledKey}", not ${ROLLOUT_ARM}`);
  await scrollTo(page, { sel: '.status-badge' }, 'start', -80).catch(() => {});
  await snap(page, 'end_done', END_BOXES.end_done, { url, moveMouse: END_MODE === 'auto', extra: async () => ({ rollout: { decision: after?.rollout_decision ?? null, variant: rolledKey, ended_at: after?.ended_at ?? null } }) });

  log('\nStep 5 · refresh results again after End, then film them');
  const t1 = await refreshBoth(info, 'after End');
  await waitForResults(info, t1);
  await filmResultsFinal(page, info);
  runPostShipCheck();
}

// ---------------------------------------------------------------- modes
function urlMap(info) {
  return framesFor(info).map((f) => [f.name, typeof f.url === 'object' ? `(skipped: ${f.url.skip})` : BASE + f.url]);
}

function printPlan(info) {
  const last4 = (k) => (k ? `…${k.slice(-4)}` : '?');
  log(`Flagsmith ${BASE} · project ${info.project.id} "${info.project.name}" (organisation ${info.project.organisation})`);
  log(`Environments: Lab id ${info.lab.id} key ${last4(info.lab.key)}${info.smoke ? ` · Smoke id ${info.smoke.id} key ${last4(info.smoke.key)}` : ' · Smoke not found'}`);
  if (info.feature) log(`Feature ${info.feature.name} id ${info.feature.id} · variations ${info.feature.options.map((o) => `${o.key} #${o.id}`).join(', ')}`);
  log(`Segments: ${Object.entries(info.segments).map(([k, v]) => `${k} id ${v}`).join(' · ') || 'none found'}`);
  if (info.identity) log(`Identity: ${info.identity.identifier} id ${info.identity.id} (${info.identity.why})`);
  if (info.experiment) {
    const e = info.experiment;
    log(`Experiment (Lab): ${e.id} "${e.name}" · ${e.status} · started ${e.started_at}${e.ended_at ? ` · ended ${e.ended_at} · rollout ${e.rollout_decision} #${e.rollout_variant}` : ''}`);
    const sha = preregSha();
    log(`  hypothesis hash ${e.hypothesisHash ? `${e.hypothesisHash.slice(0, 8)}…${e.hypothesisHash.slice(-6)}` : 'not found'} · PREREG.md sha256 ${sha ? `${sha.slice(0, 8)}…${sha.slice(-6)}` : 'missing'} · ${sha && sha === e.hypothesisHash ? 'MATCH' : 'NO MATCH'}`);
    if (info.results) log(`  results as of ${info.results.as_of} · is_final ${info.results.is_final}`);
    if (info.predictedDefault) {
      const d = info.predictedDefault;
      log(`  End dialog will pre-select: ${d.key} (${Math.round(d.chance * 100)}% chance to win${d.ties.length ? `, tied with ${d.ties.join(', ')}` : ''}). The script picks ${ROLLOUT_ARM}.`);
    }
  }
  if (info.smokeExperiment) log(`Experiment (Smoke): ${info.smokeExperiment.id} "${info.smokeExperiment.name}" · ${info.smokeExperiment.status}`);
  log('\nDashboard URLs it will visit (environment keys shown as …last4):');
  for (const [name, url] of urlMap(info)) log(`  ${name.padEnd(28)} ${url}`);
  log(`\nOutput: ${rel(OUT)}/<name>.png (2560x1440) + <name>.json (boxes in image pixels)`);
  log(`End flow (--end auto|manual) adds: ${END_FRAMES.join(', ')} and ${rel(path.join(FRAMES, 'postship.json'))}.`);
  log('  Buttons (2.295.2 source): "End Experiment" -> dialog "Complete experiment" -> card "Roll out a variant" -> list option "unticked" -> "Complete experiment".');
}

async function checkLogin(info) {
  const temp = !args.profile;
  const profile = temp ? fs.mkdtempSync(path.join(os.tmpdir(), 'film-flagsmith-check-')) : path.resolve(String(args.profile));
  const start = info ? `/project/${info.project.id}/environment/${info.lab.key}/features` : '/';
  log(`--check-login: headless, profile ${temp ? '(fresh temporary)' : profile}`);
  const context = await chromium.launchPersistentContext(profile, { headless: true, viewport: VIEW, deviceScaleFactor: DPR });
  let code = 2;
  try {
    await context.addInitScript({ content: HELPER_SRC });
    const page = context.pages()[0] ?? (await context.newPage());
    log(`  opening ${BASE}${start}`);
    await page.goto(BASE + start, { waitUntil: 'domcontentloaded', timeout: 45000 });
    const st = await waitForState(page, 45000);
    log(`  landed on ${page.url()}`);
    if (st === 'login') {
      let form = false;
      try { await waitSpec(page, { sel: '#password, input[type="password"], #login-btn' }, 30000); form = true; } catch { /* still loading */ }
      await page.evaluate((t) => window.__ft.banner(t), BANNER);
      log(`  sign-in page detected (#login-page${form ? ', with the email/password form showing' : '; the form was still loading after 30 s'}).`);
      log(`  A normal run would show the banner "${BANNER}" and wait for you; it never types anything.`);
      code = 0;
    } else if (st === 'app') { log('  already signed in with this profile.'); code = 0; } else log('  could not tell whether this is the sign-in page or the app.');
    if (args.shot) { const shot = path.resolve(String(args.shot)); await page.screenshot({ path: shot }); log(`  screenshot: ${shot}`); }
  } finally {
    await context.close().catch(() => {});
    if (temp) fs.rmSync(profile, { recursive: true, force: true });
  }
  process.exitCode = code;
}

async function film(info) {
  fs.mkdirSync(OUT, { recursive: true });
  const all = framesFor(info);
  let chosen = all;
  if (args.only) {
    const names = String(args.only).split(',').map((s) => s.trim()).filter(Boolean);
    const unknown = names.filter((n) => n !== 'none' && !REGULAR.includes(n));
    if (unknown.length) throw new Error(`unknown frame(s): ${unknown.join(', ')}. Frames: ${REGULAR.join(', ')} (or "none"); the End frames come from --end.`);
    chosen = all.filter((f) => names.includes(f.name));
  }
  const profile = path.resolve(String(args.profile || path.join(ROOT, 'pitch', 'video', '.chrome-profile')));
  const headless = Boolean(args.headless);
  log(`Profile: ${rel(profile) || profile} · ${headless ? 'headless' : 'visible window'} · frames: ${chosen.map((f) => f.name).join(', ') || 'none'} · end: ${END_MODE}`);
  let context;
  const launchOpts = { headless, viewport: VIEW, deviceScaleFactor: DPR, args: headless ? [] : ['--window-position=0,0'] };
  try {
    // --channel chrome uses the installed Google Chrome (with this separate profile, never the user's own).
    context = await chromium.launchPersistentContext(profile, args.channel ? { ...launchOpts, channel: String(args.channel) } : launchOpts);
  } catch (e) {
    // On some Windows setups Playwright's full Chromium will not start ("spawn UNKNOWN"); fall back to installed Chrome.
    if (!args.channel && /spawn UNKNOWN|ENOENT|EACCES/i.test(String(e.message))) {
      log('Playwright Chromium would not start here; using the installed Google Chrome with the same separate profile.');
      try { context = await chromium.launchPersistentContext(profile, { ...launchOpts, channel: 'chrome' }); }
      catch (e2) { throw new Error(`could not open the browser profile (${String(e2.message).split('\n')[0]}). Close any other window using ${profile} and try again.`); }
    } else {
      throw new Error(`could not open the browser profile (${String(e.message).split('\n')[0]}). Close any other window using ${profile} and try again.`);
    }
  }
  const stop = async () => { await context.close().catch(() => {}); process.exit(130); };
  process.once('SIGINT', stop);
  let room = null;
  try {
    await context.addInitScript({ content: HELPER_SRC });
    const page = context.pages()[0] ?? (await context.newPage());
    if (!headless) {
      const scr = await measureScreen(page);
      if (scr) {
        room = { width: scr.w - 16, height: scr.h - 88 };
        if (room.width < VIEW.width || room.height < VIEW.height) log(`  Your screen has room for a page of about ${room.width}x${room.height} (display scaling ${Math.round(scr.dpr * 100)}%). Frames are still 2560x1440; the window's bottom edge may be cut off while filming.`);
      }
    }
    const start = all.find((f) => typeof f.url === 'string')?.url ?? '/';
    if (!(await ensureSignedIn(page, start, room))) { process.exitCode = 1; return; }
    let ok = 0;
    for (const frame of chosen) if (await capture(page, frame)) ok++;
    if (chosen.length) log(`\nFrames: ${ok}/${chosen.length} saved in ${rel(OUT)}${ok < chosen.length ? ` (see ${rel(DEBUG)} for the rest)` : ''}`);
    if (END_MODE !== 'none') await endFlow(page, info);
  } finally {
    writeCaptureLog();
    process.removeListener('SIGINT', stop);
    await context.close().catch(() => {});
  }
}

async function main() {
  if (args.help || args.h) {
    const head = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n');
    console.log(head);
    return;
  }
  if (!['none', 'auto', 'manual'].includes(END_MODE)) throw new Error('--end must be none, auto or manual');
  if (args['check-login']) {
    let info = null;
    if (API_KEY) { try { info = await resolve(); } catch (e) { warn(`could not resolve ids (${e.message}); opening ${BASE}/`); } }
    await checkLogin(info);
    return;
  }
  const info = await resolve();
  if (args.plan) { printPlan(info); return; }
  await film(info);
}

export { pageHelper, framesFor, END_BOXES, RESULTS_BOXES, servedIn, predictDefault };

// Run only when started directly (a test may import the helpers above).
const started = process.argv[1] ? path.resolve(process.argv[1]).toLowerCase() : '';
if (started === fileURLToPath(import.meta.url).toLowerCase()) main().catch((e) => { console.error(mask(`film-flagsmith: ${e.message}`)); process.exitCode = 1; });
