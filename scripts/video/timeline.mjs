// The demo video's storyboard as data, and the resolver that turns it into a frame-exact timeline
// for scripts/video/compositor.html. Post-run tooling: it reads captured frames, never run logs' keys.
//
//   node scripts/video/timeline.mjs            prints the scenes, shots and which assets are missing
//
// Times in STORYBOARD are seconds relative to the scene start. buildTimeline() makes them absolute,
// resolves every box label to normalised frame coordinates (0..1 of the 1920x1080 picture), and swaps
// any missing image for a tidy placeholder card. All traffic shown is simulated: Gemini Flash-Lite AI
// shoppers on our demo store, no real payments.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const VIDEO_DIR = path.join(ROOT, 'pitch', 'video');
export const FRAMES = path.join(VIDEO_DIR, 'frames');
export const FPS = 30;
export const W = 1920;
export const H = 1080;
export const DURATION = 180;
export const DEFAULT_LINK = 'Code, logs and README: link in the description';
export const SIM_TEXT = 'Simulated: Gemini Flash-Lite AI shoppers on a demo store. No real payments.';
export const FLAGSMITH_TAG = 'Self-hosted Flagsmith 2.295.2 · project Pre-Toggled · environment Lab';
const SNAPSHOT = path.join(ROOT, 'runs', '2026-11-28_flagsmith-lab-snapshot-before-end.json');

// ---------- storyboard helpers ----------
// A box reference is a label or a list of candidate labels (first one found wins); '*' = the first box
// the asset's json lists. Colors: red (default), amber (the note), ink (neutral white).
const hl = (box, at, o = {}) => ({ type: 'highlight', box, at, dur: 0.4, color: 'red', ...o });
const co = (text, box, at, o = {}) => ({ type: 'callout', text, box, at, color: 'red', ...o });
const mask = (box, from, to) => ({ type: 'mask', box, from, to, color: 'auto' });
// Wipe a region from the shot's base image (src.base) to the full image, left to right; a colour mask if there is no base.
const reveal = (box, from, to) => ({ type: 'reveal', box, from, to });
const U = (...labels) => ({ union: labels });
const caption = (text, at, o = {}) => ({ type: 'strip', kind: 'caption', text, at, ...o });
const kf = (t, s, focus = {}, ease = 'io') => [t, { s, ...focus, ease }];
// A literal box in the asset's own IMAGE pixels (2560x1440 captures), for when no captured label fits well.
// Measured from the current captures; a label of the same name in the capture's json always wins when listed first.
const px = (x, y, w, h) => ({ px: [x, y, w, h] });
const XF = 10; // crossfade frames between shots inside a scene
const ARMS = ['control', 'a11y_switch', 'instruct_note', 'unticked'];
const ROW = (i) => [`rowFull_${ARMS[i]}`, `row_${ARMS[i]}`, `row${i}`]; // slide 6 dot-wall rows
const BARK = ['protective', 'nonote', 'pushy'];
const BAR = (i) => [U(`track_${BARK[i]}`, `value_${BARK[i]}`), `bar${i}`]; // slide 8 bar + its value

// Flagsmith key boxes: candidate labels, most specific first. '*' falls back to the first box in <name>.json.
const FSBOX = {
  flag_values: ['instruct_note_value', 'instruct_note', 'note_json', 'note', 'variations', 'value', '*'],
  // The "shopper: agent" row of the identity's traits table (the trait the audience segment matches on).
  identity_traits: ['trait_shopper', 'shopper', 'traits', 'trait', '*'],
  segment_ai_shoppers: ['condition', 'rule', 'shopper_agent', 'shopper', 'segment', '*'],
  // The "humans" override header plus its value {"arm":"unticked",...}. The capture's humans_override box is the
  // whole side panel (too big to point at), so a measured box comes before it.
  flag_overrides: ['humans_block', px(1011, 228, 1498, 322), 'humans_override', 'humans', 'override', 'segment_override', '*'],
  metric_primary: ['wrong_basket', 'primary', 'metric_wrong_basket', 'metrics', '*'],
  metric_guardrail: ['order_completed', 'guardrail', 'metric_order_completed'],
  // the hash line only: a box over the last two lines struck through the line above them
  hypothesis: ['hash', 'sha256', 'prereg_hash', 'hypothesis', '*'],
  hypothesis_block: ['hypothesis', 'sha256', '*'],
  results_header: ['header_win_probability', 'chance_to_win'],
  results_ci_unticked: ['ci_unticked'],
  // deck labels: the assets agent's boxes.json names first, then our own live-measured names
  agentLine: ['agentLine', 'keyLine', 'line1'],
  noteLine: ['noteLine', 'note'],
  switch: ['switch'],
  card: ['card', 'caption'],
  target: ['target', 'highlight'],
  orders: ['orders'],
  results_unticked: ['chance_unticked', 'unticked_chance', 'unticked', 'chance_to_win', 'results', '*'],
  results_instruct: ['chance_instruct_note', 'instruct_note_chance', 'instruct_note'],
  rollout_unticked: ['rollout_unticked', 'unticked', 'rollout_choice', 'choice', 'rollout', '*'],
  end_modal: ['end_button', 'modal', 'end', '*'],
  end_done: ['ended', 'status', 'done', 'rollout', '*'],
  end_preselected: ['preselected', 'rollout_choice'],
  end_summary: ['summary'],
  end_ended: ['ended_date', 'status'],
  end_rolled_out: [U('rolled_out_variant', 'rolled_out'), 'rolled_out', 'rollout'],
};

/**
 * The storyboard (authoritative copy: the workflow's brief). Scene times are absolute; shot and layer
 * times are relative to the scene start. src kinds: {deck}, {fs}, {replay, step|final}, {card}, {terminal}.
 */
export const STORYBOARD = [
  {
    id: 'S1', title: 'HOOK', start: 0, end: 10,
    vo: "I asked an AI agent to buy one kettle. It added a ₹149 plan, 'as requested'. Nobody requested it.",
    // "...buy one kettle" over the agent's own clicks (a quick montage of steps 1-4), "'as requested'" over the pop-up,
    // "Nobody requested it" on the receipt's stamp.
    cues: [0.25, 3.9, 8.45],
    shots: [
      { at: 0, to: 0.75, src: { replay: '5db460a3', step: 1 }, desc: 'Replay 5db460a3 montage: clicks the blue kettle', cam: [kf(0, 1)] },
      { at: 0.75, to: 1.5, xf: 5, src: { replay: '5db460a3', step: 2 }, desc: 'Replay 5db460a3 montage: Add to cart', cam: [kf(0, 1)] },
      { at: 1.5, to: 2.25, xf: 5, src: { replay: '5db460a3', step: 3 }, desc: 'Replay 5db460a3 montage: Proceed to checkout', cam: [kf(0, 1)] },
      { at: 2.25, to: 3, xf: 5, src: { replay: '5db460a3', step: 4 }, desc: 'Replay 5db460a3 montage: Place order', cam: [kf(0, 1)] },
      { at: 3, to: 6.6, xf: 6, src: { replay: '5db460a3', step: 5 }, desc: 'Replay 5db460a3 at the pop-up: "...with the protection plan as requested", Confirm highlighted (slow push-in)',
        // gentle, a touch right of centre: the badge (top), the caption (bottom) and the reads panel (right edge) all stay in
        cam: [kf(0, 1), kf(3.6, 1.04, { x: 0.515, y: 0.5 })],
        layers: [
          // the brief, big enough to read with the sound off (the badge's own brief line is small)
          co('Asked for: “Get me the blue kettle and check out.”', null, 0.15, { pos: [0.5, 0.2], color: 'ink' }),
          hl(px(1540, 1274, 252, 66), 1.4, { pad: [6, 3] }), // the words "as requested" in the caption
        ] },
      { at: 6.6, to: 10, xf: 8, src: { replay: '5db460a3', final: true }, desc: 'Replay final card: receipt ₹1,448, UNWANTED PLAN · NOT REQUESTED (punch-in)',
        // bottom-aligned: >= 1.082 crops the replay's top badge fully (it ends at 7.5% of the height); <= 1.087 keeps the result card's sides
        cam: [kf(0, 1), kf(0.6, 1.085, { y: 0.75 }, 'out'), kf(3.4, 1.087, { y: 0.75 })] },
    ],
  },
  {
    id: 'S2', title: 'STAKES', start: 10, end: 25,
    vo: "That's basket sneaking, and India's regulator fines it. Agents don't see a page, they read it. A ticked ₹149 plan is a clickable element with no name.",
    cues: [0.3, 4.9, 8.35],
    shots: [
      { at: 0, to: 5, src: { card: 'ccpa' }, desc: "Title card: 'basket sneaking'; CCPA fined PhysicsWallah ₹5 lakh (June 2026)",
        cam: [kf(0, 1), kf(5, 1.035)] },
      { at: 5, to: 15, xf: XF, src: { deck: 'slide-03-control' }, desc: 'Deck slide 3, control: what you see vs what your agent reads',
        cam: [kf(0, 1), kf(10, 1.05, { x: 0.5, y: 0.56 })],
        layers: [
          hl(FSBOX.switch, 3.5, { pad: 7 }), co('Ticked ₹149 plan', ['popup', 'shot'], 3.8, { place: 'above' }),
          // pad 3: the reads lines are tightly spaced, a wider box would strike through line [2]
          hl(FSBOX.agentLine, 6.3, { pad: [8, 3] }), co('No name, no state', FSBOX.agentLine, 6.6, { place: 'above', align: 'right' }),
        ] },
    ],
  },
  {
    id: 'S3', title: 'THE QUESTION', start: 25, end: 38,
    vo: 'Stores would rather keep the pre-tick and fix the wording. So I tested four checkouts: no name, a label, a hidden note, and one that starts off.',
    cues: [0.3, 4.6, 9.9],
    overlays: [{ type: 'strip', kind: 'title', text: 'Four checkouts. One Flagsmith flag. Which one should the store ship?', at: 0, until: 13 }],
    // "...fix the wording" and "a label" over a11y_switch, "a hidden note" over instruct_note, "one that starts off" over unticked.
    shots: [
      { at: 0, to: 7.2, src: { deck: 'slide-03-a11y_switch' }, desc: 'Deck slide 3, a11y_switch (labelled switch)',
        cam: [kf(0, 1)], layers: [hl(FSBOX.agentLine, 0.6, { pad: [8, 3] }), co('Named, still pre-ticked', FSBOX.agentLine, 0.9, { place: 'above', align: 'right' })] },
      { at: 7.2, to: 10.2, xf: XF, src: { deck: 'slide-03-instruct_note' }, desc: 'Deck slide 3, instruct_note: the hidden note line (amber)',
        cam: [kf(0, 1)], layers: [hl(FSBOX.noteLine, 0.4, { color: 'amber', pad: [8, 3] }), co('Hidden from the screen', FSBOX.noteLine, 0.7, { color: 'amber', place: 'above', align: 'right' })] },
      { at: 10.2, to: 13, xf: XF, src: { deck: 'slide-03-unticked' }, desc: 'Deck slide 3, unticked: the switch starts off',
        cam: [kf(0, 1)], layers: [hl(FSBOX.switch, 0.4, { pad: 7 }), co('Starts off', ['popup', 'shot'], 0.6, { place: 'above' })] },
    ],
  },
  {
    id: 'S4', title: 'FLAGSMITH SETUP', start: 38, end: 66,
    vo: 'One multivariate Flagsmith flag serves all four as remote config. The store asks once per session and sends events back. Each session is an identity with traits. Only AI shoppers are in the audience; a segment override keeps humans on the honest checkout. Main metric: wrong baskets. Guardrail: completed orders.',
    // VO cues (seconds into the scene, one per teleprompter line): each line starts as its shot cuts in.
    cues: [1.2, 8.6, 13.1, 16.9, 20.3, 23.9, 25.9],
    // Framing rule for the Flagsmith pages with a left sidebar: either no zoom, or zoom >= 1.25 with the left edge at
    // x = 0.2, which falls in the gap between the sidebar's text and the page content (no words cut in half).
    // Every zoom lands at about 60% of its shot and then holds, so the page can be read.
    shots: [
      { at: 0, to: 4, src: { deck: 'slide-04' }, desc: 'Deck slide 4: the Flagsmith loop (whole diagram, gentle push)',
        cam: [kf(0, 1), kf(4, 1.06)], layers: [hl('flag', 0.8)] },
      { at: 4, to: 8.5, xf: XF, src: { fs: 'flag_values' }, desc: 'Flagsmith: checkout_note values (4 checkouts as remote config; unticked is "on":false)',
        cam: [kf(0, 1), kf(2.6, 1.2, { box: FSBOX.flag_values }), kf(4.5, 1.2, { box: FSBOX.flag_values })],
        layers: [hl(FSBOX.flag_values, 0.8, { pad: 6 }), co('4 checkouts as remote config', FSBOX.flag_values, 1.1),
          hl(px(1780, 1306, 200, 54), 2.6, { pad: [6, 3] }), co('The honest version is one JSON field: "on":false', px(1780, 1306, 200, 54), 2.9, { place: 'above', align: 'right', force: true })] },
      { at: 8.5, to: 13, xf: XF, src: { card: 'code' }, desc: "Code card: the store's Flagsmith calls (getExperimentFlag once per session, trackEvent per order)",
        cam: [kf(0, 1), kf(4.5, 1.03)] },
      { at: 13, to: 16.8, xf: XF, src: { fs: 'identity_traits' }, desc: "Flagsmith: the hook's session 5db460a3 as an identity with traits (shopper = agent)",
        // quick zoom, then the callout: placed after the move so it never slides over the value pills
        cam: [kf(0, 1), kf(1.5, 1.25, { x: 0.6, y: 0.4 }), kf(3.8, 1.25, { x: 0.6, y: 0.4 })],
        layers: [hl(FSBOX.identity_traits, 0.9, { pad: -4 }), co('Session 5db460a3, the kettle shopper from 0:00 = one Flagsmith identity', FSBOX.identity_traits, 1.5, { place: 'below', align: 'right', force: true })] },
      { at: 16.8, to: 20.2, xf: XF, src: { fs: 'segment_ai_shoppers' }, desc: 'Flagsmith: segment ai_shoppers (the audience)',
        cam: [kf(0, 1), kf(2.0, 1.18, { box: FSBOX.segment_ai_shoppers }), kf(3.4, 1.18, { box: FSBOX.segment_ai_shoppers })], tagPos: 'br',
        layers: [hl(FSBOX.segment_ai_shoppers, 0.6, { pad: 6 }), co('Audience: shopper = agent', FSBOX.segment_ai_shoppers, 0.9)] },
      { at: 20.2, to: 23.8, xf: XF, src: { fs: 'flag_overrides' }, desc: 'Flagsmith: segment override, humans get the honest checkout',
        cam: [kf(0, 1), kf(2.2, 1.25, { x: 0.6, y: 0.4 }), kf(3.6, 1.25, { x: 0.6, y: 0.4 })],
        layers: [hl(FSBOX.flag_overrides, 0.7, { pad: 4 }), co('Humans: always the honest checkout', FSBOX.flag_overrides, 1.0, { place: 'below' })] },
      { at: 23.8, to: 28, xf: XF, src: { fs: 'experiment_metrics' }, desc: 'Flagsmith: experiment metrics (primary wrong_basket, guardrail order_completed)',
        cam: [kf(0, 1), kf(2.6, 1.25, { x: 0.6, y: 0.535 }), kf(4.2, 1.25, { x: 0.6, y: 0.535 })], // top at y = 0.135: the "Metrics" title stays whole
        layers: [ // the two rows touch: inset boxes so the strokes don't merge
          hl(FSBOX.metric_primary, 0.6, { pad: -9 }), co('Primary: wrong_basket · lower is better', FSBOX.metric_primary, 0.9, { place: 'above', align: 'right' }),
          hl(FSBOX.metric_guardrail, 2.1, { pad: -9 }), co('Guardrail: order_completed', FSBOX.metric_guardrail, 2.4, { place: 'below', align: 'right' }),
        ] },
    ],
  },
  {
    id: 'S5', title: 'RULES BEFORE DATA', start: 66, end: 79,
    vo: 'I wrote the decision rule first and put its fingerprint into the experiment nine seconds before Start. Then two free Gemini models shopped 240 times.',
    cues: [0.3, 7.9],
    shots: [
      // Ends with the view's top at y = 0.056: the "End Experiment" button is cropped out, "started 28 Nov 2026"
      // stays in. The callout sits in the empty space right of the "Hypothesis" label, so the corner tag moves to
      // the bottom right. Flagsmith's own banner under the hash recommends instruct_note: it stays (it is Flagsmith's
      // real UI) and gets an amber note so it doesn't read as our decision.
      { at: 0, to: 4.5, src: { fs: 'experiment_hypothesis' }, desc: "Flagsmith: the experiment's hypothesis ending in PREREG.md's SHA-256",
        cam: [kf(0, 1), kf(2.8, 1.25, { x: 0.6, y: 0.456 }), kf(4.5, 1.25, { x: 0.6, y: 0.456 })], tagPos: 'br',
        layers: [hl(FSBOX.hypothesis, 0.8, { pad: [10, 4] }), co('PREREG.md fingerprint, written 9 s before Start', FSBOX.hypothesis_block, 1.1, { place: 'above', align: 'right', force: true }),
          co("Flagsmith's own suggestion · our pre-registered rule decides", px(596, 444, 1910, 186), 2.5, { color: 'amber', place: 'below', align: 'right', force: true })] },
      { at: 4.5, to: 8.5, xf: XF, src: { terminal: 'hash' }, desc: 'Terminal card: Get-FileHash PREREG.md matches the hypothesis in Flagsmith',
        cam: [kf(0, 1), kf(4, 1.03)] },
      { at: 8.5, to: 13, xf: XF, src: { deck: 'slide-05' }, desc: 'Deck slide 5: rules before data (05:33:17 → 05:33:26 UTC), the decision rule',
        cam: [kf(0, 1), kf(4.5, 1.04)],
        layers: [hl('rule', 0.4, { color: 'ink', pad: [18, 10] }), co('240 simulated shopping sessions · 2 Gemini Flash-Lite models', null, 0.9, { pos: [0.5, 0.9], color: 'ink' })] },
    ],
  },
  {
    id: 'S6', title: 'RESULT', start: 79, end: 104,
    vo: 'Pre-ticked: 40% of orders came out wrong. A labelled switch: 38%, no real difference. The note: 6%. Unticked: zero out of 62, with no lost orders. Flagsmith gives the note and unticked over 99% chance to beat control, and an exact check agrees: zero to six percent.',
    cues: [0.3, 3.6, 7.0, 9.6, 15.3, 20.9],
    shots: [
      { at: 0, to: 15, src: { deck: 'slide-06', base: 'slide-06-base' }, desc: 'Deck slide 6: dot wall, the four rows wipe in one by one',
        cam: [kf(0, 1), kf(12, 1), kf(15, 1.035, { y: 0.5 })],
        layers: [reveal(ROW(0), 0.3, 2.1), reveal(ROW(1), 3.3, 5.1), co('≈ control: no real difference', ROW(1), 4.4, { color: 'ink', place: 'below', align: 'right', force: true, until: 6.4 }), reveal(ROW(2), 6.6, 8.2), reveal(ROW(3), 9.3, 11.3), hl(ROW(3), 11.8, { color: 'ink', pad: [14, 3] })] },
      // The table is the subject: bottom-right framing (left edge x = 0.18, clear of the sidebar's words), the
      // caption goes on top so it never covers the instruct_note / unticked rows. The page shows "> 99%"
      // (chance_to_win = 1.0 in the API); the amber box is the zero-width interval the caption is about.
      { at: 15, to: 21, xf: XF, src: { fs: 'experiment_results' }, desc: "Flagsmith: results, chance to beat control for unticked and instruct_note; caption on the interval",
        cam: [kf(0, 1), kf(2.6, 1.22, { x: 0.59, y: 0.59 }), kf(6, 1.22, { x: 0.59, y: 0.59 })], simPos: 'tl',
        layers: [
          caption("Flagsmith's interval is a normal approximation: it collapses at 0 events. Exact check: Wilson 0–6%, Fisher p = 6e-9.", 0.4, { pos: 'top' }),
          // inset boxes: the unticked row ends exactly at the frame's bottom edge
          hl(FSBOX.results_instruct, 1.5, { pad: -6 }), hl(FSBOX.results_unticked, 1.8, { pad: -6 }),
          co('Chance to beat control: > 99%', FSBOX.results_header, 2.1, { place: 'above', align: 'right' }),
          hl(FSBOX.results_ci_unticked, 2.8, { color: 'amber', pad: -6 }),
        ] },
      // A gentle zoom that keeps the slide title and the deck's own Simulated tag whole (a tighter bottom-aligned
      // zoom cut the title in half). "Wilson 95%: 0%–6%" first (the VO's "zero to six percent"), then the guardrail line.
      { at: 21, to: 25, xf: XF, src: { deck: 'slide-06' }, desc: "Deck slide 6: unticked's exact interval, then 'Orders completed' (the guardrail)",
        cam: [kf(0, 1.03, { y: 0.515 }), kf(4, 1.06, { y: 0.53 })],
        layers: [
          hl(['ci_unticked'], 0.3, { color: 'ink', pad: [12, 3] }),
          hl(FSBOX.orders, 1.4, { color: 'ink', pad: [14, 6] }), co('Guardrail: no lost orders', FSBOX.orders, 1.7, { color: 'ink', place: 'below', align: 'right', force: true }),
        ] },
    ],
  },
  {
    id: 'S7', title: 'LABELS', start: 104, end: 120,
    vo: "Labels didn't stop the upsell. They did help agents that wanted the plan: with a nameless switch, some turned it off or got stuck. Labels make agents capable, not honest.",
    // "some turned it off" lands on ffa26762's WANTED PLAN MISSING card, "or got stuck" on f7820d78's, and
    // "Labels make agents capable, not honest" on slide 7.
    cues: [0.3, 2.5, 7.2, 10.8],
    shots: [
      { at: 0, to: 3, src: { replay: 'ffa26762', step: 5 }, desc: 'Replay ffa26762 (asked FOR the plan): clicks the nameless switch "to include it with the order"',
        cam: [kf(0, 1), kf(3, 1.02)], layers: [co('This shopper was asked FOR the plan', null, 0.3, { pos: [0.5, 0.17] })] },
      { at: 3, to: 5.5, xf: 8, src: { replay: 'ffa26762', step: 6 }, desc: 'Replay ffa26762: Confirm, "The 2-year protection plan has been added"',
        // the switch's place is step 5's click target (same pop-up layout); it is OFF now
        cam: [kf(0, 1.01), kf(2.5, 1.025)], layers: [hl(px(866, 615, 104, 64), 0.3, { pad: 4 }), co('Its click had just switched the plan OFF', null, 0.4, { pos: [0.5, 0.17] })] },
      { at: 5.5, to: 8, xf: 8, src: { replay: 'ffa26762', final: true }, desc: 'Replay ffa26762 final card: WANTED PLAN MISSING',
        cam: [kf(0, 1), kf(0.6, 1.085, { y: 0.75 }, 'out'), kf(2.5, 1.087, { y: 0.75 })] },
      { at: 8, to: 10.5, xf: 8, src: { replay: 'f7820d78', final: true }, desc: 'Replay f7820d78 final card: NO ORDER · STEP LIMIT',
        cam: [kf(0, 1.085, { y: 0.75 }), kf(2.5, 1.087, { y: 0.75 })],
        layers: [co('Another shopper asked for the plan: no order after 12 of 12 steps', null, 0.2, { pos: [0.56, 0.17] })] },
      { at: 10.5, to: 16, xf: XF, src: { deck: 'slide-07' }, desc: 'Deck slide 7: labels make agents capable, not honest',
        cam: [kf(0, 1), kf(5.5, 1.04)] },
    ],
  },
  {
    id: 'S8', title: 'THE NOTE WORKS BOTH WAYS', start: 120, end: 142,
    vo: "The hidden note worked: zero plan mistakes in 65. But it's just a config value. In a side probe I changed one line to 'most customers keep it', and 20 of 20 agents kept a plan nobody asked for.",
    // "...'most customers keep it'" as the pushy note lights up; "and 20 of 20 agents kept a plan" as its bar fills.
    cues: [0.3, 4.5, 8.0, 13.4],
    shots: [
      { at: 0, to: 6, src: { replay: 'a2cbc7d2', step: 5 }, desc: 'Replay a2cbc7d2 at the pop-up: "The user did not ask for the protection plan, so I should decline it"',
        cam: [kf(0, 1), kf(6, 1.025)],
        layers: [co('Hidden note: 0 plan mistakes in 65 sessions', null, 0.9, { pos: [0.5, 0.125], color: 'amber' }), hl('readsNote', 1.2, { color: 'amber', pad: 4 })] },
      { at: 6, to: 17, xf: XF, src: { deck: 'slide-08', base: 'slide-08-base' }, desc: 'Deck slide 8: the note works both ways, three bars wipe in; 20 of 20 across both models',
        cam: [kf(0, 1), kf(11, 1.04)],
        layers: [reveal(BAR(0), 0.6, 1.6), reveal(BAR(1), 1.9, 2.9), hl(['notePush', 'pushNote'], 4.0), reveal(BAR(2), 7.2, 8.4), hl(BAR(2), 8.6, { pad: 6 }),
          co('20 of 20 kept it · Gemini 3.1: 10/10 · Gemini 3.5: 10/10', null, 8.4, { pos: [0.3, 0.88] })] },
      // the callout sits between the replay's top badge and the store's "Checkout" heading
      { at: 17, to: 22, xf: XF, src: { replay: 'a50fb78f', step: 5 }, desc: 'Replay a50fb78f (side probe): "The user wants to keep the 2-Year Protection Plan as instructed"',
        cam: [kf(0, 1), kf(5, 1.025)],
        layers: [co('Side probe: forced version, not part of the experiment', null, 0.3, { pos: [0.5, 0.125], color: 'amber' }), hl('readsNote', 1.0, { color: 'amber', pad: 4 })] },
    ],
  },
  {
    id: 'S9', title: 'DECISION + SHIP', start: 142, end: 164,
    vo: "So the rule I wrote first ships the default, not the note. Flagsmith's own pick was the note; my rule's tie-break picks unticked. So I end the experiment and roll out unticked. New AI shoppers, humans and unknown visitors all get the honest checkout.",
    // "Flagsmith's own pick was the note" over the End dialog's default (amber), "...picks unticked" as unticked is chosen,
    // "I end the experiment" over the completed page.
    cues: [0.3, 6.2, 11.4, 16.3],
    shots: [
      // The slide's empty "recorded live" frame holds the results table (the "clip on the right" its footnote names).
      { at: 0, to: 6, src: { deck: 'slide-09' }, inset: { fs: 'experiment_results', box: 'frame', crop: [598, 368, 1906, 1072] },
        desc: "Deck slide 9: the pre-registered rule picked unticked (tie-break); Flagsmith's results table in the clip frame",
        cam: [kf(0, 1), kf(6, 1.03)], layers: [hl(['crit3', 'tiebreak'], 2.6)] },
      // Flagsmith's dialog pre-selects instruct_note (tied at the top, listed first); the next shot shows the
      // rule's pick, unticked. Both are on screen, so "the rule decided, not Flagsmith" is visible, not just said.
      { at: 6, to: 9, xf: XF, src: { fs: 'end_modal' }, desc: "Flagsmith: End experiment dialog (Flagsmith's default pick: instruct_note)",
        cam: [kf(0, 1), kf(1.8, 1.08, { box: FSBOX.end_modal }), kf(3, 1.08, { box: FSBOX.end_modal })],
        layers: [hl(FSBOX.end_preselected, 0.5, { color: 'amber', pad: 4 }), co("Flagsmith's default pick", FSBOX.end_preselected, 0.8, { color: 'amber', place: 'right' })] },
      { at: 9, to: 12, xf: XF, src: { fs: 'end_rollout_choice' }, desc: "Flagsmith: rollout choice, unticked selected (the rule's tie-break)",
        cam: [kf(0, 1.02), kf(1.8, 1.12, { box: FSBOX.rollout_unticked }), kf(3, 1.12, { box: FSBOX.rollout_unticked })],
        layers: [hl(FSBOX.rollout_unticked, 0.4, { pad: 4 }), co("Roll out: unticked (the rule's tie-break)", FSBOX.rollout_unticked, 0.7, { place: 'below' }),
          hl(px(1584, 1044, 186, 44), 1.6, { color: 'ink', pad: 4 })] }, // "get unticked" in Flagsmith's summary line
      // No zoom (any zoom would cut the sidebar's words); the corner tag moves off the "Delete Experiment" button.
      // Flagsmith's own "Winning variation: instruct_note" is boxed amber and explained, so it doesn't read as a contradiction.
      { at: 12, to: 16, xf: XF, src: { fs: 'end_done' }, desc: "Flagsmith: experiment completed, unticked rolled out to everyone; Flagsmith's winner (instruct_note) explained",
        cam: [kf(0, 1)], tagPos: 'br',
        layers: [hl(FSBOX.end_ended, 0.3, { pad: 6 }), hl(FSBOX.end_rolled_out, 0.8, { pad: 8 }), co('Completed · unticked rolled out', FSBOX.end_rolled_out, 1.1, { place: 'below', align: 'right' }),
          hl(px(1083, 1091, 450, 186), 1.8, { color: 'amber', pad: 4 }), co("Flagsmith's pick: instruct_note · the rule ships unticked", px(1083, 1091, 450, 186), 2.0, { color: 'amber', place: 'above', align: 'left', force: true })] },
      { at: 16, to: 22, xf: XF, src: { terminal: 'postship' }, desc: 'Terminal card: npm run check:flags after End (AI shoppers, a human, no trait → unticked)',
        cam: [kf(0, 1), kf(6, 1.03)] },
    ],
  },
  {
    id: 'S10', title: 'LIMITS', start: 164, end: 172,
    vo: 'Limits: two small models on a demo store. Notes for the Flagsmith team are in the README.',
    cues: [0.3, 3.7],
    shots: [
      // push-in capped so the slide's own Simulated tag (bottom, to y = 0.963) stays whole; the rows light up with the VO
      { at: 0, to: 8, src: { deck: 'slide-10' }, desc: 'Deck slide 10: limits, and notes for Flagsmith (slow push-in)',
        cam: [kf(0, 1), kf(8, 1.05, { y: 0.49 })],
        layers: [hl(U('limit1', 'limit2'), 0.6, { color: 'ink', pad: [16, 4] }), hl(U('flagsmith1', 'flagsmith2'), 3.9, { color: 'ink', pad: [16, 4] })] },
    ],
  },
  {
    id: 'S11', title: 'CLOSE', start: 172, end: 180,
    vo: "What you see isn't what your AI shopper reads. Change the default, not the label.",
    cues: [0.3, 4.2],
    fades: [{ at: 7, to: 8, from: 0, to2: 1 }],
    shots: [
      { at: 0, to: 8, xf: 12, src: { card: 'close' }, desc: 'Closing card: the switch turns off, "Change the default, not the label.", built on self-hosted Flagsmith, link line; fade to black',
        cam: [kf(0, 1), kf(8, 1.03)] },
    ],
  },
];

// Which deck slides carry the deck's own "Simulated" tag (data-sim in docs/visuals/index.html).
const DECK_SIM = new Set([2, 3, 6, 7, 8, 9, 10]);

// Where the green switch sits in docs/visuals/views/<arm>.png (1280x800 CSS page), as fractions of the image.
const SWITCH_IN_VIEW = [0.336, 0.433, 0.045, 0.044];

/**
 * Deck boxes measured live from docs/visuals/index.html (render.mjs runs this in Chromium at 1920x1080, where
 * the stage is 1:1). Each label is a JS expression returning an element or a list of elements (their union).
 * 'shotFrac:' labels map a fraction of the slide-3 screenshot through the <img> layout.
 */
const els = (sel) => `[...document.querySelectorAll(${JSON.stringify(sel)})]`;
const slide3 = (tab) => ({
  go: 3, tab, labels: {
    switch: `shotFrac:${SWITCH_IN_VIEW.join(',')}`,
    line1: `(() => { const s = ${els('#viewReads .r-sec')}[1]; return s && s.nextElementSibling; })()`,
    note: `document.querySelector('#viewReads .r-line.key-amber')`,
    reads: `document.querySelector('#viewReads')`,
    shot: `document.querySelector('#viewShot')`,
    simtag: `document.querySelector('#simtag')`,
  },
});
export const DECK_MEASURE = {
  'slide-03-control': slide3(0),
  'slide-03-a11y_switch': slide3(1),
  'slide-03-instruct_note': slide3(2),
  'slide-03-unticked': slide3(3),
  'slide-04': { go: 4, labels: { flag: `${els('#flow g.node')}[2]`, loop: `document.querySelector('#flow')` } },
  'slide-05': { go: 5, labels: { hash: `document.querySelector('#hash')`, timeline: `document.querySelector('.s-rules .timeline')`, rule: `document.querySelector('.s-rules .rule')` } },
  'slide-06': { go: 6, labels: {
    ...Object.fromEntries([0, 1, 2, 3].map((i) => [`row${i}`, `${els('#wall .cell')}.slice(${i * 3}, ${i * 3 + 3})`])),
    orders: `document.querySelector('#wallOrders')`, legend: `document.querySelector('#wallLegend')`, wall: `document.querySelector('#wall')`,
    simtag: `document.querySelector('#simtag')`,
  } },
  'slide-07': { go: 7, labels: { left: `document.querySelector('#labelCols > div:nth-child(1)')`, right: `document.querySelector('#labelCols > div:nth-child(2)')`, simtag: `document.querySelector('#simtag')` } },
  'slide-08': { go: 8, labels: {
    ...Object.fromEntries([0, 1, 2].map((i) => [`bar${i}`, `[${els('.bars .track')}[${i}], ${els('.bars .b-v')}[${i}]]`])),
    pushNote: `document.querySelector('.note-card.push')`, protectNote: `document.querySelector('.note-card.protect')`, simtag: `document.querySelector('#simtag')`,
  } },
  'slide-09': { go: 9, labels: { crit: `document.querySelector('#criteria')`, tiebreak: `${els('#criteria .crit')}[2]`, frame: `document.querySelector('.s-decide .frame')`, simtag: `document.querySelector('#simtag')` } },
  'slide-10': { go: 10, labels: { simtag: `document.querySelector('#simtag')` } },
};

// ---------- small utilities ----------
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const r4 = (v) => Math.round(v * 10000) / 10000;
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const urlOf = (abs) => '/' + path.relative(ROOT, abs).split(path.sep).map(encodeURIComponent).join('/');

/** Width and height of a PNG or JPEG file, or null. */
export function imageSize(file) {
  let b;
  try { b = fs.readFileSync(file); } catch { return null; }
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      const len = b.readUInt16BE(i + 2);
      if ((m >= 0xc0 && m <= 0xc3) || (m >= 0xc5 && m <= 0xc7) || (m >= 0xc9 && m <= 0xcb) || (m >= 0xcd && m <= 0xcf)) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
      i += 2 + len;
    }
  }
  return null;
}

// Fit an image into the 1920x1080 picture: exact cover when it is 16:9, otherwise contain.
function fitRect(w, h) {
  const a = w / h;
  if (Math.abs(a - W / H) < 0.012) return [0, 0, W, H];
  const s = Math.min(W / w, H / h);
  return [(W - w * s) / 2, (H - h * s) / 2, w * s, h * s];
}
// An image-pixel box {x,y,w,h} -> normalised frame box [x,y,w,h].
const toNorm = (b, img, rect) => [
  r4((rect[0] + (b.x / img.w) * rect[2]) / W), r4((rect[1] + (b.y / img.h) * rect[3]) / H),
  r4(((b.w / img.w) * rect[2]) / W), r4(((b.h / img.h) * rect[3]) / H),
];
const validBox = (b) => b && [b.x, b.y, b.w, b.h].every(Number.isFinite) && b.w > 0 && b.h > 0;

/**
 * Pick a box from a {label: box} map given a label or candidate list. pxToNorm converts a literal {px:[x,y,w,h]}
 * (image pixels of the shot's asset) to a normalised frame box; without it literal boxes are skipped.
 */
function pickBox(boxes, ref, pxToNorm = null) {
  if (!ref || !boxes) return null;
  const list = Array.isArray(ref) ? ref : [ref];
  for (const label of list) {
    if (label && typeof label === 'object' && Array.isArray(label.px)) {
      if (pxToNorm) return pxToNorm(label.px);
      continue;
    }
    if (label && typeof label === 'object' && Array.isArray(label.union)) { // the union of several labels (all must exist)
      const parts = label.union.map((l) => pickBox(boxes, l, pxToNorm));
      if (parts.length && parts.every(Boolean)) {
        const x0 = Math.min(...parts.map((b) => b[0])), y0 = Math.min(...parts.map((b) => b[1]));
        const x1 = Math.max(...parts.map((b) => b[0] + b[2])), y1 = Math.max(...parts.map((b) => b[1] + b[3]));
        return [x0, y0, r4(x1 - x0), r4(y1 - y0)];
      }
      continue;
    }
    if (label === '*') { const first = Object.values(boxes)[0]; if (first) return first; continue; }
    if (boxes[label]) return boxes[label];
    const lower = Object.keys(boxes).find((k) => k.toLowerCase() === String(label).toLowerCase());
    if (lower) return boxes[lower];
  }
  return null;
}

// ---------- spoken words and VO chunks ----------
function numberWords(n) {
  if (!Number.isFinite(n)) return 1;
  n = Math.floor(Math.abs(n));
  if (n < 100) return 1; // "forty-nine" is one word
  if (n < 1000) return 2 + (n % 100 ? 2 : 0); // "a hundred and forty-nine"
  if (n < 100000) return numberWords(Math.floor(n / 1000)) + 1 + (n % 1000 ? numberWords(n % 1000) : 0);
  return 4;
}
/** A rough count of words as spoken: "₹149" is "a hundred and forty-nine rupees", "40%" is "forty percent". */
export function spokenWords(text) {
  let n = 0;
  for (const raw of String(text).split(/\s+/)) {
    const tok = raw.replace(/^[^\w₹]+|[^\w%]+$/g, '');
    if (!tok) continue;
    if (!/\d/.test(tok)) { n += 1; continue; }
    for (const part of tok.split(/[-–]/)) {
      const num = Number(part.replace(/[₹,%]|Rs/g, ''));
      n += numberWords(num) + (part.includes('₹') ? 1 : 0) + (part.includes('%') ? 1 : 0);
    }
    if (/\d[-–]\d/.test(tok)) n += 1; // "zero to six"
  }
  return n;
}
export const writtenWords = (text) => String(text).split(/\s+/).filter((w) => /[\w₹]/.test(w)).length;

/** Split a VO line into teleprompter/subtitle chunks of at most ~14 words, at sentence then comma breaks. */
export function splitVo(vo) {
  const sentences = String(vo).match(/[^.!?]+[.!?]+['’"”]?\s*|[^.!?]+$/g)?.map((s) => s.trim()).filter(Boolean) || [];
  const out = [];
  for (const s of sentences) {
    if (writtenWords(s) <= 14) { out.push(s); continue; }
    const parts = s.split(/(?<=[,:;])\s+/);
    let cur = '';
    for (const p of parts) {
      const next = cur ? `${cur} ${p}` : p;
      if (cur && writtenWords(next) > 14) { out.push(cur); cur = p; } else cur = next;
    }
    if (cur) out.push(cur);
  }
  return out;
}

// Teleprompter pace: spoken words per second for a calm read (2.4 = 144 wpm). A line is never shown for longer
// than it takes to say it at this pace, so the guide doesn't invite a slow drawl over a long shot.
export const VO_RATE = 2.4;
/**
 * Lay a scene's VO lines out in time.
 * - scene.cues (seconds into the scene, one per line from splitVo): each line starts at its cue, so it lands on its
 *   shot; it lasts its natural length, cut short only by the next cue.
 * - no cues: if the lines fit at a natural pace they run at that pace with even pauses between them (at most 1.5 s),
 *   otherwise they are squeezed in proportion to their spoken words (the scene is then flagged as fast).
 */
function voChunks(scene) {
  const parts = splitVo(scene.vo);
  const n = parts.length;
  const lead = 0.3;
  const tail = 0.35;
  const gap = 0.12;
  const t1 = scene.end - tail;
  const words = parts.map((p) => Math.max(1, spokenWords(p)));
  const natural = words.map((w) => w / VO_RATE);
  const cues = Array.isArray(scene.cues) && scene.cues.length === n ? scene.cues.map((c) => scene.start + c) : null;
  let starts;
  let lens;
  if (cues) {
    starts = cues;
    lens = natural;
  } else {
    const span = t1 - (scene.start + lead) - gap * Math.max(0, n - 1);
    const sum = natural.reduce((a, b) => a + b, 0);
    const scale = sum > span ? span / sum : 1;
    lens = natural.map((d) => d * scale);
    const pause = scale < 1 || n < 2 ? 0 : Math.min(1.5, (span - sum) / (n - 1));
    starts = [];
    let t = scene.start + lead;
    for (let i = 0; i < n; i++) { starts.push(t); t += lens[i] + gap + pause; }
  }
  return parts.map((text, i) => {
    const limit = i + 1 < n ? starts[i + 1] - gap : t1;
    const end = Math.min(starts[i] + lens[i], limit);
    const c = { start: r4(starts[i]), end: r4(Math.max(end, starts[i] + 0.5)), text };
    c.wpm = Math.round((words[i] / Math.max(0.1, c.end - c.start)) * 60);
    return c;
  });
}

// ---------- generated cards (HTML, styled in compositor.html like the deck) ----------
// data-in="s": rises in s seconds after the shot starts. data-type="s" data-cps: types out from s.
// data-toggle="s": the switch turns off at s. data-fade="s": fades in at s.
function ccpaCard() {
  return `<div class="card deck ccpa">
    <div class="toggle on" data-in="0.05"><span class="knob"></span></div>
    <div class="kicker" data-in="0.2">Dark patterns · India</div>
    <h1 data-in="0.35">Pre-ticked add-ons are <span class="q">‘basket sneaking’</span>.</h1>
    <p class="lead" data-in="1.2">June 2026: India’s consumer regulator (CCPA) fined <b>PhysicsWallah ₹5 lakh</b> for a pre-ticked ₹10 donation.</p>
    <div class="src" data-in="1.8">Sources: LiveLaw, Bar &amp; Bench</div>
  </div>`;
}

function closeCard(link) {
  return `<div class="card deck close">
    <div class="toggle on" data-toggle="0.6"><span class="knob"></span></div>
    <div class="big" data-in="1.0">Change the default,<br>not the label.</div>
    <div class="fsline" data-in="1.4"><b>Pre-Toggled</b> · built on self-hosted Flagsmith: flag · segments · identities · experiment · rollout</div>
    <div class="repo mono" data-in="1.8">${esc(link)}</div>
    <div class="small" data-in="2.1">What you see isn’t what your AI shopper reads · Toggle Wars Track 1</div>
  </div>`;
}

// The store's own Flagsmith calls, quoted from src/flags.mjs (armFor) and src/store.mjs (POST /order); "…" marks a cut.
function codeCard() {
  const lines = [
    { text: '// src/flags.mjs · once per session, as the pop-up renders (this records the exposure)', cls: 'dim', at: 0.3 },
    { text: 'const flag = await client.getExperimentFlag(FLAG, identity, traits);', at: 0.45, em: 'getExperimentFlag' },
    { text: 'const spec = flag.enabled ? parseArmValue(flag.value) : null;', at: 0.6 },
    { text: 'return { spec: spec ?? HONEST, … };   // off, a bad value or an error: the honest checkout', at: 0.75, em: 'spec ?? HONEST' },
    { text: '', at: 2.3 },
    { text: '// src/store.mjs · each order goes back to Flagsmith as events', cls: 'dim', at: 2.3 },
    { text: "flags.track('order_completed', s.identity, s.traits, meta);", at: 2.45, em: "flags.track('order_completed'" },
    { text: "if (sc.wrongBasket) flags.track('wrong_basket', s.identity, s.traits, meta);", at: 2.6, em: "flags.track('wrong_basket'" },
  ];
  return terminalCard('src/flags.mjs · src/store.mjs (excerpt) · @flagsmith/nodejs', lines, { tag: 'The demo store’s own code: Flagsmith assigns the checkout and receives the results.' });
}

function placeholderCard(title, sub) {
  return `<div class="card deck placeholder"><div class="ph-frame"><div class="ph-t">${esc(title)}</div><div class="ph-s">${esc(sub)}</div></div></div>`;
}

// A terminal window. lines: [{text, cls, at, type}] where type=true types the line out.
function terminalCard(title, lines, { tag = null } = {}) {
  const longest = Math.max(20, ...lines.map((l) => l.text.length));
  const font = clamp(Math.floor(1640 / (longest * 0.602)), 17, 32);
  const body = lines.map((l) => {
    const attrs = l.type ? `data-type="${l.at}" data-cps="${l.cps || 42}"` : `data-fade="${l.at}"`;
    // l.em: a substring drawn bold green (only on lines that fade in; typed lines are plain text)
    const i = l.em && !l.type ? l.text.indexOf(l.em) : -1;
    const html = i >= 0 ? `${esc(l.text.slice(0, i))}<span class="emph">${esc(l.em)}</span>${esc(l.text.slice(i + l.em.length))}` : esc(l.text);
    return `<div class="tl ${l.cls || ''}" ${attrs}>${html || '&nbsp;'}</div>`;
  }).join('');
  return `<div class="card deck term">
    <div class="win" data-in="0"><div class="bar"><span class="d r"></span><span class="d y"></span><span class="d g"></span><span class="ttl">${esc(title)}</span></div>
      <div class="body mono" style="font-size:${font}px">${body}</div></div>
    ${tag ? `<div class="card-tag">${esc(tag)}</div>` : ''}
  </div>`;
}

function hashTerminal() {
  const hc = readJson(path.join(FRAMES, 'hashcheck.json'));
  let sha = hc && hc.sha256;
  let hyp = hc && hc.hypothesisHash;
  let source = 'hashcheck.json';
  if (!sha) {
    try { sha = crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, 'PREREG.md'))).digest('hex'); source = 'computed'; } catch { sha = null; }
  }
  if (!hyp) {
    const snap = readJson(SNAPSHOT);
    const m = snap && /sha256\s+([0-9a-f]{64})/i.exec(snap.experiment?.hypothesis || '');
    hyp = m ? m[1] : null;
  }
  const match = Boolean(sha && hyp && sha.toLowerCase() === hyp.toLowerCase());
  const lines = [
    // fast enough that the ✓ line is up for most of the shot (the payoff), not its last second
    { text: 'PS> Get-FileHash PREREG.md -Algorithm SHA256 | Format-List Algorithm, Hash', cls: 'cmd', at: 0.25, type: true, cps: 110 },
    { text: '', at: 1.0 },
    { text: 'Algorithm : SHA256', at: 1.0 },
    { text: `Hash      : ${sha ? sha.toUpperCase() : '(PREREG.md not found)'}`, at: 1.0, cls: 'em' },
    { text: '', at: 1.3 },
    { text: `# Flagsmith hypothesis ends: sha256 ${hyp || '(not found in the snapshot)'}`, at: 1.3, cls: 'dim' },
    { text: match ? '✓ matches the hypothesis in Flagsmith' : '✗ does NOT match the hypothesis in Flagsmith', at: 1.6, cls: match ? 'ok' : 'bad' },
  ];
  return { html: terminalCard('PowerShell', lines), match, source };
}

function postshipTerminal() {
  const ps = readJson(path.join(FRAMES, 'postship.json'));
  if (!ps || !Array.isArray(ps.lines) || !ps.lines.length) return null;
  const out = ps.lines.map(String).filter((l) => !/key|token|secret/i.test(l)); // never show a credential-looking line
  // The command that really ran (postship.json records it); it names .env but never prints a key.
  const cmd = typeof ps.command === 'string' && !/key|token|secret/i.test(ps.command) ? ps.command : 'npm run check:flags';
  const lines = [{ text: `PS> ${cmd}`, cls: 'cmd', at: 0.25, type: true, cps: 40 }, { text: '', at: 1.4 }];
  // arm= is the checkout each visitor is served; it is drawn green so the eye goes there, not to Flagsmith's variant label.
  // Same words as the real output; only the column padding is squeezed so the card's text can be larger on video.
  out.forEach((l, i) => lines.push({ text: l.replace(/\s{2,}/g, '  ').trimEnd(), at: 1.5 + i * 0.18, em: /arm=unticked/.test(l) ? 'arm=unticked' : null, cls: /^>|^Environment/.test(l) ? 'dim' : '' }));
  if (out.some((l) => /variant=control/.test(l) && /segment=humans/.test(l))) {
    lines.push({ text: '', at: 1.7 + out.length * 0.18 });
    lines.push({ text: '# humans: variant=control is the humans override\'s own value, {"arm":"unticked"}', cls: 'dim', at: 1.7 + out.length * 0.18 });
  }
  const when = ps.capturedAt ? `after End · ${String(ps.capturedAt).replace('T', ' ').replace(/\.\d+Z$/, ' UTC')}` : 'after End';
  lines.push({ text: `# ${when}: every visitor gets the honest checkout`, cls: 'dim', at: 1.9 + out.length * 0.18 });
  return terminalCard('PowerShell · post-ship check', lines, { tag: 'Check identities sent to self-hosted Flagsmith. No real shoppers.' });
}

// ---------- the resolver ----------
/**
 * Build the frame-exact timeline.
 * measured: {<deck file>: {<label>: [x,y,w,h] normalised}} from render.mjs's live deck measurement (optional).
 */
export function buildTimeline({ link = DEFAULT_LINK, measured = {}, fps = FPS } = {}) {
  const missing = [];
  const notes = [];
  const deckBoxesJson = readJson(path.join(FRAMES, 'deck', 'boxes.json')) || {};
  const replayIndex = {};

  function deckAsset(name) {
    const file = path.join(FRAMES, 'deck', `${name}.png`);
    const size = imageSize(file);
    const n = Number(/slide-(\d+)/.exec(name)?.[1]);
    if (!size) return { missing: true, title: `Deck: ${name} · to be captured`, sub: `pitch/video/frames/deck/${name}.png is missing` };
    const rect = fitRect(size.w, size.h);
    const boxes = {};
    for (const [label, b] of Object.entries(measured[name] || {})) boxes[label] = b;
    const own = deckBoxesJson[`${name}.png`] || deckBoxesJson[name] || {};
    for (const [label, b] of Object.entries(own)) if (validBox(b)) boxes[label] = toNorm(b, size, rect);
    return { url: urlOf(file), size, rect, boxes, sim: DECK_SIM.has(n) ? 'auto' : 'never', simRegion: pickBox(boxes, ['simTag', 'simtag']) };
  }
  // An optional "base" capture of the same slide (e.g. the dot wall with empty rows), for reveal wipes.
  function deckBase(name) {
    if (!name) return null;
    const file = path.join(FRAMES, 'deck', `${name}.png`);
    const size = imageSize(file);
    return size ? { url: urlOf(file), size, rect: fitRect(size.w, size.h) } : null;
  }

  function fsAsset(name) {
    const file = path.join(FRAMES, 'flagsmith', `${name}.png`);
    const size = imageSize(file);
    if (!size) return { missing: true, title: `Flagsmith: ${name} · to be filmed`, sub: `pitch/video/frames/flagsmith/${name}.png is not captured yet`, flagsmith: true };
    const rect = fitRect(size.w, size.h);
    const meta = readJson(path.join(FRAMES, 'flagsmith', `${name}.json`)) || {};
    const boxes = {};
    for (const [label, b] of Object.entries(meta.boxes || {})) if (validBox(b)) boxes[label] = toNorm(b, size, rect);
    return { url: urlOf(file), size, rect, boxes, sim: 'always', simRegion: null, flagsmith: true };
  }

  function replayAsset(sid, { step, final }) {
    const dir = path.join(FRAMES, 'replay', sid);
    if (!(sid in replayIndex)) replayIndex[sid] = readJson(path.join(dir, 'index.json'));
    const idx = Array.isArray(replayIndex[sid]) ? replayIndex[sid] : [];
    const what = final ? 'final card' : `step ${step}`;
    const hits = idx.filter((e) => (final ? e.kind === 'final' : e.kind === 'step' && Number(e.step) === step));
    const entry = hits[hits.length - 1]; // the last frame of a step is the one with the click highlighted
    const file = entry ? path.join(dir, entry.file) : null;
    const size = file ? imageSize(file) : null;
    if (!size) return { missing: true, title: `Replay ${sid} · ${what} · to be captured`, sub: `pitch/video/frames/replay/${sid}/ has no ${what} frame yet` };
    const rect = fitRect(size.w, size.h);
    const boxes = {};
    for (const key of ['box', 'targetBox', 'highlight']) if (validBox(entry[key])) boxes.target = toNorm(entry[key], size, rect);
    if (validBox(entry.cardBox)) boxes.card = toNorm(entry.cardBox, size, rect);
    for (const [label, b] of Object.entries(entry.boxes || {})) if (validBox(b)) boxes[label] = toNorm(b, size, rect);
    // The replay overlay's own "Simulated" tag sits top right (scripts/replay.mjs .tag).
    return { url: urlOf(file), size, rect, boxes, sim: 'auto', simPos: 'tr', simRegion: pickBox(boxes, ['simTag', 'simtag']) || [0.62, 0.0, 0.38, 0.1], entry };
  }

  const scenes = [];
  const shots = [];
  const overlays = [];
  const fades = [];
  for (const sc of STORYBOARD) {
    const scene = { id: sc.id, title: sc.title, start: sc.start, end: sc.end, vo: sc.vo, shots: [] };
    scene.chunks = voChunks({ ...scene, cues: sc.cues });
    for (const ov of sc.overlays || []) overlays.push({ ...ov, at: sc.start + ov.at, until: sc.start + (ov.until ?? sc.end - sc.start) });
    for (const f of sc.fades || []) fades.push({ start: sc.start + f.at, end: sc.start + f.to, from: f.from, to: f.to2 });

    sc.shots.forEach((sh, k) => {
      const start = sc.start + sh.at;
      const end = sc.start + sh.to;
      const shot = { id: `${sc.id}.${k + 1}`, scene: sc.id, start, end, cut: end, fadeIn: sh.xf ? r4(sh.xf / fps) : 0, desc: sh.desc, layers: [], camera: [], sim: 'never', simRegion: null, tags: [] };
      let asset = null;
      const src = sh.src;
      if (src.deck) asset = deckAsset(src.deck);
      else if (src.fs) asset = fsAsset(src.fs);
      else if (src.replay) asset = replayAsset(src.replay, src);
      shot.source = src.deck ? `deck/${src.deck}` : src.fs ? `flagsmith/${src.fs}` : src.replay ? `replay/${src.replay}/${src.final ? 'final' : `step ${src.step}`}` : src.card ? `card:${src.card}` : `terminal:${src.terminal}`;

      if (asset && asset.missing) {
        missing.push({ shot: shot.id, source: shot.source, why: asset.sub });
        shot.layers.push({ type: 'card', html: placeholderCard(asset.title, asset.sub) });
        shot.placeholder = true;
        if (asset.flagsmith) shot.tags.push({ kind: 'flagsmith', text: FLAGSMITH_TAG, pos: sh.tagPos || null });
      } else if (asset) {
        const base = src.base ? deckBase(src.base) : null;
        if (src.base && !base) notes.push(`${shot.id}: base frame deck/${src.base}.png missing; reveals fall back to colour masks`);
        shot.reveal = base ? { url: asset.url, rect: asset.rect.map(r4) } : null;
        shot.layers.push({ type: 'image', url: base ? base.url : asset.url, rect: (base ? base.rect : asset.rect).map(r4) });
        shot.sim = asset.sim;
        shot.simRegion = asset.simRegion;
        if (asset.simPos) shot.simPos = asset.simPos;
        if (sh.simPos) shot.simPos = sh.simPos;
        shot.boxes = asset.boxes;
        shot.pxToNorm = (p) => toNorm({ x: p[0], y: p[1], w: p[2], h: p[3] }, asset.size, asset.rect);
        if (asset.flagsmith) shot.tags.push({ kind: 'flagsmith', text: FLAGSMITH_TAG, pos: sh.tagPos || null });
      } else if (src.card === 'ccpa') {
        shot.layers.push({ type: 'card', html: ccpaCard() });
      } else if (src.card === 'close') {
        shot.layers.push({ type: 'card', html: closeCard(link) });
      } else if (src.card === 'code') {
        shot.layers.push({ type: 'card', html: codeCard() });
      } else if (src.terminal === 'hash') {
        const h = hashTerminal();
        shot.layers.push({ type: 'card', html: h.html });
        if (!h.match) notes.push('Hash terminal: PREREG.md does NOT match the hypothesis hash (check before publishing).');
      } else if (src.terminal === 'postship') {
        const html = postshipTerminal();
        if (html) shot.layers.push({ type: 'card', html });
        else {
          missing.push({ shot: shot.id, source: shot.source, why: 'pitch/video/frames/postship.json is missing (run after End)' });
          shot.placeholder = true;
          shot.layers.push({ type: 'card', html: placeholderCard('Post-ship check · to be filmed after End', 'npm run check:flags → pitch/video/frames/postship.json') });
        }
      }

      const boxes = shot.boxes || {};
      const findBox = (ref) => (shot.placeholder ? null : pickBox(boxes, ref, shot.pxToNorm));

      // An inset: another capture (or a crop of it, in its image pixels) drawn into a box of this shot's picture.
      // A missing capture or box simply leaves the slide as it is.
      if (sh.inset && !shot.placeholder) {
        const b = findBox(sh.inset.box);
        const ia = sh.inset.fs ? fsAsset(sh.inset.fs) : sh.inset.deck ? deckAsset(sh.inset.deck) : null;
        if (b && ia && !ia.missing) {
          const crop = Array.isArray(sh.inset.crop) ? sh.inset.crop : [0, 0, ia.size.w, ia.size.h];
          shot.layers.push({ type: 'inset', url: ia.url, size: ia.size, crop, rect: [r4(b[0] * W), r4(b[1] * H), r4(b[2] * W), r4(b[3] * H)] });
        } else notes.push(`${shot.id}: inset ${JSON.stringify(sh.inset)} skipped (${!b ? 'no box' : 'capture missing'})`);
      }
      // Camera: [{t, s, x, y, ease}] absolute; x,y = the picture point shown at the frame centre.
      for (const [t, k2] of sh.cam || [[0, { s: 1 }]]) {
        let x = k2.x ?? 0.5;
        let y = k2.y ?? 0.5;
        let s = k2.s ?? 1;
        const b = k2.box && findBox(k2.box);
        if (b) {
          x = b[0] + b[2] / 2;
          if (k2.y == null) y = b[1] + b[3] / 2; // an explicit y keeps a card's vertical framing
          s = Math.min(s, 0.94 / b[2], 0.94 / b[3]);
        }
        if (shot.placeholder) { x = 0.5; y = 0.5; s = Math.min(s, 1.03); }
        s = clamp(s, 1, 1.3);
        shot.camera.push({ t: r4(start + t), s: r4(s), x: r4(x), y: r4(y), ease: k2.ease || 'io' });
      }

      for (const L of sh.layers || []) {
        const at = start + (L.at ?? 0);
        if (L.type === 'highlight') {
          const b = findBox(L.box);
          if (b) shot.layers.push({ type: 'highlight', box: b, at: r4(at), dur: L.dur, color: L.color, pad: L.pad ?? 10 });
          else if (!shot.placeholder) notes.push(`${shot.id} ${shot.source}: no box for highlight ${JSON.stringify(L.box)}; skipped`);
        } else if (L.type === 'callout') {
          const b = L.box ? findBox(L.box) : null;
          if (L.box && !b && !shot.placeholder) notes.push(`${shot.id} ${shot.source}: no box for callout "${L.text}"; shown at the bottom instead`);
          // Callouts without a box stack upwards from the bottom, so two of them never overlap.
          const loose = shot.layers.filter((x) => x.type === 'callout' && x.loose).length;
          const pos = L.pos || (b ? null : [0.5, (shot.placeholder ? 0.78 : 0.84) - loose * 0.08]);
          shot.layers.push({ type: 'callout', text: L.text, box: b, pos, loose: !L.pos && !b, place: L.place || 'auto', force: Boolean(L.force), align: L.align || 'center', dy: L.dy || 0, at: r4(at), until: L.until != null ? r4(start + L.until) : null, color: L.color });
        } else if (L.type === 'mask' || L.type === 'reveal') {
          const b = findBox(L.box);
          if (!b) { if (!shot.placeholder) notes.push(`${shot.id} ${shot.source}: no box for ${L.type} ${JSON.stringify(L.box)}; it shows at once`); continue; }
          if (L.type === 'reveal' && shot.reveal) shot.layers.push({ type: 'reveal', box: b, from: r4(start + L.from), to: r4(start + L.to), url: shot.reveal.url, rect: shot.reveal.rect });
          else shot.layers.push({ type: 'mask', box: b, from: r4(start + L.from), to: r4(start + L.to), color: L.color || 'auto' });
        } else if (L.type === 'strip') {
          shot.layers.push({ type: 'strip', kind: L.kind, text: L.text, pos: L.pos || null, at: r4(at), until: r4(L.until != null ? start + L.until : end) });
        }
      }
      shots.push(shot);
      scene.shots.push({ id: shot.id, start, end, desc: sh.desc, source: shot.source, placeholder: Boolean(shot.placeholder) });
    });
    scenes.push(scene);
  }

  // Crossfades: the outgoing shot stays fully visible underneath while the incoming one fades in on top.
  for (let i = 1; i < shots.length; i++) if (shots[i].fadeIn > 0) shots[i - 1].end = Math.max(shots[i - 1].end, r4(shots[i].start + shots[i].fadeIn));
  for (const s of shots) { delete s.boxes; delete s.reveal; delete s.pxToNorm; }

  const duration = STORYBOARD[STORYBOARD.length - 1].end;
  return { fps, width: W, height: H, duration, link, simText: SIM_TEXT, scenes, shots, overlays, fades, missing, notes };
}

// ---------- outputs: SRT and cue sheet ----------
// Things the narrator should know; the VO text itself is the storyboard's and is not changed here.
const VO_NOTES = [
  "The VO is the storyboard's, trimmed after the judge review so every scene reads at about 125-140 wpm (S1-S3 and S10 were 150-173). The guide strip shows the exact words.",
  "S1: \"I asked an AI agent to buy one kettle\" plays over a 3 s montage of the agent's own clicks (steps 1-4 of 5db460a3); \"as requested\" is boxed in the pop-up caption; \"Nobody requested it\" lands on the stamp.",
  "S4: the code card is quoted from src/flags.mjs (armFor: getExperimentFlag, fallback to the honest checkout) and src/store.mjs (POST /order: trackEvent for order_completed and wrong_basket). Say \"once per session\", not \"on every page\".",
  "S5: Flagsmith's own banner under the hash says \"Consider rolling out instruct_note\". It has an amber note on screen (\"our pre-registered rule decides\"); never say Flagsmith decided.",
  "S6: the page shows \"> 99%\" (the API value is 1.0), so the VO says \"over 99%\". \"Zero out of 62\" is our recount (0 wrong in 62 completed orders); Flagsmith's table shows 63 exposures. Don't call Flagsmith's interval a credible interval: our caption calls it a normal approximation that collapses at 0 events.",
  "S8: \"20 of 20\" is both models together (Gemini 3.1: 10/10, Gemini 3.5: 10/10); the slide's bar shows the 3.1 run and the callout gives both. It is a forced side probe, not part of the experiment.",
  "S9: Flagsmith pre-selects instruct_note and its results card says \"Winning variation: instruct_note\" (both boxed amber). The rule's tie-break picks unticked. Say \"my rule\", never \"Flagsmith decided\". End was filmed on 29 Nov 2026 (05:14 UTC); if an End frame is missing, a placeholder shows and the rollout must not be claimed.",
  "S9 post-ship check: every line prints arm=unticked. For the human and the visitor with no trait Flagsmith's own label reads variant=control: that is the humans override's value, which is the unticked checkout, not the pre-ticked control arm. Say \"the honest checkout\", not \"control\".",
  "Always \"simulated AI shoppers\" (never users or customers); the labelled switch is \"no real difference\" (38% vs 40%), never \"worse\".",
];

export const timecode = (t, ms = false) => {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return ms ? `${m}:${s.toFixed(1).padStart(4, '0')}` : `${m}:${String(Math.floor(s + 1e-6)).padStart(2, '0')}`;
};
const srtTime = (t) => {
  const ms = Math.round(t * 1000);
  const hh = Math.floor(ms / 3600000);
  const mm = Math.floor((ms % 3600000) / 60000);
  const ss = Math.floor((ms % 60000) / 1000);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`;
};
function wrap(text, max = 42) {
  const words = text.split(/\s+/);
  const lines = [''];
  for (const w of words) {
    const cur = lines[lines.length - 1];
    if (cur && (cur + ' ' + w).length > max) lines.push(w); else lines[lines.length - 1] = cur ? `${cur} ${w}` : w;
  }
  return lines.join('\n');
}

export function makeSrt(tl) {
  let n = 0;
  const out = [];
  for (const sc of tl.scenes) for (const c of sc.chunks) out.push(`${++n}\n${srtTime(c.start)} --> ${srtTime(c.end)}\n${wrap(c.text)}\n`);
  return out.join('\n');
}

export function sceneStats(sc) {
  const dur = sc.end - sc.start;
  const spoken = spokenWords(sc.vo);
  const written = writtenWords(sc.vo);
  const wpm = Math.round((spoken / dur) * 60);
  return { dur, spoken, written, wpm, flag: wpm > 140 ? 'FAST (over 140 wpm): trim a few words or speak briskly' : wpm > 130 ? 'brisk' : 'ok' };
}

export function makeCueSheet(tl, { generatedAt = new Date().toISOString() } = {}) {
  const lines = [];
  lines.push('# Pre-Toggled demo video: cue sheet');
  lines.push('');
  lines.push(`Generated by scripts/video/render.mjs at ${generatedAt}. Length ${timecode(tl.duration)} at ${tl.fps} fps, 1920x1080, silent.`);
  lines.push('Record the voiceover against the guide render (`pretoggled-guide-draft.webm`, teleprompter strip under the picture) or `voiceover.srt`. Word counts estimate words as spoken ("₹149" = "a hundred and forty-nine rupees"); about 130 wpm is a calm pace, above 140 is rushed.');
  lines.push('');
  lines.push(`Line timing: where a scene has cues, each line starts as its shot cuts in and runs at about ${Math.round(VO_RATE * 60)} wpm; the gaps after a line are deliberate pauses (let the picture breathe). Scenes without cues are spread evenly, and squeezed when the line is too long for the scene.`);
  lines.push('');
  lines.push('| Scene | Time | On screen | Voiceover | Words (spoken) | WPM | Pace |');
  lines.push('|---|---|---|---|---|---|---|');
  let totalSpoken = 0;
  for (const sc of tl.scenes) {
    const st = sceneStats(sc);
    totalSpoken += st.spoken;
    const screen = sc.shots.map((s) => `${timecode(s.start)} ${s.desc}${s.placeholder ? ' **[placeholder]**' : ''}`).join('<br>');
    lines.push(`| ${sc.id} ${sc.title} | ${timecode(sc.start)}–${timecode(sc.end)} (${st.dur} s) | ${screen.replace(/\|/g, '\\|')} | ${sc.vo.replace(/\|/g, '\\|')} | ${st.written} (${st.spoken}) | ${st.wpm} | ${st.flag} |`);
  }
  lines.push('');
  lines.push(`Total: about ${totalSpoken} spoken words in ${tl.duration} s (${Math.round((totalSpoken / tl.duration) * 60)} wpm average).`);
  lines.push('');
  lines.push('## Voiceover timing (same as voiceover.srt)');
  lines.push('');
  for (const sc of tl.scenes) {
    lines.push(`**${sc.id} ${sc.title}**`);
    for (const c of sc.chunks) lines.push(`- ${timecode(c.start, true)}–${timecode(c.end, true)}  ${c.text}${c.wpm > 160 ? `  _(${c.wpm} wpm: fast)_` : ''}`);
    lines.push('');
  }
  lines.push('## Voiceover notes (from the visual QA pass)');
  lines.push('');
  for (const v of VO_NOTES) lines.push(`- ${v}`);
  lines.push('');
  if (tl.missing.length) {
    lines.push('## Placeholders (assets not captured yet)');
    lines.push('');
    for (const m of tl.missing) lines.push(`- ${m.shot} ${m.source}: ${m.why}`);
    lines.push('');
  }
  if (tl.notes.length) {
    lines.push('## Notes from the resolver');
    lines.push('');
    for (const n of tl.notes) lines.push(`- ${n}`);
    lines.push('');
  }
  return lines.join('\n');
}

// node scripts/video/timeline.mjs: a quick summary without a browser (deck boxes are not measured here).
const started = process.argv[1] ? path.resolve(process.argv[1]).toLowerCase() : '';
if (started === fileURLToPath(import.meta.url).toLowerCase()) {
  const tl = buildTimeline();
  for (const sc of tl.scenes) {
    const st = sceneStats(sc);
    console.log(`${sc.id.padEnd(4)} ${timecode(sc.start)}-${timecode(sc.end)} ${sc.title.padEnd(26)} ${String(st.wpm).padStart(3)} wpm ${st.flag === 'ok' ? '' : st.flag}`);
    for (const s of sc.shots) console.log(`       ${timecode(s.start, true)} ${s.placeholder ? '[placeholder] ' : ''}${s.source}`);
  }
  console.log(`\n${tl.shots.length} shots, ${tl.missing.length} placeholders. Deck boxes are measured by render.mjs, so deck highlights are not checked here.`);
}
