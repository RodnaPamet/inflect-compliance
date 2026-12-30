/**
 * Data Lifecycle Jobs — Purge & Retention Enforcement
 *
 * Provides:
 *   1. purgeSoftDeletedOlderThan  — bulk purge soft-deleted records across all models
 *   2. purgeExpiredEvidenceOlderThan — hard-delete archived evidence past grace period
 *   3. runRetentionSweep — cross-model sweep that marks expired records
 *   4. purgeRetiredAgentMemories — agent memories expired or replaced (Step 8)
 *   5. finishFileReleases — stored files claimed for deletion whose bytes remain
 *   6. purgeTrustCenterAgentVisitsOlderThan — signed-agent visit counts past a year
 *   7. purgeClientFilesPastPeriod — an audit client's files on finished requests
 *   8. purgeExpiredAssistantChats — saved chats with the assistant past the workspace's period
 *   9. releaseAbandonedUploads — files whose upload never finished and that nothing holds
 *
 * All operations are:
 *   - Tenant-scoped (never cross-tenant in one pass)
 *   - Auditable (emit audit events)
 *   - Idempotent (safe to re-run)
 *   - Conservative defaults (90-day soft-delete grace, 365-day evidence purge)
 *
 * Usage:
 *   import { purgeSoftDeletedOlderThan, purgeExpiredEvidenceOlderThan, runRetentionSweep }
 *       from '@/app-layer/jobs/data-lifecycle';
 */
import { Prisma } from '@prisma/client';
import { prisma as defaultPrisma } from '@/lib/prisma';
import { SOFT_DELETE_MODELS, withDeleted } from '@/lib/soft-delete';
import { runJob } from '@/lib/observability/job-runner';
import { logger } from '@/lib/observability/logger';
import { runWithAuditContext } from '@/lib/audit-context';
import { failureCode } from '@/lib/errors/failure-code';
import {
    claimUnheldFiles,
    deleteFileBytes,
    lockFiles,
    releaseClaimedFiles,
    type FileClaim,
    type FileReleaseOutcome,
} from '../services/stored-file-release';
import { deleteKnowledgeOfPurgedRow } from '../services/knowledge-purge';
import { AgentMemoryRepository } from '../repositories/AgentMemoryRepository';
import { AssistantChatRepository } from '../repositories/AssistantChatRepository';
import { ASSISTANT_SETTINGS_SELECT, assistantSettingsFrom } from '../usecases/assistant-settings';
import {
    DEFAULT_AGENT_MEMORY_REPLACED_KEEP_DAYS,
    readAgentMemoryReplacedKeepDays,
} from '@/lib/agentic/memory/replaced-keep-days';
import { heldPeriodInTx, itemPastPeriod, REQUEST_IS_OVER, templatePastPeriod } from '../usecases/client-file-retention';
import { clientFileCutoff } from '@/lib/client/file-retention';
import { recordAgentMemoryPurge } from '@/lib/observability/integration-metrics';

/** Minimal delegate interface for dynamic model access by string key */
interface ModelDelegate {
    findMany(args: object): Promise<Array<{ id: string; tenantId: string; fileRecordId?: string | null }>>;
    update(args: object): Promise<unknown>;
}

// ─── Constants ──────────────────────────────────────────────────────

/** Default: soft-deleted records older than 90 days are eligible for purge */
export const DEFAULT_SOFT_DELETE_GRACE_DAYS = 90;

/** Default: archived evidence older than 365 days is eligible for hard purge */
export const DEFAULT_EVIDENCE_PURGE_DAYS = 365;

/**
 * Soft-delete models that also carry GLOBAL (tenantId IS NULL) rows.
 *
 * Explicit rather than derived at runtime so adding a nullable-tenant model to
 * SOFT_DELETE_MODELS is a decision someone makes, not a default they inherit.
 * `Control` is the only such model today (`tenantId String?` in
 * prisma/schema/controls.prisma) — the shared framework library every tenant
 * reads.
 *
 * Carried over from `lib/retention-purge.ts`, a second, unreferenced
 * implementation of this sweep that held this guard while the LIVE path did
 * not. That file has been deleted; the guard was the only thing in it worth
 * keeping.
 */
const NULLABLE_TENANT_MODELS = new Set<string>(['Control']);

/**
 * Models whose `retentionUntil` the sweep enforces.
 *
 * MEMBERSHIP RULE: a model belongs here only if something in `src/` can
 * actually WRITE its `retentionUntil`. A swept column with no writer is
 * worse than no sweep, because it reads as a control that exists.
 *
 * Eight Prisma models carry a `retentionUntil` column; only two have a
 * writer:
 *   - `Asset`    — `CreateAssetSchema` / `UpdateAssetSchema` /
 *                  `BulkImportAssetsSchema` (`src/lib/schemas/index.ts`),
 *                  persisted by `usecases/asset.ts`, exposed on the asset
 *                  create + edit forms and the CSV importer, and published
 *                  in `public/openapi.json`.
 *   - `Evidence` — `usecases/evidence-retention.ts` (the retention route)
 *                  and the evidence importer. Swept by the specialised
 *                  `runEvidenceRetentionSweep`, so the loop below skips it.
 *
 * The other six were removed after a full census of every `retentionUntil`
 * occurrence in `src/`, `scripts/`, `prisma/` and the published OpenAPI
 * document:
 *   - `Control` (2026-08-06) — no writer.
 *   - `Risk`, `Policy`, `Vendor`, `FileRecord`, `Task` (2026-08-12) — no
 *     writer either: no Zod schema field, no DTO field, no API field, no UI
 *     control, no job. The one place in the task domain that considered the
 *     column is `usecases/task-source-reconcile.ts`, which documents that it
 *     deliberately does NOT write it. The only writes anywhere were raw-SQL
 *     UPDATEs inside this job's own tests — which is exactly why the gap
 *     survived: the sole thing populating the column was a test.
 *
 * So those six branches were guaranteed-empty queries run daily, forever,
 * backed by a retention policy doc that claimed the dates were enforced
 * "where set". All eight models are still purged via the soft-delete path
 * (`SOFT_DELETE_MODELS`), which is what docs/data-retention.md now says.
 *
 * To put a model back: add it here AND expose `retentionUntil` on its
 * update schema + its edit UI in the SAME change.
 */
const RETENTION_MODELS = [
    'Asset', 'Evidence',
] as const;

// ─── Types ──────────────────────────────────────────────────────────

export interface PurgeOptions {
    tenantId?: string;
    dryRun?: boolean;
    now?: Date;
    db?: typeof defaultPrisma; // injectable PrismaClient for testing
}

export interface PurgeSoftDeletedOptions extends PurgeOptions {
    /** Records soft-deleted more than this many days ago are eligible. Default: 90 */
    graceDays?: number;
}

export interface PurgeExpiredEvidenceOptions extends PurgeOptions {
    /** Archived evidence older than this many days is eligible. Default: 365 */
    graceDays?: number;
}

/**
 * How long the identity write artefacts are kept (#2843 finding 27).
 *
 * 730 days, matching `risk-snapshot-jobs.ts` — one retention answer for
 * compliance artefacts rather than two — and chosen between two real
 * pressures:
 *
 *   KEEP IT LONG ENOUGH. `IdentityWriteJournal` is the evidence that a
 *     directory write happened, and the write ladder's own refusal text says
 *     the seven-day dwell exists so an operator can compare a pass against
 *     what HR and IT actually did. An auditor sampling a 12-month period in
 *     early 2026 needs early-2025 rows present, so two cycles is the floor.
 *
 *   DO NOT KEEP IT FOREVER. The journal stores `externalUserId` and
 *     `priorStateJson` — directory identifiers for real people. Unbounded
 *     retention is a data-minimisation exposure, not only a growth one, and
 *     "forever" was the answer before this.
 */
export const DEFAULT_IDENTITY_ARTEFACT_RETENTION_DAYS = 730;

/**
 * Default: a trust center's signed-agent visit counts older than this go. The
 * rows name operators and never people, so this bounds growth, not exposure: a
 * year keeps every month comparable with the same month before it.
 */
export const DEFAULT_TRUST_CENTER_AGENT_VISIT_RETENTION_DAYS = 365;

export interface PurgeResult {
    model: string;
    scanned: number;
    purged: number;
    /**
     * Rows a RESTRICT child still holds down — #5083.
     *
     * REQUIRED, not optional, so every producer states it: an absent count and
     * a zero count read identically to a caller, and the whole point of this
     * number is to be noticed. A blocked row stays soft-deleted and is retried
     * on the next pass, so a figure that stays non-zero day after day is the
     * signal that an edge needs deciding rather than retrying.
     */
    blocked: number;
    dryRun: boolean;
}

/** A purge that works row by row, so one row's failure is its own. */
export interface RowPurgeResult extends PurgeResult {
    /**
     * Rows that failed for any reason but a foreign key, or that went without
     * their audit row. The rest of the run goes on; `data-lifecycle` then ends
     * as failed.
     */
    failed: number;
}

export interface RetentionSweepResult {
    model: string;
    scanned: number;
    expired: number;
}

// ═══════════════════════════════════════════════════════════════════
// 1. Purge Soft-Deleted Records (across all models)
// ═══════════════════════════════════════════════════════════════════

type LifecycleDb = typeof defaultPrisma;

/** One owning-client transaction about one tenant's row. */
async function inTenantTx<T>(db: LifecycleDb, tenantId: string, fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return runWithAuditContext({ tenantId, source: 'job' }, () => db.$transaction(fn));
}

/**
 * Delete one evidence row and, when nothing else holds them, its stored file
 * and the versions that file replaced: the row and the claim in one
 * transaction, the bytes after it. A row a RESTRICT child holds down takes its
 * claim back with it, and keeps its files.
 *
 * With `lapsedBefore`, the row goes only if it is still archived and lapsed
 * before then: its date may have been moved, or it restored, since the list was
 * read. Null when it stays.
 */
async function purgeEvidenceRow(
    db: LifecycleDb,
    row: { id: string; tenantId: string; fileRecordId?: string | null },
    lapsedBefore?: Date,
): Promise<FileReleaseOutcome | null> {
    const claim = await inTenantTx(db, row.tenantId, async (tx) => {
        // First, so a row that stays keeps its knowledge too.
        if (lapsedBefore) {
            const [due] = await tx.$queryRaw<Array<{ due: boolean }>>`
                SELECT "isArchived" AND COALESCE("expiredAt" < ${lapsedBefore.toISOString()}::timestamptz AT TIME ZONE 'UTC', false) AS "due"
                  FROM "Evidence" WHERE "id" = ${row.id} FOR UPDATE`;
            if (!due?.due) return null;
        }
        await deleteKnowledgeOfPurgedRow(tx, 'Evidence', row.tenantId, row.id);
        await tx.$executeRawUnsafe('DELETE FROM "Evidence" WHERE "id" = $1', row.id);
        return claimUnheldFiles(tx, { tenantId: row.tenantId, fileRecordIds: [row.fileRecordId], reader: tx });
    });
    return claim && releaseClaimedFiles(claim);
}

/**
 * Delete one soft-deleted file record, and its bytes first. False when the row
 * must stay: something still holds the file, or its bytes could not be deleted
 * and the row is the only pointer to them. The version it replaced is named by
 * this row alone, so what can go of it is claimed before the row does.
 */
async function purgeFileRecordRow(db: LifecycleDb, row: { id: string; tenantId: string }): Promise<boolean> {
    const { file, older } = await inTenantTx(db, row.tenantId, async (tx) => {
        const { claimed } = await claimUnheldFiles(tx, { tenantId: row.tenantId, fileRecordIds: [row.id], reader: tx });
        const [locked] = await lockFiles(tx, row.tenantId, [row.id]);
        return {
            file: locked?.status === 'DELETED' ? locked : null,
            older: claimed.filter((f) => f.id !== row.id),
        };
    });
    await releaseClaimedFiles({ claimed: older, held: 0 });
    if (!file || !(await deleteFileBytes(file))) return false;
    await db.$executeRawUnsafe('DELETE FROM "FileRecord" WHERE "id" = $1', row.id);
    return true;
}

/** An upload this old that is still not stored was abandoned. */
const ABANDONED_UPLOAD_AGE_MS = 24 * 60 * 60_000;
/** Abandoned uploads read at a time, and so claimed in one transaction at most. */
const ABANDONED_UPLOAD_PAGE = 100;

/**
 * Release the files of uploads that never finished: recorded `PENDING` or
 * `FAILED` more than a day ago, with nothing holding them. An upload is now
 * recorded and marked stored in one transaction, so these are rows an earlier
 * build left behind.
 *
 * A file found infected is left alone, because its record keeps the verdict and
 * an owner may still clear it. So is one a record points at. Both are walked
 * past on every run, hence the cursor rather than a limit they could fill.
 */
export async function releaseAbandonedUploads(options: PurgeOptions = {}): Promise<FileReleaseOutcome> {
    return runJob('release-abandoned-uploads', async () => {
        const db = options.db ?? defaultPrisma;
        const now = options.now ?? new Date();
        const total: FileReleaseOutcome = { deleted: 0, held: 0, failed: 0 };
        if (options.dryRun) return total;
        let after = '';
        for (;;) { // guardrail-allow: n+1 — pages by id; each page is one read
            const page = await db.fileRecord.findMany({
                where: {
                    id: { gt: after },
                    status: { in: ['PENDING', 'FAILED'] },
                    scanStatus: { not: 'INFECTED' },
                    deletedAt: null,
                    createdAt: { lt: new Date(now.getTime() - ABANDONED_UPLOAD_AGE_MS) },
                    ...(options.tenantId ? { tenantId: options.tenantId } : {}),
                },
                orderBy: { id: 'asc' },
                take: ABANDONED_UPLOAD_PAGE,
                select: { id: true, tenantId: true },
            });
            for (const tenantId of new Set(page.map((f) => f.tenantId))) {
                const ids = page.filter((f) => f.tenantId === tenantId).map((f) => f.id);
                const claim = await inTenantTx(db, tenantId, async (tx) => {
                    // Asked again under the lock: one may have been stored since.
                    const unfinished = (await lockFiles(tx, tenantId, ids))
                        .filter((f) => f.status === 'PENDING' || f.status === 'FAILED');
                    return claimUnheldFiles(tx, { tenantId, fileRecordIds: unfinished.map((f) => f.id), reader: tx });
                });
                const outcome = await releaseClaimedFiles(claim);
                total.deleted += outcome.deleted;
                total.held += outcome.held;
                total.failed += outcome.failed;
            }
            if (page.length < ABANDONED_UPLOAD_PAGE) break;
            after = page[page.length - 1].id;
        }
        if (total.deleted + total.held + total.failed > 0) {
            logger.info('release-abandoned-uploads', { component: 'job', ...total });
        }
        return total;
    }, { tenantId: options.tenantId });
}

/** How long a claimed file is left to the request that claimed it. */
const FILE_RELEASE_GRACE_MS = 10 * 60_000;
/** Files one pass finishes. The rest wait for the next day's. */
const FILE_RELEASE_BATCH = 1_000;

/**
 * Finish the file deletions a request could not: claimed (`DELETED`) with no
 * `deletedAt`, because the storage provider refused or the process stopped
 * between the commit and the delete.
 */
export async function finishFileReleases(options: PurgeOptions = {}): Promise<FileReleaseOutcome> {
    return runJob('finish-file-releases', async () => {
        const db = options.db ?? defaultPrisma;
        const now = options.now ?? new Date();
        const owed = await db.fileRecord.findMany({
            where: {
                status: 'DELETED',
                deletedAt: null,
                updatedAt: { lt: new Date(now.getTime() - FILE_RELEASE_GRACE_MS) },
                ...(options.tenantId ? { tenantId: options.tenantId } : {}),
            },
            orderBy: { updatedAt: 'asc' },
            take: FILE_RELEASE_BATCH,
            select: { id: true, tenantId: true, pathKey: true, storageProvider: true },
        });
        if (options.dryRun || owed.length === 0) return { deleted: 0, held: 0, failed: 0 };
        const outcome = await releaseClaimedFiles({ claimed: owed, held: 0 });
        logger.info('finish-file-releases', { component: 'job', scanned: owed.length, ...outcome });
        return outcome;
    }, { tenantId: options.tenantId });
}

/**
 * A foreign key still holds this row. Read from the code alone, and nothing
 * else is: a wider test would report every failure the purge hits as a row that
 * is merely held.
 */
function isForeignKeyViolation(err: unknown): boolean {
    const code = failureCode(err);
    return code === 'P2003' || code === '23503';
}

/**
 * One row that did not go through. It holds back none of the rows after it. A
 * row still in place is tried again on the next run; one already `removed` is
 * gone and only its audit row is missing. No text from the error, which can
 * quote the row's values.
 */
function rowNotPurged(
    model: string,
    row: { id: string; tenantId: string },
    err: unknown,
    removed: boolean,
): 'blocked' | 'failed' {
    const fields = { component: 'data-lifecycle', model, recordId: row.id, tenantId: row.tenantId };
    if (!removed && isForeignKeyViolation(err)) {
        logger.warn('data-lifecycle: row held by a RESTRICT child', fields);
        return 'blocked';
    }
    logger.error(
        removed
            ? 'data-lifecycle: row purged, but its audit row could not be written'
            : 'data-lifecycle: row could not be purged and is tried again on the next run',
        { ...fields, code: failureCode(err) },
    );
    return 'failed';
}

/**
 * Permanently removes soft-deleted records older than graceDays.
 *
 * Safety:
 *   - Only records with deletedAt < (now - graceDays) are purged
 *   - Hard-deletes via raw SQL to bypass soft-delete middleware
 *   - Emits DATA_PURGED audit event per record
 *   - Tenant-scoped
 *   - A row that cannot be purged is counted (`blocked`, `failed`) and the rest go on
 */
export async function purgeSoftDeletedOlderThan(
    options: PurgeSoftDeletedOptions = {},
): Promise<RowPurgeResult[]> {
    return runJob('purge-soft-deleted', async () => {
        const now = options.now ?? new Date();
        const graceDays = options.graceDays ?? DEFAULT_SOFT_DELETE_GRACE_DAYS;
        const dryRun = options.dryRun ?? false;
        const db = options.db ?? defaultPrisma;
        const cutoff = new Date(now.getTime() - graceDays * 86_400_000);

        const results: RowPurgeResult[] = [];

        for (const model of SOFT_DELETE_MODELS) {
            const key = model.charAt(0).toLowerCase() + model.slice(1);
            const delegate = (db as unknown as Record<string, ModelDelegate>)[key];
            if (!delegate) continue;

            // Find eligible records: soft-deleted before cutoff
            const whereClause: Record<string, unknown> = {
                deletedAt: { not: null, lt: cutoff },
            };
            if (options.tenantId) {
                whereClause.tenantId = options.tenantId;
            } else if (NULLABLE_TENANT_MODELS.has(model)) {
                // The scheduled sweep runs with NO tenant filter. Models whose
                // `tenantId` is nullable also hold GLOBAL rows — the shared
                // library every tenant reads — so an unfiltered purge would
                // hard-delete those platform-wide on one tenant's retention
                // clock.
                //
                // Unreachable today because `deleteControl` refuses to
                // soft-delete a global (usecases/control/mutations.ts:428), so
                // nothing ever sets `deletedAt` on one. But that is a guard in
                // a different file with nothing connecting the two, and this
                // sweep hard-deletes by raw SQL. It should be safe on its own
                // terms.
                whereClause.tenantId = { not: null };
            }

            const candidates = await delegate.findMany(withDeleted({
                where: whereClause,
                // Evidence is the only other model here with a stored file.
                select: { id: true, tenantId: true, ...(model === 'Evidence' ? { fileRecordId: true } : {}) },
            }));

            const scanned = candidates.length;
            let purged = 0;
            let blocked = 0;
            let failed = 0;

            if (!dryRun) {
                for (const record of candidates) {
                    // ── ONE BLOCKED ROW USED TO STOP THE WHOLE JOB (#5083) ──
                    //
                    // Several child FKs onto these models are ON DELETE
                    // RESTRICT (ControlTestRun, ControlTestPlan,
                    // ControlException, RiskTreatmentPlan, and the agent and
                    // peer vendor references), and the soft-delete usecases
                    // leave those children in place. So an ordinary deleted
                    // control that once had a test run raised SQLSTATE 23503
                    // here 90 days later, `runJob` rethrew, and this sweep has
                    // NO tenant filter — so one row stopped the purge for
                    // every tenant, and everything the executor awaits after
                    // it (the rest of the soft-delete models, the expired
                    // evidence purge, the identity and legacy-snapshot
                    // retention purges, `runRetentionSweep` and the
                    // soft-deleted TENANT purge) never ran. The row stays, so
                    // it happened again every day, and the retention
                    // commitments in docs/data-retention.md quietly stopped
                    // being met. The repo's own drift residue already
                    // described this hazard.
                    //
                    // The row is left soft-deleted and retried next pass: that
                    // is the honest outcome, because what SHOULD happen to the
                    // child is a per-edge product decision, not something to
                    // guess at inside a sweep. Any other failure is counted
                    // apart, and ends the job as failed once every later step
                    // has run.
                    let removed = false;
                    try {
                        if (model === 'Evidence') {
                            await purgeEvidenceRow(db, record);
                        } else if (model === 'FileRecord') {
                            if (!(await purgeFileRecordRow(db, record))) {
                                blocked++;
                                logger.warn('data-lifecycle: stored file still held, or its bytes not deleted', {
                                    component: 'data-lifecycle',
                                    model,
                                    recordId: record.id,
                                    tenantId: record.tenantId,
                                });
                                continue;
                            }
                        } else {
                            // The row's knowledge chunks first: they name it
                            // polymorphically, so no FK takes them, and a policy's
                            // versions cascade away with it and could not be named
                            // after. Harmless if the DELETE below is then refused —
                            // a soft-deleted row is not indexable anyway
                            // (services/knowledge-purge.ts).
                            await deleteKnowledgeOfPurgedRow(db, model, record.tenantId, record.id);
                            await db.$executeRawUnsafe(
                                `DELETE FROM "${model}" WHERE "id" = $1`,
                                record.id,
                            );
                        }
                        removed = true;
                        purged++;

                        // Emit audit event
                        await db.auditLog.create({
                            data: {
                                tenantId: record.tenantId,
                                action: 'DATA_PURGED',
                                entity: model,
                                entityId: record.id,
                                details: JSON.stringify({
                                    reason: 'soft_delete_grace_expired',
                                    graceDays,
                                    purgedAt: now.toISOString(),
                                }),
                            },
                        });
                    } catch (err) {
                        if (rowNotPurged(model, record, err, removed) === 'blocked') blocked++;
                        else failed++;
                    }
                }
            }

            results.push({ model, scanned, purged, blocked, failed, dryRun });

            if (scanned > 0) {
                logger.info('purge-soft-deleted', {
                    component: 'job',
                    model, scanned, purged, blocked, failed, dryRun, graceDays,
                });
            }
        }

        return results;
    }, { tenantId: options.tenantId });
}

// ═══════════════════════════════════════════════════════════════════
// 2. Purge Expired (Archived) Evidence
// ═══════════════════════════════════════════════════════════════════

/**
 * Permanently removes archived evidence that has been expired for longer
 * than the grace period. This is the final lifecycle step:
 *
 *   Evidence → expired → archived (by retention sweep) → purged (by this job)
 *
 * Safety:
 *   - Only evidence with isArchived=true AND expiredAt < (now - graceDays)
 *   - Must be soft-deleted OR archived (double-guard)
 *   - Emits DATA_PURGED audit event per record
 */
export async function purgeExpiredEvidenceOlderThan(
    options: PurgeExpiredEvidenceOptions = {},
): Promise<RowPurgeResult> {
    return runJob('purge-expired-evidence', async () => {
        const now = options.now ?? new Date();
        const graceDays = options.graceDays ?? DEFAULT_EVIDENCE_PURGE_DAYS;
        const dryRun = options.dryRun ?? false;
        const db = options.db ?? defaultPrisma;
        const cutoff = new Date(now.getTime() - graceDays * 86_400_000);

        const where: Prisma.EvidenceWhereInput = {
            isArchived: true,
            expiredAt: { not: null, lt: cutoff },
        };
        if (options.tenantId) {
            where.tenantId = options.tenantId;
        }

        const candidates = await db.evidence.findMany(withDeleted({
            where,
            select: { id: true, tenantId: true, title: true, fileRecordId: true },
        }));

        const scanned = candidates.length;
        let purged = 0;
        let blocked = 0;
        let failed = 0;

        if (!dryRun) {
            for (const ev of candidates) {
                let removed = false;
                try {
                    const files = await purgeEvidenceRow(db, ev, cutoff);
                    if (!files) continue;
                    removed = true;
                    purged++;

                    await db.auditLog.create({
                        data: {
                            tenantId: ev.tenantId,
                            action: 'DATA_PURGED',
                            entity: 'Evidence',
                            entityId: ev.id,
                            details: JSON.stringify({
                                title: ev.title,
                                reason: 'expired_evidence_grace_exceeded',
                                graceDays,
                                purgedAt: now.toISOString(),
                                files,
                            }),
                        },
                    });
                } catch (err) {
                    if (rowNotPurged('Evidence', ev, err, removed) === 'blocked') blocked++;
                    else failed++;
                }
            }
        }

        logger.info('purge-expired-evidence', {
            component: 'job', scanned, purged, blocked, failed, dryRun, graceDays,
        });

        return { model: 'Evidence', scanned, purged, blocked, failed, dryRun };
    }, { tenantId: options.tenantId });
}

// ══════════════════════════════════════════════════════════════════════════
// 3. Purge identity write artefacts past their retention window
// ══════════════════════════════════════════════════════════════════════════

/**
 * Delete `IdentityWriteJournal` and `IntegrationExecution` rows older than the
 * retention window (#2843 finding 27).
 *
 * ── WHY AGE AND NOT `retentionUntil` ──
 *
 * `RETENTION_MODELS` above is the per-row mechanism: a model joins it only
 * when `retentionUntil` is on its update schema and its edit UI, and the
 * docblock there records what happens when that price is not paid — six
 * models sat in the list as guaranteed-empty queries run daily, forever,
 * behind a policy doc claiming the dates were enforced. Neither artefact here
 * has such a column and neither should: nobody sets a retention date on an
 * individual directory write.
 *
 * ── WHY THE AUDIT ROW CARRIES COUNTS AND NOT IDS ──
 *
 * The sibling evidence purge writes one `DATA_PURGED` row per record, naming
 * it. Doing that here would defeat the purge: the identifier being destroyed
 * is `externalUserId`, and copying it into an audit row that outlives the
 * journal retains exactly the personal data this exists to remove. So the
 * attestation is per-MODEL and per-run — what was destroyed, how much, and
 * the cutoff it was measured against.
 */
export async function purgeIdentityArtefactsOlderThan(
    options: PurgeOptions & { retentionDays?: number } = {},
): Promise<PurgeResult[]> {
    return runJob('purge-identity-artefacts', async () => {
        const now = options.now ?? new Date();
        const retentionDays = options.retentionDays ?? DEFAULT_IDENTITY_ARTEFACT_RETENTION_DAYS;
        const dryRun = options.dryRun ?? false;
        const db = options.db ?? defaultPrisma;
        const cutoff = new Date(now.getTime() - retentionDays * 86_400_000);

        // Grouped BY TENANT rather than purged in one sweep, because
        // `AuditLog.tenantId` is required — an attestation belongs to a
        // tenant, and a global run that wrote one row could not say whose
        // data it destroyed. The grouping is the attestation, not an
        // optimisation.
        const scope = options.tenantId ? { tenantId: options.tenantId } : {};
        const results: PurgeResult[] = [];

        // `attemptedAt` — when the write was TRIED — not `settledAt`, which is
        // null on a row that never settled. Pruning on a nullable column would
        // keep the unsettled rows forever, and those are the ones an operator
        // most wants bounded.
        const journalByTenant = await db.identityWriteJournal.groupBy({
            by: ['tenantId'],
            where: { ...scope, attemptedAt: { lt: cutoff } },
            _count: { _all: true },
        });
        const execByTenant = await db.integrationExecution.groupBy({
            by: ['tenantId'],
            where: { ...scope, executedAt: { lt: cutoff } },
            _count: { _all: true },
        });

        const journalTotal = journalByTenant.reduce((n, g) => n + g._count._all, 0);
        const execTotal = execByTenant.reduce((n, g) => n + g._count._all, 0);

        if (!dryRun) {
            for (const g of journalByTenant) {
                await db.identityWriteJournal.deleteMany({
                    where: { tenantId: g.tenantId, attemptedAt: { lt: cutoff } },
                });
                await writePurgeAttestation(
                    db, g.tenantId, 'IdentityWriteJournal', g._count._all, retentionDays, cutoff,
                );
            }
            for (const g of execByTenant) {
                await db.integrationExecution.deleteMany({
                    where: { tenantId: g.tenantId, executedAt: { lt: cutoff } },
                });
                await writePurgeAttestation(
                    db, g.tenantId, 'IntegrationExecution', g._count._all, retentionDays, cutoff,
                );
            }
        }

        // `blocked: 0` throughout: these purges delete by a date predicate,
        // not row by row through a RESTRICT edge, so nothing here can be held
        // down. Stated rather than omitted because the field is required —
        // an absent count and a zero read the same to a caller.
        results.push({
            model: 'IdentityWriteJournal',
            scanned: journalTotal,
            purged: dryRun ? 0 : journalTotal,
            blocked: 0,
            dryRun,
        });
        results.push({
            model: 'IntegrationExecution',
            scanned: execTotal,
            purged: dryRun ? 0 : execTotal,
            blocked: 0,
            dryRun,
        });

        logger.info('identity artefact retention purge', {
            component: 'job',
            dryRun,
            retentionDays,
            cutoff: cutoff.toISOString(),
            tenants: new Set([
                ...journalByTenant.map((g) => g.tenantId),
                ...execByTenant.map((g) => g.tenantId),
            ]).size,
            journal: journalTotal,
            executions: execTotal,
        });

        return results;
    });
}

/** How long a verified integration delivery is kept: the operational default. */
export const DEFAULT_WEBHOOK_EVENT_RETENTION_DAYS = 90;

/**
 * How long an unverified one is kept: long enough to see that a webhook secret
 * is wrong, and nothing cites the row after that.
 */
export const DEFAULT_UNVERIFIED_WEBHOOK_EVENT_RETENTION_DAYS = 7;

/**
 * Delete `IntegrationWebhookEvent` rows past their age, on two clocks read off
 * `receivedAt`. A row that names a tenant was verified against that tenant's
 * connection. A row that names none was not, and holds only a provider, a hash,
 * a size and an outcome.
 *
 * The attestation is per tenant and counts only, as for the artefacts above. A
 * row with no tenant has nobody to attest to (`AuditLog.tenantId` is required),
 * so those are counted in the result and the log line. A run scoped to one
 * tenant leaves them alone.
 */
export async function purgeIntegrationWebhookEventsOlderThan(
    options: PurgeOptions & { retentionDays?: number; unverifiedRetentionDays?: number } = {},
): Promise<PurgeResult[]> {
    return runJob('purge-integration-webhook-events', async () => {
        const now = options.now ?? new Date();
        const retentionDays = options.retentionDays ?? DEFAULT_WEBHOOK_EVENT_RETENTION_DAYS;
        const unverifiedRetentionDays =
            options.unverifiedRetentionDays ?? DEFAULT_UNVERIFIED_WEBHOOK_EVENT_RETENTION_DAYS;
        const dryRun = options.dryRun ?? false;
        const db = options.db ?? defaultPrisma;
        const cutoff = new Date(now.getTime() - retentionDays * 86_400_000);
        const unverified = {
            tenantId: null,
            receivedAt: { lt: new Date(now.getTime() - unverifiedRetentionDays * 86_400_000) },
        };

        const byTenant = await db.integrationWebhookEvent.groupBy({
            by: ['tenantId'],
            where: { tenantId: options.tenantId ?? { not: null }, receivedAt: { lt: cutoff } },
            _count: { _all: true },
        });
        const verifiedTotal = byTenant.reduce((n, g) => n + g._count._all, 0);
        const unverifiedTotal = options.tenantId
            ? 0
            : await db.integrationWebhookEvent.count({ where: unverified });

        if (!dryRun) {
            for (const g of byTenant) {
                if (g.tenantId === null) continue;
                await db.integrationWebhookEvent.deleteMany({
                    where: { tenantId: g.tenantId, receivedAt: { lt: cutoff } },
                });
                await writePurgeAttestation(
                    db, g.tenantId, 'IntegrationWebhookEvent', g._count._all, retentionDays, cutoff,
                );
            }
            if (unverifiedTotal > 0) {
                await db.integrationWebhookEvent.deleteMany({ where: unverified });
            }
        }

        logger.info('integration webhook event retention purge', {
            component: 'job',
            dryRun,
            retentionDays,
            unverifiedRetentionDays,
            tenants: byTenant.length,
            verified: verifiedTotal,
            unverified: unverifiedTotal,
        });

        // `blocked: 0`: nothing references a webhook event, so no row is held.
        return [
            {
                model: 'IntegrationWebhookEvent',
                scanned: verifiedTotal,
                purged: dryRun ? 0 : verifiedTotal,
                blocked: 0,
                dryRun,
            },
            {
                model: 'IntegrationWebhookEvent:UNVERIFIED',
                scanned: unverifiedTotal,
                purged: dryRun ? 0 : unverifiedTotal,
                blocked: 0,
                dryRun,
            },
        ];
    });
}

/**
 * One `DATA_PURGED` row per tenant per model — COUNTS, never ids.
 *
 * The sibling evidence purge names each record it destroys. Doing that here
 * would defeat the purge: the identifier being removed is `externalUserId`,
 * and copying it into an audit row that outlives the journal retains exactly
 * the personal data this exists to remove.
 */
/**
 * Legacy access snapshots, and the identified people inside them (#3317).
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHAT THIS DESTROYS, AND WHY IT HAS TO
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * `LegacyAccount` holds email, display name, given and family names, username,
 * employee number, department, title and manager reference for identified
 * people in a customer's legacy application. `LegacyAccessSnapshot` is
 * deliberately IMMUTABLE — a changed account is a new row in a new snapshot,
 * never an update — which is what makes `payloadHash` recomputable months
 * later, and is also what made the history grow without bound. A connection
 * pulled daily kept everybody's access forever.
 *
 * Owner decision on #3317: a TTL sweep, 90-day default, tenant-settable.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE CLOCK IS THE CONSUMING RUN, NOT `pulledAt`
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * A snapshot pulled in March and first reconciled in September has a dispute
 * window that OPENS in September. Keying off `pulledAt` would delete it the
 * week it became relevant — which is why the consumed predicate is written
 * against the resolutions rather than against the snapshot's own dates.
 *
 * "Consumed" means `LegacyAccountResolution` rows exist for it, and that is the
 * only consumption signal there is: the schema has exactly two relations into
 * `LegacyAccessSnapshot` — `accounts` and `resolutions` — and only four modules
 * in `src/` touch the delegate at all.
 *
 * MAX(resolution.createdAt) is expressed as "no resolution newer than the
 * cutoff" rather than computed in memory. Same predicate, one query, and it
 * cannot be wrong about a snapshot with thousands of resolutions.
 *
 * It is the LAST consuming run, not the first. A snapshot reconciled twice has
 * its window reopened by the second run, because the suggestions a reviewer
 * might dispute are that run's.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * AN UNCONSUMED SNAPSHOT STILL AGES OUT, ON A SHORTER CLOCK
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Otherwise a connection that pulls and never reconciles — a mapping left
 * half-configured, a campaign never launched — accumulates named people
 * indefinitely, which is the exact case #3317 was filed about. It gets a
 * shorter bound because NOTHING CITES IT: no recertification artefact points at
 * a snapshot with no resolutions, so deleting it costs a re-pull rather than
 * evidence.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * A COUPLING WORTH KNOWING ABOUT
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * `LegacyAccountResolution` CASCADEs from `IntegrationExecution`, which
 * `purgeIdentityArtefactsOlderThan` deletes after
 * DEFAULT_IDENTITY_ARTEFACT_RETENTION_DAYS (730). So the consumption signal is
 * itself perishable: if that window were ever shortened below the legacy
 * snapshot window, a CONSUMED snapshot would silently reclassify as unconsumed
 * and be destroyed on the SHORTER clock, inside its own dispute window.
 *
 * 730 against 90 leaves eight times the headroom today. The invariant is
 * asserted in `tests/integration/legacy-snapshot-retention.test.ts` rather than
 * left as a comment, because the failure is silent and the two numbers live in
 * different files.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHAT IT DOES NOT DO
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * It does not purge the accounts while keeping the snapshot row. That was the
 * third option in #3317 and it is the worst: `verifySnapshotPayloadHash` would
 * report every stripped snapshot as unverifiable, preserving the APPEARANCE of
 * integrity evidence while destroying the thing that could verify it. The
 * accounts go when the snapshot goes, by CASCADE, or neither goes.
 *
 * It is also not the DSAR path. Erasure already reaches these tables when a
 * subject asks; this is the DORMANT case erasure never hears about.
 */
export const DEFAULT_LEGACY_SNAPSHOT_RETENTION_DAYS = 90;

/**
 * The unconsumed bound. 30 is a CHOSEN default, not one the #3317 decision
 * supplied — it says only "probably shorter". A tenant setting, so revising it
 * is configuration rather than a release.
 */
export const DEFAULT_LEGACY_SNAPSHOT_UNCONSUMED_RETENTION_DAYS = 30;

export interface PurgeLegacySnapshotOptions extends PurgeOptions {
    /** Overrides the tenant setting. Used by the scheduled job's dry run. */
    retentionDays?: number;
    unconsumedRetentionDays?: number;
}

export async function purgeLegacyAccessSnapshotsOlderThan(
    options: PurgeLegacySnapshotOptions = {},
): Promise<PurgeResult[]> {
    return runJob('purge-legacy-access-snapshots', async () => {
        const now = options.now ?? new Date();
        const dryRun = options.dryRun ?? false;
        const db = options.db ?? defaultPrisma;

        // PER TENANT, for two independent reasons, and the first is not an
        // optimisation: the windows are TENANT SETTINGS, so there is no single
        // cutoff to sweep with. The second is the one the identity-artefact
        // purge records — `AuditLog.tenantId` is required, so a global run that
        // wrote one attestation could not say whose data it destroyed.
        const tenantIds = options.tenantId
            ? [options.tenantId]
            : (
                await db.legacyAccessSnapshot.groupBy({
                    by: ['tenantId'],
                    _count: { _all: true },
                })
            ).map((g) => g.tenantId);

        // ── TWO HOISTED READS, NOT TWO PER TENANT ──
        //
        // `query-shape-guardrails` Layer D1 refused the obvious shape (settings
        // read and snapshot scan inside the tenant loop) and was right to: a
        // daily job over every tenant with legacy snapshots would issue 2N
        // queries. The same guard forced the same correction on
        // `legacy-adjudication.ts`, which is a sign it is the right shape here
        // rather than a hoop.
        //
        // The windows differ per tenant, so the scan cannot use one cutoff pair.
        // It uses one OR arm PER TENANT instead, each carrying that tenant's own
        // cutoffs — one round trip whatever the tenant count.
        const settingsRows = await db.tenantSecuritySettings.findMany({
            where: { tenantId: { in: tenantIds } },
            select: {
                tenantId: true,
                legacySnapshotRetentionDays: true,
                legacySnapshotUnconsumedRetentionDays: true,
            },
        });
        const settingsByTenant = new Map(settingsRows.map((r) => [r.tenantId, r]));

        // An explicit option wins, then the tenant setting, then the default. A
        // tenant with NO settings row has never opened the security page; it must
        // still be swept, or "no settings" becomes an opt-out of retention nobody
        // chose.
        const windowFor = (tenantId: string): { consumed: Date; unconsumed: Date } => {
            const row = settingsByTenant.get(tenantId);
            const retentionDays = options.retentionDays
                ?? row?.legacySnapshotRetentionDays
                ?? DEFAULT_LEGACY_SNAPSHOT_RETENTION_DAYS;
            const unconsumedRetentionDays = options.unconsumedRetentionDays
                ?? row?.legacySnapshotUnconsumedRetentionDays
                ?? DEFAULT_LEGACY_SNAPSHOT_UNCONSUMED_RETENTION_DAYS;
            return {
                consumed: new Date(now.getTime() - retentionDays * 86_400_000),
                unconsumed: new Date(now.getTime() - unconsumedRetentionDays * 86_400_000),
            };
        };

        // The two arms per tenant are DISJOINT by construction (`some` against
        // `none`), so no snapshot can be selected twice and the counts add.
        const tenantArms: Prisma.LegacyAccessSnapshotWhereInput[] = tenantIds.map((tenantId) => {
            const w = windowFor(tenantId);
            return {
                tenantId,
                OR: [
                    {
                        // Consumed, and no consuming run is newer than the cutoff
                        // — i.e. MAX(resolution.createdAt) < cutoff, expressed as
                        // a relation filter so it is one query rather than a scan
                        // of every resolution.
                        resolutions: { some: {} },
                        NOT: { resolutions: { some: { createdAt: { gte: w.consumed } } } },
                    },
                    {
                        // Never consumed, on its own shorter clock.
                        resolutions: { none: {} },
                        pulledAt: { lt: w.unconsumed },
                    },
                ],
            };
        });

        // The ACCOUNT count is the number this issue is about, and it has to be
        // read BEFORE the delete because the accounts go by CASCADE — afterwards
        // there is nothing left to count, and an attestation naming only
        // snapshots would understate what was destroyed by three or four orders
        // of magnitude.
        const doomed = tenantArms.length === 0
            ? []
            : await db.legacyAccessSnapshot.findMany({
                where: { OR: tenantArms },
                // `resolutions` is counted only to say WHICH ARM selected the
                // row (any resolution = consumed), so each attestation can name
                // its own retention basis (#5307).
                select: {
                    id: true,
                    tenantId: true,
                    _count: { select: { accounts: true, resolutions: true } },
                },
            });

        // Per tenant AND per arm. The two arms run on different clocks, so one
        // attestation per model for both would state one arm's window and
        // cutoff for rows the other arm deleted (#5307).
        type Arm = { snapshots: number; accounts: number };
        const byTenant = new Map<string, { ids: string[]; consumed: Arm; unconsumed: Arm }>();
        for (const row of doomed) {
            const entry = byTenant.get(row.tenantId) ?? {
                ids: [],
                consumed: { snapshots: 0, accounts: 0 },
                unconsumed: { snapshots: 0, accounts: 0 },
            };
            entry.ids.push(row.id);
            const arm = row._count.resolutions > 0 ? entry.consumed : entry.unconsumed;
            arm.snapshots += 1;
            arm.accounts += row._count.accounts;
            byTenant.set(row.tenantId, entry);
        }

        const snapshotsTotal = doomed.length;
        const accountsTotal = doomed.reduce((n, s) => n + s._count.accounts, 0);

        if (!dryRun) {
            // WRITES per tenant, and that grouping is the attestation rather than
            // an optimisation: `AuditLog.tenantId` is required, so a single global
            // delete could not record whose data it destroyed.
            for (const [tenantId, entry] of byTenant) {
                const w = windowFor(tenantId);
                await db.legacyAccessSnapshot.deleteMany({
                    where: { tenantId, id: { in: entry.ids } },
                });
                // One attestation per (model, arm), each stating the window and
                // cutoff that actually selected its rows (#5307). An arm that
                // deleted nothing writes nothing: an attestation for a
                // destruction that did not happen is worse than none.
                const arms = [
                    {
                        basis: 'CONSUMED' as const,
                        counts: entry.consumed,
                        days: options.retentionDays
                            ?? settingsByTenant.get(tenantId)?.legacySnapshotRetentionDays
                            ?? DEFAULT_LEGACY_SNAPSHOT_RETENTION_DAYS,
                        cutoff: w.consumed,
                    },
                    {
                        basis: 'UNCONSUMED' as const,
                        counts: entry.unconsumed,
                        days: options.unconsumedRetentionDays
                            ?? settingsByTenant.get(tenantId)?.legacySnapshotUnconsumedRetentionDays
                            ?? DEFAULT_LEGACY_SNAPSHOT_UNCONSUMED_RETENTION_DAYS,
                        cutoff: w.unconsumed,
                    },
                ];
                for (const arm of arms) {
                    if (arm.counts.snapshots === 0) continue;
                    await writePurgeAttestation(
                        db, tenantId, 'LegacyAccessSnapshot', arm.counts.snapshots,
                        arm.days, arm.cutoff, arm.basis,
                    );
                    // A SECOND attestation, for the accounts. They are a
                    // different model, and the audit row for a PII destruction
                    // should not have to be inferred from a parent's.
                    await writePurgeAttestation(
                        db, tenantId, 'LegacyAccount', arm.counts.accounts,
                        arm.days, arm.cutoff, arm.basis,
                    );
                }
            }
        }

        logger.info('legacy access snapshot retention purge', {
            component: 'job',
            dryRun,
            tenants: tenantIds.length,
            snapshots: snapshotsTotal,
            accounts: accountsTotal,
        });

        return [
            {
                model: 'LegacyAccessSnapshot',
                scanned: snapshotsTotal,
                purged: dryRun ? 0 : snapshotsTotal,
                blocked: 0,
                dryRun,
            },
            {
                model: 'LegacyAccount',
                scanned: accountsTotal,
                purged: dryRun ? 0 : accountsTotal,
                blocked: 0,
                dryRun,
            },
        ];
    });
}

// ══════════════════════════════════════════════════════════════════════════
// Agent memories past their retention, and replaced ones past the keep period
// ══════════════════════════════════════════════════════════════════════════

/**
 * Delete the agent memories nobody can recall any more (agent memory, Step 8;
 * owner decision D-MEM-10, 2026-12-21; `docs/agent-memory-design.md`):
 *
 *   EXPIRED   `expiresAt < now`. The retention the writing version set, at most
 *             365 days. Recall stopped returning the row at `expiresAt`, and
 *             the next sweep deletes it, whatever the tenant's settings say.
 *   REPLACED  `supersededAt <= now - keepDays`, for a row not already expired.
 *             Recall stopped returning it when a newer memory replaced it. How
 *             long it is kept after that is the tenant's
 *             `agentMemoryReplacedKeepDays` (0, 7, 30 or 90; default 0, the
 *             next sweep). A value off the list reads as 0.
 *
 * The two bases are DISJOINT by construction (a REPLACED row is not expired),
 * so no row is counted twice and each attestation names its own basis.
 *
 * ── PER TENANT, COUNTS ONLY ──
 *
 * One `DATA_PURGED` row per tenant and basis, carrying the count, the days and
 * the cutoff, never an id or a text: a memory can name a person, and an audit
 * row naming the memory would outlive it. The deletes go through
 * `AgentMemoryRepository`, the table's one write seam.
 *
 * `blocked` is 0: nothing references `AgentMemory` by a foreign key, and
 * `supersedesId` is a plain id, so deleting a replaced row leaves the memory
 * that replaced it alone.
 */
export async function purgeRetiredAgentMemories(options: PurgeOptions = {}): Promise<PurgeResult[]> {
    return runJob('purge-agent-memories', async () => {
        const now = options.now ?? new Date();
        const dryRun = options.dryRun ?? false;
        const db = options.db ?? defaultPrisma;
        const scope = options.tenantId ? { tenantId: options.tenantId } : {};

        // ── EXPIRED: one read, then one delete per tenant ──
        const expiredByTenant = await db.agentMemory.groupBy({
            by: ['tenantId'],
            where: { ...scope, expiresAt: { lt: now } },
            _count: { _all: true },
        });

        // ── REPLACED: the tenants holding any, their keep periods, then one
        // read with an OR arm per tenant carrying that tenant's own cutoff ──
        const replacedTenantIds = (
            await db.agentMemory.groupBy({
                by: ['tenantId'],
                where: { ...scope, supersededAt: { not: null }, expiresAt: { gte: now } },
                _count: { _all: true },
            })
        ).map((g) => g.tenantId);
        const keepRows = replacedTenantIds.length === 0
            ? []
            : await db.tenantSecuritySettings.findMany({
                where: { tenantId: { in: replacedTenantIds } },
                select: { tenantId: true, agentMemoryReplacedKeepDays: true },
            });
        const keepByTenant = new Map(
            keepRows.map((r) => [r.tenantId, readAgentMemoryReplacedKeepDays(r.agentMemoryReplacedKeepDays)]),
        );
        // A tenant with no settings row has never opened the page: it reads the
        // default, never "keep forever".
        const keepDaysFor = (tenantId: string): number =>
            keepByTenant.get(tenantId) ?? DEFAULT_AGENT_MEMORY_REPLACED_KEEP_DAYS;
        const replacedCutoff = (tenantId: string): Date =>
            new Date(now.getTime() - keepDaysFor(tenantId) * 86_400_000);
        const replacedByTenant = replacedTenantIds.length === 0
            ? []
            : await db.agentMemory.groupBy({
                by: ['tenantId'],
                where: {
                    OR: replacedTenantIds.map((tenantId) => ({
                        tenantId,
                        supersededAt: { not: null, lte: replacedCutoff(tenantId) },
                        expiresAt: { gte: now },
                    })),
                },
                _count: { _all: true },
            });

        const expiredScanned = expiredByTenant.reduce((n, g) => n + g._count._all, 0);
        const replacedScanned = replacedByTenant.reduce((n, g) => n + g._count._all, 0);
        let expiredPurged = 0;
        let replacedPurged = 0;

        if (!dryRun) {
            for (const g of expiredByTenant) {
                const purged = await AgentMemoryRepository.purgeExpired(db, g.tenantId, now);
                expiredPurged += purged;
                if (purged > 0) {
                    await writePurgeAttestation(db, g.tenantId, 'AgentMemory', purged, 0, now, 'EXPIRED');
                }
            }
            for (const g of replacedByTenant) {
                const cutoff = replacedCutoff(g.tenantId);
                const purged = await AgentMemoryRepository.purgeReplaced(db, g.tenantId, cutoff);
                replacedPurged += purged;
                if (purged > 0) {
                    await writePurgeAttestation(
                        db, g.tenantId, 'AgentMemory', purged, keepDaysFor(g.tenantId), cutoff, 'REPLACED',
                    );
                }
            }
            recordAgentMemoryPurge({ basis: 'expired', count: expiredPurged });
            recordAgentMemoryPurge({ basis: 'replaced', count: replacedPurged });
        }

        logger.info('agent memory retention purge', {
            component: 'job',
            dryRun,
            tenants: new Set([...expiredByTenant, ...replacedByTenant].map((g) => g.tenantId)).size,
            expired: dryRun ? expiredScanned : expiredPurged,
            replaced: dryRun ? replacedScanned : replacedPurged,
        });

        return [
            { model: 'AgentMemory:EXPIRED', scanned: expiredScanned, purged: expiredPurged, blocked: 0, dryRun },
            { model: 'AgentMemory:REPLACED', scanned: replacedScanned, purged: replacedPurged, blocked: 0, dryRun },
        ];
    }, { tenantId: options.tenantId });
}

/**
 * Saved chats with the assistant, `assistantChatKeepDays` after their last
 * turn. The period is the workspace's as it stands now, also where saving has
 * been turned off since. The attestation is a count: whose they were, and what
 * about, was theirs alone.
 */
export async function purgeExpiredAssistantChats(options: PurgeOptions = {}): Promise<PurgeResult> {
    return runJob('purge-assistant-chats', async () => {
        const now = options.now ?? new Date();
        const dryRun = options.dryRun ?? false;
        const db = options.db ?? defaultPrisma;
        const tenantIds = await AssistantChatRepository.tenantsWithChats(db, options.tenantId);
        const settings = tenantIds.length === 0
            ? []
            : await db.tenantSecuritySettings.findMany({
                where: { tenantId: { in: tenantIds } },
                select: { tenantId: true, ...ASSISTANT_SETTINGS_SELECT },
            });
        const settingsOf = new Map(settings.map((row) => [row.tenantId, row]));
        let scanned = 0;
        for (const tenantId of tenantIds) {
            const { chatKeepDays } = assistantSettingsFrom(settingsOf.get(tenantId));
            const cutoff = new Date(now.getTime() - chatKeepDays * 86_400_000);
            const count = await AssistantChatRepository.purgeOlderThan(db, tenantId, cutoff, dryRun);
            scanned += count;
            if (!dryRun && count > 0) await writePurgeAttestation(db, tenantId, 'AssistantChat', count, chatKeepDays, cutoff);
        }
        // `blocked` is 0: only a chat's own turns name it, and they go with it.
        return { model: 'AssistantChat', scanned, purged: dryRun ? 0 : scanned, blocked: 0, dryRun };
    }, { tenantId: options.tenantId });
}

/** Signed-agent visit counts (`TrustCenterAgentVisitDay`) past their year. */
export async function purgeTrustCenterAgentVisitsOlderThan(
    options: PurgeOptions & { retentionDays?: number } = {},
): Promise<PurgeResult> {
    return runJob('purge-trust-center-agent-visits', async () => {
        const now = options.now ?? new Date();
        const retentionDays = options.retentionDays ?? DEFAULT_TRUST_CENTER_AGENT_VISIT_RETENTION_DAYS;
        const dryRun = options.dryRun ?? false;
        const db = options.db ?? defaultPrisma;
        const cutoff = new Date(now.getTime() - retentionDays * 86_400_000);
        // Compared as a DATE: the cutoff's own day is kept whole.
        const where = { ...(options.tenantId ? { tenantId: options.tenantId } : {}), day: { lt: cutoff } };

        const byTenant = await db.trustCenterAgentVisitDay.groupBy({
            by: ['tenantId'],
            where,
            _count: { _all: true },
        });
        const scanned = byTenant.reduce((n, g) => n + g._count._all, 0);
        let purged = 0;
        if (!dryRun) {
            for (const g of byTenant) {
                const { count } = await db.trustCenterAgentVisitDay.deleteMany({ where: { ...where, tenantId: g.tenantId } });
                purged += count;
                await writePurgeAttestation(db, g.tenantId, 'TrustCenterAgentVisitDay', count, retentionDays, cutoff);
            }
        }
        // `blocked` is 0: nothing references the table.
        return { model: 'TrustCenterAgentVisitDay', scanned, purged, blocked: 0, dryRun };
    }, { tenantId: options.tenantId });
}

/**
 * Delete the files on an audit client's evidence requests that are past the
 * period the firm set for the workspace (Infleqt Audit, owner decision 24;
 * `usecases/client-file-retention.ts` says what the period governs): the
 * client's uploads no Evidence row stands for, and the firm's template files.
 * Only on a request that can no longer use them, asked again with the request
 * and its audit locked, so an audit reopened meanwhile keeps its files.
 *
 * The row stays, with the file's name and when it was deleted; the bytes go as
 * a removal's do (`stored-file-release.ts`), so a file something else holds
 * stays. One attestation per workspace and table, with the count.
 */
export async function purgeClientFilesPastPeriod(options: PurgeOptions = {}): Promise<RowPurgeResult[]> {
    return runJob('purge-client-files', async () => {
        const now = options.now ?? new Date();
        const dryRun = options.dryRun ?? false;
        const db = options.db ?? defaultPrisma;
        const items = { model: 'AuditEvidenceRequestClientItem', scanned: 0, purged: 0, blocked: 0, failed: 0, dryRun };
        const templates = { ...items, model: 'AuditEvidenceRequestTemplate' };

        const periods = await db.tenantSecuritySettings.findMany({
            where: {
                clientFileRetentionYears: { not: null },
                tenant: { deletedAt: null, organization: { productEdition: 'AUDIT' } },
                ...(options.tenantId ? { tenantId: options.tenantId } : {}),
            },
            select: { tenantId: true, clientFileRetentionYears: true },
        });
        for (const { tenantId, clientFileRetentionYears: years } of periods) {
            if (years === null) continue;
            const cutoff = clientFileCutoff(now, years);
            const itemWhere = { tenantId, ...itemPastPeriod(cutoff) };
            const templateWhere = { tenantId, ...templatePastPeriod(cutoff) };
            const requests = await db.auditEvidenceRequest.findMany({ // guardrail-allow: n+1 — one read per workspace that set a period
                where: {
                    tenantId,
                    AND: [REQUEST_IS_OVER, { OR: [{ clientItems: { some: itemWhere } }, { templates: { some: templateWhere } }] }],
                },
                select: { id: true, _count: { select: { clientItems: { where: itemWhere }, templates: { where: templateWhere } } } },
                orderBy: { id: 'asc' },
            });
            const purged = { items: 0, templates: 0 };
            for (const request of requests) {
                items.scanned += request._count.clientItems;
                templates.scanned += request._count.templates;
                if (dryRun) continue;
                try {
                    const done = await inTenantTx(db, tenantId, (tx) => dropRequestFiles(tx, tenantId, request.id, years, cutoff, now));
                    if (!done) continue;
                    purged.items += done.items;
                    purged.templates += done.templates;
                    await releaseClaimedFiles(done.claim);
                } catch (err) {
                    items[rowNotPurged('AuditEvidenceRequest', { id: request.id, tenantId }, err, false)] += 1;
                }
            }
            items.purged += purged.items;
            templates.purged += purged.templates;
            const days = Math.round((now.getTime() - cutoff.getTime()) / 86_400_000);
            if (purged.items > 0) {
                await writePurgeAttestation(db, tenantId, items.model, purged.items, days, cutoff, 'CLIENT_FILE_PERIOD');
            }
            if (purged.templates > 0) {
                await writePurgeAttestation(db, tenantId, templates.model, purged.templates, days, cutoff, 'CLIENT_FILE_PERIOD');
            }
        }
        logger.info('client file retention purge', {
            component: 'job', dryRun, tenants: periods.length,
            items: dryRun ? items.scanned : items.purged,
            templates: dryRun ? templates.scanned : templates.purged,
            failed: items.failed,
        });
        return [items, templates];
    }, { tenantId: options.tenantId });
}

/** One request's files past the period: each row keeps the name and the time, and the files are claimed. */
async function dropRequestFiles(
    tx: Prisma.TransactionClient,
    tenantId: string,
    requestId: string,
    years: number,
    cutoff: Date,
    now: Date,
): Promise<{ items: number; templates: number; claim: FileClaim } | null> {
    const over = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT r."id" FROM "AuditEvidenceRequest" r
          JOIN "Audit" a ON a."id" = r."auditId" AND a."tenantId" = r."tenantId"
         WHERE r."id" = ${requestId} AND r."tenantId" = ${tenantId}
           AND (r."status" = 'CANCELLED' OR a."status" IN ('COMPLETED', 'CANCELLED'))
           FOR UPDATE OF r FOR SHARE OF a`;
    if (over.length === 0) return null; // Reopened since the list was read.
    // Held until the deletion commits: a change of the period either commits
    // first and is read here, or waits until this is done.
    if ((await heldPeriodInTx(tx, tenantId)) !== years) return null; // The next run decides by the new one.
    const select = { id: true, fileRecordId: true, fileRecord: { select: { originalName: true } } } as const;
    const items = await tx.auditEvidenceRequestClientItem.findMany({
        where: { tenantId, requestId, ...itemPastPeriod(cutoff) },
        select,
    });
    const templates = await tx.auditEvidenceRequestTemplate.findMany({
        where: { tenantId, requestId, ...templatePastPeriod(cutoff) },
        select,
    });
    const gone = (row: { fileRecord: { originalName: string } | null }) => ({
        fileRecordId: null,
        deletedFileName: row.fileRecord?.originalName ?? '',
        fileDeletedAt: now,
    });
    for (const item of items) {
        await tx.auditEvidenceRequestClientItem.updateMany({ where: { id: item.id, tenantId }, data: gone(item) });
    }
    for (const template of templates) {
        await tx.auditEvidenceRequestTemplate.updateMany({ where: { id: template.id, tenantId }, data: gone(template) });
    }
    const claim = await claimUnheldFiles(tx, {
        tenantId,
        fileRecordIds: [...items, ...templates].map((row) => row.fileRecordId),
        reader: tx,
    });
    return { items: items.length, templates: templates.length, claim };
}

async function writePurgeAttestation(
    db: typeof defaultPrisma,
    tenantId: string,
    model: string,
    purged: number,
    retentionDays: number,
    cutoff: Date,
    /** Which retention clock selected the rows, where a sweep runs more than one. */
    basis?: string,
): Promise<void> {
    await db.auditLog.create({
        data: {
            tenantId,
            action: 'DATA_PURGED',
            entity: model,
            entityId: `retention:${cutoff.toISOString()}`,
            details: JSON.stringify({
                purged,
                retentionDays,
                cutoff: cutoff.toISOString(),
                ...(basis ? { basis } : {}),
            }),
        },
    });
}

// ═══════════════════════════════════════════════════════════════════
// 3. Cross-Model Retention Sweep
// ═══════════════════════════════════════════════════════════════════

/**
 * Scans all models with retentionUntil and soft-deletes records
 * whose retention period has elapsed. Does NOT hard-delete.
 *
 * Lifecycle: active → retention expired → soft-deleted (by this job) → purged (by purge job)
 *
 * Evidence is NOT swept here: the loop skips it, and the dedicated
 * `retention-sweep` cron runs runEvidenceRetentionSweep, which handles
 * archival. "Delegates" would imply this job calls it; it does not.
 */
export async function runRetentionSweep(
    options: PurgeOptions = {},
): Promise<RetentionSweepResult[]> {
    return runJob('retention-sweep-all', async () => {
        const now = options.now ?? new Date();
        const dryRun = options.dryRun ?? false;
        const db = options.db ?? defaultPrisma;
        const results: RetentionSweepResult[] = [];

        for (const model of RETENTION_MODELS) {
            // Evidence has its own specialized sweep (handles archival)
            if (model === 'Evidence') continue;

            const key = model.charAt(0).toLowerCase() + model.slice(1);
            const delegate = (db as unknown as Record<string, ModelDelegate>)[key];
            if (!delegate) continue;

            // Find records with retentionUntil < now AND not already soft-deleted
            const where: Record<string, unknown> = {
                retentionUntil: { not: null, lt: now },
                deletedAt: null,
            };
            if (options.tenantId) {
                where.tenantId = options.tenantId;
            }

            const candidates = await delegate.findMany({
                where,
                select: { id: true, tenantId: true },
            });

            const scanned = candidates.length;
            let expired = 0;

            if (!dryRun && scanned > 0) {
                for (const record of candidates) {
                    // Soft-delete the expired record
                    await delegate.update({
                        where: { id: record.id },
                        data: {
                            deletedAt: now,
                            deletedByUserId: null, // system action
                        },
                    });

                    // Emit audit event
                    await db.auditLog.create({
                        data: {
                            tenantId: record.tenantId,
                            action: 'DATA_EXPIRED',
                            entity: model,
                            entityId: record.id,
                            details: JSON.stringify({
                                reason: 'retention_period_elapsed',
                                expiredAt: now.toISOString(),
                            }),
                        },
                    });

                    expired++;
                }
            }

            results.push({ model, scanned, expired: dryRun ? scanned : expired });

            if (scanned > 0) {
                logger.info('retention-sweep', {
                    component: 'job', model, scanned, expired: dryRun ? scanned : expired, dryRun,
                });
            }
        }

        return results;
    }, { tenantId: options.tenantId });
}
