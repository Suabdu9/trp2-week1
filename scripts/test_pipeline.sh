#!/usr/bin/env bash
# Pipeline test on FAKE data (never committed): runs real Pi against the local mock model server
# with sessions saved, wraps each run in a minimal Harbor-like result.json, then runs
# collect_runs.py, build_traces.py and results.py against that temporary tree.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
IT="$ROOT/plugin/test/integration"
PI="$ROOT/plugin/node_modules/.bin/pi"
T="$(mktemp -d)"; PORT=$((20000 + RANDOM % 20000))
mkdir -p "$T/agentdir" "$T/repo/policy" "$T/cwd"
sed "s/PORT/$PORT/g" "$IT/models.test.json" > "$T/agentdir/models.json"
cp "$IT/policy.test.yaml" "$T/repo/policy/policy.yaml"
printf -- "- fake__task-1\n- fake__task-2\n" > "$T/repo/HELDOUT.md"
node "$IT/mock-openai.mjs" "$PORT" "$T/req.jsonl" 3 & MOCK=$!; trap 'kill $MOCK' EXIT; sleep 0.5
export PI_CODING_AGENT_DIR="$T/agentdir"
run() { # config task provider model mode
  local trial="$T/repo/harbor-jobs/$1/job1/$2__trial"; mkdir -p "$trial/agent/pi/sessions" "$trial/verifier"
  local s=$(date -u +%Y-%m-%dT%H:%M:%S+00:00)
  ( cd "$T/cwd" && COPPERLINE_ROUTER_MODE=$5 COPPERLINE_POLICY="$T/repo/policy/policy.yaml" COPPERLINE_TRACE_DIR="$trial/agent/router" \
    "$PI" --print --mode json --session-dir "$trial/agent/pi/sessions" -e "$ROOT/plugin/src/index.ts" --provider $3 --model $4 "Fix it" < /dev/null > "$trial/agent/pi.txt" 2>&1 )
  local f=$(date -u +%Y-%m-%dT%H:%M:%S+00:00)
  python3 -c "import json,sys; json.dump({'task_name':'swe-rebench/$2','trial_name':'$2__trial','finished_at':'$f','verifier_result':{'rewards':{'reward':float(sys.argv[1])}},'agent_execution':{'started_at':'$s','finished_at':'$f'}}, open('$trial/result.json','w'))" "$6"
}
run A fake__task-1 mockstrong strong-1 observe 1; run A fake__task-2 mockstrong strong-1 observe 1
run B fake__task-1 mockcheap cheap-1 observe 0;   run B fake__task-2 mockcheap cheap-1 observe 1
run Best fake__task-1 copperline auto route 1;    # Best fake__task-2 deliberately missing
cd "$T/repo"
COPPERLINE_ROOT="$T/repo" python3 "$ROOT/scripts/collect_runs.py"
COPPERLINE_ROOT="$T/repo" python3 "$ROOT/scripts/build_traces.py"
COPPERLINE_ROOT="$T/repo" python3 "$ROOT/scripts/results.py"
sed -n '1,30p' RESULTS.md
python3 - <<'PY'
import json
d = json.load(open("results.json"))
s = d["summary"]
assert s["A"]["passed"] == 2 and s["B"]["passed"] == 1 and s["Best"]["passed"] == 1
assert s["Best"]["missing"] == ["fake__task-2"]
assert s["Best"]["switches"] >= 1 and s["A"]["switches"] == 0
t = [json.loads(l) for l in open("traces/fake__task-1.jsonl")]
assert t and all(r["outcome"]["passed"] for r in t) and all(r["task_id"] == "fake__task-1" for r in t)
print("PIPELINE TEST PASS")
PY
