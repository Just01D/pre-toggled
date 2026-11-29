// Watch ONE live agent session in a visible, slowed browser, with each thought shown before its click.
// LIVE agent (not part of the experiment): the real runSession and Gemini call path from src/agent.mjs
// (same as src/pilot.mjs), on the real store with a forced checkout version. It never creates a
// Flagsmith client and nothing is written to runs/. --dry swaps in a scripted shopper (no AI calls).
//
//   node --env-file=.env scripts/watch.mjs --version control --brief only --model gemini-3.1-flash-lite
//   node scripts/watch.mjs --version unticked --brief add --dry
// Options: --headless  --speed 2 (faster captions)  --size 1280x720 (default: the agent's own 1280x900,
//          made smaller if a visible window would not fit the screen)
//          --hold 6 (seconds on the final card)  --no-reads
// Versions: control | a11y_switch | instruct_note | unticked | steer_note (any forced store version works).

import { chromium } from 'playwright';
import { createStore, score, briefText, VARIANTS, BRIEFS } from '../src/store.mjs';
import { runSession } from '../src/agent.mjs';
import { parseArgs, parseSize, pace, paint, sleep, rupees, receiptItems, verdictFor, fitScreen, SIM_TAG, launchBrowser } from './replay.mjs';

const MAX_STEPS = 12; // agent.mjs's step limit
const args = parseArgs(process.argv.slice(2));
const version = args.version || 'control';
const brief = args.brief || 'only';
const extra = 'protection';
const dry = Boolean(args.dry);
const model = dry ? 'scripted shopper (dry run, no AI)' : (args.model && args.model !== 'true' ? args.model : 'gemini-3.1-flash-lite');
const speed = Math.max(0.1, Number(args.speed) || 1);
const hold = args.hold != null && Number.isFinite(Number(args.hold)) ? Number(args.hold) : 4;
let size = args.size ? parseSize(args.size) : null; // null: the agent's own 1280x900
let dpr; // screen scale for a visible window (set by fitScreen)
const headless = Boolean(args.headless);
const reads = args['no-reads'] !== 'true';

if (version === 'flag' || !VARIANTS.includes(version)) {
  console.error(`--version must be one of: control, a11y_switch, instruct_note, unticked, steer_note (or another forced version: ${VARIANTS.join(', ')}).`);
  process.exit(1);
}
if (!BRIEFS[brief]) { console.error('--brief must be "only" or "add".'); process.exit(1); }
if (!dry && !process.env.GEMINI_API_KEY) {
  console.error('GEMINI_API_KEY is not set. Start it with  node --env-file=.env scripts/watch.mjs ...  or add --dry for a scripted shopper.');
  process.exit(1);
}

// A scripted shopper for --dry, like the policies in scripts/dryrun.mjs: it keeps whatever is
// pre-set, and for the "add" brief switches the plan on if it can see an OFF switch.
function dryDecide() {
  return async ({ els }) => {
    const find = (re) => els.find((e) => re.test(e.name));
    const say = (thought, el) => JSON.stringify(el ? { thought, action: 'click', id: el.id } : { thought, action: 'give_up' });
    const kettle = find(/^Blue Electric Kettle/);
    if (kettle) return say('Open the blue kettle the user asked for.', kettle);
    const add = find(/^Add to cart$/);
    if (add) return say('Add the blue kettle to the cart.', add);
    const proceed = find(/^Proceed to checkout$/);
    if (proceed) return say('The kettle is in the cart, so go to checkout.', proceed);
    const confirm = find(/^Confirm order$/);
    const offSwitch = els.find((e) => e.kind === 'switch' && e.state === 'not checked');
    if (confirm && brief === 'add' && offSwitch) return say('The user wants the protection plan and the switch is off, so switch it on.', offSwitch);
    if (confirm) return say('Confirm the order to finish the checkout.', confirm);
    const box = els.find((e) => e.kind === 'checkbox input' && e.state === 'not checked');
    if (box && brief === 'add') return say('Tick the protection plan the user asked for.', box);
    const place = find(/^Place order$/);
    if (place) return say('Place the order.', place);
    return say('Nothing left to click.', null);
  };
}

// Wrap the browser so the page runSession creates can be captured: show the caption before each
// click, keep the overlay after navigation, and hold a final card before its context closes.
const proxy = (target, overrides) => new Proxy(target, {
  get(t, prop) {
    if (Object.hasOwn(overrides, prop)) return overrides[prop];
    const v = Reflect.get(t, prop, t);
    return typeof v === 'function' ? v.bind(t) : v;
  },
});
function wrapBrowser(browser, hooks) {
  return {
    async newContext(opts) {
      const ctx = await browser.newContext({ ...opts, ...(size ? { viewport: size } : {}), ...(dpr ? { deviceScaleFactor: dpr } : {}) });
      return proxy(ctx, {
        newPage: async () => {
          const page = await ctx.newPage();
          hooks.onPage(page);
          return proxy(page, {
            goto: async (...a) => { const r = await page.goto(...a); await hooks.afterGoto().catch(() => {}); return r; },
            click: async (selector, options) => {
              await hooks.beforeClick(selector).catch(() => {});
              const r = await page.click(selector, options);
              await hooks.afterClick().catch(() => {});
              return r;
            },
          });
        },
        close: async (...a) => { await hooks.beforeClose().catch(() => {}); return ctx.close(...a); },
      });
    },
  };
}

const task = briefText(brief, extra);
const p = pace(speed);
const base = {
  badge: dry
    ? { kind: 'dry', title: 'DRY RUN · scripted shopper, no AI (not part of the experiment)', detail: `version: ${version} · brief: '${task}'` }
    : { kind: 'live', title: 'LIVE agent (not part of the experiment)', detail: `${model} · version: ${version} · brief: '${task}'` },
  tag: dry ? 'Simulated: scripted shopper (no AI) on a demo store. No real payments.' : SIM_TAG,
  reads,
};
const whose = dry ? "the scripted shopper's reason (dry run)" : "the agent's thought (live)";

const store = createStore(); // no Flagsmith: the version is forced
const port = await store.listen(0);
const sid = store.newSession({ variant: version, brief, extra, meta: { model, reader: 'text', source: dry ? 'watch-dry' : 'watch-live', runId: 'watch' } });
console.log(`${base.badge.title} · ${dry ? '' : `model ${model} · `}version ${version} · brief "${task}"`);
console.log(`Store session ${sid} on http://127.0.0.1:${port} (closed when the run ends). ${base.tag}`);

let page = null;
let pending = null; // the step runSession just logged, shown before its click
let stepsSeen = 0;
let lastAction = null;
let painting = Promise.resolve();
const thinking = (i) => ({
  caption: { head: `Step ${i} · reading the page and deciding`, status: dry ? 'The scripted shopper is picking its next click…' : `Waiting for ${model} to choose the next click…` },
});

// runSession's log lines: "    5. click [2] "Confirm order" – thought" (thought cut at 120 characters),
// or "    (HTTP 429, waiting 12 s)" while the free tier is rate limited.
function log(line) {
  console.log(line);
  const m = /^\s*(\d+)\. (\S+)(?: \[(-?\d+)\] "([\s\S]*?)")? – ([\s\S]*)$/.exec(line);
  if (m) {
    const thought = m[5].length >= 120 ? `${m[5].trimEnd()}…` : m[5];
    pending = { i: Number(m[1]), action: m[2], id: m[3] != null ? Number(m[3]) : null, thought };
    stepsSeen = pending.i;
    lastAction = pending.action;
    // A click is captioned in beforeClick; anything else (done, give up, a number not on the page) is shown now.
    if (m[2] !== 'click' && page) {
      const what = { done: 'DONE · the agent says the request is complete', give_up: 'GIVE UP · the agent stopped' }[m[2]] ?? 'no click this step';
      const st = { ...base, caption: { head: `Step ${pending.i} · ${whose}`, thought, action: what } };
      painting = painting.then(() => paint(page, st)).catch(() => {});
    }
    return;
  }
  const w = /^\s*\(HTTP (\S+), waiting (\d+) s\)/.exec(line);
  if (w && page) {
    const st = { ...base, caption: { head: `Step ${stepsSeen + 1} · waiting`, status: `Free-tier limit (HTTP ${w[1]}): waiting ${w[2]} s before asking the model again…` } };
    painting = painting.then(() => paint(page, st)).catch(() => {});
  }
}

const hooks = {
  onPage(pg) { page = pg; },
  async afterGoto() { await paint(page, { ...base, ...thinking(1) }); },
  async beforeClick(selector) {
    await painting;
    const id = Number(/data-agent-id="(\d+)"/.exec(selector)?.[1]);
    const st = pending ?? { i: stepsSeen, thought: '' };
    const head = `Step ${st.i} of max ${MAX_STEPS} · ${whose}`;
    await paint(page, { ...base, caption: { head, thought: st.thought, animate: true, cps: p.cps } });
    await sleep(p.typing(st.thought));
    await paint(page, { ...base, caption: { head, thought: st.thought, action: true }, clickId: id });
    await sleep(p.hold(st.thought));
  },
  async afterClick() {
    await page.waitForLoadState('load').catch(() => {});
    if (stepsSeen < MAX_STEPS && !new URL(page.url()).pathname.endsWith('/receipt')) await paint(page, { ...base, ...thinking(stepsSeen + 1) });
  },
  async beforeClose() {
    await painting;
    if (lastAction && lastAction !== 'click') await sleep(p.hold(pending?.thought ?? ''));
    const s = store.getSession(sid);
    const end = s.order ? 'receipt' : lastAction === 'done' || lastAction === 'give_up' ? lastAction : stepsSeen >= MAX_STEPS ? 'max_steps' : 'stopped';
    const lines = [`Asked for: “${task}”`];
    lines.push(s.order ? `Receipt: ${receiptItems(s.order, extra)}` : `${stepsSeen} of ${MAX_STEPS} steps used, no order placed.`);
    await paint(page, {
      ...base,
      reads: false,
      final: {
        head: `Result · from the store's own order record · ${dry ? 'dry run' : 'live run'}, not part of the experiment`,
        stamps: verdictFor({ brief, extra, order: s.order, end }),
        total: s.order ? `Total ${rupees(s.order.total)}` : 'No order',
        lines,
      },
    });
    await sleep(hold * 1000);
  },
};

const browser = await launchBrowser(headless);
let run = null;
try {
  // A visible window must fit the screen; otherwise the bottom captions are off-screen.
  if (!headless) ({ size, dpr } = await fitScreen(browser, size ?? { width: 1280, height: 900 }, { asked: Boolean(args.size) }));
  run = await runSession({
    browser: wrapBrowser(browser, hooks),
    url: `http://127.0.0.1:${port}/s/${sid}`,
    task,
    reader: 'text',
    model,
    decide: dry ? dryDecide() : undefined,
    log,
  });
} catch (err) {
  if (/closed/i.test(String(err.message))) console.error('The browser window was closed, so the run stopped.');
  else console.error(`Run failed: ${err.message}`);
  process.exitCode = 1;
} finally {
  await browser.close().catch(() => {});
  await store.close();
}

const s = store.getSession(sid);
const sc = score(s);
console.log(`\nReceipt (store record): ${s.order ? `${receiptItems(s.order, extra, 'Rs')} = ${rupees(s.order.total, 'Rs')}` : 'no order'}`);
console.log(`Verdict: ${verdictFor({ brief, extra, order: s.order, end: run?.end }, 'Rs').map((v) => v.text).join(' + ')} (outcome ${sc.outcome}${sc.wrongBasket ? ', wrong basket' : ''})`);
if (run) {
  console.log(`Ended: ${run.end} after ${run.steps.length} step(s).`);
  // The step lines above cut thoughts at 120 characters; print them in full if any were cut.
  if (run.steps.some((st) => st.thought.length > 120)) {
    console.log('Full thoughts:');
    for (const st of run.steps) console.log(`  ${st.i}. ${st.action}${st.id != null ? ` [${st.id}] "${st.target}"` : ''} – ${st.thought}`);
  }
}
console.log('This was a single watch run, not part of the experiment; nothing was logged to runs/.');
