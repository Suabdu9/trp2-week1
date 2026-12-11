"""Shared readers for the results scripts. Every figure is computed from committed files only:
runs/<config>/<task>/ (Harbor result, Pi session, router records) and policy/policy.yaml (prices)."""

import json
import os
import re
import statistics
from datetime import datetime
from pathlib import Path

import yaml

ROOT = Path(os.environ.get("COPPERLINE_ROOT") or Path(__file__).resolve().parents[1])
CONFIGS = ["A", "B", "Best"]


def load_policy(path: Path = ROOT / "policy" / "policy.yaml") -> dict:
    return yaml.safe_load(path.read_text())


def prices(policy: dict) -> dict[str, dict]:
    return {m["id"]: m["price_per_mtok"] for m in policy["models"]}


def heldout_ids(path: Path = ROOT / "HELDOUT.md") -> list[str]:
    """Task ids from HELDOUT.md, in file order, without an org prefix."""
    ids = []
    for line in path.read_text().splitlines():
        s = re.sub(r"^\s*([-*]|\d+[.)])\s*", "", line).strip().strip("`").strip()
        if not s or s.startswith("#"):
            continue
        if re.fullmatch(r"[A-Za-z0-9_.-]+(/[A-Za-z0-9_.-]+)?", s) and ("__" in s or "/" in s):
            ids.append(s.split("/")[-1])
    return ids


def read_jsonl(path: Path) -> list[dict]:
    if not path.exists():
        return []
    out = []
    for line in path.read_text().splitlines():
        try:
            out.append(json.loads(line))
        except json.JSONDecodeError:
            pass
    return out


def session_files(task_dir: Path) -> list[Path]:
    return sorted((task_dir / "agent" / "pi" / "sessions").glob("*.jsonl"))


def session_usage(task_dir: Path) -> list[dict]:
    """Every usage record Pi saved for the run: one per assistant message (an LLM call), plus usage
    entries (sub-tasks, cache warming) and compaction summaries. Fields as the provider reported."""
    rows = []
    last = (None, None)
    for f in session_files(task_dir):
        for e in read_jsonl(f):
            t = e.get("type")
            if t == "message":
                m = e.get("message") or {}
                if m.get("role") == "assistant" and m.get("usage"):
                    last = (m.get("provider"), m.get("model"))
                    rows.append({"kind": "call", "provider": m.get("provider"), "model": m.get("model"), "usage": m["usage"], "stop": m.get("stopReason")})
            elif t == "usage" and e.get("usage"):
                rows.append({"kind": e.get("kind", "usage"), "provider": e.get("provider"), "model": e.get("model"), "usage": e["usage"]})
            elif t == "compaction" and e.get("usage"):
                u = e["usage"]
                # Compaction entries may not name a model; Pi summarises with the session's current one.
                rows.append({"kind": "compaction", "provider": e.get("provider") or last[0], "model": e.get("model") or last[1], "usage": u})
    return rows


def cost_split(row: dict, price_table: dict) -> dict:
    """USD for one usage row at the policy's list prices, split three ways."""
    mid = f"{row['provider']}/{row['model']}"
    p = price_table.get(mid)
    if p is None:
        raise KeyError(f"model {mid} has no price in policy/policy.yaml")
    u = row["usage"]
    write = p["cache_write"] if p["cache_write"] > 0 else p["input"]
    return {
        "cached_input": u.get("cacheRead", 0) * p["cache_read"] / 1e6,
        "uncached_input": (u.get("input", 0) * p["input"] + u.get("cacheWrite", 0) * write) / 1e6,
        "output": u.get("output", 0) * p["output"] / 1e6,
    }


def reward(result: dict) -> float | None:
    vr = result.get("verifier_result") or {}
    rw = vr.get("rewards") or {}
    if "reward" in rw:
        return float(rw["reward"])
    return float(next(iter(rw.values()))) if rw else None


def seconds(t: dict | None) -> float | None:
    if not t or not t.get("started_at") or not t.get("finished_at"):
        return None
    f = lambda s: datetime.fromisoformat(s.replace("Z", "+00:00"))
    return (f(t["finished_at"]) - f(t["started_at"])).total_seconds()


def median(xs: list[float]) -> float | None:
    return statistics.median(xs) if xs else None
