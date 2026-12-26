# Cloud Storage Architecture

> Provider-agnostic file storage with tenant isolation, AV scanning, and migration tooling.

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
aborted. A process killed half way leaves its parts, which no delete removes:
give the bucket a lifecycle rule that aborts unfinished multipart uploads.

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
| `AV_WEBHOOK_SECRET` | Yes (prod) | — | HMAC key for AV webhook |
| `AV_SCAN_MODE` | No | `permissive` | `strict`, `permissive`, `disabled` |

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
PENDING → STORED (scanStatus=PENDING) → scanStatus=CLEAN/INFECTED/SKIPPED
                                       → INFECTED: auto-quarantine (status=FAILED)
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

## AV Scanning

### Webhook Endpoint

`POST /api/storage/av-webhook`

**Headers**: `X-AV-Signature: <HMAC-SHA256 hex digest>`

**Payload**:
```json
{
  "fileId": "cuid",
  "status": "clean|infected|skipped",
  "details": "scan engine output",
  "engine": "ClamAV 1.2.0"
}
```

**Behavior**: infected → quarantine (status=FAILED) + audit event.

### Download Guard

| scanStatus | strict | permissive | disabled |
|---|---|---|---|
| CLEAN | ✅ | ✅ | ✅ |
| PENDING | ❌ | ✅ | ✅ |
| INFECTED | ❌ | ❌ | ❌ |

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
| AV scanning | `disabled`/`permissive` | `strict`/`permissive` |
| Webhook auth | Optional | Required (`AV_WEBHOOK_SECRET`) |
| Migration | N/A | Run `migrate-files-to-cloud.ts` |
