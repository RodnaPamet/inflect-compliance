# 2026-12-26 — ZIP import of any size: the server side

**Commit:** the pull request that adds this note

## Design

The evidence ZIP import and the unpacking of a NIS2 assessment's archive each read
the whole archive into memory with JSZip, so both were held at 25 MB. They now
share one job over one reader, and neither holds more of an archive than its list
of files and the piece of the file it is at.

```
request ≤ 25 MB ─┐
                 ├─► ArchiveImport WAITING ─► job ─► RUNNING ─► DONE
upload in pieces ┘   (row and archive)        │        └──────► FAILED (reason)
                                              │
              list of files ─► judged ─► one file at a time:
              key on the row ─► unpack to the store, hashing ─► record + cursor, one commit
```

`docs/cloud-storage.md` ("ZIP archives") describes what it does; this note keeps
the reasons.

## Files

| File | Role |
|---|---|
| `src/lib/archive/zip-reader.ts`, `zip-names.ts` | The reader: list of files, ZIP64, Unicode and old DOS or Windows names, one entry as a stream |
| `src/lib/archive/entry-rules.ts` | What an entry may be, whoever imports it |
| `src/app-layer/services/archive-import.ts` | The job's work |
| `src/app-layer/services/archive-import-rules.ts`, `nis2-external-unpack.ts` | What each kind of import may hold, asks, and makes of a file |
| `src/app-layer/services/archive-import-{start,end,sweep}.ts` | The row's beginning and end, and the daily tidying |
| `src/app-layer/services/work-turn.ts` | The turn, shared with the job that finishes uploads in pieces |
| `src/app-layer/usecases/evidence-bulk-import.ts` | What the page asks |
| `prisma/migrations/20270225100000_archive_imports` | The table, its one-way trigger and its row security |

## Decisions

- **Our own reader, not a package.** What is wanted of a ZIP is small: the list,
  and one stored or deflated entry over ranged reads. Every package looked at wants
  a file on disk or the whole archive. It is about 400 lines, with a hostile case
  in the tests for each thing it checks.
- **The caps guard the disk and the time now.** 10,000 files and 1 TiB unpacked for
  evidence. 1,000 files for an assessment, which holds at most 500 documents. No cap
  on one file: it streams. On a local disk the free-room rule of uploads refuses
  first, long before 1 TiB.
- **A size that is not true ends the import.** Every check before unpacking reads
  the sizes the archive declares. One that is false makes the others worthless, so
  the entry is cut at its declared size and nothing after it is read. A wrong
  checksum is only that file's own damage, and the rest goes on.
- **Files sharing packed bytes are refused as a whole.** That is how a small archive
  unpacks to petabytes while every ratio looks ordinary.
- **The archive is deleted at every end, a refused one included.** Before, an archive
  whose import was refused stayed for an operator to try again, and nobody knew it
  was there. The person has it.
- **The key goes on the row before the first byte.** A worker that dies while writing
  otherwise leaves bytes that nothing names. A local write that is cut off leaves a
  temporary file beside its key, so the stores gained `dropUnfinishedWrite`.
- **The record and the cursor are one commit.** What follows a record (its control's
  automation, the knowledge index, reading a document) is asked again by the next
  run for the last record only, and each of those is safe to ask twice.
- **One archive at a time in the deployment.** Unpacking keeps a processor and the
  disk busy, and the worker has five places for every job of the product.
- **BullMQ's progress and job id are not the page's any more.** The row says how it
  stands, so an import can be found again after the page was closed, and the queue
  can lose the job without losing the import. The route's `jobId` is the import's id.
- **An import queued by the version before this is not continued.** Its job kept no
  record of how far it had come, so going on would add its files twice. It ends, and
  its archive is removed.
- **A failed archive may be uploaded to an assessment again.** It used to be a
  duplicate of itself, which left no way to repeat it after freeing room.
- **SharePoint documents and exports keep JSZip.** They are small and bounded.
