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
(100 MB, `src/lib/storage/in-memory-limit.ts`), whatever the product's own upload
limit is.

### Large uploads

`write()` sends one request up to 8 MB and a multipart upload above it, with a
part size that fits the 10,000 parts one upload may have. Each request carries
`Content-MD5`, which the store checks; the SDK's own checksum headers are not
sent, because not every S3-compatible store (Google Cloud Storage's XML API, for
one) accepts them. An upload that fails is
aborted. A process killed half way leaves its parts, which no delete removes:
give the bucket a lifecycle rule that aborts unfinished multipart uploads.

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
| Provider | `local` | `local` today; `s3` once the bucket takes over |
| Migration | N/A | Run `migrate-files-to-cloud.ts` |
