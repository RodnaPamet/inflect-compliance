# Epic B — Field Encryption & Key Rotation (operator + contributor index)

> Four layers, one envelope story. Read the Epic 8 legacy doc
> (`docs/encryption-data-protection.md`) for the PII-column
> posture; this file covers Epic B (business-content fields +
> per-tenant DEKs + rotation) and links back.

## Architecture at a glance

```
┌──────────────────────────────────────────────────────────────────────┐
│  LAYER 0 — ROOT SECRET                                               │
│  DATA_ENCRYPTION_KEY         (operator-managed env var; primary)     │
│  DATA_ENCRYPTION_KEY_PREVIOUS (optional; only set during rotation)   │
│     │                                                                 │
│     │  HKDF-SHA256 (existing getEncryptionKey in encryption.ts)      │
│     ▼                                                                 │
│  LAYER 1 — GLOBAL KEK   (256-bit, cached per key generation)         │
│     │                                                                 │
│     │  AES-256-GCM(iv, base64(DEK_bytes)); 'v1:' or 'dk1:' (below)   │
│     ▼                                                                 │
│  LAYER 2 — PER-TENANT DEK (32 bytes per Tenant row)                  │
│  Stored wrapped on Tenant.encryptedDek                               │
│  Unwrapped at request time, cached in the tenant-key-manager         │
│     │                                                                 │
│     │  AES-256-GCM (called inside the Prisma middleware)             │
│     ▼                                                                 │
│  LAYER 3 — FIELD CIPHERTEXT (every manifest field)                   │
│    Written to the same column as the plaintext used to live          │
│    Envelope: 'v1:' (global KEK, legacy)                              │
│             'v2:' (tenant DEK, Epic B.2+)                            │
└──────────────────────────────────────────────────────────────────────┘
```

| Layer | Module | What it owns |
|---|---|---|
| 0 root secret | env / operator | `DATA_ENCRYPTION_KEY` (+ optional `_PREVIOUS`) |
| 1 global KEK | `src/lib/security/encryption.ts` | HKDF derivation, `encryptField`/`decryptField` (v1), `encryptWithKey`/`decryptWithKey` (v2) |
| 2 per-tenant DEK | `src/lib/security/tenant-keys.ts` + `tenant-key-manager.ts` | DEK generation, wrap/unwrap, in-memory cache |
| 3 field ciphertext | `src/lib/db/encryption-middleware.ts` | Prisma `$extends` query extension; transparent encrypt-on-write + decrypt-on-read; manifest-driven |

**The two forms of a wrapped DEK.** `unwrapDek` reads both, so either may stand
in `Tenant.encryptedDek` and `Tenant.previousEncryptedDek`:

| Form | Key | Written |
|---|---|---|
| `v1:` | the KEK that also seals `v1:` field values | before `DEK_WRAPPED_UNDER_OWN_KEY` was `true`; a DEK keeps this wrap until a rotation |
| `dk1:` | a key derived from `DATA_ENCRYPTION_KEY` for wrapping alone (HKDF info `inflect-tenant-dek-wrap`) | for every new tenant and every rotated DEK |

The constant is in `src/lib/security/dek-wrap-activation.ts` and is `true`. A
master-key rotation re-wraps every existing DEK in the `dk1:` form; nothing else
moves an existing one.

A container built before that file cannot open a `dk1:` wrap:

- To stop writing the form, set the constant to `false`. Both forms stay
  readable.
- Do not deploy a build from before the file. A tenant created or rotated since
  would be unreadable to it.
- A deployment that upgrades across it takes two deploys: first a build that
  carries the file with the constant `false`, on every container (web, worker,
  scheduler), then the current one.

## Environment variables

| Variable | Required | Default | When to set |
|---|---|---|---|
| `DATA_ENCRYPTION_KEY` | **REQUIRED** in production (≥32 chars). Dev: dev-fallback + WARN log. Test: dev-fallback (silent). | — | Production boot exits 1 if missing, too short, equal to the dev-fallback string, or still the placeholder an environment template carries. A deployment that ran on such a placeholder rotates off it: the placeholder is refused as this key and accepted as `DATA_ENCRYPTION_KEY_PREVIOUS`. Three independent checks — zod schema (`src/env.ts`), startup hook (`src/instrumentation.ts` + `scripts/worker.ts` + `scripts/scheduler.ts`), and Compose `:?error` syntax — each refuses to start the process. Set once in every prod environment, identical across replicas, distinct between staging and prod. |
| `DATA_ENCRYPTION_KEY_PREVIOUS` | Optional (≥32 chars) | unset | Set ONLY during a master-key rotation. When set, `decryptField` tries primary, then falls back to previous on auth-tag failure. **Remove after the rotation job reports zero remaining v1 rows.** |
| `LOOKUP_HASH_KEY` | Optional (≥32 chars) | unset — falls back to `DATA_ENCRYPTION_KEY`'s material | The key the DETERMINISTIC LOOKUP HASHES derive from (`hashForLookup`: `User.emailHash`, `UserIdentityLink.emailAtLinkTimeHash`, and `keyedChangeDigest`). **Set this to the CURRENT `DATA_ENCRYPTION_KEY` value BEFORE your first master-KEK rotation.** A lookup hash is an INDEX, not a ciphertext — the stored hash IS the lookup key and has no previous-key fallback — so while it derived from the KEK, rotating broke every email-based sign-in, SSO/OAuth account match and invite redemption (#5071). Unset reproduces the old derivation exactly, so upgrading moves no stored hash. A production boot with `DATA_ENCRYPTION_KEY_PREVIOUS` set and this unset REFUSES to start. |
| `DERIVED_SUBKEY_KEY` | Optional (≥32 chars) | unset — falls back to `DATA_ENCRYPTION_KEY`'s material | The material every HKDF SUBKEY derives from (`deriveSubkey`): the four audit sampling seeds, the assistant answer seal, the MCP exchanged-token signing key, and the PM public intake form token (a day long, so a rotation only asks an open form page to reload). **Set this to the CURRENT `DATA_ENCRYPTION_KEY` value BEFORE your first master-KEK rotation.** None of those has a previous-key fallback, so while they derived from the KEK a rotation re-decided every sampled population (the workpaper draw is specified as re-derived identically by every sweep), stopped every stored seal verifying, and failed every outstanding `ifxt_` token — whose `kid` names the API key, not a signing-key version (#5500). Unset reproduces the old derivation exactly, so upgrading moves nothing. A production boot with `DATA_ENCRYPTION_KEY_PREVIOUS` set and this unset REFUSES to start. A SIBLING of `LOOKUP_HASH_KEY`, not the same setting: an index can never rotate, a signing key should be able to. |
| `ENCRYPTION_DECRYPT_FAIL_CLOSED` | Optional | unset (fail CLOSED) | Set to `0` ONLY as an incident lever. The read path throws on a genuine decrypt failure (a DEK resolved, AES-GCM still rejected); `0` reverts it to passing the ciphertext through. Use when one corrupt row is 500ing a page and you need the page back before you can fix the row — then unset it. |

`AUTH_TEST_MODE` / `RATE_LIMIT_ENABLED` don't affect the encryption layer directly — they gate the Epic A middleware this system integrates with.

## Decrypt-failure posture (fail closed)

A read that cannot decrypt a value has three distinct causes, and they get
three different answers. This matters operationally because only one of them
stops a request.

| Cause | `outcome` label | Behaviour |
|---|---|---|
| No tenant DEK **by design** — the `Tenant` model, no ambient `tenantId`, or a `BYPASS_SOURCES` caller | `no_dek_by_design` | field becomes `null` |
| DEK lookup **threw** — a `tenantId` was present, the lookup failed | `dek_resolve_failed` | ciphertext passed through (fail open) |
| Decrypt failed **with** a DEK in hand — wrong key, corrupt row, or a write made under a mismatched tenant context | `decrypt_failed` | **throws** (fail closed) |

Only the third stops the request. The reasoning: for a product whose rows
land in audit packs and PDF exports, a request that fails is recoverable —
you fix the row — whereas a ciphertext blob that reads as a valid `string`
contaminates exports indefinitely and nobody learns. The second case is
deliberately NOT included: a transient DB blip is infrastructure flap, not a
data anomaly, and failing a whole page over it is its own outage.

The v1 (global-KEK) path is covered too. A corrupt legacy row throws wherever
it is encountered, not only in per-tenant v2 reads.

A value is taken for ciphertext when it has the shape of an envelope: a prefix,
then the base64 of at least an IV and a tag (`isSealedEnvelope`). A value that
begins with `v1:` or `v2:` and does not have that shape is text, and is returned
as stored.

### The rotation ordering this makes load-bearing

**`Tenant.previousEncryptedDek` must stay populated until nothing is sealed
under it.** Clearing it while rows written under the old DEK are un-swept means
reads of those rows now **500** rather than rendering a blob, and no key is left
to repair them with. Nobody clears the column by hand: the
`tenant-dek-rotation` job does, after the checks in "Rotating one workspace's
key", and the database refuses an earlier clear from any writer.

### Incident lever

`ENCRYPTION_DECRYPT_FAIL_CLOSED=0` reverts to the old pass-through behaviour
without a redeploy. Reach for it when a corrupt row is blocking a page and
the fix will take longer than the outage is tolerable; unset it once the row
is repaired. Watch `encryption.field.decrypt_failed` — the `outcome` label
tells you which of the three causes you are looking at.

## What is encrypted

**Manifest:** `src/lib/security/encrypted-fields.ts` (`ENCRYPTED_FIELDS`).
14 models / 32 fields — business-content narratives (Finding.description, Risk.treatmentNotes, PolicyVersion.contentText, etc.). See the module's JSDoc for the full list + philosophy.

**Also encrypted by the legacy PII middleware** (`src/lib/security/pii-middleware.ts`): email, name, phone, OAuth tokens, MFA secrets. Epic B leaves that layer untouched.

**A write is always sealed.** Every non-empty value written to one of these
fields through Prisma is encrypted, also when the text begins with `v1:` or
`v2:`, and it reads back exactly as it was written. The layer never asks a value
whether it is encrypted already. Code that stores an envelope as it is (the
rotation sweeps, the backfills) writes with raw SQL. One value is sealed once:
Prisma gives each extension its own copy of the arguments, one operation records
the fields it has sealed, and a client carries each encryption layer once.

**Which columns.** On a manifest model, the fields the manifest lists. On any
other model, every column that shares a manifest field's name, so more columns
hold envelopes than the manifest names. `encryptedColumns()` in
`src/lib/db/encrypted-columns.ts` is that whole set. Both rotations and the
check before a key is retired walk it, and the audit diff withholds it.

**A read opens what a write seals.** The manifest's fields on a manifest model,
fields of the same name on any other model, and the rows of included relations.
A column stored in clear and a key inside a JSON value are returned as stored.

**Nested writes.** Prisma runs the middleware once, for the outermost
model, so a write inside another write (`task.update({ data: { comments: {
update: … } } })`) is encrypted only because the middleware walks to it. The
rule is that a nested write is encrypted exactly as the same write made
directly on the model it reaches. It holds for every form Prisma accepts:
`create`, `createMany`, `connectOrCreate`, `update` with or without `where`,
`updateMany` and `upsert`, each as one item or a list, and a value given as
`{ set: … }`. The model at the end of each relation comes from Prisma's own
data model (`src/lib/db/schema-relations.ts`), so a new model or relation needs
no registration. A `where` is never changed, and neither are the keys inside a
JSON value.

**Deliberately NOT encrypted** (see manifest comments for reasoning):

| Field class | Why plaintext |
|---|---|
| `Risk.description` / `Policy.description` / `Evidence.content` | Searched via `contains` LIKE in their repositories. Moving them requires a product decision to drop substring search. |
| Titles, statuses, categories, enums, dates, FKs, numbers | Load-bearing for filters, indexes, dashboards |
| `AuditLog.*` | Hash-chained immutability — encryption would break `entryHash` |
| `Tenant`, `User`, `Framework`, `Clause`, `ControlTemplate`, `PolicyTemplate`, etc. | Global / non-tenant / no breach value |
| `*Json` columns | Queryable JSON; structured keys would need per-key encryption |

## Deployment order

The system tolerates mixed state at every stage. A given environment can sit at any step for days without ill effect — only the forward progress matters.

```
  1. Ship the schema + primitives + middleware code (Epic B.1 foundation).
        ▶ The encryption middleware is installed. No data changes yet.

  2. Run the plaintext backfill to encrypt existing rows:
        npx tsx scripts/encrypt-existing-data.ts              # dry-run
        npx tsx scripts/encrypt-existing-data.ts --execute     # write
     Produces v1 ciphertext under the global KEK for every
     plaintext manifest field in the database.

  3. Ship the tenant-DEK layer (Epic B.2):
        Tenant.encryptedDek column, tenant-keys.ts, tenant-key-manager.ts
        createTenantWithDek wired into the register route
        middleware emits v2 once a tenant context carries a DEK.

  4. Backfill tenant DEKs for any tenants that existed before step 3:
        npx tsx scripts/generate-tenant-deks.ts              # dry-run
        npx tsx scripts/generate-tenant-deks.ts --execute     # write
     Idempotent (NULL filter). The lazy-init path in
     tenant-key-manager catches anything the script misses.

  5. Operate in steady state.
        New writes from authenticated API requests → v2 (tenant DEK)
        New writes from seed / system / cross-tenant sweeps → v1 (global KEK)
        Reads dispatch per-value on envelope prefix.

  6. Periodic master-KEK rotation (Epic B.3):
        a0. FIRST, if LOOKUP_HASH_KEY and DERIVED_SUBKEY_KEY are not
            already set, deploy them BOTH set to the CURRENT (outgoing)
            DATA_ENCRYPTION_KEY value, and restart. (DERIVED_SUBKEY_KEY
            is #5500's half: the audit sampling seeds, the assistant
            answer seal and the exchanged-token signing key derive
            through `deriveSubkey` and have no fallback either. Boot
            refuses mid-rotation if either is unset.) The lookup hashes were computed under that key and
            there is no fallback for an index: skipping this makes every
            email-based sign-in, SSO/OAuth match and invite redemption
            miss from the first request after step b (#5071). The
            material is unchanged, so no hash moves and no backfill is
            needed. Boot REFUSES in production if step b lands without
            it.
        a. Generate the NEW key material.
        b. Deploy with
              DATA_ENCRYPTION_KEY=<new>
              DATA_ENCRYPTION_KEY_PREVIOUS=<old>
           Dual-KEK fallback keeps all reads working.
        c. Per tenant, trigger rotation:
              POST /api/t/{tenantSlug}/admin/key-rotation
           The background job re-wraps the tenant's DEKs (the current
           one, and the previous one while a DEK rotation is open) and
           re-encrypts any remaining v1 ciphertexts under the new KEK in
           every column the encryption layer writes, including
           the TENANT-SCOPED pii-middleware columns (#5070) and every
           integration's credentials (`IntegrationConnection.secretEncrypted`,
           listed in `TENANT_SEALED_COLUMNS`, #5942). Before #5942 the job
           skipped those credentials, so step d made every integration
           unreadable; the job's per-field result now names
           `IntegrationConnection.secretEncrypted`. Those credentials are
           re-sealed through `sealTenantSecret` (#5969), which moves each
           `v1:` value onto the tenant's own key (`v2:`), so a rotation
           also finishes moving a tenant's credentials off the master key.
        c2. ONCE, for the GLOBAL columns the per-tenant job cannot
           reach, because their table has no tenantId and its sweep
           skips them by design: the PII of User and Account, and the
           encrypted text of tables every tenant shares:
              npx tsx scripts/rotate-global-pii.ts            # dry run
              npx tsx scripts/rotate-global-pii.ts --execute
           It exits non-zero if any row failed. Before #5070 nothing
           re-encrypted these at all, so step d below removed the only
           key that could still read them.
        d. When every tenant (deleted ones included, see "Rotating keys
           safely") reports zero v1 rows remaining AND the
           global sweep reports zero, deploy with
           DATA_ENCRYPTION_KEY_PREVIOUS unset. Both, not either: the
           per-tenant report says nothing about the shared tables.
```

## Runbooks

### Deploying the middleware

The middleware auto-registers at Next.js startup via
`src/lib/prisma.ts` (for the web process) and `scripts/worker.ts` (for
the BullMQ worker). No manual wiring per route. Install order is
`PII → soft-delete → audit → RLS tripwire`; the Epic B encryption
middleware is installed alongside.

Sanity check after deploy:

```bash
npx jest tests/integration/tenant-dek-schema.test.ts
npx jest tests/unit/encryption-middleware.test.ts
```

Both should be green. Any red here means either a schema mismatch
(re-run migrations) or a broken `DATA_ENCRYPTION_KEY` env (check
the startup logs for "Using development fallback encryption key").

### Encrypting existing data

```bash
# 1. Dry-run to preview scope.
npx tsx scripts/encrypt-existing-data.ts
#    Prints per-model / per-field counts, verifies zero errors.

# 2. Execute, with verify.
npx tsx scripts/encrypt-existing-data.ts --execute --verify
#    Refused unless DATA_ENCRYPTION_KEY holds the deployment's own key
#    (--allow-dev-key is for a local database). The --verify flag
#    decrypts every written row again with that same key, so it catches
#    a damaged write and not a wrong key.

# 3. Confirm zero remaining plaintext:
#    (run inside psql / Prisma Studio against the live DB)
SELECT COUNT(*) FROM "Risk"
  WHERE "treatmentNotes" IS NOT NULL
    AND "treatmentNotes" NOT LIKE 'v1:%'
    AND "treatmentNotes" NOT LIKE 'v2:%';
-- Expected: 0
```

Rerun is safe — idempotent via the `NOT LIKE 'v1:%'` SELECT filter. The same
filter leaves out a text that begins with a prefix; the next section covers
those.

### Values that begin with a prefix

A build from before the rule "a write is always sealed" stored a text that
begins with `v1:` or `v2:` as it was. Such a row stays in clear until its next
save or the next key rotation that reads its prefix. `scripts/seal-prefixed-text.ts`
finds and encrypts them all.

A value with the full shape of an envelope that no key opens is different: both
key rotations count it as an error, and a rotation with an error does not
finish. `previousEncryptedDek` stays set, and `DATA_ENCRYPTION_KEY_PREVIOUS` has
to stay too.

Run it:

- once, after every container runs the build that contains the script;
- when a rotation reports `decrypt_failed` rows, to list them.

```bash
# In a checkout. In the worker container: node dist/seal-prefixed-text.mjs
npx tsx scripts/seal-prefixed-text-main.ts                                 # dry run
npx tsx scripts/seal-prefixed-text-main.ts --confirm                       # encrypt the text
npx tsx scripts/seal-prefixed-text-main.ts --confirm --include-unreadable  # see below
```

It prints counts, column names, row ids and tenant ids, never a value. Each
value with a prefix is one of:

| Verdict | Meaning | What the run does |
|---|---|---|
| sealed | opens under a key of its row | nothing, and does not list it |
| `text` | does not have the shape of an envelope | `--confirm` encrypts it under the row's key |
| `unreadable` | has the shape, and no key opens it | lists it; `--confirm --include-unreadable` encrypts it as text |
| `noKey` | the tenant has no DEK | lists it; run `scripts/generate-tenant-deks.ts` first |

Read the `unreadable` list before you add `--include-unreadable`. A page that
reads such a row is refused today. If the rows were sealed under a key that has
been removed, put the key back instead (`DATA_ENCRYPTION_KEY_PREVIOUS`):
encrypting them keeps the stored characters and does not recover the text.

A second run finds nothing left to do. It may run while the application serves
traffic and during a rotation: each row is judged and written under a lock on
its tenant, and only if it still holds the value that was judged. After it, run
again any rotation that ended with errors. Exit code 1 means a row failed (its
line says why), 2 that the run was refused, for example because
`DATA_ENCRYPTION_KEY` does not open this database's tenant keys.

### Backfilling tenant DEKs

```bash
npx tsx scripts/generate-tenant-deks.ts                 # dry-run
npx tsx scripts/generate-tenant-deks.ts --execute        # write
```

Verify:

```sql
SELECT COUNT(*) FROM "Tenant" WHERE "encryptedDek" IS NULL;
-- Expected: 0 after the run.
```

### Rotating keys safely

Pre-flight:
- [ ] **`LOOKUP_HASH_KEY` AND `DERIVED_SUBKEY_KEY` are both set to the CURRENT (outgoing) `DATA_ENCRYPTION_KEY` value, deployed and restarted — BEFORE the new key goes anywhere.** Skipping this breaks every email-based sign-in the moment the new key lands, because `User.emailHash` is an index with no previous-key fallback (#5071). No backfill: the material is unchanged, so every stored hash still resolves. A production boot with `DATA_ENCRYPTION_KEY_PREVIOUS` set and `LOOKUP_HASH_KEY` unset refuses to start, naming this step.
- [ ] New `DATA_ENCRYPTION_KEY` generated (`openssl rand -base64 48`).
- [ ] Both replicas have the new key deployed in env AND the old key as `DATA_ENCRYPTION_KEY_PREVIOUS`.
- [ ] Rolling restart completed; smoke-test reads/writes still work.
- [ ] The new key saved as a new version of its copy in Secret Manager, and the old version kept (`docs/disaster-recovery.md`, "The copy of the encryption key"). Until then the copy does not open what is sealed from now on.
- [ ] `scripts/seal-prefixed-text.ts` reports no `text` and no `unreadable` value ("Values that begin with a prefix").

Per tenant:

```bash
curl -X POST \
  -H "Cookie: <admin session>" \
  https://inflect.example.com/api/t/<tenantSlug>/admin/key-rotation
```

Response `202 Accepted` with a `jobId`. Poll state:

```bash
curl -H "Cookie: <admin session>" \
  "https://inflect.example.com/api/t/<tenantSlug>/admin/key-rotation?jobId=<id>"
```

Success looks like:

```json
{
  "jobId": "...",
  "state": "completed",
  "result": {
    "dekRewrapped": true,
    "totalScanned": 1247,
    "totalRewritten": 1247,
    "totalErrors": 0
  }
}
```

Post-flight, once every tenant is rotated:
- [ ] Every tenant's rotation ran on a build that includes #5942, and its `KEY_ROTATION_COMPLETED` audit row shows `totalErrors: 0`. A run on an earlier build did not rotate integration credentials (`IntegrationConnection.secretEncrypted`): run that tenant again on a current build before going on. The same goes for a run whose per-field result does not name `Policy.description`: builds before that swept the manifest's columns alone.
- [ ] Global columns swept once (the PII of `User` and `Account`, and encrypted text on tables every tenant shares, such as `Cve.summary`): `npx tsx scripts/rotate-global-pii.ts --execute` reports `errors=0` and a re-run reports zero rows. **`User` and `Account` are not covered by any per-tenant run** (#5070) — the per-tenant job's sweep skips a model with no `tenantId`, so its "zero v1 rows" says nothing about them.
- [ ] Damaged values looked at: search the logs for `key-rotation.sealed_as_text` with `mayBeDamagedCiphertext: true`. Such a value begins with a prefix but is not a whole envelope, so the job sealed it as text: a person typed it, or it is a ciphertext something cut short. While the old key is configured a cut value can still be compared with a backup.
- [ ] The `key-rotation` job has run for every deleted workspace too: `SELECT id FROM "Tenant" WHERE "deletedAt" IS NOT NULL` lists them, purged ones included. The purge keeps a workspace's regulatory records (incidents, access reviews, kill switches, write journals), and they stay sealed under a data key that the old master key wraps. Remove the old key first and those records can never be opened again. Nobody can sign in to such a workspace, and no command starts its run yet, so while the query returns one whose run has not completed, keep `DATA_ENCRYPTION_KEY_PREVIOUS`.
- [ ] Remove `DATA_ENCRYPTION_KEY_PREVIOUS` from env.
- [ ] Rolling restart.
- [ ] Verify smoke-test reads still work.
- [ ] Archive the old key material per your key-rotation policy.

### Rotating one workspace's key

`POST /api/t/{slug}/admin/tenant-dek-rotation` (OWNER only) gives one workspace
a new DEK without touching `DATA_ENCRYPTION_KEY`. The rule it keeps: a key is
retired only once nothing is sealed under it.

Run `scripts/seal-prefixed-text.ts` first ("Values that begin with a prefix"),
then rotate: a value that looks sealed and opens under no key keeps the previous
key on the row.

1. **Swap.** The old wrapped DEK moves to `Tenant.previousEncryptedDek`, a new
   one goes into `Tenant.encryptedDek`, and the database stamps
   `Tenant.dekRotatedAt`. Reads try the new key, then the previous one.
2. **Sweep.** The `tenant-dek-rotation` job moves every `v2:` value to the new
   key. Its result says `previousEncryptedDekCleared: false` and gives
   `previousDekHeldUntil`: the previous key is still on the row, on purpose.
3. **Hold.** Every process keeps the key it read for up to 30 seconds, so a
   value can be sealed under the previous key after the sweep has passed its
   row, and during a deploy a container of an earlier build can do so for
   longer. The previous key therefore stays for 24 hours
   (`tenant_previous_key_hold()`). The trigger `tenant_data_key_guard` refuses
   an earlier clear with `TENANT_PREVIOUS_KEY_HELD`, whoever asks.
4. **Retire.** The daily `data-lifecycle` job enqueues the sweep again for each
   workspace whose hold is over. That run sweeps, reads every value back under
   the new key alone, and clears `previousEncryptedDek` only if every one
   opened. One value that does not open keeps the previous key: the run counts
   and logs it, and the next day's run tries again.

No action is needed between the steps. A second rotation of the same workspace
is refused until step 4 is done, so it can take up to two days to start.

**Overlap with a master-key rotation is safe.** Each writes the two key columns
only while they still hold what it read, and the master-key job re-wraps both.
The trigger refuses the current key changing alone while a rotation is open
(`TENANT_KEY_ROTATION_OPEN`), which is what a job of an earlier build would do.

**A rotation that does not finish.** `tenant-dek-rotation.row_unreadable` and
`tenant-dek-rotation.not_under_new_key` name the model, the field and the row.
Repair those rows ("Values that begin with a prefix" covers text that only looks
sealed); the daily job tries again.

**A value that is not a whole envelope.** The sweep seals text that merely
begins with a prefix, and that never keeps the previous key. A person typed it,
or it is a ciphertext something cut short; `tenant-dek-rotation.sealed_as_text`
names each one, and `mayBeDamagedCiphertext: true` marks those that read like the
second. Look at them before the hold is over: until then the previous key is
there to open an intact copy from a backup.

### Key-compromise incident response

If `DATA_ENCRYPTION_KEY` is suspected compromised:

1. **Do NOT delete the old key** — you need it to read existing ciphertext.
2. Generate a new key. Deploy with new=primary, compromised=previous.
3. Run `POST /api/t/{slug}/admin/key-rotation` for every tenant.
4. When every post-flight item of "Rotating keys safely" is done, remove the old key from env.
5. Audit `AuditLog` for the rotation window — hash-chained integrity confirms nobody tampered with the trail during the incident.

## Observability signals

Grep the structured log stream for these keys when troubleshooting:

| Log key | Source | Meaning |
|---|---|---|
| `encryption-middleware.decrypt_failed` | middleware | A single field couldn't decrypt. Fields: `model`, `field`, `version`, `reason`. Never contains plaintext or DEK bytes. |
| `encryption-middleware.dek_resolve_failed` | middleware | `getTenantDek(tenantId)` threw — tenant not found or DB error. |
| `tenant-key-manager.tenant_created_with_dek` | key manager | New tenant received a DEK on creation. |
| `tenant-key-manager.dek_backfilled` | key manager | `ensureTenantDek` wrote a DEK for a previously-NULL tenant (usually from the backfill script or lazy init). |
| `tenant-key-manager.dek_backfill_raced` | key manager | Two writers concurrently tried to backfill; the loser's UPDATE was a no-op. Not an error — expected under concurrency. |
| `key-rotation.complete` | rotation job | Rotation finished for a tenant. Includes totalScanned / totalRewritten / totalErrors / durationMs / jobRunId. |
| `key-rotation.decrypt_failed` | rotation job | A specific v1 row couldn't decrypt. If both KEKs are configured and this fires, the row may be corrupt, encrypted with a completely unrelated key, or a text with the full shape of an envelope ("Values that begin with a prefix"). |
| `key-rotation.update_failed` | rotation job | A specific v1 row's UPDATE blew up (DB transient, likely). Counted as an error; batch continues. |
| `tenant-dek-rotation.complete` | DEK rotation job | One sweep of a workspace finished. `previousEncryptedDekCleared` says whether the previous key was retired, `previousDekHeldUntil` until when it is kept. |
| `key-rotation.sealed_as_text` / `tenant-dek-rotation.sealed_as_text` | both rotation jobs | A value that begins with a prefix but is not a whole envelope was sealed as text. `mayBeDamagedCiphertext` says whether it reads like a ciphertext cut short rather than typed text. Never an error. |
| `tenant-dek-rotation.row_unreadable` / `.not_under_new_key` | DEK rotation job | A value opens under neither key / does not open under the new key alone. The previous key is kept. |
| `AUTH`-prefixed `AuditLog` rows | audit writer | `KEY_ROTATION_INITIATED` / `KEY_ROTATION_STARTED` / `KEY_ROTATION_COMPLETED` — the hash-chained audit trail for who fired rotation when. |

## Rollback procedure

| Layer | Rollback |
|---|---|
| Middleware | Uninstall: remove the `registerEncryptionMiddleware(prisma)` call from `src/lib/prisma.ts` / `src/instrumentation.ts`. Restart. Existing ciphertexts stay on disk; app treats them as opaque strings. Decrypt-on-read is lost but data isn't destroyed. |
| Plaintext backfill | Irreversible without the KEK + a reverse script. In practice: don't. |
| Tenant-DEK column | `ALTER TABLE "Tenant" DROP COLUMN "encryptedDek"` — safe but deprecates every v2 ciphertext (they require the wrapped DEK). Only sensible if you immediately re-encrypt everything as v1. |
| Rotation in flight | Remove `DATA_ENCRYPTION_KEY_PREVIOUS` before completing the job ⇒ partially-rotated tenants can't read rows written under the old KEK. **Never** remove the previous key mid-rotation. |
| Failed rotation | The job's `attempts: 1` policy means no auto-retry. Re-enqueue manually after diagnosing the per-tenant error. The job is idempotent: a second run seals the remaining `v1:` values once more under the same primary key. A DEK rotation needs no re-enqueue: the daily `data-lifecycle` job tries it again. |

## Remaining non-blocking caveats

1. **`AuditLog` is not encrypted.** It carries the hash-chained integrity contract; encrypting the fields would break `entryHash` and our immutability trigger. Investigation needs plaintext audit entries anyway.

2. **Per-tenant DEK rotation is implemented.** Both master-KEK rotation and per-tenant DEK rotation are shipped. `rotateTenantDek` in `src/lib/security/tenant-key-manager.ts` generates a fresh DEK, moves the old wrapped DEK into `Tenant.previousEncryptedDek`, and the `tenant-dek-rotation` BullMQ sweep re-encrypts every v2 ciphertext for that tenant: every column the field-encryption layer writes (`encryptedColumns()`, wider than the manifest, shared tables included) and `TENANT_SEALED_COLUMNS`, the integration credentials sealed under the tenant's key by `sealTenantSecret` (#5969). It retires the old DEK only after a hold and a check; see "Rotating one workspace's key". Every credential written since #5969 is under the tenant's key. One written before it, still `v1:`, is not the tenant DEK's to rewrite; a master-key rotation of the tenant (`POST /api/t/{slug}/admin/key-rotation`, safe to run at any time) moves it onto the tenant's key, and so does the connection's next save. The admin surface is `POST /api/t/:slug/admin/tenant-dek-rotation` (OWNER-only). See the "Field Encryption" section of `CLAUDE.md` for the full flow.

3. **Raw-SQL paths bypass the middleware.** Seeds, backfill scripts, and `$queryRawUnsafe` calls see on-disk ciphertext. This is intentional (the backfill scripts rely on it) but means debugging against a Prisma Studio session will show ciphertext for encrypted columns on production-like databases.

4. **Search on encrypted fields is not supported.** `Risk.description`, `Policy.description`, and `Evidence.content` are deliberately excluded from the manifest because their repositories use `contains` search. Moving them requires dropping substring search — a product decision, not a technical one.

5. **Key material lives in process memory.** The per-tenant DEK cache is an in-memory Map. A hostile coredump / debugger attach could lift key material. Same posture as the cached KEK in `encryption.ts`. Hardening (memzero on eviction, KMS-backed unwrap) is a future concern.

6. **Multi-replica DEK cache is NOT shared.** Each replica maintains its own `tenantId → Buffer` map. A master-key rotation does not change the DEK, only its wrapping, so a cached copy stays right. A DEK rotation does change it: the other replicas go on using the key they hold for up to 30 seconds (`KEY_CACHE_TTL_MS`). Until then they cannot read a value already moved to the new key, and what they write is under the previous key, which stays on the row through its hold for exactly that reason. No restart is needed.

## Testing map

| Test | What it guarantees |
|---|---|
| `tests/unit/encryption-middleware.test.ts` (29) | Manifest, write path, read path, nested relations, null/empty safety |
| `tests/unit/encryption-middleware.perf.test.ts` (8) | Work per query shape, counted not timed: one decryption per encrypted field on detail / list / list+includes reads, one encryption per field on a nested `createMany`, zero crypto for a model with no manifest fields, and decryption count linear in row count |
| `tests/unit/encryption-middleware.tenant-dek.test.ts` (21) | Tenant-DEK write/read, v1/v2 dispatch, cross-tenant isolation, bypass-source fallback, recursion guard |
| `tests/unit/db/nested-write-encryption.test.ts` | Every relation in the schema, in every nested-write form, encrypts what a direct write on the same model encrypts and nothing else |
| `tests/integration/nested-write-encryption.test.ts` | The same against real Postgres: the stored column is ciphertext and reads back as written |
| `tests/unit/db/field-encryption-caller-text.test.ts` | Text that begins with a prefix is sealed like any other, once, in every write shape; a read opens only what a write seals |
| `tests/integration/field-encryption-caller-text.test.ts` | The same against real Postgres, with the field and PII layers composed |
| `tests/unit/dek-wrap-own-key.test.ts` | Both wrap forms are read, a field read opens no `dk1:` wrap, and the writer follows the constant |
| `tests/integration/seal-prefixed-text.test.ts` | The repair command: dry run, what it encrypts and leaves, the tenant's key, write-once tables, a rotation that finishes after it |
| `tests/integration/key-rotation-reaches-every-encrypted-column.test.ts` | Both rotations and the global sweep over columns outside the manifest: they read with the old key gone, another tenant's stay as they were |
| `tests/unit/encryption-dual-key.test.ts` (9) | Dual-KEK fallback during master-key rotation, three-generation round-trip |
| `tests/unit/tenant-keys.test.ts` (20) | DEK primitives: generate/wrap/unwrap, round-trip, length + privacy invariants |
| `tests/unit/tenant-key-manager.test.ts` | Runtime layer: createTenantWithDek, ensureTenantDek, getTenantDek, LRU cache |
| `tests/unit/encrypt-existing-data.test.ts` (15) | Plaintext-backfill script: batch loop, dry-run, error isolation, privacy logging |
| `tests/unit/generate-tenant-deks.test.ts` (9) | Tenant-DEK backfill script: idempotency, dry-run, race loss, no DEK in logs |
| `tests/unit/key-rotation-job.test.ts` | Rotation job: conditional re-wrap of both DEKs, v1 re-encrypt, per-row error isolation, audit bookends |
| `tests/unit/security/encrypted-columns.test.ts` | The columns the sweeps walk are exactly the text columns the write path seals |
| `tests/integration/key-retirement.test.ts` | Two processes and two rotations at once: some key on the row opens every value, and once the previous key is gone the current one does |
| `tests/unit/key-rotation-admin-api.test.ts` (8) | Admin API: ADMIN gate, enqueue, rate-limit preset, cross-tenant 404 guard |
| `tests/integration/tenant-dek-schema.test.ts` (5) | Live DB: schema shape, round-trip, rotation-ready UPDATE |
| `tests/integration/epic-b-encryption.test.ts` (6) | **End-to-end**: register → write → raw-SQL ciphertext on disk → plaintext read → cross-tenant fails → rotate → read still works |

**Total Epic B: 155 tests across 12 suites. Typecheck + lint clean.**
