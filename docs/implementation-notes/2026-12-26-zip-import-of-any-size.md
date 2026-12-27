# 2026-12-26 — ZIP import of any size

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
| `src/app-layer/jobs/worker-stopping.ts` | Says that the worker was told to stop |
| `src/app-layer/services/work-turn.ts` | The turn, shared with the job that finishes uploads in pieces |
| `src/app-layer/usecases/evidence-bulk-import.ts` | What the page asks |
| `evidence/EvidenceImports.tsx`, `EvidenceBulkImportModal.tsx` | The person's imports on screen, and the form that sends an archive |
| `prisma/migrations/20270227100000_archive_imports` | The table, its one-way trigger and its row security |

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
- **Two archives at a time, one large one at most.** Unpacking keeps a processor and
  the disk busy, and the worker has five places for every job of the product. One
  place for all of them made a 1 MB import wait for a 200 GB one, because a turn is
  given up only between files. An archive is large past 25 MB, or once its list says
  it unpacks to more than 500 MB.
- **A lease, not only a turn.** The turn is a time and can lapse under a run that is
  alive, for example while the database is away. The next run then read the row,
  the first one recorded the file in between, and the next removed that file's bytes
  as a leftover. Now a run writes its own id on the row before it reads it, and every
  write asks for that id. As a second lock, an object some `FileRecord` names is
  never removed.
- **A run that finds the import is not its own any more removes what it just wrote.**
  An erasure in the middle of a long file removes the row, and with it the only name
  those bytes had.
- **4 GiB without 64-bit numbers is read, not refused.** The macOS Finder writes such
  archives, and a person learns of a refusal only after sending gigabytes. The
  directory's order and each file's own header are enough to undo what was lost,
  with a few reads for every 4 GiB. No archive made on a real Mac was tried: the
  tests make theirs by the format's rules.
- **No room is waited for.** Ending the import deletes the archive, and the shortage
  may be the person's own other upload. A day is long enough for somebody to free
  room and short enough not to hold the archive's own bytes for ever.
- **What a person typed beside the archive is encrypted** (`importOptions`), as it is
  beside any upload in pieces. The one-way trigger lets a key rotation write it again.
- **BullMQ's progress and job id are not the page's any more.** The row says how it
  stands, so an import can be found again after the page was closed, and the queue
  can lose the job without losing the import. The route's `jobId` is the import's id.
- **An import that was running when this was deployed is not continued.** Its job kept
  no record of how far it had come, so going on would add its files twice. It ends,
  and its archive is removed. One that still waited in the queue is given a row and
  imported.
- **A failed archive may be uploaded to an assessment again.** It used to be a
  duplicate of itself, which left no way to repeat it after freeing room.
- **SharePoint documents and exports keep JSZip.** They are small and bounded.
- **The page shows imports, not the one it started.** An archive in pieces becomes an
  import minutes or hours after the form closed, maybe on another day. So the form
  lists what the person has under way, whoever started it from wherever, and the
  evidence page says that something is going on. The list carries counts only: the
  files left out can be hundreds, and are asked for when somebody opens them.
  The unfinished ones are read apart from the ended ones: read together and cut at
  twenty, a long import fell off the list behind twenty short ones begun after it.
- **An archive that arrived is not "Saved" in the uploads panel.** Its files are not
  records yet, and a person who read "Saved" would look for them in the table.
- **`useTenantSWR` asks a function `refreshInterval` after every answer.** SWR asks it
  once, when it mounts, before there is an answer, so "poll while one is under way"
  never began. The assessment's page and its evaluation were written that way and
  stood still until the person came back to the tab.
- **This migration names all eight purposes of an upload in pieces.** Two branches
  each rewrote the CHECK with their own additions, which merges without a conflict and
  leaves the later list in force. `tests/integration/stored-upload-purposes-check.test.ts`
  holds it equal to `STORED_UPLOAD_PURPOSES`.
