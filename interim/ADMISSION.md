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

Status: _pending — awaiting the project's connected Admission check (`project_scenario_check`)._

## `cold-cache-warm-assumption`

Root cause: `tasks` / `prompt_prefix_changed`. Fix (full in-sim response): `pause_processes`.

Status: _pending — awaiting the project's connected Admission check (`project_scenario_check`)._

## `the-price-sheet-lagged`

Root cause: `provider` / `usage_fields_renamed`. Fix: `pin_api_version`.

Status: _pending — awaiting the project's connected Admission check (`project_scenario_check`)._

<!-- This file is updated as each scenario clears scenario_check and is queued through Admission,
     and again once each scenario has been played to generate real play-signal data. -->
