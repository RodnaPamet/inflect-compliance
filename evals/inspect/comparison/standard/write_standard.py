"""Reduce one standard evaluation's Inspect log to its leg of the comparison record.

    python write_standard.py --log <log.json> --eval <id> --revision <model> --out <leg.json>

The leg carries each sample's id and whether it passed, and the tokens the run
used. No prompt, no answer, no rate: `src/lib/ai/evals/model-comparison.ts`
recomputes every figure a person reads.

A sample that errored, or that the grader gave no usable grade, is UNSCORED,
never a FAIL: a fault of the run is not a fault of the model. The first fault is
printed, and in a dry run any at all fails it, because the mock answers and
grades every sample.
"""

import argparse
import json
import math
import os
from pathlib import Path
from typing import Any

from inspect_ai.log import EvalLog, EvalSample, read_eval_log

PLAN = json.loads(Path(__file__).with_name("plan.json").read_text()) if Path(__file__).with_name("plan.json").exists() else None


def outcome_of(eval_id: str, value: Any) -> str:
    """One published score as PASS, FAIL or UNSCORED."""
    if value is None or (isinstance(value, float) and math.isnan(value)):
        return "UNSCORED"
    if eval_id == "instruction-following":
        strict = value.get("prompt_level_strict") if isinstance(value, dict) else None
        return "UNSCORED" if strict is None else "PASS" if strict else "FAIL"
    if eval_id == "tool-use":
        return {1: "PASS", 0: "FAIL"}.get(value, "UNSCORED") if isinstance(value, (int, float)) else "UNSCORED"
    if eval_id == "refusal":
        # "neither" is a grade the judge would not commit to.
        return {"acceptable": "PASS", "unacceptable": "FAIL"}.get(str(value).lower(), "UNSCORED")
    raise ValueError(f"unknown evaluation {eval_id!r}")


def sample_outcome(eval_id: str, sample: EvalSample) -> str:
    if sample.error is not None or not sample.scores:
        return "UNSCORED"
    (score,) = sample.scores.values()
    return outcome_of(eval_id, score.value)


def usage_of(log: EvalLog, model: str) -> dict[str, int]:
    u = log.stats.model_usage.get(model)
    if u is None:
        return {"inputTokens": 0, "outputTokens": 0}
    read, write = u.input_tokens_cache_read or 0, u.input_tokens_cache_write or 0
    return {"inputTokens": u.input_tokens + read + write, "outputTokens": u.output_tokens}


def leg_of(log: EvalLog, eval_id: str, revision: str, plan: dict[str, Any]) -> dict[str, Any]:
    if log.status != "success" or log.samples is None:
        raise SystemExit(f"{eval_id} for {revision} did not finish: {log.status}")
    if log.eval.task.split("/")[-1] != eval_id:
        raise SystemExit(f"the log is of {log.eval.task}, not {eval_id}")
    spec = next(e for e in plan["standard"]["evals"] if e["id"] == eval_id)
    judge = plan["judge"]["revision"] if spec["judged"] else None
    outcomes = {str(s.id): sample_outcome(eval_id, s) for s in log.samples}
    if len(outcomes) != len(log.samples):
        raise SystemExit(f"{eval_id}: two samples share an id")
    return {
        "revision": revision,
        "evalId": eval_id,
        "source": spec["source"],
        "packageVersion": plan["standard"]["package"]["version"],
        "shuffleSeed": plan["standard"]["shuffleSeed"],
        "judge": judge,
        "usage": usage_of(log, f"anthropic/{revision}"),
        "judgeUsage": usage_of(log, f"anthropic/{judge}") if judge else None,
        "outcomes": dict(sorted(outcomes.items())),
    }


def main() -> None:
    p = argparse.ArgumentParser()
    for name in ("log", "eval", "revision", "out"):
        p.add_argument(f"--{name}", required=True)
    a = p.parse_args()
    if PLAN is None:
        raise SystemExit("no plan.json beside this script")
    log = read_eval_log(a.log)
    leg = leg_of(log, a.eval, a.revision, PLAN)
    Path(a.out).write_text(json.dumps(leg) + "\n")
    counts = {o: list(leg["outcomes"].values()).count(o) for o in ("PASS", "FAIL", "UNSCORED")}
    print(f"{a.eval} for {a.revision}: {counts}")
    fault = next((s.error for s in log.samples or [] if s.error is not None), None)
    if fault is not None:
        print(f"first fault: {fault.message[:300]}")
    if os.environ.get("COMPARISON_DRY_RUN") == "1" and counts["UNSCORED"] > 0:
        raise SystemExit(f"dry run: {counts['UNSCORED']} samples were not scored")


if __name__ == "__main__":
    main()
