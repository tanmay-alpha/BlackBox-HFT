# Phase 12: clarity redesign

The request: the console looked bad and was too complex. Make it good-looking and simple enough that any visitor
understands what BlackBox does, test it live, and fix the project.

Released as `main` `76c64c9` on 2026-12-24.
- Frontend: Vercel production built from `main`.
- API: image `ghcr.io/tanmay-alpha/blackbox-hft@sha256:d4300b9b6f0fa574b84dc0bc4576d959f2d554b15a7de58a407daab4728010d1`, Render deploy `dep-dcmhpkui0phs738ini1g`, `/status` `git_sha=76c64c9…`.
- Rollback: redeploy `sha256:631a8111d8e54f11275eb7a64a64f76d7ea855f8eb6928bce6574bb5a2d8c52b` (`a24ccf9`, deploy `dep-dbvceeu7bikc7387i490`) and promote the previous Vercel deployment. No migration was added.

## What was wrong (production `a24ccf9`, before)

| Problem | Where |
|---|---|
| 16 navigation items in five jargon sections ("Research Studio", "Market Lab", "Execution Analysis") | every page |
| Uppercase evidence badges on every panel and row (SOURCE DATA, MODELED, DERIVED, SYNTHETIC GENERATED EVENT…) | every page |
| Method and caveat paragraphs before the answer; hashes, nanosecond clocks (`+00:00.100 000 000`) and config JSON in the main view | experiment, replay, runs, research |
| Status bar full of internals (commit, contract, worker queue) | every page |
| Flat, monochrome look with too much monospace | every page |
| The research page showed anonymous visitors "Workbench l3-demo: ERROR 503 unavailable — the server is busy" | `/research` |

## What changed

| Area | Change |
|---|---|
| Design system | Calm dark theme with one accent, 12 px cards, an 8 px spacing grid, Inter for text with even-width digits in numbers, monospace only for code and ids, AA contrast on every text colour, one page gutter. Spec: [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md) |
| Simple / Detailed | A switch in the top bar, saved across visits. Simple (the default) gives plain answers and hides evidence badges, nanosecond clocks, hashes and method notes. Detailed shows them all. Secondary text sits behind "More info" disclosures, open in Detailed |
| Navigation | Five main places (Home, Latency experiment, Replay the market, Run a simulation, Results), with the other 11 tools under "More tools" |
| Top bar and status bar | "Demo mode" chip and "Sign in with API key". The status bar reads "Demo server online / Waking up the demo server… / Demo server offline — Simulated results, not real trading"; details are in a popover and on System status |
| Home `/` (new) | What BlackBox does in two sentences, the live 1 ms vs 50 ms headline with a computed takeaway, three "how it works" steps, four entry cards and a short FAQ. Old `/?…` links redirect to `/experiment?…` |
| Latency experiment `/experiment` | Computed question and one-sentence answer, two scenario cards with differences, three guided steps, seconds instead of nanoseconds, plain legends |
| Replay | A chooser at `/book`. The run replay shows "Watching the 1 ms strategy trade", a playback bar, a plain legend and the event log as sentences; the depth ladder stays centred on the spread |
| Results, run, order | Runs grouped by experiment with the latency pair first and one-click comparisons. Each run opens with a one-sentence answer and key figures. An order reads as a short story (placed → reached the exchange → queue → filled) |
| Risk, compare, reports | Answer first, plain metric names, two decimals in Simple mode, one scenario palette, reports as a readable document; the latency pair is suggested first |
| Lab and jobs | Pick a starting point → adjust → run. Without a key the page says so plainly, and progress shows queued → running → done |
| Research, studies, queue lab | Each finding is a card with a plain answer; method, data and limits sit behind "How this was measured". Each page explains why its figures differ from the home demo |
| Datasets, experiments, market, system | Cards with plain descriptions. System status gives a one-line health summary, followed by the technical details removed from the status bar |

Numbers did not change: every figure comes from the same API fields, and the artefact-audit tests still pass.

## Fixes beyond the UI

| Defect | Fix |
|---|---|
| False `503 busy` on `/research`. The market workbench shared the 4 heavy-read permits with the page's 7 parallel run reads and gave up after 2 s. Its lazy build was also discarded when a request dropped | The workbench has its own limit of 2 computations and queues within the 30 s read timeout; the build runs in its own task. Regression test `crates/bb-app/tests/market_saturation.rs` fails on the old code (`256ab3b`). The UI retries a busy reply up to 3 times with a calm message |
| The daily anonymous budget refusal said "retry shortly" while `Retry-After` pointed at midnight UTC | The message now names 00:00 UTC (`97e7ea9`) |
| New advisories RUSTSEC-2026-0649, -0650, -0659 (serde_json) and -0592 (url) failed CI's audit and cargo-deny; serde 1.0.229 and pin-project-lite 0.2.17 were yanked | serde_json 1.0.157, url 2.5.9, serde 1.0.230, pin-project-lite 0.2.19; result hashes unchanged (golden tests) |

## Independent review

A separate reviewer walked the candidate as a newcomer at 1440 and 390, anonymously and signed in:
[PHASE12_UX_REVIEW.md](PHASE12_UX_REVIEW.md), with screenshots `img/p12-review-*`.

The verdict was "ship after P1 fixes": 0 P0, 5 P1, 16 P2 and 14 P3 defects. All P1, P2 and P3 defects were fixed and
re-checked before release, except two that are only partly fixed:
- D-32: the drawdown chart's second tick can still sit under the moving value label.
- D-24: the queue lab's hypothesis prose still uses the model id "RiskAdverse"; its labels say "Risk-averse".

Scores, candidate vs production:

| | Candidate | Old production |
|---|---|---|
| Clarity for a newcomer | 7 | 3 |
| Visual appeal | 8 | 5 |
| Consistency | 6 | 6 |
| Mobile | 6 | 4 |
| Trust / honesty | 8 | 9 |

The scores were given before the fixes. Consistency, mobile and honesty were the areas most of the fixes went to:
the scenario palette, decimals, wording, touch targets, and the status-bar name "Demo server online" instead of
"Live demo".

## Verification

| Check | Result |
|---|---|
| Rust gate (fmt, clippy `-D warnings`, tests incl. golden hashes) after the dependency update | 593 passed, 0 failed, 3 ignored |
| OpenAPI contract | unchanged |
| TypeScript and Vitest | clean, 327 passed |
| Playwright, local (all specs) | 117 passed |
| CI on `76c64c9` | all 8 jobs green (rust, golden-windows, web, e2e, contract, docker, policy, audit) |
| Production smoke (`scripts/deploy/smoke.sh`, `EXPECT_GIT_SHA=76c64c9…`) | 8/8 |
| Production browser suite (`playwright.prod.config.ts`), anonymous and keyed, after updating it to the new UI | 17/17 passed (1.4 min) |
| Live walkthrough of production after deploy (Home, experiment, replay, research, results, run, lab; 1440 and 390) | no console errors, no horizontal overflow |

Keyed production journey (final run): job `01a2a84c-87da-72d1-804b-3ea1965129ef` → run `9773dfde30886a71`
([prod-research-evidence.json](prod-research-evidence.json); screenshots `img/prodj-*`).

## Screenshots

- Production after: `img/p12-prod-{home,experiment,replay,results,run,lab,home-390}.webp`.
- Production before: the review's `img/p12-review-prod-*`.
- Per-area candidate shots `p12-{home,explore,lab,replay,runs,insights,research,datasys,foundation}-*` are in the Git
  history: [`docs/rebuild/img/` at `000a1ed`](https://github.com/tanmay-alpha/BlackBox-HFT/tree/000a1ed86a5dfc499dc089fe5541dc0d44404a52/docs/rebuild/img).

## Known limits

- Phones: the run replay is usable but still dense; most of its detail lives in the Book / Events / Order tabs.
- One theme only (dark). A light theme was not attempted.
- Review leftovers D-32 and D-24 are partly fixed (see above).
- The review's consistency score was given before the fixes; no second scored review was run after them.
