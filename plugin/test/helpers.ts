import { readFileSync } from "node:fs";
import { parsePolicy } from "../src/policy.ts";
import type { CacheView, Policy } from "../src/types.ts";

export const POLICY_TEXT = readFileSync(new URL("../../policy/policy.yaml", import.meta.url), "utf8");
export function policy(): Policy {
	return parsePolicy(POLICY_TEXT);
}
// A three-tier pool for tests that need a middle tier.
export function policy3(): Policy {
	return parsePolicy(
		POLICY_TEXT.replace(
			"  - id: openai/gpt-6-luna",
			"  - id: openai/gpt-6.1-terra\n    tier: 2\n    effort: medium\n    price_per_mtok: { input: 1.00, output: 5.00, cache_read: 0.05, cache_write: 1.25 }\n    cache_ttl_seconds: 300\n  - id: openai/gpt-6-luna",
		),
	);
}
export function features(over: Record<string, unknown> = {}) {
	return {
		call_index: 3, task_chars: 1200, task_mentions_tests: false, failed_commands_in_a_row: 0, failing_test_runs: 0,
		failing_test_runs_total: 0, max_same_file_edits: 0, edits_by_file: {} as Record<string, number>, turns_without_progress: 0,
		successful_calls_in_a_row: 1, tool_errors_total: 0, edits_total: 0, touched_paths: [] as string[], prefix_tokens_est: 20000,
		...over,
	};
}
export function cache(over: Partial<CacheView> = {}): CacheView {
	return { seconds_since_last_call: {}, reset: false, cached_prefix_tokens: 18000, avg_output_tokens: 400, ...over };
}
export function state(model: string, tier: number, over: Record<string, unknown> = {}) {
	return {
		tier, model, effort: "medium" as const, calls: 5, calls_since_switch: 5, switches: 0,
		step_up_baseline: { failing_test_runs: 0, same_file_edits: {} }, spend_usd: 0, slow_calls_in_a_row: {}, ...over,
	};
}
