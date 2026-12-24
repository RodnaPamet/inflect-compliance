# 2026-12-24 — Notes vault: storage, rules and search source

## Design

An administrator can keep one vault of Markdown notes in a workspace, so that
document search finds them. This change holds the storage, the rules and the
search source. It has no route and no page, and it is closed: an import is
refused while no evaluation record covers notes.

```
startNotesImport   folders, how many notes     → import id; replaces a running import, whose new notes go
addNotesBatch ×N   up to 25 notes, sentBefore
   screenNotes     path, folder, size, cleaning, then both guards over path + text
                   flagged as an order: leave the flagged passages out, scan the rest again
   one transaction vault lock → still the running import? → limits → store → count
   after commit    queue `notes-index` when a note the vault held changed
finishNotesImport  all arrived? any accepted? more than half lost?
   one transaction delete the notes this import did not name, and their chunks
   after commit    queue `notes-index`
cancelNotesImport  delete the notes this import brought
notes-index        25 changed notes a run, one after another, then queues itself
search_knowledge   source `KnowledgeNote`, only for people who may search evidence files
```

The archive is to be opened in the administrator's browser. The server is sent
the chosen notes only, and applies every rule again to what it is sent.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261224120000_knowledge_notes_vault/` | `KnowledgeVault`, `KnowledgeNote`, row security, CHECKs |
| `src/lib/knowledge/notes-vault.ts` | Limits, refusal codes, path rules, Markdown cleaning; pure, for the page too |
| `src/app-layer/services/note-screening.ts` | Every check on a note, and the text that is stored |
| `src/app-layer/repositories/NotesVaultRepository.ts` | The only writer of both tables |
| `src/app-layer/usecases/notes-vault.ts` | The six acts, their refusals and their audit rows |
| `src/app-layer/jobs/notes-index.ts` | Indexes a workspace's changed notes |
| `src/app-layer/services/knowledge-{sources,purge,backfill}.ts` | Notes as a source, and what a delete takes with it |

## Decisions

- **The search gate is the brake.** Asking for notes nobody can find would only
  store personal text. Deleting works whatever the gate says.
- **The administrator chooses the folders** (owner). A note outside them is
  refused by the server, by whole folder names. Nothing of a refused note is
  stored, only a count.
- **The verdict decides, not the guard mode.** In audit mode the guard admits
  everything. A flagged note stored then would stop every run that finds it once the
  mode changes.
- **An order costs the passage, not the note** (owner). The guard is strict:
  `System: Windows 11` is an order to it. With whole notes refused, 59 of 300 of this
  repository's documents were lost. Now none is, and in a second sample 32 of 300 lost
  57 passages between them. A flagged paragraph is taken apart into list entries, rows,
  quotes and `Label:` lines, never inside a sentence. What is left is scanned again as a
  whole, so an order spread over harmless passages still refuses the note. A secret
  always refuses it. Only the number of passages left out is kept.
- **A guard that does not answer fails the batch.** Refused instead, the notes would
  leave the vault at the finish, because of an outage.
- **A batch says how many notes came before it.** A refused note leaves no row, so
  the server cannot recognise a batch sent twice by its notes. Counted twice, an
  import with notes missing would look complete, and the finish would delete them.
  A digest of each refused path would work too, and would keep a trace of notes
  the workspace was told are not kept.
- **A repeated batch keeps what the first one stored.** A guard that is down the
  second time does not turn a stored note into a refused one. A note accepted only
  the second time leaves the refused count.
- **Nothing the vault held goes before the finish.** Notes missing from an import
  can mean a wrong file. The finish compares with the notes held before the import,
  not with the total, so many new notes do not hide the loss of the old ones.
- **A new import deletes the notes the unfinished one brought.** They were never
  part of a finished vault, and they may come from a folder ticked by mistake. Kept,
  they would pass the limits, and would count as held before and so hide a real
  loss. Cancelling deletes them too. An import that is only left keeps them until then.
- **The limits are asked of the running import.** That is what the finish leaves.
  Counting the notes on their way out would refuse a renamed folder in a full
  vault. The cost is that the tables hold up to twice the limit for a while.
- **A changed note is overwritten when its batch arrives.** Search does not return
  it until the index covers the new text, so the batch queues the index job. An
  import that is left unfinished leaves such notes changed, and found.
- **A new note is indexed only after the finish.** An administrator who sees the
  wrong folder and stops has made nothing findable.
- **The guards read the passages too.** The index drops a paragraph with no letter
  or digit and joins its neighbours, so an order split by a line of dashes is whole
  only in the passage.
- **A finish sent again queues the index again.** The first may have stopped between
  its commit and the queue. A job with nothing to do ends at once.
- **The hash of a passage is not keyed.** `KnowledgeChunk.contentHash` is shared by
  every source and compared in the vector store. For a one-line note it lets
  somebody with a copy of the database test a guess of name and text together. To
  decide before the vault opens, while no workspace has indexed notes.
- **Finish answers without the number removed.** A repeated finish must answer the
  same, and by then the number is only in the audit trail.
- **Erasure by hand** (owner). Nothing marks a note as being about somebody.
- **Who finds notes** (owner): `assertCanSearchEvidenceFileText`, which is Owner,
  Admin and Editor. No new permission.
- **Deploy order.** Two new tables that the previous build never reads. Both builds
  can run side by side. Rollback is to revert the application; the migration's
  header has the statements that remove the tables.
