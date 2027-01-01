/**
 * THE ONLY WRITER of the balance in the accounts (Infleqt Audit 7a):
 * `AuditInventoryLedgerBalance` and the lists it covers. Records are added and
 * never changed; the caller holds the audit's row, which keeps the numbers 1, 2, 3
 * apart (`tests/guards/audit-dataset-single-write-seam.test.ts`).
 */
import { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { LEDGER_BALANCES_PER_AUDIT } from '@/lib/audit-inventory/ledger';
import type { RequestContext } from '../types';

type Ctx = Pick<RequestContext, 'tenantId'>;

const BALANCE_SELECT = {
    id: true,
    auditId: true,
    ordinal: true,
    balanceOn: true,
    currency: true,
    balance: true,
    accounts: true,
    readFrom: true,
    ledgerDifferenceNote: true,
    recordedByUserId: true,
    recordedAt: true,
    lists: { select: { datasetId: true, datasetHash: true, listTotal: true, linesWithoutValue: true } },
} as const satisfies Prisma.AuditInventoryLedgerBalanceSelect;
export type StoredBalance = Prisma.AuditInventoryLedgerBalanceGetPayload<{ select: typeof BALANCE_SELECT }>;

export class AuditInventoryLedgerRepository {
    /** The newest first. An audit takes no more than this reads. */
    static async listForAudit(db: PrismaTx, ctx: Ctx, auditId: string): Promise<StoredBalance[]> {
        return db.auditInventoryLedgerBalance.findMany({ where: { tenantId: ctx.tenantId, auditId }, orderBy: { ordinal: 'desc' }, take: LEDGER_BALANCES_PER_AUDIT, select: BALANCE_SELECT });
    }

    /** The number of each in its audit, for the way back from a finding or a request (7f). */
    static async numbersOf(db: PrismaTx, ctx: Ctx, balanceIds: readonly string[]): Promise<Array<{ id: string; ordinal: number }>> {
        if (balanceIds.length === 0) return [];
        return db.auditInventoryLedgerBalance.findMany({ where: { tenantId: ctx.tenantId, id: { in: [...balanceIds] } }, select: { id: true, ordinal: true }, take: balanceIds.length });
    }

    static async get(db: PrismaTx, ctx: Ctx, balanceId: string): Promise<StoredBalance | null> {
        return db.auditInventoryLedgerBalance.findFirst({ where: { tenantId: ctx.tenantId, id: balanceId }, select: BALANCE_SELECT });
    }

    static async findByCommand(db: PrismaTx, ctx: Ctx, commandKey: string): Promise<StoredBalance | null> {
        return db.auditInventoryLedgerBalance.findUnique({ where: { tenantId_commandKey: { tenantId: ctx.tenantId, commandKey } }, select: BALANCE_SELECT });
    }

    /** The number of the last one; 0 for none. */
    static async lastOrdinal(db: PrismaTx, ctx: Ctx, auditId: string): Promise<number> {
        const last = await db.auditInventoryLedgerBalance.findFirst({ where: { tenantId: ctx.tenantId, auditId }, orderBy: { ordinal: 'desc' }, select: { ordinal: true } });
        return last?.ordinal ?? 0;
    }

    static async add(
        db: PrismaTx,
        ctx: Pick<RequestContext, 'tenantId' | 'userId'>,
        balance: Omit<Prisma.AuditInventoryLedgerBalanceUncheckedCreateInput, 'id' | 'tenantId' | 'recordedByUserId' | 'recordedAt' | 'lists'>,
        lists: ReadonlyArray<Omit<Prisma.AuditInventoryLedgerBalanceListCreateManyInput, 'tenantId' | 'balanceId'>>,
    ): Promise<StoredBalance> {
        const { id } = await db.auditInventoryLedgerBalance.create({ data: { ...balance, tenantId: ctx.tenantId, recordedByUserId: ctx.userId }, select: { id: true } });
        await db.auditInventoryLedgerBalanceList.createMany({ data: lists.map((list) => ({ ...list, tenantId: ctx.tenantId, balanceId: id })) });
        return db.auditInventoryLedgerBalance.findUniqueOrThrow({ where: { tenantId_id: { tenantId: ctx.tenantId, id } }, select: BALANCE_SELECT });
    }
}
