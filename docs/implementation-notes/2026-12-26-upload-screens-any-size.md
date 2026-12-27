# 2026-12-26 — Uploads of any size: the shared uploader and the staff screens

**Commit:** see the branch `claude/infleqt-audit-5-upload-screens`

## Design

The page's half of `docs/cloud-storage.md`, "Uploads in pieces".

```
page ── goesInPieces(file)? ── no ──► the request it always sent
              │ yes
              ▼
   sendInPieces ──► POST /uploads (refusal shown in the form)
              │ accepted: the form is done
              ▼
   upload-queue (the tab's) ──► PieceTransfer ──► parts, seal, wait for the record
              │                                          │
     UploadsHost / UploadsPanel                    onUploadSaved ──► pages read again
```

A page loads `any-size.ts` alone. The queue, the sender and the panel are one
lazy step away, because most visits never send a large file and the per-route
bundle budgets are close to their limits.

## Files

| File | Role |
|---|---|
| `src/lib/upload/any-size.ts` | The threshold, the hand-off, what the browser remembers |
| `src/lib/upload/piece-transfer.ts` | One file: parts, retries, what stops it |
| `src/lib/upload/upload-queue.ts` | The tab's files, and those left unfinished |
| `src/components/upload-panel/*` | The host in the shell and the panel |
| `src/components/ui/FileDropzone.tsx` | No cap (`null`), and a row whose upload goes on elsewhere |

## Decisions

- **The form does not stay open for the upload.** It waits only until the server
  has accepted the start, which is where a permission, a full disk or too many
  unfinished uploads are refused. After that the file belongs to the tab, so a
  person can leave the page. The alternative, progress inside each form, would
  have lost the file on every navigation.
- **The retention date goes with the upload.** The ordinary path sets it with a
  second request once the record exists. Here the record is made later, in a job,
  so the date is one of the upload's details and is written with the record. It
  takes `evidence.edit`, as the second request does.
- **Failures are told apart by who can act.** A lost line, a busy server and a
  lapsed address are the page's to deal with and are retried without end. What a
  person must do something about stops the file and says so. A file moved or
  changed on disk fails exactly like a lost line, so one byte of it is read after
  a failure to tell them apart.
- **The unfinished list asks nothing by default.** The host is on every page, so
  it asks the server only when this browser began an upload whose end was not
  seen. One begun on another computer shows when it stands in the way of a new
  one.
- **Tabs share the list and the hold.** The list of what this browser left
  unfinished is changed one upload at a time, because each tab knows only its own.
  A tab holds an upload (a Web Lock) only while it is sending it. Paused, or
  waiting for its file, it lets go, so the tab in front of the person can go on;
  the first one asks the server again before it sends anything more.
- **The keyboard is handed on.** A row has one main button whose act changes with
  the phase. When what had the focus is gone, the panel's heading gets it, or the
  page's `<main>` when the panel is gone too. Browsers report neither a removed nor
  a disabled button losing the focus, so the panel counts as having it until
  something else takes it.
- **On a phone the page ends above the panel.** The panel says how tall it is
  (`--uploads-panel-height`) and `globals.css` gives the page that much room.
- **No preview above 25 MB.** The gallery and the details panel load a picture or
  a PDF without being asked, which for a large file is a download nobody wanted.
