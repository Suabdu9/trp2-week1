// Decision engines. Each one implements the same `Engine` interface (types.ts): it reads session
// features and returns advice — a tier on a 1 (cheap) to 3 (strong) scale, an optional effort and a
// confidence. The policy (decide.ts) is the only place advice becomes a decision, so an engine can
// be swapped by changing `engine:` in policy.yaml and nothing else.

import type { Engine, EngineAdvice, SessionFeatures, Tier } from "../types.ts";

/** Engine 1: fixed rules on session signals. No LLM. */
export const rulesEngine: Engine = {
	name: "rules",
	uses_llm: false,
	advise(f: SessionFeatures, current: Tier | undefined): EngineAdvice {
		if (f.failed_commands_in_a_row >= 3 || f.failing_test_runs >= 3 || f.turns_without_progress >= 8) {
			return { tier: 3, effort: "high", confidence: 0.85, reason: "the session is stuck: repeated failures or no progress" };
		}
		if (f.failed_commands_in_a_row >= 2 || f.failing_test_runs >= 2 || f.turns_without_progress >= 5) {
			return { tier: 3, confidence: 0.7, reason: "failures or stalls are piling up" };
		}
		if (f.call_index === 0 && f.task_chars > 6000) {
			return { tier: 3, confidence: 0.6, reason: "a long issue: plan it on a strong model" };
		}
		if (f.successful_calls_in_a_row >= 5 && f.edits_total > 0) {
			return { tier: 1, confidence: 0.7, reason: "steady progress with edits landing: routine work" };
		}
		return { tier: current ?? 1, confidence: 0.5, reason: "no clear signal: keep the current tier" };
	},
};

// Engine 2: a small logistic score on session features. No LLM.
// Weights are set by hand from the reasoning in DESIGN.md, not trained (see KNOWN_GAPS.md).
export const LOGISTIC_WEIGHTS: Record<string, number> = {
	bias: -1.6,
	log_task_chars: 0.18, // longer issues are a little more likely to be hard
	failed_commands_in_a_row: 0.7,
	failing_test_runs: 0.45,
	max_same_file_edits: 0.25,
	turns_without_progress: 0.3,
	successful_calls_in_a_row: -0.35,
	tool_errors_total: 0.05,
};

export function logisticScore(f: SessionFeatures, w = LOGISTIC_WEIGHTS): number {
	const z =
		w.bias +
		w.log_task_chars * Math.log1p(f.task_chars) +
		w.failed_commands_in_a_row * f.failed_commands_in_a_row +
		w.failing_test_runs * f.failing_test_runs +
		w.max_same_file_edits * f.max_same_file_edits +
		w.turns_without_progress * f.turns_without_progress +
		w.successful_calls_in_a_row * f.successful_calls_in_a_row +
		w.tool_errors_total * f.tool_errors_total;
	return 1 / (1 + Math.exp(-z));
}

export const logisticEngine: Engine = {
	name: "logistic",
	uses_llm: false,
	advise(f: SessionFeatures): EngineAdvice {
		const p = logisticScore(f);
		const tier: Tier = p >= 0.65 ? 3 : p <= 0.35 ? 1 : 2;
		return {
			tier,
			effort: p >= 0.85 ? "high" : undefined,
			confidence: Math.round(Math.max(p, 1 - p) * 1000) / 1000,
			reason: `estimated chance this step needs a strong model: ${(p * 100).toFixed(0)}%`,
		};
	},
};

export const ENGINES: Record<string, Engine> = { rules: rulesEngine, logistic: logisticEngine };

export function getEngine(name: string): Engine {
	const e = ENGINES[name];
	if (!e) throw new Error(`unknown engine "${name}"`);
	return e;
}
