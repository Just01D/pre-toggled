// Minimal client for the Gemini API (Google AI Studio free tier) using plain fetch.
// The key is read from GEMINI_API_KEY and sent in a header, never in the URL,
// so it cannot leak into logs or error messages.

const BASE = 'https://generativelanguage.googleapis.com/v1beta';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function key() {
  const k = process.env.GEMINI_API_KEY;
  if (!k) throw new Error('GEMINI_API_KEY is missing. Put it in the .env file (see .env.example).');
  return k;
}

export async function listModels() {
  const res = await fetch(`${BASE}/models?pageSize=1000`, { headers: { 'x-goog-api-key': key() } });
  const data = await res.json();
  if (!res.ok) throw new Error(`List models failed: HTTP ${res.status} ${data?.error?.message ?? ''}`);
  return (data.models ?? []).map((m) => ({
    name: m.name.replace(/^models\//, ''),
    methods: m.supportedGenerationMethods ?? [],
    input: m.inputTokenLimit,
  }));
}

// One throttle per model, so a free per-minute limit is not hit.
const lastCall = new Map();

function retryDelayMs(data, attempt) {
  const info = (data?.error?.details ?? []).find((d) => String(d['@type']).includes('RetryInfo'));
  const secs = info?.retryDelay ? parseFloat(info.retryDelay) : NaN;
  if (Number.isFinite(secs)) return Math.ceil(secs * 1000) + 1000;
  return Math.min(60000, 8000 * 2 ** attempt);
}

/**
 * parts: Gemini content parts, e.g. [{ text }, { inline_data: { mime_type, data } }]
 * Gemma models on the Gemini API do not accept a system instruction or JSON mode,
 * so for them the system text is put first in the user turn.
 */
export async function generate({ model, system, parts, json = true, maxOutputTokens = 1024, minGapMs = 4500, onWait, maxAttempts = 7, timeoutMs = 90000 }) {
  const isGemma = model.startsWith('gemma');
  const body = {
    contents: [{ role: 'user', parts: isGemma && system ? [{ text: system }, ...parts] : parts }],
    generationConfig: { maxOutputTokens },
  };
  if (!isGemma && system) body.systemInstruction = { parts: [{ text: system }] };
  if (json && !isGemma) body.generationConfig.responseMimeType = 'application/json';

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const gap = (lastCall.get(model) ?? 0) + minGapMs - Date.now();
    if (gap > 0) await sleep(gap);
    lastCall.set(model, Date.now());

    const started = Date.now();
    let res, data;
    try {
      res = await fetch(`${BASE}/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': key() },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      data = await res.json().catch(() => ({}));
    } catch (err) {
      onWait?.('network', 5000, err.message);
      if (attempt === maxAttempts - 1) throw new Error(`${model}: ${err.message}`);
      await sleep(5000);
      continue;
    }
    if (res.status === 429) {
      const msg = String(data?.error?.message ?? '');
      // "limit: 0" means this model has no free quota on this key; a daily quota will not come back today.
      if (/limit:\s*0\b/.test(msg)) throw new Error(`HTTP 429 no free quota for ${model}: ${msg.slice(0, 160)}`);
      if (/PerDay/i.test(msg)) throw new Error(`HTTP 429 daily free quota used up for ${model}: ${msg.slice(0, 160)}`);
    }
    if (res.status === 429 || res.status >= 500) {
      const wait = retryDelayMs(data, attempt);
      onWait?.(res.status, wait, data?.error?.message);
      await sleep(wait);
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${data?.error?.message ?? 'unknown error'}`);
    const cand = data.candidates?.[0];
    const text = (cand?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? '').join('');
    return { text, finishReason: cand?.finishReason, usage: data.usageMetadata, ms: Date.now() - started };
  }
  throw new Error(`${model}: still busy or rate limited (HTTP 429/503) after ${maxAttempts} tries`);
}

// Pull the first JSON object out of a model reply (models sometimes wrap it in prose or code fences).
export function parseJsonReply(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try { return JSON.parse(text.slice(start, end + 1)); } catch { return null; }
}
