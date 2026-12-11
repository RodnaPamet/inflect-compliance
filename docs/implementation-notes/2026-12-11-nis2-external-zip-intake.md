# 2026-12-11 — ZIP intake for external NIS2 assessments

**Issue:** #6294 (epic #6286, step 1b)

## Design

An assessor can drop a client's evidence folder as one ZIP. It is stored as it
is and unpacked by a worker job, never in the request.

```
upload (.zip, any of application/zip, application/x-zip-compressed, or a .zip name)
  ──► storeScannedUpload as application/zip (size, virus scan, dedup)
  ──► Nis2ExternalAssessmentArchive PENDING + audit ARCHIVE_ADDED
  ──► enqueue nis2-external-unpack (FAILED ENQUEUE_FAILED if the queue refuses)

nis2-external-unpack
  ──► archive still PENDING, else nothing
  ──► uploader read again (resolveInitiatorContext): ACTIVE, admin tier
  ──► assessment still DRAFT; stored archive passes the scan gate
  ──► central directory: ≤ 1,000 entries, ≤ 500 MB declared
  ──► per entry: safe path, ratio ≤ 100:1, not a nested archive, a document type
  ──► bounded inflation (stops past the declared size)
  ──► takeNis2ExternalAssessmentFile — the upload's own intake
  ──► UNPACKED / FAILED, counts and every entry by path + outcome, audit ARCHIVE_UNPACKED
  ──► enqueue nis2-external-extract for each document taken
```

The safety helpers are the evidence bulk import's (`jobs/evidence-import.ts`):
`isUnsafeZipEntryPath`, `safeBasename`, `isLikelyZipBombEntry`,
`inflateEntryBounded` and `ArchiveSizeClaimError`, with its `MAX_ENTRIES` and
`MAX_UNCOMPRESSED_BYTES`. There is no second copy.

## Files

| File | Role |
| --- | --- |
| `prisma/schema/nis2.prisma`, migration `20261211100000_nis2_external_assessment_archive` | The archive table: RLS, composite FKs to the assessment and the file record, four CHECKs |
| `src/app-layer/usecases/nis2-external-assessment.ts` | `takeNis2ExternalAssessmentFile` (the shared per-file intake), archive staging, the detail view's archives |
| `src/app-layer/services/nis2-external-unpack.ts` | The unpack job's body |
| `src/app-layer/jobs/nis2-external-unpack.ts`, `types.ts`, `executor-registry.ts` | The job: one attempt, ERROR on FAILED |
| `src/lib/observability/integration-metrics.ts` | `nis2_external.unpack` counter, entry-count and duration histograms |
| `ExternalAssessmentDetailClient.tsx` | The dropzone takes `.zip`; an Archives section shows each archive and every file it did not take |

## Decisions

- **One intake for both paths.** A document from a ZIP goes through
  `takeNis2ExternalAssessmentFile`, the function an upload calls. So it is
  virus-scanned, refused by type, deduplicated by hash, and counted against
  the 500-file cap the same way. A second intake would drift.
- **The job acts as the uploader, read again.** `FileRecord.uploadedByUserId`
  is a required foreign key to a person, so the job's system principal cannot
  store a file. The job resolves the uploader's membership when it runs, as
  the evidence import does. If the uploader has left or lost the admin tier,
  nothing is unpacked (`UPLOADER_NOT_ACTIVE` / `UPLOADER_NOT_AUTHORISED`). It
  never falls back to a system context with borrowed authority.
- **Zero is never complete.** An archive from which no document was taken or
  found already present ends FAILED `NO_USABLE_ENTRY`. A CHECK holds it: an
  UNPACKED row must have added or duplicate files. An empty ZIP is the same
  failure.
- **A false size claim stops the archive, and keeps what came before.** Every
  check before inflation read the central directory. Once one claim proves
  false, nothing later in the archive is trusted (`SIZE_CLAIM_FALSE`). The
  documents already taken stay: each passed every check on its own.
- **Every entry is reported by its path in the archive**, sanitised and at
  most 255 characters, with `ADDED`, `DUPLICATE` or `REFUSED` and a code. The
  list is `entriesJson` on the row, at most 1,000 entries. Operating-system
  litter (`__MACOSX/`, `.DS_Store`, `._*`) is skipped, not reported.
- **Nested archives are refused by name, not unpacked.** One level is
  unpacked. A nested archive would multiply the bounds the outer checks are
  sized for.
- **A `..` path cannot reach the job.** JSZip resolves a `..` segment itself
  when it reads an archive. The path check still runs and refuses a backslash
  path, an absolute path or a drive prefix, which JSZip keeps as written.
- **One attempt.** A retry would find the documents it had already taken as
  duplicates and misreport the archive. To unpack again, the person uploads
  it again.
- **An archive already in the assessment is a duplicate**, the same rule as
  for a file, so dropping the same ZIP twice does not unpack it twice.
- **The archive's own `FileRecord` is kept** (RESTRICT), like a file's. It is
  the record of what was uploaded.
