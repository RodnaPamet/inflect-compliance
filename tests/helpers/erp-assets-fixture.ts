/**
 * A synthetic book with a fixed-asset register for the asset suites (Inflect
 * Business P18.1): the accounts a class names, purchases posted through the
 * product's own commands, and the short way from a purchase to an approved
 * asset. Nothing here is a real taxpayer, and nothing reaches a live service.
 */
import type { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import type { LedgerWorld } from './erp-ledger-fixture';
import { taxWorld, type TaxBook } from './erp-tax-fixture';
import { approveErpAsset } from '@/app-layer/usecases/erp/assets/capitalize';
import { draftErpAsset, submitErpAsset, type AssetDraftInput } from '@/app-layer/usecases/erp/assets/assets';
import { approveErpDepreciation, prepareErpDepreciation } from '@/app-layer/usecases/erp/assets/depreciation';
import { approveErpAssetEvent, proposeErpAssetEvent, type AssetChangeInput } from '@/app-layer/usecases/erp/assets/events';
import { createErpAssetClass } from '@/app-layer/usecases/erp/assets/classes';
import { createErpAccount, createErpDimensionValue } from '@/app-layer/usecases/erp/ledger-accounts';
import { draftErpJournal, postErpJournal } from '@/app-layer/usecases/erp/journals';
import { approveErpSupplierBill, captureErpSupplierBill } from '@/app-layer/usecases/erp/supplier-bills';
import { postErpSupplierBill } from '@/app-layer/usecases/erp/document-posting';
import { ERP_BILL_FLAGS } from '@/lib/erp/bills';

/** The accounts a class of computers names. */
export const COMPUTERS = {
    costAccount: '204', accumulatedAccount: '2414', expenseAccount: '603', impairmentAccount: '608', gainAccount: '709', lossAccount: '609',
};

export interface AssetBook extends TaxBook {
    readonly classId: string;
    readonly supplierId: string;
}

export function assetWorld(prisma: PrismaClient, w: LedgerWorld) {
    const t = taxWorld(prisma, w);
    let seq = 0;
    const cmd = () => `asset-${randomUUID().slice(0, 8)}-${++seq}`;

    /** A VAT-registered book, the asset accounts, two cost centres and one class of computers, useful life 12 months. */
    async function openAssetBook(code: string, taxpayerId: string, periods: string[]): Promise<AssetBook> {
        const book = await t.openTaxBook(code, taxpayerId, periods, { reviewed: false });
        const clerk = await t.as('clerk');
        const account = (c: string, nature: 'DEBIT' | 'CREDIT') =>
            createErpAccount(clerk, book.bookId, { code: c, label: `Account ${c}`, nature, kind: 'POSTING', effectiveFrom: `${periods[0]}-01` });
        for (const c of ['204', '603', '608', '609', '499']) await account(c, 'DEBIT');
        for (const c of ['2414', '709']) await account(c, 'CREDIT');
        for (const c of ['CC-A', 'CC-B']) await createErpDimensionValue(clerk, book.bookId, { dimension: 'COST_CENTER', code: c, label: c });
        const made = await createErpAssetClass(clerk, book.bookId, { code: 'COMP', label: 'Computers', usefulLifeMonths: 12, taxCategory: 'IV', ...COMPUTERS });
        return { ...book, classId: made.id, supplierId: await t.supplier(`Доставчик ${code} ЕООД`, 'BG', taxpayerId) };
    }

    const money = (minor: number) => `${Math.trunc(minor / 100)}.${String(minor % 100).padStart(2, '0')}`;

    /** A captured, approved and posted bill, its net on 602. Due the day it is dated, so January's bills stand too. */
    async function bill(book: AssetBook, day: string, netMinor: number, opts: { post?: boolean } = {}) {
        const number = `B-${++seq}`;
        const vatMinor = Math.round(netMinor / 5);
        const text = [`NUMBER: ${number} @9900`, `DATE: ${day} @9700`, 'CURRENCY: EUR @9900', `TOTAL: ${money(netMinor + vatMinor)} @9600`, `LINE: 2000 ${money(netMinor)} @9400`, randomUUID()].join('\n');
        const captured = await captureErpSupplierBill(await t.as('clerk'), { bookId: book.bookId, supplierId: book.supplierId, commandId: cmd(), mimeType: 'text/plain', bytes: Buffer.from(text, 'utf8') });
        const approvedBill = await approveErpSupplierBill(await t.as('controller'), captured.bill.id, {
            expectedVersion: captured.bill.version, billNumber: number, documentDay: day, dueDay: day, currency: 'EUR', lines: [{ vatRateBp: 2000, net: money(netMinor) }],
            total: money(netMinor + vatMinor), expenseAccountCode: '602', acknowledgedFlags: [...ERP_BILL_FLAGS],
        } as Parameters<typeof approveErpSupplierBill>[2]);
        if (opts.post !== false) await postErpSupplierBill(await t.as('clerk'), approvedBill.id, { payableAccount: '401', vatAccount: '4531', expectedVersion: approvedBill.version });
        return approvedBill;
    }

    function draftOf(book: AssetBook, billId: string, day: string, costMinor: number, over: Partial<AssetDraftInput> = {}): AssetDraftInput {
        return {
            commandId: cmd(), label: 'Laptop', classId: book.classId, source: { kind: 'SUPPLIER_BILL', billId }, reference: 'INV-1', acquiredOn: day, inServiceOn: day,
            components: [{ label: 'Laptop', costMinor }], ...over,
        };
    }

    /** Drafted and sent for approval by the clerk. */
    async function submitted(book: AssetBook, draft: AssetDraftInput) {
        const made = await draftErpAsset(await t.as('clerk'), book.bookId, draft);
        return submitErpAsset(await t.as('clerk'), book.bookId, made.id, { expectedVersion: made.version });
    }

    async function approved(book: AssetBook, draft: AssetDraftInput) {
        const waiting = await submitted(book, draft);
        return approveErpAsset(await t.as('controller'), book.bookId, waiting.id, { expectedVersion: waiting.version });
    }

    /** A posted bill for exactly this cost, and the asset it bought, in the register. */
    async function owned(book: AssetBook, day: string, costMinor: number, over: Partial<AssetDraftInput> = {}) {
        const b = await bill(book, day, costMinor);
        return approved(book, draftOf(book, b.id, day, costMinor, over));
    }

    async function charge(book: AssetBook, periodCode: string) {
        const run = await prepareErpDepreciation(await t.as('clerk'), book.bookId, { commandId: cmd(), periodCode });
        return approveErpDepreciation(await t.as('controller'), book.bookId, run.id, { expectedVersion: run.version });
    }

    async function propose(book: AssetBook, assetId: string, effectiveOn: string, change: AssetChangeInput) {
        return proposeErpAssetEvent(await t.as('clerk'), book.bookId, assetId, { commandId: cmd(), effectiveOn, reference: 'PROT-1', change });
    }

    async function changed(book: AssetBook, assetId: string, effectiveOn: string, change: AssetChangeInput) {
        const e = await propose(book, assetId, effectiveOn, change);
        return approveErpAssetEvent(await t.as('controller'), book.bookId, assetId, e.id, { expectedVersion: e.version });
    }

    /** A manual journal of two lines, posted. */
    async function journal(book: AssetBook, day: string, debit: string, credit: string, amountMinor: number) {
        const clerk = await t.as('clerk');
        const draft = await draftErpJournal(clerk, book.bookId, {
            commandId: cmd(), entryDate: day,
            lines: [{ accountCode: debit, side: 'DEBIT', amount: money(amountMinor) }, { accountCode: credit, side: 'CREDIT', amount: money(amountMinor) }],
        });
        return postErpJournal(clerk, draft.id, { expectedVersion: draft.version });
    }

    /** What an account holds at the end of a day, debit positive. */
    async function balance(book: AssetBook, code: string, through = '2099-12-31'): Promise<number> {
        const sum = await prisma.erpJournalLine.aggregate({
            where: { bookId: book.bookId, account: { code }, journal: { status: 'POSTED', entryDate: { lte: new Date(`${through}T00:00:00Z`) } } }, _sum: { debitMinor: true, creditMinor: true },
        });
        return (sum._sum.debitMinor ?? 0) - (sum._sum.creditMinor ?? 0);
    }

    /**
     * Close a month as a finished close run would leave it. The run itself is
     * the period close's own suite; here only the closed state matters, so the
     * triggers that ask for a run are put aside for this one write.
     */
    async function closeMonth(book: AssetBook, periodCode: string): Promise<void> {
        await prisma.$transaction([
            prisma.$executeRawUnsafe('SET LOCAL session_replication_role = replica'),
            prisma.erpFiscalPeriod.updateMany({ where: { bookId: book.bookId, periodCode }, data: { status: 'CLOSED', closedAt: new Date(), closedByUserId: w.user.controller, version: { increment: 1 } } }),
        ]);
    }

    /** The register's tables, children first, then everything the tax fixture wrote. */
    function tables() {
        type Q = { where: { tenantId: { in: string[] } } };
        return [
            (q: Q) => prisma.erpDepreciationLine.deleteMany(q),
            (q: Q) => prisma.erpDepreciationRun.deleteMany(q),
            (q: Q) => prisma.fixedAssetSchedule.deleteMany(q),
            (q: Q) => prisma.fixedAssetAllocation.deleteMany(q),
            (q: Q) => prisma.fixedAssetEvent.deleteMany(q),
            (q: Q) => prisma.fixedAssetComponent.deleteMany(q),
            (q: Q) => prisma.fixedAsset.deleteMany(q),
            (q: Q) => prisma.erpAssetClass.deleteMany(q),
            (q: Q) => prisma.erpCloseApproverSetting.deleteMany(q),
            ...t.tables(),
        ];
    }

    return { t, cmd, as: t.as, openAssetBook, bill, draftOf, submitted, approved, owned, charge, propose, changed, journal, balance, closeMonth, tables };
}
