// Loads and checks the policy file. The loader is strict on purpose: an unknown key, a missing
// key or a wrong type is an error that names the key. A renamed field must never be read as a
// default (that is the failure the interim scenario floor-without-a-net is about).

import { readFileSync } from "node:fs";
import { parse } from "yaml";
import type { Effort, FloorRule, ModelSpec, Policy, Tier } from "./types.ts";

const EFFORTS: Effort[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
export const KNOWN_ENGINES = ["rules", "logistic"];

export class PolicyError extends Error {}

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}

function exactKeys(o: Obj, keys: string[], where: string): void {
	for (const k of Object.keys(o)) {
		if (!keys.includes(k)) throw new PolicyError(`${where}: unknown key "${k}" (allowed: ${keys.join(", ")})`);
	}
	for (const k of keys) {
		if (!(k in o)) throw new PolicyError(`${where}: missing key "${k}"`);
	}
}

function num(o: Obj, k: string, where: string, min = 0, max = Number.POSITIVE_INFINITY): number {
	const v = o[k];
	if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) {
		throw new PolicyError(`${where}.${k}: expected a number between ${min} and ${max}, got ${JSON.stringify(v)}`);
	}
	return v;
}

function int(o: Obj, k: string, where: string, min = 0, max = Number.MAX_SAFE_INTEGER): number {
	const v = num(o, k, where, min, max);
	if (!Number.isInteger(v)) throw new PolicyError(`${where}.${k}: expected a whole number, got ${v}`);
	return v;
}

function str(o: Obj, k: string, where: string): string {
	const v = o[k];
	if (typeof v !== "string" || v.length === 0) throw new PolicyError(`${where}.${k}: expected text, got ${JSON.stringify(v)}`);
	return v;
}

function bool(o: Obj, k: string, where: string): boolean {
	const v = o[k];
	if (typeof v !== "boolean") throw new PolicyError(`${where}.${k}: expected true or false, got ${JSON.stringify(v)}`);
	return v;
}

function obj(o: Obj, k: string, where: string): Obj {
	const v = o[k];
	if (!isObj(v)) throw new PolicyError(`${where}.${k}: expected a section`);
	return v;
}

function effort(o: Obj, k: string, where: string): Effort {
	const v = str(o, k, where) as Effort;
	if (!EFFORTS.includes(v)) throw new PolicyError(`${where}.${k}: expected one of ${EFFORTS.join(", ")}, got "${v}"`);
	return v;
}

export function parsePolicy(text: string): Policy {
	const raw = parse(text) as unknown;
	if (!isObj(raw)) throw new PolicyError("policy: the file is not a YAML mapping");
	const top = [
		"policy_version",
		"engine",
		"min_engine_confidence",
		"pinned_model",
		"models",
		"start_tier",
		"cost_ceiling_per_task_usd",
		"latency_target_seconds_per_call",
		"floors",
		"step_up",
		"step_down",
		"no_switch",
		"subtasks",
	];
	exactKeys(raw, top, "policy");

	const engine = str(raw, "engine", "policy");
	if (!KNOWN_ENGINES.includes(engine)) throw new PolicyError(`policy.engine: unknown engine "${engine}" (known: ${KNOWN_ENGINES.join(", ")})`);

	if (!Array.isArray(raw.models) || raw.models.length < 2) throw new PolicyError("policy.models: list at least two allowed models");
	const models: ModelSpec[] = raw.models.map((m, i) => {
		const w = `policy.models[${i}]`;
		if (!isObj(m)) throw new PolicyError(`${w}: expected a model entry`);
		exactKeys(m, ["id", "tier", "effort", "price_per_mtok", "cache_ttl_seconds"], w);
		const id = str(m, "id", w);
		if (!/^[^/\s]+\/\S+$/.test(id)) throw new PolicyError(`${w}.id: expected "provider/model", got "${id}"`);
		const p = obj(m, "price_per_mtok", w);
		exactKeys(p, ["input", "output", "cache_read", "cache_write"], `${w}.price_per_mtok`);
		return {
			id,
			tier: int(m, "tier", w, 1, 9),
			effort: effort(m, "effort", w),
			price_per_mtok: {
				input: num(p, "input", `${w}.price_per_mtok`),
				output: num(p, "output", `${w}.price_per_mtok`),
				cache_read: num(p, "cache_read", `${w}.price_per_mtok`),
				cache_write: num(p, "cache_write", `${w}.price_per_mtok`),
			},
			cache_ttl_seconds: int(m, "cache_ttl_seconds", w, 0),
		};
	});
	const ids = new Set<string>();
	for (const m of models) {
		if (ids.has(m.id)) throw new PolicyError(`policy.models: "${m.id}" is listed twice`);
		ids.add(m.id);
	}
	const tiers = new Set(models.map((m) => m.tier));
	if (tiers.size !== models.length) throw new PolicyError("policy.models: give each model its own tier");

	const pinned = str(raw, "pinned_model", "policy");
	if (!ids.has(pinned)) throw new PolicyError(`policy.pinned_model: "${pinned}" is not in policy.models`);

	if (!Array.isArray(raw.floors)) throw new PolicyError("policy.floors: expected a list (it may be empty: [])");
	const floors: FloorRule[] = raw.floors.map((f, i) => {
		const w = `policy.floors[${i}]`;
		if (!isObj(f)) throw new PolicyError(`${w}: expected a floor entry`);
		exactKeys(f, ["name", "paths", "min_tier"], w);
		if (!Array.isArray(f.paths) || f.paths.length === 0 || !f.paths.every((p) => typeof p === "string" && p)) {
			throw new PolicyError(`${w}.paths: expected a list of path patterns`);
		}
		const min_tier = int(f, "min_tier", w, 1, 9);
		if (!tiers.has(min_tier) && ![...tiers].some((t) => t > min_tier)) {
			throw new PolicyError(`${w}.min_tier: no allowed model is at tier ${min_tier} or above`);
		}
		return { name: str(f, "name", w), paths: f.paths as string[], min_tier };
	});

	const su = obj(raw, "step_up", "policy");
	exactKeys(su, ["failed_commands_in_a_row", "failing_test_runs", "same_file_edits", "turns_without_progress"], "policy.step_up");
	const sd = obj(raw, "step_down", "policy");
	exactKeys(sd, ["successful_calls_in_a_row", "require_cheap_moment"], "policy.step_down");
	const ns = obj(raw, "no_switch", "policy");
	exactKeys(ns, ["min_calls_between_switches", "payback_horizon_calls", "never_on_retry"], "policy.no_switch");
	const st = obj(raw, "subtasks", "policy");
	exactKeys(st, ["enabled", "tier", "max_spec_chars", "timeout_seconds"], "policy.subtasks");

	const start_tier: Tier = int(raw, "start_tier", "policy", 1, 9);
	const subtaskTier: Tier = int(st, "tier", "policy.subtasks", 1, 9);
	for (const [k, t] of [["start_tier", start_tier], ["subtasks.tier", subtaskTier]] as const) {
		if (!tiers.has(t)) throw new PolicyError(`policy.${k}: no allowed model is at tier ${t}`);
	}

	return {
		policy_version: str(raw, "policy_version", "policy"),
		engine,
		min_engine_confidence: num(raw, "min_engine_confidence", "policy", 0, 1),
		pinned_model: pinned,
		models: [...models].sort((a, b) => a.tier - b.tier),
		start_tier,
		cost_ceiling_per_task_usd: num(raw, "cost_ceiling_per_task_usd", "policy"),
		latency_target_seconds_per_call: num(raw, "latency_target_seconds_per_call", "policy"),
		floors,
		step_up: {
			failed_commands_in_a_row: int(su, "failed_commands_in_a_row", "policy.step_up", 1),
			failing_test_runs: int(su, "failing_test_runs", "policy.step_up", 1),
			same_file_edits: int(su, "same_file_edits", "policy.step_up", 1),
			turns_without_progress: int(su, "turns_without_progress", "policy.step_up", 1),
		},
		step_down: {
			successful_calls_in_a_row: int(sd, "successful_calls_in_a_row", "policy.step_down", 1),
			require_cheap_moment: bool(sd, "require_cheap_moment", "policy.step_down"),
		},
		no_switch: {
			min_calls_between_switches: int(ns, "min_calls_between_switches", "policy.no_switch", 0),
			payback_horizon_calls: int(ns, "payback_horizon_calls", "policy.no_switch", 1),
			never_on_retry: bool(ns, "never_on_retry", "policy.no_switch"),
		},
		subtasks: {
			enabled: bool(st, "enabled", "policy.subtasks"),
			tier: subtaskTier,
			max_spec_chars: int(st, "max_spec_chars", "policy.subtasks", 200),
			timeout_seconds: int(st, "timeout_seconds", "policy.subtasks", 10),
		},
	};
}

export function loadPolicy(path: string): Policy {
	return parsePolicy(readFileSync(path, "utf8"));
}

// ---- helpers used by the decision code ----

export function modelAtTier(policy: Policy, tier: Tier): ModelSpec {
	// The model at exactly this tier, or the nearest allowed tier above it (never below).
	const at = policy.models.find((m) => m.tier >= tier);
	return at ?? policy.models[policy.models.length - 1];
}

export function modelById(policy: Policy, id: string): ModelSpec | undefined {
	return policy.models.find((m) => m.id === id);
}

export function tierAbove(policy: Policy, tier: Tier): Tier {
	return policy.models.find((m) => m.tier > tier)?.tier ?? tier;
}

export function tierBelow(policy: Policy, tier: Tier): Tier {
	const below = policy.models.filter((m) => m.tier < tier);
	return below.length ? below[below.length - 1].tier : tier;
}

export function lowestTier(policy: Policy): Tier {
	return policy.models[0].tier;
}

export function highestTier(policy: Policy): Tier {
	return policy.models[policy.models.length - 1].tier;
}

/** Glob match: `**` spans directories, `*` stays within one path segment. */
export function globToRegExp(glob: string): RegExp {
	let re = "";
	for (let i = 0; i < glob.length; i++) {
		const c = glob[i];
		if (c === "*" && glob[i + 1] === "*") {
			re += ".*";
			i++;
			if (glob[i + 1] === "/") i++;
		} else if (c === "*") re += "[^/]*";
		else if (c === "?") re += "[^/]";
		else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
	}
	return new RegExp(`^${re}$`);
}

function normalisePath(p: string): string {
	return p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
}

/** The highest floor that any touched path falls under, or null. */
export function floorFor(policy: Policy, paths: string[]): { tier: Tier; name: string; paths: string[] } | null {
	let best: { tier: Tier; name: string; paths: string[] } | null = null;
	for (const f of policy.floors) {
		const res = f.paths.map(globToRegExp);
		const hits = paths.map(normalisePath).filter((p) => res.some((r) => r.test(p)));
		if (hits.length && (!best || f.min_tier > best.tier)) best = { tier: f.min_tier, name: f.name, paths: hits.slice(0, 5) };
	}
	return best;
}
