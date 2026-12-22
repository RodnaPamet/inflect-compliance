# 2026-12-22 — When a stored file's bytes are deleted

## Design

Two rules, one for a workspace and one for a file.

**A purged workspace takes its stored files with it.** The tenant purge deletes
rows in one long transaction. After that commits, `deleteTenantStoredFiles`
deletes everything under `tenants/<tenantId>/` on every storage provider the
deployment can reach. Nothing touches storage inside the transaction, so a purge
that rolls back has deleted no file. A refused object is counted and logged. The
next daily run selects the same tombstone and asks for the same prefix again, so
no list of pending objects is kept anywhere.

**A file goes with its last holder.** `FileRecord` rows are shared: an upload of
identical bytes reuses the stored one, and vendor documents, control links, test
runs, evidence requests, external assessments and module documents point at them.
`stored-file-release.ts` is the only code that deletes a recorded file's bytes
because a record went away:

1. `claimUnheldFiles`, in the transaction that removes a holder: lock the file
   rows, read who still holds them, mark the rest `DELETED`.
2. `releaseClaimedFiles`, after the commit: delete the bytes, write one
   `DATA_PURGED` audit row, stamp `deletedAt`.

`DELETED` with no `deletedAt` therefore means "claimed, bytes may remain", which
is what the daily `finishFileReleases` retries. Attaching a file goes through
`FileRepository.holdForAttach`, a `FOR KEY SHARE` read that waits for a claim and
then refuses a `DELETED` file. A foreign key's own check takes the same lock.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/services/tenant-stored-files.ts` | The workspace sweep |
| `src/lib/storage/tenant-prefix.ts` | What counts as one tenant's prefix |
| `src/lib/storage/{types,local-provider,s3-provider,index}.ts` | `deletePrefix`, the providers in reach |
| `src/app-layer/usecases/tenant-purge.ts` | Calls the sweep after the commit; `storage` in its result |
| `src/app-layer/services/stored-file-release.ts` | Claim, release, and who holds a file |
| `src/app-layer/jobs/data-lifecycle.ts` | Evidence and file purges through the claim; `finishFileReleases` |
| `src/app-layer/repositories/FileRepository.ts` | `holdForAttach` |
| `tests/guards/stored-file-references.test.ts` | Every schema reference to a file is known to the claim |

## Decisions

- **By prefix, not by record.** Generated exports, report runs and import staging
  have no `FileRecord`, and the rows that name the others are gone after the
  commit. The prefix is complete and needs no ledger. The provider accepts only
  `tenants/<one segment>/`, so an id that begins with another id cannot match.
- **It does not reach back by itself.** Every tombstone is selected every day, so
  the first run after the deploy would also have deleted the files of every
  workspace purged before. A deleted file does not come back and nobody had seen
  that list. `STORED_FILES_PURGED_FROM` is the first day whose purges take files;
  an earlier workspace is named in the log and the job result
  (`storedFilesKept`) each day until somebody moves the date back.
- **Nothing under the prefix is exempt.** The only retained table that names a
  file is `AccessReview`, and its pointer is `SET NULL` when the purge deletes
  the `FileRecord` row. The campaign's frozen columns are the retained record.
- **Holders come from the live catalogue.** A new child table with a foreign key
  onto `FileRecord` holds its file from its own migration, whichever module owns
  it. References with no foreign key are listed by hand, and a guard derives them
  from the schema.
- **Holders are read outside row security.** A record the person removing the
  evidence may not see still holds the file. The read uses the owning connection
  and returns only which files are held.
- **A soft-deleted holder still holds**, because it can be restored.
- **When in doubt the bytes stay.** A plain reference counts whether it carries
  the file's id or its storage key. The cost of a wrong "held" is a file kept
  until the workspace is purged; the cost of a wrong "free" is a lost file.
- **A quarantined file is not claimed by removing a client item or a template.**
  Its record keeps the scanner's verdict on those bytes, so the same bytes are
  refused if they are uploaded again.
- **Bucket versions are the operator's.** On a versioned S3 bucket a delete hides
  the current object. The application does not list versions;
  `docs/cloud-storage.md` says what to configure.
