// Start the store by hand and print one link per checkout version, to look at it in a browser.
import { createStore, VARIANTS } from './store.mjs';

const store = createStore();
const port = await store.listen(Number(process.env.PORT) || 4173);
for (const variant of VARIANTS) {
  const sid = store.newSession({ variant, brief: 'only', meta: { manual: true } });
  console.log(`${variant.padEnd(13)} http://127.0.0.1:${port}/s/${sid}`);
}
console.log('Press Ctrl+C to stop.');
