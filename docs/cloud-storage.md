# Cloud Storage Architecture

> Provider-agnostic file storage with tenant isolation and migration tooling.

## Provider Abstraction

New files are written through `getStorageProvider()` from `@/lib/storage`, the
configured store. Two implementations:

| Provider | Backend | Use When |
|---|---|---|
| `local` | Local filesystem (`FILE_STORAGE_ROOT`) | Development, testing |
| `s3` | A bucket that speaks the S3 API, via `@aws-sdk/client-s3`: Google Cloud Storage, AWS S3, R2, MinIO | Production once its bucket is set up |

### Reading a stored file

A file stays where it was written when `STORAGE_PROVIDER` changes, so it is read
from the store its record names: `getProviderByName(record.storageProvider)`,
never `getStorageProvider()`. An object of which only the key is kept (a
person's photo, a pack's generated export, a risk report) is read through
`findObjectByKey(key, owner)`, which checks whose key it is and then asks the
configured store and the other one in turn. `tests/guards/stored-objects-read-from-their-own-store.test.ts`
refuses a provider read made any other way.

A file is served as a stream that reads no faster than the client takes it and
stops when the client leaves, so its size does not matter to memory. Work that
has to hold a whole file (opening an archive, extracting text, adding a file to
a ZIP) asks its size first and refuses or skips one over `MAX_IN_MEMORY_BYTES`
(100 MB, `src/lib/storage/in-memory-limit.ts`), however large a file the product
accepted.

### Large uploads

`write()` sends one request up to 8 MB and a multipart upload above it, with a
part size that fits the 10,000 parts one upload may have. Each request carries
`Content-MD5`, which the store checks; the SDK's own checksum headers are not
sent, because not every S3-compatible store (Google Cloud Storage's XML API, for
one) accepts them. An upload that fails is
aborted. A process killed half way leaves its parts, which no delete removes and
no row names. **The bucket must have a lifecycle rule that aborts unfinished
multipart uploads before the product is switched to it**, no sooner than seven
days after they began: an upload in pieces may still be waiting to be joined then.

### Uploads in pieces

A file of any size is sent as parts, to the bucket itself or, on a local store,
through the API. The routes are under `/api/t/:slug/uploads`
(`src/app-layer/usecases/stored-uploads.ts`), and one row of `StoredUpload` is
one file on its way.

| Step | Request | What it does |
|---|---|---|
| Start | `POST /uploads` | Says what the file is for, its name, type and size. Answers the part size (8 MiB, more once 10,000 parts would not be enough) |
| Send | `POST /uploads/:id/parts` | Addresses for up to eight parts. Each works for 15 minutes and is signed for its part's exact length. `PUT` each part to its address |
| Finish | `POST /uploads/:id/complete` | Asks the store which parts it has. All there: the upload is sealed and the `stored-upload-finish` job is queued. Some missing: a 409 names them |
| Look | `GET /uploads/:id`, `GET /uploads` | Where it stands and which parts arrived, so a page that was closed goes on |
| Stop | `DELETE /uploads/:id` | Ends it and removes what arrived |

The job joins the parts, reads the file once to compute its SHA-256, and records
it with the functions the ordinary upload uses, as the person who sent it. Their
membership, permission and target are asked at every request and twice more in
the job. The record and the row's `DONE` are one transaction, so a job may die or
run twice at any point. A file that cannot become a record leaves a reason on the
row (`STORED_UPLOAD_FAILURES`, worded in `services/stored-upload-failure.ts`) and
no bytes.

Reading a large file holds one of the worker's five places for minutes, so two
files are finished at a time in the whole deployment and one of a workspace
(`services/stored-upload-turn.ts`). A job whose turn has not come goes back to
the queue without spending an attempt.

A person has at most three unfinished uploads and a workspace twenty, counting
those that wait to be finished. One that nothing was sent to for 48 hours ends.
The daily `data-lifecycle` job ends those, removes what ended uploads left at the
store, and asks again for a sealed file whose job was lost.

#### The page's half

`src/lib/upload/any-size.ts` is what a page loads: a file one request can carry
(`MAX_UPLOAD_FILE_BYTES`, 25 MB) goes the way it always did, and `sendInPieces`
hands a larger one to `upload-queue.ts`, which loads only then. The queue belongs
to the tab, not to a page, so a file goes on while the person works elsewhere.
`UploadsHost` in the `(app)` layout shows `UploadsPanel` while there is a file;
another frame mounts the same host with its own `uploadsPath`.

`piece-transfer.ts` sends one file. It starts with one part at a time and takes up
to three on a fast line, renews an address two minutes before it lapses, gives up
a part that moved nothing for a minute, and tries a failure again after 1 to 30
seconds for as long as it takes. It stops, and says why, only for what a person
must deal with: an ended session, a refusal with the server's own sentence, a file
that no longer reads, a store that refuses eight times in a row, or a network that
lets our server through and not the store. A Web Lock keeps two tabs from sending
one file. The browser remembers the ids it began and has not seen the end of, so a
page opened later asks for them, and a page with none asks nothing.

What takes a file of any size: evidence and its new versions, a control's, a
task's, a risk's and an asset's evidence, a document of an external NIS2
assessment, a client's file on an evidence request, the audit firm's template
file on one, and a ZIP of evidence or of an assessment's documents
([below](#zip-archives)). A photo and the CRM, ERP and project modules keep their
own limits. `FILE_MAX_SIZE_BYTES` caps no upload from a page: it is read for a
SharePoint import and for a file an agent's code wrote that is proposed as
evidence.

When a person is erased, the uploads they had not finished are ended and their
bytes removed. The row stays, without a sender, only while the store has not let
go of them, because nothing else names them.

On a local store the parts go to `PUT /uploads/:id/parts/:n`, and a file is
refused (`UPLOAD_NO_SPACE`) while it would leave less than 10 GiB free, or less
than a fifth of a disk under 50 GiB. The person's own open uploads count in full.
Another person's count for no more than has really arrived, so announcing a large
file and never sending it holds nobody back. Every part asks again, and that is
what keeps the reserve: the database is usually on the same disk, and it stops
when the disk is full.

With a bucket the browser sends each part to the bucket, so the bucket needs a
CORS rule that allows `PUT` from the product's own addresses.

**A door** (`UploadDoor`, `services/stored-upload-rules.ts`) is where uploads are
offered: its own routes and context builder, who may enter, and the rules of each
purpose it takes. An upload of another door is a 404 at this one, and the limit
of three counts a person's files at every door.

| Door | Routes | Who | Purposes |
| --- | --- | --- | --- |
| `STAFF_UPLOADS` | `/uploads` | a member | evidence, a new version, a control's evidence, a ZIP of evidence, a NIS2 document, a ZIP of them |
| `CLIENT_UPLOADS` | `/client/uploads` (`getClientCtx`; each write an entry in `CLIENT_WRITE_TEMPLATES`) | an audit firm's Client | a file on an evidence request |
| `REQUEST_TEMPLATE_UPLOADS` | `/audits/evidence-requests/template-uploads` | the firm, in an audit-edition workspace | a template file on an evidence request |

The rules of the last two sit beside the ordinary upload of the same thing
(`usecases/client-evidence-requests.ts`, `usecases/evidence-request-templates.ts`)
and call the same functions, so the two ways cannot drift apart. The finishing
job acts as the uploader stands then; for a Client that is `resolveClientContext`,
which reads their level and the workspace's edition again.

**When the request moves while a file is on its way:**

| The request | The next step of the upload | A file already whole |
| --- | --- | --- |
| submitted, accepted, or its audit closed | refused; what arrived is kept, and it goes on if the request takes files again | `REQUEST_CLOSED` |
| recalled or returned | goes on | saved |
| deleted, cancelled or no longer visible to a Client | ends `TARGET_GONE`; its bytes go and its place is free | `TARGET_GONE` |
| cancelled, for the firm's template | refused, until it runs out | `REQUEST_CLOSED` |
| holds as many files as it can | refused | `REQUEST_FULL` |

A Client cannot submit past their own unfinished file, or anybody's that has
arrived and is being saved (`FILE_ON_ITS_WAY`). A colleague's unfinished file
does not hold them back. The whole file is taken under the request's lock, the
one submitting takes: either the submission sees it, or the file is refused and
stays open with everything that arrived. An arrived file stops counting an hour
after its job last marked it, which it does while it saves the file and each time
it asks for its turn. One that cannot be saved is marked at every retry too, so it
stops counting an hour after the job first failed (`failingSince`), and any file a
day after it arrived: nobody can cancel a file that has arrived.

### ZIP archives

A ZIP is imported without ever being held in memory or written out whole. The
reader (`src/lib/archive/zip-reader.ts`) reads the archive's list of files from
its end, ZIP64 included, and then one file at a time as a stream, with ranged
reads that both stores answer. Each file goes to the store as it is unpacked and
is hashed on the way.

Some tools, the macOS Finder among them, write an archive past 4 GiB with no
64-bit numbers: each size and place has lost whole times 4 GiB. The reader finds
the true place of each file by its own header, and its packed size by where the
next file begins. The unpacked size of a packed file it cannot know, so when one
passes the size it states, the import holds the next size it can be to the same
rules (100:1, 1 TiB, room on the disk) and goes on.

| Way in | Archive | Becomes |
|---|---|---|
| `POST /evidence/imports` | up to 25 MB, in the request | evidence |
| `POST /uploads`, purpose `EVIDENCE_ARCHIVE` | any size, in pieces | evidence |
| `POST /audits/nis2-gap/external/:id/files` | up to 25 MB, in the request | documents of the assessment |
| `POST /uploads`, purpose `NIS2_EXTERNAL_ARCHIVE` | any size, in pieces | documents of the assessment |

All four make one row of `ArchiveImport`, and one job unpacks it
(`services/archive-import.ts`). An upload in pieces makes the row in the
transaction that ends the upload, so its archive is imported once. What each kind
of import may hold and what a file of it becomes are in
`services/archive-import-rules.ts` and `services/nis2-external-unpack.ts`.

**On screen** an import is the server's, not the form's. The evidence page asks for
the person's own imports (`GET /evidence/imports`), every three seconds while one
is under way: the import form lists them, a line above the table says one is
running or has ended, and the files left out are asked for only when their list is
opened (`GET /evidence/imports/:id`). An assessment's page shows the same of its
archives. The uploads panel calls an archive that has arrived just that, because
its files are not records yet.

**Refused before anything is unpacked**, with a reason
(`ARCHIVE_IMPORT_FAILURES`): a file that is no ZIP, an archive with no files, one
of more than 10,000 files (1,000 for an assessment), one that says it unpacks to
more than 1 TiB, one whose files share the same packed bytes, and one that a local
disk with nothing else on it could not hold.

**Room on a local disk** follows the rule of uploads. An archive sent in pieces is
refused before its first piece unless twice its size fits, because it stays until
all of it is unpacked. When the import begins, and again before every file, it asks
for what comes next. While there is no room the import waits, its archive kept, and
looks every five minutes; the import page's `waitsForRoom` says so. After a day it
ends as `NO_SPACE`.

**Left out one by one**, each with a reason (`ENTRY_SKIPS`, `ENTRY_ERRORS`): an
unsafe path, a link, a file with a password, an archive inside the archive, a type
that is not taken, one packed more than 100:1, an empty one, an earlier file of the
same path, and one whose bytes do not match the archive's own checksum. A file
that turns out larger than the archive said stops the import: what came before it
is kept.

**Two archives are unpacked at a time in the whole deployment, one large one at
most** (past 25 MB, or 500 MB unpacked), so a small one goes past an archive of
many gigabytes. Each works for five minutes, and then goes behind the others of its
kind that wait. A person has at most ten unfinished imports, and at most ten
archives of assessments that wait.

The row says which file is next, and moves on in the transaction that records a
file. The key a file is unpacked to is written on the row before its first byte. So
a job that died goes on with the file it was at: none is lost, none is added twice,
and no bytes are left without a name. Each run writes its own lease on the row
before it reads it, and only the run whose lease it is may write there, so a run
that lost its turn while it worked records nothing. A worker that is told to stop
(`jobs/worker-stopping.ts`) puts its import back in the queue at once. The
starter's membership, permission and target are asked before the archive is opened,
before a file once a minute has passed, and inside every recording.

An evidence archive is deleted when its import ends, however it ends. An
assessment keeps its archives. A look at an import, or at an assessment, asks again
for a job that has said nothing for two minutes. The daily `data-lifecycle` job asks again for an
import whose job was lost, ends one that did not finish in a week, and deletes
rows 30 days after they ended.

**A new purpose** is a name in `STORED_UPLOAD_PURPOSES` and in the CHECK
`StoredUpload_purpose_known`, and its rules in a door (whether the type is
accepted, who may, how it is recorded, what follows). The migration that widens
the CHECK names the whole list again, because the last one to write it decides it:
`tests/integration/stored-upload-purposes-check.test.ts` holds the two equal.

### Google Cloud Storage

The production bucket is Google Cloud Storage, spoken to through its
S3-compatible XML API with an HMAC key: `S3_ENDPOINT=https://storage.googleapis.com`
and `S3_REGION=auto`. The key belongs to a service account that holds two roles
on that one bucket and none on the project: `roles/storage.objectUser` (read,
write, delete, list, multipart) and `roles/storage.legacyBucketReader` (the
`HeadBucket` the readiness probe sends, which the first does not include). The
operator's steps are in the repository, `docs/runbooks/files-bucket.md`.

`scripts/file-store-probe.ts` (built as `dist/file-store-probe.mjs`) proves that a
bucket works from the app's own image. It reads `S3_*` whatever
`STORAGE_PROVIDER` says, so a bucket can be proved before anything is kept in it.
It writes, reads, reads a range, uploads in two parts, lists, abandons an upload,
signs an upload address for an exact length and checks that another length is
refused, deletes, and asks what a browser on each of the deployment's sites is
told. It touches only `inflect-probe/`, removes what it wrote, and prints step
names, states and codes. In production it is the `VM check` action `file-store`.

### Production Guard

`getStorageProvider()` logs a warning if `local` is used in production.
Production keeps its files on the VM's disk today, so that warning is expected
until the bucket takes over.

## Environment Variables

| Variable | Required | Default | Description |
|---|---|---|---|
| `STORAGE_PROVIDER` | Yes (prod) | `local` | `local` or `s3` |
| `S3_BUCKET` | Yes (s3) | — | Bucket name |
| `S3_REGION` | Yes (s3) | — | The region, or `auto` for Google Cloud Storage |
| `S3_ENDPOINT` | Not for AWS | — | The store's own address when it is not AWS |
| `S3_ACCESS_KEY_ID` | Yes (s3) | — | The key's id |
| `S3_SECRET_ACCESS_KEY` | Yes (s3) | — | The key's secret |
| `FILE_STORAGE_ROOT` | Yes (local) | — | Local storage root path |

## Object Key Format

All keys are tenant-scoped with date partitioning:

```
tenants/{tenantId}/{domain}/{yyyy}/{mm}/{uuid}_{sanitizedFilename}
```

**Domains**: `evidence`, `reports`, `exports`, `temp`, `general`

Key generation: `buildTenantObjectKey(tenantId, domain, filename)`
Key validation: `assertTenantKey(key, tenantId)` — throws on cross-tenant access or path traversal.

A file the books must keep after the workspace is purged (the original of a
supplier bill in an ERP book) is written outside that prefix:

```
statutory/{tenantId}/{yyyy}/{mm}/{uuid}_{sanitizedFilename}
```

Key generation: `buildStatutoryObjectKey(tenantId, filename)`. The record that
keeps the file carries the key, because the purge removes its `FileRecord`. A
bucket policy or lifecycle rule scoped to `tenants/` does not cover these files.

## File Lifecycle

```
PENDING → STORED
        → FAILED
        → DELETED (deletedAt stamped once the bytes are gone)
```

## Deleting Stored Files

Once a file is stored and recorded, its bytes are deleted in one of two ways.
(An upload that fails part way deletes only what it had just written.)

- **One file**, by `services/stored-file-release.ts`, once no record in the
  workspace holds it. The `FileRecord` is marked `DELETED` in the transaction
  that removes its last holder; the bytes go after the commit and `deletedAt` is
  stamped when they are gone. The daily `data-lifecycle` job retries a file that
  is `DELETED` with no `deletedAt`.
- **A whole workspace**, by `deletePrefix('tenants/<tenantId>/')`, after the
  tenant purge has committed. The provider refuses any prefix that is not
  exactly one tenant's, trailing slash included, so one tenant's id cannot match
  another's objects. `statutory/<tenantId>/` is not such a prefix, so those
  files stay.

A record that starts to point at a stored file takes it through
`FileRepository.holdForAttach`, which refuses a file that is being deleted.

**Permissions.** The S3 credential needs `s3:ListBucket` on the bucket as well as
`s3:DeleteObject` on its objects, and `s3:AbortMultipartUpload` to clean up after
a failed large upload. Without `s3:ListBucket` the prefix delete is refused, logged
and tried again each day.

**What a delete removes.** The local provider unlinks the file. On S3 a delete
removes the current object. In a bucket with versioning on, the earlier versions
stay until the bucket's own lifecycle rule expires them, and object lock keeps a
locked version for its term. A deployment that uses either sets a
noncurrent-version expiry that matches its own deletion commitments; the
application does not list or delete versions. The production bucket has neither:
it has soft delete, so a deleted object can be brought back for 30 days by an
operator, and is gone after that.

## Files Are Not Checked for Viruses

Uploads in Inflect Compliance and Infleqt Audit, and CRM and ERP documents, are
stored without a virus check (owner decision, 2026-12-26;
`docs/implementation-notes/2026-12-26-no-virus-check.md`). A file can be opened
as soon as it is stored. What still protects a person opening one: the accepted
types, the size limit, a download answered as an attachment of its stored type,
and the tenant and permission checks of every route that serves it.

`FileRecord.scanStatus` stays for files an earlier check judged:

| scanStatus | Served |
|---|---|
| `PENDING` (every new upload), `CLEAN`, `SKIPPED` (files Inflect wrote itself) | Yes |
| `INFECTED` | No, everywhere |

A file with the same SHA-256 as an `INFECTED` one is refused when it is uploaded
again. An Owner lists infected files with `GET /admin/files/quarantined` and
releases one wrongly flagged with `POST /admin/files/:fileId/clear-quarantine`.

The project module keeps its own check of its own files, with the `clamav`
service (`CLAMAV_HOST`); see `docs/deployment.md`.

`AV_SCAN_MODE` and `AV_WEBHOOK_SECRET` are no longer read. A deployment that
still sets them starts as before, and they can be removed.

## Moving Files Between Stores

`scripts/files-to-bucket.ts` (built as `dist/files-to-bucket.mjs`) moves stored
files from the disk to the bucket in three steps. Each only reports without
`--confirm`, prints counts and never a key, and can be repeated or interrupted.

| Step | What it does | What it never does |
|---|---|---|
| `copy` | Walks the disk, so it finds the files known by their key alone (photos, reports, exports, originals the books keep) as well as those a record names. Creates what the bucket does not hold, with the type the record gives, and reads each new object back to compare its SHA-256. | Overwrite an object, or delete a file |
| `rows` | For every table that names a store (`FileRecord`, the project module's `StoredFile`), points a row at the bucket where the object there has the row's own size and SHA-256. | Change a row whose bytes are not proved, or one that changed since it was read |
| `remove-local` | Deletes a file from the disk after reading both copies and finding them the same. | Run while new files go to the disk, while a record names a file that is there, or while any file on the disk is younger than 30 days |

A new model that names a store fails `tests/integration/files-to-bucket.test.ts`
until it is moved or listed in `NOT_MOVED` with a reason.

**While a file has two copies**, a delete reaches both: `deleteStoredObject`
deletes from the store the record names and from every other in reach
(`storageProvidersInReach`). A store is in reach once `S3_BUCKET` is set, whatever
`STORAGE_PROVIDER` says, so set `S3_*` on the running app before the first copy.
An object written again under the same key, a photo, goes through
`replaceObjectByKey`, which removes the older copy elsewhere.

**A project module file's store is held by the database.** The trigger on
`pm.StoredFile` admits one change of `provider`, from the disk to the bucket, with
every other column as it was, and never by a request.

**Turning new writes over** is one line, `STORAGE_PROVIDER=s3`, in an environment
file of its own that the Compose file reads after the main one and that does not
exist until an operator action writes it. Going back is the same line saying
`local`; `S3_*` stay, so what is in the bucket is still read. The operator's steps
are in the repository, `docs/runbooks/files-bucket.md`.

## Dev/Test vs Production

| | Dev/Test | Production |
|---|---|---|
| Provider | `local` | `local` today; `s3` once the bucket takes over |
