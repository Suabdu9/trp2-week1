// Replay recorded decisions under another policy file (or another engine) and report where the
// outcome would change. Usage:
//   node plugin/src/replay.ts <policy.yaml> <traces dir or .jsonl> [engine]
// Each decision record holds the engine's inputs, the router state before the call and the cache
// view, which is everything decide() reads, so a replay under the same policy reproduces the record.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { decide } from "./decide.ts";
import { getEngine } from "./engines/index.ts";
import { loadPolicy } from "./policy.ts";

const [policyPath, target, engineName] = process.argv.slice(2);
if (!policyPath || !target) {
	console.error("usage: node plugin/src/replay.ts <policy.yaml> <traces dir|file.jsonl> [engine]");
	process.exit(2);
}
const policy = loadPolicy(policyPath);
const engine = getEngine(engineName ?? policy.engine);
const files = statSync(target).isDirectory() ? readdirSync(target).filter((f) => f.endsWith(".jsonl")).map((f) => join(target, f)) : [target];
let total = 0;
let changed = 0;
for (const f of files) {
	for (const line of readFileSync(f, "utf8").split("\n")) {
		if (!line.trim()) continue;
		const r = JSON.parse(line);
		if (r.level !== "call" || !r.engine_inputs || r.reason === "direct") continue;
		total++;
		const { decision } = decide({ policy, engine, features: r.engine_inputs, state: r.state_before ?? undefined, reason: r.reason, cache: { ...r.cache, avg_output_tokens: r.cache?.avg_output_tokens ?? 400 }, routingOff: !!r.policy?.routing_off });
		if (decision.model !== r.model || decision.effort !== r.effort) {
			changed++;
			console.log(`${r.task_id ?? f} ${r.decision_id}: ${r.model}/${r.effort} (${r.policy?.rule_fired}) -> ${decision.model}/${decision.effort} (${decision.rule})`);
		}
	}
}
console.log(`${changed} of ${total} decisions would change under ${policyPath} with engine ${engine.name}.`);
