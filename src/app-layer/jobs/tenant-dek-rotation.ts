/**
 * Per-tenant DEK rotation re-encrypt sweep.
 *
 * Enqueued by `rotateTenantDek` (in `src/lib/security/tenant-key-manager.ts`)
 * AFTER the atomic DEK swap moves the prior wrapped DEK into
 * `Tenant.previousEncryptedDek` and writes a fresh DEK to
 * `Tenant.encryptedDek`, and again by the daily `data-lifecycle` job once the
 * previous key may be retired (`resumeHeldDekRotations`). It walks every v2
 * ciphertext belonging to the rotated tenant and rewrites it under the
 * new primary DEK, then clears `previousEncryptedDek`.
 *
 * The rule it keeps: a key is retired only once nothing is sealed under it.
 *
 * ## Concrete steps
 *
 *   1. Resolve both DEKs by unwrapping `Tenant.encryptedDek` and
 *      `Tenant.previousEncryptedDek` from the row, after dropping this
 *      process's DEK caches. Never through `getTenantDek`: the rotation
 *      was primed in the web process, and this worker's cache may still
 *      hold the OLD key as the current one (#5057).
 *
 *   2. For each (model, field) the field-encryption layer writes
 *      (`encryptedColumns`, wider than the manifest), and in
 *      `TENANT_SEALED_COLUMNS` (#5969), and in the columns the layer sealed
 *      once (`FORMERLY_SEALED_COLUMNS`), walk rows carrying a v2 ciphertext.
 *      A table with no `tenantId` can hold this tenant's values too, sealed
 *      in its context; there, a value that opens under neither of its keys is
 *      another tenant's, and is left alone rather than counted as an error.
 *        - Decrypt under the previous DEK (NOT the dual-key helper —
 *          rows that primary-decrypt are by definition not what we
 *          want to rewrite, and silently re-encrypting them is just
 *          wasted churn). Skip on auth failure: that row is already
 *          under the new primary (the middleware rewrote it on a
 *          read-modify-write since the rotation kicked off).
 *        - Re-encrypt with the new primary DEK.
 *        - Single-row UPDATE.
 *
 *   3. Retire the previous DEK, only when all of these hold:
 *        - Its HOLD was over when the job started. Other processes keep the
 *          key they read for up to `KEY_CACHE_TTL_MS`, so a value can be
 *          sealed under the previous key after the sweep passed its row. The
 *          hold is the database's (`tenant_previous_key_hold()`), and its
 *          trigger refuses an earlier retirement from any writer.
 *        - The sweep had no error.
 *        - A second, read-only pass over the same columns finds every value
 *          of the workspace opening under the new key alone.
 *      During the hold a clean run ends with `previousEncryptedDekCleared:
 *      false` and `previousDekHeldUntil`, and the daily job finishes it. After
 *      a failure the column stays populated, so the dual-DEK fallback keeps
 *      reads working, and the daily job tries again.
 *
 * ## Idempotency
 *
 * Every run starts from the row and the stored values, so a re-run after a
 * crash, an error or during the hold is safe, and two runs at once are too:
 * each UPDATE is conditional on the value read, and the retirement on both
 * key columns read.
 *
 * ## What this job does NOT do
 *
 *   - Master-KEK rotation. That's `key-rotation.ts`. The two are
 *     orthogonal: this job uses tenant DEKs (v2); `key-rotation.ts`
 *     handles v1 ciphertexts under the master KEK and re-wraps BOTH of the
 *     tenant's wrapped DEKs, so the two rotations may overlap.
 *   - v1 ciphertexts. Those carry no tenant-DEK envelope; they're
 *     untouched by a per-tenant DEK rotation.
 *   - Pre-encryption legacy values. Only values starting `v2:` are read.
 *     Most are ciphertext; the rest are text somebody typed ("v2: rollout
 *     plan"), stored unencrypted while the write path judged ciphertext by
 *     its prefix. Those are encrypted here, because counting them as
 *     unreadable would keep the previous DEK for ever. A damaged ciphertext
 *     can look like one, so each is logged (`sealed_as_text`) for a person to
 *     look at while the previous DEK is still held.
 */

import crypto from 'crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { FORMERLY_SEALED_COLUMNS, encryptedColumns, idAsText } from '@/lib/db/encrypted-columns';
import { modelTable } from '@/lib/db/model-table';
import { runJob } from '@/lib/observability/job-runner';
import { logger } from '@/lib/observability/logger';
import {
    encryptWithKey,
    decryptWithKey,
    isSealedEnvelope,
    mayBeDamagedEnvelope,
} from '@/lib/security/encryption';
import {
    unwrapDek,
} from '@/lib/security/tenant-keys';
import {
    clearTenantDekCache,
    clearTenantPreviousDekCache,
} from '@/lib/security/tenant-key-manager';
import { TENANT_SEALED_COLUMNS } from '@/lib/security/encrypted-fields';
import { appendAuditEntry } from '@/lib/audit/audit-writer';
import { enqueue } from './queue';

// ─── Types ──────────────────────────────────────────────────────────

/**
 * Mid-rotation progress payload.
 *
 * Stable shape — surfaced via `GET /api/t/:slug/admin/tenant-dek-rotation`
 * (and the alias `/admin/rotate-dek`). Consumers (admin UI, ops
 * scripts) parse this to render live status. Carries NO secrets,
 * NO key material — only counts + structural identifiers.
 */
export interface TenantDekRotationProgress {
    /**
     * Lifecycle phase. Strict ordering:
     *   - `starting`    job entered, fields not yet enumerated
     *   - `sweeping`    iterating per (model, field), per-batch updates
     *   - `finalising`  sweep done; checking and retiring the previous DEK
     *                   when its hold is over
     *   - `complete`    final state, no further updates
     *   - `noop`        previousEncryptedDek already clear (sibling won)
     */
    phase: 'starting' | 'sweeping' | 'finalising' | 'complete' | 'noop';
    /** Current (model, field) when phase = 'sweeping'. */
    currentModel?: string;
    currentField?: string;
    /** 0-indexed position of the current field across the swept columns. */
    fieldIndex: number;
    /** Total fields the sweep will touch. Set at phase=starting. */
    fieldsTotal: number;
    /** Cumulative across all fields swept so far in THIS run. */
    totalScanned: number;
    totalRewritten: number;
    totalSkipped: number;
    totalErrors: number;
}

export interface TenantDekRotationOptions {
    tenantId: string;
    /** Null when the daily job finishes a rotation nobody is waiting for. */
    initiatedByUserId: string | null;
    requestId?: string;
    /** Override SELECT batch size per (model, field). Default 500. */
    batchSize?: number;
    /**
     * GAP-22: optional progress callback. Wired from the BullMQ
     * worker as `(p) => job.updateProgress(p)`. Cron / CLI
     * entrypoints leave this unset; the job degrades gracefully —
     * progress just isn't surfaced live. Awaited so the GET
     * status endpoint sees the latest value immediately.
     */
    onProgress?: (progress: TenantDekRotationProgress) => Promise<void>;
}

export interface TenantDekRotationPerFieldResult {
    model: string;
    field: string;
    scanned: number;
    rewritten: number;
    skipped: number;
    errors: number;
}

export interface TenantDekRotationResult {
    tenantId: string;
    previousEncryptedDekCleared: boolean;
    /** Set while the previous DEK is kept because its hold is not over. */
    previousDekHeldUntil: string | null;
    perField: TenantDekRotationPerFieldResult[];
    totalScanned: number;
    totalRewritten: number;
    totalSkipped: number;
    totalErrors: number;
    durationMs: number;
    jobRunId: string;
}

// ─── Safety helpers ─────────────────────────────────────────────────

const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function assertIdentifier(name: string, kind: string): void {
    if (!IDENT_RE.test(name)) {
        throw new Error(
            `tenant-dek-rotation: invalid ${kind} identifier: ${JSON.stringify(name)}`,
        );
    }
}

// ─── tenantId-column probe (mirrors key-rotation.ts) ────────────────
//
// The encrypted-fields manifest doesn't expose which models have a
// tenantId column, so we probe each manifest model once via a
// zero-row SELECT. Only a definite answer is cached (for the process's
// lifetime, which is safe because the schema cannot change under a
// running process); a probe that fails for any other reason throws.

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
        logger.error('tenant-dek-rotation.model_probe_failed', {
            component: 'tenant-dek-rotation',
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

// ─── Walking one column ─────────────────────────────────────────────

interface SweepColumn {
    model: string;
    field: string;
    /**
     * Whether the column holds text people type, and so may hold a `v2:` value
     * that never was ciphertext. A tenant's encrypted field may; a `TENANT_SEALED_COLUMNS`
     * credential may not, so there an unreadable value stays an error.
     */
    holdsTypedText: boolean;
    /** The table has no `tenantId`, so its rows may be another tenant's. */
    shared: boolean;
}

interface RotationKeys {
    tenantId: string;
    previousDek: Buffer;
    newDek: Buffer;
}

/**
 * The `v2:` values of one column, a page at a time.
 *
 * Raw SQL, so the encryption middleware does not decrypt them on the way.
 * Cursor pagination on `id` is mandatory: rewritten rows are STILL `v2:%` (just
 * now under the new DEK), so a no-cursor SELECT would re-fetch the same first
 * page indefinitely.
 */
function sealedPages(
    { model, field, shared }: SweepColumn,
    tenantId: string,
    batchSize: number,
): AsyncGenerator<Array<{ id: string; value: string }>> {
    // Here, not in the generator: a bad name is thrown, never counted as a column that could not be read.
    assertIdentifier(model, 'model');
    assertIdentifier(field, 'field');
    const sql = `
            SELECT ${idAsText(model)} AS id, "${field}" AS value
            FROM ${modelTable(model)}
            WHERE "${field}" IS NOT NULL
              AND "${field}" LIKE 'v2:%'
              AND ($2::text IS NULL OR ${idAsText(model)} > $2)
              ${shared ? '' : 'AND "tenantId" = $3'}
            ORDER BY ${idAsText(model)}
            LIMIT $1
        `;
    return (async function* () {
        let lastId: string | null = null;
        while (true) {
            const binds: unknown[] = shared ? [batchSize, lastId] : [batchSize, lastId, tenantId];
            const rows: Array<{ id: string; value: string }> = await prisma.$queryRawUnsafe(sql, ...binds);
            if (rows.length > 0) yield rows;
            if (rows.length < batchSize) return;
            lastId = rows[rows.length - 1].id;
        }
    })();
}

function readsUnder(key: Buffer, value: string): boolean {
    try {
        decryptWithKey(key, value);
        return true;
    } catch {
        return false;
    }
}

// ─── Per-field sweep ────────────────────────────────────────────────

async function sweepV2Field(
    { tenantId, previousDek, newDek }: RotationKeys,
    column: SweepColumn,
    batchSize: number,
    onBatch?: (batch: TenantDekRotationPerFieldResult) => Promise<void>,
): Promise<TenantDekRotationPerFieldResult> {
    const { model, field, holdsTypedText, shared } = column;
    const out: TenantDekRotationPerFieldResult = {
        model,
        field,
        scanned: 0,
        rewritten: 0,
        skipped: 0,
        errors: 0,
    };

    const pages = sealedPages(column, tenantId, batchSize);
    while (true) {
        let page: IteratorResult<Array<{ id: string; value: string }>>;
        try {
            page = await pages.next();
        } catch (err) {
            logger.error('tenant-dek-rotation.select_failed', {
                component: 'tenant-dek-rotation',
                tenantId,
                model,
                field,
                error: err instanceof Error ? err.message : String(err),
            });
            out.errors++;
            return out;
        }
        if (page.done) break;
        const rows = page.value;
        out.scanned += rows.length;

        for (const row of rows) {
            // Decrypt strictly under the PREVIOUS DEK. A row that
            // FAILS the previous decrypt has already been rewritten
            // (by us in a prior run, or by a read-modify-write
            // through the middleware) and doesn't need a second pass
            // — count it as skipped, not an error.
            const typedText = holdsTypedText && !isSealedEnvelope(row.value);
            let plaintext: string;
            try {
                plaintext = typedText ? row.value : decryptWithKey(previousDek, row.value);
            } catch {
                // Skipped only when the row provably reads under the NEW
                // DEK. A row that reads under neither key is an error, so
                // the previous DEK is kept: clearing it on a row we could
                // not account for is how a sweep turns an anomaly into
                // permanent loss (#5057).
                if (shared || readsUnder(newDek, row.value)) {
                    out.skipped++;
                } else {
                    out.errors++;
                    logger.error('tenant-dek-rotation.row_unreadable', {
                        component: 'tenant-dek-rotation',
                        tenantId,
                        model,
                        field,
                        id: row.id,
                    });
                }
                continue;
            }

            let fresh: string;
            try {
                fresh = encryptWithKey(newDek, plaintext);
            } catch (err) {
                out.errors++;
                logger.error('tenant-dek-rotation.encrypt_failed', {
                    component: 'tenant-dek-rotation',
                    tenantId,
                    model,
                    field,
                    id: row.id,
                    error: err instanceof Error ? err.message : 'unknown',
                });
                continue;
            }

            try {
                // Conditional on the ciphertext read, so a user edit that
                // landed after the SELECT is not reverted to the old
                // plaintext (#5109).
                const updated = await prisma.$executeRawUnsafe(
                    `UPDATE ${modelTable(model)} SET "${field}" = $1 WHERE ${idAsText(model)} = $2 AND "${field}" = $3`,
                    fresh,
                    row.id,
                    row.value,
                );
                if (updated > 0) {
                    out.rewritten++;
                    if (typedText) {
                        logger.warn('tenant-dek-rotation.sealed_as_text', {
                            component: 'tenant-dek-rotation',
                            tenantId,
                            model,
                            field,
                            id: row.id,
                            mayBeDamagedCiphertext: mayBeDamagedEnvelope(row.value),
                        });
                    }
                } else {
                    // The row moved on. It is settled only if its current
                    // value reads under the new DEK (or the row is gone or
                    // cleared); otherwise keep the previous DEK.
                    const current = await prisma.$queryRawUnsafe<
                        Array<{ value: string | null }>
                    >(`SELECT "${field}" AS value FROM ${modelTable(model)} WHERE ${idAsText(model)} = $1`, row.id);
                    const value = current[0]?.value ?? null;
                    const settled = value === null || !value.startsWith('v2:') || (
                        // On a shared table the new value may be another
                        // tenant's, which neither of our keys opens.
                        shared ? !readsUnder(previousDek, value) : readsUnder(newDek, value)
                    );
                    if (settled) {
                        out.skipped++;
                    } else {
                        out.errors++;
                        logger.error('tenant-dek-rotation.concurrent_write_unreadable', {
                            component: 'tenant-dek-rotation',
                            tenantId,
                            model,
                            field,
                            id: row.id,
                        });
                    }
                }
            } catch (err) {
                out.errors++;
                logger.error('tenant-dek-rotation.update_failed', {
                    component: 'tenant-dek-rotation',
                    tenantId,
                    model,
                    field,
                    id: row.id,
                    error: err instanceof Error ? err.message : 'unknown',
                });
            }
        }

        // GAP-22: per-batch progress hook. Snapshot, not mutation —
        // the caller assembles the cross-field aggregate.
        if (onBatch) {
            try {
                await onBatch({ ...out });
            } catch {
                // Progress reporting is best-effort. A Redis blip on
                // updateProgress must not stop the sweep.
            }
        }
    }

    return out;
}

// ─── Retiring the previous key ──────────────────────────────────────

/** Whether the previous key's hold is over, by the database's own clock and rule. */
async function previousKeyHold(tenantId: string): Promise<{ over: boolean; until: Date | null }> {
    const [row] = await prisma.$queryRaw<Array<{ over: boolean; until: Date | null }>>`
        SELECT "dekRotatedAt" + tenant_previous_key_hold() AS "until",
               COALESCE("dekRotatedAt" + tenant_previous_key_hold() <= clock_timestamp() AT TIME ZONE 'UTC', false) AS "over"
          FROM "Tenant" WHERE id = ${tenantId}`;
    return row ?? { over: false, until: null };
}

/** Counts one failure of the check and names the row, never its value. */
function countFailure(
    out: TenantDekRotationPerFieldResult,
    tenantId: string,
    event: string,
    context: { id?: string; error?: unknown },
): void {
    out.errors++;
    logger.error(`tenant-dek-rotation.${event}`, {
        component: 'tenant-dek-rotation',
        tenantId,
        model: out.model,
        field: out.field,
        id: context.id,
        error: context.error instanceof Error ? context.error.message : undefined,
    });
}

/**
 * Reads every value of the workspace back under the new key alone, and adds
 * each one that does not open to its column's errors. Returns how many.
 *
 * A pass of its own, after the sweep: the sweep vouches for the rows it saw,
 * and this one for the rows there are.
 */
async function verifyNewKeyAlone(
    keys: RotationKeys,
    columns: readonly SweepColumn[],
    perField: TenantDekRotationPerFieldResult[],
    batchSize: number,
): Promise<number> {
    const { tenantId, previousDek, newDek } = keys;
    let failures = 0;
    for (const [index, column] of columns.entries()) {
        const out = perField[index];
        const before = out.errors;
        try {
            for await (const rows of sealedPages(column, tenantId, batchSize)) {
                for (const row of rows) {
                    // Without a workspace on the row, all that can be asked is
                    // that the previous key opens nothing here any more.
                    const settled = column.shared
                        ? !readsUnder(previousDek, row.value)
                        : readsUnder(newDek, row.value);
                    if (!settled) countFailure(out, tenantId, 'not_under_new_key', { id: row.id });
                }
            }
        } catch (error) {
            countFailure(out, tenantId, 'verification_failed', { error });
        }
        failures += out.errors - before;
    }
    return failures;
}

/** How often the retirement is tried again when a master-key rotation re-wrapped the row meanwhile. */
const RETIRE_ATTEMPTS = 3;

/**
 * Clears `Tenant.previousEncryptedDek`, only while the row still holds the two
 * keys this run verified. A master-key rotation may have re-wrapped them since;
 * the keys inside decide, not the wraps.
 */
async function retirePreviousKey(keys: RotationKeys): Promise<boolean> {
    const { tenantId, previousDek, newDek } = keys;
    // Re-reads one row, and only after a lost compare-and-swap.
    for (let attempt = 0; attempt < RETIRE_ATTEMPTS; attempt++) { // guardrail-allow: n+1
        const row = await prisma.tenant.findUnique({
            where: { id: tenantId },
            select: { encryptedDek: true, previousEncryptedDek: true },
        });
        if (!row?.encryptedDek || !unwrapDek(row.encryptedDek).equals(newDek)) return false;
        if (row.previousEncryptedDek === null) return true; // another run retired it
        if (!unwrapDek(row.previousEncryptedDek).equals(previousDek)) return false;

        const cleared = await prisma.tenant.updateMany({
            where: {
                id: tenantId,
                encryptedDek: row.encryptedDek,
                previousEncryptedDek: row.previousEncryptedDek,
            },
            data: { previousEncryptedDek: null },
        });
        if (cleared.count === 1) return true;
    }
    return false;
}

// ─── Public entry point ─────────────────────────────────────────────

/**
 * Run the per-tenant DEK re-encrypt sweep, and retire the previous DEK when it
 * may go (see the module docblock for the conditions). With errors, or during
 * the hold, `previousEncryptedDek` stays for the dual-DEK fallback.
 */
export async function runTenantDekRotation(
    options: TenantDekRotationOptions,
): Promise<TenantDekRotationResult> {
    return runJob(
        'tenant-dek-rotation',
        async () => {
            const jobRunId = crypto.randomUUID();
            const started = Date.now();
            const batchSize = Math.max(1, options.batchSize ?? 500);
            const { tenantId, onProgress } = options;

            // GAP-22: small helper that swallows progress-reporting
            // exceptions. Live progress is informational; a transient
            // Redis failure must never abort the rotation.
            const reportProgress = async (
                p: TenantDekRotationProgress,
            ): Promise<void> => {
                if (!onProgress) return;
                try {
                    await onProgress(p);
                } catch {
                    /* best-effort */
                }
            };

            await appendAuditEntry({
                tenantId,
                userId: options.initiatedByUserId,
                actorType: 'SYSTEM',
                entity: 'TenantKey',
                entityId: tenantId,
                action: 'TENANT_DEK_ROTATION_STARTED',
                details: null,
                metadataJson: { jobRunId },
                requestId: options.requestId ?? null,
            });

            await reportProgress({
                phase: 'starting',
                fieldIndex: 0,
                fieldsTotal: 0, // resolved below
                totalScanned: 0,
                totalRewritten: 0,
                totalSkipped: 0,
                totalErrors: 0,
            });

            // Resolve both DEKs. previousEncryptedDek is read directly
            // (no cache) because (a) the column was just populated by
            // rotateTenantDek so a stale cache could mask the fresh
            // value; (b) the negative cache for "no previous DEK"
            // would short-circuit a freshly-rotated tenant if a
            // sibling process recently saw NULL.
            const tenant = await prisma.tenant.findUnique({
                where: { id: tenantId },
                select: { encryptedDek: true, previousEncryptedDek: true },
            });
            if (!tenant) {
                throw new Error(
                    `tenant-dek-rotation: tenant ${tenantId} not found`,
                );
            }
            if (!tenant.previousEncryptedDek) {
                // No-op — the rotation completed in a sibling process
                // (or was never started). Nothing to do.
                logger.info('tenant-dek-rotation.no_previous_dek', {
                    component: 'tenant-dek-rotation',
                    tenantId,
                    jobRunId,
                });
                await reportProgress({
                    phase: 'noop',
                    fieldIndex: 0,
                    fieldsTotal: 0,
                    totalScanned: 0,
                    totalRewritten: 0,
                    totalSkipped: 0,
                    totalErrors: 0,
                });
                return {
                    tenantId,
                    previousEncryptedDekCleared: false,
                    previousDekHeldUntil: null,
                    perField: [],
                    totalScanned: 0,
                    totalRewritten: 0,
                    totalSkipped: 0,
                    totalErrors: 0,
                    durationMs: Date.now() - started,
                    jobRunId,
                };
            }

            // BOTH keys come from the row, never from this process's DEK
            // cache (#5057). The rotation was primed in the WEB process;
            // this worker may hold the tenant's OLD DEK in its cache from
            // any job it ran before. Resolving the new key through that
            // cache re-encrypted every row under the old key and then
            // cleared the only wrapped copy of it. Dropping both caches
            // also stops this process writing new rows under the old key.
            clearTenantDekCache(tenantId);
            clearTenantPreviousDekCache(tenantId);
            if (!tenant.encryptedDek) {
                throw new Error(
                    `tenant-dek-rotation: tenant ${tenantId} has a previous DEK but no current DEK`,
                );
            }
            const previousDek = unwrapDek(tenant.previousEncryptedDek);
            const newDek = unwrapDek(tenant.encryptedDek);
            if (crypto.timingSafeEqual(previousDek, newDek)) {
                throw new Error(
                    `tenant-dek-rotation: tenant ${tenantId} current and previous DEK are the same key`,
                );
            }

            const keys: RotationKeys = { tenantId, previousDek, newDek };

            // Asked BEFORE the sweep: what the sweep and the check after it
            // read must all have been written after the hold was over.
            const hold = await previousKeyHold(tenantId);

            const perField: TenantDekRotationPerFieldResult[] = [];
            let totalScanned = 0;
            let totalRewritten = 0;
            let totalSkipped = 0;
            let totalErrors = 0;

            // First pass — enumerate the (model, field) pairs we'll
            // sweep so the progress payload can include `fieldsTotal`
            // from the very first update.
            const fieldsToSweep: SweepColumn[] = encryptedColumns().map(({ model, field, hasTenant }) => ({
                model,
                field,
                // Typed text on a shared table belongs to no tenant's key.
                holdsTypedText: hasTenant,
                shared: !hasTenant,
            }));
            for (const { model, field, hasTenant } of FORMERLY_SEALED_COLUMNS) {
                fieldsToSweep.push({ model, field, holdsTypedText: false, shared: !hasTenant });
            }
            // The columns sealed explicitly under the tenant's key through
            // `sealTenantSecret` (#5969): every integration's credentials.
            // Their `v2:` values are the same envelope under the same key, so
            // the same sweep rewrites them.
            for (const [model, fields] of Object.entries(TENANT_SEALED_COLUMNS)) {
                if (!(await modelHasTenantIdColumn(model))) continue;
                for (const field of fields) {
                    fieldsToSweep.push({ model, field, holdsTypedText: false, shared: false });
                }
            }
            const fieldsTotal = fieldsToSweep.length;

            for (let idx = 0; idx < fieldsToSweep.length; idx++) {
                const { model, field } = fieldsToSweep[idx];

                // Initial per-field update — useful for surfacing the
                // model+field name even before the first batch lands.
                await reportProgress({
                    phase: 'sweeping',
                    currentModel: model,
                    currentField: field,
                    fieldIndex: idx,
                    fieldsTotal,
                    totalScanned,
                    totalRewritten,
                    totalSkipped,
                    totalErrors,
                });

                const result = await sweepV2Field(
                    keys,
                    fieldsToSweep[idx],
                    batchSize,
                    // Per-batch progress: roll the running per-field
                    // counters into the cumulative totals so the GET
                    // status endpoint shows monotonic increase.
                    async (batch) => {
                        await reportProgress({
                            phase: 'sweeping',
                            currentModel: model,
                            currentField: field,
                            fieldIndex: idx,
                            fieldsTotal,
                            totalScanned: totalScanned + batch.scanned,
                            totalRewritten: totalRewritten + batch.rewritten,
                            totalSkipped: totalSkipped + batch.skipped,
                            totalErrors: totalErrors + batch.errors,
                        });
                    },
                );
                perField.push(result);
                totalScanned += result.scanned;
                totalRewritten += result.rewritten;
                totalSkipped += result.skipped;
                totalErrors += result.errors;
            }

            await reportProgress({
                phase: 'finalising',
                fieldIndex: fieldsTotal,
                fieldsTotal,
                totalScanned,
                totalRewritten,
                totalSkipped,
                totalErrors,
            });

            // The previous key goes only when its hold is over, the sweep was
            // clean, and every value then reads under the new key alone.
            let previousEncryptedDekCleared = false;
            if (hold.over && totalErrors === 0) {
                totalErrors += await verifyNewKeyAlone(keys, fieldsToSweep, perField, batchSize);
                previousEncryptedDekCleared = totalErrors === 0 && (await retirePreviousKey(keys));
            }
            const previousDekHeldUntil = hold.over ? null : (hold.until?.toISOString() ?? null);
            // Whatever happened, this process asks the row again.
            clearTenantPreviousDekCache(tenantId);
            clearTenantDekCache(tenantId);

            const durationMs = Date.now() - started;

            await appendAuditEntry({
                tenantId,
                userId: options.initiatedByUserId,
                actorType: 'SYSTEM',
                entity: 'TenantKey',
                entityId: tenantId,
                action: 'TENANT_DEK_ROTATION_COMPLETED',
                details: null,
                metadataJson: {
                    jobRunId,
                    previousEncryptedDekCleared,
                    previousDekHeldUntil,
                    totalScanned,
                    totalRewritten,
                    totalSkipped,
                    totalErrors,
                    durationMs,
                },
                requestId: options.requestId ?? null,
            });

            (totalErrors > 0 ? logger.error : logger.info)('tenant-dek-rotation.complete', {
                component: 'tenant-dek-rotation',
                tenantId,
                jobRunId,
                previousEncryptedDekCleared,
                previousDekHeldUntil,
                totalScanned,
                totalRewritten,
                totalSkipped,
                totalErrors,
                durationMs,
            });

            await reportProgress({
                phase: 'complete',
                fieldIndex: fieldsTotal,
                fieldsTotal,
                totalScanned,
                totalRewritten,
                totalSkipped,
                totalErrors,
            });

            return {
                tenantId,
                previousEncryptedDekCleared,
                previousDekHeldUntil,
                perField,
                totalScanned,
                totalRewritten,
                totalSkipped,
                totalErrors,
                durationMs,
                jobRunId,
            };
        },
        { tenantId: options.tenantId },
    );
}

/** @internal — expose for tests that need to reset cross-run state. */
export function _resetTenantDekRotationForTests(): void {
    _modelHasTenantIdCache.clear();
}

// ─── Finishing held rotations ───────────────────────────────────────

/**
 * Enqueues the sweep again for every workspace whose previous key may now be
 * retired: its hold is over and it is still on the row. Run daily by
 * `data-lifecycle`, so a rotation is finished without an operator, and one that
 * ended with an error or was never enqueued is tried again.
 */
export async function resumeHeldDekRotations(
    options: { tenantId?: string } = {},
): Promise<{ due: number; enqueued: number }> {
    const due = await prisma.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "Tenant"
         WHERE "previousEncryptedDek" IS NOT NULL
           AND "dekRotatedAt" + tenant_previous_key_hold() <= clock_timestamp() AT TIME ZONE 'UTC'
           AND (${options.tenantId ?? null}::text IS NULL OR id = ${options.tenantId ?? null})
         ORDER BY id`;
    let enqueued = 0;
    for (const { id: tenantId } of due) {
        try {
            await enqueue('tenant-dek-rotation', { tenantId, initiatedByUserId: null });
            enqueued++;
        } catch (err) {
            // The next daily run asks again.
            logger.error('tenant-dek-rotation.resume_enqueue_failed', {
                component: 'tenant-dek-rotation',
                tenantId,
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }
    return { due: due.length, enqueued };
}
