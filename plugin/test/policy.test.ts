import assert from "node:assert/strict";
import { test } from "node:test";
import { floorFor, globToRegExp, parsePolicy, PolicyError } from "../src/policy.ts";
import { POLICY_TEXT, policy } from "./helpers.ts";

test("the shipped policy parses", () => {
	const p = policy();
	assert.equal(p.policy_version, "1.0.0");
	assert.equal(p.models[0].tier, 1);
	assert.equal(p.models.at(-1)!.tier, 3);
});

test("a renamed key is an error that names it, never a silent default", () => {
	const renamed = POLICY_TEXT.replace("min_tier: 3", "minimum_tier: 3");
	assert.throws(() => parsePolicy(renamed), (e: Error) => e instanceof PolicyError && /unknown key "minimum_tier"/.test(e.message));
});

test("a missing key is an error", () => {
	const missing = POLICY_TEXT.replace(/^cost_ceiling_per_task_usd:.*$/m, "");
	assert.throws(() => parsePolicy(missing), /missing key "cost_ceiling_per_task_usd"/);
});

test("pinned model must be an allowed model", () => {
	assert.throws(() => parsePolicy(POLICY_TEXT.replace("pinned_model: anthropic/claude-sonnet-5-5", "pinned_model: openai/gpt-9")), /pinned_model/);
});

test("unknown engine is rejected", () => {
	assert.throws(() => parsePolicy(POLICY_TEXT.replace("engine: rules", "engine: vibes")), /unknown engine/);
});

test("globs", () => {
	assert.ok(globToRegExp("**/payments/**").test("src/payments/ledger.py"));
	assert.ok(globToRegExp("payments/**").test("payments/a/b.py"));
	assert.ok(!globToRegExp("payments/**").test("src/paymentsx/a.py"));
	assert.ok(globToRegExp("auth/*.py").test("auth/login.py"));
	assert.ok(!globToRegExp("auth/*.py").test("auth/x/login.py"));
});

test("floor matches absolute and relative paths", () => {
	const p = policy();
	assert.equal(floorFor(p, ["/testbed/app/auth/tokens.py"])?.tier, 3);
	assert.equal(floorFor(p, ["./payments/refund.py"])?.tier, 3);
	assert.equal(floorFor(p, ["docs/readme.md"]), null);
});
