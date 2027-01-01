/**
 * THE ONLY WRITER of the inventory follow-ups (Infleqt Audit 7f): which exceptions of
 * the inventory work a finding was raised for, or the client asked about
 * (`tests/guards/audit-dataset-single-write-seam.test.ts`). A row is only added, in the
 * transaction that makes its finding or request. Nothing is deleted or changed: a
 * finding in the bin, or a cancelled request, no longer holds the rows that name it.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { FOLLOW_UPS_PER_ACT, FOLLOW_UPS_READ, type FollowUpKey, type FollowUpKind } from '@/lib/audit-inventory/follow-ups';
import type { RequestContext } from '../types';

type Ctx = Pick<RequestContext, 'tenantId'>;
type Actor = Pick<RequestContext, 'tenantId' | 'userId'>;

/** What a row is read with: its finding's or request's standing, never their text. */
const WITH_STANDING = {
    finding: { select: { id: true, deletedAt: true } },
    request: { select: { id: true, number: true, status: true } },
    // Which document of which test the check was of: every check of a document is one exception.
    cutoffCheck: { select: { testId: true, flow: true, bookedOn: true } },
} as const satisfies Prisma.AuditInventoryExceptionLinkInclude;
export type StoredFollowUp = Prisma.AuditInventoryExceptionLinkGetPayload<{ include: typeof WITH_STANDING }>;

export interface FollowUpToAdd {
    auditId: string;
    key: FollowUpKey;
    itemCode: string | null;
    /** Of a document of a cut-off test: the check its raise read. */
    cutoffCheckId?: string;
}

/** Whether a row still stands: its finding is not in the bin, its request is not cancelled. */
export const isLive = (row: StoredFollowUp): boolean =>
    row.finding !== null ? row.finding.deletedAt === null : row.request !== null && row.request.status !== 'CANCELLED';

const dayOf = (day: string | null) => (day === null ? null : new Date(`${day}T00:00:00.000Z`));

function whereKey(key: FollowUpKey): Prisma.AuditInventoryExceptionLinkWhereInput {
    switch (key.source) {
        case 'COUNT_LINE':
            return { source: 'COUNT_LINE', countId: key.countId, countLineId: key.lineId };
        case 'RESULT':
            return { source: 'RESULT', runId: key.runId, resultOutcome: key.outcome, resultRank: key.rank };
        case 'ITEM':
            return { source: 'ITEM', datasetId: key.datasetId, itemCode: key.code };
        case 'LEDGER':
            return { source: 'LEDGER', ledgerBalanceId: key.balanceId };
        case 'CUTOFF':
            // Whichever of the document's checks it was raised on.
            return { source: 'CUTOFF', docNo: key.docNo, cutoffCheck: { testId: key.testId, flow: key.flow, bookedOn: dayOf(key.bookedOn) } };
    }
}

function columnsOf(key: FollowUpKey, cutoffCheckId: string | undefined) {
    switch (key.source) {
        case 'COUNT_LINE':
            return { countId: key.countId, countLineId: key.lineId };
        case 'RESULT':
            return { runId: key.runId, resultOutcome: key.outcome, resultRank: key.rank };
        case 'ITEM':
            return { datasetId: key.datasetId };
        case 'LEDGER':
            return { ledgerBalanceId: key.balanceId };
        case 'CUTOFF':
            return { cutoffCheckId: cutoffCheckId!, docNo: key.docNo };
    }
}

export class AuditInventoryExceptionLinkRepository {
    /** The rows that name these exceptions, live or not. */
    static async ofKeys(db: PrismaTx, ctx: Ctx, keys: readonly FollowUpKey[]): Promise<StoredFollowUp[]> {
        if (keys.length === 0) return [];
        return db.auditInventoryExceptionLink.findMany({
            where: { tenantId: ctx.tenantId, OR: keys.map(whereKey) },
            include: WITH_STANDING,
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            // An exception can be raised again once what held it no longer stands.
            take: keys.length * FOLLOW_UPS_READ,
        });
    }

    /** What one act raised, for a repeat of it. */
    static async ofCommand(db: PrismaTx, ctx: Ctx, commandKey: string): Promise<StoredFollowUp[]> {
        return db.auditInventoryExceptionLink.findMany({ where: { tenantId: ctx.tenantId, commandKey }, include: WITH_STANDING, orderBy: { id: 'asc' }, take: FOLLOW_UPS_PER_ACT + 1 });
    }

    /** What raised a finding, or a request. */
    static async ofTarget(db: PrismaTx, ctx: Ctx, target: { findingId: string } | { requestId: string }): Promise<StoredFollowUp[]> {
        return db.auditInventoryExceptionLink.findMany({ where: { tenantId: ctx.tenantId, ...target }, include: WITH_STANDING, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: FOLLOW_UPS_PER_ACT + 1 });
    }

    /** Everything raised in an audit, the newest first; one more than asked says there is more. */
    static async ofAudit(db: PrismaTx, ctx: Ctx, auditId: string, most: number): Promise<StoredFollowUp[]> {
        return db.auditInventoryExceptionLink.findMany({ where: { tenantId: ctx.tenantId, auditId }, include: WITH_STANDING, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: most + 1 });
    }

    static async add(db: PrismaTx, ctx: Actor, target: { findingId: string } | { requestId: string }, commandKey: string, rows: readonly FollowUpToAdd[]): Promise<void> {
        await db.auditInventoryExceptionLink.createMany({
            data: rows.map(({ auditId, key, itemCode, cutoffCheckId }) => ({
                tenantId: ctx.tenantId,
                auditId,
                source: key.source,
                ...columnsOf(key, cutoffCheckId),
                itemCode,
                ...target,
                commandKey,
                createdByUserId: ctx.userId,
            })),
        });
    }
}
