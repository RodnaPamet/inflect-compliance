/**
 * THE PERIOD AN AUDIT FIRM KEEPS A CLIENT'S FILES FOR (Infleqt Audit, owner
 * decision 24), set per client workspace on its Members page. The one writer
 * of `TenantSecuritySettings.clientFileRetentionYears`.
 *
 *   - A partner or manager sets it in person (`admin.members`, the coarse
 *     admin floor, never an API key or an agent), in an audit firm's workspace
 *     only (`NOT_IN_EDITION`). NULL, the default, deletes nothing.
 *   - A file an acceptance put into the evidence register follows the EXISTING
 *     retention flow: its Evidence row gets its date here when the period is
 *     set or changed, and at the acceptance itself (`acceptedFileRetentionInTx`).
 *     The nightly sweep then archives it and purges it 365 days later. Somebody
 *     may replace the file on the record: the date then counts from the new
 *     file's upload (`replacedFileRetentionInTx`), and the client's own upload,
 *     kept as its earlier version, goes with the record. A date
 *     a person set or cleared on the record is theirs: `retentionSetBy =
 *     'PERSON'` is never overwritten, nor is a date nobody recorded the author
 *     of.
 *   - A file only on a request (never accepted, or accepted and since purged
 *     from the register) and the firm's template files are deleted by the
 *     daily `data-lifecycle` job (`purgeClientFilesPastPeriod`), once the
 *     request can no longer use them (`REQUEST_IS_OVER`).
 *   - A change names the period it read, and, when files are already past the
 *     new one, the numbers the person was shown. Other numbers are refused and
 *     sent back, so nobody confirms a deletion they did not see.
 */
import type { Prisma } from '@prisma/client';

import type { RequestContext } from '../types';
import { assertCanManageMembers } from '../policies/admin.policies';
import { assertActingAsPerson } from '../policies/person-only.policies';
import { logEvent } from '../events/audit';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { bumpEntityCacheVersion } from '@/lib/cache/list-cache';
import { ConflictError, forbidden } from '@/lib/errors/types';
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import {
    clientFileCutoff,
    clientFileDueAt,
    totalPastDue,
    type ClientFilesPastDue,
} from '@/lib/client/file-retention';

export const CLIENT_FILE_RETENTION_CHANGED = 'CLIENT_FILE_RETENTION_CHANGED' as const;

export interface ClientFileRetentionView {
    /** The period in force, or null for none. */
    years: number | null;
    /** What is already past the period asked about; null when none was. */
    pastDue: ClientFilesPastDue | null;
}

/** Refuse a workspace outside the audit edition: only an audit firm keeps a client's files. */
async function assertAuditEdition(ctx: RequestContext): Promise<void> {
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

// ─── What the period governs ────────────────────────────────────────

/** A request that can no longer use its files: it, or its audit, is over. */
export const REQUEST_IS_OVER = {
    OR: [{ status: 'CANCELLED' }, { audit: { status: { in: ['COMPLETED', 'CANCELLED'] } } }],
} satisfies Prisma.AuditEvidenceRequestWhereInput;

/** A client's upload past the period that no Evidence row stands for. */
export const itemPastPeriod = (cutoff: Date) =>
    ({
        kind: 'FILE',
        fileRecordId: { not: null },
        promotedEvidenceId: null,
        createdAt: { lte: cutoff },
    }) satisfies Prisma.AuditEvidenceRequestClientItemWhereInput;

/** A template past the period. A copy is as old as the file it shares, not as the copy. */
export const templatePastPeriod = (cutoff: Date) =>
    ({ fileRecord: { is: { createdAt: { lte: cutoff } } } }) satisfies Prisma.AuditEvidenceRequestTemplateWhereInput;

async function countPastDue(db: PrismaTx, tenantId: string, years: number, now: Date): Promise<ClientFilesPastDue> {
    const cutoff = clientFileCutoff(now, years);
    const items = await db.auditEvidenceRequestClientItem.count({
        where: { tenantId, ...itemPastPeriod(cutoff), request: REQUEST_IS_OVER },
    });
    const templates = await db.auditEvidenceRequestTemplate.count({
        where: { tenantId, ...templatePastPeriod(cutoff), request: REQUEST_IS_OVER },
    });
    const evidenceFiles = await db.evidence.count({
        where: {
            tenantId,
            deletedAt: null,
            // Already lapsed: a new period moves its deletion no earlier.
            expiredAt: null,
            promotedFromClientItems: { some: { kind: 'FILE', createdAt: { lte: cutoff } } },
            // The file it holds now, which may have replaced the client's.
            fileRecord: { is: { createdAt: { lte: cutoff } } },
            OR: [
                { retentionSetBy: 'CLIENT_PERIOD' },
                { retentionSetBy: null, retentionUntil: null, retentionPolicy: 'NONE' },
            ],
        },
    });
    return { requestFiles: items + templates, evidenceFiles };
}

/**
 * Date every accepted client file by the period, or take the period's dates
 * off again when there is none. Rows whose date is a person's, or whose author
 * is not recorded, stay as they are. A row the sweep archived under the old
 * period comes back when its new date has not passed; one somebody had archived
 * before the sweep reached it (`expiredWhileArchived`) stays archived.
 */
async function applyPeriodInTx(db: PrismaTx, tenantId: string, years: number | null): Promise<number> {
    if (years === null) {
        return db.$executeRaw`
            UPDATE "Evidence"
               SET "retentionPolicy" = 'NONE', "retentionDays" = NULL, "retentionUntil" = NULL,
                   "retentionSetBy" = NULL, "updatedAt" = now() AT TIME ZONE 'UTC',
                   "isArchived" = "isArchived" AND ("expiredAt" IS NULL OR "expiredWhileArchived"), "expiredAt" = NULL
             WHERE "tenantId" = ${tenantId} AND "retentionSetBy" = 'CLIENT_PERIOD'`;
    }
    return db.$executeRaw`
        UPDATE "Evidence" e
           SET "retentionPolicy" = 'FIXED_DATE', "retentionDays" = NULL, "retentionUntil" = d."due",
               "retentionSetBy" = 'CLIENT_PERIOD', "updatedAt" = now() AT TIME ZONE 'UTC',
               "isArchived" = e."isArchived" AND (e."expiredAt" IS NULL OR e."expiredWhileArchived" OR d."due" <= now() AT TIME ZONE 'UTC'),
               "expiredAt" = CASE WHEN d."due" > now() AT TIME ZONE 'UTC' THEN NULL ELSE e."expiredAt" END
          FROM (SELECT held."id", GREATEST(min(i."createdAt"), max(f."createdAt")) + make_interval(years => ${years}::int) AS "due"
                  FROM "AuditEvidenceRequestClientItem" i
                  JOIN "Evidence" held ON held."id" = i."promotedEvidenceId" AND held."tenantId" = i."tenantId"
                  JOIN "FileRecord" f ON f."id" = held."fileRecordId" AND f."tenantId" = held."tenantId"
                 WHERE i."tenantId" = ${tenantId} AND i."kind" = 'FILE'
                 GROUP BY held."id") d
         WHERE e."id" = d."id" AND e."tenantId" = ${tenantId}
           AND (e."retentionSetBy" = 'CLIENT_PERIOD'
                OR (e."retentionSetBy" IS NULL AND e."retentionUntil" IS NULL AND e."retentionPolicy" = 'NONE'))`;
}

const lockKey = (tenantId: string) => `client-file-retention:${tenantId}`;

/**
 * The period, held as it is until this transaction ends: a change of it takes
 * the exclusive lock, so the two take turns. Whatever decides something about a
 * file reads it here. Whoever also locks a request locks it first, as an
 * acceptance does, or the two orders can deadlock.
 */
export async function heldPeriodInTx(db: PrismaTx, tenantId: string): Promise<number | null> {
    await db.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtext(${lockKey(tenantId)}))`;
    return readPeriod(db, tenantId);
}

/**
 * The retention an accepted upload's Evidence row is created with, or null.
 * Holding the period means a change dates the row or the acceptance reads the
 * new period.
 */
export async function acceptedFileRetentionInTx(
    db: PrismaTx,
    tenantId: string,
): Promise<((uploadedAt: Date) => Pick<Prisma.EvidenceUncheckedCreateInput, 'retentionPolicy' | 'retentionUntil' | 'retentionSetBy'>) | null> {
    if ((await readTenantEdition({ tenantId })) !== 'AUDIT') return null;
    const years = await heldPeriodInTx(db, tenantId);
    if (years === null) return null;
    return (uploadedAt) => ({
        retentionPolicy: 'FIXED_DATE',
        retentionUntil: clientFileDueAt(uploadedAt, years),
        retentionSetBy: 'CLIENT_PERIOD',
    });
}

/**
 * What replacing the file on an Evidence row does to a date the period set: it
 * counts from the new file's upload, and a lapse of the old file ends. A row
 * the period did not date is left alone. Called before the row is written, so
 * the lock is always taken before the row.
 */
export async function replacedFileRetentionInTx(
    db: PrismaTx,
    tenantId: string,
    evidenceId: string,
    uploadedAt: Date,
): Promise<Pick<Prisma.EvidenceUncheckedUpdateInput, 'retentionUntil' | 'isArchived' | 'expiredAt'>> {
    const period = await heldPeriodInTx(db, tenantId);
    const row = await db.evidence.findFirst({
        where: { id: evidenceId, tenantId },
        select: { retentionSetBy: true, expiredAt: true, expiredWhileArchived: true },
    });
    const years = row?.retentionSetBy === 'CLIENT_PERIOD' ? period : null;
    if (!row || years === null) return {};
    return {
        retentionUntil: clientFileDueAt(uploadedAt, years),
        ...(row.expiredAt ? { expiredAt: null, isArchived: row.expiredWhileArchived } : {}),
    };
}

/** As it is now, to be shown. Whoever decides something by it asks `heldPeriodInTx`. */
export async function readPeriod(db: PrismaTx, tenantId: string): Promise<number | null> {
    const row = await db.tenantSecuritySettings.findUnique({
        where: { tenantId },
        select: { clientFileRetentionYears: true },
    });
    return row?.clientFileRetentionYears ?? null;
}

// ─── The setting ────────────────────────────────────────────────────

/** The period in force and, for `forYears`, how many files are already past that one. */
export async function getClientFileRetention(
    ctx: RequestContext,
    input: { forYears?: number } = {},
): Promise<ClientFileRetentionView> {
    assertCanManageMembers(ctx);
    await assertAuditEdition(ctx);
    return runInTenantContext(ctx, async (db) => ({
        years: await readPeriod(db, ctx.tenantId),
        pastDue: input.forYears === undefined ? null : await countPastDue(db, ctx.tenantId, input.forYears, new Date()),
    }));
}

/** Set, change or remove the period. */
export async function setClientFileRetention(
    ctx: RequestContext,
    input: { years: number | null; expectedYears: number | null; confirmed?: ClientFilesPastDue },
): Promise<{ years: number | null; changed: boolean }> {
    assertCanManageMembers(ctx);
    assertActingAsPerson(ctx, 'Setting how long client files are kept');
    await assertAuditEdition(ctx);
    const changed = await runInTenantContext(ctx, async (db) => {
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey(ctx.tenantId)}))`;
        const before = await readPeriod(db, ctx.tenantId);
        if (before !== input.expectedYears) {
            throw new ConflictError('Somebody changed this period while you were here. Read it again before you change it.', {
                reason: 'CLIENT_FILE_RETENTION_CHANGED_MEANWHILE',
                years: before,
            });
        }
        if (before === input.years) return false;
        const pastDue = input.years === null ? null : await countPastDue(db, ctx.tenantId, input.years, new Date());
        if (
            pastDue &&
            totalPastDue(pastDue) > 0 &&
            (input.confirmed?.requestFiles !== pastDue.requestFiles || input.confirmed?.evidenceFiles !== pastDue.evidenceFiles)
        ) {
            throw new ConflictError('Some files are already older than this period. Confirm how many before you save it.', {
                reason: 'CLIENT_FILE_RETENTION_NOT_CONFIRMED',
                pastDue,
            });
        }
        await db.tenantSecuritySettings.upsert({
            where: { tenantId: ctx.tenantId },
            create: { tenantId: ctx.tenantId, clientFileRetentionYears: input.years },
            update: { clientFileRetentionYears: input.years },
        });
        const evidenceDated = await applyPeriodInTx(db, ctx.tenantId, input.years);
        await logEvent(db, ctx, {
            action: CLIENT_FILE_RETENTION_CHANGED,
            entityType: 'Tenant',
            entityId: ctx.tenantId,
            details: `Period client files are kept for changed from ${before ?? 'none'} to ${input.years ?? 'none'} (years)`,
            detailsJson: {
                category: 'custom',
                event: 'client_file_retention_changed',
                before: { clientFileRetentionYears: before },
                after: { clientFileRetentionYears: input.years },
                evidenceDated,
                confirmedPastDue: pastDue,
            },
        });
        return true;
    });
    // The evidence list shows each record's date.
    if (changed) await bumpEntityCacheVersion(ctx, 'evidence');
    return { years: input.years, changed };
}
