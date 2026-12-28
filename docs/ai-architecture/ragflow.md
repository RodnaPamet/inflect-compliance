inflect · ai architecture · ragflow · roadmap v1 · 2026-10-29

# RAGFlow — layout-aware document parsing, Layer 4

> **Status: living design** — the integration roadmap for RAGFlow, named by
> the target architecture for Layer 4 as "document parsing & chunking for
> enterprise SAP/ERP data". The **Current state** section is true today
> (main 3.338.0, `a1c2f05c`). The **Roadmap** section is the plan. This is a
> child of [`docs/ai-architecture-roadmap.md`](../ai-architecture-roadmap.md):
> read that first for the target map, the global rules **G1–G13**, and the
> sequencing. If the code contradicts a fact here, the code wins and the pull
> request that finds it corrects this document.

## Where it sits in the master roadmap

| | |
| --- | --- |
| Layer · box | 4 — Knowledge & deep RAG · "RAGFlow (document parsing & chunking)" |
| Wave | 1, after Weaviate Phase 2 (there must be somewhere for chunks to go) |
| Depends on | [`weaviate.md`](./weaviate.md) Phase 2, [`nemotron-retriever.md`](./nemotron-retriever.md) Phase 1 |
| Unblocks | evidence-file and policy-document grounding; the table-aware part of [`ragas.md`](./ragas.md) |
| Owner decisions | **D-L4-4** (RAGFlow as a parsing service only — or a lighter parser) |
| Complete at | Phase 3 |

## At a glance

Purple hexagon: the Phase 0 decision. Blue: a phase not yet on `main`; it turns green (`done`) in the pull request that meets its "done when". Dashed: another roadmap this one waits on or unblocks. Pink: the evaluation record. Grey dashed: an outcome that ends the roadmap.

```mermaid
flowchart LR
  P0{{"Phase 0 · size and decide<br/>fidelity fixtures<br/>footprint on one VM<br/>D-L4-4 backend"}}:::gate
  P1["Phase 1 · DocumentParser seam<br/>parse, then delete the dataset<br/>in-deployment dial, byte cap, deadline<br/>holds-nothing test"]:::todo
  P2["Phase 2 · into the index<br/>sections bound the chunks<br/>tables become table chunks<br/>page and section citations"]:::todo
  P3["Phase 3 · nightly parse-eval<br/>dated marker a guard parses<br/>first record committed 2026-12-04"]:::done
  WV["weaviate P2"]:::ext
  RT["nemotron-retriever P1"]:::ext
  REC["Parse-fidelity record"]:::eval
  P0 --> P1 --> P2 --> P3
  WV -.-> P2
  RT -.-> P2
  P3 --- REC

  classDef done fill:#d1fae5,stroke:#047857,color:#064e3b
  classDef todo fill:#dbeafe,stroke:#1d4ed8,color:#1e3a8a
  classDef gate fill:#ede9fe,stroke:#6d28d9,color:#3b0764
  classDef ext fill:#ffffff,stroke:#64748b,color:#334155,stroke-dasharray:3 3
  classDef eval fill:#fce7f3,stroke:#be185d,color:#831843
  classDef declined fill:#f3f4f6,stroke:#6b7280,color:#374151,stroke-dasharray:4 3
```

## Current state (true today)

- **The parser is a nightly service, and the knowledge index calls it.** The
  `DocumentParser` seam (Phase 1) and its Docling backend exist, and the
  production Compose file defines docling-serve as a batch its host timers run
  from 00:15 to 01:45 UTC (on the VM once `VM apply` applies it; the
  `VM check` `parser-window` check reports whether it has). Since Phase 2 the
  `knowledge-index` job parses evidence files through it, in that window.
  `DOC_PARSER_BASE_URL` is unset as shipped, and while it is no file is
  indexed. Production has it set since 2026-12-05, and the evidence files
  stored before that were enqueued by `scripts/knowledge-backfill.ts` on
  2026-12-10 (`docs/knowledge-store.md`).
- **Four of production's five evidence PDFs are searchable** (the
  `knowledge-index` check of 2026-12-22, run 50946605351), each with a page on
  every passage. The fifth is not indexed. A run that fails is not retried on
  another night by itself; `knowledge-backfill-preflight` names how the last one
  ended and `knowledge-backfill` queues it again (both `VM apply` actions the
  owner approves).
- **The fidelity eval runs nightly** (Phase 3). The `Parse fidelity` workflow
  parses the ten-document set through the seam at 03:10 UTC on a GitHub
  runner, holds D-L4-12's floors (a miss fails it after
  `PARSE-EVAL-NON-BLOCKING-UNTIL: 2027-01-04`), opens an issue on a miss or a
  failure, and stages an `inflect-parse-fidelity/2` record for a reviewed
  commit under `evals/parse/records/`. The first record is committed:
  `evals/parse/records/2026-12-04-docling-serve-1.38.2-stitch-1.json` (run
  47323877630 on `main`: headings 97.7%, table cells 99.2%, rows 96.6%, every
  floor met; 2,469 MiB peak).
- **Evidence files enter the index through the parser.** Evidence files are
  `FileRecord` rows (`docs/cloud-storage.md`); one held by a live evidence
  record, unless it was found infected, is parsed, guarded and cut into
  `sections@1` chunks: sections bound them, each table is one Markdown chunk,
  and each chunk carries its page and section path. Policies carry
  `PolicyVersion.contentText` (encrypted), cut by `paragraph@1`; vendor
  documents have an AI feature of their own (`src/app-layer/ai/vendor-doc/`).
- **Two chunkers.** [`weaviate.md`](./weaviate.md) Phase 2's plain paragraph
  chunker (`paragraph@1`) cuts policy text and a text file the parser cannot
  read; the section chunker (`sections@1`) cuts parsed files, under a revision
  that also names the parser.
- **Operational weight is a single VM** running eight services
  (`deploy/docker-compose.prod.yml`). RAGFlow's reference deployment is itself
  a Compose stack — the server plus Elasticsearch (or Infinity), MySQL, MinIO
  and Redis. That is roughly a second product's worth of infrastructure.
- **Legacy data, documents and questionnaire answers are untrusted input** by
  standing rule (legacy-access invariant 3; the guard sandwich G4). A parser
  output is more untrusted than its input, because it is text a model will
  read that no human wrote.

## Fit, and what is deliberately not adopted

**Adopted.** RAGFlow's **DeepDoc** parsing — layout analysis, table extraction,
OCR — through its HTTP API, as a *stateless parsing service*: a document goes
in, structured chunks come out, nothing stays. RAGFlow becomes one backend of
a `DocumentParser` seam.

**Not adopted, with the reason.**

- *RAGFlow's knowledge bases, retrieval, chat and UI.* Each is a second
  multi-tenant store with its own users, API keys and no RLS, holding tenant
  documents outside every isolation and encryption boundary the product has
  (G7). RAGFlow retrieval would also be a second funnel: a model reading from
  it would bypass `runGuardedTool` (G3).
- *RAGFlow's embedding models.* The retriever seam is the one place
  embeddings come from ([`nemotron-retriever.md`](./nemotron-retriever.md)),
  so residency is decided once (G1).
- *Letting documents persist in RAGFlow.* A dataset is created per parse job
  and deleted when the job completes, and a test proves RAGFlow holds nothing
  afterwards. RAGFlow's own storage (MinIO, Elasticsearch) therefore never
  holds tenant data at rest for longer than a job.

**The decision (D-L4-4).** The full RAGFlow stack is heavy for one VM and most
of it is refused above. Phase 0 sizes the *slim* image against the
alternative of a parsing-only service (IBM Docling, MIT, is the obvious
candidate) behind the same seam. The seam is the deliverable either way; the
backend is the owner's choice with the numbers in front of them.

## Roadmap (future direction)

### Phase 0 — Size it, and decide the backend

**Goal.** A parse-fidelity set and a measured footprint, so D-L4-4 is a
decision rather than a preference.

**Sub-phases.**
- [x] 0.1 Author a parse-fidelity fixture set under `tests/fixtures/parse/`:
      ten documents of the kinds the product actually holds — a policy PDF, an
      SoA table export, a vendor SOC 2 report excerpt (public sample), an
      ISO 27001 clause list, a scanned page for OCR, a questionnaire export —
      each with the expected tables and section headings as JSON. Done
      2026-11-27: ten synthetic documents (two scans for OCR, one in
      Bulgarian, a table across page breaks, two spreadsheets, a Word file),
      each written once in `scripts/parse-fidelity/fixtures.ts`, which yields
      both the file and its expected JSON; a unit test re-derives every
      expectation and checks every file against `manifest.json`.
- [ ] 0.2 Stand RAGFlow (slim image) up locally with its reference Compose;
      record memory/CPU at idle and during a parse, image digests, and the
      number of containers. **Not run, by decision.** D-L4-4 makes RAGFlow's
      measurement conditional on Docling failing, and D-L4-12 (owner,
      2026-11-27) keeps Docling with its one gap, tables continued across a
      page break, fixed in Phase 2 (2.5) rather than tried on RAGFlow.
- [x] 0.3 Stand a parsing-only alternative up the same way; same measurements.
      Done 2026-11-27: the `Parse fidelity` workflow starts docling-serve
      v1.38.2 (CPU, by digest) on a GitHub runner and samples its memory and
      CPU from start to the last document. Run 46022242747: image 2.07 GiB,
      healthy in 20 s, 781 MiB idle, 2,314 MiB peak while parsing, all four
      cores busy. Its first run (46015201223) measured the footprint and no
      fidelity: the client still sent docling-serve's retired `file_sources`
      field and every document was answered 422, fixed in #5991.
- [x] 0.4 Run both over the fixture set; score table-cell recall and heading
      recall. Done 2026-11-27, through the app's own `DocumentParser` seam:
      heading recall 97.7% (43/44), table-cell recall 91.3% (473/518), row
      recall 61.5% (72/117). 41 of the 45 missed rows are one document's: the
      Statement of Applicability whose table crosses page breaks came back as
      three tables.
- [x] 0.5 Write the D-L4-4 memo (implementation note) and the dependency
      governance entries for whichever images survive (digest-pinned, G5).
      Done 2026-11-27:
      [`2026-11-27-document-parser-decision.md`](../implementation-notes/2026-11-27-document-parser-decision.md).
      The image is digest-pinned in the workflow; its Compose service
      (Phase 1.3) falls under `tests/guardrails/runtime-image-pinning.test.ts`
      like every new image. The floors are D-L4-12.

**Prompt.**
```text
Context (main 3.338.0): inflect-compliance uploads evidence files (FileRecord, ClamAV-
scanned) and holds policy text (PolicyVersion.contentText, encrypted) but has no document
parser; weaviate.md Phase 2 chunks with a plain paragraph splitter. The production stack
is one VM with eight Compose services. The target names RAGFlow for layout-aware parsing.

Task: a sizing and fidelity note, docs/implementation-notes/2026-MM-DD-document-parser-
decision.md. (1) Create tests/fixtures/parse/ with ten representative documents and
expected tables/headings as JSON (public samples only). (2) Run RAGFlow slim via its
reference Compose and one parsing-only alternative (e.g. Docling) locally; record
containers, idle and parse-time memory/CPU, and every image digest. (3) Score both on
table-cell recall and heading recall over the fixtures. (4) Recommend a backend for the
DocumentParser seam in one paragraph, naming what the recommendation costs on the VM.

Constraints: no production change, no app dependency. Treat every parser output as
untrusted text. Fixtures must contain no customer content.

Done when: the note has the two measurement tables and the fidelity scores, and the
fixture set is committed with expected outputs.
```

**Hardening.** G5 (digests before adoption; Python stays in images), G11 (the
fidelity set is the parser's evaluation set from day one, hash-tied to the
backend version that produced the numbers).

**Done when.** Owner initials D-L4-4 in the master's decision table.

### Phase 1 — The `DocumentParser` seam

**Goal.** One interface, one backend chosen in Phase 0, one stub; the backend
runs on the VM, reachable only from `worker`.

**Sub-phases.**
- [x] 1.1 `src/lib/ai/parsing/`: `types.ts` (`DocumentParser.parse({ bytes,
      mime, filename }) → ParseResult`: a document `{ sections, tables, text,
      pages }` or a refusal naming one `ParseRefusalReason`; an empty parse is
      `EMPTY_DOCUMENT`, never a document), `docling-provider.ts` (D-L4-4's
      backend), `stub-provider.ts` (the deterministic paragraph chunker: text
      and Markdown only, everything else `UNSUPPORTED_MEDIA`), and `index.ts`,
      the one place a backend is chosen and the only importer of the Docling
      client.
- [x] 1.2 The Docling backend (adapted from RAGFlow's dataset lifecycle: a
      parsing-only service keeps nothing, so there is no dataset to delete):
      `POST /v1/convert/source` with the document base64-encoded and the
      `json` format only, through `inDeploymentRequest`
      (`src/lib/ai/in-deployment-service.ts`, G6 as amended by the owner on
      2026-11-12): http or https, every address the host resolves to inside the
      deployment (RFC 1918, loopback, IPv6 ULA) with the connection pinned to
      them, no redirect followed, one deadline covering the body, a byte cap
      that aborts rather than truncates. A public address is `EGRESS_REFUSED`
      before anything is sent. `DOC_PARSER_BASE_URL` is read by exactly one
      module (`parsing/index.ts`), which the SSRF egress guard derives from the
      tree. The tenant's file name is never sent. A partial
      conversion is `PARTIAL_PARSE`, never a smaller complete-looking document.
      An outage (`TIMEOUT`, `UNREACHABLE`, `UPSTREAM_UNAVAILABLE`) falls back to
      the stub with a WARN and a `fallbackFrom` label; every other refusal,
      `EGRESS_REFUSED` included, stands. A host that does not resolve is
      `UNREACHABLE`, not `EGRESS_REFUSED`: nothing was refused.
- [x] 1.3 Compose service for the backend, digest-pinned, worker-network only,
      no published ports; secrets in `.env.prod`. **A nightly batch, not an
      always-on service** (owner, 2026-11-13, D-CAP-1's smaller pieces): the
      service sits under a Compose profile so `up -d` never starts it; a host
      timer in the repo-canonical deploy set starts it at 00:15 UTC, waits for
      its health, and stops it at 01:45; the worker's indexing job drains the
      queued documents inside that window. Outside the window a queued
      document WAITS. The outage fallback to the paragraph stub (1.2) applies
      to a failure inside the window only, so the job must tell "not the
      window" from an outage and never index stub text for a document that is
      only waiting. Counted under the capacity budget's window rule. Note for it: the
      client is held to the in-deployment rule, not `safeFetch`, so a plain
      `http://docling:5001` on the worker network is what it expects — no TLS
      terminator and no `EGRESS_PRIVATE_CIDR_ALLOWLIST` entry. A URL naming a
      host that resolves outside the deployment parses nothing and says
      `EGRESS_REFUSED`. Done 2026-12-03: `docling` in
      `deploy/docker-compose.prod.yml` (docling-serve-cpu v1.38.2 by the
      digest Phase 0 measured, 3,072 MiB and 1.0 CPU at half weight) under the
      `parser` profile, on the internal `parser` network it shares with the
      worker alone; read-only root, scratch on tmpfs, no volume, no published
      port, no environment file (its one value, the optional key, is
      interpolated from `.env.prod`). The timers are `deploy/parser/`,
      installed by `apply.sh`'s host config set: the start refuses outside the
      window and waits for health, the stop REMOVES the container (`rm
      --stop`) at 01:45 and again hourly from 02:45 as a backstop. The
      `VM check` `parser-window` check reports both timers and fails when a
      parser container exists outside the window. `DOC_PARSER_BASE_URL` is in
      `deploy/.env.prod.example` without a value, so the app stays on the stub
      until the operator sets `http://docling:5001`. The "not the window"
      versus outage distinction belongs to the indexing job and lands with it
      in Phase 2.
- [x] 1.4 `src/env.ts`: `DOC_PARSER_BASE_URL`, `DOC_PARSER_API_KEY` (optional,
      empty = absent; absent = nothing external is constructed and the stub
      parses).
- [x] 1.5 Inventory row in `docs/sub-processors.md` in the "not a sub-processor
      — runs inside the deployment" style the `legacy-mcp` row uses, so the
      register is complete. Lands with 1.3, when there is a service to list.
      Done 2026-12-03: "Document parser (`docling`)".
- [x] 1.6 The "holds nothing" test, restated for a stateless backend: against
      the real service in the integration project, a parse leaves no file in
      the service's scratch volume or result store. Needs 1.3. Done
      2026-12-03, **in the Parse fidelity workflow, not the integration
      project**: the integration shards cannot carry a 2 GiB model image and
      its boot. `scripts/parse-fidelity/service.ts` starts the container from
      the Compose service itself (digest, read-only root, tmpfs, limits,
      environment), and `holds-nothing.ts` fails the job unless the root is
      read-only, there is no mount, the production healthcheck passes, two
      documents (a table, a scan) parse through the app's seam, and afterwards
      no file is left in any writable path and `docker diff` is unchanged. A
      second container with no network boots and parses a scan, which is what
      the internal network requires. The workflow is dispatched by hand, so
      the test runs when somebody runs it (its unreachable-before-merge entry
      says so).
- [x] 1.7 Parser output is untrusted (G4): `guardParsedDocument`
      (`src/app-layer/ai/parsing/`) scans the text AND every table cell through
      `guardUntrustedInput`, withholds on any review-required verdict, and is
      the only constructor of `GuardedParsedDocument`, the type a model-facing
      consumer accepts. Parsed text is never logged; a test runs every path
      with a sentinel and reads the log.

**Prompt.**
```text
Context (main 3.338.0; G6 as amended 2026-11-12): outbound calls to hosts outside the
deployment go through safeFetch, calls to a service run inside it go through
src/lib/ai/in-deployment-service.ts, and every new sink joins the SSRF egress guard's
population; the MCP client (src/lib/mcp/client/) is the house pattern
for a byte-capped, deadline-bounded HTTP read of an untrusted service; the Compose file is
repo-canonical and images are digest-pinned; docs/sub-processors.md is the register of
every external connection, including in-deployment services. Phase 0 chose the backend.

Task: add the DocumentParser seam. (1) src/lib/ai/parsing/{types,ragflow-provider|
docling-provider,stub-provider}.ts. (2) For RAGFlow: dataset create → upload → parse →
read chunks → delete dataset, all via the in-deployment dial, streamed and byte-capped,
under one deadline; a failure at any step still attempts the delete. (3) Compose services, digest-
pinned, worker-network only, no published ports. (4) DOC_PARSER_BASE_URL / _API_KEY in
src/env.ts, optional; absent = stub. (5) A register row in docs/sub-processors.md in the
"not a sub-processor — in-deployment" style. (6) Tests: "a parse leaves no dataset
behind", "a parser response over the byte cap is refused, not truncated", "a parser
outage returns the stub chunking with a WARN".

Constraints: the parser is only ever called from the worker (knowledge-index job). No
tenant-writable URL. Parser output is untrusted and is never logged row by row.

Done when: lint/typecheck green, the SSRF guard sees the sink, the three tests pass in
the integration project against the real service, and check-drift reports clean.
```

**Hardening.** G6 as amended (the in-deployment rule: one operator variable read by
one module, every resolved address inside the deployment, pinned, no redirect,
byte cap, deadline; the SSRF guard's in-deployment section), G8
(worker only), G9 (absent = stub), G5 (digests), G2's register (complete even
for in-deployment services). The delete-after-parse is the isolation
property; the test for it is the one that must never be weakened.

**Done when.** `knowledge-index` can call `parse()` for a `FileRecord`, and the
"holds nothing" test is green.

### Phase 2 — Wire parsing into the index pipeline

**Goal.** Evidence files and policy documents enter the knowledge index as
layout-aware chunks; tables survive as tables.

**Sub-phases.**
- [x] 2.1 `knowledge-index` ([`weaviate.md`](./weaviate.md) Phase 2) calls
      `parse()` for `FileRecord` sources (from storage) and uses
      the returned sections as chunk boundaries; tables become one chunk each
      with a Markdown rendering in `KnowledgeChunk.text`. Done 2026-12-04: an
      evidence file is indexable while a parser is configured, the row is
      STORED and not found infected, no newer version replaced it and a live,
      unarchived evidence record holds it (`services/knowledge-sources.ts`).
      The job reads the bytes outside its transaction, checks them against
      the row's SHA-256, parses, guards (G4) and cuts `sections@1` chunks
      (`lib/knowledge/section-chunker.ts`); it stores them only if the row
      still names those bytes. A table larger than 16,000 characters of
      Markdown is cut into row groups that repeat its header, and a file is
      bounded by the index's 2,000-chunk cap. A refusal on a text file falls
      back to the plain chunker, labelled `FALLBACK_PLAIN`; on any other file
      it fails the run as `PARSE_FAILED` (retried on an outage, its chunks
      kept), and every parse is counted on `knowledge_index.parse`. File runs
      are delayed into the parser's nightly window (00:30 UTC), and the worker
      sends Docling one document at a time (owner, 2026-12-12: two PDFs
      parsed at once took the 3,072 MiB container past its limit on two
      nights, and the retries, 30 s apart, met it reloading; a wait is
      bounded at 15 minutes and the retry backoff is now 120 s). A PDF is
      asked for five pages at a time (2026-12-28: a conversion's memory grows
      with its pages, and one past about 60 took the container over its limit
      by itself); it is whole or refused, and one of more than 400 pages is
      refused. With
      `DOC_PARSER_BASE_URL` unset nothing is enqueued and no file is read.
      Searched only by a caller who may download the file (`evidence.view`
      and `evidence.download` on the write tier; `evidence.download` per row
      for an API key).
- [x] 2.2 Chunk metadata: `page`, `sectionPath`, `kind: 'text' | 'table'` on
      `KnowledgeChunk`, so a citation can say "page 4, table 2". Done
      2026-12-04 (migration `20261204120000_knowledge_chunk_location`): two
      nullable columns and a defaulted one with CHECKs, RLS unchanged;
      `sectionPath` is document text and joins `text` in the encryption
      manifest. A `search_knowledge` hit carries them as `location`.
- [x] 2.3 The chunker revision (parser backend + version + chunk policy) joins
      the mount-gate revision key. Done 2026-12-04: the `chunker` term is
      `paragraph@1` while no parser is configured (every record so far keeps
      its key) and `paragraph@1;sections@1+docling-serve@1.38.2+stitch@1`
      once one is, so the gate refuses until a record measured under that
      parser lands. `DOCLING_SERVE_VERSION` is held equal to the image the
      Compose file and the workflow pin.
- [x] 2.4 Re-index on `FileRecord` replacement; delete chunks on file purge.
      Done 2026-12-04: a replacement enqueues the replaced file (which leaves
      the index, `REPLACED`) and the new one; a deleted or restored evidence
      record enqueues its file, and so did every scan verdict until uploads
      stopped being scanned (2026-12-26). The purge that reclaims a file's bytes deletes its chunks first,
      and their vectors go by cascade.
- [x] 2.5 Stitch a table continued across a page break back into one table
      before it is chunked (D-L4-12, owner 2026-11-27): consecutive tables on
      consecutive pages with the same column count, the later one either
      repeating the earlier one's header row (dropped when stitched) or
      starting with no header. Docling returned the fidelity set's two-page
      SoA as three tables with 5 of 46 rows whole; this is what lifts row
      recall over D-L4-12's 80% floor, and the parse-fidelity record is the
      test that it did. Done 2026-12-04 (`lib/ai/parsing/table-stitch.ts`,
      applied by the Docling client, so the index and the fidelity scorer
      read the same stitched tables). The record showed the SoA as one
      table, pages 1–3, 46 rows, and row recall unchanged: the 41 missing
      rows each lost one cell, `Required by risk R-1xx`, which the narrow
      column wraps at its hyphen and the parser joins as `R- 1xx`. The same
      module now joins a hyphen wrapped before a digit
      (`joinWrappedCellText`). Branch run 47288182322 (docling-serve v1.38.2): row recall 96.6% (113/117), table-cell recall 99.2% (514/518), heading recall 97.7% (43/44), every D-L4-12 floor met; the SoA 46/46 rows and 230/230 cells, one table over pages 1–3.

**Prompt.**
```text
Context (main 3.338.0 + Phases 1): the knowledge-index job chunks text with a plain
splitter and the DocumentParser seam exists. KnowledgeChunk is the Postgres system of
record (text encrypted), Weaviate holds vectors only. The search_knowledge mount gate is
keyed by a revision that includes the chunker.

Task: route FileRecord sources through parse(). (1) In knowledge-index, for FileRecord
sources read the stored bytes (post-ClamAV), call parse(), chunk by returned sections,
render tables as Markdown chunks with kind='table'. (2) Add page, sectionPath, kind to
KnowledgeChunk (migration, RLS unchanged). (3) Include parser backend+version+chunk
policy in the mount-gate revision key. (4) Re-index on file replacement; delete on purge.

Constraints: a parse failure falls back to the plain chunker with an outcome label,
never to an unindexed file nobody notices. Bound chunk count per document. Tests:
"a table in the fixture set becomes one table chunk with its cells", "replacing a file
replaces its chunks", "purging a file removes its chunks and objects".

Done when: the fixture set indexes with table chunks, citations in the assistant show
page and section, and the gate refuses until a new RAG record lands.
```

**Hardening.** G11 (chunker change = revision change), G8, G7 (unchanged
boundaries). The fallback-with-label rule matters: a silent parse failure is
an invisible hole in a tenant's knowledge.

**Done when.** A tenant's evidence PDF is cited by page in an assistant answer.

Whether production's evidence PDFs are in the index at all is asked with the
read-only `VM check` action `knowledge-index`, which counts them per size band
(indexed, indexed with a page on every passage, not indexed) and prints no
name, id or size of a file.

### Phase 3 — Table-aware grounding and the fidelity eval in CI

**Goal.** The fidelity set runs nightly against the live backend version and
produces a record.

**Sub-phases.**
- [x] 3.1 Nightly job `parse-fidelity` (workflow shape copied from `dast.yml`:
      boot the backend as a service container, run the fixture set, upload the
      report, auto-issue on regression, dated `PARSE-EVAL-NON-BLOCKING-UNTIL:`
      marker parsed by a guard — then blocking). Done 2026-12-04 by giving the
      existing `Parse fidelity` workflow a schedule (03:10 UTC) rather than a
      second workflow: it already started production's own container by
      digest and ran the set through the seam. The marker is
      `2027-01-04`; the floors step reads it from the workflow file, and
      `tests/guardrails/parse-eval-workflow-pinning.test.ts` fails CI the day
      after it. A failed run or a missed floor opens or comments on one issue.
      It is NOT on the product's evaluations switch (#5986): it makes no model
      call and spends nothing, and joining that set needs a new switch key and
      a migration, an owner decision. It runs no Jest, so it is outside the
      coverage partition.
- [x] 3.2 Record format shared with [`ragas.md`](./ragas.md): set + raw per-case
      scores + backend version, aggregates recomputed. Done 2026-12-04:
      `inflect-parse-fidelity/2` (`src/lib/ai/evals/parse-record.ts`) names the
      set by hash, the parser by `backendRevision` (the revision the knowledge
      index keys its chunker on) and image digest, and holds raw counts per
      document; `checkParseFidelityRecord` is strict, refuses a stored rate,
      score or verdict by name, an empty record and self-contradicting counts,
      and recomputes every figure. The nightly stages the record under
      `commit/evals/parse/records/<day>-<revision>.json` in its artifact;
      a committed one is re-read on every pull request.
- [x] 3.3 Table-aware answers: the assistant/agents receive table chunks as
      Markdown with the source reference; `guardUntrustedInput` scans them like
      any result (G4). Done 2026-12-04: Phase 2 already returned each table as
      one Markdown chunk with its `location` (page, section path, `kind:
      'table'`) and citation through `search_knowledge`, whose results pass
      `runGuardedTool` on every surface. `tests/unit/knowledge-search-tool.test.ts`
      now holds it: the text the model receives carries the whole table, its
      page, section and cited record, and an injection in a table cell trips
      the review latch.
- [x] 3.4 The nightly holds D-L4-12's floors (owner, 2026-11-27): heading
      recall at least 95%, table-cell recall at least 90%, row recall at least
      80%, each over the whole set. Reported from Phase 0 on
      (`PARSE_FIDELITY_FLOORS`, now in `src/lib/ai/evals/parse-record.ts`); a
      miss fails the job only once the `PARSE-EVAL-NON-BLOCKING-UNTIL:` date
      passes (`floorGate`). Done 2026-12-04; run 47301098525 met all three
      (97.7 / 99.2 / 96.6%).

**Prompt.**
```text
Context (main 3.338.0 + Phases 1–2): the parse-fidelity fixture set exists under
tests/fixtures/parse/ with expected outputs; the DAST workflow (.github/workflows/dast.yml)
is the house pattern for a nightly service-backed check with a dated non-blocking marker
that tests/guardrails/dast-workflow-pinning.test.ts parses; evaluation records recompute
aggregates from raw answers (flue/skills/evaluation-record.ts).

Task: a nightly parse-fidelity job. (1) .github/workflows/parse-eval.yml: start the
parser backend as a service container (digest-pinned), run the fixture set through the
DocumentParser seam, write a record {set hash, backend version, per-case cell/heading
recall}, upload it, open/update an auto-issue on regression. (2) A guard that parses a
PARSE-EVAL-NON-BLOCKING-UNTIL: <date> marker and fails once the date passes. (3) A TS
validator src/lib/ai/evals/parse-record.ts that recomputes aggregates and refuses a
stored passRate key.

Constraints: no customer data; seed fixtures only. The job uploads a coverage-shard
artifact only if it runs Jest — if it does not, keep it out of the coverage partition
and say so in the workflow comment (tests/guardrails/coverage-gate-population.test.ts
pins that partition).

Done when: the job runs green on a schedule, the marker guard is green with a date in
the future, and the record validator rejects a stored rate.
```

**Hardening.** G11 (records, recomputed), G10 (dated deferral the guard parses
— the DAST lesson: a marker nobody parses never turns red).

**Done when.** The first nightly record is committed and the marker date is
set.

## Evals for this framework

| What | How | Record |
| --- | --- | --- |
| Parse fidelity | table-cell and heading recall over `tests/fixtures/parse/` | nightly `parse-eval` record (Phase 3) |
| Holds-nothing | dataset list empty after every job | integration test (Phase 1) |
| Grounding quality with tables | Ragas context precision on table questions | [`ragas.md`](./ragas.md) |
| Footprint | idle/parse memory and CPU | Phase 0 note; alert on the VM |

## Updating the master

Flip the row on the master [Status board](../ai-architecture-roadmap.md#status-board)
per phase. If D-L4-4 chooses a backend other than RAGFlow, rename this file's
row in the master to the chosen backend and keep this document as the record
of why — the seam and phases are unchanged.
