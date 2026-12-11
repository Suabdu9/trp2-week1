#!/usr/bin/env python3
"""Write RESULTS.md and results.json from HELDOUT.md and runs/ only.

For each configuration (A, B, Best) and each held-out id it reads runs/<config>/<id>/:
  result.json                      -> passed (verifier reward >= 1), wall-clock of the agent run
  agent/pi/sessions/*.jsonl        -> token usage the provider reported, per LLM call and per
                                      usage entry (sub-tasks, cache warming, compaction)
  agent/router/calls.jsonl         -> latency per LLM call (A, B: observe mode)
  agent/router/decisions.jsonl     -> latency per LLM call (Best)
Prices: policy/policy.yaml (USD per million tokens, from the providers' price pages).
A held-out id with no run is reported as missing, never skipped.

Usage: python3 scripts/results.py [--paid-note "text"]
"""

import argparse
import json
import sys

from common import CONFIGS, ROOT, cost_split, heldout_ids, load_policy, median, prices, read_jsonl, reward, seconds, session_usage


def per_task(config: str, task: str, price_table: dict) -> dict:
    d = ROOT / "runs" / config / task
    if not (d / "result.json").exists():
        return {"task": task, "status": "missing"}
    res = json.loads((d / "result.json").read_text())
    rw = reward(res)
    rows = session_usage(d)
    split = {"cached_input": 0.0, "uncached_input": 0.0, "output": 0.0}
    tok = {"input": 0, "cacheRead": 0, "cacheWrite": 0, "output": 0}
    for r in rows:
        for k, v in cost_split(r, price_table).items():
            split[k] += v
        for k in tok:
            tok[k] += int(r["usage"].get(k, 0) or 0)
    calls = [r for r in rows if r["kind"] == "call"]
    models = [f"{r['provider']}/{r['model']}" for r in calls]
    switches = sum(1 for a, b in zip(models, models[1:]) if a != b)
    rec = "decisions.jsonl" if config == "Best" else "calls.jsonl"
    lat = [r["latency_ms"] / 1000 for r in read_jsonl(d / "agent" / "router" / rec) if r.get("level") == "call" and r.get("latency_ms") is not None]
    prompt = tok["input"] + tok["cacheRead"] + tok["cacheWrite"]
    return {
        "task": task,
        "status": "ran",
        "reward": rw,
        "passed": rw is not None and rw >= 1.0,
        "exception": (res.get("exception_info") or {}).get("exception_type"),
        "llm_calls": len(calls),
        "usage_rows": len(rows),
        "tokens": tok,
        "cost_usd": {k: round(v, 6) for k, v in split.items()},
        "cost_total_usd": round(sum(split.values()), 6),
        "cache_hit_rate": (tok["cacheRead"] / prompt) if prompt else None,
        "latencies_s": lat,
        "wall_clock_s": seconds(res.get("agent_execution")),
        "switches": switches,
        "models_used": sorted(set(models)),
        "router_loaded": (d / "agent" / "router" / "events.jsonl").exists(),
    }


def summarise(config: str, tasks: list[dict], n: int) -> dict:
    ran = [t for t in tasks if t["status"] == "ran"]
    passed = [t for t in ran if t["passed"]]
    tot = {k: sum(t["cost_usd"][k] for t in ran) for k in ("cached_input", "uncached_input", "output")}
    total = sum(tot.values())
    tok = {k: sum(t["tokens"][k] for t in ran) for k in ("input", "cacheRead", "cacheWrite", "output")}
    prompt = tok["input"] + tok["cacheRead"] + tok["cacheWrite"]
    lat = [x for t in ran for x in t["latencies_s"]]
    wall = [t["wall_clock_s"] for t in ran if t["wall_clock_s"] is not None]
    per_passed = (lambda v: v / len(passed)) if passed else (lambda v: None)
    return {
        "config": config,
        "heldout": n,
        "ran": len(ran),
        "missing": [t["task"] for t in tasks if t["status"] != "ran"],
        "passed": len(passed),
        "total_cost_usd": round(total, 6),
        "cost_per_passed_usd": {k: (round(per_passed(v), 6) if passed else None) for k, v in {**tot, "total": total}.items()},
        "cache_hit_rate": (tok["cacheRead"] / prompt) if prompt else None,
        "median_latency_per_call_s": median(lat),
        "llm_calls": sum(t["llm_calls"] for t in ran),
        "median_wall_clock_per_task_s": median(wall),
        "mean_wall_clock_per_task_s": (sum(wall) / len(wall)) if wall else None,
        "switches": sum(t["switches"] for t in ran),
        "tokens": tok,
    }


def fmt(x, kind):
    if x is None:
        return "n/a"
    if kind == "usd":
        return f"${x:.4f}"
    if kind == "pct":
        return f"{100 * x:.1f}%"
    if kind == "s":
        return f"{x:.2f} s"
    if kind == "min":
        return f"{x / 60:.1f} min"
    return str(x)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--paid-note", default="")
    a = ap.parse_args()
    ids = heldout_ids()
    if not ids:
        print("HELDOUT.md has no task ids", file=sys.stderr)
        return 1
    policy = load_policy()
    pt = prices(policy)
    data = {c: [per_task(c, t, pt) for t in ids] for c in CONFIGS}
    summ = {c: summarise(c, data[c], len(ids)) for c in CONFIGS}

    L = []
    L.append("# Results\n")
    L.append(f"Configurations A, B and Best on the {len(ids)} held-out SWE-rebench tasks in `HELDOUT.md`, and nothing else. "
             "Every figure below is computed by `scripts/results.py` from the files in `runs/` and the prices in `policy/policy.yaml`; "
             "rerun it to reproduce this file.\n")
    L.append(f"- **A**: Pi pinned to `{policy['pinned_model']}` at default effort.")
    cheap = sorted(policy["models"], key=lambda m: m["tier"])[0]["id"]
    L.append(f"- **B**: Pi pinned to `{cheap}`.")
    L.append(f"- **Best**: Pi with the Copperline router, engine `{policy['engine']}`, policy {policy['policy_version']}.\n")
    if a.paid_note:
        L.append(f"Prices paid: {a.paid_note}\n")
    hdr = "| Figure | A | B | Best |"
    L.append(hdr)
    L.append("|---|---|---|---|")
    row = lambda name, f: L.append(f"| {name} | " + " | ".join(f(summ[c]) for c in CONFIGS) + " |")
    row("Tasks passed", lambda s: f"{s['passed']} / {s['heldout']}" + (f" ({len(s['missing'])} missing)" if s["missing"] else ""))
    row("Cost per passed task (total)", lambda s: fmt(s["cost_per_passed_usd"]["total"], "usd"))
    row("  cached input", lambda s: fmt(s["cost_per_passed_usd"]["cached_input"], "usd"))
    row("  uncached input (incl. cache writes)", lambda s: fmt(s["cost_per_passed_usd"]["uncached_input"], "usd"))
    row("  output", lambda s: fmt(s["cost_per_passed_usd"]["output"], "usd"))
    row("Total cost, all tasks", lambda s: fmt(s["total_cost_usd"], "usd"))
    row("Cache hit rate", lambda s: fmt(s["cache_hit_rate"], "pct"))
    row("Median latency per LLM call", lambda s: fmt(s["median_latency_per_call_s"], "s"))
    row("Median wall-clock per task", lambda s: fmt(s["median_wall_clock_per_task_s"], "min"))
    row("Mean wall-clock per task", lambda s: fmt(s["mean_wall_clock_per_task_s"], "min"))
    row("LLM calls", lambda s: str(s["llm_calls"]))
    row("Model switches", lambda s: str(s["switches"]))
    L.append("")

    # Where Best did worse than A, stated plainly.
    a_, b_ = {t["task"]: t for t in data["A"]}, {t["task"]: t for t in data["Best"]}
    worse = [t for t in ids if a_[t].get("passed") and b_[t].get("status") == "ran" and not b_[t].get("passed")]
    better = [t for t in ids if b_[t].get("passed") and a_[t].get("status") == "ran" and not a_[t].get("passed")]
    L.append("## Where Best did worse than A\n")
    sa, sb = summ["A"], summ["Best"]
    lines = []
    if sb["passed"] < sa["passed"]:
        lines.append(f"- Best passed {sb['passed']} tasks, A passed {sa['passed']}.")
    for t in worse:
        lines.append(f"- `{t}`: A passed, Best failed.")
    for k, lab, kind in [("median_latency_per_call_s", "median latency per LLM call", "s"), ("median_wall_clock_per_task_s", "median wall-clock per task", "min")]:
        if sa[k] is not None and sb[k] is not None and sb[k] > sa[k]:
            lines.append(f"- Best was slower on {lab}: {fmt(sb[k], kind)} vs {fmt(sa[k], kind)}.")
    ca, cb = sa["cost_per_passed_usd"]["total"], sb["cost_per_passed_usd"]["total"]
    if ca is not None and cb is not None and cb > ca:
        lines.append(f"- Best cost more per passed task: {fmt(cb, 'usd')} vs {fmt(ca, 'usd')}.")
    L += lines or ["- On these figures, Best did not do worse than A. (This is generated from the table above; see the per-task rows below.)"]
    if better:
        L.append("\nTasks Best passed and A failed: " + ", ".join(f"`{t}`" for t in better) + ".")
    L.append("")

    L.append("## Per task\n")
    L.append("| Task | A | B | Best | Best switches | Best models |")
    L.append("|---|---|---|---|---|---|")
    for t in ids:
        cell = lambda c: ("missing" if data[c][ids.index(t)]["status"] != "ran" else
                          f"{'pass' if data[c][ids.index(t)]['passed'] else 'fail'}, {fmt(data[c][ids.index(t)]['cost_total_usd'], 'usd')}")
        bt = data["Best"][ids.index(t)]
        L.append(f"| `{t}` | {cell('A')} | {cell('B')} | {cell('Best')} | {bt.get('switches', 'n/a')} | {', '.join(bt.get('models_used', [])) or 'n/a'} |")
    L.append("")
    L.append("## How each figure is computed\n")
    L.append("- **Tasks passed**: trials whose verifier reward in `result.json` is 1. A trial that errored before the verifier ran counts as not passed.")
    L.append("- **Cost**: for every usage record in the task's Pi session (each assistant message, plus `usage` entries for sub-tasks and cache warming, plus compaction summaries), tokens × the model's price in `policy/policy.yaml`: `cacheRead × cache_read` is cached input; `input × input + cacheWrite × cache_write` is uncached input (a provider with no cache-write price bills writes at the input price); `output × output` is output. **Cost per passed task** is the configuration's total cost over all held-out tasks, passed or not, divided by the number passed.")
    L.append("- **Cache hit rate**: `cacheRead / (input + cacheRead + cacheWrite)` summed over all usage records.")
    L.append("- **Median latency per LLM call**: the router's record of each call, from Pi's `turn_start` to the assistant `message_end` (A and B load the router in observe mode, which records but changes nothing).")
    L.append("- **Wall-clock per task**: Harbor's `agent_execution` start to finish in `result.json`.")
    L.append("- **Model switches**: changes of model between consecutive LLM calls in the Pi session.")
    (ROOT / "RESULTS.md").write_text("\n".join(L) + "\n")
    (ROOT / "results.json").write_text(json.dumps({"summary": summ, "tasks": data}, indent=2) + "\n")
    missing = {c: summ[c]["missing"] for c in CONFIGS if summ[c]["missing"]}
    print("RESULTS.md written." + (f" MISSING RUNS: {missing}" if missing else " Every held-out id has a run for A, B and Best."))
    return 0


if __name__ == "__main__":
    sys.exit(main())
