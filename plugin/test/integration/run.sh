#!/usr/bin/env bash
# Integration test: the plugin inside real Pi, against a local fake model server (no network, no keys).
# 1) the router switches model between LLM calls inside one agent run (step-up on failed commands);
# 2) pi.setModel() called during a run takes effect at the next LLM call;
# 3) traces, receipt and the plugin_loaded event are written.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
PLUGIN="$(cd "$HERE/../.." && pwd)"
PI="$PLUGIN/node_modules/.bin/pi"
WORK="$(mktemp -d)"
PORT=$((20000 + RANDOM % 20000))
mkdir -p "$WORK/agent" "$WORK/cwd" "$WORK/trace"
sed "s/PORT/$PORT/g" "$HERE/models.test.json" > "$WORK/agent/models.json"
node "$HERE/mock-openai.mjs" "$PORT" "$WORK/requests.jsonl" 4 & MOCK=$!
trap 'kill $MOCK 2>/dev/null || true' EXIT
sleep 0.5
export PI_CODING_AGENT_DIR="$WORK/agent" PI_OFFLINE=1
echo "== pi version: $("$PI" --version | tail -1)"

echo "== test 1: routing between calls in one run"
( cd "$WORK/cwd" && COPPERLINE_POLICY="$HERE/policy.test.yaml" COPPERLINE_TRACE_DIR="$WORK/trace" COPPERLINE_TASK_ID=itest-1 \
  "$PI" --print --mode json --no-session -e "${EXT:-$PLUGIN/src/index.ts}" --provider copperline --model auto "Fix the failing build" < /dev/null > "$WORK/pi1.jsonl" 2> "$WORK/pi1.err" ) || { cat "$WORK/pi1.err"; exit 1; }
python3 - "$WORK" <<'PY'
import json, sys
w = sys.argv[1]
reqs = [json.loads(l) for l in open(f"{w}/requests.jsonl")]
print("requests:", [(r["n"], r["model"]) for r in reqs])
dec = [json.loads(l) for l in open(f"{w}/trace/decisions.jsonl")]
print("decisions:", [(d["call_index"], d["policy"]["rule_fired"], d["model"], d["switched"]) for d in dec])
assert [r["model"] for r in reqs][:2] == ["cheap-1", "cheap-1"], "first two calls should be on the cheap model"
assert reqs[2]["model"] == "strong-1", "after two failed commands the next request must go to the strong model"
assert len(dec) == len(reqs), "one decision record per LLM call"
assert all(d["actual"] and d["actual"]["model"] == d["model"].split("/",1)[1] for d in dec), "each record carries the usage the provider reported for its own call"
sw = [d for d in dec if d["switched"]]
assert sw and sw[0]["estimates"]["stay_usd"] is not None and sw[0]["lost_on_switch"] is not None
ev = [json.loads(l) for l in open(f"{w}/trace/events.jsonl")]
assert ev[0]["event"] == "plugin_loaded"
r = json.load(open(f"{w}/trace/receipt.json"))
print("receipt:", {k: r[k] for k in ("llm_calls","switches","cost_usd","cache_hit_rate","estimated_cost_if_pinned_to_A_usd")})
assert r["llm_calls"] == len(reqs) and r["switches"] == 1
print("TEST 1 PASS")
PY

echo "== test 1b: replaying the records under the same policy reproduces every decision"
node "$PLUGIN/src/replay.ts" "$HERE/policy.test.yaml" "$WORK/trace/decisions.jsonl" | tee "$WORK/replay.txt"
grep -q "^0 of " "$WORK/replay.txt" && echo "TEST 1b PASS"

echo "== test 2: pi.setModel() during a run takes effect at the next LLM call"
: > "$WORK/requests.jsonl"
kill $MOCK; node "$HERE/mock-openai.mjs" "$PORT" "$WORK/requests.jsonl" 2 & MOCK=$!; sleep 0.5
( cd "$WORK/cwd" && PROBE_LOG="$WORK/probe.jsonl" "$PI" --print --mode json --no-session -e "$HERE/setmodel-probe.ts" --provider mockcheap --model cheap-1 "Probe" < /dev/null > "$WORK/pi2.jsonl" 2> "$WORK/pi2.err" ) || { cat "$WORK/pi2.err"; exit 1; }
python3 - "$WORK" <<'PY'
import json, sys
w = sys.argv[1]
reqs = [json.loads(l) for l in open(f"{w}/requests.jsonl")]
probe = [json.loads(l) for l in open(f"{w}/probe.jsonl")]
print("requests:", [(r["n"], r["model"]) for r in reqs]); print("probe:", probe)
assert reqs[0]["model"] == "cheap-1"
assert probe[0]["ok"] and reqs[0]["ts"] < probe[0]["ts"] < reqs[1]["ts"]
assert reqs[1]["model"] == "strong-1", "setModel during the run should apply to the very next request"
print("TEST 2 PASS: the model change made mid-run applied at the next LLM call (request 2)")
PY
echo "== test 3: sub-task handed to a fresh Pi process with a written spec"
: > "$WORK/requests.jsonl"; rm -rf "$WORK/trace3"
kill $MOCK; node "$HERE/mock-openai.mjs" "$PORT" "$WORK/requests.jsonl" 0 subtask & MOCK=$!; sleep 0.5
( cd "$WORK/cwd" && COPPERLINE_POLICY="$HERE/policy.test.yaml" COPPERLINE_TRACE_DIR="$WORK/trace3" COPPERLINE_TASK_ID=itest-3 \
  "$PI" --print --mode json --no-session -e "${EXT:-$PLUGIN/src/index.ts}" --provider copperline --model auto "Investigate" < /dev/null > "$WORK/pi3.jsonl" 2> "$WORK/pi3.err" ) || { cat "$WORK/pi3.err"; exit 1; }
python3 - "$WORK" <<'PY'
import json, sys, os
w = sys.argv[1]
reqs = [json.loads(l) for l in open(f"{w}/requests.jsonl")]
dec = [json.loads(l) for l in open(f"{w}/trace3/decisions.jsonl")]
print("requests:", [(r["n"], r["model"], r["messages"]) for r in reqs])
sub = [d for d in dec if d["level"] == "subtask"]
assert len(sub) == 1 and sub[0]["actual"]["exit_code"] == 0 and sub[0]["actual"]["calls"] == 1
spec = open(os.path.join(w, "trace3", sub[0]["context"]["spec_file"])).read()
assert "# Sub-task" in spec and "rounding error" in spec
child = [r for r in reqs if r["messages"] <= 2]
assert child, "the child request carries only the system prompt and the spec"
out = open(f"{w}/pi3.jsonl").read()
assert "CHILD ANSWER" in out, "the child's answer reaches the parent as the tool result"
r = json.load(open(f"{w}/trace3/receipt.json")); assert r["subtasks"] == 1
print("TEST 3 PASS: spec file", sub[0]["context"]["spec_file"], "child model", sub[0]["model"])
PY

echo "== test 4: observe mode (configurations A and B) changes nothing and records every call"
: > "$WORK/requests.jsonl"; rm -rf "$WORK/trace4"
kill $MOCK; node "$HERE/mock-openai.mjs" "$PORT" "$WORK/requests.jsonl" 3 & MOCK=$!; sleep 0.5
( cd "$WORK/cwd" && COPPERLINE_ROUTER_MODE=observe COPPERLINE_POLICY="$HERE/policy.test.yaml" COPPERLINE_TRACE_DIR="$WORK/trace4" COPPERLINE_TASK_ID=itest-4 \
  "$PI" --print --mode json --no-session -e "${EXT:-$PLUGIN/src/index.ts}" --provider mockstrong --model strong-1 "Fix" < /dev/null > "$WORK/pi4.jsonl" 2> "$WORK/pi4.err" ) || { cat "$WORK/pi4.err"; exit 1; }
python3 - "$WORK" <<'PY'
import json, sys, os
w = sys.argv[1]
reqs = [json.loads(l) for l in open(f"{w}/requests.jsonl")]
calls = [json.loads(l) for l in open(f"{w}/trace4/calls.jsonl")]
assert all(r["model"] == "strong-1" for r in reqs) and len(calls) == len(reqs)
assert not os.path.exists(f"{w}/trace4/decisions.jsonl")
assert all(c["latency_ms"] >= 0 and c["actual"]["input"] >= 0 for c in calls)
print("TEST 4 PASS:", len(calls), "calls recorded, model never changed")
PY
echo "== test 5: routing off (--route-off) pins Pi to the policy's pinned model for the whole run"
: > "$WORK/requests.jsonl"; rm -rf "$WORK/trace5"
kill $MOCK; node "$HERE/mock-openai.mjs" "$PORT" "$WORK/requests.jsonl" 3 & MOCK=$!; sleep 0.5
( cd "$WORK/cwd" && COPPERLINE_POLICY="$HERE/policy.test.yaml" COPPERLINE_TRACE_DIR="$WORK/trace5" COPPERLINE_TASK_ID=itest-5 \
  "$PI" --print --mode json --no-session -e "${EXT:-$PLUGIN/src/index.ts}" --provider copperline --model auto --route-off -- "Fix" < /dev/null > "$WORK/pi5.jsonl" 2> "$WORK/pi5.err" ) || { cat "$WORK/pi5.err"; exit 1; }
python3 - "$WORK" <<'PY'
import json, sys, os
w = sys.argv[1]
reqs = [json.loads(l) for l in open(f"{w}/requests.jsonl")]
ev = [json.loads(l) for l in open(f"{w}/trace5/events.jsonl")]
print("requests:", [(r["n"], r["model"]) for r in reqs])
assert any(e["event"] == "routing_off" for e in ev)
assert reqs and all(r["model"] == "strong-1" for r in reqs), "every request goes to the pinned model"
assert not os.path.exists(f"{w}/trace5/decisions.jsonl"), "no routing decisions once routing is off"
print("TEST 5 PASS")
PY
echo "== all integration tests passed (work dir $WORK)"
