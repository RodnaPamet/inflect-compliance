/**
 * The small rules every cutover usecase leans on (Inflect Business P27.3): who
 * the owner is, when a cutover is over, a stale page, the first thing ERP did
 * for somebody outside, and whose key a migrated kind takes (P27.1).
 */
import type { PrismaTx } from '@/lib/db-context';
import { readFirstLiveEffectInTx } from '@/app-layer/usecases/erp/cutover/figures';
import { mayBringMigrationKind, mayLoadMigrationKind, mayReadMigrationKind } from '@/app-layer/usecases/erp/cutover/migration-view';
import {
    afterAreaLeft, areaOf, areasOf, assertCutoverVersion, dayOrNull, freezeOf, isWorkspaceOwner, moveAreaInTx, moveCutoverInTx, type CutoverRow,
} from '@/app-layer/usecases/erp/cutover/support';
import { MIGRATION_KINDS } from '@/lib/erp/cutover/migration';
import { withRestrictedAccess } from '@/lib/permissions';
import { makeRequestContext } from '../../helpers/make-context';

const cutover = (...states: [string, string][]): CutoverRow => ({
    id: 'c1', version: 3, cutoverStatus: 'OPEN', freezeJson: null, domains: states.map(([domain, domainState]) => ({ id: `d-${domain}`, domain, domainState, version: 1 })),
}) as unknown as CutoverRow;
const refused = async (run: () => unknown) => {
    try { await run(); } catch (err) { return (err as { details?: { reason?: string } }).details?.reason; }
    return 'allowed';
};
const NOW = new Date('2027-02-01T09:00:00Z');

describe('who and when', () => {
    it('knows the workspace owner by the built-in role, never by a key alone', () => {
        expect(isWorkspaceOwner(makeRequestContext('OWNER'))).toBe(true);
        expect(isWorkspaceOwner(makeRequestContext('ADMIN'))).toBe(false);
        const owner = makeRequestContext('OWNER');
        expect(isWorkspaceOwner(makeRequestContext('ADMIN', { appPermissions: owner.appPermissions }))).toBe(false);
    });

    it('ends a cutover only when no area is with ERP or still waiting', () => {
        const ctx = makeRequestContext('OWNER');
        expect(afterAreaLeft(cutover(['SALES', 'NATIVE'], ['STOCK', 'NATIVE']), 'SALES', ctx, NOW)).toEqual({});
        expect(afterAreaLeft(cutover(['SALES', 'NATIVE'], ['STOCK', 'PLANNED']), 'SALES', ctx, NOW)).toEqual({});
        expect(afterAreaLeft(cutover(['SALES', 'NATIVE'], ['STOCK', 'RETURNED']), 'SALES', ctx, NOW)).toMatchObject({ cutoverStatus: 'RETURNED', endedByUserId: 'user-1', endedAt: NOW });
    });

    it('names its areas and refuses one it does not hold', async () => {
        const c = cutover(['SALES', 'NATIVE'], ['STOCK', 'PLANNED']);
        expect(areasOf(c)).toEqual(['SALES', 'STOCK']);
        expect(areaOf(c, 'STOCK').id).toBe('d-STOCK');
        expect(await refused(() => areaOf(c, 'PAYROLL'))).toBe('ERP_CUTOVER_AREA_NOT_PLANNED');
    });

    it('reads a day and a freeze that may be absent', () => {
        expect(dayOrNull(null)).toBeNull();
        expect(dayOrNull(new Date('2027-02-01T00:00:00Z'))).toBe('2027-02-01');
        expect(freezeOf({ freezeJson: null })).toBeNull();
    });
});

describe('a page that is out of date', () => {
    const db = (count: number) => {
        const updateMany = jest.fn(async (_args: unknown) => ({ count }));
        return { updateMany, tx: { erpCutover: { updateMany }, erpCutoverDomain: { updateMany } } as unknown as PrismaTx };
    };
    const ctx = makeRequestContext('OWNER');

    it('is refused before a step, and at the write when somebody else was quicker', async () => {
        const c = cutover(['SALES', 'NATIVE']);
        expect(() => assertCutoverVersion(c, 3)).not.toThrow();
        expect(await refused(() => assertCutoverVersion(c, 2))).toBe('ERP_STALE_VERSION');
        expect(await refused(() => assertCutoverVersion(c, undefined))).toBe('ERP_STALE_VERSION');
        expect(await refused(() => moveCutoverInTx(db(0).tx, ctx, c, {}))).toBe('ERP_STALE_VERSION');
        expect(await refused(() => moveAreaInTx(db(0).tx, ctx, c.domains[0], { domainState: 'RETURNED' }))).toBe('ERP_STALE_VERSION');
    });

    it('moves one version on from the version it read, in its own workspace', async () => {
        const { updateMany, tx } = db(1);
        await moveCutoverInTx(tx, ctx, cutover(), { cutoverStatus: 'CLOSED' });
        expect(updateMany).toHaveBeenCalledWith({ where: { id: 'c1', tenantId: 'tenant-1', version: 3 }, data: { cutoverStatus: 'CLOSED', version: 4 } });
    });
});

describe('the first thing somebody outside saw', () => {
    const at = (iso: string) => new Date(iso);
    const book = { id: 'b1', timeZone: 'Europe/Sofia' };
    const first = (row: unknown) => ({ findFirst: jest.fn(async (_args: unknown) => row) });
    const lost = (...rows: { effectKind: string; sourceReference: string | null; happenedOn: Date }[]) => ({ findMany: jest.fn(async (_args: unknown) => rows) });

    it('is the earliest of a payment and a voucher, from local midnight of the day ERP started', async () => {
        const erpPaymentBatch = first({ releasedAt: at('2027-02-03T10:00:00Z') });
        const erpCashVoucher = first({ decidedAt: at('2027-02-02T10:00:00Z') });
        const tx = { erpPaymentBatch, erpCashVoucher, erpLostEffect: lost() } as unknown as PrismaTx;
        expect(await readFirstLiveEffectInTx(tx, 't1', book, 'PAYMENTS', '2027-02-01')).toEqual({ kind: 'CASH_VOUCHER', at: at('2027-02-02T10:00:00Z') });
        expect(erpPaymentBatch.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: { tenantId: 't1', bookId: 'b1', releasedAt: { gte: at('2027-01-31T22:00:00Z') } },
        }));
    });

    it('is nothing while only ERP itself was touched', async () => {
        const erpLostEffect = lost();
        const tx = { erpSalesDocument: first(null), erpLostEffect } as unknown as PrismaTx;
        expect(await readFirstLiveEffectInTx(tx, 't1', book, 'SALES', '2027-02-01')).toBeNull();
        expect(erpLostEffect.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { tenantId: 't1', bookId: 'b1', effectKind: { in: ['SALES_DOCUMENT'] }, OR: [{ settledCode: null }, { settledCode: { not: 'CONFIRMED_ABSENT' } }] },
        }));
    });

    it('is what a restore lost, though no record here shows it, and a lost filing counts only for whose service it was', async () => {
        const erpLostEffect = lost({ effectKind: 'FILING', sourceReference: 'o1', happenedOn: at('2027-02-05T00:00:00Z') });
        const none = first(null);
        const tx = {
            erpLostEffect, erpFilingAttempt: none, erpPublicationPackage: none, erpTaxPackage: none, erpFilingPacket: none, erpPayRun: none, erpDeclarationAttempt: none, erpEmploymentSubmission: none,
            erpFilingObligation: { ...none, findMany: async () => [{ id: 'o1', service: 'SOCIAL_INSURANCE_DECLARATION' }] },
        } as unknown as PrismaTx;
        expect(await readFirstLiveEffectInTx(tx, 't1', book, 'PAYROLL', '2027-02-01')).toEqual({ kind: 'LOST_IN_RESTORE', at: at('2027-02-04T22:00:00Z') });
        expect(await readFirstLiveEffectInTx(tx, 't1', book, 'FILINGS', '2027-02-01')).toBeNull();
    });

    it('is goods that left one of the company’s own warehouses', async () => {
        const erpStockMovement = first({ kind: 'SUPPLIER_RETURN', recordedAt: at('2027-02-04T08:00:00Z') });
        const tx = { erpWarehouseBook: { findMany: async () => [{ warehouseId: 'w1' }] }, erpStockMovement } as unknown as PrismaTx;
        expect(await readFirstLiveEffectInTx(tx, 't1', book, 'STOCK', '2027-02-01')).toEqual({ kind: 'STOCK_SUPPLIER_RETURN', at: at('2027-02-04T08:00:00Z') });
        expect(erpStockMovement.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ warehouseId: { in: ['w1'] } }) }));
    });
});

describe('whose key a migrated kind takes', () => {
    const owner = makeRequestContext('OWNER');
    const paid = makeRequestContext('OWNER', { appPermissions: withRestrictedAccess(owner.appPermissions, ['erp.payroll_view', 'erp.bank_view']) });
    const kinds = (may: (kind: (typeof MIGRATION_KINDS)[number]) => boolean) => MIGRATION_KINDS.filter((k) => !may(k));

    it('keeps pay and bank accounts from an owner who was not given them', () => {
        expect(kinds((k) => mayReadMigrationKind(owner, k)).sort()).toEqual(['BANK_CUTOFFS', 'PAYROLL_YTD']);
        expect(kinds((k) => mayBringMigrationKind(owner, k)).sort()).toEqual(['BANK_CUTOFFS', 'PAYROLL_YTD']);
        expect(kinds((k) => mayLoadMigrationKind(owner, k)).sort()).toEqual(['BANK_CUTOFFS', 'PAYROLL_YTD']);
        expect(kinds((k) => mayLoadMigrationKind(paid, k))).toEqual([]);
    });

    it('asks a reader for the key of typing one such record', () => {
        const reader = makeRequestContext('READER');
        for (const kind of ['CUSTOMERS', 'SUPPLIERS', 'ITEMS', 'LEAVE_BALANCES', 'STOCK_LAYERS'] as const) expect(mayLoadMigrationKind(reader, kind)).toBe(false);
        expect(mayReadMigrationKind(reader, 'LEAVE_BALANCES')).toBe(false);
    });
});
