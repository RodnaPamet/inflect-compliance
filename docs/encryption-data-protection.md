# Encryption & Data Protection — Architecture & Posture

> Epic 8 reference documentation. Covers all encryption layers, at-rest posture,
> key management, backup encryption, and verification procedures.
>
> **Sibling document:** [`docs/data-retention.md`](data-retention.md) is the
> *lifecycle* half of the data-protection story — how long each entity is kept
> and how it is cleaned up. This doc covers confidentiality *at rest*.

## Encryption Layers

```
┌──────────────────────────────────────────────────────────────────┐
│  Layer 1: Application-Level Encryption (AES-256-GCM)            │
│  Encrypts PII columns before write, decrypts on read.           │
│  Key: DATA_ENCRYPTION_KEY → HKDF-SHA256-derived subkeys         │
├──────────────────────────────────────────────────────────────────┤
│  Layer 2: Transport Encryption (TLS)                            │
│  HTTPS enforced for all client traffic.                         │
│  DB connection: sslmode=require for managed providers.          │
├──────────────────────────────────────────────────────────────────┤
│  Layer 3: Storage-at-Rest Encryption                            │
│  Provider-managed disk/volume encryption.                       │
│  Self-hosted: LUKS/dm-crypt on host volumes.                    │
└──────────────────────────────────────────────────────────────────┘
```

---

## Layer 1: Application-Level Column Encryption

### What is encrypted

| Model | Fields | Method |
|---|---|---|
| User | email, name | AES-256-GCM + HMAC-SHA256 hash |
| VendorContact | name, email, phone | AES-256-GCM + HMAC-SHA256 hash |
| NotificationOutbox | toEmail | AES-256-GCM |
| UserIdentityLink | emailAtLinkTime | AES-256-GCM + HMAC-SHA256 hash |

### How it works

- **Encryption**: Prisma middleware (`pii-middleware.ts`) intercepts `create`/`update` operations, encrypts PII fields into `*Encrypted` columns, and generates HMAC-SHA256 lookup hashes.
- **Decryption**: On `findMany`/`findUnique`, middleware transparently decrypts `*Encrypted` columns back into the original field names.
- **Lookup**: Email lookups use `emailHash` (HMAC-SHA256), not the ciphertext — so email-based login/linking works without decrypting every row.

### Key management

| Variable | Purpose | Generation | Required? |
|---|---|---|---|
| `DATA_ENCRYPTION_KEY` | Master key for AES-256-GCM + HMAC | `openssl rand -base64 48` | **Yes** in production. Boot exits 1 if missing, too short (<32 chars), equal to the dev fallback, or still a template's placeholder. |
| `DATA_ENCRYPTION_KEY_PREVIOUS` | Decrypt fallback during master-KEK rotation | `openssl rand -base64 48` | Optional. Set ONLY during a rotation; remove once the rotation job reports zero remaining v1 rows under the previous key. |
| `LOOKUP_HASH_KEY` | Material for the HMAC lookup hashes (`hashForLookup`: `emailHash`, `emailAtLinkTimeHash`) | Set to the CURRENT `DATA_ENCRYPTION_KEY` value | Optional; unset falls back to the master key's material, so upgrading moves no hash. Required before a master-KEK rotation: a lookup hash is an index with no previous-key fallback, so rotating it broke every email sign-in (#5071). A production boot with `DATA_ENCRYPTION_KEY_PREVIOUS` set and this unset refuses to start. |
| `DERIVED_SUBKEY_KEY` | Material for the HKDF subkeys that are not encryption keys (`deriveSubkey`: the audit sampling seeds, the assistant's answer seal, the MCP exchanged-token signing key, the PM public intake form token) | Set to the CURRENT `DATA_ENCRYPTION_KEY` value | Optional, with the same fallback and the same boot refusal mid-rotation (#5500). A sibling of `LOOKUP_HASH_KEY`, not the same setting. See [Epic B](./epic-b-encryption.md) |

> [!CAUTION]
> Losing `DATA_ENCRYPTION_KEY` means **permanent data loss** for all encrypted columns.
> Rotate only as [Key rotation caveats](#key-rotation-caveats) says: no backfill script re-encrypts existing data under a new key.

> [!IMPORTANT]
> **GAP-03 — production fail-fast.** Three independent checks refuse to
> start a production process without a valid key:
>
> 1. **Zod schema** (`src/env.ts`) — module-load validation rejects
>    missing, too-short, dev-fallback and template-placeholder values when `NODE_ENV=production`.
> 2. **Startup hook** — Next.js (`src/instrumentation.ts`), BullMQ worker
>    (`scripts/worker.ts`), and the deploy-time scheduler
>    (`scripts/scheduler.ts`) all run the same check + the web tier
>    additionally runs an encrypt → decrypt sentinel round-trip. Each
>    `process.exit(1)` with `[startup] FATAL: …` on failure.
> 3. **Compose** — every prod compose file (`docker-compose.prod.yml`,
>    `docker-compose.staging.yml`, `deploy/docker-compose.prod.yml`)
>    uses `${DATA_ENCRYPTION_KEY:?…}` so `docker compose up` aborts
>    before the container is even created.
>
> Dev/test environments use the documented in-source fallback
> (`src/lib/security/encryption-constants.ts`) so contributors do not
> need to manage this var locally. The fallback string is published in
> source intentionally — its security property is "refused in prod",
> not "secret".

---

## Layer 2: Transport Encryption

| Path | Encryption |
|---|---|
| Client → App | HTTPS (TLS 1.2+), enforced via `force_https` / reverse proxy |
| App → Database | `sslmode=require` for managed providers; local Docker uses internal network |
| App → S3/R2 | HTTPS (AWS SDK enforces TLS) |

### Docker Compose (self-hosted)

The database container is on an **internal bridge network** with no external port exposed. Traffic between the app and DB never leaves the Docker host. For additional transport security, configure `sslmode=require` in `DATABASE_URL` if the Postgres instance supports TLS.

---

## Layer 3: Storage-at-Rest Encryption

### Why NOT PostgreSQL TDE

PostgreSQL Transparent Data Encryption (pg_tde) is **not available** in the deployment stack:

| Requirement | Status |
|---|---|
| EDB Postgres Extended | ❌ Not used — `postgres:16-alpine` is community edition |
| `pg_tde` contrib extension | ❌ Not included in `postgres:16-alpine` |
| Custom Postgres build | ❌ Not applicable for this project |

**Honest assessment**: True PostgreSQL TDE is not implementable without switching to EDB or building a custom Postgres image with the `pg_tde` extension. This would introduce significant maintenance burden for marginal benefit, since:
1. App-layer encryption already protects PII at the column level
2. Provider-managed disk encryption protects the full volume
3. TDE primarily protects against stolen disk — the same threat model covered by volume encryption

### Chosen posture: Provider-managed at-rest encryption + app-layer PII encryption

#### Railway (Managed Postgres)

| What | Encrypted | Method |
|---|---|---|
| Database storage | ✅ | Railway PostgreSQL plugin uses encrypted volumes (AWS EBS encryption, AES-256) |
| Database backups | ✅ | Railway automated backups are encrypted |
| File storage (S3/R2) | ✅ | S3: SSE-S3 (AES-256) by default; R2: encrypted at rest |
| Application secrets | ✅ | Railway environment variables are encrypted at rest |

**Verification**: Railway dashboard → PostgreSQL plugin → Volume details confirms encryption.

#### Fly.io (Managed Postgres)

| What | Encrypted | Method |
|---|---|---|
| Database storage | ✅ | Fly Postgres volumes use encrypted NVMe (host-level) |
| Database backups | ⚠️ | Manual; use `pg_dump | gpg -e` for encrypted backups |
| File storage (S3/R2) | ✅ | S3: SSE-S3 (AES-256) by default |
| Application secrets | ✅ | `fly secrets set` — encrypted at rest |

**Verification**: `fly volumes list` confirms volume encryption status.

#### Self-Hosted VPS / Docker Compose

| What | Encrypted | Method |
|---|---|---|
| Database storage | ⚠️ Operator responsibility | LUKS/dm-crypt on host partition |
| Database backups | ⚠️ Operator responsibility | GPG-encrypted `pg_dump` |
| File storage | ⚠️ Operator responsibility | Encrypted volume mount or S3 with SSE |
| Application secrets | ✅ | `.env.production` file permissions (0600) |

> [!IMPORTANT]
> **Self-hosted deployments MUST use encrypted volumes** for the Docker data directory.
> Without this, database files and uploaded evidence are stored in plaintext on disk.

---

## Self-Hosted: Volume Encryption Guide

### Option A: LUKS full-disk encryption (recommended)

```bash
# 1. Create encrypted partition for Docker data
sudo cryptsetup luksFormat /dev/sdX
sudo cryptsetup luksOpen /dev/sdX encrypted-data
sudo mkfs.ext4 /dev/mapper/encrypted-data
sudo mount /dev/mapper/encrypted-data /var/lib/docker

# 2. Configure Docker to use encrypted volume
# Docker data root is now on the LUKS partition
# All named volumes (pgdata, uploads) are encrypted at rest
```

### Option B: LUKS-encrypted Docker volumes

```bash
# Create encrypted volume for Postgres data
sudo cryptsetup luksFormat /dev/sdY
sudo cryptsetup luksOpen /dev/sdY pg-encrypted
sudo mkfs.ext4 /dev/mapper/pg-encrypted
sudo mkdir -p /mnt/encrypted-pgdata
sudo mount /dev/mapper/pg-encrypted /mnt/encrypted-pgdata
```

Then in `docker-compose.prod.yml`:

```yaml
volumes:
  prod-pgdata:
    driver: local
    driver_opts:
      type: none
      device: /mnt/encrypted-pgdata
      o: bind
```

---

## Backup Encryption

### Database backups

```bash
# Encrypted backup (GPG)
docker compose -f docker-compose.prod.yml exec db \
  pg_dump -U inflect inflect_production \
  | gpg --symmetric --cipher-algo AES256 -o backup_$(date +%Y%m%d).sql.gpg

# Restore from encrypted backup
gpg -d backup_20260324.sql.gpg \
  | docker compose -f docker-compose.prod.yml exec -i db \
  psql -U inflect inflect_production
```

### Upload/evidence backups

```bash
# Encrypted backup (tar + GPG)
docker compose -f docker-compose.prod.yml exec app \
  tar czf - -C /data/uploads . \
  | gpg --symmetric --cipher-algo AES256 -o uploads_$(date +%Y%m%d).tar.gz.gpg
```

> [!WARNING]
> Unencrypted `pg_dump` output contains **all database contents including PII**.
> Always encrypt backups at rest. Never store unencrypted backups on unencrypted volumes.

---

## Secrets & Key Management

### Required secrets

| Secret | Purpose | Where to store |
|---|---|---|
| `DATA_ENCRYPTION_KEY` | App-layer column encryption | Environment variable |
| `AUTH_SECRET` | NextAuth session signing | Environment variable |
| `JWT_SECRET` | Required by the env schema; signs nothing since the legacy `token` cookie was removed | Environment variable |
| `POSTGRES_PASSWORD` | Database authentication | Environment variable |
| `S3_SECRET_ACCESS_KEY` | S3/R2 authentication | Environment variable |
| `AV_WEBHOOK_SECRET` | AV scan webhook HMAC | Environment variable |

### Key rotation

| Key | Rotation procedure |
|---|---|
| `DATA_ENCRYPTION_KEY` | 0. If `LOOKUP_HASH_KEY` and `DERIVED_SUBKEY_KEY` are not set, set both to the CURRENT `DATA_ENCRYPTION_KEY` value and restart first. 1. Set `DATA_ENCRYPTION_KEY_PREVIOUS` to the outgoing key and `DATA_ENCRYPTION_KEY` to the new one, then deploy; `decryptField` falls back to the previous key, so every existing value still reads. 2. For each tenant, `POST /api/t/{slug}/admin/key-rotation`, which enqueues the `key-rotation` job: it re-wraps the tenant's DEKs under the new key (the previous one too, while a DEK rotation is open) and re-encrypts any remaining `v1:` values, including the four tenant-scoped models' PII `*Encrypted` columns. `User` and `Account` carry no `tenantId`, so their PII columns are re-encrypted by `scripts/rotate-global-pii.ts` (dry run by default) (#5505), which also covers the encrypted text of the tables every tenant shares. 3. Remove `DATA_ENCRYPTION_KEY_PREVIOUS` only once every tenant, deleted and purged ones included, reports zero `v1:` values under the old key and the global script reports none. `scripts/backfill-encryption.ts` is not a rotation tool (#5244): it only fills empty `*Encrypted` columns and skips any value already encrypted, so it re-encrypts nothing. |
| `AUTH_SECRET` | Set new value — existing sessions are invalidated |
| `POSTGRES_PASSWORD` | Update in both Docker env and `.env.production` |

### Provider-specific secret storage

| Provider | Recommended |
|---|---|
| Railway | Railway environment variables (encrypted at rest) |
| Fly.io | `fly secrets set` (encrypted at rest, never in `fly.toml`) |
| Self-hosted | `.env.production` with `chmod 0600`, ideally backed by HashiCorp Vault or AWS Secrets Manager |

---

## Verification Checklist

Use this checklist to verify encryption posture in each deployment environment.

### Application-layer encryption

- [ ] `DATA_ENCRYPTION_KEY` is set (≥32 chars)
- [ ] User emails are encrypted in DB: `SELECT "emailEncrypted" FROM "User" LIMIT 1` returns ciphertext (not plaintext)
- [ ] Email lookup by hash works: `SELECT * FROM "User" WHERE "emailHash" = '<hash>'`
- [ ] Backfill complete: `SELECT COUNT(*) FROM "User" WHERE "emailEncrypted" IS NULL` returns 0

### Transport encryption

- [ ] Application served over HTTPS
- [ ] HSTS header present
- [ ] Database connection uses SSL (if managed provider)

### Storage-at-rest encryption

**Railway**:
- [ ] PostgreSQL plugin dashboard shows encrypted volume
- [ ] S3/R2 bucket has default encryption enabled

**Fly.io**:
- [ ] `fly volumes list` shows encrypted volumes
- [ ] S3/R2 bucket has default encryption enabled

**Self-hosted**:
- [ ] `lsblk -f` shows LUKS type for Docker data partition
- [ ] `cryptsetup status <device>` confirms encryption active
- [ ] Docker named volumes reside on encrypted partition
- [ ] `.env.production` permissions: `ls -la .env.production` shows `rw-------`

### Backup encryption

- [ ] Database backups are GPG-encrypted before storage
- [ ] Upload backups are GPG-encrypted before storage
- [ ] Backup encryption keys stored separately from backups

### Soft-delete & retention

- [ ] Deleted records are soft-deleted (not hard-deleted)
- [ ] Purge job only removes records past grace period (90 days default)
- [ ] Audit events (`DATA_PURGED`, `DATA_EXPIRED`) are emitted on data lifecycle actions

---

## Data Classification Reference

| Classification | Examples | App-Layer Encrypted | At-Rest Encrypted |
|---|---|---|---|
| **PII** | User emails, names, contact info | ✅ AES-256-GCM | ✅ Volume/provider |
| **Sensitive** | Evidence content, policy text | ❌ (volume only) | ✅ Volume/provider |
| **Business** | Controls, risks, assets, tasks | ❌ | ✅ Volume/provider |
| **System** | Audit logs, sessions, tokens | ❌ | ✅ Volume/provider |
| **Business (derivative)** | `KnowledgeChunkEmbedding.embedding`, the vector of an encrypted chunk | ❌ (plaintext floats, see below) | ✅ Volume/provider |
| **Business (derivative)** | `SearchVector.lexemes`, `PageSearchVector.lexemes` and `AttachmentSearchVector.lexemes`, the stems of an encrypted PM description, page, comment or attached file's name | ❌ (plaintext words, see below) | ✅ Volume/provider |

### The knowledge store's vectors: a plaintext derivative of encrypted text

The knowledge store (`docs/ai-architecture/weaviate.md`, owner decisions
D-L4-1 and D-L4-2) holds chunk text in exactly one column,
`KnowledgeChunk.text`, which is in the Epic B manifest
(`src/lib/security/encrypted-fields.ts`) and is ciphertext at rest under the
tenant's DEK. Beside it, `KnowledgeChunkEmbedding.embedding` holds one
embedding model's vector of each chunk, and **that column is not encrypted**:
an approximate-nearest-neighbour index (pgvector's HNSW) compares plaintext
floats, so a vector the database cannot read is a vector it cannot search.

What that means, stated plainly:

- **The vector is derived from text the manifest protects.** Embedding
  inversion is a real attack: a party holding a vector and the model that
  produced it can recover an approximation of the text. So the column is
  classified as business content, the same class as the text it came from, and
  not as an opaque index.
- **It is held only in Postgres and its backups.** The embedding row carries
  the tenant, the chunk reference, the model, the dimension count, the content
  hash and the vector, never text (the vectors-only rule, D-L4-2), and no other
  store, cache, log or service holds it. A database backup now carries it, so
  the backup encryption below covers it and the volume encryption above is its
  at-rest protection.
- **It is tenant-isolated like every other tenant row.** RLS with `FORCE`, the
  repository's `tenantId` filter, and a composite foreign key to its chunk that
  refuses a vector filed against another tenant's chunk even for a superuser
  (`tests/integration/vector-tenant-isolation.test.ts`).
- **It leaves with its chunk and its tenant.** A chunk's vectors are deleted
  with it (`ON DELETE CASCADE`), and the tenant purge removes both tables
  (`docs/data-retention.md`).
- **It may come from a module's records.** With `PM_KNOWLEDGE` open, a work
  item's title and description, a page and the comments on both are cut into
  chunks and embedded in the same way. A row of a module names it, and a
  transaction that does not hold the module reads neither the chunk nor its
  vector (the policy `module_visibility`).
- **Only the worker writes it.** The `knowledge-index` job embeds a chunk
  through the in-deployment embedding seam (`src/lib/ai/embeddings/`) and files
  the vector through `VectorRepository`, the only module that touches the
  column (ESLint `local/vector-store-single-seam`). The embedding service runs
  inside the deployment, so chunk text reaches no third party on the way to a
  vector.

The encryption-manifest entry for `KnowledgeChunk.text` is the protection; this
section is the account of what it does not cover.

---

## Soft-Delete Model

### Protected entities (12 models)

| Model | deletedAt | deletedByUserId | retentionUntil |
|---|---|---|---|
| Asset | ✅ | ✅ | ✅ |
| Risk | ✅ | ✅ | ✅ |
| Control | ✅ | ✅ | ✅ |
| Evidence | ✅ | ✅ | ✅ |
| Policy | ✅ | ✅ | ✅ |
| Vendor | ✅ | ✅ | ✅ |
| FileRecord | ✅ | ✅ | ✅ |
| Task | ✅ | ✅ | — |
| Finding | ✅ | ✅ | — |
| Audit | ✅ | ✅ | — |
| AuditCycle | ✅ | ✅ | — |
| AuditPack | ✅ | ✅ | — |

### Behavior

- **Default delete** → Sets `deletedAt = now()`, record remains in DB
- **Default reads** → Auto-filter `deletedAt IS NULL` via Prisma middleware
- **withDeleted()** → Opt-out of auto-filter for admin/recovery views
- **Hard delete** → Only via raw SQL (purge jobs), never via normal Prisma calls

### Non-protected entities (intentional hard-delete)

Junction/link tables (e.g., `riskControl`, `controlAsset`, `taskLink`, `vendorDocument`) use hard-delete by design — they represent relationships, not business entities.

---

## Data Lifecycle (Purge Model)

```
Active → retentionUntil elapsed → runRetentionSweep → Soft-Deleted
                                                       ↓ 90+ days
                                                  purgeSoftDeletedOlderThan → Hard-Deleted

Evidence → retention elapsed → Archived (isArchived=true)
                                ↓ 365+ days
                           purgeExpiredEvidenceOlderThan → Hard-Deleted
```

| Job | Grace Period | Audit Event | Scope |
|---|---|---|---|
| `runRetentionSweep` | — | `DATA_EXPIRED` | Per-tenant |
| `purgeSoftDeletedOlderThan` | 90 days (default) | `DATA_PURGED` | Per-tenant, all 12 models |
| `purgeExpiredEvidenceOlderThan` | 365 days (default) | `DATA_PURGED` | Per-tenant |

All jobs support `dryRun: true` for preview without side effects.

---

## Cleanup Status

### Plaintext email lookups (dual-write)

The PII middleware maintains **dual-write**: both the original plaintext column (`email`) and the encrypted column (`emailEncrypted`) are populated on every write. This is a deliberate migration-period strategy.

**Current state**: Several code paths still use `where: { email: ... }` for lookups:

| File | Usage | Risk |
|---|---|---|
| `auth.ts` | OAuth sign-in callback, JWT enrichment | Low — dual-write ensures plaintext column is populated |
| `sso.ts` | Identity linking, SSO enforcement check | Low — same dual-write guarantee |
| `seed/route.ts` | Dev seed script lookup | None — dev-only path |

> [!NOTE]
> These plaintext lookups **work correctly** because the dual-write strategy ensures the `email` column is always populated alongside `emailEncrypted` and `emailHash`. Migration to `emailHash`-based lookups is a future optimization, not a security regression.

### Sensitive value logging

Full codebase scan confirms: **no PII values are logged**. All logger calls reference descriptive strings (e.g., "email permanently failed") rather than actual email addresses, names, or phone numbers.

### Delete flow verification

All 12 critical entity models are intercepted by `SOFT_DELETE_MODELS` in the soft-delete middleware. Hard-deletes only occur on junction/link tables (intentional) and via raw SQL in purge jobs (audited).

---

## Key Rotation & Future Work

### Key rotation caveats

1. **DATA_ENCRYPTION_KEY rotation** goes through the dual-key path in the table above: the outgoing key stays set as `DATA_ENCRYPTION_KEY_PREVIOUS` while the `key-rotation` job re-wraps each tenant's DEK and re-encrypts the remaining `v1:` values.
2. During rotation, new writes use the new key and existing values still read: `decryptField` tries the primary key and falls back to `DATA_ENCRYPTION_KEY_PREVIOUS`. Removing that variable before every tenant has been swept is what makes values unreadable, not the rotation itself. `v2:` values are wrapped under the tenant DEK and are untouched by a master-key rotation.
3. **AUTH_SECRET** rotation invalidates all existing sessions immediately — users must re-authenticate. It also ends every authenticator-app enrolment: the stored TOTP secrets are encrypted under a key derived from it, with no previous-key fallback (`src/lib/security/totp-crypto.ts`), so each enrolment has to be removed and set up again before its owner can pass the code step. An admin who is not waiting on a code themselves can remove one; otherwise the operator deletes the `UserMfaEnrollment` rows. (`JWT_SECRET` is still required by the env schema but signs nothing since the legacy `token` cookie was removed.)

### Rows written before a column was encrypted

Adding a column to `ENCRYPTED_FIELDS` encrypts every write from then on, and nothing else. Existing plaintext rows keep reading correctly because the read path passes a value with no `v1:`/`v2:` envelope through, and for the same reason they stay in plaintext: neither rotation job selects them, since both rewrite only values that already carry an envelope.

`AuditPackItem.snapshotJson` is the column this applies to today. It was added in #5150, and audit packs frozen before that hold test-run notes, finding summaries and the executor's email in plaintext. The daily `audit-pack-snapshot-encryption` job (02:23 UTC, #5455) encrypts them:

- **Under each tenant's own DEK** (`v2:`), the envelope the middleware writes. A tenant with no DEK gets one first, as it would on its first application write.
- **Never across a DEK rotation.** A tenant with `previousEncryptedDek` set is skipped (`ROTATION_IN_FLIGHT`) and taken up on a later night: the previous DEK stays on the row for at least a day after a rotation. Each batch takes `FOR SHARE` on the tenant row and checks that the key it read is still current, so a rotation that starts waits for the batch and then re-encrypts its rows with everything else (`KEY_CHANGED` stops the tenant for the night).
- **Verified and conditional.** Each ciphertext is decrypted again before it is written, and the UPDATE only lands if the row still holds the value that was read.
- **Counted, not assumed.** Each run logs the column's plaintext, `v2:`, `v1:`, empty and total counts before and after, and the metric `security.audit_pack_snapshot_encryption.pass` records each tenant's outcome. A run that found no plaintext is recorded as `no_plaintext`, and one over an empty table as `empty_table`, so neither reads as a pass that did work.

Once the plaintext count is zero the job costs two counts over the table a night, and it closes anything a bypass path writes in plaintext later.

### Future work (non-blocking)

| Item | Priority | Description |
|---|---|---|
| Migrate `where: { email }` to `emailHash` | Low | Convert remaining plaintext email lookups to use hash-based lookups; requires schema changes to make `emailHash` a unique index |
| Drop plaintext PII columns | Low | After all lookups use `emailHash`, the plaintext `email`/`name` columns can be made nullable or removed; requires coordinated migration |
| Cron scheduling for purge jobs | Medium | Wire `runRetentionSweep` and `purgeSoftDeletedOlderThan` into a job scheduler (cron, Railway scheduled tasks) |
| Multi-key envelope encryption | Low | Support key rotation without full re-encryption via envelope encryption (per-record DEK wrapped by KEK) |
| Evidence content encryption | Medium | Extend column encryption to evidence `content` field if requirements expand beyond volume-level protection |


## Who touches the data (sub-processors)

This document is the *technical* side of data protection (how data is
encrypted). The *who-touches-it* side — the external services that
process data and the data each receives — is inventoried in
[`docs/sub-processors.md`](./sub-processors.md).

### The PM module's search vectors: a plaintext derivative of encrypted text

A PM work item's description and its comments are ciphertext at rest under the
tenant's DEK (`WorkItem.description`, `PmComment.body`). Beside them,
`SearchVector.lexemes` holds what a full-text search needs: the text's words,
stemmed, and where each stood. **That column is not encrypted** (Islestone
module A11; Islestone's owner decision 124), because Postgres cannot match a
word it cannot read.

- **It says much of what the text says.** Word order can be rebuilt from the
  positions, so the column is business content, the same class as its source.
  Mention tokens are taken out first, so no person's id becomes a word.
- **It is held only in Postgres and its backups**, never logged; the plain text
  reaches Postgres as a bind parameter of the statement that writes the vector.
- **It has one writer**, `SearchVectorRepository`, in the transaction that
  writes the encrypted text (`tests/guards/pm-search-vector-write-seam.test.ts`),
  and one nightly job, `pm-search-index-rebuild`, that writes what is missing.
- **It follows its source.** A cleared description's and a deleted comment's
  row goes in the same transaction. A deleted work item keeps its rows, which no
  search returns, so a restore finds them. The purge of an item, a comment or a
  tenant takes them by cascade.
- **A key rotation leaves it alone**, the tenant's or the master key's: it holds
  no ciphertext, so there is nothing to re-encrypt and nothing to rebuild.
- **It is tenant-isolated twice.** The table has the module's row-level
  security; the search reads it through functions that filter the workspace,
  the module and the reader's projects themselves
  (`docs/rls-tenant-isolation.md`, "The PM search functions: a named
  exception").

`PageSearchVector.lexemes` holds the same of a page's body
(`PageContent.plainText`) and of its comments (`PmComment.body`), by Islestone's
owner decision 347, under the same rules (A11d): one writer,
`PageSearchVectorRepository`, called by the collaboration server's store path
and by the page comment usecases. A page's versions are never indexed.

`AttachmentSearchVector.lexemes` holds the same of the name of a file attached to
an item, a page or a comment (`StoredFile.fileName`), by Islestone's owner decision
452 (A32g): one writer, `AttachmentSearchVectorRepository`, called where a file is
attached or taken away. The names of a check result's evidence and of a checklist
record's PDF are never indexed (its decision 477).
