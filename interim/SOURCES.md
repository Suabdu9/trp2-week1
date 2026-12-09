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

## `cold-cache-warm-assumption` — Pi's compaction changes the prompt prefix, breaking provider-side caching (`prompt_prefix_changed`)

- **Pi extensions**: `before_provider_request` lets a plugin rewrite the outgoing request, but Pi
  does not expose a first-class "compaction happened" event to a plugin through this surface — our
  plugin must infer cache coldness from elapsed time and the provider's published cache lifetime,
  which is exactly the gap this scenario exploits.
- **Anthropic, Prompt caching** — <https://docs.claude.com/en/docs/build-with-claude/prompt-caching>:
  prompt caching "references the entire prompt... up to and including the block designated with
  `cache_control`", so any per-request value placed ahead of that block (e.g. a timestamp inserted
  by compaction) invalidates the cached prefix for every later request, exactly the mechanism this
  scenario models as the task runner's `prompt_prefix_changed` fault.
- **OpenAI, Prompt caching** — <https://platform.openai.com/docs/guides/prompt-caching>: OpenAI's
  cache is also prefix-keyed and automatic, confirming this is a cross-provider property of
  prefix-based caching and not an artifact of one vendor's API.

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
