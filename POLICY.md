# Copperline routing policy — version 1.0.0

This page explains the rules in `policy/policy.yaml`, the one file that controls the router. If the file and this page ever disagree, the file is what runs and this page is wrong. The **Code** column says where each rule is carried out, so it can be checked.

## In one paragraph

Every task starts on the cheap model. The router moves to the strong model when the work shows it is struggling: commands keep failing, tests keep failing, one file is edited again and again, or nothing moves for several turns. It moves back down after a run of clean steps, but only at a moment when moving is cheap. Work that touches payments or auth code always runs on the strong model, whatever any other rule or the task text says. Each task has a spending limit. The whole thing can be switched off with one command, which leaves Pi on one fixed model.

## The rules

| # | Rule | Setting (policy.yaml) | What it means | Code |
|---|---|---|---|---|
| 1 | **Allowed models** | `models` | Only the models listed here can ever be used. Each has a tier: 1 is the cheapest, 3 the strongest. | `policy.ts` `parsePolicy`; `decide.ts` only picks from `policy.models` |
| 2 | **Routing off** | `pinned_model` | `/route off` (or starting Pi with `--route-off`) pins Pi to this model, and no other rule runs. This is configuration A's model. | `index.ts` `turnOff`; `decide.ts` step 1 |
| 3 | **Starting point** | `start_tier` | A task starts on this tier unless the engine is confident it needs another. | `decide.ts` step 3 |
| 4 | **Engine advice** | `engine`, `min_engine_confidence` | The engine suggests a tier with a confidence from 0 to 1. Advice below the confidence bar is ignored. The engine is only an adviser: rules 5 to 10 can overrule it, and nothing it says can lower rule 9. | `decide.ts` step 3; engines in `engines/index.ts` |
| 5 | **Step up** | `step_up` | Move up one tier when any of these happen: 2 shell commands fail in a row; 2 test runs report failures; 1 file is edited 4 times; 6 turns pass with no new file read and no edit. Already on the strongest model? Raise its reasoning effort instead. | `decide.ts` step 4; signals in `features.ts` |
| 6 | **Step down** | `step_down` | Move down one tier only after 5 successful steps in a row (no failed command, no failing test, no tool error), and only at a cheap moment: the cache has gone cold, or the switch pays for itself within the payback window of rule 10. An engine's advice to go down is also held until the success streak is met. | `decide.ts` steps 3, 5 and 9 |
| 7 | **Latency target** | `latency_target_seconds_per_call` | If the last 3 calls on a model each took longer than 60 seconds, move down one tier. | `decide.ts` step 6; timing in `index.ts` |
| 8 | **Cost ceiling** | `cost_ceiling_per_task_usd` | Once a task has spent $1.50, the router stops stepping up and moves to the cheapest model. Rule 9 still wins. | `decide.ts` step 7 |
| 9 | **Floors for sensitive work** | `floors` | If the task reads, edits or names any file under `payments/` or `auth/`, it runs on tier 3 at least. This rule is applied **after** the engine and after every rule above, so no advice and no task text can push work below it. Text that names such a path can only raise the tier. | `decide.ts` step 8 (and step 9 never holds a model below a floor) |
| 10 | **When not to switch at all** | `no_switch` | (a) A model just chosen keeps the next 3 calls. (b) A step down on a warm cache must pay back its cache rebuild within 8 calls, or it waits. (c) A retry after a provider error stays on the same model. Rule 9 overrides (a) and (b). | `decide.ts` steps 2 and 9 |
| 11 | **Sub-tasks** | `subtasks` | A self-contained investigation can be handed to a fresh agent with a written brief instead of the whole conversation. It runs on tier 1 unless its files fall under a floor, gets at most 6,000 characters of brief, and is stopped after 10 minutes. | `subtask.ts` |

The order above is the order in which the code applies the rules. Where two rules disagree, the later one wins, except that rule 10 may keep the current model but can never keep one that is below a floor.

## The models (current pool)

| Tier | Model | Effort | Input | Cached input | Cache write | Output | Cache lifetime |
|---|---|---|---|---|---|---|---|
| 3 | `anthropic/claude-sonnet-5-5` | medium | $2.00 | $0.10 | $2.50 | $10.00 | 5 min |
| 1 | `openai/gpt-6-luna` | medium | $0.10 | $0.01 | $0.125 | $0.50 | 5 min |

Prices are US dollars per million tokens. The strongest model costs 20 times the cheapest per input token, above the brief's minimum of 3 times.

**Where the prices come from.** These figures are the prices in Pi 1.9.1's own model catalogue, which Pi also uses for its cost display. Before the held-out runs they must be checked against each provider's price page, and this table updated if they differ (see KNOWN_GAPS.md). Cache lifetimes are set at the short end of what the providers publish. Anthropic's default cache lasts 5 minutes. OpenAI's in-memory cache usually lasts 5 to 10 minutes of inactivity.

## Changing the policy

Edit `policy/policy.yaml`, raise `policy_version`, and say why in the commit message. The loader refuses a file with an unknown or missing setting and names it. A misspelt rule therefore stops Pi with an error instead of quietly using a default. A policy change can be checked against past runs: every decision record in `traces/` holds the engine's inputs and output, so the decision can be replayed with the new rules.
