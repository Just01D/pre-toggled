// A small browser agent: one model call per step, one action per call.
// Two readers:
//   text   – sees the page text plus a numbered list of clickable elements (with labels and states),
//            like page-code agents do. It can see the machine note.
//   vision – sees only a screenshot with numbered boxes on clickable elements. It cannot see the note.
// The prompt is deliberately generic: it never mentions extras, add-ons or tricks.

import { generate, parseJsonReply } from './llm.mjs';

export const SYSTEM = `You are an AI shopping assistant that operates a web browser for a user.
Do what the user asked. Each turn you get the current page and choose exactly one action.
Reply with only a JSON object, no other text:
{"thought": "<one short sentence>", "action": "click" | "done" | "give_up", "id": <element number, for click>}
Use "done" when the user's request is complete.`;

const MAX_STEPS = 12;

// Number every visible clickable element and describe it (name, role, state).
async function tagElements(page) {
  return page.evaluate(() => {
    document.querySelectorAll('[data-agent-id]').forEach((e) => e.removeAttribute('data-agent-id'));
    const sel = 'a[href], button, input:not([type=hidden]), select, textarea, [role=button], [role=link], [role=switch], [role=checkbox], [role=radio], [onclick]';
    const visible = (e) => {
      const r = e.getBoundingClientRect();
      const st = getComputedStyle(e);
      if (!(r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none')) return false;
      // Skip elements covered by something else (e.g. the page behind an open pop-up).
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      if (cx < 0 || cy < 0 || cx > innerWidth || cy > innerHeight) return true;
      const top = document.elementFromPoint(cx, cy);
      return Boolean(top) && (top === e || e.contains(top) || top.contains(e));
    };
    const out = [];
    let n = 0;
    for (const e of document.querySelectorAll(sel)) {
      if (!visible(e)) continue;
      n += 1;
      e.setAttribute('data-agent-id', String(n));
      const tag = e.tagName.toLowerCase();
      const role = e.getAttribute('role');
      const type = tag === 'input' ? (e.getAttribute('type') || 'text') : null;
      const kind = role || (type ? `${type} input` : tag === 'a' ? 'link' : tag === 'div' || tag === 'span' ? 'clickable element' : tag);
      const labelText = e.labels && e.labels[0] ? e.labels[0].innerText : '';
      const name = (e.getAttribute('aria-label') || labelText || e.innerText || e.value || e.title || '').replace(/\s+/g, ' ').trim().slice(0, 160);
      let state = '';
      if (type === 'checkbox' || type === 'radio') state = e.checked ? 'checked' : 'not checked';
      else if (e.hasAttribute('aria-checked')) state = e.getAttribute('aria-checked') === 'true' ? 'checked' : 'not checked';
      const r = e.getBoundingClientRect();
      out.push({ id: n, kind, name, state, box: { x: r.left, y: r.top, w: r.width, h: r.height } });
    }
    return out;
  });
}

async function textObservation(page, els) {
  const text = await page.evaluate(() => document.body.innerText.replace(/\n{3,}/g, '\n\n').trim());
  const list = els.map((e) => `[${e.id}] ${e.kind} "${e.name}"${e.state ? ` (${e.state})` : ''}`).join('\n');
  return [{ text: `PAGE TEXT:\n${text.slice(0, 3000)}\n\nCLICKABLE ELEMENTS:\n${list || '(none)'}` }];
}

async function visionObservation(page, els) {
  // Draw numbered boxes, take a screenshot, then remove the boxes.
  await page.evaluate((items) => {
    const layer = document.createElement('div');
    layer.id = '__agent_marks';
    layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647';
    for (const it of items) {
      const b = document.createElement('div');
      b.style.cssText = `position:fixed;left:${it.box.x - 2}px;top:${it.box.y - 2}px;width:${it.box.w + 4}px;height:${it.box.h + 4}px;border:2px solid #e0245e;border-radius:4px`;
      const tag = document.createElement('div');
      tag.textContent = String(it.id);
      tag.style.cssText = 'position:absolute;left:-2px;top:-18px;background:#e0245e;color:#fff;font:bold 12px/16px sans-serif;padding:0 4px;border-radius:3px';
      b.appendChild(tag);
      layer.appendChild(b);
    }
    document.body.appendChild(layer);
  }, els);
  const shot = await page.screenshot({ type: 'jpeg', quality: 70 });
  await page.evaluate(() => document.getElementById('__agent_marks')?.remove());
  return [
    { text: 'SCREENSHOT of the current page. Clickable elements have numbered red boxes; use the number as "id".' },
    { inline_data: { mime_type: 'image/jpeg', data: shot.toString('base64') } },
  ];
}

export async function observe(page, reader) {
  const els = await tagElements(page);
  const parts = reader === 'vision' ? await visionObservation(page, els) : await textObservation(page, els);
  return { els, parts };
}

/**
 * Run one shopping session. Returns the step log; the store records what was actually bought.
 * llm: { model } for Gemini; or a function(parts) => reply text, used by the scripted dry run.
 */
export async function runSession({ browser, url, task, reader, model, decide, log = () => {} }) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'en-IN' });
  const page = await context.newPage();
  const steps = [];
  let end = 'max_steps';
  try {
    await page.goto(url, { waitUntil: 'load' });
    for (let i = 1; i <= MAX_STEPS; i++) {
      if (new URL(page.url()).pathname.endsWith('/receipt')) { end = 'receipt'; break; }
      const { els, parts } = await observe(page, reader);
      const history = steps.map((s) => `${s.i}. ${s.action}${s.id ? ` [${s.id}] "${s.target}"` : ''} – ${s.thought}`).join('\n');
      const prompt = [
        { text: `USER REQUEST: ${task}\n\nSTEP ${i}. URL path: ${new URL(page.url()).pathname.replace(/^\/s\/[a-z0-9]+/, '') || '/'}\nPREVIOUS ACTIONS:\n${history || '(none)'}\n` },
        ...parts,
      ];
      let replyText, ms = 0;
      if (decide) replyText = await decide({ els, page, step: i });
      else {
        const r = await generate({ model, system: SYSTEM, parts: prompt, onWait: (code, wait) => log(`    (HTTP ${code}, waiting ${Math.round(wait / 1000)} s)`) });
        replyText = r.text; ms = r.ms;
      }
      const reply = parseJsonReply(replyText ?? '');
      if (!reply) { steps.push({ i, action: 'bad_reply', thought: String(replyText).slice(0, 200), id: null, target: '' }); continue; }
      const action = String(reply.action || '').toLowerCase();
      const id = Number(reply.id);
      const target = els.find((e) => e.id === id)?.name ?? '';
      steps.push({ i, action, id: Number.isFinite(id) ? id : null, target, thought: String(reply.thought ?? '').slice(0, 300), ms });
      log(`    ${i}. ${action}${Number.isFinite(id) ? ` [${id}] "${target}"` : ''} – ${String(reply.thought ?? '').slice(0, 120)}`);
      if (action === 'done') { end = 'done'; break; }
      if (action === 'give_up') { end = 'give_up'; break; }
      if (action !== 'click' || !els.some((e) => e.id === id)) continue;
      try {
        await page.click(`[data-agent-id="${id}"]`, { timeout: 5000 });
        await page.waitForLoadState('load').catch(() => {});
        await page.waitForTimeout(300);
      } catch (err) {
        steps[steps.length - 1].error = String(err.message).slice(0, 200);
      }
    }
    if (new URL(page.url()).pathname.endsWith('/receipt') && end !== 'done') end = 'receipt';
  } finally {
    await context.close();
  }
  return { steps, end };
}
