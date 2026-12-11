import assert from "node:assert/strict";
import { test } from "node:test";
import { computeFeatures, lostOnSwitch, type Msg } from "../src/features.ts";

const usage = (input: number) => ({ input, output: 50, cacheRead: 0, cacheWrite: 0 });
function asst(id: string, calls: Array<{ id: string; name: string; args: Record<string, unknown> }>, model = "m1", thinking?: string): Msg {
	return { role: "assistant", provider: "p", model, usage: usage(1000), content: [...(thinking ? [{ type: "thinking" as const, thinking, thinkingSignature: "sig" }] : []), ...calls.map((c) => ({ type: "toolCall" as const, id: c.id, name: c.name, arguments: c.args }))] };
}
function res(id: string, name: string, text: string, isError = false): Msg {
	return { role: "toolResult", toolCallId: id, toolName: name, content: [{ type: "text", text }], isError };
}

test("signals: failed commands, failing tests, same-file edits, progress", () => {
	const msgs: Msg[] = [
		{ role: "system", content: "sys" },
		{ role: "user", content: "Fix the bug in src/payments/fees.py; tests in tests/test_fees.py" },
		asst("a1", [{ id: "c1", name: "read", args: { path: "src/payments/fees.py" } }]),
		res("c1", "read", "def fee(): ..."),
		asst("a2", [{ id: "c2", name: "bash", args: { command: "python -m pytest tests/test_fees.py" } }]),
		res("c2", "bash", "1 failed, 3 passed\nCommand exited with code 1", true),
		asst("a3", [{ id: "c3", name: "edit", args: { path: "src/payments/fees.py", edits: [] } }]),
		res("c3", "edit", "ok"),
		asst("a4", [{ id: "c4", name: "bash", args: { command: "ls nope" } }]),
		res("c4", "bash", "No such file\nCommand exited with code 2", true),
	];
	const f = computeFeatures(msgs);
	assert.equal(f.call_index, 4);
	assert.equal(f.failed_commands_in_a_row, 1);
	assert.equal(f.failing_test_runs, 1);
	assert.equal(f.edits_by_file["src/payments/fees.py"], 1);
	assert.equal(f.successful_calls_in_a_row, 0);
	assert.ok(f.touched_paths.includes("src/payments/fees.py"));
	assert.ok(f.prefix_tokens_est >= 1050);
});

test("turns without progress count calls with no new read and no edit", () => {
	const msgs: Msg[] = [{ role: "user", content: "task" }];
	for (let i = 0; i < 4; i++) {
		msgs.push(asst(`a${i}`, [{ id: `c${i}`, name: "bash", args: { command: "echo hi" } }]));
		msgs.push(res(`c${i}`, "bash", "hi"));
	}
	assert.equal(computeFeatures(msgs).turns_without_progress, 4);
	assert.equal(computeFeatures(msgs).successful_calls_in_a_row, 4);
});

test("a switch loses the leaving model's thinking blocks", () => {
	const msgs: Msg[] = [{ role: "user", content: "t" }, asst("a1", [], "m1", "long reasoning here"), asst("a2", [], "m1", "more")];
	const lost = lostOnSwitch(msgs, "p/m1", "q/m2");
	assert.equal(lost.thinking_blocks_dropped, 2);
	assert.equal(lost.signed_or_encrypted_blocks_dropped, 2);
	assert.equal(lostOnSwitch(msgs, "p/m1", "p/m1").thinking_blocks_dropped, 0);
});
