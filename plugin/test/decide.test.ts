import assert from "node:assert/strict";
import { test } from "node:test";
import { decide } from "../src/decide.ts";
import { ENGINES, logisticEngine, rulesEngine } from "../src/engines/index.ts";
import type { Engine } from "../src/types.ts";
import { cache, features, policy, policy3, state } from "./helpers.ts";

const STRONG = "anthropic/claude-sonnet-5-5";
const CHEAP = "openai/gpt-6-luna";
const alwaysCheap: Engine = { name: "always-cheap", uses_llm: false, advise: () => ({ tier: 1, confidence: 1, reason: "cheap" }) };
const alwaysStrong: Engine = { name: "always-strong", uses_llm: false, advise: () => ({ tier: 3, confidence: 1, reason: "strong" }) };

test("first call starts on the start tier when the engine has no confident view", () => {
	const { decision } = decide({ policy: policy(), engine: rulesEngine, features: features({ call_index: 0 }), state: undefined, reason: "user", cache: cache(), routingOff: false });
	assert.equal(decision.model, CHEAP);
	assert.equal(decision.switched, false);
});

test("FLOOR: an engine that says cheap cannot go below the floor for auth/ work", () => {
	const { decision } = decide({ policy: policy(), engine: alwaysCheap, features: features({ touched_paths: ["src/auth/session.py"] }), state: state(CHEAP, 1), reason: "continuation", cache: cache(), routingOff: false });
	assert.equal(decision.model, STRONG);
	assert.match(decision.rule, /^floor:/);
});

test("FLOOR beats the cost ceiling", () => {
	const { decision } = decide({ policy: policy(), engine: alwaysCheap, features: features({ touched_paths: ["payments/refund.py"] }), state: state(STRONG, 3, { spend_usd: 99 }), reason: "continuation", cache: cache(), routingOff: false });
	assert.equal(decision.model, STRONG);
});

test("FLOOR beats the no-switch hold rules", () => {
	const { decision } = decide({ policy: policy(), engine: alwaysCheap, features: features({ touched_paths: ["auth/x.py"] }), state: state(CHEAP, 1, { calls_since_switch: 0 }), reason: "continuation", cache: cache(), routingOff: false });
	assert.equal(decision.model, STRONG);
});

test("task text naming a sensitive path can raise the tier but nothing lowers it", () => {
	const { decision } = decide({ policy: policy(), engine: alwaysCheap, features: features({ touched_paths: ["app/payments/fees.py"], successful_calls_in_a_row: 50 }), state: state(STRONG, 3), reason: "continuation", cache: cache({ reset: true }), routingOff: false });
	assert.equal(decision.model, STRONG);
});

test("engines swap with no policy change, and every engine respects floors", () => {
	const p = policy();
	const before = JSON.stringify(p);
	for (const e of Object.values(ENGINES)) {
		const { decision } = decide({ policy: p, engine: e, features: features({ touched_paths: ["auth/a.py"] }), state: state(CHEAP, 1), reason: "continuation", cache: cache(), routingOff: false });
		assert.equal(decision.model, STRONG, e.name);
		assert.equal(decision.engine.name, e.name);
	}
	assert.equal(JSON.stringify(p), before);
});

test("step up on two failed commands in a row", () => {
	const { decision, state: next } = decide({ policy: policy(), engine: rulesEngine, features: features({ failed_commands_in_a_row: 2, successful_calls_in_a_row: 0 }), state: state(CHEAP, 1), reason: "continuation", cache: cache(), routingOff: false });
	assert.equal(decision.model, STRONG);
	assert.equal(decision.switched, true);
	assert.ok(next.calls_since_switch === 0);
});

test("step up on failing test runs counts only runs since the last step up", () => {
	const f = features({ failing_test_runs: 3, failing_test_runs_total: 3 });
	const s = state(CHEAP, 1, { step_up_baseline: { failing_test_runs: 2, same_file_edits: {} } });
	const { decision } = decide({ policy: policy(), engine: { ...alwaysCheap, advise: () => ({ tier: 1, confidence: 0.1, reason: "" }) }, features: f, state: s, reason: "continuation", cache: cache(), routingOff: false });
	assert.equal(decision.model, CHEAP);
});

test("already on the strongest model, a step-up raises effort instead", () => {
	const { decision } = decide({ policy: policy(), engine: rulesEngine, features: features({ failed_commands_in_a_row: 2, successful_calls_in_a_row: 0 }), state: state(STRONG, 3), reason: "continuation", cache: cache(), routingOff: false });
	assert.equal(decision.model, STRONG);
	assert.equal(decision.effort, "high");
	assert.match(decision.rule, /^step_up_effort/);
});

test("NO SWITCH: a step down on a warm, large cache that does not pay back in time is held", () => {
	// Pool where the cheap model is only ~3x cheaper: rebuilding a 120k warm cache costs more than staying.
	const p = policy();
	p.models[0].price_per_mtok = { input: 0.7, output: 3.5, cache_read: 0.07, cache_write: 0.875 };
	p.no_switch.payback_horizon_calls = 8;
	const { decision } = decide({ policy: p, engine: rulesEngine, features: features({ successful_calls_in_a_row: 6, edits_total: 2, prefix_tokens_est: 120000 }), state: state(STRONG, 3), reason: "continuation", cache: cache({ cached_prefix_tokens: 120000, seconds_since_last_call: { [STRONG]: 4 } }), routingOff: false });
	assert.equal(decision.model, STRONG);
	assert.equal(decision.rule, "no_switch:switch_does_not_pay_back_in_time");
});

test("STEP DOWN: the same step down goes ahead when the cache is cold", () => {
	const { decision } = decide({ policy: policy(), engine: rulesEngine, features: features({ successful_calls_in_a_row: 6, edits_total: 2, prefix_tokens_est: 120000 }), state: state(STRONG, 3), reason: "continuation", cache: cache({ cached_prefix_tokens: 120000, seconds_since_last_call: { [STRONG]: 900 } }), routingOff: false });
	assert.equal(decision.model, CHEAP);
	assert.equal(decision.switched, true);
});

test("step down needs a success streak", () => {
	const { decision } = decide({ policy: policy(), engine: alwaysCheap, features: features({ successful_calls_in_a_row: 2 }), state: state(STRONG, 3), reason: "continuation", cache: cache({ reset: true }), routingOff: false });
	assert.equal(decision.model, STRONG);
	assert.ok(decision.rules_considered.some((r) => r.startsWith("engine_step_down_held")));
});

test("NO SWITCH: a new model is held for min_calls_between_switches", () => {
	const { decision } = decide({ policy: policy(), engine: alwaysStrong, features: features(), state: state(CHEAP, 1, { calls_since_switch: 1, switches: 1 }), reason: "continuation", cache: cache(), routingOff: false });
	assert.equal(decision.model, CHEAP);
	assert.equal(decision.rule, "no_switch:min_calls_between_switches");
});

test("NO SWITCH: retries stay on the model", () => {
	const { decision } = decide({ policy: policy(), engine: alwaysStrong, features: features(), state: state(CHEAP, 1), reason: "retry", cache: cache(), routingOff: false });
	assert.equal(decision.model, CHEAP);
	assert.equal(decision.rule, "no_switch:retry_stays_on_model");
});

test("cost ceiling moves to the cheapest tier", () => {
	const { decision } = decide({ policy: policy(), engine: alwaysStrong, features: features(), state: state(STRONG, 3, { spend_usd: 2 }), reason: "continuation", cache: cache({ reset: true }), routingOff: false });
	assert.equal(decision.model, CHEAP);
	assert.equal(decision.rule, "cost_ceiling");
});

test("latency target steps down after 3 slow calls", () => {
	const { decision } = decide({ policy: policy(), engine: { ...alwaysStrong, advise: () => ({ tier: 3, confidence: 0.1, reason: "" }) }, features: features(), state: state(STRONG, 3, { slow_calls_in_a_row: { [STRONG]: 3 } }), reason: "continuation", cache: cache({ reset: true }), routingOff: false });
	assert.equal(decision.model, CHEAP);
	assert.equal(decision.rule, "latency_target");
});

test("routing off pins the policy's pinned model", () => {
	const { decision } = decide({ policy: policy(), engine: alwaysCheap, features: features(), state: state(CHEAP, 1), reason: "continuation", cache: cache(), routingOff: true });
	assert.equal(decision.model, STRONG);
	assert.equal(decision.rule, "routing_off");
});

test("three-tier pool: one step at a time", () => {
	const { decision } = decide({ policy: policy3(), engine: rulesEngine, features: features({ failed_commands_in_a_row: 2, successful_calls_in_a_row: 0 }), state: state(CHEAP, 1), reason: "continuation", cache: cache(), routingOff: false });
	// rules engine advises tier 3 with confidence 0.7 here; engine advice may jump straight up.
	assert.equal(decision.model, STRONG);
	const r2 = decide({ policy: policy3(), engine: { ...alwaysCheap, advise: () => ({ tier: 1, confidence: 0.1, reason: "" }) }, features: features({ failed_commands_in_a_row: 2, successful_calls_in_a_row: 0 }), state: state(CHEAP, 1), reason: "continuation", cache: cache(), routingOff: false });
	assert.equal(r2.decision.model, "openai/gpt-6.1-terra");
});

test("logistic engine output is a valid tier with confidence in [0.5, 1]", () => {
	for (const fails of [0, 1, 3, 6]) {
		const a = logisticEngine.advise(features({ failed_commands_in_a_row: fails }) as never, 1);
		assert.ok([1, 2, 3].includes(a.tier));
		assert.ok(a.confidence >= 0.5 && a.confidence <= 1);
	}
});
