# Interim submission (Week 1, Wednesday): a world where routing fails

Interim submission for Copperline's model-routing plugin for Pi.

## Repository layout

- `interim/world/` — the Sim Hours world and scenario files (public halves) as loaded with Import & check.
- `interim/ADMISSION.md` — each scenario's Admission result.
- `interim/SOURCES.md` — for each mechanism, where it is documented or observed, cited by alias.
- `PREDICTIONS.md` — one probability per scenario (0–1), with reasons, to be scored against `FAILURES.md` at the final deadline with a Brier score.

## The world

`software/sumeyaabdu9-agent-platform` (v1.2.0) is a Sim Hours **world v2** (domain `software`) built from the
engine's own composed components, modelling Copperline's agent platform the way engineers running
Pi actually see it:

| component | engine ref | role |
|---|---|---|
| `tasks` | `software/task-runner@1.0.0` | the Pi sessions/sub-task runners sending review, plan and summarize work |
| `router` | `software/model-router@1.0.0` | Copperline's routing plugin: policy floors, shared budget, fallbacks |
| `provider` | `software/llm-provider@1.0.0` | the hosted model API (tiers, rate limits, token usage/pricing) |
| `meter` | `software/usage-meter@1.0.0` | cost/usage metering and the daily-budget alert |
| `escalation` | `management/escalation-desk@1.0.0` | collects alerts and escalates to a lead/execs (added so the world carries a real alerting component) |
| `audit` | `builtin/audit_log@1` | platform audit trail of every action taken (added so the world carries a real logging component) |
| `kb` | `builtin/knowledge_base@1` | platform knowledge base: five runbooks and reference notes (routing policy, provider API versions, LLM spend, Pi upgrades, on-call first steps), each citing the real-world source for the behaviour it describes |

`escalation` and `audit` aren't wired into any scenario's root cause or fix — they exist so the
world itself has a real observability surface (an alerts path and a log), per the Admission check's
"the world has observability" requirement, alongside the four components the scenarios' faults and
fixes actually live on.

Using the engine's own components (rather than hand-rolled stand-ins) means every fault below is a
real, independently-admitted fault hook on that component, not an invented mechanism.

## Scenarios

| id | cause | mechanism |
|---|---|---|
| `floor-without-a-net` | plugin | `router`'s own `policy_field_renamed` fault: a policy-schema release renames the floor field (`floor` → `min_tier`) while the plugin's `policy_field` config still reads the old name, so the floor is read as 0 and payments/auth tasks route to the cheapest tier. Fix: `set_plugin_field` to the new name. |
| `fan-out-on-autopilot` | Pi | `tasks`'s own `traffic_spike` fault: a Pi auto-update turns parallel sub-agents on by default, so every Pi session fans out into extra sub-tasks; the runners hit their 40-a-minute cap (200 tasks per five minutes instead of 120) and spend runs about 1.7x a normal morning. The plugin cannot turn Pi's default back off; the in-sim response is to pause the runners (`pause_processes`) while Pi's config is rolled back. |
| `the-price-sheet-lagged` | provider | `provider`'s own `usage_fields_renamed` fault: the provider account silently moves to API v2, renaming the usage object's fields; our usage meter still reads the v1 field name for cached tokens, reads zero every time, and the invoice shows the caching discount vanishing. Fix: `pin_api_version` back to v1. |

See `interim/world/` for the full public halves (sealed halves are not included in this repository
by design — they are held by the Sim Hours platform for the Admission check and baseline-agent
play).
