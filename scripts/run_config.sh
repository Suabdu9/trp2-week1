#!/usr/bin/env bash
# One command runs one configuration through Harbor on a list of task ids:
#   ./scripts/run_config.sh A|B|Best <ids-file> [concurrency] [only-this-id]
# <ids-file>: any text with one SWE-rebench task id per line (the first owner__repo-N token on a line
#             is taken); HELDOUT.md works as is. Each id runs as Harbor registry task swe-rebench/<id>,
#             the same reference as the program team's hub links.
# [only-this-id]: run just one of the ids (for a smoke test).
# Models come from policy/policy.yaml: A = pinned_model (strongest), B = the tier-1 model (cheapest),
# Best = the router (copperline/auto) with the engine named in the policy.
# Provider keys are read from your shell environment (e.g. ANTHROPIC_API_KEY, OPENAI_API_KEY).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CONFIG="${1:?usage: run_config.sh A|B|Best <ids-file> [concurrency] [only-this-id]}"
IDS="${2:?ids file}"
N="${3:-2}"
ONLY="${4:-}"
ORG="${COPPERLINE_TASK_ORG:-swe-rebench}"
HARBOR="${HARBOR:-harbor}"

read -r MODEL_A MODEL_B < <(node --input-type=module -e "
import {readFileSync} from 'node:fs'; import {parse} from '$ROOT/plugin/node_modules/yaml/dist/index.js';
const p = parse(readFileSync('$ROOT/policy/policy.yaml','utf8'));
const cheap = [...p.models].sort((a,b)=>a.tier-b.tier)[0].id;
console.log(p.pinned_model, cheap);")

case "$CONFIG" in
  A)    MODEL="$MODEL_A";        MODE=observe; EXTRA=() ;;
  B)    MODEL="$MODEL_B";        MODE=observe; EXTRA=() ;;
  Best) MODEL="copperline/auto"; MODE=route;   EXTRA=(--skip-credential-checks) ;;
  *) echo "config must be A, B or Best"; exit 2 ;;
esac

INCLUDE=()
SEEN=" "
while IFS= read -r line; do
  # first owner__repo-N token on the line (HELDOUT.md is the team's message, unchanged)
  id="$(printf '%s\n' "$line" | grep -oE '(^|[^A-Za-z0-9_./-])[A-Za-z0-9][A-Za-z0-9_.-]*__[A-Za-z0-9_.-]+' | head -1 | sed -E 's/^[^A-Za-z0-9]//')" || true
  [[ -z "$id" || "$SEEN" == *" $id "* ]] && continue
  SEEN+="$id "
  [[ -n "$ONLY" && "$id" != "$ONLY" ]] && continue
  INCLUDE+=("$id")
done < "$IDS"
[[ ${#INCLUDE[@]} -gt 0 ]] || { echo "no task ids found in $IDS${ONLY:+ matching $ONLY}"; exit 2; }

# Forward the provider keys the pool needs into the container (Harbor redacts them in saved configs).
KEYS=()
for k in ANTHROPIC_API_KEY OPENAI_API_KEY GEMINI_API_KEY OPENROUTER_API_KEY DEEPSEEK_API_KEY; do
  [[ -n "${!k:-}" ]] && KEYS+=(--ae "$k=${!k}")
done

( cd "$ROOT" && npm --prefix plugin run build >/dev/null )
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
echo "Running $CONFIG ($MODEL, router mode $MODE) on ${#INCLUDE[@]} task(s), $N at a time -> harbor-jobs/$CONFIG/"
cd "$ROOT"
run_one() {
  local id="$1"
  PYTHONPATH="$ROOT${PYTHONPATH:+:$PYTHONPATH}" "$HARBOR" run \
    -t "$ORG/$id" \
    --agent harbor_adapter.copperline_pi:CopperlinePi -m "$MODEL" --ak version=1.9.1 \
    --ae COPPERLINE_ROUTER_MODE="$MODE" \
    --ae COPPERLINE_POLICY=/opt/copperline-router/policy.yaml \
    --ae COPPERLINE_TRACE_DIR=/logs/agent/router \
    ${KEYS[@]+"${KEYS[@]}"} ${EXTRA[@]+"${EXTRA[@]}"} \
    -o "harbor-jobs/$CONFIG" --job-name "$CONFIG-$id-$STAMP" -n 1 -y \
    > "harbor-jobs/$CONFIG/$CONFIG-$id-$STAMP.log" 2>&1 \
    && echo "  finished $id" || echo "  FAILED to run $id (see harbor-jobs/$CONFIG/$CONFIG-$id-$STAMP.log)"
}
mkdir -p "harbor-jobs/$CONFIG"
for id in "${INCLUDE[@]}"; do
  while (( $(jobs -rp | wc -l) >= N )); do sleep 5; done
  echo "  starting $id"
  run_one "$id" &
done
wait
echo "Done. Next: python3 scripts/collect_runs.py && python3 scripts/build_traces.py && python3 scripts/results.py"
