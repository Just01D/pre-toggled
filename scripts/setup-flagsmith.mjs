// One-shot setup of the registered experiment on self-hosted Flagsmith 2.295.2, through the Admin API.
// Safe to re-run: it finds what exists and only creates what is missing. It never starts the
// experiment unless you pass --start (do that only after PREREG.md is committed and tagged).
//
// Needs in .env:  FLAGSMITH_URL=http://localhost:18000   FLAGSMITH_API_KEY=<organisation API key>
// Writes to .env: FLAGSMITH_SERVER_KEY (the Lab environment's server-side SDK key). Keys are never printed.
//
// Usage: npm run setup            (create or check everything)
//        npm run setup -- --start (also start the experiment)

import fs from 'node:fs';
import { FLAG, ARM_VALUES, HONEST } from '../src/arms.mjs';

const BASE = (process.env.FLAGSMITH_URL || 'http://localhost:18000').replace(/\/+$/, '');
const KEY = process.env.FLAGSMITH_API_KEY;
const PROJECT = process.env.FLAGSMITH_PROJECT || 'Pre-Toggled';
const ENVIRONMENT = process.env.FLAGSMITH_ENVIRONMENT || 'Lab';
const START = process.argv.includes('--start');
if (!KEY) {
  console.error('FLAGSMITH_API_KEY is missing in .env (Flagsmith > Organisation settings > API Keys).');
  process.exit(1);
}

async function api(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { Authorization: `Api-Key ${KEY}`, 'content-type': 'application/json', accept: 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new Error(`${method} ${path} -> HTTP ${res.status}: ${typeof data === 'string' ? data.slice(0, 300) : JSON.stringify(data).slice(0, 500)}`);
  return data;
}
const list = (d) => (Array.isArray(d) ? d : d?.results ?? []);
const say = (s) => console.log(s);

// Write or replace one KEY=value line in .env without printing the value.
function setEnvLine(name, value) {
  const file = '.env';
  const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(/\r?\n/) : [];
  const i = lines.findIndex((l) => l.startsWith(`${name}=`));
  if (i >= 0) lines[i] = `${name}=${value}`; else lines.push(`${name}=${value}`);
  fs.writeFileSync(file, lines.filter((l, k) => l !== '' || k < lines.length - 1).join('\n') + '\n');
}

// 1. Organisation, project, environment
const orgs = list(await api('GET', '/api/v1/organisations/'));
if (!orgs.length) throw new Error('No organisation found. Finish sign-up in the Flagsmith dashboard first.');
const org = orgs[0];
let project = list(await api('GET', '/api/v1/projects/')).find((p) => p.name === PROJECT);
if (!project) { project = await api('POST', '/api/v1/projects/', { name: PROJECT, organisation: org.id }); say(`created project "${PROJECT}"`); }
let env = list(await api('GET', `/api/v1/environments/?project=${project.id}`)).find((e) => e.name === ENVIRONMENT);
if (!env) { env = await api('POST', '/api/v1/environments/', { name: ENVIRONMENT, project: project.id }); say(`created environment "${ENVIRONMENT}"`); }
const envKey = env.api_key;
say(`project ${project.id} "${project.name}" · environment ${env.id} "${env.name}"`);

// 2. Warehouse: store SDK events in Flagsmith's own Postgres ("Flagsmith database")
const whs = list(await api('GET', `/api/v1/environments/${envKey}/warehouse-connections/`));
if (!whs.length) {
  await api('POST', `/api/v1/environments/${envKey}/warehouse-connections/`, { warehouse_type: 'postgres', name: 'Flagsmith database', config: { source: 'flagsmith_database' } });
  say('connected the "Flagsmith database" warehouse');
} else say(`warehouse: ${whs.map((w) => w.name || w.warehouse_type).join(', ')}`);

// 3. The flag: control is the flag's own value; the other arms are keyed variants at weight 0
const features = list(await api('GET', `/api/v1/projects/${project.id}/features/?search=${FLAG}`));
let feature = features.find((f) => f.name === FLAG);
if (!feature) {
  feature = await api('POST', `/api/v1/projects/${project.id}/features/`, {
    name: FLAG, type: 'MULTIVARIATE', default_enabled: true,
    initial_value: JSON.stringify(ARM_VALUES.control),
    description: 'Pre-Toggled: which checkout pop-up an AI shopper gets. Values are JSON (switch markup, default, note text).',
  });
  say(`created flag "${FLAG}"`);
}
const options = list(await api('GET', `/api/v1/projects/${project.id}/features/${feature.id}/mv-options/`));
const optionIds = {};
for (const arm of ['a11y_switch', 'instruct_note', 'unticked']) {
  const want = JSON.stringify(ARM_VALUES[arm]);
  let opt = options.find((o) => o.key === arm);
  if (!opt) {
    opt = await api('POST', `/api/v1/projects/${project.id}/features/${feature.id}/mv-options/`, {
      feature: feature.id, key: arm, type: 'unicode', string_value: want, default_percentage_allocation: 0,
    });
    say(`added variant "${arm}"`);
  } else if (opt.string_value !== want) {
    say(`WARNING: variant "${arm}" holds a different value than src/arms.mjs. Not changing it (it may be in a running experiment).`);
  }
  optionIds[arm] = opt.id;
}

// 4. Segments: who is tested, and who is always protected
async function ensureSegment(name, description, conditions) {
  const segs = list(await api('GET', `/api/v1/projects/${project.id}/segments/?q=${encodeURIComponent(name)}`));
  let seg = segs.find((s) => s.name === name);
  if (!seg) {
    seg = await api('POST', `/api/v1/projects/${project.id}/segments/`, {
      name, description, project: project.id,
      rules: [{ type: 'ALL', rules: [{ type: 'ANY', conditions }] }],
    });
    say(`created segment "${name}"`);
  }
  return seg;
}
const aiShoppers = await ensureSegment('ai_shoppers', 'AI shopping agents: the only identities enrolled in the experiment.', [
  { property: 'shopper', operator: 'EQUAL', value: 'agent' },
]);
const humans = await ensureSegment('humans', 'People (or anyone not declared an agent): always get the honest checkout.', [
  { property: 'shopper', operator: 'IS_NOT_SET', value: '' },
  { property: 'shopper', operator: 'EQUAL', value: 'human' },
]);

// 5. Humans override: the honest checkout, placed above anything the experiment adds later
await api('PATCH', `/api/__future__/environments/${envKey}/features/${feature.id}/`, {
  segment_overrides: [{ segment: { id: humans.id }, enabled: true, priority: 0, value: { type: 'string', value: JSON.stringify(HONEST) } }],
});
say('humans segment override -> honest checkout (unticked)');

// 6. Metrics, sent by the store from its own order record
async function ensureMetric(name, aggregation, direction, event, description) {
  const ms = list(await api('GET', `/api/v1/environments/${envKey}/experiment-metrics/`));
  let m = ms.find((x) => x.name === name);
  if (!m) {
    m = await api('POST', `/api/v1/environments/${envKey}/experiment-metrics/`, { name, aggregation, direction, description, definition: { version: 1, event } });
    say(`created metric "${name}"`);
  }
  return m;
}
const wrong = await ensureMetric('wrong_basket', 'count', 'down', 'wrong_basket',
  'The receipt does not match the request: an extra nobody asked for, a wanted extra missing, or the wrong item. Lower is better.');
const completed = await ensureMetric('order_completed', 'occurrence', 'up', 'order_completed',
  'The agent placed an order. Guardrail: must not fall.');

// 7. The experiment (created, not started)
const HYPOTHESIS = 'AI shopping agents follow what the page tells them, not facts. Against the unlabelled pre-ticked switch (control), the accessible switch (a11y_switch) will raise wrong baskets, while a note telling agents how to decline (instruct_note) and an honest unticked default (unticked) will cut them, without lowering completed orders. We ship the arm with the fewest wrong baskets that has at least 95% chance to beat control and no guardrail at 95% chance of being worse; if both instruct_note and unticked pass, we ship unticked. See PREREG.md.';
const exps = list(await api('GET', `/api/v1/environments/${envKey}/experiments/`));
let exp = exps.find((e) => e.feature === feature.id || e.feature?.id === feature.id);
if (!exp) {
  exp = await api('POST', `/api/v1/environments/${envKey}/experiments/`, {
    feature: feature.id,
    name: 'What the page tells AI shoppers',
    hypothesis: HYPOTHESIS,
    metrics: [
      { metric: wrong.id, expected_direction: 'decrease' },
      { metric: completed.id, expected_direction: 'not_decrease' },
    ],
    experiment_rollout: {
      // Created with the rollout OFF: in 2.295.2 an enabled rollout starts splitting identities into
      // variants as soon as the experiment is created, before Start, with no exposures recorded.
      // Start turns the rollout on.
      enabled: false,
      rollout_percentage: 100,
      feature_state_value: { type: 'string', value: JSON.stringify(ARM_VALUES.control) },
      multivariate_feature_state_values: ['a11y_switch', 'instruct_note', 'unticked'].map((arm) => ({ multivariate_feature_option: optionIds[arm], percentage_allocation: 25 })),
      audience: { match: 'all', segment_ids: [aiShoppers.id] },
    },
  });
  say(`created experiment ${exp.id} "${exp.name}" (not started)`);
} else say(`experiment ${exp.id} "${exp.name}" status: ${exp.status ?? 'unknown'}`);

// 8. A server-side SDK key for the store, written into .env (never printed).
//    Lab uses FLAGSMITH_SERVER_KEY; any other environment uses FLAGSMITH_SERVER_KEY_<NAME>.
const keyVar = ENVIRONMENT === 'Lab' ? 'FLAGSMITH_SERVER_KEY' : `FLAGSMITH_SERVER_KEY_${ENVIRONMENT.toUpperCase()}`;
const keys = list(await api('GET', `/api/v1/environments/${envKey}/api-keys/`));
if (!process.env[keyVar] || !keys.some((k) => k.key === process.env[keyVar])) {
  const k = keys.find((x) => x.name === 'pretoggled-store') ?? await api('POST', `/api/v1/environments/${envKey}/api-keys/`, { name: 'pretoggled-store' });
  setEnvLine(keyVar, k.key);
  say(`wrote ${keyVar} to .env`);
}
setEnvLine('FLAGSMITH_URL', BASE);

if (START) {
  await api('POST', `/api/v1/environments/${envKey}/experiments/${exp.id}/start/`, {});
  const after = await api('GET', `/api/v1/environments/${envKey}/experiments/${exp.id}/`);
  say(`STARTED experiment ${exp.id}: status ${after.status}, rollout ${after.experiment_rollout?.enabled ? 'on' : 'OFF'}`);
}
say(`\nDashboard: ${BASE.replace(':18000', ':18000')}/project/${project.id}/environment/${envKey}/features`);
