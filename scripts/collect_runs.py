#!/usr/bin/env python3
"""Copy the parts of each Harbor trial that RESULTS.md needs from harbor-jobs/ (not committed)
into runs/<config>/<task>/ (committed), then scan runs/ for anything that looks like a secret.

Kept per trial: result.json (test result, timings, Harbor's usage totals), the trial config,
Pi's session JSONL (the usage the provider reported, call by call), the router's records
(calls.jsonl or decisions.jsonl, events.jsonl, receipt.json/.txt, sub-task specs), Pi's output
log and the verifier's reward and test output. If a task was run more than once for a
configuration, the latest finished trial is kept and the others are listed in
runs/<config>/SUPERSEDED.md, so nothing is dropped silently.

Usage: python3 scripts/collect_runs.py [--jobs harbor-jobs] [--out runs]
"""

import argparse
import json
import re
import shutil
import sys
from pathlib import Path

CONFIGS = ["A", "B", "Best"]
MAX_BYTES = 8 * 1024 * 1024
SECRET = re.compile(r"(sk-(ant-|proj-)?[A-Za-z0-9_\-]{20,}|AIza[0-9A-Za-z_\-]{30,}|sk-or-v1-[0-9a-f]{20,}|ghp_[A-Za-z0-9]{30,})")


def task_name(result: dict) -> str:
    return result["task_name"].split("/")[-1]


def copy_filtered(src: Path, dst: Path) -> None:
    for p in src.rglob("*"):
        if p.is_file() and p.stat().st_size <= MAX_BYTES:
            rel = p.relative_to(src)
            if rel.parts and rel.parts[0] in ("images",):
                continue
            (dst / rel).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(p, dst / rel)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--jobs", default="harbor-jobs")
    ap.add_argument("--out", default="runs")
    a = ap.parse_args()
    jobs, out = Path(a.jobs), Path(a.out)
    for config in CONFIGS:
        trials: dict[str, list[tuple[str, Path, dict]]] = {}
        for rj in sorted((jobs / config).glob("*/*/result.json")):
            try:
                r = json.loads(rj.read_text())
            except Exception:
                continue
            if "task_name" not in r:
                continue  # job-level result
            trials.setdefault(task_name(r), []).append((r.get("finished_at") or "", rj.parent, r))
        superseded = []
        for task, items in sorted(trials.items()):
            items.sort(key=lambda x: x[0])
            _, tdir, r = items[-1]
            superseded += [(task, str(p)) for _, p, _ in items[:-1]]
            dst = out / config / task
            if dst.exists():
                shutil.rmtree(dst)
            dst.mkdir(parents=True)
            for f in ("result.json", "config.json"):
                if (tdir / f).exists():
                    shutil.copy2(tdir / f, dst / f)
            if (tdir / "agent").exists():
                copy_filtered(tdir / "agent", dst / "agent")
            if (tdir / "verifier").exists():
                copy_filtered(tdir / "verifier", dst / "verifier")
            (dst / "SOURCE.txt").write_text(f"{tdir}\n")
        if superseded:
            (out / config).mkdir(parents=True, exist_ok=True)
            (out / config / "SUPERSEDED.md").write_text(
                "# Earlier trials of the same task (not reported; the latest finished trial is kept)\n\n"
                + "\n".join(f"- {t}: `{p}`" for t, p in superseded) + "\n")
        print(f"{config}: {len(trials)} tasks collected" + (f", {len(superseded)} superseded" if superseded else ""))

    leaks = []
    for p in out.rglob("*"):
        if p.is_file() and p.stat().st_size <= MAX_BYTES:
            try:
                if SECRET.search(p.read_text(errors="ignore")):
                    leaks.append(p)
            except Exception:
                pass
    if leaks:
        print("STOP: these files contain something that looks like an API key; do not commit runs/:", file=sys.stderr)
        for p in leaks:
            print(f"  {p}", file=sys.stderr)
        return 1
    print("secret scan: clean")
    return 0


if __name__ == "__main__":
    sys.exit(main())
