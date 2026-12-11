// Decision records (JSONL) and the end-of-task receipt.

import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { callCost, reportedCost, round6 } from "./economics.ts";
import type { ModelSpec, Policy } from "./types.ts";

export const TRACE_SCHEMA = "copperline-trace/1";

export class TraceWriter {
	constructor(readonly dir: string) {
		mkdirSync(dir, { recursive: true });
	}
	write(file: string, record: unknown): void {
		appendFileSync(join(this.dir, file), `${JSON.stringify(record)}\n`);
	}
	writeFile(file: string, text: string): void {
		writeFileSync(join(this.dir, file), text);
	}
}

export interface CallUsage {
	ts_start: number; // ms epoch, turn start
	ts_end: number; // ms epoch, assistant message end
	model: string; // provider/model that answered
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost_catalog_usd: number; // Pi's catalog-derived cost
	stop_reason: string;
	level: "call" | "subtask";
	after_compaction: boolean;
}

export function buildReceipt(opts: {
	task_id: string;
	mode: string;
	policy: Policy;
	calls: CallUsage[];
	switches: number;
	subtasks: number;
	routing_off: boolean;
}) {
	const { policy, calls } = opts;
	const pinned = policy.models.find((m) => m.id === policy.pinned_model) as ModelSpec;
	const mix: Record<string, { calls: number; input: number; cache_read: number; cache_write: number; output: number; cost_usd: number }> = {};
	let cost = 0;
	let read = 0;
	let prompt = 0;
	for (const c of calls) {
		const spec = policy.models.find((m) => m.id === c.model);
		const usd = spec ? reportedCost(spec.price_per_mtok, c) : c.cost_catalog_usd;
		const row = (mix[c.model] ??= { calls: 0, input: 0, cache_read: 0, cache_write: 0, output: 0, cost_usd: 0 });
		row.calls++;
		row.input += c.input;
		row.cache_read += c.cacheRead;
		row.cache_write += c.cacheWrite;
		row.output += c.output;
		row.cost_usd = round6(row.cost_usd + usd);
		cost += usd;
		read += c.cacheRead;
		prompt += c.input + c.cacheRead + c.cacheWrite;
	}
	// Estimate of the same work pinned to configuration A's model: same calls and token counts,
	// with A's cache warm whenever the gap since the previous call was under A's cache lifetime.
	let pinnedCost = 0;
	let prevPrompt = 0;
	let prevEnd = 0;
	for (const c of calls.filter((x) => x.level === "call")) {
		const p = c.input + c.cacheRead + c.cacheWrite;
		const warm = prevEnd > 0 && !c.after_compaction && (c.ts_start - prevEnd) / 1000 < pinned.cache_ttl_seconds;
		const cached = warm ? Math.min(prevPrompt, p) : 0;
		pinnedCost += callCost(pinned.price_per_mtok, cached, p - cached, c.output);
		prevPrompt = p;
		prevEnd = c.ts_end;
	}
	for (const c of calls.filter((x) => x.level === "subtask")) {
		pinnedCost += callCost(pinned.price_per_mtok, c.cacheRead, c.input + c.cacheWrite, c.output);
	}
	return {
		schema: "copperline-receipt/1",
		task_id: opts.task_id,
		mode: opts.mode,
		policy_version: policy.policy_version,
		engine: policy.engine,
		routing_off: opts.routing_off,
		llm_calls: calls.length,
		switches: opts.switches,
		subtasks: opts.subtasks,
		model_mix: mix,
		cost_usd: round6(cost),
		cache_hit_rate: prompt > 0 ? round6(read / prompt) : 0,
		estimated_cost_if_pinned_to_A_usd: round6(pinnedCost),
		estimated_cost_if_pinned_to_A_label:
			`ESTIMATE: same calls and token counts re-priced at ${policy.pinned_model} with its cache warm when the gap between calls was under ${pinned.cache_ttl_seconds}s. A pinned run would not take the same path.`,
	};
}

export function receiptText(r: ReturnType<typeof buildReceipt>): string {
	const lines = [
		`Copperline router receipt — task ${r.task_id} (${r.mode}, policy ${r.policy_version}, engine ${r.engine})`,
		`  LLM calls: ${r.llm_calls}   switches: ${r.switches}   sub-tasks: ${r.subtasks}`,
		...Object.entries(r.model_mix).map(
			([m, x]) => `  ${m}: ${x.calls} calls, ${x.input + x.cache_read + x.cache_write} prompt tokens (${x.cache_read} cached), ${x.output} output, $${x.cost_usd.toFixed(4)}`,
		),
		`  cost: $${r.cost_usd.toFixed(4)}   cache hit rate: ${(r.cache_hit_rate * 100).toFixed(1)}%`,
		`  estimated cost pinned to A: $${r.estimated_cost_if_pinned_to_A_usd.toFixed(4)} (an estimate, not a measurement)`,
	];
	return lines.join("\n");
}
