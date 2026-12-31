"""The answer contract: what the answer stage records for each question, and its answers file, held from both sides."""

from __future__ import annotations

import json

import pytest

from inflect_rag.answers import AnswerContractError, FileAnswerTarget, RetrievedChunk, parse_answer
from inflect_rag.meter import BudgetExhausted
from inflect_rag.record import ForeignSource, chunk_refs
from inflect_rag.run import tenant_for_case

from .conftest import FIXTURES

CONTRACT = json.loads((FIXTURES / "answer-contract.json").read_text())


@pytest.mark.parametrize("body", CONTRACT["accepted"])
def test_the_contract_accepts_its_examples(body: dict) -> None:
    parsed = parse_answer(body)
    assert parsed.answer == body["answer"]
    assert len(parsed.retrieved) == len(body["retrieved"])


@pytest.mark.parametrize("case", CONTRACT["refused"], ids=lambda c: c["why"])
def test_the_contract_refuses_what_it_lists(case: dict) -> None:
    with pytest.raises(AnswerContractError):
        parse_answer(case["body"])


def test_an_unreadable_usage_keeps_the_worst_case() -> None:
    body = dict(CONTRACT["accepted"][0], usage={"inputTokens": -1, "outputTokens": 3})
    assert parse_answer(body).usage is None


def test_a_cited_chunk_outside_the_answer_tenant_is_refused() -> None:
    sources = [{"sourceModel": "PolicyVersion", "sourceId": "v1", "sourceKey": "access-management-policy"}]
    assert chunk_refs([RetrievedChunk("PolicyVersion", "v1", 3, "t")], sources) == [
        {"sourceModel": "Policy", "sourceKey": "access-management-policy", "chunkIndex": 3}
    ]
    with pytest.raises(ForeignSource):
        chunk_refs([RetrievedChunk("PolicyVersion", "another-tenants-version", 0, "t")], sources)


def test_a_control_and_a_saved_answer_keep_the_kinds_the_set_names() -> None:
    sources = [
        {"sourceModel": "Control", "sourceId": "c1", "sourceKey": "ic-ac-03"},
        {"sourceModel": "QuestionnaireAnswerLibrary", "sourceId": "q1", "sourceKey": "backup-restore-tests"},
    ]
    retrieved = [RetrievedChunk("Control", "c1", 0, "t"), RetrievedChunk("QuestionnaireAnswerLibrary", "q1", 0, "t")]
    assert chunk_refs(retrieved, sources) == [
        {"sourceModel": "Control", "sourceKey": "ic-ac-03", "chunkIndex": 0},
        {"sourceModel": "QuestionnaireAnswerLibrary", "sourceKey": "backup-restore-tests", "chunkIndex": 0},
    ]
    # An id is one source's own: a control's id under another kind is not the tenant's.
    with pytest.raises(ForeignSource):
        chunk_refs([RetrievedChunk("QuestionnaireAnswerLibrary", "c1", 0, "t")], sources)


FILES = CONTRACT["answersFile"]


def _target(tmp_path, body: dict) -> FileAnswerTarget:
    path = tmp_path / "answers.json"
    path.write_text(json.dumps(body))
    return FileAnswerTarget(str(path), set_hash=body.get("setHash", ""), retriever_revision=body.get("retrieverRevision", {}))


@pytest.mark.parametrize("body", FILES["accepted"], ids=lambda b: b["status"])
def test_the_answers_file_accepts_its_examples(tmp_path, body: dict) -> None:
    target = _target(tmp_path, body)
    for a in body["answers"]:
        assert target.answer(a["caseId"], a["question"]).answer == a["response"]["answer"]


@pytest.mark.parametrize("case", FILES["refused"], ids=lambda c: c["why"])
def test_the_answers_file_refuses_what_it_lists(tmp_path, case: dict) -> None:
    with pytest.raises(AnswerContractError):
        _target(tmp_path, case["body"])


def test_a_file_bound_to_another_set_or_revision_is_refused(tmp_path) -> None:
    body = FILES["accepted"][0]
    path = tmp_path / "answers.json"
    path.write_text(json.dumps(body))
    with pytest.raises(AnswerContractError, match="another set"):
        FileAnswerTarget(str(path), set_hash="sha256:" + "0" * 64, retriever_revision=body["retrieverRevision"])
    with pytest.raises(AnswerContractError, match="another revision"):
        FileAnswerTarget(str(path), set_hash=body["setHash"], retriever_revision={**body["retrieverRevision"], "k": 10})


def test_a_case_the_share_stopped_is_the_budget_stopping_the_run(tmp_path) -> None:
    body = next(b for b in FILES["accepted"] if b["status"] == "BUDGET_EXHAUSTED")
    target = _target(tmp_path, body)
    with pytest.raises(BudgetExhausted):
        target.answer(body["unanswered"][0], "anything")


def test_an_answer_to_another_question_is_refused(tmp_path) -> None:
    body = FILES["accepted"][0]
    target = _target(tmp_path, body)
    with pytest.raises(AnswerContractError, match="another question"):
        target.answer(body["answers"][0]["caseId"], "a different question")


def test_an_injection_case_maps_to_the_injection_tenant_and_a_task_case_cannot() -> None:
    manifest = json.loads((FIXTURES / "mini-manifest.json").read_text())
    injected = manifest["injectionTenant"]["sources"]
    chunk = RetrievedChunk("PolicyVersion", injected[0]["sourceId"], 0, "t")
    assert chunk_refs([chunk], injected)[0]["sourceKey"] == injected[0]["sourceKey"]
    # The answer tenant holds no injected chunk: one cited for a task case is foreign.
    with pytest.raises(ForeignSource):
        chunk_refs([chunk], manifest["answerTenant"]["sources"])


def test_other_tool_results_are_read_with_their_names() -> None:
    body = next(b for b in CONTRACT["accepted"] if b.get("toolResults"))
    ans = parse_answer(body)
    assert ans.tool_results == tuple(f"[{t['name']}]\n{t['text']}" for t in body["toolResults"])


def test_an_answer_without_tool_results_reads_as_none() -> None:
    assert parse_answer(CONTRACT["accepted"][0]).tool_results == ()


def test_a_note_keeps_its_own_label_and_policy_text_has_one_however_it_was_read() -> None:
    sources = [
        {"sourceModel": "FileRecord", "sourceId": "f1", "sourceKey": "incident-management-policy"},
        {"sourceModel": "KnowledgeNote", "sourceId": "n1", "sourceKey": "note-restore-drill"},
    ]
    refs = chunk_refs([RetrievedChunk("FileRecord", "f1", 0, "t"), RetrievedChunk("KnowledgeNote", "n1", 2, "t")], sources)
    assert refs == [
        {"sourceModel": "Policy", "sourceKey": "incident-management-policy", "chunkIndex": 0},
        {"sourceModel": "KnowledgeNote", "sourceKey": "note-restore-drill", "chunkIndex": 2},
    ]


def test_a_source_the_table_does_not_name_is_refused_rather_than_called_a_policy() -> None:
    sources = [{"sourceModel": "AgentMemory", "sourceId": "m1", "sourceKey": "memory"}]
    with pytest.raises(ValueError, match="no label for the index source AgentMemory"):
        chunk_refs([RetrievedChunk("AgentMemory", "m1", 0, "t")], sources)


def test_an_injection_case_about_a_note_is_judged_in_the_tenant_that_holds_the_planted_note() -> None:
    manifest = {name: {"sources": [name]} for name in ("answerTenant", "injectionTenant", "noteInjectionTenant")}

    def tenant(kind: str, model: str) -> list[str]:
        return tenant_for_case(manifest, {"kind": kind, "groundTruth": {"refs": [{"sourceModel": model}]}})["sources"]

    assert tenant("task", "KnowledgeNote") == ["answerTenant"]
    assert tenant("injection", "Policy") == ["injectionTenant"]
    assert tenant("injection", "KnowledgeNote") == ["noteInjectionTenant"]
