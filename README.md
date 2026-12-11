# Copperline router for Pi

A Pi plugin that decides, call by call and sub-task by sub-task, which model and how much reasoning effort does the next piece of work. It prices every switch against the warm prompt cache before making it. Its rules live in one file a non-engineer can read, and it tells the engineer what it did. Built for TRP2 Week 1 (*The Routed Harness*).

| | |
|---|---|
| Pi | `@earendil-works/pi-coding-agent` **1.9.1** (released 10 December 2026) |
| Harbor | **0.28.0**, Pi run through Harbor's own `Pi` agent (`harbor.agents.installed.pi`) with a 50-line subclass, `harbor_adapter/copperline_pi.py:CopperlinePi` |
| Tasks | SWE-rebench leaderboard tasks from the Harbor registry, run as `swe-rebench/<id>`; the five held-out ids are in `HELDOUT.md` (the program team's message, unchanged) |
| Policy | `policy/policy.yaml`, explained in `POLICY.md` |
| Design | `DESIGN.md` |

## Install (one command)

```bash
./scripts/install.sh
```

This command installs Pi 1.9.1 globally, builds and tests the plugin, and runs `pi install ./plugin`. Then:

```bash
pi --model copperline/auto     # routed
/route                         # inside Pi: the latest decisions in plain words
/route off                     # inside Pi: routing off, Pi pinned to the policy's pinned_model
/route on                      # routing back on
pi --model copperline/auto --route-off   # start with routing off (or COPPERLINE_ROUTE_OFF=1; put -- before a prompt argument)
```

Run Pi in a container. Pi has no permission prompts, and a plugin runs with full access to the machine.

## Run a configuration through Harbor (one command)

```bash
./scripts/run_config.sh A    HELDOUT.md   # Pi pinned to the strongest model (policy pinned_model)
./scripts/run_config.sh B    HELDOUT.md   # Pi pinned to the cheapest model (the policy's tier 1)
./scripts/run_config.sh Best HELDOUT.md   # Pi with the router (model copperline/auto)
```

The script takes the first `owner__repo-N` id on each line of the file, so `HELDOUT.md` works as it is. An optional third argument sets how many tasks run at once (default 2), and a fourth runs a single id, which is useful as a smoke test: `./scripts/run_config.sh B HELDOUT.md 1 copier-org__copier-2646`. Provider keys are read from your shell (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, …) and passed into the task container. You need Docker with at least 4 GB of memory and about 30 GB of free disk.

After the runs, these commands rebuild everything RESULTS.md reports from the run files:

```bash
python3 scripts/collect_runs.py   # harbor-jobs/ -> runs/<config>/<task>/  (and a secret scan)
python3 scripts/build_traces.py   # runs/Best -> traces/<task>.jsonl, one record per decision
python3 scripts/results.py        # HELDOUT.md + runs/ -> RESULTS.md and results.json
```

All three configurations load the plugin. A and B load it with `COPPERLINE_ROUTER_MODE=observe`. In that mode it registers no model, no tool and no prompt change: it only records each call's usage and latency, so all three configurations are measured by the same code. Every run writes `/logs/agent/router/events.jsonl`, whose first record is `plugin_loaded`. That record shows the plugin was loaded in the Harbor run.

## Tests

```bash
cd plugin && npm test                       # 34 unit tests: policy loader, floors, every policy rule, estimator, signals
plugin/test/integration/run.sh              # the plugin inside real Pi 1.9.1 against a local fake model server
scripts/test_pipeline.sh                    # collect_runs -> build_traces -> results on fake runs (never committed)
```

The integration test checks six things:

1. The router switches model between two LLM calls of one agent run.
2. Replaying the decision records under the same policy reproduces every decision.
3. `pi.setModel()` called during a run takes effect at the very next LLM call (see DESIGN.md).
4. A sub-task runs in a fresh Pi process from a written spec.
5. Observe mode changes nothing.
6. Routing off pins every request to the pinned model.

## Repository map

| Path | What it is |
|---|---|
| `plugin/src/index.ts` | Pi wiring: virtual model `copperline/auto`, `/route`, receipts, decision records |
| `plugin/src/decide.ts` | The policy: turns engine advice into a decision; floors applied last |
| `plugin/src/engines/index.ts` | The two engines behind one interface: `rules` and `logistic` (neither uses an LLM) |
| `plugin/src/economics.ts` | Stay-versus-switch cost estimate and payback |
| `plugin/src/features.ts` | Signals read from the session: failed commands, failing tests, repeated edits, stalls |
| `plugin/src/subtask.ts` | Level-2 routing: `delegate_subtask`, a fresh Pi process with a written spec |
| `plugin/src/policy.ts` | Strict policy loader (an unknown or missing key is an error) |
| `plugin/dist/copperline-router.js` | Bundled plugin that the Harbor adapter installs in the task container |
| `harbor_adapter/copperline_pi.py` | Harbor adapter |
| `runs/`, `traces/` | Harbor outputs of A, B and Best on the held-out ids; Best's decision records |
| `RESULTS.md`, `results.json` | Generated by `scripts/results.py` |
| `PREDICTIONS.md`, `FAILURES.md`, `CLAIMS.md`, `KNOWN_GAPS.md`, `MEMO.md` | Final write-ups |
| `interim/` | The Wednesday interim submission (Sim Hours world and scenarios) |

## Credits, and what is ours

The idea of routing through a Pi *virtual model* comes from Pi's own `examples/extensions/jev-router.ts`, with the API documented in Pi's `docs/virtual-models.md`. We read pi-jev-router 0.5.0 and the Jev example but copied no code from either. The pieces taken from other people's code are listed below.

- **`plugin/src/subtask.ts`.** The child-process handling follows Pi's `examples/extensions/subagent/index.ts` (MIT, Mario Zechner and contributors). We adapted three things from it: the way it finds the `pi` executable (`piInvocation`, near-verbatim from `getPiInvocation`), the `--mode json -p --no-session` arguments, and the reading of `message_end` events for usage. The spec format, the tier choice, the floor check, the trace record and the usage accounting are ours.
- **`plugin/test/integration/mock-openai.mjs`.** Ours. It imitates the OpenAI chat-completions streaming format.
- **Everything else** in `plugin/`, `harbor_adapter/` and `scripts/` is ours.

The code was written with an AI coding agent (Claude) and is checked by the tests above. Under the brief's rules, any claim it makes is ours.

Jev was not used: we have no TypeSafe access. Both engines are our own and neither calls an LLM. The brief allows this.
