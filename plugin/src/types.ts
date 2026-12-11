// Shared types for the Copperline router. Pure data: no Pi imports here, so the policy,
// engines and estimator can be unit-tested without Pi.

export type Tier = number; // 1 = cheapest ... 3 = strongest
export type Effort = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export interface Prices {
	input: number; // USD per million uncached input tokens
	output: number; // USD per million output tokens
	cache_read: number; // USD per million cached input tokens read
	cache_write: number; // USD per million input tokens written to the cache (0 = provider bills writes as normal input)
}

export interface ModelSpec {
	id: string; // "provider/model"
	tier: Tier;
	effort: Effort;
	price_per_mtok: Prices;
	cache_ttl_seconds: number;
}

export interface FloorRule {
	name: string;
	paths: string[];
	min_tier: Tier;
}

export interface Policy {
	policy_version: string;
	engine: string;
	min_engine_confidence: number;
	pinned_model: string;
	models: ModelSpec[];
	start_tier: Tier;
	cost_ceiling_per_task_usd: number;
	latency_target_seconds_per_call: number;
	floors: FloorRule[];
	step_up: {
		failed_commands_in_a_row: number;
		failing_test_runs: number;
		same_file_edits: number;
		turns_without_progress: number;
	};
	step_down: {
		successful_calls_in_a_row: number;
		require_cheap_moment: boolean;
	};
	no_switch: {
		min_calls_between_switches: number;
		payback_horizon_calls: number;
		never_on_retry: boolean;
	};
	subtasks: {
		enabled: boolean;
		tier: Tier;
		max_spec_chars: number;
		timeout_seconds: number;
	};
}

/** Signals and features read from the session transcript before a call. */
export interface SessionFeatures {
	call_index: number; // 0-based index of this LLM call in the task
	task_chars: number; // length of the first user message
	task_mentions_tests: boolean;
	failed_commands_in_a_row: number;
	failing_test_runs: number; // test runs since the last step up whose output reported failures
	max_same_file_edits: number; // edits to the most-edited file since the last step up
	turns_without_progress: number;
	successful_calls_in_a_row: number;
	tool_errors_total: number;
	edits_total: number;
	touched_paths: string[]; // files read, edited or written, plus paths named in the task text
	prefix_tokens_est: number;
}

/** What an engine returns: advice only. */
export interface EngineAdvice {
	tier: Tier;
	effort?: Effort;
	confidence: number; // 0..1
	reason: string;
}

/** The one interface every engine implements. */
export interface Engine {
	name: string;
	uses_llm: boolean;
	advise(features: SessionFeatures, current_tier: Tier | undefined): EngineAdvice;
}

export interface CacheView {
	/** Seconds since the last call on each model id, or undefined if never called in this context. */
	seconds_since_last_call: Record<string, number | undefined>;
	/** True after a compaction or at the start of a sub-task: every cache counts as cold. */
	reset: boolean;
	/** Prompt tokens of the previous call (what the cache can hold), 0 if none. */
	cached_prefix_tokens: number;
	/** Average output tokens per call so far (default when none). */
	avg_output_tokens: number;
}

export interface SwitchEstimate {
	prefix_tokens: number;
	new_tokens: number;
	current_model: string | undefined;
	target_model: string;
	current_cache_warm: boolean;
	target_cache_warm: boolean;
	stay_usd: number; // estimated cost of the next call if we stay
	switch_usd: number; // estimated cost of the next call if we switch
	stay_steady_usd: number; // per-call cost after that, staying
	switch_steady_usd: number; // per-call cost after that, on the new model
	payback_calls: number | null; // calls for a switch to pay back its extra cost; null = never
}

export interface RouterState {
	tier: Tier;
	model: string;
	effort: Effort;
	calls: number;
	calls_since_switch: number;
	switches: number;
	step_up_baseline: { failing_test_runs: number; same_file_edits: Record<string, number> };
	spend_usd: number;
	slow_calls_in_a_row: Record<string, number>;
}

export interface Decision {
	model: string;
	tier: Tier;
	effort: Effort;
	switched: boolean;
	effort_changed: boolean; // same model, different reasoning effort: priced as a cache rebuild (DESIGN.md)
	rule: string; // the policy rule that decided the outcome
	rules_considered: string[];
	floor: { tier: Tier; name: string; paths: string[] } | null;
	engine: { name: string; advice: EngineAdvice | null };
	estimate: SwitchEstimate | null;
	explanation: string; // plain words, for /route and the receipt
}
