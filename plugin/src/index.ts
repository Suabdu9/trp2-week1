// Copperline router: a Pi extension. Entry point; wires the pure parts (policy, engines, decide,
// economics, features) into Pi's events. See DESIGN.md for the design and POLICY.md for the rules.
//
// Modes (COPPERLINE_ROUTER_MODE):
//   route   (default) register the virtual model copperline/auto, the /route command and the
//           delegate_subtask tool; route every LLM call.
//   observe register nothing that changes Pi's behaviour (no model, no tool, no prompt change);
//           only record each call's usage and latency and write the receipt. Used for the pinned
//           configurations A and B so all three are measured by the same code.

import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { decide, type RouteReason } from "./decide.ts";
import { reportedCost, round6 } from "./economics.ts";
import { getEngine } from "./engines/index.ts";
import { computeFeatures, lostOnSwitch, type Msg } from "./features.ts";
import { loadPolicy, modelById } from "./policy.ts";
import { registerSubtaskTool } from "./subtask.ts";
import { buildReceipt, type CallUsage, receiptText, TRACE_SCHEMA, TraceWriter } from "./trace.ts";
import type { CacheView, Decision, Policy, RouterState, SessionFeatures } from "./types.ts";

export const VIRTUAL_PROVIDER = "copperline";
export const VIRTUAL_ID = "auto";
export const PLUGIN_VERSION = "1.0.0";

function defaultPolicyPath(): string {
	if (process.env.COPPERLINE_POLICY) return resolve(process.env.COPPERLINE_POLICY);
	let here: string;
	try {
		here = dirname(fileURLToPath(import.meta.url));
	} catch {
		here = __dirname;
	}
	for (const rel of ["../../policy/policy.yaml", "../policy/policy.yaml", "./policy.yaml", "../../../policy/policy.yaml"]) {
		const p = resolve(here, rel);
		if (existsSync(p)) return p;
	}
	throw new Error("copperline-router: policy file not found; set COPPERLINE_POLICY to its path");
}

interface Pending {
	decision_id: string;
	ts_route: number;
	reason: RouteReason;
	record: Record<string, unknown>;
	decision: Decision;
}

export default function copperlineRouter(pi: any): void {
	if (process.env.COPPERLINE_SUBTASK_DEPTH) return; // inside a sub-task child: stay out of the way
	const mode = (process.env.COPPERLINE_ROUTER_MODE ?? "route").toLowerCase();
	if (mode !== "route" && mode !== "observe") throw new Error(`copperline-router: COPPERLINE_ROUTER_MODE must be route or observe, got "${mode}"`);

	const policyPath = defaultPolicyPath();
	const policy: Policy = loadPolicy(policyPath); // throws, naming the key, if the file is wrong
	const engine = getEngine(process.env.COPPERLINE_ENGINE ?? policy.engine);

	// ---- runtime state (per process) ----
	let trace: TraceWriter | undefined;
	let taskId = process.env.COPPERLINE_TASK_ID ?? "";
	let sessionId = "";
	let routingOff = !!process.env.COPPERLINE_ROUTE_OFF;
	let decisionSeq = 0;
	const calls: CallUsage[] = [];
	const recent: Decision[] = [];
	const lastCallEnd: Record<string, number> = {};
	const slowInRow: Record<string, number> = {};
	let lastPromptTokens = 0;
	let cacheReset = false;
	let compactedSinceLastCall = false;
	let switches = 0;
	let subtasks = 0;
	let turnStart = 0;
	const pending: Pending[] = [];
	let spend = 0;

	const nextId = () => `${(taskId || sessionId || "task").replace(/[^\w.-]/g, "_")}-${String(++decisionSeq).padStart(4, "0")}`;
	const base = () => ({ schema: TRACE_SCHEMA, plugin_version: PLUGIN_VERSION, mode, task_id: taskId, session_id: sessionId, policy_version: policy.policy_version, engine: engine.name });

	const recordUsage = (u: CallUsage) => {
		calls.push(u);
		const spec = modelById(policy, u.model);
		spend += spec ? reportedCost(spec.price_per_mtok, u) : u.cost_catalog_usd;
		if (u.level === "subtask") subtasks++;
	};

	const writeReceipt = (ctx?: any) => {
		if (!trace) return;
		const r = buildReceipt({ task_id: taskId, mode, policy, calls, switches, subtasks, routing_off: routingOff });
		trace.writeFile("receipt.json", `${JSON.stringify(r, null, 2)}\n`);
		const text = receiptText(r);
		trace.writeFile("receipt.txt", `${text}\n`);
		if (ctx?.hasUI) ctx.ui.notify(text, "info");
		else process.stderr.write(`${text}\n`);
	};

	pi.on("session_start", async (_e: unknown, ctx: any) => {
		sessionId = ctx.sessionManager?.getSessionId?.() ?? randomUUID();
		if (!taskId) taskId = sessionId;
		const dir = process.env.COPPERLINE_TRACE_DIR ?? join(ctx.cwd, ".copperline-router");
		trace = new TraceWriter(dir);
		trace.write("events.jsonl", { ...base(), event: "plugin_loaded", ts: Date.now(), policy_path: policyPath, pi_version: process.env.PI_VERSION ?? null, cwd: ctx.cwd });
		if (mode === "route" && (routingOff || pi.getFlag?.("route-off"))) await turnOff(ctx);
	});

	// Compaction rewrites the history: every cache is cold afterwards (DESIGN.md, "Compaction").
	pi.on("session_compact", async (e: any) => {
		cacheReset = true;
		compactedSinceLastCall = true;
		trace?.write("events.jsonl", { ...base(), event: "compaction", ts: Date.now(), reason: e?.reason ?? null, note: "treated as a cache reset" });
	});

	pi.on("turn_start", async () => {
		turnStart = Date.now();
	});

	pi.on("message_end", async (e: any) => {
		const m = e?.message;
		if (!m || m.role !== "assistant" || !m.usage) return;
		const now = Date.now();
		const id = `${m.provider}/${m.model}`;
		const u: CallUsage = {
			ts_start: turnStart || now,
			ts_end: now,
			model: id,
			input: m.usage.input ?? 0,
			output: m.usage.output ?? 0,
			cacheRead: m.usage.cacheRead ?? 0,
			cacheWrite: m.usage.cacheWrite ?? 0,
			cost_catalog_usd: m.usage.cost?.total ?? 0,
			stop_reason: m.stopReason ?? "",
			level: "call",
			after_compaction: compactedSinceLastCall,
		};
		recordUsage(u);
		lastCallEnd[id] = now;
		lastPromptTokens = u.input + u.cacheRead + u.cacheWrite;
		cacheReset = false;
		compactedSinceLastCall = false;
		const latencyS = (u.ts_end - u.ts_start) / 1000;
		slowInRow[id] = latencyS > policy.latency_target_seconds_per_call ? (slowInRow[id] ?? 0) + 1 : 0;

		const spec = modelById(policy, id);
		const actualUsd = spec ? reportedCost(spec.price_per_mtok, u) : null;
		const actual = { provider: m.provider, model: m.model, input: u.input, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite, output: u.output, cost_usd_policy_prices: actualUsd === null ? null : round6(actualUsd), cost_usd_pi_catalog: round6(u.cost_catalog_usd), stop_reason: u.stop_reason };

		if (mode === "observe") {
			trace?.write("calls.jsonl", { ...base(), level: "call", ts_start: u.ts_start, latency_ms: u.ts_end - u.ts_start, model: id, actual, after_compaction: u.after_compaction });
			return;
		}
		const p = pending.shift();
		if (!p) {
			trace?.write("calls.jsonl", { ...base(), level: "call", note: "call without a routing decision (routing off or pinned)", ts_start: u.ts_start, latency_ms: u.ts_end - u.ts_start, model: id, actual });
			return;
		}
		const est = p.decision.estimate;
		// A model switch or an effort change rebuilds the message cache, so the switch estimate applies.
		const predicted = est ? (p.decision.switched || p.decision.effort_changed ? est.switch_usd : est.stay_usd) : null;
		trace?.write("decisions.jsonl", {
			...p.record,
			latency_ms: u.ts_end - u.ts_start,
			actual,
			estimate_check: predicted !== null && actualUsd !== null ? { predicted_usd: predicted, actual_usd: round6(actualUsd), error_usd: round6(actualUsd - predicted), ratio: predicted > 0 ? round6(actualUsd / predicted) : null, model_matches: id === p.decision.model } : null,
			outcome: null,
		});
	});

	pi.on("agent_settled", async (_e: unknown, ctx: any) => {
		writeReceipt(ctx);
	});
	pi.on("session_shutdown", async () => {
		writeReceipt();
	});

	if (mode === "observe") return;

	// ---------------- route mode ----------------
	pi.registerFlag?.("route-off", { description: "Start with routing off (Pi pinned to the policy's pinned_model)", type: "boolean", default: false });

	async function turnOff(ctx: any): Promise<boolean> {
		const [prov, ...rest] = policy.pinned_model.split("/");
		const model = ctx.modelRegistry.find(prov, rest.join("/"));
		if (!model) {
			ctx.ui?.notify?.(`Pinned model ${policy.pinned_model} is not in Pi's catalog`, "error");
			return false;
		}
		const ok = await pi.setModel(model);
		if (ok) {
			routingOff = true;
			pi.setThinkingLevel?.(modelById(policy, policy.pinned_model)!.effort);
			pi.appendEntry("copperline-routing", { off: true, ts: Date.now() });
			trace?.write("events.jsonl", { ...base(), event: "routing_off", ts: Date.now(), pinned_model: policy.pinned_model });
		}
		return ok;
	}

	pi.registerVirtualModel({
		provider: VIRTUAL_PROVIDER,
		id: VIRTUAL_ID,
		name: "Copperline router",
		thinkingLevels: ["medium"],
		contextWindow: 200_000,
		maxTokens: 32_000,
		async route(request: any, ctx: any) {
			const messages = request.messages as readonly Msg[];
			const features = computeFeatures(messages);
			const now = Date.now();
			const seconds: Record<string, number | undefined> = {};
			for (const m of policy.models) seconds[m.id] = lastCallEnd[m.id] ? (now - lastCallEnd[m.id]) / 1000 : undefined;
			const outs = calls.filter((c) => c.level === "call").map((c) => c.output);
			const cache: CacheView = {
				seconds_since_last_call: seconds,
				reset: cacheReset,
				cached_prefix_tokens: lastPromptTokens,
				avg_output_tokens: outs.length ? outs.reduce((a, b) => a + b, 0) / outs.length : 400,
			};
			const prior = request.state as RouterState | undefined;
			const state: RouterState | undefined = prior ? { ...prior, spend_usd: Math.max(prior.spend_usd ?? 0, spend), slow_calls_in_a_row: { ...slowInRow } } : undefined;
			const reason = request.reason as RouteReason;

			const { decision, state: next } = decide({ policy, engine, features, state, reason, cache, routingOff });
			if (decision.switched) switches++;
			recent.push(decision);
			if (recent.length > 50) recent.shift();

			const [prov, ...rest] = decision.model.split("/");
			const model = ctx.modelRegistry.find(prov, rest.join("/"));
			if (!model) throw new Error(`copperline-router: model ${decision.model} from the policy is not in Pi's catalog`);

			const id = nextId();
			const record = {
				...base(),
				decision_id: id,
				level: "call",
				call_index: features.call_index,
				reason,
				ts_start: now,
				engine_inputs: pickFeatures(features),
				engine_output: decision.engine.advice,
				policy: { rule_fired: decision.rule, rules_considered: decision.rules_considered, floor: decision.floor, routing_off: routingOff },
				from_model: prior?.model ?? null,
				state_before: state ?? null, // with engine_inputs and cache, enough to replay this decision under another policy
				model: decision.model,
				effort: decision.effort,
				switched: decision.switched,
				effort_changed: decision.effort_changed,
				estimates: decision.estimate,
				cache: { reset: cache.reset, seconds_since_last_call: seconds, cached_prefix_tokens: cache.cached_prefix_tokens, avg_output_tokens: cache.avg_output_tokens },
				lost_on_switch: decision.switched ? lostOnSwitch(messages, prior?.model, decision.model) : null,
				explanation: decision.explanation,
			};
			if (reason === "direct") {
				trace?.write("decisions.jsonl", { ...record, actual: null, note: "request outside the agent loop (e.g. compaction summary); usage is recorded by Pi on the compaction entry", outcome: null });
			} else {
				pending.push({ decision_id: id, ts_route: now, reason, record, decision });
			}
			return { model, thinkingLevel: decision.effort, state: reason === "direct" ? undefined : next };
		},
	});

	if (policy.subtasks.enabled) {
		registerSubtaskTool(pi, {
			policy: () => policy,
			trace: () => trace,
			recordUsage,
			traceBase: base,
			currentModel: () => recent.at(-1)?.model,
			nextId,
			appendUsage: (u) => pi.appendUsage?.(u),
		});
	}

	pi.registerCommand("route", {
		description: "Explain the router's latest decisions; '/route off' pins Pi to one model, '/route on' resumes routing",
		handler: async (args: string, ctx: any) => {
			const arg = (args ?? "").trim().toLowerCase();
			if (arg === "off") {
				const ok = await turnOff(ctx);
				ctx.ui.notify(ok ? `Routing is off. Pi is pinned to ${policy.pinned_model}. '/route on' turns it back on.` : "Could not switch routing off (no credentials for the pinned model).", ok ? "info" : "error");
				return;
			}
			if (arg === "on") {
				const v = ctx.modelRegistry.find(VIRTUAL_PROVIDER, VIRTUAL_ID);
				if (v && (await pi.setModel(v))) {
					routingOff = false;
					pi.appendEntry("copperline-routing", { off: false, ts: Date.now() });
					ctx.ui.notify("Routing is on (model copperline/auto).", "info");
				} else ctx.ui.notify("Could not turn routing on.", "error");
				return;
			}
			ctx.ui.notify(routeReport(), "info");
		},
	});

	function routeReport(): string {
		const last = recent.slice(-5);
		const lines = [`Copperline router — policy ${policy.policy_version}, engine ${engine.name}, routing ${routingOff ? "OFF" : "on"}.`];
		if (!last.length) lines.push("No decisions yet in this session.");
		last.forEach((d, i) => lines.push(`${recent.length - last.length + i + 1}. ${d.explanation}`));
		const total = calls.reduce((n, c) => n + (modelById(policy, c.model) ? reportedCost(modelById(policy, c.model)!.price_per_mtok, c) : c.cost_catalog_usd), 0);
		lines.push(`So far: ${calls.length} calls, ${switches} switches, $${total.toFixed(4)} at policy prices. '/route off' pins Pi to ${policy.pinned_model}.`);
		return lines.join("\n");
	}
}

function pickFeatures(f: SessionFeatures) {
	return {
		call_index: f.call_index,
		task_chars: f.task_chars,
		failed_commands_in_a_row: f.failed_commands_in_a_row,
		failing_test_runs: f.failing_test_runs,
		max_same_file_edits: f.max_same_file_edits,
		turns_without_progress: f.turns_without_progress,
		successful_calls_in_a_row: f.successful_calls_in_a_row,
		tool_errors_total: f.tool_errors_total,
		edits_total: f.edits_total,
		touched_paths: f.touched_paths.slice(0, 50),
		prefix_tokens_est: f.prefix_tokens_est,
		task_mentions_tests: f.task_mentions_tests,
		edits_by_file: (f as { edits_by_file?: Record<string, number> }).edits_by_file ?? {},
		failing_test_runs_total: (f as { failing_test_runs_total?: number }).failing_test_runs_total ?? f.failing_test_runs,
	};
}
