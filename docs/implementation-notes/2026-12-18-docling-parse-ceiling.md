# 2026-12-18 — Docling: a parse ceiling for real documents, and one conversion inside the parser

## Design

The night of 2026-12-18 parsed three evidence PDFs. Two indexed (16 and 3
chunks, every one with its page). The third, 482 KB, ran past the seam's
120 s request deadline on all three attempts (00:30:22, 00:34:22 and 00:40:22
UTC, each a `PARSE_FAILED (TIMEOUT)`), and nothing indexed it.

Two faults, one cause each:

- **The ceiling was a text parser's.** `DEFAULT_PARSER_LIMITS.timeoutMs`
  (120 s) is shared with the stub. Docling on the production parser's one CPU
  needs longer for a real PDF. A Docling request now gets
  `DOCLING_REQUEST_TIMEOUT_MS` (600 s): three attempts plus their backoff
  (120 s, then 240 s) fit inside the 00:30–01:45 window. An explicit
  `limits.timeoutMs` still wins.
- **One at a time held only in the client.** The seam's FIFO gate never sent
  two requests at once. But docling-serve's local engine runs two worker
  threads by default (`DOCLING_SERVE_ENG_LOC_NUM_WORKERS`), each loading its
  own models, and its documentation says a conversion whose caller gave up
  cannot be stopped. So a parse abandoned at the deadline ran on beside its
  retry: the same memory shape that OOM-killed the container on 2026-12-10/11.
  The service now runs ONE worker thread, so the parser queues the retry
  itself.

The parser is also told to stop a slow document before the client gives up:
`document_timeout` in every request and `DOCLING_SERVE_MAX_DOCUMENT_TIMEOUT`
on the service, both 570 s. A document past it ends as a `partial_success`,
which the seam refuses as `PARTIAL_PARSE`. That reason is not an outage, so
the job does not try a document that cannot finish three more times.

Two more ceilings had to move with it, or 600 s would have been 300 s:
`DOCLING_SERVE_MAX_SYNC_WAIT` (300 → 660 s, so the synchronous endpoint
outwaits the client), and undici's own `headersTimeout` / `bodyTimeout`
(300 s each by default), now off in `inDeploymentRequest`'s pinned Agent. The
caller's AbortSignal over the whole request was already the documented bound,
and every other caller's deadline is shorter than 300 s, so nothing else moves.

## Files

| File | Role |
| --- | --- |
| `src/lib/ai/parsing/docling-provider.ts` | `DOCLING_REQUEST_TIMEOUT_MS`, `DOCLING_DOCUMENT_TIMEOUT_S`; `document_timeout` in the request |
| `src/lib/ai/in-deployment-service.ts` | undici's per-phase timers off; the deadline is the one bound |
| `deploy/docker-compose.prod.yml` | one worker thread, a per-document ceiling, a longer sync wait |
| `tests/unit/document-parser-seam.test.ts` | the request's deadline and `document_timeout`; the ordering of the three ceilings |
| `tests/unit/ai/in-deployment-service.test.ts` | the Agent's timers are off |
| `tests/guards/deploy-compose-canonical.test.ts` | the compose values agree with the seam's constants |

## Decisions

- **600 s, not more.** A slow document holds the one-at-a-time gate for its
  whole deadline, and the next parse may wait 15 minutes
  (`DOCLING_QUEUE_WAIT_MS`), so the ceiling stays well under it. A test holds
  the order: document ceiling < request deadline < queue wait.
- **`document_timeout` is not part of the parser revision.** It changes
  nothing about a document that finishes, and one that does not finish is
  refused, never indexed. The revision still names what shapes an indexed
  document: the service version and the table stitch.
- **The compose change reaches production only through `VM apply`.** The
  nightly start script reads the live Compose file, so the change is applied
  (preflight, then apply) before the next window.
