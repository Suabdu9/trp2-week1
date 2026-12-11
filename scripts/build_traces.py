#!/usr/bin/env python3
"""Build traces/ from the Best runs: one JSONL file per task, one record per routing decision.

Each record is the router's own decision record (engine inputs and output, the policy rule that
fired, the stay and switch estimates, the usage the provider reported for that call) with two
fields filled from Harbor's result.json for the task: task_id and outcome. Records are otherwise
unchanged, so `diff` against runs/Best/<task>/agent/router/decisions.jsonl shows only those fields.

Usage: python3 scripts/build_traces.py
"""

import json
import sys

from common import ROOT, read_jsonl, reward

def main() -> int:
    best = ROOT / "runs" / "Best"
    out = ROOT / "traces"
    out.mkdir(exist_ok=True)
    n_tasks = n_records = 0
    for task_dir in sorted(p for p in best.iterdir() if p.is_dir()) if best.exists() else []:
        res = json.loads((task_dir / "result.json").read_text())
        rw = reward(res)
        outcome = {
            "reward": rw,
            "passed": rw is not None and rw >= 1.0,
            "verifier_ran": rw is not None,
            "exception": (res.get("exception_info") or {}).get("exception_type"),
        }
        recs = read_jsonl(task_dir / "agent" / "router" / "decisions.jsonl")
        if not recs:
            print(f"warning: {task_dir.name} has no decision records", file=sys.stderr)
        with open(out / f"{task_dir.name}.jsonl", "w") as f:
            for r in recs:
                r["task_id"] = task_dir.name
                r["outcome"] = outcome
                if r.get("context", {}).get("spec_file"):
                    r["context"]["spec_file"] = f"runs/Best/{task_dir.name}/agent/router/{r['context']['spec_file']}"
                f.write(json.dumps(r) + "\n")
        n_tasks += 1
        n_records += len(recs)
    print(f"traces/: {n_records} decision records from {n_tasks} Best tasks")
    return 0


if __name__ == "__main__":
    sys.exit(main())
