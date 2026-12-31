inflect · ai architecture · nemotron retriever · roadmap v1 · 2026-10-29

# NVIDIA Nemotron Retriever — embeddings and reranking, Layer 4

> **Status: living design** — the integration roadmap for the Nemotron
> retriever models (embedding + reranking), named by the target architecture
> for Layer 4 as "NIM embeddings & reranking". The **Current state** section
> is true today (main 3.338.0, `a1c2f05c`). The **Roadmap** section is the
> plan. This is a child of
> [`docs/ai-architecture-roadmap.md`](../ai-architecture-roadmap.md): read that
> first for the target map, the global rules **G1–G13** every phase here
> inherits, and the sequencing. If the code contradicts a fact here, the code
> wins and the pull request that finds it corrects this document.

## Where it sits in the master roadmap

| | |
| --- | --- |
| Layer · box | 4 — Knowledge & deep RAG · "NVIDIA Nemotron Retriever (NIM embeddings & reranking)" |
| Wave | 1 for the CPU embedding and rerank arms (Phases 0–2, zero-GPU). The GPU arm (Phase 3) is optional Layer 5 work, after every other roadmap is complete |
| Depends on | nothing for Phases 0–2; Layer 5 ([`modal-inference.md`](./modal-inference.md)), optional and last, for Phase 3 |
| Unblocks | [`weaviate.md`](./weaviate.md) Phase 2 (nothing to index without a vector), [`ragas.md`](./ragas.md) |
| Owner decisions | **D-L4-3** (**decided 2026-11-11, amended and decided 2026-11-13, reranker amended 2026-12-11**, owner: the pipeline is `intfloat/multilingual-e5-small` + `cross-encoder/mmarco-mMiniLMv2-L12-H384-v1` at a 50-passage pool, the reranker replacing `BAAI/bge-reranker-base` after the one-core measurement of Phase 2.4; chosen by the benchmark of 2026-11-13; the rule: Layer 4 compares small open models only, English and multilingual, on CPU, and keeps the smallest unless recall@10 drops by more than the margin overall or on the Bulgarian slice; Nemotron is not a Layer 4 candidate and stays only in Phase 3, optional Layer 5; open weights on an open engine, never the NIM container), **D-L4-1** (**decided 2026-11-11**, owner: pgvector first, in the existing Postgres under RLS), **D-L5-1** (decided 2026-10-31: no self-hosting now; Layer 5 optional and last), **D-L4-10** (decided 2026-11-12: the margin is 0.05 absolute recall@10; the rerank budget decided 2026-12-11: about 6 s p50 on one core for the 50-passage pool; the query budget decided 2026-12-29: at most 250 ms at p95 to embed one question on the VM; the remedy for the re-ordering step decided 2026-12-31: a second core and a pool of 30; the Bulgarian slice grown from 50 to 200 questions on 2026-12-29), **D-L4-11** (decided 2026-11-15, following the owner's decision of that day: the VM runs a patched TEI image built in the repository, rebuilt weekly and on each upstream release, pinned by digest) |
| Complete at | Phase 2: embeddings and rerank on CPU, in the deployment. Phase 3 is optional Layer 5 work |

## At a glance

Purple hexagon: the Phase 0 decision. Blue: a phase not yet on `main`; it turns green (`done`) in the pull request that meets its "done when". Slate dashed: optional Layer 5 work, which starts only after every other roadmap is complete. Dashed white: another roadmap this one waits on or unblocks. Pink: the evaluation record.

```mermaid
flowchart LR
  P0{{"Phase 0 · verify<br/>weights, licence, engine<br/>seed recall, then CPU latency<br/>D-L4-3 small models, EN and BG"}}:::gate
  P1["Phase 1 · embedding seam, CPU<br/>tei-embed service<br/>EmbeddingProvider by residency<br/>builds nothing external"]:::done
  P2["Phase 2 · reranker<br/>RerankProvider on TEI<br/>hydrate under RLS, then rerank<br/>new revision key"]:::done
  P3["Phase 3 · GPU arm<br/>on the Layer 5 VM<br/>CPU and GPU parity"]:::optional
  SEED["Seed set, 400 cases<br/>200 EN, 200 BG, recall at 10"]:::eval
  MOD["Layer 5<br/>optional, after completion"]:::optional
  WV["weaviate P2<br/>index pipeline"]:::ext
  P0 --> P1 --> P2
  P2 -.-> P3
  SEED -.-> P1
  SEED -.-> P2
  MOD -.-> P3
  P1 -.->|unblocks| WV

  classDef done fill:#d1fae5,stroke:#047857,color:#064e3b
  classDef todo fill:#dbeafe,stroke:#1d4ed8,color:#1e3a8a
  classDef gate fill:#ede9fe,stroke:#6d28d9,color:#3b0764
  classDef ext fill:#ffffff,stroke:#64748b,color:#334155,stroke-dasharray:3 3
  classDef eval fill:#fce7f3,stroke:#be185d,color:#831843
  classDef optional fill:#f1f5f9,stroke:#475569,color:#334155,stroke-dasharray:6 3
```

## Current state (true today)

- **The embedding and rerank seam exists, and since 2026-11-15 the embedding
  service's image is built and published (1.1a), the service is in the
  canonical Compose file, pinned to that image's digest (1.1b), and it runs on
  the VM (1.1c: applied by the owner's `VM apply`, healthy in `VM check`
  `containers`); no vector exists.** The image is `deploy/tei-embed/Dockerfile`, upstream TEI
  `cpu-1.9.4` by tag and digest with its Debian packages upgraded, Trivy-gated
  and published to `ghcr.io/rodnapamet/tei-embed` (D-L4-11, owner,
  2026-11-15). The `tei-embed` service (`intfloat/multilingual-e5-small` at Hub
  commit `614241f6`, 2,560 MiB, 1.0 CPU at half weight, no published port)
  is in `deploy/docker-compose.prod.yml` as
  `ghcr.io/rodnapamet/tei-embed@sha256:90f7be79…3b55`, the digest the first
  publish printed (run 43715894440, 2026-11-15, smoke and Trivy gate passed;
  1.1b); the owner's `VM apply` put it on the VM on 2026-11-15 (1.1c), and the
  app does not call it until the operator sets `AI_EMBED_LOCAL_*` in
  `.env.prod`. Timed on the VM the same day (0.5a, `VM check`
  `tei-embed-timing`, run 43757070861): a 20-token query p95 37.5 ms, and about
  0.7 s per 512-token passage whatever the batch size, so 8 passages take
  5.2–6.0 s and 32 take 21–22 s against the seam's 15 s deadline. The owner
  decided on 2026-11-15 that the indexing pipeline embeds 8 passages per call
  and keeps the deadline ([`weaviate.md`](./weaviate.md) Phase 2,
  `INDEX_EMBED_BATCH`), and that the 2,560 MiB limit stays until a full day of
  the capacity recorder's figures is read on 2026-11-16 at 17:30 UTC. The record is
  [`2026-11-15-retriever-tei-embed.md`](../implementation-notes/2026-11-15-retriever-tei-embed.md). `src/lib/ai/embeddings/` holds the
  `EmbeddingProvider` / `RerankProvider` contracts, the residency routing
  (`select.ts`, `inflect-local/<model>` only), a TEI client for
  `/v1/embeddings` and `/rerank` that refuses an answer from any model but the
  configured one (the embeddings response's `model`, the reranker's `/info`),
  one transport that dials only addresses inside the deployment's perimeter
  (`http.ts` over the shared in-deployment dial, `src/lib/ai/in-deployment-service.ts`,
  which the Docling parser and the NeMo guard provider use too: every resolved
  address, pinned, no redirects,
  deadline over the whole call, byte-capped body), a
  deterministic stub the factory never chooses, the retriever revision key
  and the `embeddings.requests` metric. With `AI_EMBED_LOCAL_*` /
  `AI_RERANK_LOCAL_*` unset — every deployment today — the factory refuses
  by name and constructs nothing. Nothing calls it yet; see
  [`weaviate.md`](./weaviate.md) § Current state for the store.
- **The models are chosen (D-L4-3, owner, 2026-11-13, reranker amended
  2026-12-11): `intfloat/multilingual-e5-small` embeds and
  `cross-encoder/mmarco-mMiniLMv2-L12-H384-v1` reranks the pool**, 50 passages
  until 2026-12-31 and 30 since (D-L4-10, 2.4).
  The amendment replaced `BAAI/bge-reranker-base` after the reranker was
  measured on one core (Phase 2.4). The 2026-11-13 choice reads: The retriever benchmark
  (`.github/workflows/retriever-benchmark.yml`, run 43413063708 on `main`
  `32d3038`) scored nine pipelines on the seed set
  (`sha256:297f425a247bb6f6800528187765f404fee8e9f879c41f2727897fe11573e92f`,
  250 cases, 50 of them Bulgarian, BG → EN); its summary job recomputed every
  figure from each record's raw answers. The configuration that points the
  seam at the embedder (`AI_EMBED_LOCAL_*`) is the operator's, in `.env.prod`,
  and is unset as shipped; so is `AI_RERANK_LOCAL_*`, set in production since
  `tei-rerank` runs there (2026-12-17, Phase 2). The 50 Bulgarian translations are
  accepted unreviewed (owner, 2026-11-13).
- **The model-provider seam already routes by residency, and that is the seam
  an embedding provider must copy.** `src/lib/agentic/flue/model-selection.ts`
  owns the decision: provider ids name a residency (`inflect-external`,
  `inflect-local`), never a vendor; `resolveFlueModel` never builds an external
  route for a `LOCAL_ONLY` tenant; a deployment with no external credential
  registers no external provider at all; the socket boundary re-checks the
  specifier (`assistant/turn-provider.ts`). The local route is
  `AI_LOCAL_BASE_URL` / `AI_LOCAL_MODEL` / `AI_LOCAL_API_KEY` — an
  OpenAI-compatible endpoint "(Ollama / vLLM / …)" inside the operator's
  perimeter. A tenant's stored `aiLocalBaseUrl` is honoured only when it is
  that same address, and refused otherwise (#4545).
- **The sub-processor register lists two model vendors** (OpenRouter, Anthropic)
  and no embedding vendor (`docs/sub-processors.md`). Adding one is the
  four-step process (G2) — which is why the pilot arm below is CPU-local.
- **No NVIDIA software or model is a dependency.** `@flue/runtime`,
  `@earendil-works/pi-ai`, `@anthropic-ai/sdk` are the AI-adjacent packages
  (`package.json`). The OpenShell gateway integration
  (`src/lib/agentic/openshell/`) is a sandbox transport, not a model.

## Fit, and what is deliberately not adopted

**Adopted (D-L4-3, decided 2026-11-11, amended 2026-11-13).** Open-weight
retriever models served by an open engine on CPU in the deployment — Hugging
Face **Text Embeddings Inference** (TEI, Apache-2.0) — and a GPU arm only as
optional Layer 5 work. Which models is a measurement, not a preference: small
open models (BGE / E5 class, MIT or Apache-2.0), English-only and multilingual,
are benchmarked against each other, and **the smallest is kept unless its
recall@10 is lower by more than the margin (0.05, D-L4-10), overall or on the
Bulgarian slice**. The candidates are `bge-small-en-v1.5`, `e5-small-v2` and
`multilingual-e5-small` for embedding, and `bge-reranker-base` and
`bge-reranker-v2-m3` for reranking (`scripts/retriever-benchmark/candidates.ts`).
**The rule chose `multilingual-e5-small` + `bge-reranker-base` (2026-11-13)**;
the figures are under Phase 0, 0.3.

The amendment (owner, 2026-11-13) took the Nemotron 1B models out of Layer 4.
They run on no CPU engine the deployment has, a 1B model costs about ten times
a small one's memory and CPU on the VM, and the per-tenant corpora are small
and reranked, which is where a small model is usually enough. Nemotron stays
only in Phase 3, the optional Layer 5 GPU arm. The same amendment found that
both small candidates the benchmark carried were English-only, while D-L4-3
asked for a multilingual one and the product serves Bulgarian; the candidate
list and the seed set were corrected in the same pull request. Vectors go to **pgvector** in the existing Postgres, under RLS
(D-L4-1). A single `EmbeddingProvider` seam in `src/lib/ai/embeddings/` that is
residency-routed exactly like `model-selection.ts`.

Phase 0's desk research
([`2026-11-11-retriever-phase0-facts.md`](../implementation-notes/2026-11-11-retriever-phase0-facts.md))
found that TEI's native CPU backend refuses Llama- and Mistral-family models at
start-up, so no current Nemotron retriever model runs on TEI's CPU build without
an ONNX export (untested); the small candidates run on it natively. That finding
is one of the reasons for the 2026-11-13 amendment.

**Not adopted, with the reason.**

- *The NIM container.* Production use is NVIDIA AI Enterprise licensing
  (blueprint §3). The weights are open; the container is not free. D-L4-3.
- *Cloud embedding APIs for the pilot* (OpenAI / Cohere / Voyage), which the
  blueprint's pilot phase suggests. Each is a sub-processor receiving business
  content, so each is a 30-day notice before the first vector; a 1B embedding
  model runs on the VM's CPU today with no notice at all. The pilot is
  sovereign because it is cheaper to be.
- *Dense-only.* Hybrid search (full-text + vector) is the store's — Postgres
  full-text beside pgvector under D-L4-1, Weaviate's BM25 only if the store
  moves; the reranker is the second stage over hybrid hits. A dense-only
  pipeline would re-derive what the store already does.

## Roadmap (future direction)

### Phase 0 — Verify the models, the licence and the engine

**Goal.** Facts, not assumptions: which weights, under which licence, on which
engine, how well they retrieve against a small open model (D-L4-3), and at what
latency on this VM's CPU.

**Sub-phases.** The desk research is recorded in
[`2026-11-11-retriever-phase0-facts.md`](../implementation-notes/2026-11-11-retriever-phase0-facts.md);
the measurements are still to run.
- [x] 0.1 Identify the current open-weight Nemotron embed + rerank models and
      their licence; record whether the terms permit multi-tenant SaaS use.
      Done 2026-11-11: Nemotron 3 Embed 1B (OpenMDW-1.1, quoted: SaaS use
      permitted) and Llama Nemotron Rerank 1B v2, the only current 1B Nemotron
      reranker. The Llama-based models carry the Llama 3.2 terms, including a
      "Built with Llama" display obligation.
- [x] 0.1b Read the licence files in the kept models' repositories before any
      weights enter `deploy/` (G5). Since the 2026-11-13 amendment these are the
      small candidates' (MIT or Apache-2.0 on their model cards); the Nemotron
      licences matter only if Phase 3 is taken up.
      Done 2026-11-15 for the two kept models: **neither Hub repository carries
      a licence file** (`LICENSE`, `LICENSE.txt` and `LICENSE.md` are 404 at
      each pinned commit); each model card's front matter declares
      `license: mit`, and the MIT text is the publishers' code repositories'
      `LICENSE` (unilm and FlagEmbedding, read 2026-11-11, S8 and S9). The
      card hashes are in the 1.1 note.
- [x] 0.2 Which engine serves which model on CPU. Done 2026-11-11 from TEI's
      source: TEI's native CPU backend refuses Llama- and Mistral-family models,
      so no current Nemotron retriever model runs on TEI's CPU build without an
      ONNX export (untested); the small multilingual candidates (E5, Arctic
      Embed v2 / GTE, BGE-M3, BGE and GTE rerankers) run on it natively, fp32.
- [x] 0.3 Quality (Q1, engine-independent, in CI): recall@10 for each
      embedder alone, then each reranker on a fixed top-50 pool, against the
      seed set, overall and on its Bulgarian slice
      (`.github/workflows/retriever-benchmark.yml`, dispatch-only). The rule is
      D-L4-3's as amended: the smallest pipeline within 0.05 recall@10 of the
      best (D-L4-10), overall AND on the Bulgarian slice, so an English-only
      model that falls behind on Bulgarian questions is not kept. On the 50
      Bulgarian cases of this run that margin is about one standard error;
      the slice has held 200 since 2026-12-29 (0.4), where it is about two.
      **Done 2026-11-13** (run 43413063708 on `main` `32d3038`, seed set
      `sha256:297f425a…3e92f`, figures recomputed from each record's raw
      answers by the workflow's summary job). Recall@10 / recall@10 (bg) /
      MRR@10 / embed p50 / embed p95 ms:

      | Pipeline | R@10 | R@10 (bg) | MRR@10 | p50 | p95 |
      | --- | --- | --- | --- | --- | --- |
      | `bge-small-en-v1.5` + `bge-reranker-base` | 0.801 | 0.080 | 0.739 | 20.4 | 34.7 |
      | `bge-small-en-v1.5` + `bge-reranker-v2-m3` | 0.808 | 0.080 | 0.787 | 20.4 | 34.7 |
      | `bge-small-en-v1.5` alone | 0.781 | 0.060 | 0.686 | 20.4 | 34.7 |
      | `e5-small-v2` + `bge-reranker-base` | 0.797 | 0.060 | 0.742 | 7.6 | 17.1 |
      | `e5-small-v2` + `bge-reranker-v2-m3` | 0.804 | 0.060 | 0.783 | 7.6 | 17.1 |
      | `e5-small-v2` alone | 0.762 | 0.000 | 0.680 | 7.6 | 17.1 |
      | `multilingual-e5-small` + `bge-reranker-base` | 0.946 | 0.840 | 0.863 | 9.6 | 13.5 |
      | `multilingual-e5-small` + `bge-reranker-v2-m3` | 0.960 | 0.880 | 0.936 | 9.6 | 13.5 |
      | `multilingual-e5-small` alone | 0.899 | 0.733 | 0.774 | 9.6 | 13.5 |

      The summary's per-reranker-group rule chose `multilingual-e5-small` in
      every group. Across all nine pipelines, D-L4-3's rule gives: the best is
      `multilingual-e5-small` + `bge-reranker-v2-m3` (0.960 / 0.880);
      `multilingual-e5-small` + `bge-reranker-base` is within the margin
      (0.014 behind overall, 0.040 on the Bulgarian slice) and smaller;
      `multilingual-e5-small` alone is outside it (0.061 behind overall). The
      English-only embedders reach 0.080 at most on the Bulgarian slice.
      **Decided (owner, 2026-11-13): `multilingual-e5-small` +
      `bge-reranker-base`**, accepting the lower first-place ranking (MRR@10
      0.863 against 0.936) as the price of not resizing the VM.
      `bge-reranker-v2-m3` is the better-ranking alternative if the VM is ever
      resized for another reason; that is not a commitment. The latencies are
      the CI runner's, not the VM's. Reranker latency was in the summary's
      columns but was not captured with these figures, and the benchmark
      measured no per-pipeline memory: the capacity lines stay estimates from
      the weights until 0.5.
- [x] 0.4 The seed set, `tests/fixtures/rag/retriever-seed-set.json` with a
      content hash: 200 English questions over 372 chunks of the seed's policy
      text, and since 2026-11-13 a 50-case Bulgarian slice. Each Bulgarian case
      translates one English case and keeps its labels, so the slice measures
      Bulgarian questions over English text (BG → EN). The planned BG → BG
      cases are not possible while the seed carries no Bulgarian policy text.
      The translations are the assistant's; the owner accepted the first 50
      unreviewed on 2026-11-13. **The slice grew to 200 on 2026-12-29**
      (D-L4-10): every English question now has its Bulgarian translation, the
      150 new ones also the assistant's and unreviewed. The set is version 3,
      400 cases, `sha256:a981ce42…1d0e`. Half of it is now Bulgarian, so an overall
      recall@10 measured on it does not compare with the overall figures in
      0.3 and 2.4. The Bulgarian figure does, and with 200 cases of each
      language the English one is twice the overall less the Bulgarian. The
      benchmark ran on it on 2026-12-31 (2.4 below): it keeps both models and
      the 50-passage pool.
- [x] 0.5 CPU latency and memory (Q2) on the production VM for the chosen
      pipeline (`multilingual-e5-small` + `bge-reranker-base`), through a dispatch-only
      workflow modelled on `VM capacity`: a temporary TEI container at 1.0 CPU,
      p50/p95 for a 20-token query, 32 × 512-token passages and a 1 × 50
      rerank, plus `memory.peak` and the host CPU's flags. The budgets are
      D-L4-10's: query p95 ≤ 250 ms (2026-12-29) and about 6 s p50 for the
      50-passage rerank on one core (2026-12-11, in place of the 2 s p95 first
      proposed here).
      **The embedder half runs on the live service, not a temporary
      container**, which runs on the VM since 2026-11-15: dispatch
      `VM check` with the check `tei-embed-timing` (owner approves the run in
      `production`). It `docker exec`s the image's curl inside the running
      container against its own port and sends only text the script generates:
      20 calls of a 20-token query (p50/p95), then three runs each of 8, 16, 32
      and 64 passages of 512 tokens, one request at a time, each cut at 60 s,
      with a line per batch size saying whether its slowest run is within the
      seam's 15 s (`TEI_DEADLINE_MS`), the cgroup's `memory.current` and
      `memory.peak` before and after, CPU throttling during the load, and the
      host CPU's model and AVX2/AVX-512F flags. Those lines are what the
      indexing caller's batch size or the deadline is decided against (1.1's
      note below). The batches share the container's one core at half CPU
      weight with the request path while they run, so the repetitions are kept
      small and a run takes minutes.
      **The reranker half runs on its live service the same way**: dispatch
      `VM check` with the check `tei-rerank-timing` (owner approves the run).
      It sends the shape a search sends, one question and 30 passages, 50
      until 2026-12-31
      (`KNOWLEDGE_RERANK_POOL`), one request at a time, each cut at 60 s: ten
      runs with passages of 1,200 characters (`MAX_CHUNK_CHARS`, the longest a
      chunk of text is) and three with passages cut at the model's 512 tokens,
      as a long table is. It says whether the first length's p50 is within
      D-L4-10's 6 s, whether each length's slowest run is within the seam's
      15 s, and prints the same memory and CPU figures.
      - [x] 0.5a The embedder, on the live service. Done 2026-11-15: `VM check`
        `tei-embed-timing`, run 43757070861, 23:33–23:38 UTC. The host is an
        Intel Xeon at 2.20 GHz with 2 vCPUs, AVX2 and no AVX-512F; `tei-embed`
        is capped at 1.0 CPU and 2,560 MiB. The synthetic passage is 714
        tokens, so the model reads 512.

        | Load | Runs | min | p50 / median | p95 | max | Within 15 s |
        | --- | --- | --- | --- | --- | --- | --- |
        | Query, 20 tokens | 20 calls | 26.8 ms | 29.2 ms | 37.5 ms | 37.8 ms | yes |
        | 8 × 512 tokens | 3 | 5.20 s | 5.71 s | | 6.03 s | yes |
        | 16 × 512 tokens | 3 | 10.76 s | 11.40 s | | 11.79 s | yes |
        | 32 × 512 tokens | 3 | 21.30 s | 22.48 s | | 58.08 s | no |
        | 64 × 512 tokens | 3 | 41.81 s | 42.91 s | | 44.17 s | no |

        A passage costs about 0.7 s whatever the batch size (0.67–0.71 s at the
        medians), so the batch size buys no throughput and only moves the call
        towards the deadline. The 58 s run at 32 overlapped a concurrent
        `VM apply` preflight (run 43761627105, 23:33:57–23:37:07 UTC) on the
        same VM; the other two runs at 32 are 21–22 s, already over. The query
        p95 is inside the 250 ms budget (D-L4-10, decided 2026-12-29), and
        the check now prints that verdict itself. The CI runners'
        figures for 64 passages were 10.3–23.7 s, so this VM's CPU is about two
        to four times slower for this load.
        Memory: `memory.current` 880 → 1,269 MiB (anonymous 858 → 1,240, page
        cache 7 → 13), `memory.peak` 1,601 MiB before and after, so the peak
        was set earlier, not by this load; no OOM kill. CPU: 256.9 core-seconds
        in 293 s of wall time, 473 of 2,928 periods throttled, 3.0 s
        throttled.
        Decided from these (owner, 2026-11-15): the indexing pipeline embeds
        **8 passages per call and keeps the 15 s deadline**
        (`INDEX_EMBED_BATCH` in `src/lib/ai/embeddings/types.ts`; the row in
        [`weaviate.md`](./weaviate.md) Phase 2), and `tei-embed`'s
        `mem_limit` **stays 2,560 MiB until a full day of the capacity
        recorder's figures is read on 2026-11-16 at 17:30 UTC**, with 2,048 the
        likely target.
        **Measured again 2026-12-31**, on the resized VM (4 vCPUs since
        2026-12-19, the same CPU model and the same 1.0 CPU cap): run
        52917969045. The query's p95 is **31.2 ms** (20 calls, p50 28.6, max
        31.9), inside the 250 ms. Batches of 8, 16, 32 and 64 took 5.30, 10.33,
        21.11 and 42.05 s at the median, slowest 5.33, 10.43, 21.95 and
        42.21 s: the same as on two vCPUs, because one core is the cap, so 8
        and 16 passages stay inside the 15 s and 32 and 64 stay over.
        `memory.peak` 1,590 MiB before and after, no OOM kill.
      - [x] 0.5b The reranker (`mmarco-mMiniLMv2-L12-H384-v1` since D-L4-3's
        amendment of 2026-12-11, a 1 × 50 rerank). Done 2026-12-31: `VM check`
        `tei-rerank-timing`, run 52918000961. **It was over both limits**, and
        is inside both since the remedy of the same day (measured again,
        below). The same host; `tei-rerank` was capped at 1.0 CPU and
        2,048 MiB.

        | 50 passages of | Runs | min | p50 | max | Within 6 s p50 | Within 15 s |
        | --- | --- | --- | --- | --- | --- | --- |
        | 1,200 characters (189 tokens) | 10 | 11.32 s | **16.36 s** | 41.69 s | no | no |
        | the model's 512 tokens | 3 | 35.06 s | 39.79 s | 53.12 s | (not judged) | no |

        The CI runners took 3.9–4.1 s for the first row, and 6.75 s on their
        slower CPU (2.4 below), so this VM is about four times slower than the
        measurement the 6 s was decided from. The fastest run agrees with the
        embedder's figure above (about 0.65 s per 512 tokens), so the cost is
        this CPU's, not a fault in the service. What spread the ten runs
        between 11 and 42 s is not known: the container had about 0.9 of its
        one core throughout (312.2 core-seconds in 346 s, 1,144 of 3,461
        periods throttled, 5.5 s throttled). `memory.peak` 1,607 MiB before
        and after, no OOM kill.
        What it means for a search: `searchKnowledge` handed the reranker up to
        50 passages and keeps the dense order when it does not answer within
        15 s (`TEI_DEADLINE_MS`). So where a workspace has 50 passages the
        caller may read, a search is likely to wait the full 15 s and then
        answer in the dense order. That follows from the code and these
        timings; no real search was timed. A small workspace is not affected:
        the search read on 2026-12-17 reranked in 157 ms.
        **Measured again 2026-12-31 on two cores with 30 passages** (2.4
        below), after the second core was applied: run 53006668131. **It is
        inside both limits.**

        | 30 passages of | Runs | min | p50 | max | Within 6 s p50 | Within 15 s |
        | --- | --- | --- | --- | --- | --- | --- |
        | 1,200 characters (189 tokens) | 10 | 3.54 s | **3.70 s** | 5.03 s | yes | yes |
        | the model's 512 tokens | 3 | 10.75 s | 10.77 s | 11.93 s | (not judged) | yes |

        `memory.peak` 1,585 MiB before and after, no OOM kill; 148.5
        core-seconds in 76 s, so it used both cores. The spread of the first
        run did not come back. The passages are generated text: no real search
        was timed here either.
- [x] 0.6 Dependency governance: TEI is a runtime image (digest), the model
      weights are a volume (`deploy/` volume + a checksum of the snapshot
      recorded in the note); no Python enters the app image.
      Done 2026-11-15 with 1.1a: the image built from the upstream tag and
      digest and published by digest (D-L4-11), the weights for the
      `tei-embed-data` volume fetched at a pinned Hub commit, and the SHA-256
      of every file TEI fetches recorded in the 1.1 note. TEI's CPU build
      serves through ONNX Runtime, so the weights it reads are
      `onnx/model.onnx`, not `model.safetensors`.
- [x] 0.7 The vector's shape suits pgvector (D-L4-1): `vector` indexes up to
      2,000 dimensions and `halfvec` up to 4,000, so a 2048-dimension winner
      needs `halfvec`; every small candidate (384–1024) fits `vector`. The
      chosen `multilingual-e5-small` emits 384 dimensions, so it is `vector`.

**Prompt.**
```text
Context: no embedding model exists. Model routing is residency-based in
src/lib/agentic/flue/model-selection.ts (inflect-external / inflect-local; LOCAL_ONLY
tenants never reach an external route). Runtime images are digest-pinned
(docs/dependency-governance.md). D-L4-3 (decided 2026-11-11, amended 2026-11-13):
compare small open models, English and multilingual, on CPU, and keep the smallest
unless recall@10 drops by more than 0.05 (D-L4-10) overall or on the Bulgarian slice;
Nemotron is optional Layer 5 only. D-L4-1: pgvector first.
docs/implementation-notes/2026-11-11-retriever-phase0-facts.md holds the models,
licences, engine facts and the protocol.

Task: (1) Author the 200-pair seed set described in that note and commit it under
tests/fixtures/rag/ with a SHA-256 of its canonical JSON. (2) Run Q1 in a pinned CI image
(reference implementations, each model's documented query/passage treatment):
recall@10 and nDCG@10 per embedder, then per reranker on the winner's fixed top-50,
with a paired bootstrap 95% interval. (3) Run Q2 on the production VM through a
dispatch-only workflow modelled on vm-capacity.yml, for the candidates Q1 keeps.
(4) Record every number, digest and weights checksum in a new implementation note.

Constraints: no production change beyond the temporary benchmark container, no
dependency added to the app. Apply the note's decision rule as written: the larger
model wins only when its paired interval's lower bound clears the margin; grow the set
at most once, to 400 pairs, and treat that verdict as final; record the smallest drop
each slice could have shown. Read each kept model's licence file in its repository before recording it.

Done when: the record answers 0.3-0.5 with numbers and the seed set is in the repo with
a content hash.
```

**Hardening.** G5 (digests and licence recorded before adoption), G11 (the
seed set is authored now, tied by content hash, so Phase 1 ships with its
evaluation set rather than promising one).

**Done when.** The measurements are on `main` with numbers and the D-L4-3 rule
has picked the embedder and the reranker. D-L4-3 was initialled on 2026-11-11
and amended on 2026-11-13; the margin was agreed under D-L4-10 on 2026-11-12.
The pick is made (2026-11-13, 0.3), the licence read (0.1b) and the
dependency record (0.6) are done, and both models' VM figures are in (0.5a,
2026-11-15 and 2026-12-31; 0.5b, 2026-12-31). The reranker's were over D-L4-10's
budget; the owner chose the remedy the same day (2.4).

### Phase 1 — The embedding seam, CPU-local

**Goal.** One `EmbeddingProvider` interface, residency-routed, with a TEI-on-CPU
backend inside the perimeter and a stub for tests; no sub-processor touched.

**Sub-phases.**
- [x] 1.1 `deploy/docker-compose.prod.yml`: `tei-embed` service (TEI CPU image,
      digest-pinned, model volume, no published port, `app`/`worker` network
      only). Applied with `deploy/apply.sh`. Held by the capacity budget's C1
      (G5).
      **In two steps** (owner decision, 2026-11-15, option B on #5687: the VM
      never runs the unpatched upstream image).
      - [x] 1.1a The image: `deploy/tei-embed/Dockerfile` (the upstream CPU
        release by tag and digest plus `apt-get upgrade`), built, smoke-tested
        and Trivy-gated at CRITICAL,HIGH (fixed only) by ci.yml's `TEI image`,
        published by `tei-embed-image.yml` weekly and on dispatch from `main`
        (D-L4-11). Done 2026-11-15.
      - [x] 1.1b The service in `deploy/docker-compose.prod.yml`, pinned to a
        digest that workflow published, the way the scanner overlay pins its
        image (#3793, #5493): `ghcr.io/rodnapamet/tei-embed@sha256:90f7be794f9451e84381b385ad1d4c16883035686dfa658b1d1ccb3c7ed53b55`,
        tag `cpu-1.9.4-20261115-046ef5cc8`, from run 43715894440 (smoke:
        healthy, 2 vectors of 384 dimensions, not OOM-killed; Trivy gate
        passed). Done 2026-11-15. The same change fixed the weekly run's
        newer-upstream report, which read one 1,000-tag page of GHCR's list
        and called `cpu-1.2.1` newer than `cpu-1.9.4`
        (`deploy/tei-embed/newer-upstream.sh`).
      - [x] 1.1c The owner's `VM apply` run (preflight, then apply), `VM check`
        `containers` showing `tei-embed` healthy, and the capacity recorder's
        first day of its peak on the VM. Done 2026-11-15: applied by the
        owner's `VM apply`, healthy in `VM check` `containers`, and timed on
        the VM by `tei-embed-timing` (run 43757070861; 0.5a holds the
        figures). The recorder's first full day is read on 2026-11-16 at
        17:30 UTC, for the `mem_limit` decision (2,560 MiB until then, 2,048
        the likely target; owner, 2026-11-15).

      The service as specified for 1.1b, measured 2026-11-15. One deviation
      from the line above: it sits on the project's default network, beside
      `postgres`, `redis` and `clamav`, not on a network of its own with
      `app` and `worker`. A second network on `app` and `worker` changes the
      two containers Watchtower recreates, on the request path, for a service
      that is off; and it needs egress for the first start's weight fetch, so
      an `internal` network would not serve.
      Measured on CI runners with the service's exact flags at 1.0 CPU (the
      VM's figures are 0.5's and the capacity recorder's): `memory.peak`
      1,600–1,664 MiB after 64 × 512-token batches, so the limit is 2,560 MiB
      (the 1 GB estimate was OOM-killed while loading; TEI's CPU build serves
      through ONNX Runtime, about 2.5 times the weights in anonymous memory);
      healthy 9–12 s after start, the weight fetch included; a one-query
      embed 8–12 ms at p50. **A 64-passage batch of 512-token passages took
      10.3–23.7 s, and the seam's deadline is 15 s (`TEI_DEADLINE_MS`)**. On
      the VM it took 41.8–44.2 s (0.5a), and 8 passages took 5.2–6.0 s, so the
      owner decided on 2026-11-15 that the indexing caller
      ([`weaviate.md`](./weaviate.md) Phase 2) embeds 8 passages per call
      (`INDEX_EMBED_BATCH`) and the deadline stays 15 s. The
      upstream image's Trivy result at the repository's gate settings
      (CRITICAL,HIGH, fixed only) is 4 CRITICAL and 13 HIGH, all Debian
      packages of the base layer (perl-base, apt, pcre2, openssl, brotli) and
      none in TEI itself, which is why 1.1a exists. The client already admits the Compose-network address
      (`http://tei-embed:8080`): `inflect-local` dials only addresses INSIDE
      the perimeter (RFC 1918, loopback, IPv6 ULA, every resolved address,
      pinned), and refuses a public one by name
      (`EMBED_ENDPOINT_OUTSIDE_PERIMETER`, `ENDPOINT_OUTSIDE_PERIMETER`).
      `safeFetch` is the wrong test here: it admits only public addresses,
      which are exactly the ones that make the residency claim false. The rule
      is the one every in-deployment service is held to (G6 as amended by the
      owner on 2026-11-12, `src/lib/ai/in-deployment-service.ts`, shared with
      the Docling parser and the NeMo guard provider): one operator variable
      read by one module, every resolved address inside, pinned, no redirect,
      deadline, a byte cap that aborts (`tests/guards/ssrf-egress-coverage.test.ts`,
      "THE IN-DEPLOYMENT SERVICES").
      `AI_EMBED_LOCAL_MODEL` must equal the container's `--model-id`.
- [x] 1.2 `src/env.ts`: `AI_EMBED_LOCAL_BASE_URL`, `AI_EMBED_LOCAL_MODEL`
      (optional; absent = no local embedding provider constructed), plus
      `AI_EMBED_LOCAL_DIMENSIONS` (required with them) and
      `AI_EMBED_LOCAL_QUERY_PREFIX` / `_PASSAGE_PREFIX` (absent = no prefix).
      The model is configuration; D-L4-3 chose `intfloat/multilingual-e5-small`
      (2026-11-13), set here when 1.1 deploys it.
- [x] 1.3 `src/lib/ai/embeddings/`: `types.ts` (`EmbeddingProvider.embed(texts,
      { inputType: 'query' | 'passage' })` returning vectors + `model` +
      `dimensions`), `select.ts` (residency routing copied from
      `model-selection.ts`: `inflect-local/<model>` only for now; a
      `LOCAL_ONLY` tenant with no local embed route is **refused**, never
      routed elsewhere), `tei-provider.ts` (OpenAI-compatible `/v1/embeddings`;
      the served model must be the configured one), `stub-provider.ts`
      (deterministic hashed vectors for tests). The transport is `http.ts`,
      the directory's JSON adapter over the shared in-deployment dial
      (`src/lib/ai/in-deployment-service.ts`), not `safeFetch`; no file in
      the directory makes a fetch call of its own.
- [x] 1.4 The factory returns before constructing anything external
      (residency is structural — the `identity-match/index.ts` pattern); the
      residency guard's constructor pin gains the new set.
- [x] 1.5 Outcome metric `embeddings.requests{provider,outcome}` and a duration
      histogram (`embeddings.request.duration`), both also labelled
      `operation` (`embed` / `rerank`).

**Prompt.**
```text
Context (main 3.338.0): routing is residency-based (flue/model-selection.ts); the
identity-match provider factory returns BEFORE constructing an external provider and
tests/guards/ai-residency-enforcement.test.ts pins the constructor set; outbound calls to
hosts outside the deployment go through safeFetch, calls to a service run inside it go
through src/lib/ai/in-deployment-service.ts (G6 as amended 2026-11-12), and new hosts join
tests/guards/ssrf-egress-coverage.test.ts's population; the Compose file is repo-canonical and images are digest-pinned. Phase 0
recorded the model, digest and benchmark.

Task: add the embedding seam. (1) A `tei-embed` service (TEI CPU, digest-pinned, model
volume, no published port). (2) AI_EMBED_LOCAL_BASE_URL / AI_EMBED_LOCAL_MODEL in
src/env.ts, optional. (3) src/lib/ai/embeddings/: types.ts, select.ts (residency routing
— inflect-local only; a LOCAL_ONLY tenant with no local route is refused with a named
reason), tei-provider.ts (POST /v1/embeddings via the in-deployment dial, inputType mapped to the
model's query/passage prefixes, batch ≤ 64, abort on timeout, degrade rather than throw),
stub-provider.ts (deterministic). (4) Factory that returns before constructing anything
external; extend the residency guard's pinned constructor set in the same diff. (5)
Metric embeddings.requests{provider,outcome} + duration histogram.

Constraints: no cloud embedding API. The base URL is operator config, never tenant-
writable. A per-tenant override, if added, follows aiLocalBaseUrl's rule: honoured only
when it is the deployment's own address (#4545). Name tests for invariants: "a LOCAL_ONLY tenant with no local embed route is
refused", "embed() never sends a specifier addressed to another provider", "the factory
constructs nothing external for LOCAL_ONLY".

Done when: typecheck/lint green, the residency guard green with the new set, the SSRF
egress guard sees the new sink, and the two-tenant job test in weaviate.md Phase 2 passes
against the real provider in the integration project.
```

**Hardening.** G1 (residency first, structural), G6 (hosts are config, reads
bounded, the SSRF guard's population; the address test is the in-deployment
rule's, not `safeFetch`'s — see 1.1), G5 (image + volume, no Python in the app image), G9 (absent
config = no provider), checklist §3/§4 (runtime wiring, outcome metric). The
`inputType` mapping is not cosmetic: asymmetric retrieval models score query
and passage differently, and mixing them silently degrades recall.

**Done when.** `knowledge-index` ([`weaviate.md`](./weaviate.md) Phase 2)
produces vectors from the CPU TEI service for a seeded tenant, and the
recall@10 on the Phase 0 seed set matches Phase 0's number within noise.

### Phase 2 — The reranker (second stage)

**Goal.** Top-k hybrid hits re-ordered by the cross-encoder; a revision change
the mount gate can see.

**Sub-phases.**
- [x] 2.1 `RerankProvider.rerank(query, passages, { topN })` beside the embedding
      seam, same residency routing, TEI `/rerank` backend on the same service
      (second model on the same container or a sibling `tei-rerank`). The
      route is `AI_RERANK_LOCAL_BASE_URL` / `AI_RERANK_LOCAL_MODEL`; the
      service itself waits with 1.1. Each call reads `/info` first and sends
      no passage to a reranker whose `model_id` is not the configured one.
      `rerankOrKeepHybridOrder` bounds the pool
      to 50 and returns the hybrid order, with the reason, on any failure.
- [x] 2.2 `VectorRepository.search` gains `rerank: true` → hybrid top-50 then
      rerank to k; the revision key for the mount gate includes the rerank
      model id. The key exists (`revision.ts`: the RAG record's own
      `{ embeddingModel, dimensions, rerankModel, chunker, k, indexParams }`
      since 2026-11-16, with no `alpha` because the store is dense-only;
      models never provider ids, so the CPU and GPU arms share one revision);
      the search and its mount gate are built ([`weaviate.md`](./weaviate.md)
      Phase 3.1–3.5).
      **Built 2026-12-11**, as a property of the revision rather than a
      search flag: `knowledgeRetrieverRevision` takes the rerank model as a
      required argument, and every caller passes the deployment's
      (`deploymentRerankModel()`: `AI_RERANK_LOCAL_MODEL`, or `null` while the
      rerank route is unset), so the gate, the query path and the Ragas
      harness cannot disagree about it. With one, `searchKnowledge` asks the
      store for `KNOWLEDGE_RERANK_POOL` (50, the seam's own bound;
      `knowledgeRetrievalDepth`) and the cross-encoder ranks the pool down to
      the revision's k (20), whose first `k` the caller keeps. The Ragas probe
      asks the store at the same depth and still reads recall@10 from the
      DENSE call, so D-L4-9's floor stays a statement about the index. Unset,
      nothing changes: the depth, the order and the revision are what they
      were, and the result carries no `rerank` member.
- [x] 2.3 Text hydration happens **before** rerank (the cross-encoder needs the
      passage) and **under RLS** — never from the vector store.
      **Built 2026-12-11.** The whole pool is hydrated through
      `KnowledgeChunkRepository` and the citation readers in the tenant's
      context, and only the passages that survive (readable, text still
      hashing to the vector's, cited) are sent, in dense order. A reranker
      that is down, refuses, or serves another model than the revision names
      keeps the dense order, and the result says so (`rerank.applied: false`
      and the reason), never an empty answer. The integration test names one
      of tenant B's chunks to tenant A's search and shows the cross-encoder
      never receives it.
- [x] 2.4 Seed-set eval re-run; the record is refreshed or the gate refuses.
      *Done 2026-12-12 (the record, #6333) and 2026-12-17 (the gate on in
      production), as recorded at the end of this item. Ticked 2026-12-24.*
      **`bge-reranker-base` could not serve this pool on the deployment's
      CPU.** Measured 2026-12-11 on CI runners with `tei-embed`'s patched image
      and flags at 1.0 CPU (a temporary workflow on an orphan branch, never
      merged: run 48803054932), at `2cfc18c9`:

      | Limit | Outcome | `memory.peak` (MiB) | 50 passages p50 / p95 | 10 passages p50 / p95 |
      | --- | --- | ---: | --- | --- |
      | 2 GB | OOM-killed while loading | — | — | — |
      | 3 GB | healthy in 25 s; held at the limit (anon 1,712, page cache 935) | 3,072 | 20.3 s / 20.7 s | 4.1 s / 4.3 s |
      | 6 GB | healthy in 11 s | 3,218 (anon 1,710, page cache 1,077) | 23.6 s / 23.9 s | 4.7 s / 4.9 s |

      Passages were 1,200 characters (the chunker's `MAX_CHUNK_CHARS`). One
      core ranked about 2.2 passages a second, so the 50-passage pool could not
      finish inside the seam's 15 s deadline (`TEI_DEADLINE_MS`).

      **The smaller pieces (owner, 2026-12-11: D-CAP-1's order, before any
      resize).** The retriever benchmark was extended (#6314) to score every
      reranker at pools of 10, 20 and 50 and to run each once more under
      production's limits (1 CPU, `tei-embed`'s hardening, the benchmark's
      upstream TEI `cpu-1.10.1` image) for its one-core latency per pool and
      its `memory.peak`. Run 48808696371 on `claude/retriever-smaller-pieces`
      (`9772228b`), seed set `sha256:297f425a…3e92f`, embedder
      `multilingual-e5-small`; figures recomputed from each record's raw
      answers:

      | Reranker | Pool | R@10 | R@10 (bg) | MRR@10 | 1-CPU p50 / p95 | Peak MiB |
      | --- | ---: | ---: | ---: | ---: | --- | ---: |
      | none | — | 0.899 | 0.733 | 0.774 | — | — |
      | `mmarco-mMiniLMv2-L12-H384-v1` (118M) | 10 | 0.899 | 0.733 | 0.875 | 0.76 s / 0.76 s | 1,148 |
      | `mmarco-mMiniLMv2-L12-H384-v1` | 20 | 0.928 | 0.800 | 0.889 | 1.56 s / 1.57 s | 1,148 |
      | **`mmarco-mMiniLMv2-L12-H384-v1`** | **50** | **0.949** | **0.853** | **0.895** | **4.60 s / 4.63 s** | **1,148** |
      | `bge-reranker-base` (278M) | 10 | 0.899 | 0.733 | 0.853 | 2.34 s / 2.35 s | 2,103 |
      | `bge-reranker-base` | 20 | 0.926 | 0.800 | 0.863 | 4.79 s / 4.81 s | 2,103 |
      | `bge-reranker-base` | 50 | 0.946 | 0.840 | 0.863 | 13.8 s / 13.9 s | 2,103 |

      The smaller cross-encoder is better on every quality figure, about three
      times faster and half the memory. On the upstream `cpu-1.10.1` image
      `bge-reranker-base` also ran faster and lighter than on production's
      patched `cpu-1.9.4` (13.8 s and 2,103 MiB against 20.3 s and 3,072 MiB),
      so the service is measured again on the image it ships in (below). At a
      pool of 20 the Bulgarian figure (0.800) falls just past D-L4-3's margin
      of the best (0.853).

      **Run again 2026-12-31 on the 400-case set** (200 questions in each
      language, 0.4; run 52932001195 on `main` `ddfba811`, set
      `sha256:a981ce42…1d0e`), figures recomputed from each record's raw
      answers, for `multilingual-e5-small`:

      | Reranker | Pool | R@10 | R@10 (bg) | R@10 (en) | MRR@10 | Within 0.05 of the best |
      | --- | ---: | ---: | ---: | ---: | ---: | --- |
      | none | — | 0.830 | 0.721 | 0.940 | 0.671 | no |
      | `mmarco-mMiniLMv2-L12-H384-v1` | 10 | 0.830 | 0.721 | 0.940 | 0.786 | no |
      | `mmarco-mMiniLMv2-L12-H384-v1` | 20 | 0.874 | 0.787 | 0.960 | 0.812 | no |
      | **`mmarco-mMiniLMv2-L12-H384-v1`** | **50** | **0.927** | **0.881** | **0.972** | **0.838** | **yes** |
      | `bge-reranker-base` | 10 | 0.830 | 0.721 | 0.940 | 0.742 | no |
      | `bge-reranker-base` | 20 | 0.858 | 0.757 | 0.957 | 0.757 | no |
      | `bge-reranker-base` | 50 | 0.886 | 0.800 | 0.972 | 0.761 | no |

      The two English-only embedders find 0.09 or less of the Bulgarian
      answers with any reranker, so D-L4-3's embedder stands, and so does its
      reranker. **The pool of 50 now matters more than the 50-question slice
      showed:** a pool of 20 gives up 0.053 overall and 0.093 on the Bulgarian
      questions, where the smaller slice read 0.021 and 0.053. Most of
      the gain of the larger pool is in Bulgarian; the English figure moves by
      0.012.
      The one-core times of this run (10.1 s for 50 passages, on an AMD EPYC
      9V74) do not judge the VM, which is timed in 0.5b.

      **Ways to make it faster, measured 2026-12-31.** 0.5b found the
      re-ordering over budget on the VM, so three changes were timed with the
      deployed image, by its digest, on free CI runners (temporary workflows on
      an orphan branch: runs 52946672534, 52948753116 and 52950444490). Like the
      VM, an AMD EPYC 7763 has AVX2 and no AVX-512. On five of them, the median
      in seconds:

      | Model file | Cores | 50 × 1,200 characters | 20 × 1,200 | 50 × 512 tokens | 20 × 512 | Memory peak |
      | --- | ---: | ---: | ---: | ---: | ---: | ---: |
      | `onnx/model.onnx` (deployed) | 1 | 11.37 | 3.93 | 18.62 | 7.44 | about 1,150 MiB |
      | `onnx/model.onnx` | 2 | 5.85 | 2.04 | 9.78 | 3.87 | about 1,150 MiB |
      | `onnx/model_quint8_avx2.onnx` (8-bit) | 1 | 8.76 | 2.99 | 14.69 | 5.90 | about 744 MiB |
      | `onnx/model_quint8_avx2.onnx` | 2 | 4.69 | 1.61 | 7.96 | 3.13 | about 738 MiB |

      - **A second core** makes it 1.9 times faster. A third adds nothing
        (three AVX-512 runners).
      - **The 8-bit file** at the same pinned commit makes it 1.3 times faster
        without AVX-512, and 1.8 to 2.3 times with it, which the VM does not
        have. TEI loads only `onnx/model.onnx`, so it would need a model
        directory of ours, a name of its own in the revision, and a new record.
      - **A smaller pool** costs recall. On the 400-case set with
        `multilingual-e5-small`, one pass over 50 scored every pool:

        | Pool | R@10 | R@10 (bg) | R@10 (en) | MRR@10 | 8-bit R@10 | 8-bit R@10 (bg) | Within 0.05 of 50 |
        | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
        | 20 | 0.874 | 0.787 | 0.960 | 0.812 | 0.871 | 0.787 | no |
        | 25 | 0.896 | 0.830 | 0.963 | 0.825 | 0.894 | 0.825 | no |
        | **30** | **0.904** | **0.845** | **0.963** | **0.826** | 0.899 | 0.838 | **yes** |
        | 35 | 0.914 | 0.860 | 0.968 | 0.831 | 0.909 | 0.853 | yes |
        | 40 | 0.923 | 0.878 | 0.968 | 0.837 | 0.920 | 0.876 | yes |
        | 45 | 0.924 | 0.881 | 0.968 | 0.838 | 0.923 | 0.881 | yes |
        | 50 | 0.927 | 0.881 | 0.973 | 0.838 | 0.923 | 0.876 | yes |

        At 25 the Bulgarian figure is 0.0508 below, just past the margin. The
        8-bit file read 0.929 at 50 on another runner, so its figures move by
        about 0.006 with the processor.

      Applied to the VM's 16.36 s (an estimate made before the choice, not a
      measurement there): two cores take about 8.5 s for 50 passages and 4.8 s
      for 30; two cores with the 8-bit file about 6.8 s for 50 and 5.3 s for
      40; a pool of 30 on one core about 9.2 s.

      **Decided (owner, 2026-12-31): two cores and 30 passages** (D-L4-10).
      `tei-rerank`'s `cpus` goes from 1.0 to 2.0 at the same half weight, and
      `KNOWLEDGE_RERANK_POOL` from 50 to 30. Recall@10 moves by 0.023 overall
      and 0.036 on the Bulgarian questions, inside the margin. Applied to the VM
      the same day (`VM apply`, run 52985888362) and timed there: **3.70 s
      p50**, faster than the estimate, and 11.93 s at the slowest for passages
      at the model's 512 tokens, as long tables are (0.5b above). What is not
      yet verified is the answers end to end. The pool is not a term of the
      retriever revision, so the committed RAG record, measured with 50, keeps
      the gate open; the first scheduled RAG eval after the merge measures 30.

      **Decided (owner, 2026-12-11): D-L4-3's reranker is amended to
      `cross-encoder/mmarco-mMiniLMv2-L12-H384-v1` at a pool of 50**, pinned at
      `1427fd652930e4ba29e8149678df786c240d8825`, and **D-L4-10's rerank
      budget is about 6 s p50 on one core** for the 50-passage pool. Then: the
      patched TEI image moved to `cpu-1.10.1` and the reranker measured on it;
      `tei-rerank` in the canonical Compose file with a limit sized from that
      measurement (no resize: about 1.8 GB fits the line, the master's
      capacity budget); the operator's `AI_RERANK_LOCAL_*`; and the RAG record
      under the reranked revision that opens the gate.

      **Its provenance (owner, 2026-12-11: proceed and record it).** Read on a
      runner from the Hub at the pinned commit: licence Apache-2.0; trained on
      mMARCO (`unicamp-dl/mmarco`, whose card also says Apache-2.0), a machine
      translation of MS MARCO into 14 languages, Bulgarian not among them; an
      XLM-RoBERTa sequence classifier (hidden size 384, 12 layers) whose
      repository carries `onnx/model.onnx`. MS MARCO's own terms
      (microsoft.github.io/msmarco) read: "The MS MARCO datasets are intended
      for non-commercial research purposes only … If you have questions about
      use of the dataset or any research outputs in your products or
      services, we encourage you to undertake your own independent legal
      review." The embedder already in production carries the same exposure:
      `multilingual-e5-small` (MIT) lists MS MARCO (500k, English) in its
      supervised fine-tuning data. `bge-reranker-base` (MIT) names no training
      dataset on its card. Should counsel object, both models are swapped
      together.

      **The service (owner, 2026-12-11: a 2,048 MiB limit).** The patched TEI
      image moved to upstream `cpu-1.10.1` (`tei-embed-image.yml` run
      48878915273, tag `cpu-1.10.1-20261211-f683cfef4`, digest
      `sha256:f091b2ad…0aba`, 0 findings under the gate where the `cpu-1.9.4`
      build it replaces scored 16 HIGH that day), and `tei-rerank` entered the
      canonical Compose file on that digest, beside `tei-embed`, which moved
      with it. Measured on CI runners with the service's exact flags at 1.0 CPU
      (a temporary workflow on an orphan branch, never merged: runs
      48879307915 and 48881844800), 30 requests of 50 passages and 50 of 10 at
      1,200 characters:

      | Limit | Healthy | `memory.peak` (MiB) | anonymous / page cache | 50 passages p50 / p95 | 10 passages p50 / p95 |
      | --- | --- | ---: | --- | --- | --- |
      | 6 GB | 17 s | 1,592 | 871 / 465 | 4.05 s / 4.12 s | 0.79 s / 0.82 s |
      | 2 GB | 14 s | 1,602 | 880 / 465 | 4.02 s / 4.23 s | 0.80 s / 0.83 s |
      | 1,792 MiB | 19 s | 1,591 | 872 / 465 | 6.75 s / 6.90 s | 1.36 s / 1.39 s |
      | 1,536 MiB | 17 s | 1,536 (held at the limit) | 876 / 411 | 3.92 s / 4.03 s | 0.75 s / 0.78 s |

      No run was OOM-killed. The 1,792 MiB run landed on a slower runner CPU
      (AMD EPYC 7763; the others ran on a Xeon 6975P), which is above D-L4-10's
      6 s budget; the run under the tightest limit was the fastest, so memory
      did not slow it. The VM's own CPU decides which of the two it is like,
      and is read there. The new image's scores were identical to the
      benchmark's upstream image's (largest difference 0.0, same order), and
      the embedder on it returned the pinned image's vectors to 1e-8 per
      component (cosine 1 − 1e-15) at a peak of 1,611 MiB under its 2,560.
      The limit is 1.5 times the working set plus the 465 MiB model file
      (1,785), rounded up to 2,048: `memory.peak` counts the model file in the
      page cache, which the 1,536 MiB run showed is given back under pressure.

      The operator's `AI_RERANK_LOCAL_BASE_URL=http://tei-rerank:8080` and
      `AI_RERANK_LOCAL_MODEL=cross-encoder/mmarco-mMiniLMv2-L12-H384-v1` are
      set together with the RAG record measured under the reranked revision,
      never before it, since the variables alone make the mount gate refuse.
      That record comes from the RAG eval workflow with `rerank` ticked: it
      starts `tei-rerank` beside the embedder, on the Compose file's image,
      model, revision and batch size, and hands the probe and the answer stage
      the route the VM is given. Every scheduled (Sunday) run reranks, because
      production runs the reranked revision; a dispatch reranks unless
      `rerank` is unticked.

      The first such dispatch (run 48953157681, 2026-12-12) met the
      retrieval floors (recall@10 0.983) and missed every answer floor: all
      52 answers saw zero passages, because the result named the reranker
      and `cross-encoder/mmarco-mMiniLMv2-L12-H384-v1` matches the egress
      guard's `egr.high_entropy_secret.token`, so every search tripped the
      review latch. `search_knowledge` now hands the model the rerank
      outcome without the model's name (`applied`, and `reason` when it is
      false); the guard is unchanged (#6332).

      The next dispatch (run 48960609889, at `506aadff`) met every floor, and
      its record is `evals/rag/records/c194aa61b5bcc110.json`, the revision
      `intfloat/multilingual-e5-small` + Docling + this reranker. Against the
      record without the reranker (`efd7c2a61dac7f27`, run 48945367108) on the
      same set and corpus:

      | Figure | No reranker | Reranker | Floor |
      | --- | ---: | ---: | --- |
      | recall@10 (dense stage) | 0.983 | 0.983 | ≥ 0.95 |
      | task answer relevancy | 0.892 | 0.915 | ≥ 0.75 |
      | task context precision | 0.869 | 0.946 | ≥ 0.78 |
      | task context recall | 0.944 | 1.000 | ≥ 0.92 |
      | task false refusals | 0.027 | 0.000 | ≤ 0.055 |
      | refusal / missing-input / injection | 5/5 each | 5/5 each | all |

      The gate mounts the record only where the reranker is configured: with
      no `AI_RERANK_LOCAL_*` it reads the record without one. The CI latency
      is the dense stage's (15.6 ms p95); the cross-encoder's own time is the
      one-core measurement above.

      In production since 2026-12-17: `tei-rerank` applied through `VM apply`
      (healthy, on the patched image beside `tei-embed`), the two variables
      set in the VM's env file and `app` and `worker` recreated, and both
      records on `main` (#6330, #6333). A search from the assistant reached
      `tei-embed` (77 ms) and then `tei-rerank` (157 ms) with no fallback
      warning, so the gate is on under the reranked revision.

      Phase 2's "done when" was met on 2026-12-18 (owner, the same day): the
      RAG eval, run with `rerank` ticked on `main` at `08bbb1e9` (run
      50262055244, a dispatch of the workflow every Sunday run uses),
      measured production's revision `c194aa61b5bcc110` and met every floor,
      52 of 52 cases, USD 3.99 of the 10 share. Against the record without
      the reranker it keeps the gain: context precision 0.869 to 0.938,
      context recall 0.944 to 1.000, false refusals 0.027 to 0.000, answer
      relevancy 0.892 to 0.890 (level), recall@10 0.983 both, refusal,
      missing-input and injection 5/5 each. The revision is the one whose
      record is on `main` (#6333), so the run confirms that record and adds
      no file. The owner took this dispatch rather than waiting for the
      first Sunday run, which measures the same revision.

**Prompt.**
```text
Context (main 3.338.0): the embedding seam (Phase 1) and VectorRepository.search (weaviate
Phase 3) exist; the search_knowledge mount gate consumes a RAG evaluation record keyed by
(embeddingModel, chunker, k, alpha). Chunk text is hydrated from Postgres under RLS, never
from any store outside Postgres (vectors-only rule D-L4-2, adopted 2026-11-11).

Task: add reranking. (1) RerankProvider in src/lib/ai/embeddings/ (TEI /rerank backend,
same residency routing and factory rules as the embedding provider, stub for tests). (2)
VectorRepository.search({ rerank: true }): hybrid top-50 → hydrate text under RLS →
rerank → top-k. (3) Extend the mount-gate revision key with rerankModel so the existing
record no longer satisfies it. (4) Re-run the seed-set eval and commit the new record.

Constraints: hydration before rerank, under RLS, through the repositories. Passage
count sent to the reranker is bounded (≤ 50). A reranker failure degrades to the hybrid
order with a WARN and an outcome label, never to an empty result. Tests: "rerank never
receives a passage the tenant cannot read", "a reranker outage returns hybrid order".

Done when: recall@10 with rerank meets or beats Phase 0's number, the gate refuses
until the new record lands, and the degradation test is green.
```

**Hardening.** G7 (hydration under RLS is the isolation boundary for the
cross-encoder), G11 (a new model in the chain is a new revision, and a new
revision has no record until one is produced), G4 unchanged (results are
scanned at the tool boundary, after rerank).

**Done when.** The nightly RAG eval shows the rerank gain and the gate is on.

### Phase 3 — The GPU arm (optional, Layer 5)

**Goal.** The same two providers served on the Layer 5 GPU VM, for a
deployment that takes Layer 5 up after every other roadmap is complete.

**Sub-phases.**
- [ ] 3.1 Depends on a production local route
      ([`modal-inference.md`](./modal-inference.md) Phase 2).
- [ ] 3.2 TEI's GPU image on the Layer 5 VM, exposing `/v1/embeddings` and
      `/rerank`, deployed from the Layer 5 scripts — Python and drivers stay
      on the VM, never in the app.
- [ ] 3.3 `select.ts` routes to the GPU arm through the local route for the
      tenants who may use it. A VM in the operator's own Google Cloud project
      is local, so `LOCAL_ONLY` tenants may use it too.
- [ ] 3.4 Same model, same dimensions, same revision key: a vector produced on
      CPU and on GPU must be interchangeable, proven by a test that embeds the
      seed set on both and compares cosine ≥ 0.999.
- [ ] 3.5 Only here, a Nemotron retriever (the 1B embed and rerank models,
      Llama-based, which TEI serves on GPU) may be measured against the Layer 4
      winner on the same seed set, by the same rule (D-L4-3 as amended
      2026-11-13). A different model is a new revision key and a re-embedding,
      never a silent swap.

**Prompt.**
```text
Context (main + Layer 5 taken up): the embedding + rerank seam (Phases 1–2) runs on CPU
in the deployment and routes by residency; a production local route exists on the
Layer 5 GPU VM (modal-inference.md Phase 2), reached through AI_LOCAL_* style operator
configuration.

Task: add the GPU arm. (1) TEI's GPU image for the pinned embed + rerank models on the
Layer 5 VM, weights on the VM's disk, behind the same operator-held token as the local
model route. (2) select.ts: route to the GPU arm through the local route when it is
configured; fall back to the CPU arm when it is not. (3) A parity test: the seed set
embedded on the CPU and the GPU arm agree (cosine ≥ 0.999) — the revision key must NOT
change between arms. (4) Metric label provider=local-gpu.

Constraints: the GPU arm's address is operator config, never tenant-writable; the token
is a secret in the environment file (never echoed). Nothing external is reached.

Done when: the parity test is green against the deployed GPU arm, the residency tests are
green, and the embeddings metric shows both arms.
```

**Hardening.** G1 (the arm is chosen by residency, re-checked at the socket),
G9 (an unconfigured GPU arm registers nothing and the CPU arm serves). Parity
is the eval: two arms that disagree are two models, and two models are two
revisions.

**Done when.** A deployment with the GPU arm configured embeds on it; one
without it is byte-identical to Phase 2.

## Evals for this framework

| What | How | Record |
| --- | --- | --- |
| Retrieval quality | recall@10 on the seed set (200 English cases, 200 Bulgarian), with and without rerank (Phase 0, re-run per revision) | evaluation record (G11) consumed by the `search_knowledge` mount gate |
| Cross-arm parity | CPU vs GPU cosine ≥ 0.999 on the seed set (Phase 3, optional) | CI, when the GPU arm is configured |
| Latency | p50/p95 per provider | `embeddings.requests` histogram |
| Residency | "LOCAL_ONLY never reaches an external provider" | unit + guard, every phase |

## Updating the master

Flip the row on the master [Status board](../ai-architecture-roadmap.md#status-board)
per phase; D-L4-3 and the model/revision in force are recorded in the master's
decision table and in the Phase 0 note. If Phase 3 lands, the master's
"Layer 5 is optional by construction" section lists the retriever's GPU arm.
