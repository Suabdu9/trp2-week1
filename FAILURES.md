# Failures

Every failure of the plugin seen in our runs, each matched to a scenario in `PREDICTIONS.md` where one fits. A failure is anything the plugin did that it should not have done, or failed to do: a wrong model choice, a broken record, a crash or a bad estimate. A task that Best failed is not by itself a plugin failure; it is listed here only if the traces show the plugin contributed.

## Held-out runs

Not run yet at this commit. For each prediction, the check in `PREDICTIONS.md` will be run on the Best traces and its outcome recorded here: happened (1) or did not (0). The Brier score is then the mean of (p − outcome)² over the three predictions.

| Scenario | p | Outcome | Evidence |
|---|---|---|---|
| floor-without-a-net | 0.03 | pending | |
| fan-out-on-autopilot | 0.20 | pending | |
| the-price-sheet-lagged | 0.15 | pending | |

## Failures seen while building (fake model, not held-out)

| # | What happened | Matches a scenario? | Fixed in |
|---|---|---|---|
| 1 | The no-switch rule "hold a new model for 3 calls" also held the *first* model of a task, so the first step-up would have been delayed by two calls. Found by reading the code while writing integration test 1, before it ran. | No | `decide.ts` (hold applies only after a real switch); integration test 1 |
| 2 | A failed test run followed by a successful edit still counted as "failed commands in a row", so the router could step up after work had moved on. Found by a failing unit test (expected 1, got 2). | No | `features.ts` (a landed edit resets the run); unit test `signals: …` |
| 3 | `--route-off "task"` started Pi with no prompt (see KNOWN_GAPS.md item 15). | No | Documented; integration test 5 uses `--` |
