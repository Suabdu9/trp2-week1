// Level 2 routing: a sub-task handed to a fresh Pi process with a written spec instead of the full
// history. This is the one place the plugin assembles context. The child starts with a cold cache,
// which makes it the cheap moment to run on a different model (DESIGN.md, "Levels of routing").
// Process handling follows Pi's own subagent example (examples/extensions/subagent), credited in README.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { Type } from "typebox";
import { callCost } from "./economics.ts";
import { estimateTokens } from "./features.ts";
import { floorFor, modelAtTier } from "./policy.ts";
import type { CallUsage, TraceWriter } from "./trace.ts";
import type { Policy } from "./types.ts";

export interface SubtaskDeps {
	policy: () => Policy;
	trace: () => TraceWriter | undefined;
	recordUsage: (u: CallUsage) => void;
	traceBase: () => Record<string, unknown>;
	currentModel: () => string | undefined;
	nextId: () => string;
	appendUsage: (u: { kind: string; provider: string; model: string; usage: unknown; note?: string }) => void;
}

const SYSTEM_PROMPT_TOKENS_EST = 2500; // Pi's default system prompt and tool declarations, measured roughly

function piInvocation(args: string[]): { command: string; args: string[] } {
	const script = process.argv[1];
	if (script && existsSync(script)) return { command: process.execPath, args: [script, ...args] };
	const exec = basename(process.execPath).toLowerCase();
	if (!/^(node|bun)(\.exe)?$/.test(exec)) return { command: process.execPath, args };
	return { command: "pi", args };
}

export function buildSpec(p: { goal: string; context: string; files: string[]; deliverable: string; check?: string }, maxChars: number): string {
	const spec = [
		"# Sub-task",
		"You are doing one focused piece of a larger coding task. You do not see the rest of the conversation;",
		"everything you need is below. Do only this, then reply with the deliverable.",
		"",
		`## Goal\n${p.goal.trim()}`,
		`## What is already known\n${p.context.trim() || "(nothing beyond the goal)"}`,
		`## Files to start from\n${p.files.length ? p.files.map((f) => `- ${f}`).join("\n") : "(none named)"}`,
		`## Deliverable\n${p.deliverable.trim()}`,
		p.check ? `## How to check it\n${p.check.trim()}` : "",
	].filter(Boolean).join("\n\n");
	return spec.length > maxChars ? `${spec.slice(0, maxChars)}\n\n[spec truncated at ${maxChars} characters by policy.subtasks.max_spec_chars]` : spec;
}

export function registerSubtaskTool(pi: any, deps: SubtaskDeps): void {
	pi.registerTool({
		name: "delegate_subtask",
		label: "Delegate sub-task",
		description:
			"Hand a self-contained piece of work (find where something is defined, reproduce a failure, summarise a test run, survey how a module is used) to a fresh agent with its own clean context. Write a complete spec: the child does not see this conversation. Returns the child's answer.",
		promptSnippet: "Delegate a self-contained investigation to a fresh, cheaper agent with a written spec",
		promptGuidelines: [
			"Use delegate_subtask for self-contained investigations whose answer is short (where is X defined, which tests fail and why, how is Y used); keep edits to the task's files in this session.",
		],
		parameters: Type.Object({
			goal: Type.String({ description: "What the sub-task must find out or produce, in one or two sentences." }),
			context: Type.String({ description: "Facts you already know that the child needs: the bug, what you tried, paths, names. The child sees nothing else." }),
			files: Type.Array(Type.String(), { description: "Paths the child should start from." }),
			deliverable: Type.String({ description: "Exactly what to return, e.g. 'the file and line where X is defined, with a 3-line excerpt'." }),
			check: Type.Optional(Type.String({ description: "How the child can check its answer." })),
			may_edit: Type.Optional(Type.Boolean({ description: "Allow the child to edit files (default false: read and run only)." })),
		}),
		async execute(_id: string, params: any, signal: AbortSignal | undefined, _onUpdate: unknown, ctx: any) {
			const policy = deps.policy();
			const t0 = Date.now();
			const files: string[] = params.files ?? [];
			const floor = floorFor(policy, files);
			const tier = Math.max(policy.subtasks.tier, floor?.tier ?? 0);
			const model = modelAtTier(policy, tier);
			const rule = floor && floor.tier > policy.subtasks.tier ? `floor:${floor.name}` : "subtask_tier";
			const spec = buildSpec({ goal: params.goal, context: params.context, files, deliverable: params.deliverable, check: params.check }, policy.subtasks.max_spec_chars);
			const specTokens = estimateTokens(spec.length);
			const decisionId = deps.nextId();
			const trace = deps.trace();
			let specFile: string | null = null;
			if (trace) {
				mkdirSync(join(trace.dir, "subtasks"), { recursive: true });
				specFile = `subtasks/${decisionId}.md`;
				writeFileSync(join(trace.dir, specFile), spec);
			}
			const [provider, ...rest] = model.id.split("/");
			const args = ["--mode", "json", "-p", "--no-session", "--provider", provider, "--model", rest.join("/"), "--thinking", model.effort,
				"--tools", params.may_edit ? "read,bash,edit,write,grep,find,ls" : "read,bash,grep,find,ls", spec];
			const inv = piInvocation(args);

			const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, calls: 0 };
			let finalText = "";
			let stderr = "";
			const code: number | null = await new Promise((resolve) => {
				const proc = spawn(inv.command, inv.args, {
					cwd: ctx?.cwd ?? process.cwd(),
					env: { ...process.env, COPPERLINE_SUBTASK_DEPTH: "1" },
					stdio: ["ignore", "pipe", "pipe"],
				});
				const timer = setTimeout(() => proc.kill("SIGTERM"), policy.subtasks.timeout_seconds * 1000);
				signal?.addEventListener("abort", () => proc.kill("SIGTERM"), { once: true });
				let buf = "";
				proc.stdout.on("data", (d: Buffer) => {
					buf += d.toString();
					let nl: number;
					while ((nl = buf.indexOf("\n")) >= 0) {
						const line = buf.slice(0, nl);
						buf = buf.slice(nl + 1);
						try {
							const ev = JSON.parse(line);
							if (ev?.type === "message_end" && ev.message?.role === "assistant") {
								const u = ev.message.usage ?? {};
								usage.input += u.input ?? 0;
								usage.output += u.output ?? 0;
								usage.cacheRead += u.cacheRead ?? 0;
								usage.cacheWrite += u.cacheWrite ?? 0;
								usage.cost += u.cost?.total ?? 0;
								usage.calls++;
								const text = (ev.message.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n");
								if (text.trim()) finalText = text;
							}
						} catch {
							/* not JSON: diagnostics */
						}
					}
				});
				proc.stderr.on("data", (d: Buffer) => {
					stderr = (stderr + d.toString()).slice(-4000);
				});
				proc.on("close", (c) => {
					clearTimeout(timer);
					resolve(c);
				});
				proc.on("error", () => {
					clearTimeout(timer);
					resolve(-1);
				});
			});
			const t1 = Date.now();

			const actualUsd = callCost(model.price_per_mtok, usage.cacheRead, usage.input + usage.cacheWrite, usage.output);
			deps.recordUsage({ ts_start: t0, ts_end: t1, model: model.id, input: usage.input, output: usage.output, cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite, cost_catalog_usd: usage.cost, stop_reason: code === 0 ? "stop" : "error", level: "subtask", after_compaction: false });
			deps.appendUsage({ kind: "subagent", provider, model: rest.join("/"), usage: { input: usage.input, output: usage.output, cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite, totalTokens: usage.input + usage.output + usage.cacheRead + usage.cacheWrite, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: usage.cost } }, note: "copperline delegate_subtask" });

			trace?.write("decisions.jsonl", {
				...deps.traceBase(),
				decision_id: decisionId,
				level: "subtask",
				ts_start: t0,
				latency_ms: t1 - t0,
				engine_inputs: { files, spec_chars: spec.length, spec_tokens_est: specTokens },
				engine_output: null,
				policy: { rule_fired: rule, rules_considered: [], floor, routing_off: false },
				from_model: deps.currentModel() ?? null,
				model: model.id,
				effort: model.effort,
				switched: deps.currentModel() !== model.id,
				context: {
					given: "written spec only (goal, known facts, file list, deliverable, check); no parent history, no thinking, no tool results",
					spec_file: specFile,
					spec_sha256: createHash("sha256").update(spec).digest("hex"),
				},
				estimates: {
					first_child_call_usd: callCost(model.price_per_mtok, 0, specTokens + SYSTEM_PROMPT_TOKENS_EST, 400),
					note: "child starts with a cold cache: the whole spec and system prompt are written fresh",
				},
				actual: { calls: usage.calls, input: usage.input, cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite, output: usage.output, cost_usd_policy_prices: actualUsd, cost_usd_pi_catalog: usage.cost, exit_code: code },
				outcome: null,
			});

			const answer = finalText.trim() || `(the sub-task produced no answer; exit code ${code}${stderr ? `; stderr: ${stderr.slice(-500)}` : ""})`;
			return {
				content: [{ type: "text", text: `[sub-task on ${model.id}, ${usage.calls} calls]\n${answer.slice(0, 8000)}` }],
				details: { model: model.id, calls: usage.calls, exit_code: code },
			};
		},
	});
}
