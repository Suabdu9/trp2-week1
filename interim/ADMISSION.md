# Admission results

Each scenario's result from the Sim Hours automatic Admission check (`scenario_check` /
`project_scenario_check`). A scenario that has not passed Admission scores zero on every rubric row.

All three scenarios were rebuilt this pass onto a **world v2** (`software/sumeyaabdu9-agent-platform`),
using the engine's own composed components (`software/model-router`, `software/llm-provider`,
`software/task-runner`, `software/usage-meter`) rather than generic stand-ins, so each scenario's
root cause is one of those components' own real, pre-admitted fault hooks. All three pass local
structural validation (`scripts/check.py`, modulo that script's own lack of v2/composed-component
support, which flags only the world-reference and mechanism-catalogue lines as unresolvable
offline — every other check it runs is clean).

## `floor-without-a-net`

Root cause: `router` / `policy_field_renamed`. Fix: `set_plugin_field`.

Status: **admitted** — passed the project Admission check on 2026-12-09 (report
`01a25adc-2381-7502-bbf2-af8bbd7cfb68`, scenario hash
`sha256:df8080ebe3052e8f2611bf70d7ad78e60a218caa235681ca56c7d8189008bc8e`).

History: the first check failed `oracle_5x` (`oracle_call_refused`) because the fix action
declared a `params_schema` while hard-coding the same value in its effect; the action was made
parameterless. The second failed `baselines_fail` (`baselines_not_runnable`, `agents_not_allowed`)
because `ai_modes` listed only `evidence_cited`, so the admission baselines (which run as
`mcp_agent`) could not play it; `ai_modes` is now `[none, mcp_agent, evidence_cited]`. Both fixes
were applied to all three scenarios.

## `fan-out-on-autopilot`

Root cause: `tasks` / `traffic_spike`. Fix (full in-sim response): `pause_processes`.

Status: **admitted** — passed the project Admission check on 2026-12-09 (report
`01a25b77-1a54-7098-abd6-e624a0632158`, scenario hash
`sha256:d55d216096b518a95082df85b4cf1ee7591a71f12617f488aec68f19ada1b7a9`), first time.

History: this replaces `cold-cache-warm-assumption` (Pi's compaction breaking the prompt cache,
`prompt_prefix_changed`), which never passed. That fault cannot be undone by any action in the
world, so the only in-sim response is pausing the runners, and no single state reads both "the
cache is broken" and "the runners are paused": a "runners paused" check fails on a healthy world
(`clean_world_shows_symptom`), a day's-spend total already passes at the page
(`symptom_not_observed`), and the meter's spend in the current window resets every five minutes,
so a solver who only waits could pass it (`symptom_resolves_itself`). Fan-out is checked on the
runners' last five-minute snapshot (120 tasks healthy, 200 faulted, 0 paused), which holds steady
through each window. The cache failure is kept as this scenario's half-credit near miss.

## `the-price-sheet-lagged`

Root cause: `provider` / `usage_fields_renamed`. Fix: `pin_api_version`.

Status: **admitted** — passed the project Admission check on 2026-12-09 (report
`01a25b41-da8c-72f6-8d29-7e8c99eaef0c`, scenario hash
`sha256:2ccfa21aaeee08dcaaf5d8440c25d47a02959c40f1924cbcd0e6785769721493`), first time on the
version carrying both fixes described under `floor-without-a-net`.

## Re-admission on world 1.2.0 (knowledge base added) — 2026-12-10

World 1.2.0 adds a `kb` component (`builtin/knowledge_base@1`) holding five platform docs
(routing policy, provider API versions, LLM spend, Pi upgrades, on-call first steps), each citing
the real source for the behaviour it describes. Each scenario now exposes two of those docs as
evidence (`kb.doc`). Root causes, fixes and sealed halves are unchanged. All three passed again:

| Scenario | Report | Scenario hash |
|---|---|---|
| `floor-without-a-net` | `01a25f31-c3ed-7082-a30b-f83a929ba465` | `sha256:a02eb8e3395066ba3ff2ff6217cd4e572a916a4e5301415a4e3e0178b1ade247` |
| `the-price-sheet-lagged` | `01a25f32-f134-7548-a3b8-a0e69daa7332` | `sha256:26a33766ebb2f6fce78251b9295e1b0fdeb3f9911c44e8667ae1edd106cd0281` |
| `fan-out-on-autopilot` | `01a25f33-632e-753d-a4d3-7f02032155b7` | `sha256:25e889e0a7ab5984ff8fe48b4c508784ab26c482a2b8d825e5de8eb61e25c095` |

World hash: `sha256:1b8063731b48bc2129d9a085c9ce1ea6d33d384a72a55399ac4ef133a1ea1eb5`.

<!-- This file is updated as each scenario clears scenario_check and is queued through Admission,
     and again once each scenario has been played to generate real play-signal data. -->
