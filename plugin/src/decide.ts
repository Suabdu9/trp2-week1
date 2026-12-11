// The policy. Turns an engine's advice into a decision, in a fixed order that POLICY.md lists:
//   routing off > direct/retry holds > engine advice > step-up signals > step-down rule >
//   latency target > cost ceiling > FLOOR (always last, nothing after it can lower the tier) >
//   no-switch rules (which may keep the current model, but never below the floor).
// Pure function: no Pi, no clock, no I/O. Every branch is unit-tested in test/decide.test.ts.

import { estimateSwitch } from "./economics.ts";
import { floorFor, highestTier, lowestTier, modelAtTier, modelById, tierAbove, tierBelow } from "./policy.ts";
import type { CacheView, Decision, Effort, Engine, EngineAdvice, Policy, RouterState, SessionFeatures, Tier } from "./types.ts";

export type RouteReason = "user" | "continuation" | "retry" | "direct";

export interface DecideInput {
	policy: Policy;
	engine: Engine;
	features: SessionFeatures & { edits_by_file: Record<string, number>; failing_test_runs_total: number };
	state: RouterState | undefined;
	reason: RouteReason;
	cache: CacheView;
	routingOff: boolean;
}

export interface DecideOutput {
	decision: Decision;
	state: RouterState;
}

function stepUpSignal(policy: Policy, f: DecideInput["features"], s: RouterState | undefined): string | null {
	const base = s?.step_up_baseline ?? { failing_test_runs: 0, same_file_edits: {} };
	const failingSince = f.failing_test_runs_total - base.failing_test_runs;
	let sameFile = 0;
	for (const [p, n] of Object.entries(f.edits_by_file)) sameFile = Math.max(sameFile, n - (base.same_file_edits[p] ?? 0));
	const t = policy.step_up;
	if (f.failed_commands_in_a_row >= t.failed_commands_in_a_row) return `failed_commands_in_a_row=${f.failed_commands_in_a_row}`;
	if (failingSince >= t.failing_test_runs) return `failing_test_runs=${failingSince}`;
	if (sameFile >= t.same_file_edits) return `same_file_edits=${sameFile}`;
	if (f.turns_without_progress >= t.turns_without_progress) return `turns_without_progress=${f.turns_without_progress}`;
	return null;
}

export function decide(input: DecideInput): DecideOutput {
	const { policy, engine, features: f, state, reason, cache, routingOff } = input;
	const considered: string[] = [];
	const cur = state ? modelById(policy, state.model) : undefined;
	const curTier: Tier | undefined = cur?.tier;

	const finish = (
		modelId: string,
		effort: Effort,
		rule: string,
		advice: EngineAdvice | null,
		floor: Decision["floor"],
		stepUpFired: boolean,
	): DecideOutput => {
		const m = modelById(policy, modelId)!;
		const switched = !!cur && cur.id !== m.id;
		const effortChanged = !!cur && !switched && !!state && state.effort !== effort;
		const estimate = estimateSwitch(cur, m, f.prefix_tokens_est, cache);
		const next: RouterState = {
			tier: m.tier,
			model: m.id,
			effort,
			calls: (state?.calls ?? 0) + (reason === "direct" ? 0 : 1),
			calls_since_switch: switched ? 0 : (state?.calls_since_switch ?? 0) + 1,
			switches: (state?.switches ?? 0) + (switched ? 1 : 0),
			step_up_baseline: stepUpFired
				? { failing_test_runs: f.failing_test_runs_total, same_file_edits: { ...f.edits_by_file } }
				: (state?.step_up_baseline ?? { failing_test_runs: 0, same_file_edits: {} }),
			spend_usd: state?.spend_usd ?? 0,
			slow_calls_in_a_row: state?.slow_calls_in_a_row ?? {},
		};
		const decision: Decision = {
			model: m.id,
			tier: m.tier,
			effort,
			switched,
			effort_changed: effortChanged,
			rule,
			rules_considered: considered,
			floor,
			engine: { name: engine.name, advice },
			estimate,
			explanation: explain(rule, cur?.id, m.id, effort, switched, advice, floor, estimate),
		};
		return { decision, state: next };
	};

	// 1. Routing off: one pinned model, nothing else runs.
	if (routingOff) return finish(policy.pinned_model, modelById(policy, policy.pinned_model)!.effort, "routing_off", null, null, false);

	// 2. Requests outside the agent loop (compaction summaries) and retries keep the model.
	if (reason === "direct") {
		const id = cur?.id ?? modelAtTier(policy, policy.start_tier).id;
		return finish(id, state?.effort ?? modelById(policy, id)!.effort, "direct_request_keeps_model", null, null, false);
	}
	if (reason === "retry" && cur && policy.no_switch.never_on_retry) {
		return finish(cur.id, state!.effort, "no_switch:retry_stays_on_model", null, null, false);
	}

	// 3. Engine advice.
	const advice = engine.advise(f, curTier);
	let target: Tier = curTier ?? policy.start_tier;
	let rule = curTier === undefined ? "start_tier" : "hold";
	let effort: Effort | undefined;
	let stepUpFired = false;
	if (advice.confidence >= policy.min_engine_confidence) {
		const adv = modelAtTier(policy, advice.tier).tier;
		if (curTier === undefined) {
			target = adv;
			rule = "engine_first_call";
		} else if (adv > target) {
			target = adv;
			rule = "engine_step_up";
			stepUpFired = true;
			effort = advice.effort;
		} else if (adv < target) {
			if (f.successful_calls_in_a_row >= policy.step_down.successful_calls_in_a_row) {
				target = adv;
				rule = "engine_step_down";
			} else considered.push("engine_step_down_held:needs_success_streak");
		}
	} else considered.push(`engine_ignored:confidence_${advice.confidence}<${policy.min_engine_confidence}`);

	// 4. Step-up signals from the run itself.
	const signal = curTier !== undefined ? stepUpSignal(policy, f, state) : null;
	if (signal && curTier !== undefined) {
		const up = tierAbove(policy, curTier);
		if (up > curTier && up > target) {
			target = up;
			rule = `step_up:${signal}`;
			stepUpFired = true;
		} else if (up === curTier) {
			// Already on the strongest model: step up effort instead (keeps the model; see DESIGN.md).
			effort = "high";
			rule = `step_up_effort:${signal}`;
			stepUpFired = true;
		}
	}

	// 5. Explicit step-down rule: a success streak with no signal steps down one tier.
	if (!signal && curTier !== undefined && target >= curTier && curTier > lowestTier(policy) &&
		f.successful_calls_in_a_row >= policy.step_down.successful_calls_in_a_row) {
		target = tierBelow(policy, curTier);
		rule = "step_down:success_streak";
	}

	// 6. Latency target.
	if (cur && (state?.slow_calls_in_a_row[cur.id] ?? 0) >= 3 && curTier! > lowestTier(policy)) {
		const down = tierBelow(policy, curTier!);
		if (down < target) {
			target = down;
			rule = "latency_target";
		}
	}

	// 7. Cost ceiling.
	if ((state?.spend_usd ?? 0) >= policy.cost_ceiling_per_task_usd && target > lowestTier(policy)) {
		target = lowestTier(policy);
		rule = "cost_ceiling";
		effort = undefined;
	}

	// 8. FLOOR. Applied after the engine and after every rule above. Nothing below lowers it.
	const fl = floorFor(policy, f.touched_paths);
	const floor = fl ? { tier: fl.tier, name: fl.name, paths: fl.paths } : null;
	if (fl && target < fl.tier) {
		target = fl.tier;
		rule = `floor:${fl.name}`;
	}

	let model = modelAtTier(policy, target);

	// 9. No-switch rules: they may keep the current model, never one below the floor.
	if (cur && model.id !== cur.id && !rule.startsWith("floor:")) {
		const est = estimateSwitch(cur, model, f.prefix_tokens_est, cache);
		const goingDown = model.tier < cur.tier;
		const floorOk = !fl || cur.tier >= fl.tier;
		let hold: string | null = null;
		if ((state?.switches ?? 0) > 0 && (state?.calls_since_switch ?? 0) < policy.no_switch.min_calls_between_switches) hold = "no_switch:min_calls_between_switches";
		else if (goingDown && policy.step_down.require_cheap_moment && est.current_cache_warm &&
			(est.payback_calls === null || est.payback_calls > policy.no_switch.payback_horizon_calls)) {
			hold = "no_switch:switch_does_not_pay_back_in_time";
		}
		if (hold && floorOk) {
			considered.push(`wanted:${rule}->${model.id}`);
			rule = hold;
			model = cur;
			effort = state?.effort;
		}
	}

	const resetsEffort = rule.startsWith("step_down") || rule === "cost_ceiling" || rule === "latency_target" || rule === "engine_step_down";
	const finalEffort: Effort = effort ?? (cur && model.id === cur.id && !resetsEffort ? state!.effort : model.effort);
	if (rule === "hold" && cur) considered.push("no_rule_fired");
	const steppedUp = stepUpFired && (curTier === undefined || model.tier > curTier || rule.startsWith("step_up_effort"));
	return finish(model.id, finalEffort, rule, advice, floor, steppedUp);
}

function usd(x: number): string {
	return x < 0.01 ? `$${x.toFixed(4)}` : `$${x.toFixed(3)}`;
}

function explain(
	rule: string,
	from: string | undefined,
	to: string,
	effort: Effort,
	switched: boolean,
	advice: EngineAdvice | null,
	floor: Decision["floor"],
	e: Decision["estimate"],
): string {
	const short = (id?: string) => (id ? id.split("/").slice(1).join("/") : "none");
	const cost = e && from && from !== to ? ` Next call: about ${usd(e.switch_usd)} on ${short(to)} vs ${usd(e.stay_usd)} staying on ${short(from)}${e.payback_calls === null ? "; a switch would not pay back" : e.payback_calls > 0 ? `; pays back after ${e.payback_calls} calls` : ""}.` : "";
	const why: Record<string, string> = {
		routing_off: "Routing is off, so Pi stays on the pinned model.",
		direct_request_keeps_model: "A request outside the agent loop (such as a compaction summary) keeps the current model.",
		"no_switch:retry_stays_on_model": "A retry after a provider error stays on the same model.",
		start_tier: "First call: starting on the policy's start tier.",
		engine_first_call: `First call: the engine advised this tier (${advice?.reason ?? ""}).`,
		engine_step_up: `Stepped up because the engine advised it (${advice?.reason ?? ""}).`,
		engine_step_down: `Stepped down because the engine advised it and the last calls all succeeded.`,
		"step_down:success_streak": "Stepped down one tier after a streak of successful calls.",
		latency_target: "Stepped down because the last calls on this model were slower than the latency target.",
		cost_ceiling: "Moved to the cheapest model because this task reached its cost ceiling.",
		"no_switch:min_calls_between_switches": "Held the model: it was chosen only a few calls ago.",
		"no_switch:switch_does_not_pay_back_in_time": "Held the model: the cache is warm and a cheaper model would not pay back the cache rebuild in time.",
		hold: "No rule asked for a change, so the model stays.",
	};
	let text = why[rule];
	if (!text) {
		if (rule.startsWith("step_up_effort:")) text = `Already on the strongest model; raised reasoning effort because ${rule.split(":")[1].replace(/_/g, " ")}.`;
		else if (rule.startsWith("step_up:")) text = `Stepped up because ${rule.split(":")[1].replace(/_/g, " ")}.`;
		else if (rule.startsWith("floor:")) text = `Raised to the minimum tier for sensitive work (${floor?.name}: ${floor?.paths.join(", ")}).`;
		else text = rule;
	}
	const move = switched ? ` Switched ${short(from)} → ${short(to)}.` : ` Model: ${short(to)}.`;
	return `${text}${move} Effort: ${effort}.${cost}`;
}

export { highestTier };
