# Design

## Shape

The plugin registers a Pi **virtual model**, `copperline/auto`. Pi calls its `route()` before **every** LLM request with the request's reason, the full message list and the router's saved state, and uses the physical model and thinking level it returns for that one request. Inside `route()`, `features.ts` reads signals, the engine advises, `decide.ts` (the policy) decides, `economics.ts` prices it and `index.ts` records it. Only `decide.ts` decides, and everything except `index.ts` and `subtask.ts` is pure and unit-tested.

## Engines and their shared interface

```ts
interface Engine { name: string; uses_llm: boolean;
  advise(features: SessionFeatures, current_tier?: Tier): { tier; effort?; confidence; reason } }
```

| | `rules` | `logistic` |
|---|---|---|
| Uses an LLM | no | no |
| How it decides | Fixed thresholds on failures, stalls, issue length and success streaks | Hand-weighted logistic score on the same features. Not trained (KNOWN_GAPS.md) |

The engine named in `policy.yaml` (or in `COPPERLINE_ENGINE`) is looked up by name. Swapping it changes no policy line, and a unit test runs every engine against the same policy object and checks the policy is unchanged.

**What an engine's answer can do.** It can raise a tier when it is confident (≥ `min_engine_confidence`). It can propose a step down, which the policy holds until 5 clean calls in a row.

**What it cannot do.** It cannot lower a floor: floors are applied after the engine and after every other rule (`decide.ts` step 8). It cannot bypass the cost ceiling or the no-switch rules either.

**Injection.** Task text can at most *raise* the tier (naming `auth/` raises a floor). An attacker gains spend, which the cost ceiling caps, except on floor paths, where the floor wins; we accept that.

## Levels of routing, and what each one receives

| Level | When | Context the work receives | What it costs |
|---|---|---|---|
| 1. Between LLM calls | Every request, through `route()` | Pi's own context, untouched: system prompt, tools, full history | Switching models rebuilds the cache. A switch is made only when the rules ask for it and, for a step down, only when it pays back (below) |
| 2. Sub-task | The model calls `delegate_subtask` | A **written spec only**: goal, known facts, file list, deliverable, check (`buildSpec`, at most 6,000 characters). No history, thinking or tool results. A fresh `pi --no-session` process | One cold-cache write of system prompt + spec (about 2.5k + spec tokens), on the tier-1 model unless the files hit a floor. Its usage goes into the parent session with `pi.appendUsage` and into a `level: "subtask"` record that names the spec file |

The plugin builds context only at level 2. It registers no `context`, `context_with_system` or `before_provider_request` handler, so it never rewrites the request Pi builds.

## The switch-cost model

Before each call the record logs **P** (prefix tokens: last reported prompt + output, plus ~4 characters per token appended since), **C** (cached tokens: the previous call's prompt) and **O** (average output). A cache is **warm** if its model's last call ended under `cache_ttl_seconds` ago with no compaction since. With prices r (cache read), w (cache write, or input where there is no write premium) and o (output):

```
stay   = warm ? C·r_cur + (P−C)·w_cur + O·o_cur   :   P·w_cur + O·o_cur
switch = P·w_new + O·o_new                    (a new model never reads the old model's cache)
steady per-call cost afterwards: P·r + Δ·w + O·o,   Δ = max(P−C, O)
payback (calls) = (switch − stay) / (steady_cur − steady_new)
```

The brief's example (60,000 warm tokens, read 0.05×, write 1.25×, target at one fifth the price: stay 3,000, switch 15,000) is a unit test.

**When a switch pays.** A step up is allowed at any time; it is a quality decision and its premium is logged. A step down on a warm cache waits unless payback is at most 8 calls. A cold cache is the cheap moment to switch: after an idle gap past the lifetime, after a compaction, and at every sub-task.

**What the pool means for this.** Our pool's cheap model is 20 times cheaper (`claude-sonnet-5-5` to `gpt-6-luna`), so writing the whole prefix to it often costs less than one warm read on the strong model. With this pool a step down pays at once; the payback rule only bites with a pool whose models are closer in price (unit test `NO SWITCH: … is held`).

After each call the record adds the usage the provider reported and `estimate_check`: predicted cost, actual cost and their ratio. That is how the estimate is checked against reality.

## Effort or model?

On the strongest model, a step-up raises **reasoning effort** instead. We price that as a cache rebuild too (`effort_changed`): Anthropic documents that a thinking-budget change invalidates message caches (system and tool caches survive), and OpenAI that `reasoning.effort` can change the prefix unless a configuration update is sent, which Pi does not send. The logs will show whether it missed.

## What a switch loses

Pi's `transformMessages` (pi-ai `api/transform-messages.js`) runs when the target model differs from the one that wrote a message. It drops that model's **thinking blocks**, including signed or encrypted reasoning. It strips **text signatures** and tool-call **thought signatures**. It may **rewrite tool-call ids** to the new provider's format. The new model also cannot read the old **prompt cache**.

Every switch record carries `lost_on_switch`. It counts the thinking blocks, an estimate of the thinking tokens, the signed blocks and the tool-call signatures written by the model being left.

A sub-task loses everything except its spec, by design. The parent loses nothing, since the sub-task's answer comes back as one tool result.

## Compaction

Pi compacts when the context nears the window (`threshold`, `overflow`) or on `/compact`. It replaces old history with a summary and restates the system prompt and tools. The prefix changes, so **every cache is cold afterwards**. On `session_compact` the router sets `cache.reset`, which makes every model cold in the next estimate. That turns the next call into a cheap moment to switch, and the receipt's pinned-A estimate prices that call as a full write.

Compaction summaries (`direct` requests) keep the current model. Router state lives on the session branch and survives compaction.

## Does a model change take effect at the next LLM call?

**Yes, in Pi 1.9.1, in both ways a plugin can make one.**

1. **Through `route()`.** By construction it runs per request. In `plugin/test/integration/run.sh` test 1, the fake server receives calls 1–2 on the cheap model and call 3 on the strong one, inside one agent run, right after the second failed command.
2. **Through `pi.setModel()` called mid-run.** The probe extension `setmodel-probe.ts` calls it inside the first `tool_call` handler, while the run is in progress. The fake server's log shows request 1 on the cheap model, the `setModel` timestamp after it, and request 2 already on the strong model.

Both run real Pi 1.9.1 against a local fake server that logs each request's `model` field.

## Visible and stoppable

The engineer can see and stop it four ways: a JSONL record per decision, `/route` (the last five decisions in plain words), a receipt per task (model mix, cost, cache hit rate, and an **estimate** of the same calls on A's model), and `/route off`, which pins Pi to `pinned_model` with `pi.setModel` so `route()` stops running. `node plugin/src/replay.ts <policy> traces/` replays recorded decisions under another policy or engine; under the policy that made them it reproduces every one (integration test 1b).
