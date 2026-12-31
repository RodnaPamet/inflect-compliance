# 2026-12-24 — Notes vault: routes and page

## Design

The page where an administrator imports a ZIP of Markdown notes, sees what the
vault holds and deletes it, with the six routes it calls. The vault stays closed:
while no evaluation record covers notes, the page says why and offers only what
takes notes away, and its link on the Admin page shows only when a vault exists.
Storage and rules are in `2026-12-24-notes-vault-storage.md`.

```
in the browser                                     sent to the server
ZIP file     read the directory at its end         nothing
folders      nothing ticked at the start           nothing
check        unpack the ticked notes only          nothing
review       size, folders, known limits, "I agree"
start                                              POST /import          folders, count
sending      25 notes a request, in order          POST /import/batches  → an answer per note
                                                   POST /import/finish   → or "type the number"
result       what was refused, what was shortened  GET /  until search has read the notes
```

An answer that never arrives is asked for again with the identical request, and the
server counts it once. When that does not help, the page stops and the person goes on
from the same place or cancels.

## Files

| File | Role |
| --- | --- |
| `src/app/api/t/[tenantSlug]/admin/notes-vault/**` | Read, delete, start, batch, finish, cancel; each `admin.manage` |
| `src/lib/http/read-json-capped.ts` | A JSON body, refused once it is over a limit |
| `src/app/t/[tenantSlug]/(app)/admin/notes-vault/page.tsx` | The gate and the first read |
| `…/NotesVaultClient.tsx`, `VaultCard.tsx`, `DeleteVault.tsx`, `CancelImport.tsx` | What the vault holds, an import left open, delete and cancel |
| `…/ImportFlow.tsx`, `FolderTree.tsx`, `NoteLists.tsx` | The steps of an import and its result |
| `…/read-notes-zip.ts` | The ZIP reader |
| `…/notes-vault-import.ts` | Which files are notes, the outer folder, what a tick means; pure |
| `…/send-notes.ts` | The batches, the waits and what stops an import |

## Decisions

- **The ZIP is never sent.** The server cannot leave alone what it was never told
  about: the folders that are not ticked, and their names.
- **A small ZIP reader instead of JSZip.** JSZip 3.10.2 loads 30,000 entries from a file
  that states one, and lets `a/../b.md` replace `b.md` without a word, so the tree would
  not show what is sent. The reader takes the directory only when it agrees with itself,
  unpacks with the browser's own `DecompressionStream`, and stops at the first byte over
  the stated size. The browsers it needs are the ones the product's stylesheet already
  needs (Safari 16.4).
- **At most 5,000 folders with notes in them.** The file count alone does not bound them: 20,000
  paths of 400 characters name more than a million, and counting ticks over those stops
  the browser for a minute.
- **The review names what is held back.** "Work, without: Work/Private" is the one thing
  somebody who unticked a subfolder wants to see before sending.
- **Names without the UTF-8 mark.** One that is not valid UTF-8 makes every such name in
  the ZIP code page 866, which Windows writes for Bulgarian. A ZIP whose only names are
  short and happen to be valid UTF-8 is still misread, and the tree shows it.
- **An outer folder is taken off only when it holds `.obsidian`.** Otherwise the page
  asks. Notes are matched by path, so a guess that changes between two imports would
  remove every note and add it again.
- **An unticked subfolder is held back by the page.** The server takes a named folder
  with everything in it. So the page names the highest ticked folders and sends none of
  the unticked notes.
- **Texts stay in memory from the check to the sending.** What was reviewed is what is
  sent, also when the file on the disk changes.
- **An import cannot go on after the page is closed.** Its notes were only there. The next
  visit offers to cancel it, or to start one that takes its place.
- **The refused paths are only on the page.** Nothing of a refused note is stored, so the
  page says to copy the list.
- **Two typed confirmations.** The number of notes for an import that removes more than half
  of them, and the workspace's short name for deleting the vault. An undo of five
  seconds is too short for either.
- **A request budget of its own.** The largest import is 42 requests, close to the ordinary 60
  a minute. A second import within the minute waits as long as the 429 says. Cancel is
  on the ordinary budget, so an import that used up its own can be stopped.
- **The body's shape is checked in the usecase only.** One strict schema. A body that is not
  JSON gets fixed words, because the parser's message quotes the body and reaches the log.
- **No primary button.** The product's count of them is at its limit, and the page has one
  step at a time.
- **The limits are stated before the first note is sent** (owner): a password written as
  words is not recognised, Inflect cannot find later which notes are about a person,
  and found passages go to the AI provider unless the workspace keeps AI local.
- **GRC owns the route and the page.** An audit firm is refused at the edge, and a workspace
  with an explicit module policy gets a 404, as for the agent register.
