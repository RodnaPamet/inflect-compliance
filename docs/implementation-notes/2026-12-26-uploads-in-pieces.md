# 2026-12-26 — Uploads in pieces: the server side

**Commit:** the pull request that adds this note

## Design

Owner decision of 26 December 2026: uploads have no size limit. A request through
the app cannot carry a file of any size, so a file is sent as parts and recorded
afterwards. `docs/cloud-storage.md` ("Uploads in pieces") describes the API; this
note keeps the reasons.

```
start ─► StoredUpload OPEN ─► parts ─► complete ─► RECEIVED ─► job ─► DONE
                │                                      └──────────► FAILED (reason)
                └─► CANCELLED | EXPIRED
```

`usecases/evidence.ts`, `usecases/nis2-external-assessment.ts` and
`services/stored-upload.ts` each took bytes and wrote records in one function.
The second half is now a function of its own (`recordEvidenceFileInTx`,
`recordEvidenceReplacementInTx`, `recordNis2ExternalFileInTx`,
`recordStoredFileInTx`), which both ways of uploading call. The ordinary upload
behaves as before; its spare copy of a duplicate is now deleted after the commit
instead of inside the transaction.

## Files

| File | Role |
|---|---|
| `src/lib/storage/{types,local-provider,s3-provider,part-size}.ts` | Start, address or take, list, join and drop parts, on both stores |
| `src/app-layer/usecases/stored-uploads.ts` | The six acts, and `UploadDoor` |
| `src/app-layer/services/stored-upload-purposes.ts` | What a file may be for |
| `src/app-layer/services/stored-upload-finish.ts` | The job's work |
| `src/app-layer/services/stored-upload-sweep.ts` | The daily tidying |
| `src/app-layer/services/upload-disk-room.ts` | The reserve on a local disk |
| `prisma/migrations/20270224100000_stored_uploads` | The table, its one-way trigger and its row security |

## Decisions

- **The row before the store.** A process that dies between the two leaves a row
  that expires, never parts nobody knows of. The bucket's lifecycle rule for
  unfinished multipart uploads is the backstop.
- **The store's list decides, not the browser's.** `complete` compares every part
  with the length it must have. That also catches a part cut short.
- **The local join needs room for one part, not for a second copy.** Each part is
  copied to its place, flushed, marked and emptied. A join that died goes on at
  the first unmarked part, and two joins at once write the same bytes.
- **The reserve is min(10 GiB, a fifth of the disk).** Production's 50 GB disk
  also holds the database and the container images. Bytes announced by open
  uploads and not yet sent count as used.
- **Text with a CHECK for status and purpose, not enums.** A version that does not
  know a later purpose can still read the table.
- **A refusal is recorded, a fault is thrown.** Trying again changes nothing about
  a lost permission. A store that did not answer is worth eight tries, then the
  page's next look, then the daily job; after a week the upload ends as
  `FINISHING_FAILED`.
- **No audit rows for the row itself.** Every request for addresses moves its
  expiry. The record has the entries every upload has.
- **An archive for a NIS2 assessment stays with the ordinary upload**, because it
  is unpacked in memory.
