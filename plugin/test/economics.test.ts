import assert from "node:assert/strict";
import { test } from "node:test";
import { estimateSwitch } from "../src/economics.ts";
import type { ModelSpec } from "../src/types.ts";
import { cache } from "./helpers.ts";

// The brief's worked example: 60,000-token prefix; cache read 0.05x and write 1.25x of base input;
// target model at one fifth of the price. Staying = 3,000 token-equivalents, switching = 15,000.
const frontier: ModelSpec = { id: "a/frontier", tier: 3, effort: "medium", cache_ttl_seconds: 300, price_per_mtok: { input: 1, output: 0, cache_read: 0.05, cache_write: 1.25 } };
const fifth: ModelSpec = { id: "b/cheap", tier: 1, effort: "medium", cache_ttl_seconds: 300, price_per_mtok: { input: 0.2, output: 0, cache_read: 0.01, cache_write: 0.25 } };

test("brief example: switching on a warm 60k prefix costs 5x staying", () => {
	const e = estimateSwitch(frontier, fifth, 60000, cache({ cached_prefix_tokens: 60000, avg_output_tokens: 1, seconds_since_last_call: { "a/frontier": 10 } }));
	assert.ok(e.current_cache_warm);
	assert.equal(Math.round(e.stay_usd * 1e6), 3000);
	assert.equal(Math.round(e.switch_usd * 1e6), 15000);
	assert.ok(e.payback_calls !== null && e.payback_calls > 1);
});

test("cold cache (idle past TTL): the switch is cheaper at once", () => {
	const e = estimateSwitch(frontier, fifth, 60000, cache({ cached_prefix_tokens: 60000, avg_output_tokens: 1, seconds_since_last_call: { "a/frontier": 900 } }));
	assert.equal(e.current_cache_warm, false);
	assert.ok(e.switch_usd < e.stay_usd);
	assert.equal(e.payback_calls, 0);
});

test("after a compaction every cache is cold", () => {
	const e = estimateSwitch(frontier, fifth, 60000, cache({ reset: true, cached_prefix_tokens: 60000, seconds_since_last_call: { "a/frontier": 5 } }));
	assert.equal(e.current_cache_warm, false);
});

test("a dearer target never pays back on cost", () => {
	const e = estimateSwitch(fifth, frontier, 60000, cache({ cached_prefix_tokens: 60000, seconds_since_last_call: { "b/cheap": 5 } }));
	assert.equal(e.payback_calls, null);
});

test("provider without a cache-write price bills the fresh prefix at the input price", () => {
	const noWrite: ModelSpec = { ...fifth, id: "c/nowrite", price_per_mtok: { input: 0.2, output: 0, cache_read: 0.02, cache_write: 0 } };
	const e = estimateSwitch(frontier, noWrite, 10000, cache({ cached_prefix_tokens: 0, avg_output_tokens: 1 }));
	assert.equal(Math.round(e.switch_usd * 1e6), Math.round(10000 * 0.2));
});
