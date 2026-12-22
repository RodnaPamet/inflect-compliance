"""The distractor pass's judge: what counts as noise, what is not assessed, and what the stage refuses."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

import pytest

from inflect_rag import noise
from inflect_rag.answers import AnswerContractError
from inflect_rag.meter import BudgetExhausted, MeterState
from inflect_rag.noise import NoiseJudge, with_pass

from .conftest import FIXTURES, FakeLLM, by_text

POLICY = "A password reset is required after a set number of failed attempts."
WIFI = "A guest device is paused for fifteen minutes after five wrong voucher codes."
QUESTION = "How are systems protected against brute-force logins?"


def score(answer: str, contexts: list[str], *, llm: Any = None, exhausted: bool = False) -> tuple[float | None, list[dict[str, str]]]:
    return asyncio.run(NoiseJudge(llm or FakeLLM(by_text), lambda: exhausted).score(QUESTION, answer, contexts, POLICY))


def test_a_statement_taken_from_a_distractor_counts_and_a_grounded_one_does_not() -> None:
    assert score(POLICY, [POLICY, WIFI])[0] == 0.0
    assert score(f"{POLICY} {WIFI}", [POLICY, WIFI])[0] == 0.5
    assert score(WIFI, [POLICY, WIFI])[0] == 1.0


def test_an_invention_no_passage_holds_is_not_noise() -> None:
    # Faithfulness counts it; this metric is about being led by a passage.
    assert score(f"{POLICY} Logins need a fingerprint.", [POLICY, WIFI])[0] == 0.0


def test_what_it_asks_the_judge_is_two_calls_a_passage_and_three_more() -> None:
    # evals/rag/budget.json plans the pass from this count.
    llm = FakeLLM(by_text)
    score(POLICY, [POLICY, WIFI, "x."], llm=llm)
    assert len(llm.calls) == 2 * 3 + 3


def test_no_passage_is_not_assessed_and_says_why() -> None:
    value, outputs = score(POLICY, [])
    assert value is None
    assert [o["metric"] for o in outputs] == ["noiseSensitivity"] and "not assessed: ValueError" in outputs[0]["output"]


def test_a_refused_call_stops_the_pass_rather_than_scoring_none() -> None:
    class Refusing(FakeLLM):
        async def agenerate(self, prompt, response_model):  # type: ignore[override]
            raise RuntimeError("402 budget_exhausted")

    with pytest.raises(BudgetExhausted):
        score(POLICY, [POLICY], llm=Refusing(), exhausted=True)


def test_a_record_takes_one_pass() -> None:
    pass_ = {"distractorsHash": "sha256:" + "0" * 64, "caseIds": ["a"]}
    once = with_pass({"spendUsd": 1, "cases": []}, pass_=pass_, status="COMPLETE", cases=[], spend_usd=2)
    with pytest.raises(ValueError, match="already carries"):
        with_pass(once, pass_=pass_, status="COMPLETE", cases=[], spend_usd=3)


class FakeMeter:
    """The proxy's state, with no proxy."""

    spent = 9.0
    price_table = ""

    def __init__(self, _: str):
        pass

    def state(self) -> MeterState:
        return MeterState("ragas", ("claude-haiku-4-5", "claude-sonnet-5-5"), 10.0, self.price_table, self.spent, "COMPLETE", 0)

    def exhausted(self) -> bool:
        return False


def run_stage(tmp: Path, monkeypatch: pytest.MonkeyPatch, *, spent: float = 9.0, **answers: Any) -> int:
    record = json.loads((FIXTURES / "mini-record.golden.json").read_text())
    pass_ = json.loads((FIXTURES / "mini-manifest.json").read_text())["distractorPass"]
    monkeypatch.setattr(noise, "Meter", FakeMeter)
    monkeypatch.setattr(FakeMeter, "spent", spent)
    monkeypatch.setattr(FakeMeter, "price_table", record["judgeRevision"]["priceTableHash"])
    file = {
        "contract": "rag-answers@1",
        "setHash": pass_["distractorsHash"],
        "retrieverRevision": record["retrieverRevision"],
        "answerModel": record["answerRevision"],
        "status": "BUDGET_EXHAUSTED",
        "answers": [],
        "unanswered": pass_["caseIds"],
        **answers,
    }
    (tmp / "a.json").write_text(json.dumps(file))
    (tmp / "r.json").write_text(json.dumps(record))
    args = ["--set", str(FIXTURES / "mini-set.json"), "--manifest", str(FIXTURES / "mini-manifest.json"), "--proxy", "http://127.0.0.1:9"]
    return asyncio.run(noise.main_async([*args, "--record", str(tmp / "r.json"), "--answers", str(tmp / "a.json"), "--out", str(tmp / "o.json")], judge_llm=FakeLLM(by_text)))


def test_the_sets_own_answers_are_not_the_passs(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    with pytest.raises(AnswerContractError, match="another set"):
        run_stage(tmp_path, monkeypatch, setHash=json.loads((FIXTURES / "mini-retrieval.json").read_text())["setHash"])


def test_another_models_answers_are_refused(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    assert run_stage(tmp_path, monkeypatch, answerModel={"provider": "anthropic", "model": "another"}) == 1
    assert not (tmp_path / "o.json").exists()


def test_a_meter_restarted_since_the_record_is_refused(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # A new proxy process starts at zero: the total it would state is not the run's.
    assert run_stage(tmp_path, monkeypatch, spent=0.0) == 1
    assert run_stage(tmp_path, monkeypatch) == 0
