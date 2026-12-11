// A fake OpenAI-compatible chat-completions server for integration tests. It records which model
// each request asked for, and answers from a script: N failing shell commands, then a final reply.
// Usage: node mock-openai.mjs <port> <logfile> [failing_calls=4]
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";

const [port, log, failing = "4", scenario = "fail"] = process.argv.slice(2);
let n = 0;
createServer((req, res) => {
	let body = "";
	req.on("data", (d) => (body += d));
	req.on("end", () => {
		let j = {};
		try { j = JSON.parse(body); } catch {}
		n++;
		const prompt = JSON.stringify(j.messages ?? []).length;
		appendFileSync(log, JSON.stringify({ n, ts: Date.now(), path: req.url, model: j.model, messages: (j.messages ?? []).length, prompt_chars: prompt }) + "\n");
		res.writeHead(200, { "content-type": "text/event-stream" });
		const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
		const base = { id: `r${n}`, object: "chat.completion.chunk", created: 0, model: j.model };
		const lastIsTool = (j.messages ?? []).at(-1)?.role === "tool";
		const toolMsgs = (j.messages ?? []).filter((m) => m.role === "tool").length;
		const isChild = JSON.stringify(j.messages ?? []).includes("# Sub-task");
		if (scenario === "subtask" && isChild) {
			send({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "CHILD ANSWER: fee() is defined in src/payments/fees.py line 3" }, finish_reason: null }] });
			send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
		} else if (scenario === "subtask" && toolMsgs === 0) {
			const args = { goal: "Find where fee() is defined", context: "The bug is a rounding error in fees.", files: ["src/fees.py"], deliverable: "file and line" };
			send({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "", tool_calls: [{ index: 0, id: `call_${n}`, type: "function", function: { name: "delegate_subtask", arguments: JSON.stringify(args) } }] }, finish_reason: null }] });
			send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] });
		} else if (scenario === "fail" && toolMsgs < Number(failing)) {
			const cmd = `cat /nonexistent/file_${toolMsgs}`;
			send({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "", tool_calls: [{ index: 0, id: `call_${n}`, type: "function", function: { name: "bash", arguments: JSON.stringify({ command: cmd }) } }] }, finish_reason: null }] });
			send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] });
		} else {
			send({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: `done after ${toolMsgs} tool results (lastIsTool=${lastIsTool})` }, finish_reason: null }] });
			send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
		}
		const p = Math.ceil(prompt / 4);
		send({ ...base, choices: [], usage: { prompt_tokens: p, completion_tokens: 25, total_tokens: p + 25, prompt_tokens_details: { cached_tokens: n > 1 ? Math.floor(p * 0.6) : 0 } } });
		res.write("data: [DONE]\n\n");
		res.end();
	});
}).listen(Number(port), "127.0.0.1");
