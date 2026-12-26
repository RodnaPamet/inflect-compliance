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
instead of inside the transaction, and a replacement now reads the version it
follows under a lock, so two at the same moment chain instead of losing one.

## Files

| File | Role |
|---|---|
| `src/lib/storage/{types,local-provider,s3-provider,part-size}.ts` | Start, address or take, list, join and drop parts, on both stores |
| `src/app-layer/usecases/stored-uploads.ts` | The six acts, and `UploadDoor` |
| `src/app-layer/services/stored-upload-purposes.ts` | What a file may be for |
| `src/app-layer/services/stored-upload-finish.ts` | The job's work |
| `src/app-layer/services/stored-upload-turn.ts`, `src/app-layer/jobs/put-back.ts` | How many are finished at a time, and the way back to the queue |
| `src/app-layer/services/stored-upload-sweep.ts` | The daily tidying, and what an erased person left |
| `src/app-layer/services/upload-disk-room.ts` | The reserve on a local disk |
| `prisma/migrations/20270224100000_stored_uploads` | The table, its one-way trigger and its row security |

## Decisions

- **The row before the store.** A process that dies between the two leaves a row
  that expires. One that dies after the store answered and before its reference is
  saved leaves an unfinished upload that no row names. It holds no bytes, because
  no part address was given yet, and only the bucket's lifecycle rule removes it,
  so that rule is a condition of the switch. A save that fails, or a person who
  cancels in between, has it dropped at once.
- **The row outlives an erased sender.** It is all that names the bytes, so the
  foreign key is SET NULL and not CASCADE. `removeUploadsWithoutSender` ends,
  clears and deletes such rows after the erasure commits, and the daily sweep
  repeats it for bytes the store kept.
- **Two finishing jobs at a time, one of a workspace.** Five large files together
  would hold every place of the shared worker. The turn is a time on the row,
  moved on while the job works, so a dead worker gives it back within two minutes.
  Waiting jobs go back with a delay that grows with their number, because the
  worker takes 50 jobs a minute in all and their asking must not use that up.
- **The store's list decides, not the browser's.** `complete` compares every part
  with the length it must have. That also catches a part cut short.
- **The local join needs room for one part, not for a second copy.** Each part is
  copied to its place, flushed, marked and emptied. A join that died goes on at
  the first unmarked part. Two joins at once write the same bytes, and one that
  opens its file after the other has finished stops there.
- **The reserve is min(10 GiB, a fifth of the disk).** Production's 50 GB disk
  also holds the database and the container images. A start counts what is left of
  the person's own uploads, and of other people's no more than they have sent:
  announcing is free, so counting it in full let one person refuse everybody else.
  Two people may then both be let in for the same room, and the later parts of one
  are refused; that upload can go on once there is room.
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
