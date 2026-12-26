# Cloud Storage Architecture

> Provider-agnostic file storage with tenant isolation and migration tooling.

## Provider Abstraction

New files are written through `getStorageProvider()` from `@/lib/storage`, the
configured store. Two implementations:

| Provider | Backend | Use When |
|---|---|---|
| `local` | Local filesystem (`FILE_STORAGE_ROOT`) | Development, testing |
| `s3` | S3/R2/MinIO via `@aws-sdk/client-s3` | **Production** |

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
(100 MB, `src/lib/storage/in-memory-limit.ts`), whatever the product's own upload
limit is.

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
(`jobs/worker-stopping.ts`) puts its import back in the queue at once. The starter's membership, permission and target are asked before the archive
is opened, before a file once a minute has passed, and inside every recording.

An evidence archive is deleted when its import ends, however it ends. An
assessment keeps its archives. A look at an import, or at an assessment, asks again
for a job that has said nothing for two minutes. The daily `data-lifecycle` job asks again for an
import whose job was lost, ends one that did not finish in a week, and deletes
rows 30 days after they ended.

**A new purpose** is a name in `STORED_UPLOAD_PURPOSES` and in the CHECK
`StoredUpload_purpose_known`, its rules in `services/stored-upload-purposes.ts`
(whether the type is accepted, who may, how it is recorded, what follows), and a
door that offers it. A door (`UploadDoor`) is a set of purposes with its own
routes and context builder. The client's request files need one: routes under
`/api/t/:slug/client/uploads` that build `getClientCtx`, an entry for each write
in `CLIENT_WRITE_TEMPLATES` (`src/lib/auth/client-paths.ts`, which takes `PUT`
only once its type does), and rules that ask `assertClientMay`. An upload of
another door is a 404 at this one.

### Production Guard

`getStorageProvider()` logs a warning if `local` is used in production. All production deployments
MUST set `STORAGE_PROVIDER=s3`.

## Environment Variables

| Variable | Required | Default | Description |
|---|---|---|---|
| `STORAGE_PROVIDER` | Yes (prod) | `local` | `local` or `s3` |
| `S3_BUCKET` | Yes (s3) | — | Bucket name |
| `S3_REGION` | Yes (s3) | — | AWS region |
| `S3_ENDPOINT` | No | — | Custom endpoint (R2/MinIO) |
| `S3_ACCESS_KEY_ID` | Yes (s3) | — | AWS access key |
| `S3_SECRET_ACCESS_KEY` | Yes (s3) | — | AWS secret key |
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
application does not list or delete versions.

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

## Migration Script

```bash
# Dry run
npx tsx scripts/migrate-files-to-cloud.ts --dry-run

# Migrate single tenant
npx tsx scripts/migrate-files-to-cloud.ts --tenant=<id>

# Full migration with local cleanup
npx tsx scripts/migrate-files-to-cloud.ts --delete-local --batch=100
```

Features: batch processing, SHA-256 integrity verification, rollback safety (local files kept by default).

### Dual-Read During Migration

Downloads use `getProviderByName(fileRecord.storageProvider)` — reads from the backend that
actually stored the file. Old `local` files remain accessible while app is configured for `s3`.

## Dev/Test vs Production

| | Dev/Test | Production |
|---|---|---|
| Provider | `local` | `s3` (required) |
| Migration | N/A | Run `migrate-files-to-cloud.ts` |
