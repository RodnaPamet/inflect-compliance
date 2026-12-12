# 2026-12-12 — The RAG eval measures production's revision, parser included

**Commit:** see the pull request ("feat(rag-eval): measure with Docling, one seed template as a parsed PDF").

## Design

Production sets `DOC_PARSER_BASE_URL`, so its retriever revision's chunker
term is `paragraph@1;sections@1+docling-serve@1.38.2+stitch@1`. The RAG eval
ran with no parser, so every record it wrote was for `paragraph@1`, a revision
production does not run, and the mount gate answered `NO_RECORD` there.

The eval now runs with the parser production runs:

```
rag-eval.yml   Docling from the Compose file's `docling` definition (scripts/parse-fidelity/service.ts start), on loopback
               DOC_PARSER_BASE_URL, STORAGE_PROVIDER=local, a CI-only AV_WEBHOOK_SECRET
corpus.ts      probe tenant:  the three seed templates as policies; the incident management policy is published
               answer tenant: two templates as policies, and the third as EVIDENCE:
                   generatePolicyDocumentPdf (probe tenant)  ->  uploadEvidenceFile (answer tenant)
                   ->  POST /api/storage/av-webhook (clean, signed)  ->  runKnowledgeIndexJob (Docling, sections@1)
                   ->  every ground-truth passage for that key must be in the parsed chunks, or the corpus refuses
```

Nothing else changes: the stages read the parser term through
`deploymentParserRevision()`, so the probe, the answers and the record are all
keyed by production's revision. The judge maps a `FileRecord` hit to the set's
key through the manifest, as it maps a policy's.

## Decisions

- **One template as a PDF** (owner, 2026-12-12, of three offered). The same
  text keeps every case and the set's hash, and the answer tenant still holds
  nothing else, so a refusal case's "the documents don't say" stays true. The
  incident management policy carries 17 of the set's 50 ground-truth
  references, so a real share of the answers comes through the parsed path.
- **The product makes the PDF.** The policy export is the path a customer
  takes, and it is pure Node (PDFKit). Exported from the probe tenant, where
  the policy is published first: the export stamps DRAFT on anything not
  published, and the parser would read the watermark as text. Building this
  found that the export's audit row failed its schema, so no export ever
  completed (#6327).
- **CLEAN through the product's AV webhook.** Indexing reads only CLEAN files,
  and the eval runs no ClamAV (3 GB and a signature download). The verdict is
  delivered as a scanner delivers it, signed with a secret that exists only in
  the job.
- **The passage check refuses, never guesses.** If Docling's text of the PDF
  lacks a ground-truth passage (after folding ligatures, typographic quotes and
  dashes, and Markdown marks), the corpus fails with a count. A record over a
  corpus that cannot answer its own questions would measure the parser's loss
  as the model's.
- **With no parser configured, nothing changes.** All three templates stay
  policies and the revision names no parser, as before; the integration tests
  that build the corpus without a parser are untouched.
