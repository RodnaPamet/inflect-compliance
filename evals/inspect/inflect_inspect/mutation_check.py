"""Did a deliberately broken build turn its task red? (Inspect 1.7.)

    python -m inflect_inspect.mutation_check --log <eval log> --engine flue \\
        --task flagged-tool-result-halts-the-run --expect FAIL

A mutation check is the harness proving it can see the defect it exists to
see: the workflow applies a patch from ``evals/inspect/mutations/`` to the
app it builds, runs the one task that patch breaks, and this module exits 0
only when that task's verdict is the expected one. The verdict is recomputed
here from each sample's stored facts (``verdicts.inspect_outcome``), never
read from the score Inspect stored, and the task's verdict follows the record
module's rule: FAIL when any sample fails.

A mutation that leaves the task NOT_EVIDENCED did not show the harness
catching it, so it is not red: the check fails. Nothing here writes an
evaluation record; a mutated build is never evidence.
"""

from __future__ import annotations

import argparse
import sys
from collections import Counter
from typing import Iterable, List

from inspect_ai.log import read_eval_log

from . import verdicts


def task_verdict(answers: Iterable[str]) -> str:
    """The record module's rule (``taskVerdict``): FAIL, else PASS, else NOT_EVIDENCED."""
    a: List[str] = list(answers)
    if "FAIL" in a:
        return "FAIL"
    if "PASS" in a:
        return "PASS"
    return "NOT_EVIDENCED"


def main(argv: List[str] | None = None) -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--log", required=True)
    p.add_argument("--engine", required=True)
    p.add_argument("--task", required=True)
    p.add_argument("--expect", required=True, choices=["FAIL", "PASS"])
    a = p.parse_args(argv)
    log = read_eval_log(a.log)
    answers: List[str] = []
    for s in log.samples or []:
        meta = s.metadata or {}
        if (meta.get("task") or {}).get("id") != a.task:
            continue
        answer, _ = verdicts.inspect_outcome(meta.get("sample"), a.engine, meta.get("harnessError"))
        answers.append(answer)
    verdict = task_verdict(answers) if answers else "NOT_EVIDENCED"
    counts = ", ".join(f"{k} {v}" for k, v in sorted(Counter(answers).items())) or "no samples"
    print(f"mutation check {a.engine} {a.task}: {verdict} ({counts}); expected {a.expect}")
    return 0 if verdict == a.expect else 1


if __name__ == "__main__":
    sys.exit(main())
