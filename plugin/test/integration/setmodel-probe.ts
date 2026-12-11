// Probe for the brief's question: does a model change made DURING an agent run take effect at the
// next LLM call? On the first tool call of the run, this extension calls pi.setModel() to switch
// from the cheap mock model to the strong one, and logs when it did so. run.sh then reads the mock
// server's request log to see which model the very next request named.
import { appendFileSync } from "node:fs";

export default function (pi: any) {
	let done = false;
	pi.on("tool_call", async (_e: any, ctx: any) => {
		if (done) return;
		done = true;
		const m = ctx.modelRegistry.find("mockstrong", "strong-1");
		const ok = await pi.setModel(m);
		appendFileSync(process.env.PROBE_LOG!, JSON.stringify({ ts: Date.now(), event: "setModel_called_during_tool_call", ok }) + "\n");
	});
}
