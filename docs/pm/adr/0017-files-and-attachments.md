# 0017 — Files and attachments

> **Status: historical record, kept as a decision record of the PM module.**
>
> - **From:** Islestone, `docs/adr/0017-files-and-attachments.md` at commit `6c37e76` (2026-12-18). The text below is Islestone's, unchanged but for what is marked "Left out". [How to read these records](../README.md#how-to-read-a-citation).
> - **Here:** **Changed by decision 826**: the store and the malware scanner are the Platform's, one of each. The rules for attachments, limits, types, held files and serving hold. Closed until an operator sets `PM_FILES=1`. As built: [files.md](../files.md); to operate it: [docs/deployment.md](../../deployment.md), "Files".
> - **No longer applies:** Islestone's own bucket, scanner and sizes (points 2 and 3 of the decision), the settings' names (`PM_FILE_MAX_BYTES`, `PM_FILE_WORKSPACE_MAX_BYTES`), and an intake email's attachments (point 8), which are counted and not kept.
> - **Left out:** how Islestone's servers and accounts were set up.

Status: Accepted (owner decisions 448 to 465, 2026-12-03): the words File, Attachment, Upload, Preview, Quarantined, Could not be checked, Allow this file, File limits and Usage; files in a bucket reached through its S3-compatible API with a key of its own, created by the operator; ClamAV [left out: how it was set up]; the store's encryption at rest only, names encrypted under the workspace's key; **names searched through their stemmed words (452, a departure from the recommendation; ADR 0008 amended)**; deployment ceilings of 100 MB a file and 10 GB a workspace, lowered per workspace; any type but executables and scripts, detected from the bytes; verified senders' email attachments; the parent's keys; images inline in pages and canvases; thumbnails and previews stripped by the worker, originals kept; downloads by a 300-second signed URL, previews from the app; pdf.js with scripting off; an Owner's allowance for a held file, else removal after 30 days; images in item text with 4.1g; four pull requests; amended by owner decisions 469 and 474, 2026-12-03 (ADR 0018): two more parents, a check result and a checklist record, and the `GENERATED` placement ("Amendment for roadmap 4.5")

## Context

Roadmap 4.4 asks to "port the storage layer (S3 and local providers, signed URLs, antivirus scan) and add attachments on items, comments and pages with Uppy resumable uploads, previews for images and PDFs, and per-plan size limits." Hardening H4 adds upload tests for type spoofing, oversized files, a malware test file quarantined, and signed URLs that expire.

The porting map is `docs/porting/maps/4.4.md`. Its open questions 1 to 18 were decided by the owner as decisions 448 to 465, with question N as decision 447 + N (`docs/HANDOFF.md`). Every recommendation was taken except question 5 (decision 452, option B).

- **Verified** (Islestone at `feb1c34`).
  - Islestone has no storage, upload or scanner code.
  - Caddy refuses bodies over 10 MB and sends `X-Frame-Options: DENY`. The content security policy has `object-src 'none'`.
  - `Comment.workItemId` is NOT NULL until 4.1d.
  - [Left out: the size of Islestone's server and what its backup held.]
  - `docs/sub-processors.md` does not yet list Google Cloud.
  - The vocabulary guard strictly bans Size, Plan, Quota, Claim, Blob, Reference, Folder, Note, Message, Pass, Release and Archive in schema identifiers.
- **Verified** (inflect-compliance at `5528464fc54a8681956f3b9ce23ca9c075f0420e`, BUSL-1.1, copying allowed by ADR 0001 D1).
  - `src/lib/storage/` holds a provider interface, an S3 and a local provider, a 300-second signed-download policy and a clamd INSTREAM client.
  - Around them sit an inline scan, a rescan job and a quarantine lift under `admin.tenant_lifecycle`.
  - It trusts the declared MIME type, buffers whole objects before writing, and previews PDFs in an `<object>`.
- **Verified** (npm registry and tarballs, 2026-12-03).
  - These packages are MIT: `@uppy/core`, `@uppy/tus`, `tus-js-client`, `@tus/server`, `@tus/file-store` and `file-type`.
  - These are Apache-2.0: `pdfjs-dist`, the AWS SDK packages and `sharp`.
  - `combine-errors` 3.0.4, reached through `tus-js-client`, declares no licence and ships MIT text (ADR 0007 E14).
  - `sharp`'s prebuilt libvips is LGPL-3.0-or-later, exempted by ADR 0007 E1 at 1.3.4.
  - `@uppy/react` pulls two Google picker packages as required peers, and is not taken.

## Decision

1. **Words** (decision 448). File (`StoredFile`), Attachment (`Attachment`), Upload (`FileUpload`), Preview, the check (`FileCheck`: Checking, Available, Quarantined, Could not be checked), "Allow this file", File limits (`TenantFileSettings`) and Usage (`TenantFileUsage.byteCount`), as ADR 0006's "File words of sub-phase 4.4" records. No identifier says Size, Plan, Quota or Release.

2. **Where files live** (decision 449). One `StorageProvider` interface with an S3-compatible provider and a local one, ported from inflect. [Left out: which bucket, where, and under which account.]
   - **The operator creates the bucket, the account and the key; Islestone never does.** The steps are in `docs/deployment.md`, "The file bucket".
   - The bucket is private with uniform access, and soft delete is the recovery window for files.
   - Production refuses the local provider unless an operator says so on purpose, and refuses the S3 provider without all its values.
   - Object keys are `tenants/<tenantId>/files/<yyyy>/<mm>/<id>` and hold no name.
   - Google Cloud joins `docs/sub-processors.md` as hosting, storage and backups.

3. **Checking** (decision 450). Every upload is staged, checked for malware by ClamAV, hashed and typed from its bytes in the worker. Only then is it moved into the store.
   - [Left out: how Islestone ran ClamAV.]
   - Its stream and file limits equal the deployment's per-file ceiling, with `AlertExceedsMax` and `AlertEncrypted` on.
   - There is one mode, strict:
     - an unchecked file is never served, and a synthetic "clean" is never stored;
     - a failing scanner stops new uploads, never the service of checked files;
     - a fake scanner exists only beside `NEXT_TEST_MODE=1` and is refused in production.

4. **Encryption** (decision 451). The bytes rely on the store's encryption at rest. The file name and an allowance's reason are in the encryption manifest under the workspace's key, so both key rotations reach them through the existing sweeps.

5. **Searching names** (decision 452, **option B, a departure from the recommended A**). Names stay encrypted, and the stemmed words of every listed attachment's name, on a work item, a comment or a page, are searched.
   - **Storage.** They live in `AttachmentSearchVector`, a sibling of `SearchVector` and `PageSearchVector`.
   - **Writing.** They are written only through `SearchVectorRepository`'s seam in `islestone_bg_en` and normalised by `fileNameSearchText`.
   - **Reading.** They are read only through the scoped SECURITY DEFINER function `search_attachment_names`, on decision 245's pattern and bounded as decision 250's content matches are.
   - **Hits.** A hit is always shown through its parent (the palette's `matchedIn: 'attachment'`, the list's `q`, page results), never on a file whose parent the caller cannot read. Snippets are the decrypted name, built at read and never stored.
   - **Lifetime.** A person's removal deletes the vector; a purge or a workspace's deletion cascades it. The nightly rebuild reaches it.
   - **What stays out.** Intake attachments and embedded images are not indexed. `SEARCH_VECTOR_REVISION` is not bumped.
   - **The cost.** **The stemmed words of those names are readable in the database, its dumps and its off-host backups**, as decision 124 accepted for descriptions (ADR 0008, amended).

6. **Limits** (decision 453). "Per-plan" means per workspace under deployment ceilings until 8.1 builds plans.
   - The ceilings are `FILE_MAX_BYTES` (100 MB by default) and `FILE_WORKSPACE_MAX_BYTES` (10 GB by default).
   - A workspace admin may lower either in Settings → Files.
   - An upload reserves its bytes on the workspace's usage row when it starts, and over the limit it is refused 413.
   - 8.1's plans will set each workspace's ceiling.

7. **Types** (decision 454). Any type may be attached except executables and scripts, detected from the bytes or named by extension. The stored type is the detected one, never the declared one.
   - Previews exist only for PNG, JPEG, GIF, WebP and PDF; never SVG.
   - Every download is `Content-Disposition: attachment` with `nosniff`.

8. **Intake email** (decision 455). A verified sender's attachments, at most 10 per email within the per-file limit, become checked attachments of the request, and are copied onto the item on accept. The rest are counted as before. Public forms take no files.

9. **Keys** (decision 456). An attachment takes its parent's keys.
   - Reading needs the parent's view key and visibility.
   - Attaching and removing need `work_items.edit`, a comment's author, `pages.edit` or `intake.triage`.
   - Settings → Files is `admin.manage`, and an allowance `admin.tenant_lifecycle`.
   - No new permission domain.

10. **Inline images** (decision 457). A page gains an image node and a canvas tldraw's `image` shape, in 4.4c.
    - Each names an embedded attachment of the same page or canvas by id, never a URL or a `data:` URI. The collaboration server refuses anything else.
    - Embedded attachments live as long as their page or canvas, so versions and snapshots that name them keep working.

11. **Thumbnails and location** (decisions 458 and 459). The worker makes a WebP thumbnail and a preview copy with `sharp`, every metadata field stripped.
    - The original is kept byte for byte and handed out only by a download.
    - A photo that carries a location is marked, so its uploader can remove it.
    - `sharp` stays at 0.35.5, so ADR 0007 E1's libvips pins hold. 4.4b re-reads E1's entries for the worker's direct use; the allowlist is not widened.

12. **Serving** (decisions 460 and 461). One read route checks the session, the parent's key and visibility, the attachment and the file's check.
    - A download is then a 302 to a URL signed for 300 seconds, minted per request and never stored.
    - A preview streams from the app's own origin with its own sandboxed content security policy, so the page's policy names no bucket.
    - PDFs render through pdf.js with eval and scripting off and a self-hosted worker. There is no frame and no `<object>`.
    - The page policy gains only `blob:` in `img-src`.

13. **Held files** (decisions 462 and 463). A file whose check found malware is Quarantined; one the scanner could not read is "Could not be checked". Both are served to nobody.
    - Their bytes are kept under a held prefix the signer refuses.
    - Anyone who sees the file may ask for a re-check.
    - An Owner may "Allow this file" with a reason, audited before the write.
    - A held file not allowed within 30 days is removed.

14. **Images in item text** (decision 464) wait for 4.1g's rich-text item format.

15. **Removal.** Attachments are soft-deleted through the undo toast and purged after 30 days.
    - A trigger on `StoredFile` records every deleted file's objects in a removal queue, cascades included, and a job deletes them from the store.
    - Uploads in flight expire after 24 hours and return their reservation.

16. **Delivery** (decision 465). Four pull requests:
    - 4.4a: storage, checking and the model;
    - 4.4b: uploads and attachments on items and comments, with previews and the search over names;
    - 4.4c: pages and canvases, and the search function's page branch;
    - 4.4d: intake email attachments.

### Amendment to ADR 0016

Decision 457 amends ADR 0016 ("Canvas"): `image` assets and shapes naming an embedded attachment of the same canvas, the image types, and the end of decision 388's "no images until 4.4". The amendment is recorded in ADR 0016, "Amendment for roadmap 4.4".

### Amendment for roadmap 4.5 (decisions 469 and 474, ADR 0018)

The checklists of 4.5 amend this ADR: the attachment's parents gain `CHECK_RESULT` (evidence) and `CHECKLIST_RECORD` (the PDF), and its placement `GENERATED`, written only by the PDF job and never removable by a person; a check result's attachments are frozen with its checklist record or section. A check result's evidence and a checklist record's PDF are attachments like any other: stored through the upload path and checked by the malware check (a `GENERATED` file gets no synthetic clean result), read under their parent's keys.

## Consequences

- **Memory.** [Left out: the size of Islestone's server.] ClamAV's checks wait during each signature reload, a minute or so a few times a day.
- **Operator work and backups.** Files depend on an operator-created bucket and key, rotated by hand, and on the store's S3 interoperability. Backups of files are the bucket's soft delete, and the restore drill checks that every stored file still resolves.
- **Search.** File names are searchable, and their words are plaintext in dumps and backups. The names themselves are not.
- **Unread files.** A file the scanner cannot read waits for an Owner. Encrypted archives are attachable but held.
- **Staging.** It is a volume shared by one app container and the worker. A second app container needs shared staging first.
- **Licences.** `combine-errors` needs ADR 0007 E14. `sharp`'s direct use needs E1's entries re-read.

## What would change this decision

- A second app container: staging moves to `@tus/s3-store`.
- 8.1's plans: ceilings per workspace from the plan.
- A customer requiring files unreadable to the bucket's administrator: per-file envelope encryption (the map's question 4, option B), at the cost of signed downloads.
- A customer forbidding plaintext name words in backups: decision 452 revisited.
- Uploads through public forms with their own caps.
- 4.5's evidence and 4.6g's datasheets widening the attachment's parents.

## References

- `docs/porting/maps/4.4.md`
- `docs/HANDOFF.md`, decisions 448 to 465
- ADR 0001, ADR 0002 §20, ADR 0005 §6.7, ADR 0006, ADR 0007 (E1, E14), ADR 0008, ADR 0015, ADR 0016
- `docs/deployment.md`, `docs/sub-processors.md`
