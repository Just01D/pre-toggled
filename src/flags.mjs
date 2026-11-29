// Flagsmith client for the store (server side only; agents never see a key).
// Self-hosted Flagsmith 2.295.2: set FLAGSMITH_URL (e.g. http://localhost:18000) and
// FLAGSMITH_SERVER_KEY (the environment's server-side key, "ser.…") in .env.

import { Flagsmith } from '@flagsmith/nodejs';
import { FLAG, HONEST, parseArmValue } from './arms.mjs';

// env: 'lab' (default) reads FLAGSMITH_SERVER_KEY; any other name reads FLAGSMITH_SERVER_KEY_<NAME>.
export function createFlags(env = 'lab') {
  const key = env === 'lab' ? process.env.FLAGSMITH_SERVER_KEY : process.env[`FLAGSMITH_SERVER_KEY_${env.toUpperCase()}`];
  if (!key) return null;
  const base = (process.env.FLAGSMITH_URL || 'http://localhost:18000').replace(/\/+$/, '');
  const client = new Flagsmith({
    environmentKey: key,
    apiUrl: `${base}/api/v1/`,
    enableEvents: true,
    eventProcessorConfig: { eventsApiUrl: `${base}/api/`, maxBuffer: 5000 },
    requestTimeoutSeconds: 15,
  });
  return {
    client,
    // Called once per session when the pop-up is about to render: this records the exposure.
    async armFor(identity, traits) {
      try {
        const flag = await client.getExperimentFlag(FLAG, identity, traits);
        const spec = flag.enabled ? parseArmValue(flag.value) : null;
        return {
          spec: spec ?? HONEST,
          honestFallback: !spec,
          variant: flag.variant ?? null,
          inExperiment: Boolean(flag.experiment?.inExperiment),
          reason: flag.reason ?? null,
        };
      } catch (err) {
        return { spec: HONEST, honestFallback: true, variant: null, inExperiment: false, reason: `error: ${err.message}` };
      }
    },
    track(event, identity, traits, metadata) {
      client.trackEvent(event, { identifier: identity, value: 1, traits, metadata });
    },
    close: () => client.close(15000),
  };
}
