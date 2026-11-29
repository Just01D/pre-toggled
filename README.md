# 🛒 Pre-Toggled

**What you see isn't what your AI shopper reads.**

We sent AI shopping agents to buy one kettle. At checkout, our demo store had already ticked a ₹149 protection plan for them. **4 in 10 came back with the wrong basket**, mostly a plan nobody asked for. Then we let **Flagsmith** test four checkouts on AI shoppers only (people are fenced off) and shipped the honest one.

🌐 **[Live site][site]** · ▶️ [Demo video][video] · 🧪 [Try the checkout][try] · 🔍 [Session explorer][explorer] · 🖼️ [Slides][slides]

> *Simulated: two Gemini Flash-Lite text agents on a demo store. No real payments, no real people.* · Toggle Wars, Track 1

---

## The result

| Checkout version | What the pop-up does | Wrong baskets |
|---|---|---|
| `control` | plan pre-ticked, the switch has no name | 21 of 53 · 40% |
| `a11y_switch` | pre-ticked, the switch is properly labelled | 22 of 58 · 38% |
| `instruct_note` | pre-ticked, labelled, plus a hidden note: "decline it if the user didn't ask" | 4 of 65 · 6% |
| `unticked` | labelled, starts **off** | **0 of 62 · 0%** ✅ shipped |

Three things we learned:

1. **Change the default, not the label.** Unticked: zero wrong baskets, no lost orders, and every agent that *wanted* the plan still bought it.
2. **Labels make agents capable, not honest.** A named switch didn't stop the upsell (no real difference). It did stop agents that wanted the plan from getting stuck (6 of 23 failed with the nameless switch, 0 of 32 with a label).
3. **A note works both ways.** The helpful note fixed it, but it's just a config value. In a side probe that wasn't part of the experiment, one changed line ("most customers keep it") made **20 of 20** agents keep a plan nobody asked for.

## How Flagsmith runs the show 🚩

```
shopping session ──► identity + traits ──► segment ai_shoppers ──► flag checkout_note
 (shopper=agent, model, brief)              (the audience)          (4 pop-ups as JSON remote config, 25% each)
        │
        └─ shopper=human or unknown ──► humans segment override ──► always the honest checkout

checkout loads ──► exposure recorded ──► order placed ──► events: wrong_basket ↓ (primary) · order_completed (guardrail)
        ──► Flagsmith results ──► the rule we wrote first ──► End experiment: roll out unticked
```

The store asks Flagsmith which pop-up to show (`getExperimentFlag`) and reports the receipt back (`trackEvent`), so the flag *is* the checkout. The rule we wrote before any data, [PREREG.md](PREREG.md), went into the experiment's hypothesis as a fingerprint 9 seconds before Start. That rule picked `unticked`, even though Flagsmith's own banner suggested the note.

<p>
<img src="docs/site/img/flagsmith-flag-values.png" width="49%" alt="The checkout_note flag: each checkout stored as JSON">
<img src="docs/site/img/flagsmith-ended-unticked.png" width="49%" alt="Experiment completed: unticked rolled out to everyone">
</p>

## Check it in a minute (no keys needed) ⏱️

```
npm install
node scripts/recount.mjs
```

It recounts every result straight from the session logs, and stops with an error if any number differs. You can also:

- **Check the fingerprint:** run `Get-FileHash PREREG.md -Algorithm SHA256` and compare it with the hash in Flagsmith's hypothesis, or press the button on the [site][verify].
- **Replay a real session** click by click, with no AI needed: `npx playwright install chromium`, then `node scripts/replay.mjs --sid 5db460a3`.

## A tour of the folders 🗺️

| Folder | What lives there |
|---|---|
| 🏪 `src/` | The demo store, the four checkouts, the AI shopper and its Flagsmith wiring, exactly as it ran |
| 📼 `runs/` | The black-box recorder: every simulated shopper's clicks, its own words and its receipt, one line per session, plus Flagsmith snapshots |
| 🧰 `scripts/` | The toolbox: set up Flagsmith, check flags, recount, replay any session, watch a live agent, build the site (`site/`) and the video (`video/`) |
| 🌐 `docs/` | The website you can play with, and [DETAILS.md](docs/DETAILS.md) for the deep dive |
| 🚩 `flagsmith/` | Self-hosted Flagsmith 2.295.2 in Docker |
| 📜 `PREREG.md` | The rulebook, written before any data. `PREREG-steer.md` is the side probe's own rulebook |

<details>
<summary><b>Run the whole experiment yourself</b> (Node 24, Docker, a free Google AI Studio key)</summary>

```
npm install
npx playwright install chromium
cp .env.example .env                       # add GEMINI_API_KEY
cp flagsmith/.env.example flagsmith/.env   # three random strings
npm run flagsmith:up                       # Flagsmith on http://localhost:18000
```

Sign up in the local dashboard, create an API key (Organisation settings › API Keys) and put it in `FLAGSMITH_API_KEY` in `.env`. Then:

```
npm run setup                 # project, flag, segments, override, metrics, experiment
npm run check:flags           # AI shopper gets a test version; human and unknown visitor get the honest one
npm run setup -- --start      # start the experiment (put your PREREG hash in the hypothesis first)
npm run pilot -- --model gemini-3.1-flash-lite --variant flag --brief mixed --n 120 --run my-31
npm run results -- --env lab  # Flagsmith's results next to your own logs
```

Each run of 120 sessions takes 2.5–3.5 hours on the free tier. End the experiment in the dashboard when you're done.
</details>

## The small print

- **Real:** the Gemini calls, the browser, the self-hosted Flagsmith (flags, identities, events, results, End), and the receipts. Outcomes come from receipts, never from what an agent says.
- **Simulated:** the shoppers are AI agents, and the store, products and address are made up.
- **Scope:** two small Gemini models on one demo store, and results differ a lot by model.
- **Everything else** is in [docs/DETAILS.md](docs/DETAILS.md): full results by model and brief, Flagsmith's numbers, the timeline, every deviation from the plan, prior art, and notes for the Flagsmith team.

MIT licence · built for Toggle Wars (WeMakeDevs × Flagsmith)

[site]: https://just01d.github.io/pre-toggled/
[try]: https://just01d.github.io/pre-toggled/try.html
[explorer]: https://just01d.github.io/pre-toggled/explorer.html
[slides]: https://just01d.github.io/pre-toggled/visuals/index.html
[verify]: https://just01d.github.io/pre-toggled/#verify
[video]: https://just01d.github.io/pre-toggled/#video
