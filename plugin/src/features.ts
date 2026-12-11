// Reads routing signals from the conversation Pi is about to send. Pure: it takes the message
// list the router receives for each request and returns numbers. It never changes the messages.

import type { SessionFeatures } from "./types.ts";

// Structural copies of the pi-ai message shapes we read (kept local so tests need no Pi).
export interface TextBlock { type: "text"; text: string }
export interface ThinkingBlock { type: "thinking"; thinking: string; thinkingSignature?: string; redacted?: boolean }
export interface ToolCallBlock { type: "toolCall"; id: string; name: string; arguments: Record<string, unknown> }
export interface UsageLike { input: number; output: number; cacheRead: number; cacheWrite: number }
export type Msg =
	| { role: "system"; content: unknown }
	| { role: "user"; content: string | Array<{ type: string; text?: string }> }
	| { role: "assistant"; content: Array<TextBlock | ThinkingBlock | ToolCallBlock>; provider: string; model: string; api?: string; usage?: UsageLike; stopReason?: string }
	| { role: "toolResult"; toolCallId: string; toolName: string; content: Array<{ type: string; text?: string }>; isError: boolean };

const TEST_COMMAND = /\b(pytest|py\.test|tox|nosetests|unittest|manage\.py test|npm (run )?test|yarn test|pnpm test|jest|vitest|mocha|go test|cargo test|mvn( -\S+)* test|gradle\w* test|rspec|phpunit|ctest)\b/;
const TEST_FAILURE = /\b\d+ (failed|errors?)\b|\bFAILED\b|^FAIL\b|\bFAIL:|AssertionError|Traceback \(most recent call last\)/m;
const PATH_IN_TEXT = /(?:^|[\s`'"(])((?:[\w.-]+\/)+[\w.-]+)/g;

export function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.map((b: { type?: string; text?: string }) => (b && b.type === "text" && typeof b.text === "string" ? b.text : "")).join("\n");
}

export function estimateTokens(chars: number): number {
	return Math.ceil(chars / 4);
}

function messageChars(m: Msg): number {
	if (m.role === "assistant") {
		let n = 0;
		for (const b of m.content) {
			if (b.type === "text") n += b.text.length;
			else if (b.type === "thinking") n += b.thinking.length;
			else if (b.type === "toolCall") n += JSON.stringify(b.arguments ?? {}).length + b.name.length;
		}
		return n;
	}
	if (m.role === "system") return typeof m.content === "string" ? m.content.length : JSON.stringify(m.content ?? "").length;
	return textOf(m.content).length;
}

/** Tokens the next request will carry: last reported usage plus an estimate of what came after it. */
export function prefixTokens(messages: readonly Msg[]): { total: number; lastReportedPrompt: number } {
	let lastIdx = -1;
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i];
		if (m.role === "assistant" && m.usage && m.usage.input + m.usage.cacheRead + m.usage.cacheWrite > 0) {
			lastIdx = i;
			break;
		}
	}
	if (lastIdx < 0) {
		const chars = messages.reduce((n, m) => n + messageChars(m), 0);
		return { total: estimateTokens(chars), lastReportedPrompt: 0 };
	}
	const a = messages[lastIdx] as Extract<Msg, { role: "assistant" }>;
	const u = a.usage!;
	const prompt = u.input + u.cacheRead + u.cacheWrite;
	const after = messages.slice(lastIdx + 1).reduce((n, m) => n + messageChars(m), 0);
	return { total: prompt + u.output + estimateTokens(after), lastReportedPrompt: prompt };
}

export function computeFeatures(messages: readonly Msg[]): SessionFeatures & { edits_by_file: Record<string, number>; failing_test_runs_total: number } {
	const firstUser = messages.find((m) => m.role === "user");
	const taskText = firstUser ? textOf(firstUser.content) : "";

	const calls = new Map<string, { name: string; args: Record<string, unknown> }>();
	const touched = new Set<string>();
	const readPaths = new Set<string>();
	const edits: Record<string, number> = {};
	let failedInRow = 0;
	let failingTests = 0;
	let toolErrors = 0;
	let editsTotal = 0;

	// Per assistant call: did it make progress, did anything fail?
	let callIndex = 0;
	let noProgress = 0;
	let okInRow = 0;
	let callProgress = false;
	let callFailed = false;
	let openCall = false;

	const closeCall = () => {
		if (!openCall) return;
		noProgress = callProgress ? 0 : noProgress + 1;
		okInRow = callFailed ? 0 : okInRow + 1;
		openCall = false;
	};

	for (const m of messages) {
		if (m.role === "assistant") {
			closeCall();
			callIndex++;
			openCall = true;
			callProgress = false;
			callFailed = m.stopReason === "error";
			for (const b of m.content) {
				if (b.type === "toolCall") calls.set(b.id, { name: b.name, args: b.arguments ?? {} });
			}
		} else if (m.role === "toolResult") {
			const call = calls.get(m.toolCallId);
			const name = call?.name ?? m.toolName;
			const args = call?.args ?? {};
			const path = typeof args.path === "string" ? args.path : undefined;
			const out = textOf(m.content);
			if (path) touched.add(path);
			if (m.isError) {
				toolErrors++;
				callFailed = true;
			}
			if (name === "bash") {
				const cmd = typeof args.command === "string" ? args.command : "";
				for (const p of cmd.matchAll(PATH_IN_TEXT)) touched.add(p[1]);
				const isTest = TEST_COMMAND.test(cmd);
				if (m.isError) failedInRow++;
				else failedInRow = 0;
				if (isTest) {
					if (m.isError || TEST_FAILURE.test(out)) {
						failingTests++;
						callFailed = true;
					} else callProgress = true; // a passing test run is progress
				}
			} else if ((name === "edit" || name === "write") && path) {
				if (!m.isError) {
					failedInRow = 0; // a landed edit ends a run of failed commands
					edits[path] = (edits[path] ?? 0) + 1;
					editsTotal++;
					callProgress = true;
				}
			} else if (name === "read" && path && !m.isError) {
				if (!readPaths.has(path)) callProgress = true;
				readPaths.add(path);
			}
		} else if (m.role === "user") {
			for (const p of textOf(m.content).matchAll(PATH_IN_TEXT)) touched.add(p[1]);
		}
	}
	closeCall();

	return {
		call_index: callIndex,
		task_chars: taskText.length,
		task_mentions_tests: /\btest(s|ing)?\b/i.test(taskText),
		failed_commands_in_a_row: failedInRow,
		failing_test_runs: failingTests,
		failing_test_runs_total: failingTests,
		max_same_file_edits: Math.max(0, ...Object.values(edits)),
		edits_by_file: edits,
		turns_without_progress: noProgress,
		successful_calls_in_a_row: okInRow,
		tool_errors_total: toolErrors,
		edits_total: editsTotal,
		touched_paths: [...touched],
		prefix_tokens_est: prefixTokens(messages).total,
	};
}

/** What a switch to `targetModel` drops from the history Pi will send (Pi's transform-messages). */
// Newly lost = blocks written by the model we are leaving, which it still received until now.
export function lostOnSwitch(messages: readonly Msg[], from: string | undefined, to: string) {
	let thinkingBlocks = 0;
	let thinkingChars = 0;
	let signedBlocks = 0;
	let toolCallSignatures = 0;
	let fromMessages = 0;
	for (const m of messages) {
		if (m.role !== "assistant") continue;
		const id = `${m.provider}/${m.model}`;
		if (id === to || id !== from) continue;
		fromMessages++;
		for (const b of m.content) {
			if (b.type === "thinking") {
				thinkingBlocks++;
				thinkingChars += b.thinking?.length ?? 0;
				if (b.thinkingSignature || b.redacted) signedBlocks++;
			} else if (b.type === "toolCall" && (b as { thoughtSignature?: string }).thoughtSignature) toolCallSignatures++;
		}
	}
	return {
		thinking_blocks_dropped: thinkingBlocks,
		thinking_tokens_dropped_est: estimateTokens(thinkingChars),
		signed_or_encrypted_blocks_dropped: signedBlocks,
		tool_call_signatures_dropped: toolCallSignatures,
		assistant_messages_from_previous_model: fromMessages,
		cache_lost: true,
	};
}
