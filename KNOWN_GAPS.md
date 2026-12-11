# Known gaps

Every gap we know of, most serious first. If grading finds one that is not here, that is a gap in this list too.

## Evaluation

1. **Held-out runs: not yet run at the time of this commit.** RESULTS.md, FAILURES.md and MEMO.md can only be written from the A, B and Best runs on the shared ids. If any held-out id or configuration is missing when we submit, RESULTS.md shows it as `missing`; no number is filled in by hand.
2. **One run per configuration per task.** We cannot afford repeats, so run-to-run noise cannot be separated from the effect of routing. A difference of one or two passed tasks between A and Best is within what noise alone produces on a set this size.
3. **No tuning runs on other SWE-rebench tasks.** The thresholds in `policy.yaml` and the engines' weights were set by reasoning, then checked by unit tests and a fake model, not tuned on real tasks.
4. **Prices.** `policy/policy.yaml` takes its prices from Pi 1.9.1's model catalogue. They have not yet been checked line by line against the providers' price pages. If we run on free tiers, the price actually paid is $0. RESULTS.md reports costs at list prices and says so.

## Router

5. **The logistic engine is not trained.** Its weights are set by hand (`engines/index.ts`). It is a second engine behind the same interface, not a learned model.
6. **Cache model assumptions.** The estimator assumes:
   - a warm cache holds the whole previous prompt;
   - a target model's cache is always cold, even if that model answered recently, which overstates the switch cost;
   - an effort change rebuilds the message cache.

   Providers cache in blocks (OpenAI rounds cached tokens to multiples of 128) and keep caches for a variable time. `estimate_check` in each record shows how far off the estimate was, but we have no real-provider data on this yet.
7. **Prefix size between calls is estimated** at about 4 characters per token for content appended since the last reported usage.
8. **Pi's own cache warming is left at Pi's default.** Its usage is counted in RESULTS.md (as `usage` entries in the session) but not in the router's per-call estimates.
9. **Sub-tasks are not capped per task.** A model that leans on `delegate_subtask` can multiply calls. This is the risk behind our `fan-out-on-autopilot` prediction. The cost ceiling stops step-ups but does not stop sub-tasks.
10. **Floors are barely exercised on SWE-rebench.** Few repositories have `payments/` or `auth/` directories. Floors are checked by unit tests, not by held-out evidence.
11. **"Successful call" is coarse.** A call with no tool use and no error counts toward the step-down streak.
12. **Latency per call** is measured from Pi's `turn_start` to the assistant `message_end`. It includes Pi's hooks and the router's own decision time, and is not the provider's time to first token.

## Platform

13. **The Harbor adapter has not been run end to end in our build environment** (no Docker there). Its install step and the router's `plugin_loaded` record must be confirmed on the first real run; `runs/*/*/agent/router/events.jsonl` is that evidence.
14. **A and B load the plugin in observe mode.** It registers no model, tool or prompt change; it only records calls. Pi still runs one more extension than a bare Pi would.
15. **`--route-off` needs `--` before a prompt argument.** Pi 1.9.1's argument parser (`dist/cli/args.js`, lines 278–292) gives every unknown `--flag` the next argument as its value unless that argument starts with `-` or `@`. It does this before extensions declare their flags as boolean. `pi --model copperline/auto --route-off "Fix it"` therefore runs with no prompt. Use `--route-off -- "Fix it"` or `COPPERLINE_ROUTE_OFF=1`. Found by our integration test (test 5); not yet reported upstream.
16. **Jev was not used** (no access). Both engines are ours and neither uses an LLM.
