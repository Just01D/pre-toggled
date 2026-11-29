// Check what Flagsmith serves before (and after) the experiment starts, without recording exposures.
// Usage: npm run check:flags
import { randomUUID } from 'node:crypto';
import { Flagsmith } from '@flagsmith/nodejs';
import { FLAG, parseArmValue } from '../src/arms.mjs';

const base = (process.env.FLAGSMITH_URL || 'http://localhost:18000').replace(/\/+$/, '');
const envName = (process.argv[2] || 'lab').toLowerCase();
const key = envName === 'lab' ? process.env.FLAGSMITH_SERVER_KEY : process.env[`FLAGSMITH_SERVER_KEY_${envName.toUpperCase()}`];
console.log(`Environment: ${envName}`);
const fs = new Flagsmith({ environmentKey: key, apiUrl: `${base}/api/v1/` });

const cases = [
  ['AI shopper', { shopper: 'agent', source: 'lab', brief: 'only' }],
  ['human', { shopper: 'human' }],
  ['no shopper trait', {}],
];
for (const [label, traits] of cases) {
  for (let i = 0; i < 4; i++) {
    const id = `check_${randomUUID()}`;
    const flags = await fs.getIdentityFlags(id, traits);
    const f = flags.getFlag(FLAG);
    const arm = parseArmValue(f.value)?.arm ?? '(not an arm value)';
    console.log(`${label.padEnd(17)} enabled=${f.enabled} arm=${arm.padEnd(14)} variant=${String(f.variant ?? '-').padEnd(14)} inExperiment=${Boolean(f.experiment?.inExperiment)} reason=${f.reason ?? '-'}`);
    if (label !== 'AI shopper') break;
  }
}
await fs.close();
