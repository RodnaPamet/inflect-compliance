/**
 * Epic B.3 — Per-tenant key rotation executor.
 *
 * Rotates one tenant's key material forward onto the currently-
 * primary `DATA_ENCRYPTION_KEY`. Two concrete side-effects:
 *
 *   1. **Re-wrap the tenant's DEKs.** `Tenant.encryptedDek` holds the
 *      tenant's 32-byte DEK wrapped under the KEK, and while a workspace
 *      rotation is open `Tenant.previousEncryptedDek` holds the one it
 *      replaced. After a master-KEK rotation both are still valid — they
 *      need re-wrapping under the new KEK so the row stays readable once
 *      `DATA_ENCRYPTION_KEY_PREVIOUS` is retired.
 *
 *   2. **Re-encrypt v1 ciphertexts.** Any column the field-encryption
 *      layer writes (`encryptedColumns`, wider than the manifest), the
 *      tenant-scoped PII columns or `TENANT_SEALED_COLUMNS` (#5942)
 *      that still holds a `v1:` envelope was written under the
 *      global KEK (either pre-B.2, or via a bypass source). Those
 *      values need to round-trip through the dual-KEK decrypt +
 *      primary-KEK encrypt so a future operator can remove the
 *      previous-key env var without losing access. A
 *      `TENANT_SEALED_COLUMNS` value is re-sealed through
 *      `sealTenantSecret` instead (#5969), which moves it under the
 *      tenant's own key (`v2:`) once that brake is off. So is a value whose
 *      row refuses the rewrite: a write-once row may admit only a re-seal
 *      under the tenant's key.
 *
 *      Such a column can also hold text somebody typed that starts
 *      `v1:` ("v1: first draft"), stored unencrypted while the write path
 *      judged ciphertext by its prefix. It is encrypted here rather than
 *      reported as a value no key opens. A damaged ciphertext can look like
 *      one, so each is logged (`sealed_as_text`) for a person to look at while
 *      the previous key is still configured.
 *
 *      v2 ciphertexts are out of scope — they're wrapped under the
 *      tenant DEK, not the master KEK, so master rotation leaves
 *      them untouched.
 *
 * ## Zero-downtime guarantee
 *
 * - `decryptField` transparently falls back to the previous KEK
 *   during rotation, so readers keep working on rows we haven't
 *   processed yet.
 * - `encryptField` always uses the current primary KEK, so new
 *   writes land under the new key regardless of job progress.
 * - Every UPDATE is single-row. Mid-rotation crash leaves partial
 *   progress intact; re-running the job picks up from wherever the
 *   SELECT cursor stops finding v1 rows belonging to this tenant.
 *
 * ## Overlap with a workspace key rotation
 *
 * The two never undo each other. The re-wrap is conditional on both key
 * columns still holding what it read, and moves both at once; the workspace
 * rotation's swap and its retirement are conditional the same way; and the
 * `tenant_data_key_guard` trigger refuses the current key changing alone while
 * a rotation is open. Whichever loses reads the row again.
 *
 * ## Idempotency
 *
 * - DEK re-wrap is a no-op if the DEK is already wrapped under the
 *   primary KEK (we can't cheaply detect this; every re-run pays
 *   one re-wrap per tenant — acceptable, it's one row).
 * - v1 re-encrypt is gated by `WHERE "field" LIKE 'v1:%'`, so rows
 *   already processed in a prior run are skipped by the SELECT.
 *
 * ## What this job does NOT do
 *
 *   - Tenant-DEK rotation (generating a new per-tenant DEK and
 *     re-encrypting every v2 ciphertext). That's a separate
 *     higher-privilege operation: `rotateTenantDek` in
 *     `src/lib/security/tenant-key-manager.ts`, and its sweep in
 *     `tenant-dek-rotation.ts`.
 *   - Master-key material distribution. The operator still sets
 *     `DATA_ENCRYPTION_KEY` / `DATA_ENCRYPTION_KEY_PREVIOUS`
 *     outside the application.
 */

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { encryptedColumns, idAsText } from '@/lib/db/encrypted-columns';
import { modelTable } from '@/lib/db/model-table';
import { runJob } from '@/lib/observability/job-runner';
import { resolveApiKeyForJob } from '@/lib/auth/api-key-auth';
import { logger } from '@/lib/observability/logger';
import {
    encryptField,
    decryptField,
    isSealedEnvelope,
    mayBeDamagedEnvelope,
} from '@/lib/security/encryption';
import {
    unwrapDek,
    wrapDek,
    isWrappedDek,
} from '@/lib/security/tenant-keys';
import { clearTenantDekCache, clearTenantPreviousDekCache } from '@/lib/security/tenant-key-manager';
import { TENANT_SEALED_COLUMNS } from '@/lib/security/encrypted-fields';
import { sealTenantSecret } from '@/lib/security/tenant-sealed';
import {
    PII_ENCRYPTED_COLUMNS,
    PII_GLOBAL_MODELS,
    PII_TENANT_SCOPED_MODELS,
} from '@/lib/security/pii-middleware';
import { appendAuditEntry } from '@/lib/audit/audit-writer';

// ─── Types ──────────────────────────────────────────────────────────

export interface KeyRotationOptions {
    tenantId: string;
    initiatedByUserId: string;
    /** The key the rotation was requested with, re-checked before any work. */
    apiKeyId?: string;
    requestId?: string;
    /** Override SELECT batch size per (model, field). Default 500. */
    batchSize?: number;
}

export interface KeyRotationPerFieldResult {
    model: string;
    field: string;
    scanned: number;
    rewritten: number;
    errors: number;
}

export interface KeyRotationResult {
    tenantId: string;
    dekRewrapped: boolean;
    dekRewrapError?: string;
    perField: KeyRotationPerFieldResult[];
    totalScanned: number;
    totalRewritten: number;
    totalErrors: number;
    durationMs: number;
    jobRunId: string;
}

// ─── Safety helpers ─────────────────────────────────────────────────

const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function assertIdentifier(name: string, kind: string): void {
    if (!IDENT_RE.test(name)) {
        throw new Error(
            `key-rotation: invalid ${kind} identifier: ${JSON.stringify(name)}`,
        );
    }
}

// ─── DEK re-wrap ────────────────────────────────────────────────────

/** How often a re-wrap is tried again when the key columns moved under it. */
const REWRAP_ATTEMPTS = 3;

/**
 * Re-wrap this tenant's DEKs under the current primary KEK: the current one,
 * and the previous one while a workspace key rotation is open. Idempotent
 * in outcome (the unwrapped DEK bytes are identical; only the wrap
 * changes) but we always perform the work — we can't cheaply check
 * "is this already under the primary KEK?" without decrypting with
 * the current primary, which we're doing anyway.
 *
 * Conditional on the two values read. A workspace rotation that landed since
 * would otherwise be undone: its new key overwritten by a re-wrap of the one it
 * replaced.
 *
 * Also invalidates the tenant-key-manager caches for this tenant so
 * subsequent requests re-unwrap fresh under the new KEK.
 */
async function rewrapTenantDeks(tenantId: string): Promise<{
    ok: boolean;
    error?: string;
}> {
    try {
        // Re-reads one row, and only after a lost compare-and-swap.
        for (let attempt = 0; attempt < REWRAP_ATTEMPTS; attempt++) { // guardrail-allow: n+1
            const tenant = await prisma.tenant.findUnique({
                where: { id: tenantId },
                select: { encryptedDek: true, previousEncryptedDek: true },
            });
            if (!tenant) {
                return { ok: false, error: 'tenant not found' };
            }
            const { encryptedDek, previousEncryptedDek } = tenant;
            if (!encryptedDek) {
                // No DEK yet — handled by tenant-key-manager's lazy-init path.
                // Not our concern.
                return { ok: true };
            }
            if (!isWrappedDek(encryptedDek)) {
                return { ok: false, error: 'encryptedDek is not a valid wrapped DEK' };
            }
            if (previousEncryptedDek && !isWrappedDek(previousEncryptedDek)) {
                return { ok: false, error: 'previousEncryptedDek is not a valid wrapped DEK' };
            }

            // Dual-KEK decrypt handles the rotation: if a DEK was wrapped
            // under the OLD KEK and primary is NEW, the fallback inside
            // `decryptField` unwraps successfully.
            const updated = await prisma.tenant.updateMany({
                where: { id: tenantId, encryptedDek, previousEncryptedDek },
                data: {
                    encryptedDek: wrapDek(unwrapDek(encryptedDek)),
                    ...(previousEncryptedDek
                        ? { previousEncryptedDek: wrapDek(unwrapDek(previousEncryptedDek)) }
                        : {}),
                },
            });
            if (updated.count === 1) {
                // Drop the cached raw DEKs so future requests re-unwrap under
                // the new KEK. (The raw bytes are identical, so functionally
                // the cache is already correct — but clearing keeps the
                // invariant "cached DEK came from the latest wrap" true,
                // which simplifies future rotation debugging.)
                clearTenantDekCache(tenantId);
                clearTenantPreviousDekCache(tenantId);
                return { ok: true };
            }
        }
        return { ok: false, error: 'the key columns changed during every attempt' };
    } catch (err) {
        return {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
        };
    }
}

// ─── v1 ciphertext re-encrypt ───────────────────────────────────────

/** The sweep's page size. Named once so the two sweeps cannot disagree. */
const DEFAULT_BATCH_SIZE = 500;

/** How a decrypted value is sealed again. */
type Seal = (plaintext: string) => string | Promise<string>;

async function rewriteV1Field(
    /**
     * NULL sweeps the whole table — the global PII models (#5070), which carry
     * no `tenantId` and which the per-tenant job's own guard skips. Everything
     * below this point is already tenant-agnostic: only the SELECT ever named
     * a tenant, and the conditional UPDATE keys on the row id and the value it
     * read.
     */
    tenantId: string | null,
    model: string,
    field: string,
    batchSize: number,
    /**
     * How a decrypted value is sealed again. The master key by default; a
     * `TENANT_SEALED_COLUMNS` column passes `sealTenantSecret` for its tenant
     * (#5969).
     */
    seal: Seal = encryptField,
    /**
     * Whether the column holds text people type, and so may hold a `v1:` value
     * that never was ciphertext. True for an `encryptedColumns` one. A credential or a
     * PII column is always written encrypted, so there a value that does not
     * decrypt stays an error.
     */
    holdsTypedText = false,
    /** Tried once when the row refuses the first. */
    sealWhenRefused?: Seal,
): Promise<KeyRotationPerFieldResult> {
    assertIdentifier(model, 'model');
    assertIdentifier(field, 'field');

    const out: KeyRotationPerFieldResult = {
        model,
        field,
        scanned: 0,
        rewritten: 0,
        errors: 0,
    };

    // Read raw SQL — bypass the encryption middleware so we see the
    // actual v1 ciphertext (not a decrypted plaintext from the
    // middleware's read path).
    //
    // Keyset pagination on `id` is mandatory (#5099): a rewritten row is
    // STILL `v1:` (now under the new primary KEK), so the prefix cannot
    // mark progress, and re-reading from the top returned the same first
    // batch for ever once a field held `batchSize` rows. The cursor also
    // moves past a row that failed, so a batch of undecryptable rows
    // cannot loop either.
    //
    // The predicate and the bind list are built TOGETHER. Two edits that have
    // to agree about `$1` are two edits that eventually disagree, and the
    // failure would be a silent one: a mis-numbered bind either throws or,
    // worse, filters on the wrong value and reports `scanned: 0` as success.
    const scoped = tenantId !== null;
    const selectSql = scoped
        ? `
        SELECT ${idAsText(model)} AS id, "${field}" AS value
        FROM ${modelTable(model)}
        WHERE "tenantId" = $1
          AND "${field}" IS NOT NULL
          AND "${field}" LIKE 'v1:%'
          AND ($3::text IS NULL OR ${idAsText(model)} > $3)
        ORDER BY ${idAsText(model)}
        LIMIT $2
    `
        : `
        SELECT ${idAsText(model)} AS id, "${field}" AS value
        FROM ${modelTable(model)}
        WHERE "${field}" IS NOT NULL
          AND "${field}" LIKE 'v1:%'
          AND ($2::text IS NULL OR ${idAsText(model)} > $2)
        ORDER BY ${idAsText(model)}
        LIMIT $1
    `;
    const bindsFor = (lastId: string | null): unknown[] =>
        scoped ? [tenantId, batchSize, lastId] : [batchSize, lastId];
    // Conditional on the value read: a user edit that landed after the SELECT
    // is newer than our plaintext and must not be overwritten with it (#5109).
    // A row that moved on was written by the middleware under the current key,
    // so it needs nothing from this sweep.
    const store = (row: { id: string; value: string }, fresh: string): Promise<number> =>
        prisma.$executeRawUnsafe(
            `UPDATE ${modelTable(model)} SET "${field}" = $1 WHERE ${idAsText(model)} = $2 AND "${field}" = $3`,
            fresh,
            row.id,
            row.value,
        );
    let lastId: string | null = null;

    while (true) {
        let rows: Array<{ id: string; value: string }>;
        try {
            rows = await prisma.$queryRawUnsafe<
                Array<{ id: string; value: string }>
            >(selectSql, ...bindsFor(lastId));
        } catch (err) {
            logger.error('key-rotation.select_failed', {
                component: 'key-rotation',
                tenantId,
                model,
                field,
                error: err instanceof Error ? err.message : String(err),
            });
            out.errors++;
            return out;
        }

        if (rows.length === 0) break;
        out.scanned += rows.length;

        for (const row of rows) {
            const typedText = holdsTypedText && !isSealedEnvelope(row.value);
            let plaintext: string;
            try {
                // Dual-KEK decrypt — handles both keys.
                plaintext = typedText ? row.value : decryptField(row.value);
            } catch (err) {
                out.errors++;
                logger.error('key-rotation.decrypt_failed', {
                    component: 'key-rotation',
                    tenantId,
                    model,
                    field,
                    id: row.id,
                    error: err instanceof Error ? err.message : 'unknown',
                });
                continue;
            }

            let fresh: string;
            try {
                // Under the current primary KEK, or the tenant's own key for
                // a tenant-sealed column once its brake is off.
                fresh = await seal(plaintext);
            } catch (err) {
                out.errors++;
                logger.error('key-rotation.encrypt_failed', {
                    component: 'key-rotation',
                    tenantId,
                    model,
                    field,
                    id: row.id,
                    error: err instanceof Error ? err.message : 'unknown',
                });
                continue;
            }

            try {
                let updated: number;
                try {
                    updated = await store(row, fresh);
                } catch (err) {
                    // A write-once row may admit one change: its sealed value
                    // moving under the tenant's own key.
                    if (!sealWhenRefused) throw err;
                    updated = await store(row, await sealWhenRefused(plaintext));
                }
                if (updated > 0) out.rewritten++;
                if (updated > 0 && typedText) {
                    logger.warn('key-rotation.sealed_as_text', {
                        component: 'key-rotation',
                        tenantId,
                        model,
                        field,
                        id: row.id,
                        mayBeDamagedCiphertext: mayBeDamagedEnvelope(row.value),
                    });
                }
            } catch (err) {
                out.errors++;
                logger.error('key-rotation.update_failed', {
                    component: 'key-rotation',
                    tenantId,
                    model,
                    field,
                    id: row.id,
                    error: err instanceof Error ? err.message : 'unknown',
                });
            }
        }

        lastId = rows[rows.length - 1].id;
        if (rows.length < batchSize) break;
    }

    return out;
}

// ─── Public entry point ─────────────────────────────────────────────

/**
 * Run the full rotation for one tenant. Structured as:
 *   1. Audit-log "started" event.
 *   2. Re-wrap Tenant.encryptedDek, and previousEncryptedDek when it is set.
 *   3. For each encrypted (model, field) whose model has a tenantId
 *      column, re-encrypt v1 ciphertexts.
 *   4. Audit-log "completed" event with summary.
 */
export async function runKeyRotation(
    options: KeyRotationOptions,
): Promise<KeyRotationResult> {
    return runJob(
        'key-rotation',
        async () => {
            const jobRunId = crypto.randomUUID();
            const started = Date.now();
            const batchSize = Math.max(1, options.batchSize ?? DEFAULT_BATCH_SIZE);

            // ── The grant that authorised this must still hold ──────────────
            //
            // This route admits an `admin:write` key, and a rotation can sit in
            // the queue. A key revoked or expired in between no longer
            // authorises the request that queued this, so the work does not
            // start (#4386).
            //
            // LIVENESS ONLY, and deliberately not the conjunction that
            // `resolveKeyInitiatorContext` applies to the other key-started
            // jobs. Those act WITH an authority — they write evidence, they run
            // workflow steps — so theirs must be narrowed by the key and the
            // member alike. This one is a SYSTEM act that does one fixed thing
            // and reads no permission at all, so there is nothing to narrow;
            // the key is the authorisation to have ASKED.
            //
            // The initiator's membership is not a term for the same reason. A
            // rotation stopping because the admin who asked for it has since
            // left would leave keys unrotated, which is the kind of security
            // work that must not disappear quietly.
            if (options.apiKeyId) {
                const key = await resolveApiKeyForJob({
                    apiKeyId: options.apiKeyId,
                    tenantId: options.tenantId,
                });
                if (!key.valid) {
                    throw new Error(
                        `key-rotation: API key ${options.apiKeyId} that requested this rotation is refused (${key.reason}) on tenant ${options.tenantId}`,
                    );
                }
            }

            await appendAuditEntry({
                tenantId: options.tenantId,
                userId: options.initiatedByUserId,
                actorType: 'SYSTEM',
                entity: 'TenantKey',
                entityId: options.tenantId,
                action: 'KEY_ROTATION_STARTED',
                details: null,
                metadataJson: { jobRunId },
                requestId: options.requestId ?? null,
            });

            // 1. DEK re-wrap.
            const dekOutcome = await rewrapTenantDeks(options.tenantId);

            // 2. v1 re-encrypt per (model, field) that carries tenantId.
            //    A model without one cannot be swept per tenant; its
            //    values are `rotateGlobalColumns`'s.
            const perField: KeyRotationPerFieldResult[] = [];
            let totalScanned = 0;
            let totalRewritten = 0;
            let totalErrors = dekOutcome.ok ? 0 : 1;

            // ── THE PII COLUMNS, WHICH THIS SWEEP USED TO SKIP (#5070) ──
            //
            // `pii-middleware` writes its own `*Encrypted` columns with v1
            // `encryptField`, and they are NOT in `ENCRYPTED_FIELDS`, so this
            // loop never saw them and no other job rewrites them. The runbook
            // then says to remove
            // `DATA_ENCRYPTION_KEY_PREVIOUS` once the job reports zero v1
            // rows — a report that was true of the manifest and false of the
            // database — after which `decryptOnRead` nulls every mapped PII
            // field and only the archived old key can recover it.
            //
            // Only the TENANT-SCOPED models can be done here. `User` and
            // `Account` carry no `tenantId`, and the guard below would skip
            // them anyway; they are the global sweep's job
            // (`scripts/rotate-global-pii.ts`), and the runbook pairs the two.
            //
            // The ciphertext column only: a lookup hash is an index keyed on
            // LOOKUP_HASH_KEY (#5071) and must not move during a rotation.
            //
            // ── AND THE COLUMNS SEALED OUTSIDE THE MANIFEST (#5942) ──
            //
            // `TENANT_SEALED_COLUMNS` — every integration's credentials — were
            // written with `encryptField` and swept by nothing, the same
            // defect one table over. Every one carries `tenantId`. Their `v1:`
            // values are re-sealed through `sealTenantSecret` (#5969), so a
            // rotation also moves them under the tenant's own key.
            const tenantSeal = (plaintext: string): Promise<string> =>
                sealTenantSecret(options.tenantId, plaintext);
            interface Rotatable {
                model: string;
                fields: readonly string[];
                seal: Seal;
                holdsTypedText: boolean;
                sealWhenRefused?: Seal;
            }
            const rotatable: Rotatable[] = [
                ...encryptedColumns().filter((c) => c.hasTenant).map(
                    ({ model, field }): Rotatable => ({
                        model,
                        fields: [field],
                        seal: encryptField,
                        holdsTypedText: true,
                        sealWhenRefused: tenantSeal,
                    }),
                ),
                ...Object.entries(TENANT_SEALED_COLUMNS).map(
                    ([model, fields]): Rotatable => ({ model, fields, seal: tenantSeal, holdsTypedText: false }),
                ),
                ...PII_TENANT_SCOPED_MODELS.map((model): Rotatable => ({
                    model,
                    fields: PII_ENCRYPTED_COLUMNS[model] ?? [],
                    seal: encryptField,
                    holdsTypedText: false,
                })),
            ];

            for (const { model, fields, seal, holdsTypedText, sealWhenRefused } of rotatable) {
                // Probe — does this model have a tenantId column? We
                // infer from the Prisma model by attempting a small
                // COUNT(*). Cheaper than walking DMMF; the probe
                // result is cached per (model) for the job's life.
                const hasTenantId = await modelHasTenantIdColumn(model);
                if (!hasTenantId) continue;

                for (const field of fields) {
                    const result = await rewriteV1Field(
                        options.tenantId,
                        model,
                        field,
                        batchSize,
                        seal,
                        holdsTypedText,
                        sealWhenRefused,
                    );
                    perField.push(result);
                    totalScanned += result.scanned;
                    totalRewritten += result.rewritten;
                    totalErrors += result.errors;
                }
            }

            const durationMs = Date.now() - started;

            await appendAuditEntry({
                tenantId: options.tenantId,
                userId: options.initiatedByUserId,
                actorType: 'SYSTEM',
                entity: 'TenantKey',
                entityId: options.tenantId,
                action: 'KEY_ROTATION_COMPLETED',
                details: null,
                metadataJson: {
                    jobRunId,
                    dekRewrapped: dekOutcome.ok,
                    dekRewrapError: dekOutcome.error,
                    totalScanned,
                    totalRewritten,
                    totalErrors,
                    durationMs,
                },
                requestId: options.requestId ?? null,
            });

            (totalErrors > 0 ? logger.error : logger.info)('key-rotation.complete', {
                component: 'key-rotation',
                tenantId: options.tenantId,
                jobRunId,
                dekRewrapped: dekOutcome.ok,
                totalScanned,
                totalRewritten,
                totalErrors,
                durationMs,
            });

            return {
                tenantId: options.tenantId,
                dekRewrapped: dekOutcome.ok,
                dekRewrapError: dekOutcome.error,
                perField,
                totalScanned,
                totalRewritten,
                totalErrors,
                durationMs,
                jobRunId,
            };
        },
        { tenantId: options.tenantId },
    );
}

// ─── Helpers ────────────────────────────────────────────────────────

const _modelHasTenantIdCache = new Map<string, boolean>();

async function modelHasTenantIdColumn(model: string): Promise<boolean> {
    assertIdentifier(model, 'model');
    const cached = _modelHasTenantIdCache.get(model);
    if (cached !== undefined) return cached;
    try {
        await prisma.$queryRawUnsafe(
            `SELECT "tenantId" FROM ${modelTable(model)} LIMIT 0`,
        );
        _modelHasTenantIdCache.set(model, true);
        return true;
    } catch (err) {
        // ONLY Postgres' undefined_column (42703) means "this model has no
        // tenantId". Any other failure — a dropped connection, a pool or
        // statement timeout — is thrown, never cached as false: a model
        // skipped on a transient error contributed no errors to the sweep,
        // so the run reported clean while that model's rows were never
        // touched (#5108).
        if (isUndefinedColumnError(err)) {
            _modelHasTenantIdCache.set(model, false);
            return false;
        }
        logger.error('key-rotation.model_probe_failed', {
            component: 'key-rotation',
            model,
            error: err instanceof Error ? err.message : String(err),
        });
        throw err;
    }
}

function isUndefinedColumnError(err: unknown): boolean {
    if (err instanceof Prisma.PrismaClientKnownRequestError) {
        const meta = err.meta as { code?: unknown } | undefined;
        if (meta?.code === '42703') return true;
    }
    return err instanceof Error && /column "?tenantId"? does not exist/i.test(err.message);
}

/**
 * The columns no per-tenant sweep can reach, because their table has no
 * `tenantId`: the PII of `User` and `Account` (#5070), and what the
 * field-encryption layer seals on shared tables (`Framework.description`,
 * `PolicyTemplate.contentText`, …).
 */
export function globalRotationColumns(): Array<{ model: string; field: string; holdsTypedText: boolean }> {
    return [
        ...PII_GLOBAL_MODELS.flatMap((model) =>
            (PII_ENCRYPTED_COLUMNS[model] ?? []).map((field) => ({ model, field, holdsTypedText: false })),
        ),
        ...encryptedColumns()
            .filter((c) => !c.hasTenant)
            .map(({ model, field }) => ({ model, field, holdsTypedText: true })),
    ];
}

/**
 * Re-encrypt those columns under the current primary KEK — #5070.
 *
 * The per-tenant job skips any model without a `tenantId`, deliberately,
 * because a per-tenant sweep over a global table would either run N times or
 * race with itself. They are swept ONCE, by `scripts/rotate-global-pii.ts`,
 * and the rotation runbook pairs the two steps — the per-tenant job's "zero v1
 * rows" report says nothing about these tables, which is exactly how #5070
 * stayed invisible.
 *
 * Idempotent: it selects only `v1:%` rows and the UPDATE is conditional on the
 * value it read, so a second run rewrites nothing a concurrent writer has
 * already moved on. Safe to re-run after a partial failure.
 */
export async function rotateGlobalColumns(
    batchSize = DEFAULT_BATCH_SIZE,
): Promise<{ perField: KeyRotationPerFieldResult[]; scanned: number; rewritten: number; errors: number }> {
    const perField: KeyRotationPerFieldResult[] = [];
    let scanned = 0;
    let rewritten = 0;
    let errors = 0;

    const columns = globalRotationColumns();
    for (const { model, field, holdsTypedText } of columns) {
        // `null` tenant: the whole table.
        const result = await rewriteV1Field(null, model, field, batchSize, encryptField, holdsTypedText);
        perField.push(result);
        scanned += result.scanned;
        rewritten += result.rewritten;
        errors += result.errors;
    }

    logger.info('key-rotation.global_columns_swept', {
        component: 'key-rotation',
        columns: columns.length,
        scanned,
        rewritten,
        errors,
    });

    return { perField, scanned, rewritten, errors };
}

/** @internal — expose for tests that need to reset cross-run state. */
export function _resetKeyRotationForTests(): void {
    _modelHasTenantIdCache.clear();
}
