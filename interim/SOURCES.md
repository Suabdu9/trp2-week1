# Sources

For each scenario's mechanism: where it is documented, or where we observed it, cited by the alias
used in the Week 1 brief's reference list, plus the real external documentation that alias points to.

## `floor-without-a-net` — renamed policy field read as a silent default (`policy_field_renamed`)

- Observed in our own build: this is how our policy loader behaves today when asked to read a key
  that no longer exists in a YAML document (falls back to a declared default rather than raising) —
  not yet a documented vendor behaviour, but a property of the parser/loader we chose, confirmed by
  running it against an edited copy of our own `policy.yaml` with the field renamed.
- **Pi extensions**: the plugin's policy is read once per decision and is not itself part of Pi's
  own extension API — the brief's requirement that "nothing in the task text can push the policy
  below a floor" is what makes a silent schema drift (rather than an explicit override) the
  dangerous failure mode here, since there is no attacker and no task text involved, only an
  internal release.
- Modelled in the training world against the Sim Hours engine's own `software/model-router`
  component (`policy_field_renamed` fault hook: "the policy service publishes a new schema that
  renames the floor field; the routing plugin still reads the old name, finds nothing and treats
  the floor as 0" — failure mode `renamed-field-read-as-default`), which independently confirms
  this is a recognised class of routing-plugin bug, not a one-off we invented.

## `fan-out-on-autopilot` — a Pi release turns on parallel sub-agents, multiplying tasks per session (`traffic_spike`)

- **Claude Code, Run agents in parallel** — <https://code.claude.com/docs/en/agents>: a coding agent
  that runs several sessions or subagents at once multiplies its token usage; this is the
  behaviour the scenario gives Pi after an update, with the extra sub-tasks arriving at our router
  as ordinary tasks.
- **Claude Code, Subagents** — <https://code.claude.com/docs/en/sub-agents>: a coding agent may
  spawn subagents on its own when it judges a task fits, so the fan-out is not something the
  operator necessarily asked for.
- **Anthropic, Rate limits** — <https://docs.anthropic.com/en/api/rate-limits>: limits are counted
  per minute in requests and tokens, which is why the extra sub-tasks show up first as volume
  against a shared per-minute budget and in spend, not as errors.
- **Engine component** `software/task-runner@1.0.0`: its `traffic_spike` fault (failure mode
  `backlog-from-traffic-spike`) multiplies the tasks each process sends, capped at 40 a minute in
  all. We have **not** confirmed that Pi itself ships a parallel-sub-agent default; the scenario
  models a Pi release changing fan-out, the general risk the sources above describe.

## `the-price-sheet-lagged` — provider API version silently changes the usage-field schema (`usage_fields_renamed`)

- **Anthropic** and **OpenAI** prompt-caching docs (above): both describe cache pricing and usage
  reporting as part of the provider's own API surface, which is exactly the kind of field that
  changes between API versions without the caller necessarily noticing at the call site.
- **OpenRouter, Auto Router** — <https://openrouter.ai/docs/guides/routing/routers/auto-router>:
  "Switching models costs extra while the new model rebuilds the prompt cache, so the router is
  restrained about it" — cited in the brief as a commercial router that already treats
  cache/price assumptions as load-bearing for a routing decision, which is the same class of
  assumption this scenario's mechanism breaks (our usage meter silently stops reading the cached
  share it is pricing against).
- Modelled against the Sim Hours engine's own `software/llm-provider` component
  (`usage_fields_renamed` fault hook: "the account's default moves to API v2... so clients reading
  `cached_tokens` read nothing" — failure mode `renamed-field-read-as-default`), which is the engine
  authors' own worked example of exactly this provider-side schema-drift class of bug.
