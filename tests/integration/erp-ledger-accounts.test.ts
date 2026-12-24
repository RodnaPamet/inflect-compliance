/**
 * P15.1a — AN ERP BOOK'S CHART OF ACCOUNTS AND DIMENSIONS (Inflect
 * Business), against the real database with row-level security live.
 *
 * What the part carries: an ERP-only workspace builds a chart with parent and
 * posting accounts, natures, control kinds, restrictions, required
 * dimensions, statement mappings and effective days; the same definition
 * replays and a different one under the code is refused; what an account IS
 * never changes, in the usecase and in the database; lifting a restriction
 * takes the approver and a person; dimension values are kept per book;
 * another workspace sees nothing and a workspace without ERP reaches nothing.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { runInTenantContext } from '@/lib/db-context';
import { createErpBook } from '@/app-layer/usecases/erp/books';
import {
    createErpAccount,
    createErpDimensionValue,
    listErpAccounts,
    listErpDimensionValues,
    updateErpAccount,
    updateErpDimensionValue,
} from '@/app-layer/usecases/erp/ledger-accounts';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const w = ledgerWorld(prisma, 'erpla');

beforeAll(() => w.setUp());
afterAll(async () => {
    await w.tearDown([
        (q) => prisma.erpDimensionValue.deleteMany(q),
        (q) => prisma.erpAccount.deleteMany(q),
    ]);
    await prisma.$disconnect();
});

describe('ERP chart of accounts and dimensions (P15.1a)', () => {
    it('builds a chart with parents, control accounts and mappings, and replays the same definition', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const book = await createErpBook(clerk, { code: 'CH1', entityLabel: 'Chart Test AD', taxpayerId: '123456789', openingPeriod: '2026-01' });
        const group = await createErpAccount(clerk, book.id, { code: '41', label: 'Customers group', nature: 'DEBIT', kind: 'PARENT', effectiveFrom: '2026-01-01' });
        const ar = await createErpAccount(clerk, book.id, {
            code: '411', label: 'Customers', nature: 'DEBIT', kind: 'POSTING', parentCode: '41', controlKind: 'RECEIVABLE',
            statementLine: 'bs.b.ii.1', effectiveFrom: '2026-01-01',
        });
        expect(ar).toEqual(expect.objectContaining({ parentId: group.id, statementLine: 'BS.B.II.1', controlKind: 'RECEIVABLE', replayed: false }));
        const again = await createErpAccount(clerk, book.id, {
            code: '411', label: 'Customers', nature: 'DEBIT', kind: 'POSTING', parentCode: '41', controlKind: 'RECEIVABLE',
            statementLine: 'BS.B.II.1', effectiveFrom: '2026-01-01',
        });
        expect(again).toEqual(expect.objectContaining({ id: ar.id, replayed: true }));
        expect(await reasonOf(createErpAccount(clerk, book.id, { code: '411', label: 'Customers', nature: 'CREDIT', kind: 'POSTING', effectiveFrom: '2026-01-01' })))
            .toBe('ERP_ACCOUNT_CODE_TAKEN');
        // A posting account is no parent; a parent takes no control kind.
        await createErpAccount(clerk, book.id, { code: '501', label: 'Cash', nature: 'DEBIT', kind: 'POSTING', effectiveFrom: '2026-01-01' });
        expect(await reasonOf(createErpAccount(clerk, book.id, { code: '502', label: 'x', nature: 'DEBIT', kind: 'POSTING', parentCode: '501', effectiveFrom: '2026-01-01' })))
            .toBe('ERP_ACCOUNT_PARENT_INVALID');
        expect(await reasonOf(createErpAccount(clerk, book.id, { code: '40', label: 'x', nature: 'CREDIT', kind: 'PARENT', controlKind: 'PAYABLE', effectiveFrom: '2026-01-01' })))
            .toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(createErpAccount(clerk, book.id, { code: '4X', label: 'x', nature: 'DEBIT', kind: 'POSTING', effectiveFrom: '2026-01-01' })))
            .toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(createErpAccount(clerk, book.id, { code: '503', label: 'x', nature: 'DEBIT', kind: 'POSTING', statementLine: 'XX.1', effectiveFrom: '2026-01-01' })))
            .toBe('ERP_FIELD_INVALID');

        const listed = await listErpAccounts(await w.ctxOf(w.T1, 'reader'), book.id);
        expect(listed.items.map((a) => a.code)).toEqual(['41', '411', '501']);
        expect(listed.truncated).toBe(false);
        expect((await listErpAccounts(clerk, book.id, { controlKind: 'RECEIVABLE' })).items.map((a) => a.code)).toEqual(['411']);
    });

    it('never changes what an account is, and lifts a restriction only by an approving person', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const owner = await w.ctxOf(w.T1, 'owner');
        const book = await createErpBook(clerk, { code: 'CH2', entityLabel: 'Chart Two AD', taxpayerId: '123456780', openingPeriod: '2026-01' });
        const acct = await createErpAccount(clerk, book.id, {
            code: '602', label: 'Services', nature: 'DEBIT', kind: 'POSTING', restricted: true,
            requiredDimensions: ['PROJECT', 'COST_CENTER'], effectiveFrom: '2026-01-01',
        });
        expect(acct.requiredDimensions).toEqual(['COST_CENTER', 'PROJECT']);
        const renamed = await updateErpAccount(clerk, acct.id, { expectedVersion: 1, label: 'External services', effectiveTo: '2026-12-31' });
        expect(renamed).toEqual(expect.objectContaining({ label: 'External services', effectiveTo: '2026-12-31', version: 2 }));
        expect(await reasonOf(updateErpAccount(clerk, acct.id, { expectedVersion: 1, label: 'Stale' }))).toBe('ERP_STALE_VERSION');
        expect(await reasonOf(updateErpAccount(clerk, acct.id, { expectedVersion: 2, effectiveTo: '2025-12-31' }))).toBe('ERP_FIELD_INVALID');
        // The bookkeeper cannot loosen a control; the owner can.
        expect(await reasonOf(updateErpAccount(clerk, acct.id, { expectedVersion: 2, restricted: false }))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
        expect((await updateErpAccount(owner, acct.id, { expectedVersion: 2, restricted: false })).restricted).toBe(false);

        // The database holds what an account is, whatever the writer.
        await expect(prisma.erpAccount.update({ where: { id: acct.id }, data: { nature: 'CREDIT', version: 4 } })).rejects.toThrow(/ERP_ACCOUNT_FIXED/);
        await expect(prisma.erpAccount.update({ where: { id: acct.id }, data: { controlKind: 'PAYABLE', version: 4 } })).rejects.toThrow(/ERP_ACCOUNT_FIXED/);
        await expect(prisma.erpAccount.update({ where: { id: acct.id }, data: { label: 'no version bump' } })).rejects.toThrow(/ERP_ACCOUNT_FIXED/);
        await expect(prisma.erpAccount.create({
            data: { tenantId: w.T1, bookId: book.id, code: '603', label: 'x', nature: 'DEBIT', kind: 'POSTING', parentId: acct.id, effectiveFrom: new Date('2026-01-01') },
        })).rejects.toThrow(/ERP_ACCOUNT_PARENT_INVALID/);
        await expect(prisma.erpAccount.create({
            data: { tenantId: w.T1, bookId: book.id, code: '60', label: 'x', nature: 'DEBIT', kind: 'PARENT', controlKind: 'VAT', effectiveFrom: new Date('2026-01-01') },
        })).rejects.toThrow(/ErpAccount_shape/);
    });

    it('keeps dimension values per book and lets a value be switched off', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const book = await createErpBook(clerk, { code: 'CH3', entityLabel: 'Chart Three AD', taxpayerId: '123456781', openingPeriod: '2026-01' });
        const cc = await createErpDimensionValue(clerk, book.id, { dimension: 'COST_CENTER', code: 'sofia', label: 'Sofia office' });
        expect(cc.code).toBe('SOFIA');
        expect((await createErpDimensionValue(clerk, book.id, { dimension: 'COST_CENTER', code: 'SOFIA', label: 'Sofia office' })).replayed).toBe(true);
        expect(await reasonOf(createErpDimensionValue(clerk, book.id, { dimension: 'COST_CENTER', code: 'SOFIA', label: 'Other' }))).toBe('ERP_DIMENSION_VALUE_TAKEN');
        await createErpDimensionValue(clerk, book.id, { dimension: 'PROJECT', code: 'P-1', label: 'Project one' });
        const off = await updateErpDimensionValue(clerk, cc.id, { expectedVersion: 1, active: false });
        expect(off).toEqual(expect.objectContaining({ active: false, version: 2 }));
        expect((await listErpDimensionValues(clerk, book.id, { dimension: 'COST_CENTER' })).items.map((v) => v.code)).toEqual(['SOFIA']);
        await expect(prisma.erpDimensionValue.update({ where: { id: cc.id }, data: { code: 'PLOVDIV', version: 3 } })).rejects.toThrow(/ERP_DIMENSION_VALUE_FIXED/);
    });

    it('lets nobody else in: a reader cannot write, another workspace sees nothing, a workspace without ERP reaches nothing', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const book = await createErpBook(clerk, { code: 'CH4', entityLabel: 'Chart Four AD', taxpayerId: '123456782', openingPeriod: '2026-01' });
        await createErpAccount(clerk, book.id, { code: '701', label: 'Sales', nature: 'CREDIT', kind: 'POSTING', effectiveFrom: '2026-01-01' });
        const reader = await w.ctxOf(w.T1, 'reader');
        expect(await reasonOf(createErpAccount(reader, book.id, { code: '702', label: 'x', nature: 'CREDIT', kind: 'POSTING', effectiveFrom: '2026-01-01' })))
            .toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
        const other = await w.ctxOf(w.T2, 'owner2');
        expect(await reasonOf(listErpAccounts(other, book.id))).toBe('status-404');
        const rows = await runInTenantContext(other, (db) => db.erpAccount.findMany({ where: { bookId: book.id } }));
        expect(rows).toHaveLength(0);
        const off = await w.ctxOf(w.T3, 'owner3');
        expect(await reasonOf(listErpAccounts(off, book.id))).toBe('MODULE_NOT_GRANTED');
    });
});
