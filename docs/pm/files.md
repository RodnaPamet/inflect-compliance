# Files

Files on work items, comments, pages and checklists: how one gets in, how it is checked, who may read it and when it goes. The rules are owner decisions 448 to 465, 474 to 477 and 520, recorded in [ADR 0017](adr/0017-files-and-attachments.md). What an operator sets up is in [docs/deployment.md](../deployment.md), "Files".

## What the Platform holds and what the module holds

- **The Platform's**: the store (`src/lib/storage`, `STORAGE_PROVIDER`), the malware scanner (ClamAV, reached through `src/lib/storage/av-scan.ts`) and the encryption. The module has no store and no scanner of its own (decision 826).
- **The module's** (`prisma/schema/pm-files.prisma`): `StoredFile` (one row an object: its encrypted name, its detected type, size, hash and the answer of its check), `Attachment` (one row a placement), `FileUpload` (an upload in flight), `TenantFileUsage` (the stored and reserved bytes), `TenantFileSettings` (the workspace's limits and switch), `StoredFileRemoval` (objects waiting to be deleted, written by a trigger) and `AttachmentSearchVector` (the words of a file's name).
- **Closed unless `PM_FILES=1`**: every file route is a 404, no file job does anything and no page shows files. A production start refuses the switch without a staging volume (`PM_FILE_UPLOAD_STAGING_PATH`), a store and a scanner.

## What a file is attached to

| Parent | Placement | Who adds one |
|---|---|---|
| A work item | `LISTED` | `pm_work_items.edit` |
| A comment on an item | `LISTED` | the comment's author, while writing it |
| A page | `LISTED`, or `EMBEDDED` for an image in its text or on its canvas | `pm_pages.edit` |
| A comment on a page | `LISTED` | the comment's author, while writing it |
| One result of a checklist record, as evidence | `LISTED` | whoever may answer the check ([checklists.md](checklists.md)) |
| A completed checklist record | `GENERATED` | the system: the record's PDF |
| An electrical design page | `GENERATED` | the system: the documentation pack's PDF ([electrical.md](electrical.md)) |

The caps are in `src/lib/pm/files/attachments.ts`: 200 listed files an item or page, 200 embedded images a page, 20 files a comment and 20 a check result. The files of an intake email are not kept: the sender's text becomes the request, and its attachments are only counted ([intake.md](intake.md)).

## Limits (decision 453)

- **The deployment's ceilings**: `PM_FILE_MAX_BYTES` (100 MB a file unless set) and `PM_FILE_WORKSPACE_MAX_BYTES` (10 GB a workspace unless set).
- **The workspace's limits**, on Settings → Files (`/admin/pm/files`): each at or below the ceiling, never above; empty means the ceiling. A lower limit refuses new uploads only. The same page holds the switch that stops new files, and the usage.
- **Bytes are reserved** when an upload starts, on the workspace's counter row and under its lock, so two uploads that together pass the total leave one refused (413 `FILE_LIMIT_REACHED`). A guest's own uploads and files together stop at a tenth of that total ([guests.md](guests.md)).
- **Rates**, a person: 60 uploads started an hour and 600 chunks a minute (`PM_UPLOAD_START_LIMIT`, `PM_UPLOAD_CHUNK_LIMIT`).

## An upload

Uploads use the tus protocol (`@tus/server` on the server, Uppy's core and tus parts in the browser), in chunks of 5 MB, and resume after a lost connection.

1. **Start** (`POST /pm/uploads`, or the parent's own `…/uploads` route): the right to attach, the limits and the switch are checked, the bytes reserved. A request that the browser marks cross-site is refused (403 `CROSS_SITE_REFUSED`).
2. **Chunks** go to the staging volume, which the app and the worker share. Only the person who started an upload may add to it, read its offset or stop it; for anyone else it is a 404.
3. **Finish**: the file is made with the check `PENDING`, and attached, in one transaction. It shows as "Checking…" until its check answers.
4. An upload that nobody finishes is ended after 24 hours, and its reservation comes back.

A name is cleaned, cut at 255 characters and encrypted. It is in no log and no audit entry.

## The check (decisions 450, 454, 462 and 463)

`pm-file-check` runs on the worker, at most two at once (`src/app-layer/usecases/pm/file-check.ts`). Everything below reads one copy of the bytes, so what was scanned is what is stored.

- **The type** is read from the bytes, never from the name or the browser. Programs, installers and scripts are refused (`TYPE_REFUSED`), whatever their name says. An HTML file or an SVG counts as text: never previewed, only downloaded.
- **The scan** answers clean; malware found (`QUARANTINED`); or could not be checked (`UNCHECKED`: the scanner cannot look inside, or gave no answer after tries at 1, 5 and 30 minutes, 2 and 6 hours). A file is never called clean without a scan.
- **The store**: a clean file goes under the prefix `pm-files/`, a held one under `pm-held/`. Nothing under `pm-held/` is ever signed or streamed.
- The answer is written once (the trigger `stored_file_write_once`).

An available file rings the item's other watchers once an uploader, item and hour; a held one rings its uploader. Both are in-app only, with their own switches ([notifications.md](notifications.md)).

### A held file

- **Check again** (`POST …/recheck`, answered 202): anyone who sees the file may ask. `pm-file-recheck` scans the held bytes as that person. A clean answer makes the file available.
- **Allow this file** (`POST …/allow`, `pm_admin.allow_files`): a module Owner's own act, with a reason of 10 to 500 characters, kept encrypted. The audit entry `FILE_ALLOWED` is written before anything changes and says how long the reason is, never what it says. An allowed file is downloaded only, never previewed, and is never held again.
- A held file nobody allowed is removed after 30 days.

## Reading a file

- **Who**: whoever may read what it is attached to. A file on an item in a project that the reader does not see is a 404.
- **Which**: `assertServable` (`src/lib/pm/files/servable.ts`) stands in front of every byte. A file still being checked is a 409 `FILE_CHECKING`, a held one a 403 `FILE_HELD`, to every role.
- **Download** (`?as=download`) is audited (`FILE_DOWNLOADED`) and answered with a link that lives five minutes: the store's signed one, or, with the local store, a token bound to the person, who must still be signed in.
- **Preview** (`?as=preview`, `?as=thumbnail`): an image's copies, re-encoded as WebP without the original's metadata, at most 2,560 and 480 pixels (`pm-file-thumbnail`), or a PDF, drawn page by page with PDF.js (`src/components/pm/work-items/attachments/PdfPages.tsx`). The original of an image is never drawn. The app streams these itself, with a policy that stops a file from running as a page.

| Route | Key |
|---|---|
| `POST /pm/uploads`, `HEAD`, `PATCH`, `DELETE /pm/uploads/:uploadId` | `pm_work_items.view`, then the parent's own write key |
| `GET /pm/work-items/:id/attachments`; `DELETE /pm/work-items/:id/attachments/:attachmentId` | `pm_work_items.view`; the uploader or a module administrator removes |
| `GET /pm/files/:attachmentId`; `POST /pm/files/:attachmentId/recheck`; `POST /pm/files/:attachmentId/allow` | `pm_work_items.view`; `pm_work_items.view`; `pm_admin.allow_files` |
| the same under `/pm/pages/:pageId/…` | `pm_pages.view`, then the page's own keys |
| the same under `/pm/checklist-records/:recordId/…` | see [checklists.md](checklists.md) |
| `GET`, `PUT /pm/file-settings`; `GET /pm/file-usage` | `pm_admin.view`, and `pm_admin.manage` to change |

## Images in a page and on a canvas

A page's text holds the attachment's id and no address; a canvas's image holds `islestone-file:<id>` ([canvas.md](canvas.md)). PNG, JPEG, GIF and WebP only. The stripped copy is what is drawn, so an image shows once its check has passed and its copies are made. Taking an image out of the text does not remove the file: a version may still show it.

## Search by name (decision 452)

`GET /pm/search/files` finds work items by the names of their listed files and of their live comments' files; `GET /pm/search/page-files` finds pages. Both answer in the form of the item search and under the reader's visibility ([search.md](search.md)). Neither evidence of a check result nor a record's PDF is indexed. The contents of files are not searched.

## Removal and retention

- **Remove** is soft, audited (`ATTACHMENT_REMOVED`), and can be undone from the toast before it is sent. The nightly `pm-attachment-purge` deletes the row 30 days later, then the stored files that no attachment names.
- **The object** is deleted by the quarter-hour `pm-file-sweep`, from the queue that a trigger fills whenever a stored file's row goes, whatever deleted it. The sweep also queues again a check nobody is running and ends abandoned uploads.
- **What a stopped process left** on the staging volume before any row named it (a PDF being filed, an attachment or a CSV file an import was taking in) is deleted by the same sweep once it is 24 hours old, and by the imports' watchdog, which runs where only imports are open. It goes by the names the module gives such files, `pdf-<uuid>` and `import-<uuid>.part`, directly in the staging directory (`temporaryStagedPath` in `src/lib/pm/files/config.ts`), and touches nothing else there.
- **A signed section's evidence is frozen**: the trigger `check_result_attachment_frozen` refuses to add or remove one.
- **A purged workspace** loses its files through the Platform's purge hook (`src/app-layer/usecases/pm/file-tenant-purge.ts`).

The tests are `tests/integration/pm-files.test.ts`, `pm-attachments.test.ts`, `pm-page-attachments.test.ts`, `pm-file-allow.test.ts` and `pm-attachment-search.test.ts`, `tests/unit/pm/files-pure.test.ts`, and the guards `tests/guards/pm-file-servable-seam.test.ts`, `pm-attachments-client-seam.test.ts` and `pm-attachment-search-vector-write-seam.test.ts`.
