"""The DISTRACTOR PASS: noise sensitivity, added to a record the judge already wrote (Ragas 3.1).

    python -m inflect_rag.noise --set seed-policies.json --manifest corpus.json \\
        --record record.json --answers distractor-answers.json \\
        --proxy http://127.0.0.1:8787 --out record-with-pass.json

The answer stage asked a few of the set's task questions again (`--pass distractors`)
in a tenant that also holds documents written to mislead them. This scores each of
those answers with Ragas's noise sensitivity and writes the record again with one
member more, `distractorPass`, and the run's spend read again from the meter.
Nothing else in the record moves: its cases, figures and floors are about a corpus
with no distractor in it.

The metric is Ragas's `irrelevant` mode: the share of the answer's statements that
the ground truth does not support and that rest only on passages unrelated to it.
LOWER is better, and it is rarely 0 for a good answer, because a true sentence the
reference leaves out counts too. So the value is recorded and held against no floor
until runs have shown what it is.

A stage of its own, over a copy, so that a failure here costs the pass and never the
record: the workflow replaces the record only with an output its own schema accepts.
Exit 0 when the output was written, also when the budget stopped the pass (it then
says BUDGET_EXHAUSTED and which cases it asked); 1 for anything else.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
from typing import Any, Callable, Sequence

from .answers import FileAnswerTarget
from .judge import JUDGE_MODEL, Scorer, _clip, anthropic_judge_llm
from .meter import BudgetExhausted, Meter
from .record import chunk_refs
from .run import JOB, RevisionMismatch, _load

METRIC = "noiseSensitivity"
MODE = "irrelevant"


class NoiseJudge(Scorer):
    """Scores one answer given with distractors in the corpus."""

    def __init__(self, llm: Any, exhausted: Callable[[], bool]):
        from ragas.metrics.collections import NoiseSensitivity  # imported late, as the judge's metrics are

        super().__init__(llm, exhausted)
        self.noise = NoiseSensitivity(llm=self.llm, mode=MODE)

    async def score(self, question: str, answer: str, contexts: Sequence[str], reference: str) -> tuple[float | None, list[dict[str, str]]]:
        """The raw value (None where Ragas computed none, and why) and the judge's raw outputs."""
        start = len(self.llm.outputs)
        errors: list[tuple[str, str]] = []
        value = await self._metric(
            METRIC,
            lambda: self.noise.ascore(user_input=question, response=answer, reference=reference, retrieved_contexts=list(contexts)),
            errors,
        )
        texts = [text for _, text in self.llm.outputs[start:]] + [text for _, text in errors]
        return value, [{"metric": METRIC, "output": _clip(json.dumps(texts, ensure_ascii=False))}] if texts else []


async def score_pass(
    *, set_: dict, pass_: dict, revision: dict, target: FileAnswerTarget, judge: NoiseJudge, meter: Meter
) -> tuple[list[dict], bool]:
    """Every asked case in order; the scored cases and whether the budget stopped the pass."""
    by_id = {c["id"]: c for c in set_["cases"]}
    cases: list[dict] = []
    for case_id in pass_["caseIds"]:
        c = by_id[case_id]
        if meter.exhausted():
            return cases, True
        try:
            ans = target.answer(c["id"], c["question"])
            if ans.embedding_model != revision["embeddingModel"] or ans.k != revision["k"]:
                raise RevisionMismatch(f"{case_id} was retrieved with {ans.embedding_model} at k {ans.k}, not the record's revision")
            refs = chunk_refs(ans.retrieved, pass_["tenant"]["sources"])
            value, outputs = await judge.score(c["question"], ans.answer, [r.text for r in ans.retrieved], c["groundTruth"]["answer"])
        except BudgetExhausted:
            return cases, True
        cases.append({"caseId": case_id, "answer": ans.answer, "retrieved": refs, METRIC: value, "judgeOutputs": outputs})
    return cases, False


def with_pass(record: dict, *, pass_: dict, status: str, cases: list[dict], spend_usd: float) -> dict:
    """The record with the pass added and the spend read again; every other member as it was."""
    if "distractorPass" in record:
        raise ValueError("the record already carries a distractor pass")
    out = {k: v for k, v in record.items() if k != "cases"}
    out["spendUsd"] = round(float(spend_usd), 6)
    out["distractorPass"] = {
        "distractorsHash": pass_["distractorsHash"],
        "mode": MODE,
        "status": status,
        "asked": list(pass_["caseIds"]),
        "cases": cases,
    }
    out["cases"] = record["cases"]
    return out


async def main_async(argv: list[str] | None = None, *, judge_llm: Any = None) -> int:
    p = argparse.ArgumentParser(prog="inflect_rag.noise")
    p.add_argument("--set", required=True)
    p.add_argument("--manifest", required=True)
    p.add_argument("--record", required=True)
    p.add_argument("--answers", required=True, help="the answer stage's file for the pass (rag-answers@1)")
    p.add_argument("--proxy", required=True)
    p.add_argument("--out", required=True)
    a = p.parse_args(argv)

    record = _load(a.record)
    pass_ = _load(a.manifest).get("distractorPass")
    if not pass_:
        print("rag-eval: the corpus was built without distractor documents", file=sys.stderr)
        return 1
    # Read before anything is spent. The file's `setHash` is the DISTRACTORS' hash, so the
    # set's own answers file is refused here, and this one is refused by the judge stage.
    target = FileAnswerTarget(a.answers, set_hash=pass_["distractorsHash"], retriever_revision=record["retrieverRevision"])
    if target.answer_model != record["answerRevision"]:
        print("rag-eval: the pass was answered by another model than the record's answers", file=sys.stderr)
        return 1

    # The SAME metering proxy the record was priced through: one share, one spend.
    meter = Meter(a.proxy)
    state = meter.state()
    if state.job != JOB or JUDGE_MODEL not in state.models or state.price_table_hash != record["judgeRevision"]["priceTableHash"]:
        print(f"rag-eval: the metering proxy (job {state.job}) is not the one the record was priced through", file=sys.stderr)
        return 1
    if state.spent_usd < record["spendUsd"]:
        print("rag-eval: the metering proxy was restarted since the record; the run's spend cannot be stated", file=sys.stderr)
        return 1

    judge = NoiseJudge(judge_llm or anthropic_judge_llm(a.proxy, JUDGE_MODEL), meter.exhausted)
    cases, stopped = await score_pass(
        set_=_load(a.set), pass_=pass_, revision=record["retrieverRevision"], target=target, judge=judge, meter=meter
    )
    final = meter.state()
    if final.open_reservations:
        print("rag-eval: a reservation is still open; the spend cannot be stated", file=sys.stderr)
        return 1
    status = "BUDGET_EXHAUSTED" if stopped or target.status == "BUDGET_EXHAUSTED" else "COMPLETE"
    with open(a.out, "w", encoding="utf-8") as f:
        json.dump(with_pass(record, pass_=pass_, status=status, cases=cases, spend_usd=final.spent_usd), f, indent=2, ensure_ascii=False)
        f.write("\n")
    print(f"rag-eval: distractor pass, {len(cases)} of {len(pass_['caseIds'])} cases, {status}, USD {round(final.spent_usd, 6)} in all", file=sys.stderr)
    return 0


def main() -> None:
    sys.exit(asyncio.run(main_async()))


if __name__ == "__main__":
    main()
