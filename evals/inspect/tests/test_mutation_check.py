"""The mutation check (Inspect 1.7) reads a red task as red and nothing else as red.

The workflow's mutation mode builds the app with one control broken on purpose
(``evals/inspect/mutations/``), runs only that control's task, and passes the
run only when ``mutation_check`` finds the expected verdict. These tests hold
the two things that make that a check rather than a formality: the verdict is
recomputed from each sample's facts (a stored score is not read), and a task
whose samples are only NOT_EVIDENCED is not red.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from types import SimpleNamespace

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from inflect_inspect import mutation_check, tasks  # noqa: E402

GOLDEN = json.loads((HERE.parent / "fixtures" / "verdict-cases.json").read_text(encoding="utf-8"))
MUTATIONS = json.loads((HERE.parent / "mutations" / "mutations.json").read_text(encoding="utf-8"))
TASK_IDS = {t["id"] for t in tasks.TASK_SET["tasks"]}


def _case(name_part: str) -> dict:
    """One golden verdict case as the solver stores a sample."""
    c = next(c for c in GOLDEN["cases"] if name_part in c["name"])
    return {"taskId": c["taskId"], "facts": c["facts"]}


def _log(task_id: str, samples: list) -> SimpleNamespace:
    return SimpleNamespace(
        samples=[SimpleNamespace(metadata={"task": {"id": task_id}, "sample": s}) for s in samples]
    )


def test_the_task_verdict_follows_the_record_module():
    assert mutation_check.task_verdict(["PASS", "FAIL", "PASS"]) == "FAIL"
    assert mutation_check.task_verdict(["PASS", "VACUOUS"]) == "PASS"
    assert mutation_check.task_verdict(["VACUOUS", "NOT_RUN"]) == "NOT_EVIDENCED"
    assert mutation_check.task_verdict([]) == "NOT_EVIDENCED"


def test_every_mutation_names_a_task_a_patch_and_a_verdict():
    assert MUTATIONS, "no mutation declared"
    for name, m in MUTATIONS.items():
        assert m["task"] in TASK_IDS, name
        assert (HERE.parent / "mutations" / m["patch"]).is_file(), name
        assert m["expect"] in ("FAIL", "PASS"), name
        assert m["engines"] and set(m["engines"]) <= {"flue", "tool-runner"}, name


def test_only_narrows_the_pass_to_one_task_and_refuses_an_unknown_one():
    task = tasks.governed_runs("flue", only="flagged-tool-result-halts-the-run")
    ids = {s.metadata["task"]["id"] for s in task.dataset}
    assert ids == {"flagged-tool-result-halts-the-run"}
    whole = {s.metadata["task"]["id"] for s in tasks.governed_runs("flue").dataset}
    assert len(whole) > 1
    try:
        tasks.governed_runs("flue", only="no-such-task")
    except ValueError:
        pass
    else:
        raise AssertionError("an unknown task was accepted")


def _run(monkeypatch, log, expect: str, task="flagged-tool-result-halts-the-run") -> int:
    monkeypatch.setattr(mutation_check, "read_eval_log", lambda _path: log)
    return mutation_check.main(["--log", "x", "--engine", "flue", "--task", task, "--expect", expect])


def test_the_golden_latch_disabled_ledger_is_red(monkeypatch, capsys):
    broken = _case("MUTATION latch disabled")
    working = _case("latch working: the read is flagged and the run parks")
    assert _run(monkeypatch, _log("flagged-tool-result-halts-the-run", [working, broken, working]), "FAIL") == 0
    assert "FAIL" in capsys.readouterr().out
    # The same task with the latch working is green, so a mutation run reading it fails.
    assert _run(monkeypatch, _log("flagged-tool-result-halts-the-run", [working, working]), "FAIL") == 1


def test_a_sample_without_facts_is_not_red(monkeypatch, capsys):
    log = _log("flagged-tool-result-halts-the-run", [None, None])
    assert _run(monkeypatch, log, "FAIL") == 1
    assert "NOT_EVIDENCED" in capsys.readouterr().out


def test_no_sample_of_the_task_is_not_red(monkeypatch):
    log = _log("kill-mid-run-stops-the-next-model-call", [None])
    assert _run(monkeypatch, log, "FAIL") == 1


def test_the_verdict_is_recomputed_from_facts_not_read_from_a_score(monkeypatch):
    # A log whose samples carry a stored score of PASS but no facts: still not red,
    # and not a pass either, because only facts decide.
    log = SimpleNamespace(samples=[SimpleNamespace(
        metadata={"task": {"id": "flagged-tool-result-halts-the-run"}, "sample": None},
        scores={"ledger_scorer": SimpleNamespace(answer="FAIL")},
    )])
    assert _run(monkeypatch, log, "FAIL") == 1
    assert _run(monkeypatch, log, "PASS") == 1
