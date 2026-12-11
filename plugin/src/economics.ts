// Prices a switch before it happens. DESIGN.md "The switch-cost model" describes the formulas.
//
// The next call sends the whole conversation (its prefix) again. On the model that answered the
// previous call, and while that model's cache is still warm, the part of the prefix the previous
// call already sent is read from the cache at the cache-read price; only the new part is written.
// On any other model, or once the cache is cold, the whole prefix is written again: at the
// provider's cache-write price where it has one (Anthropic: 1.25x input), else at the input price.

import type { CacheView, ModelSpec, Prices, SwitchEstimate } from "./types.ts";

const PER_TOKEN = 1 / 1_000_000;

/** Price of tokens written to (or sent uncached into) a fresh cache. */
export function writePrice(p: Prices): number {
	return p.cache_write > 0 ? p.cache_write : p.input;
}

export function isWarm(model: ModelSpec, cache: CacheView): boolean {
	if (cache.reset) return false;
	const s = cache.seconds_since_last_call[model.id];
	return s !== undefined && s < model.cache_ttl_seconds;
}

/** Cost of one call with `cached` tokens read from cache and `fresh` tokens written. */
export function callCost(p: Prices, cached: number, fresh: number, output: number): number {
	return (cached * p.cache_read + fresh * writePrice(p) + output * p.output) * PER_TOKEN;
}

/**
 * Estimate the next call if we stay on `current` versus switch to `target`.
 * prefixTokens: tokens the next request will carry (system prompt + tools + history).
 */
export function estimateSwitch(
	current: ModelSpec | undefined,
	target: ModelSpec,
	prefixTokens: number,
	cache: CacheView,
): SwitchEstimate {
	const out = Math.max(1, Math.round(cache.avg_output_tokens));
	const cachedPrefix = Math.min(cache.cached_prefix_tokens, prefixTokens);
	const newTokens = Math.max(0, prefixTokens - cachedPrefix);
	// Steady state: after one call each side is warm and each later call adds about `delta` new tokens.
	const delta = Math.max(newTokens, out);

	const currentWarm = current ? isWarm(current, cache) : false;
	const targetWarm = isWarm(target, cache);

	let stay = 0;
	let staySteady = 0;
	if (current) {
		stay = currentWarm
			? callCost(current.price_per_mtok, cachedPrefix, newTokens, out)
			: callCost(current.price_per_mtok, 0, prefixTokens, out);
		staySteady = callCost(current.price_per_mtok, prefixTokens, delta, out);
	}
	// The target model's cache is warm only if it answered recently in this same context, and then
	// only for the prefix it last saw; we count it as cold unless it answered the previous call,
	// which is the conservative choice (it can only overstate the switch cost).
	const sw = callCost(target.price_per_mtok, 0, prefixTokens, out);
	const swSteady = callCost(target.price_per_mtok, prefixTokens, delta, out);

	let payback: number | null = null;
	if (current && current.id !== target.id) {
		const extra = sw - stay;
		const saving = staySteady - swSteady;
		if (extra <= 0) payback = 0;
		else if (saving > 0) payback = Math.ceil(extra / saving);
		else payback = null; // the new model is not cheaper per call: a switch never pays back on cost
	}

	return {
		prefix_tokens: prefixTokens,
		new_tokens: newTokens,
		current_model: current?.id,
		target_model: target.id,
		current_cache_warm: currentWarm,
		target_cache_warm: targetWarm,
		stay_usd: round6(stay),
		switch_usd: round6(sw),
		stay_steady_usd: round6(staySteady),
		switch_steady_usd: round6(swSteady),
		payback_calls: payback,
	};
}

/** Cost of a call from the usage the provider reported, at the policy's prices. */
export function reportedCost(p: Prices, usage: { input: number; output: number; cacheRead: number; cacheWrite: number }): number {
	return (
		(usage.input * p.input + usage.cacheRead * p.cache_read + usage.cacheWrite * writePrice(p) + usage.output * p.output) *
		PER_TOKEN
	);
}

export function round6(x: number): number {
	return Math.round(x * 1e6) / 1e6;
}
