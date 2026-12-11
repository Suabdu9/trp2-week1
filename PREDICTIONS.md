# Predictions

For each scenario in the interim submission: the probability (0 to 1) that **our plugin causes it in our own runs this week**, with reasons, and the exact test that decides whether it happened. `FAILURES.md` records what we saw, and the Brier score (Brier 1950) is computed from these numbers and those outcomes.

**Revision note.** The first version of this file (commit `a5910df`, 9 December) was written before the plugin existed. This version was rewritten on 11 December, after the plugin code was written and tested against a local fake model, and **before the first held-out run**. The commit history shows both. The probabilities changed because the design closed one failure path and opened another; the reasons are given under each scenario.

## `floor-without-a-net` — plugin-caused (a renamed policy field is read as a default, so sensitive work runs below its floor)

**P = 0.03**

**Happened if:** any Best decision record has `policy.floor` set (a touched path matched a floor) and a `model` whose tier is below that floor's `min_tier`, or the router loaded a policy whose floor section it could not read and carried on.

Our policy loader (`plugin/src/policy.ts`) rejects an unknown key and a missing key with an error that names it, and Pi does not start the router with a bad policy. So the silent-default mechanism of this scenario cannot happen in our code as written; the unit test `a renamed key is an error that names it, never a silent default` checks it. The floor is applied after the engine and after every other rule, and the no-switch rules cannot hold a model below it (`decide.ts`, step 8 and 9; four unit tests). What keeps this above zero: a bug in path matching (for example a path form we did not anticipate), and the fact that SWE-rebench repositories rarely have `payments/` or `auth/` directories, so the floor code will barely be exercised on the held-out tasks and a bug could go unseen.

## `fan-out-on-autopilot` — Pi-caused in the interim world (extra work per session multiplies spend)

**P = 0.20**

**Happened if:** on any held-out task, Best made more than twice as many LLM calls as A on the same task (sub-task calls included), and at least one `delegate_subtask` call was made in that Best run.

In the interim world, a Pi update turned on parallel sub-agents. Our plugin adds the same kind of risk itself: it gives the model a `delegate_subtask` tool, and nothing in the policy caps how many sub-tasks one task may start. Each sub-task is a fresh Pi process with its own calls and a cold cache. If the model leans on the tool, a Best run can make many more calls than A. What pulls this down: sub-tasks run on the cheapest tier, so the money harm is smaller than the call count suggests; the tool description asks for short, self-contained investigations only; and the cost ceiling stops step-ups once a task has spent its budget. What pushes it up: we have not seen how often real models call the tool on SWE-rebench tasks, and run-to-run variation alone can double call counts on hard tasks.

## `the-price-sheet-lagged` — provider-caused (usage field names change, so cached tokens read as zero and cost estimates go wrong)

**P = 0.15**

**Happened if:** in the Best runs, a provider in the pool reports `cacheRead = 0` on every call of a task with more than 10 calls on that model, while that provider's documentation says prompts of that length are cached; or the router's `estimate_check.ratio` (actual ÷ predicted cost of the next call) is above 2 or below 0.5 on more than a quarter of calls for one model.

The router does not read provider responses itself: Pi normalises each provider's usage into `input`, `output`, `cacheRead`, `cacheWrite`, and the router reads those. So a field rename at a provider would show up as Pi reporting zero cached tokens, which our estimates would then contradict. We think that is unlikely this week (Pi 1.9.1 was released on 10 December and is current with the providers' APIs). The more likely way to land on the same symptom is our own price sheet: `policy/policy.yaml` holds hand-entered prices and cache lifetimes, and a wrong number there makes estimates drift from reported usage in exactly the way this scenario's milestones describe. Free-tier models, if we end up using them, may also report caching differently from the paid tiers we priced.
