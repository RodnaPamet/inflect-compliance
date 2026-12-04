# 2026-12-04 — Document parsing Phase 2: evidence files into the knowledge index

**Commit:** `feat/parser-index-phase2` (ragflow.md 2.1–2.5)

## Design

```
upload / replace / delete / restore / scan verdict  (after commit)
  └─ enqueueKnowledgeIndexForFiles       nothing while the index is off or no parser is configured
       └─ knowledge-index (FileRecord)   delayed into the parser window (00:30 UTC) when it parses
            tx 1  lock, read the row:    STORED, CLEAN, not replaced, a live unarchived holder?
            ── outside any transaction ─────────────────────────────────────────────
            bytes from the row's own provider, ≤ the parser's 20 MiB cap, SHA-256 = the row's
            parseDocument (Docling; the stub on an outage)  → stitched tables, joined cells
            guardParsedDocument (G4)
            sections@1: one chunk run per section, one Markdown chunk per table
            ── tx 2  lock, re-read: the row still names those bytes? reconcile ──────
            embed and store vectors, as for a policy
```

`KnowledgeChunk` gained `page`, `sectionPath` (encrypted) and `kind`. A
`search_knowledge` hit carries them as `location`, and cites the evidence
record that holds the file.

The retriever revision's `chunker` term names the parser once one is configured
(`paragraph@1;sections@1+docling-serve@1.38.2+stitch@1`), so configuring the
parser, or moving to another release, closes the mount gate until a record
measured under it lands. With no parser it is exactly `paragraph@1`, the key
every existing record carries.

## Files

| File | Role |
| --- | --- |
| `src/lib/ai/parsing/table-stitch.ts` | 2.5: stitch continued tables; join a cell's hyphen-wrapped identifier |
| `src/lib/ai/parsing/docling-provider.ts` | reads `column_header`, applies the stitch, `DOCLING_SERVE_VERSION` |
| `src/lib/ai/parsing/index.ts` | `deploymentParserRevision()` |
| `src/lib/knowledge/section-chunker.ts` | `sections@1`, Markdown tables, the revision terms |
| `src/app-layer/services/knowledge-file-chunks.ts` | bytes → parse → guard → chunks, with a label on every path |
| `src/app-layer/services/knowledge-sources.ts` | the `FileRecord` reader and citation |
| `src/app-layer/services/knowledge-index.ts` | the two-transaction file path, the three new outcomes |
| `src/app-layer/services/knowledge-search-revision.ts`, `knowledge-search-mount.ts` | 2.3 |
| `src/app-layer/jobs/knowledge-index-enqueue.ts` | `enqueueKnowledgeIndexForFiles`, the parser window |
| `src/app-layer/usecases/evidence.ts`, `jobs/av-rescan.ts`, `api/storage/av-webhook` | the enqueue points |
| `src/app-layer/services/evidence-blob-purge.ts`, `knowledge-purge.ts` | 2.4: a reclaimed file takes its chunks |
| `src/app-layer/policies/evidence.policies.ts`, `usecases/knowledge-search.ts`, `lib/mcp/tools/knowledge-tools.ts` | who is searched over file text |
| `prisma/migrations/20261204120000_knowledge_chunk_location` | 2.2 |
| `scripts/parse-fidelity/score.ts`, `run.ts` | table shapes and near-miss cell shapes in the record (numbers only) |

## Decisions

- **Stitching lives in the Docling client, not the chunker.** The scorer path
  is the seam, so the fidelity record measures exactly the tables the index
  chunks. Its revision (`stitch@1`) is part of the parser revision.
- **The page split was not what cost the rows.** The first branch run of the
  Parse fidelity workflow showed the stitched SoA as one table over pages 1–3
  with 46 rows and 5 columns, and row recall unchanged. Each of 41 rows had
  lost one cell, `Required by risk R-1xx`: Chromium wraps the narrow column
  after the hyphen and Docling joins the cell's lines with a space. The
  record now classifies missed cells by how close a reported cell came,
  counts only, and `joinWrappedCellText` joins a hyphen wrapped before a
  digit (an identifier's shape), never one before a word.
- **The parse runs between two transactions.** A parse takes minutes; no
  lock or connection is held across it. The second transaction stores the
  chunks only if the row still names the parsed bytes, otherwise the run is
  `SUPERSEDED`.
- **The fallback is to the plain chunker where there is plain text.** A text
  file the parser refused is cut by `paragraph@1` from its own bytes (through
  the stub, so it is guarded) and labelled `FALLBACK_PLAIN`. A PDF has no
  plain text to fall back to: the run fails `PARSE_FAILED`, named, counted on
  `knowledge_index.parse`, retried when the parser was down, and the file
  keeps the chunks it had (they are of the same bytes).
- **File runs wait for the parser's window.** docling-serve exists only from
  00:15 to 01:45 UTC, so a run that parses is enqueued with a delay to 00:30
  UTC; a run that only removes chunks runs at once.
- **No parser, no change.** With `DOC_PARSER_BASE_URL` unset nothing is
  enqueued for a file and the reader refuses `PARSER_NOT_CONFIGURED`, so the
  index holds what it held before Phase 2 and the gate's key is unchanged.
- **Search over file text is never wider than downloading the file.** A
  read-tier member may download only linked evidence, a per-row rule a search
  cannot apply without unreadable files crowding the hits; so file text is
  searched for callers holding `evidence.view` and `evidence.download` on the
  write tier, and the tool's row rule keys `FileRecord` hits on
  `evidence.download`. Narrowing only; no scope was added.
- **A table is one chunk, up to a bound.** Above 16,000 characters of
  Markdown it is cut into row groups that each repeat the header. The vector
  of a table chunk covers its first 512 tokens (the header and first rows);
  the hit returns the whole table.
- **Phase 2's "done when" is not met by this change.** It asks for an evidence
  PDF cited by page in an assistant answer, which needs the parser configured
  in production and a RAG record under the new revision. The diagram keeps
  Phase 2 blue until then.

## Fidelity

Through the seam, on the Parse fidelity workflow (docling-serve v1.38.2):

| Run | Heading recall | Table-cell recall | Row recall |
| --- | --- | --- | --- |
| 46022242747 (baseline, before Phase 2) | 97.7% (43/44) | 91.3% (473/518) | 61.5% (72/117) |
| 47286656384 (stitch only) | 97.7% (43/44) | 91.3% (473/518) | 61.5% (72/117) |
| 47288182322 (stitch + wrapped cells) | 97.7% (43/44) | 99.2% (514/518) | 96.6% (113/117) |

The remaining misses are small: two cells of the SoA spreadsheet export, one
cell each in the SOC 2 excerpt and the scanned BCP test, and the scan's title.
