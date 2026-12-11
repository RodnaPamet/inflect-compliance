# 2026-12-11 — `tei-rerank`: the reranker in the canonical Compose file

**Commit:** see the pull request ("feat(retriever): tei-rerank on the patched TEI 1.10.1 image").

## Design

Retriever Phase 2.4, the service half. The search already reranks a 50-passage
pool when `AI_RERANK_LOCAL_*` is set (#6313); this puts the backend it dials on
the production stack, switched off:

```
app/worker ──(AI_RERANK_LOCAL_BASE_URL, operator-set)──► tei-rerank:8080  /info, /rerank
                                                          cross-encoder/mmarco-mMiniLMv2-L12-H384-v1 @ 1427fd65
           ──(AI_EMBED_LOCAL_BASE_URL)────────────────► tei-embed:8080   /embed
                                                          intfloat/multilingual-e5-small @ 614241f6
both: ghcr.io/rodnapamet/tei-embed@sha256:f091b2ad…0aba (upstream cpu-1.10.1 + apt-get upgrade)
```

- `tei-rerank` is a sibling of `tei-embed`, on the SAME image digest, with the
  same hardening (read-only root, tmpfs `/tmp`, no capabilities,
  `no-new-privileges`, `pids_limit`), no environment, no published port, its
  own `tei-rerank-data` volume for the weights, one core at half weight and a
  2,048 MiB limit.
- `tei-embed`'s pin moved from the `cpu-1.9.4` build of 2026-11-15 (16 HIGH
  under the gate by today) to the `cpu-1.10.1` build of today (0 findings),
  and the RAG evaluation's embedder moved with it, as its pinning guardrail
  requires.
- The rollback action `retire-tei-embed` became one shell function,
  `retire_tei_service`, called by two actions: `retire-tei-embed` and the new
  `retire-tei-rerank`.

## Files

| File | Role |
| --- | --- |
| `deploy/docker-compose.prod.yml` | `tei-rerank` service and volume; `tei-embed` on the new digest |
| `.github/workflows/rag-eval.yml` | the evaluation's embedder on the same digest |
| `deploy/vm-apply/remote.sh`, `vm.sh`, `.github/workflows/vm-apply.yml` | `retire_tei_service`; the `retire-tei-rerank` action |
| `tests/guards/deploy-compose-canonical.test.ts` | the service list, the one-core list, the budget count, and a `tei-rerank` block |
| `tests/guards/tei-embed-image.test.ts` | every `tei-*` service runs our image by digest; both on ONE digest |
| `tests/guards/vm-apply-workflow.test.ts` | the retire behaviour run for both services against the fake `docker` |
| `docs/deployment.md`, `docs/ai-architecture-roadmap.md`, `docs/ai-architecture/nemotron-retriever.md` | the service, the capacity line, the 2.4 measurement |

## Decisions

- **The limit counts the working set and the model file, not `memory.peak`**
  (owner, 2026-12-11, of three offered). `memory.peak` was 1,592–1,602 MiB, of
  which 465 is the ONNX file in the page cache, and under a 1,536 MiB limit the
  service held at the limit, served at the same speed and was not OOM-killed.
  1.5 × 880 + 465 = 1,785, rounded up to 2,048. The `tei-embed` rule (1.5 ×
  `memory.peak`) would have given 2,560 and left the canonical file 3 MiB under
  the stricter 14,467 MiB line.
- **One digest for both services**, held by a guard: two TEI services patched
  in different weeks would be two images to scan and reason about.
- **A sibling, not a second model in `tei-embed`.** TEI's router serves one
  model, and a separate cgroup keeps a burst of 4-second reranks from starving
  the indexing pass.
- **Running it switches nothing on.** The variables also change the retriever
  revision, so they are set together with a RAG record under the reranked
  revision. The RAG evaluation does not start `tei-rerank` yet: a nightly record
  under the reranked revision would not match what production runs until the
  operator sets the variables.
- **The latency spread is a CPU fact, not a memory one.** One runner (EPYC
  7763) took 6.75 s p50 for the pool, above D-L4-10's 6 s budget; the others
  (Xeon 6975P) took about 4 s, including the run under the tightest limit. The
  VM's CPU is what decides, and is read there.
