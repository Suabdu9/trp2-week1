# Claims

Each claim has a confidence and the file that backs it. None of them reaches beyond the held-out runs. Claims about cost, accuracy and time on SWE-rebench are added only from `RESULTS.md` once the held-out runs exist.

## About the plugin (backed by code and tests)

| # | Claim | Confidence | Evidence |
|---|---|---|---|
| 1 | No engine answer, rule or task text can put work below a floor: the floor is applied after the engine and every other rule, and the no-switch rules cannot hold a model below it. | High | `plugin/src/decide.ts` steps 8–9; unit tests `FLOOR: …` (4 tests) in `plugin/test/decide.test.ts` |
| 2 | The two engines swap with no policy change, and every engine respects floors. | High | `plugin/src/engines/index.ts`; test `engines swap with no policy change…` |
| 3 | A misspelt, renamed or missing policy setting stops the router with an error naming it; it is never read as a default. | High | `plugin/src/policy.ts` `exactKeys`; tests `a renamed key…`, `a missing key…` |
| 4 | Every routed call is priced for staying and for switching before it is made, from prefix size, cache state and prices, and is logged with the usage the provider then reported. | High that it is logged; **unknown** how close the estimates are on real providers until the held-out runs | `plugin/src/economics.ts`, `index.ts` (`estimate_check`); integration test 1 |
| 5 | The estimator reproduces the brief's worked example (stay 3,000, switch 15,000 token-equivalents). | High | `plugin/test/economics.test.ts` |
| 6 | In Pi 1.9.1, a model change made during an agent run takes effect at the next LLM call, both through the router and through `pi.setModel()`. | High for Pi 1.9.1 with an OpenAI-compatible endpoint; not tested on other provider APIs | `plugin/test/integration/run.sh` tests 1 and 2 (fake model server log) |
| 7 | A sub-task receives only its written spec, in a fresh Pi process, and its usage is recorded. | High | `plugin/src/subtask.ts`; integration test 3 |
| 8 | Recorded decisions can be replayed under another policy or engine, and under the original policy they reproduce exactly. | High on the fake-model records; to be re-checked on the held-out traces | `plugin/src/replay.ts`; integration test 1b |
| 9 | `/route off` and `--route-off` pin Pi to one model, and no routing decisions are made afterwards. | High | `plugin/src/index.ts` `turnOff`; integration test 5; unit test `routing off pins…` |
| 10 | With our current pool (cheap model about 20× cheaper per token), a step down pays back at once even on a warm cache, so the payback rule only matters for pools whose models are closer in price. | Medium: holds at list prices; depends on real cache behaviour | `economics.ts`; unit tests `NO SWITCH: … is held` (3× pool) and `STEP DOWN: …` |

## About results on the held-out tasks

Added from RESULTS.md after the runs. Until then we make no claim about savings, accuracy or speed.

## Findings nobody asked about

- **Pi's parser swallows the prompt after an extension's boolean flag.** In Pi 1.9.1, `dist/cli/args.js` lines 278–292 give any unknown `--flag` the next argument as its value. So `pi --route-off "task"` runs with no prompt. Evidence: integration test 5 failed with zero model requests until we added `--`. Details in KNOWN_GAPS.md item 15.
