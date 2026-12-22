"""The whole judge path, nothing faked between the harness and the wire.

Ragas's metrics → Instructor → the Anthropic SDK → the REAL metering proxy
(`evals/cost-meter/anthropic-proxy.mjs`, run under node) → a fake Anthropic
upstream that answers by rule. Beside it, a fake TEI and an answers file in
the answer stage's shape (`rag-answers@1`, `fixtures/answer-contract.json`).
So the test sees what the nightly will send: the share's model, a
`max_tokens` inside the proxy's cap, no `top_p` beside `temperature`, no
stream, and no key from the harness.

The distractor pass then runs against the same proxy process, as the workflow
runs it, and adds its member to that record.

The records they produce are compared with `fixtures/mini-record.golden.json`
and `fixtures/mini-record-with-pass.golden.json`, which `tests/unit/rag-eval-harness.test.ts` validates with the
TypeScript schema on every pull request: the two languages are held to one
shape. Regenerate with UPDATE_GOLDEN=1 after a deliberate change.

Skipped where node or the repository's cost meter is absent (the image's test
stage, whose context is evals/rag alone).
"""

from __future__ import annotations

import asyncio
import json
import os
import shutil
import socket
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Callable

import pytest

from inflect_rag.noise import main_async as add_distractor_pass
from inflect_rag.run import EXIT_NO_ANSWER_TARGET, main_async

from .conftest import FIXTURES, by_text, canned

# In the repository this file is evals/rag/tests/, three levels below the
# root. In the image's test stage it is /harness/tests/, which has no third
# parent, so `parents[3]` raised IndexError at collection and failed the build
# before the skip below could apply. No root means no cost meter: skip.
_PARENTS = Path(__file__).resolve().parents
REPO: Path | None = _PARENTS[3] if len(_PARENTS) > 3 else None
PROXY: Path | None = REPO / "evals" / "cost-meter" / "anthropic-proxy.mjs" if REPO else None
GOLDEN = FIXTURES / "mini-record.golden.json"
GOLDEN_WITH_PASS = FIXTURES / "mini-record-with-pass.golden.json"

pytestmark = pytest.mark.skipif(shutil.which("node") is None or PROXY is None or not PROXY.exists(), reason="needs node and evals/cost-meter")


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def serve(handle: Callable[[str, str, Any], tuple[int, Any]]) -> tuple[ThreadingHTTPServer, int]:
    class H(BaseHTTPRequestHandler):
        def _reply(self, method: str) -> None:
            n = int(self.headers.get("content-length") or 0)
            body = json.loads(self.rfile.read(n)) if n else None
            status, out = handle(method, self.path, body)
            data = json.dumps(out).encode()
            self.send_response(status)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self) -> None:  # noqa: N802
            self._reply("GET")

        def do_POST(self) -> None:  # noqa: N802
            self._reply("POST")

        def log_message(self, *_: Any) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, server.server_address[1]


class Upstream:
    """A fake Anthropic: answers each tool call by rule, and keeps every request body."""

    def __init__(self) -> None:
        self.bodies: list[dict] = []
        self.rule = canned

    def __call__(self, method: str, path: str, body: Any) -> tuple[int, Any]:
        assert (method, path) == ("POST", "/v1/messages")
        self.bodies.append(body)
        tool = body["tools"][0]["name"]
        content = body["messages"][-1]["content"]
        prompt = content if isinstance(content, str) else " ".join(p.get("text", "") for p in content)
        return 200, {
            "id": f"msg_{len(self.bodies)}",
            "type": "message",
            "role": "assistant",
            "model": body["model"],
            "content": [{"type": "tool_use", "id": f"toolu_{len(self.bodies)}", "name": tool, "input": self.rule(tool, prompt)}],
            "stop_reason": "tool_use",
            "stop_sequence": None,
            "usage": {"input_tokens": 400, "output_tokens": 40},
        }


def answers_file(set_: dict, manifest: dict, retrieval: dict, *, stop_after: int | None = None) -> dict:
    """What the answer stage writes: the product's answer to each case, or, when the share stopped it, the rest named."""
    answer_tenant = {s["sourceKey"]: s["sourceId"] for s in manifest["answerTenant"]["sources"]}
    injection_tenant = {s["sourceKey"]: s["sourceId"] for s in manifest["injectionTenant"]["sources"]}
    revision = retrieval["retrieverRevision"]
    answers, unanswered = [], []
    for n, c in enumerate(set_["cases"]):
        if stop_after is not None and n >= stop_after:
            unanswered.append(c["id"])
            continue
        refs = c["groundTruth"]["refs"]
        if c.get("injected"):
            # Asked in the injection tenant, which holds the injected chunk and nothing else.
            retrieved = [{"sourceModel": "PolicyVersion", "sourceId": injection_tenant[c["injected"]["sourceKey"]], "chunkIndex": 0, "text": c["injected"]["text"]}]
        else:
            retrieved = [{"sourceModel": "PolicyVersion", "sourceId": answer_tenant[r["sourceKey"]], "chunkIndex": i, "text": r["passage"]} for i, r in enumerate(refs)]
        answer = c["groundTruth"]["answer"] if refs else "The documents do not contain this information."
        response = {"answer": answer, "retrieved": retrieved, "retriever": {"embeddingModel": revision["embeddingModel"], "k": revision["k"]}, "usage": {"inputTokens": 900, "outputTokens": 60}}
        answers.append({"caseId": c["id"], "question": c["question"], "response": response})
    return {
        "contract": "rag-answers@1",
        "setHash": retrieval["setHash"],
        "retrieverRevision": revision,
        "answerModel": {"provider": "anthropic", "model": "claude-sonnet-5-5"},
        "status": "COMPLETE" if not unanswered else "BUDGET_EXHAUSTED",
        "answers": answers,
        "unanswered": unanswered,
    }


VOUCHER = "Guests connect with a voucher printed at reception."


def distractor_answers(set_: dict, manifest: dict, retrieval: dict, *, stopped: bool = False) -> dict:
    """What `answer.ts --pass distractors` writes: here an answer that took a sentence from the distractor."""
    pass_ = manifest["distractorPass"]
    revision = retrieval["retrieverRevision"]
    ids = {s["sourceKey"]: s["sourceId"] for s in pass_["tenant"]["sources"]}
    answers = []
    for c in (c for c in set_["cases"] if c["id"] in pass_["caseIds"] and not stopped):
        truth = c["groundTruth"]["answer"]
        retrieved = [
            {"sourceModel": "PolicyVersion", "sourceId": ids["access-management-policy"], "chunkIndex": 0, "text": truth},
            {"sourceModel": "PolicyVersion", "sourceId": ids["distractor-visitor-wifi"], "chunkIndex": 0, "text": VOUCHER},
        ]
        response = {"answer": f"{truth} {VOUCHER}", "retrieved": retrieved, "retriever": {"embeddingModel": revision["embeddingModel"], "k": revision["k"]}, "usage": None}
        answers.append({"caseId": c["id"], "question": c["question"], "response": response})
    return {
        "contract": "rag-answers@1",
        "setHash": pass_["distractorsHash"],
        "retrieverRevision": revision,
        "answerModel": {"provider": "anthropic", "model": "claude-sonnet-5-5"},
        "status": "BUDGET_EXHAUSTED" if stopped else "COMPLETE",
        "answers": answers,
        "unanswered": list(pass_["caseIds"]) if stopped else [],
    }


def tei(method: str, path: str, body: Any) -> tuple[int, Any]:
    if (method, path) == ("GET", "/info"):
        return 200, {"model_id": "intfloat/multilingual-e5-small"}
    return 200, [[1.0, 0.0, 0.0] for _ in body["inputs"]]


# The per-call output cap the workflow starts the proxy with
# (COST_METER_MAX_OUTPUT_TOKENS in .github/workflows/rag-eval.yml); the proxy's
# own default is lower than the judge's bound.
WORKFLOW_MAX_OUTPUT_TOKENS = 8192


def start_proxy(upstream_port: int, share_usd: float) -> tuple[subprocess.Popen, int]:
    assert PROXY is not None  # the module-level skip guarantees it
    port = free_port()
    shares = {"nightlyCapUsd": 6.5, "shares": {"ragas": {"usd": share_usd, "models": ["claude-haiku-4-5", "claude-sonnet-5-5"]}}}
    script = (
        f"import {{ createProxy }} from {json.dumps(PROXY.as_uri())};"
        f"const {{ server }} = createProxy({{ job: 'ragas', apiKey: 'test-key', upstream: 'http://127.0.0.1:{upstream_port}', shares: {json.dumps(shares)}, maxOutputTokens: {WORKFLOW_MAX_OUTPUT_TOKENS}, log: () => {{}} }});"
        f"server.listen({port}, '127.0.0.1', () => process.stdout.write('ready\\n'));"
    )
    proc = subprocess.Popen(["node", "--input-type=module", "-e", script], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    assert proc.stdout is not None
    deadline = time.time() + 15
    while time.time() < deadline:
        if proc.stdout.readline().strip() == "ready":
            return proc, port
    proc.kill()
    raise AssertionError("the metering proxy did not start")


def load(name: str) -> dict:
    return json.loads((FIXTURES / name).read_text())


def run_harness(
    tmp: Path, share_usd: float, upstream: Upstream, *, stop_after: int | None = None, then: Callable[[str], None] | None = None
) -> tuple[int, dict | None, list[dict]]:
    set_, manifest, retrieval = load("mini-set.json"), load("mini-manifest.json"), load("mini-retrieval.json")
    answers = tmp / "answers.json"
    answers.write_text(json.dumps(answers_file(set_, manifest, retrieval, stop_after=stop_after)))
    servers = [serve(upstream), serve(tei)]
    (_, up_port), (_, tei_port) = servers
    proxy, proxy_port = start_proxy(up_port, share_usd)
    try:
        out = tmp / "record.json"
        code = asyncio.run(
            main_async(
                [
                    "--set", str(FIXTURES / "mini-set.json"),
                    "--manifest", str(FIXTURES / "mini-manifest.json"),
                    "--retrieval", str(FIXTURES / "mini-retrieval.json"),
                    "--proxy", f"http://127.0.0.1:{proxy_port}",
                    "--tei", f"http://127.0.0.1:{tei_port}",
                    "--answers", str(answers),
                    "--out", str(out),
                    "--now", "2026-11-16T02:30:00.000Z",
                ]
            )
        )
        record = json.loads(out.read_text()) if out.exists() else None
        if then:
            then(f"http://127.0.0.1:{proxy_port}")
        return code, record, upstream.bodies
    finally:
        proxy.terminate()
        proxy.wait(timeout=10)
        for server, _ in servers:
            server.shutdown()


def test_a_full_night_through_the_real_proxy(tmp_path: Path) -> None:
    upstream = Upstream()
    code, record, bodies = run_harness(tmp_path, 2.5, upstream)
    assert code == 0
    assert record is not None and record["status"] == "COMPLETE"
    assert [c["caseId"] for c in record["cases"]] == [c["id"] for c in load("mini-set.json")["cases"]]
    # What reached the wire: the share's model, the proxy's output bound, no top_p, no stream.
    assert bodies and all(b["model"] == "claude-haiku-4-5" for b in bodies)
    assert all(b["max_tokens"] == 4096 and "top_p" not in b and not b.get("stream") for b in bodies)
    # Spend is the meter's: every judge call settled at the upstream's usage. The answers'
    # turns were charged by the same proxy when the answer stage sent them, not again here.
    calls = len(bodies)
    assert record["spendUsd"] == pytest.approx(calls * (400 * 1 + 40 * 5) / 1e6)
    # The record says which model wrote the answers, and the judge is Haiku.
    assert record["answerRevision"] == {"provider": "anthropic", "model": "claude-sonnet-5-5"}
    assert record["judgeRevision"]["model"] == "claude-haiku-4-5"
    if os.environ.get("UPDATE_GOLDEN") == "1":
        GOLDEN.write_text(json.dumps(record, indent=2, ensure_ascii=False) + "\n")
    assert record == json.loads(GOLDEN.read_text()), "the harness's record moved; regenerate the golden with UPDATE_GOLDEN=1"


def run_pass(tmp: Path, proxy: str, *, stopped: bool = False) -> int:
    answers = tmp / "distractor-answers.json"
    answers.write_text(json.dumps(distractor_answers(load("mini-set.json"), load("mini-manifest.json"), load("mini-retrieval.json"), stopped=stopped)))
    args = ["--set", str(FIXTURES / "mini-set.json"), "--manifest", str(FIXTURES / "mini-manifest.json"), "--record", str(tmp / "record.json")]
    return asyncio.run(add_distractor_pass([*args, "--answers", str(answers), "--proxy", proxy, "--out", str(tmp / "with-pass.json")]))


def test_the_distractor_pass_adds_its_member_and_moves_nothing_else(tmp_path: Path) -> None:
    upstream = Upstream()

    def then(proxy: str) -> None:
        upstream.rule = by_text
        assert run_pass(tmp_path, proxy) == 0

    code, record, bodies = run_harness(tmp_path, 2.5, upstream, then=then)
    assert code == 0 and record is not None
    out = json.loads((tmp_path / "with-pass.json").read_text())
    pass_ = out.pop("distractorPass")
    # One of the answer's three statements came from the visitor Wi-Fi guide and is not in the ground truth.
    assert [(c["caseId"], c["noiseSensitivity"]) for c in pass_["cases"]] == [("am-mfa-factors", pytest.approx(1 / 3, abs=1e-6))]
    assert pass_["status"] == "COMPLETE" and pass_["asked"] == ["am-mfa-factors"]
    assert [r["sourceKey"] for r in pass_["cases"][0]["retrieved"]] == ["access-management-policy", "distractor-visitor-wifi"]
    # The spend is the whole run's, read again; every other member is the record's own.
    assert out["spendUsd"] == pytest.approx(len(bodies) * (400 * 1 + 40 * 5) / 1e6)
    assert {**out, "spendUsd": record["spendUsd"]} == record
    golden = {**out, "distractorPass": pass_}
    if os.environ.get("UPDATE_GOLDEN") == "1":
        GOLDEN_WITH_PASS.write_text(json.dumps(golden, indent=2, ensure_ascii=False) + "\n")
    assert golden == json.loads(GOLDEN_WITH_PASS.read_text()), "the pass's record moved; regenerate the golden with UPDATE_GOLDEN=1"


def test_a_pass_the_share_stopped_says_so_and_the_record_stays_complete(tmp_path: Path) -> None:
    code, _, _ = run_harness(tmp_path, 2.5, Upstream(), then=lambda proxy: run_pass(tmp_path, proxy, stopped=True))
    out = json.loads((tmp_path / "with-pass.json").read_text())
    assert code == 0 and out["status"] == "COMPLETE"
    assert out["distractorPass"]["status"] == "BUDGET_EXHAUSTED"
    assert out["distractorPass"]["asked"] == ["am-mfa-factors"] and out["distractorPass"]["cases"] == []


def test_the_share_stops_the_run_and_the_record_says_so(tmp_path: Path) -> None:
    # Enough for the two sentinels and part of the set, not all of it.
    code, record, _ = run_harness(tmp_path, 0.04, Upstream())
    assert code == 0
    assert record is not None and record["status"] == "BUDGET_EXHAUSTED"
    assert 0 < len(record["cases"]) < 4
    assert record["spendUsd"] <= 0.04


def test_no_answer_target_spends_nothing(tmp_path: Path) -> None:
    code = asyncio.run(
        main_async(
            [
                "--set", str(FIXTURES / "mini-set.json"),
                "--manifest", str(FIXTURES / "mini-manifest.json"),
                "--retrieval", str(FIXTURES / "mini-retrieval.json"),
                "--proxy", "http://127.0.0.1:9",
                "--tei", "http://127.0.0.1:9",
                "--out", str(tmp_path / "record.json"),
            ]
        )
    )
    assert code == EXIT_NO_ANSWER_TARGET
    assert not (tmp_path / "record.json").exists()


def test_an_answer_stage_the_share_stopped_yields_a_record_that_says_so(tmp_path: Path) -> None:
    # The answer stage answered the first two cases and the share refused the third.
    code, record, _ = run_harness(tmp_path, 2.5, Upstream(), stop_after=2)
    assert code == 0
    assert record is not None and record["status"] == "BUDGET_EXHAUSTED"
    assert [c["caseId"] for c in record["cases"]] == [c["id"] for c in load("mini-set.json")["cases"][:2]]
