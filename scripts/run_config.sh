#!/usr/bin/env bash
# One command runs one configuration through Harbor on a list of task ids:
#   ./scripts/run_config.sh A|B|Best <ids-file> [concurrency]
# <ids-file>: one SWE-rebench task id per line (e.g. pallets__click-3239 or swe-rebench/pallets__click-3239);
#             blank lines and lines starting with # are ignored. HELDOUT.md works as is.
# Models come from policy/policy.yaml: A = pinned_model (strongest), B = the tier-1 model (cheapest),
# Best = the router (copperline/auto) with the engine named in the policy.
# Provider keys are read from your shell environment (e.g. ANTHROPIC_API_KEY, OPENAI_API_KEY).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CONFIG="${1:?usage: run_config.sh A|B|Best <ids-file> [concurrency]}"
IDS="${2:?ids file}"
N="${3:-2}"
DATASET="${COPPERLINE_DATASET:-swe-rebench/swe-rebench-leaderboard}"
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
while IFS= read -r line; do
  id="$(echo "$line" | sed -E 's/^[[:space:]]*[-*][[:space:]]*//; s/`//g; s/[[:space:]]+$//')"
  [[ -z "$id" || "$id" == \#* ]] && continue
  [[ "$id" =~ ^[A-Za-z0-9_.-]+(/[A-Za-z0-9_.-]+)?$ ]] || continue
  INCLUDE+=(-i "${id##*/}")
done < "$IDS"
[[ ${#INCLUDE[@]} -gt 0 ]] || { echo "no task ids found in $IDS"; exit 2; }

# Forward the provider keys the pool needs into the container (Harbor redacts them in saved configs).
KEYS=()
for k in ANTHROPIC_API_KEY OPENAI_API_KEY GEMINI_API_KEY OPENROUTER_API_KEY DEEPSEEK_API_KEY; do
  [[ -n "${!k:-}" ]] && KEYS+=(--ae "$k=${!k}")
done

( cd "$ROOT" && npm --prefix plugin run build >/dev/null )
JOB="${CONFIG}-$(date -u +%Y%m%dT%H%M%SZ)"
echo "Running $CONFIG ($MODEL, router mode $MODE) on $(( ${#INCLUDE[@]} / 2 )) tasks -> harbor-jobs/$CONFIG/$JOB"
cd "$ROOT"
PYTHONPATH="$ROOT${PYTHONPATH:+:$PYTHONPATH}" "$HARBOR" run \
  -d "$DATASET" "${INCLUDE[@]}" \
  --agent harbor_adapter.copperline_pi:CopperlinePi -m "$MODEL" --ak version=1.9.1 \
  --ae COPPERLINE_ROUTER_MODE="$MODE" \
  --ae COPPERLINE_POLICY=/opt/copperline-router/policy.yaml \
  --ae COPPERLINE_TRACE_DIR=/logs/agent/router \
  "${KEYS[@]}" "${EXTRA[@]}" \
  -o "harbor-jobs/$CONFIG" --job-name "$JOB" -n "$N" -y
echo "Done. Next: python3 scripts/collect_runs.py && python3 scripts/build_traces.py && python3 scripts/results.py"
