# Predictions

For each scenario: the probability (0–1) that its mechanism actually happens in our own plugin's runs this week, and why. These will be scored against `FAILURES.md` with a Brier score (Brier 1950) at the final deadline.

## `floor-without-a-net` — plugin-caused (`policy_field_renamed`: policy field renamed, reader falls back to a default)

**P = 0.55**

Our policy file is a single YAML document the decision engine and the floor-check both read, and we do not yet have a contract test that fails loudly when a field name changes. A silent-default read (rather than a hard error on an unknown field) is the natural failure mode of a permissive parser, and we are building our own policy loader rather than adopting a schema-enforced one this week. The main thing pulling this below 0.7: we control both ends of this file in Week 1 (no separate "release" process yet, no other team touching the schema), so the renamed-field trigger condition is less likely to occur by accident than it will once the policy file is actually owned by a platform team. It is highly likely *in principle* (this is exactly the kind of bug a silent default produces) but only moderately likely to actually *fire* this week, because nothing is forcing a schema change yet unless we introduce one ourselves while iterating on the policy format.

## `fan-out-on-autopilot` — Pi-caused (`traffic_spike`: a Pi release turns on parallel sub-agents and multiplies the tasks each session sends)

**P = 0.40**

Coding agents are moving toward spawning parallel sub-agents on their own (Claude Code already does, and its docs warn that running several sessions or subagents at once multiplies token usage), so a Pi release that changes how much work one session fans out into is a realistic event, not an exotic one. Our plugin sits downstream of that decision: it sees each task Pi sends, but nothing tells it "this session now sends twice as many", so it routes every extra sub-task faithfully and the shared budget absorbs the extra load until spend gives it away. We put this below the floor bug for two reasons: Pi updates are something we can pin, and our first week has a small number of long-lived sessions, so a fan-out change would show up in task counts quickly. We put it well above zero because nothing in the plugin today caps per-session volume, so if Pi does change its default we will not stop it, only notice it.

## `the-price-sheet-lagged` — provider-caused (`usage_fields_renamed`: provider API version flips, usage-field names change without notice)

**P = 0.25**

Provider price sheets (Prompt caching prices A; Prompt caching prices B) do change, but not on a weekly cadence — this is the lowest-probability scenario because nothing in our one-week build window gives a provider a strong reason to reprice mid-week, and our pool has at least two providers, which dilutes the chance that the specific provider whose price changes is also the one we are routed to at that moment. We keep this above zero (rather than near-zero) because we are explicitly warned that "these ratios change and differ by provider," or because our own price sheet could simply be hand-entered incorrectly at build time, which the scenario's milestones do not distinguish from a genuine provider-side change — either path lands on the same observable symptom (stay/switch estimate contradicted by actual billed usage).
