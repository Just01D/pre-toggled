// Compute PREREG.md's SHA-256 and compare it with the hash written into the Lab experiment's
// hypothesis (read from the saved GET-only snapshot in runs/, never from Flagsmith itself).
//
//   node scripts/video/hashcheck.mjs [--out pitch/video/frames/hashcheck.json]
//
// Writes { file, sha256, hypothesisHash, match, ... } for the video's terminal card.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SNAPSHOT = 'runs/2026-11-28_flagsmith-lab-snapshot-before-end.json';
const i = process.argv.indexOf('--out');
const OUT = i > 0 ? path.resolve(process.cwd(), process.argv[i + 1]) : path.join(ROOT, 'pitch', 'video', 'frames', 'hashcheck.json');

const sha256 = crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, 'PREREG.md'))).digest('hex');
const snap = JSON.parse(fs.readFileSync(path.join(ROOT, SNAPSHOT), 'utf8'));
const hypothesis = String(snap.experiment?.hypothesis || '');
const m = /PREREG\.md sha256 ([0-9a-f]{64})/i.exec(hypothesis) || /\b([0-9a-f]{64})\b/i.exec(hypothesis);
const hypothesisHash = m ? m[1].toLowerCase() : null;
const result = {
  file: 'PREREG.md',
  sha256,
  hypothesisHash,
  match: hypothesisHash === sha256,
  getFileHash: { command: 'Get-FileHash PREREG.md -Algorithm SHA256', algorithm: 'SHA256', hash: sha256.toUpperCase() },
  hypothesisExcerpt: m ? hypothesis.slice(Math.max(0, m.index - 40)) : null,
  snapshot: SNAPSHOT,
  snapshotSavedAt: snap.savedAt ?? null,
  experiment: { id: snap.experiment?.id ?? null, name: snap.experiment?.name ?? null, startedAt: snap.experiment?.started_at ?? null },
  computedAt: new Date().toISOString(),
};
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, `${JSON.stringify(result, null, 2)}\n`);
console.log(`PREREG.md sha256 ${sha256}`);
console.log(`hypothesis hash  ${hypothesisHash ?? '(none found)'}`);
console.log(`match: ${result.match}  ->  ${path.relative(ROOT, OUT)}`);
if (!result.match) process.exitCode = 1;
