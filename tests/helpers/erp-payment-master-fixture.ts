/**
 * A synthetic book ready for payments (Inflect Business P21): the bank book of
 * `erp-bank-fixture`, liability accounts for a tax and for salaries, and the
 * restricted treasury key given to the owner, the controller and the clerk of
 * T1 and the owner of T2. Only the owner and the clerk may read payroll. Every
 * name and account is made up.
 */
import { NextRequest } from 'next/server';
import type { PrismaClient } from '@prisma/client';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { bankBook, bankTables, cmd, grantRestricted, ibanOf, type BankBook } from './erp-bank-fixture';
import type { LedgerWorld } from './erp-ledger-fixture';

export const BIC = 'BNBGBGSF';
export const IBAN_ONE = ibanOf('BG', 'BNBG96611020300001');
export const IBAN_TWO = ibanOf('BG', 'BNBG96611020300002');
export const IBAN_THREE = ibanOf('BG', 'BNBG96611020300003');

export interface PaymentBook extends BankBook {
    /** 454 Tax payable and 421 Salaries payable. */
    taxAccountId: string;
    salaryAccountId: string;
}

export async function paymentBook(prisma: PrismaClient, w: LedgerWorld): Promise<PaymentBook> {
    const b = await bankBook(prisma, w);
    await grantRestricted(prisma, w.T1, w.user.owner, ['erp.bank_view', 'erp.payroll_view', 'erp.treasury_view']);
    await grantRestricted(prisma, w.T1, w.user.clerk, ['erp.bank_view', 'erp.payroll_view', 'erp.treasury_view']);
    await grantRestricted(prisma, w.T1, w.user.controller, ['erp.bank_view', 'erp.treasury_view']);
    await grantRestricted(prisma, w.T2, w.user.owner2, ['erp.payroll_view', 'erp.treasury_view']);
    const clerk = await w.ctxOf(w.T1, 'clerk');
    const liability = (code: string, label: string) =>
        createErpAccount(clerk, b.bookId, { code, label, nature: 'CREDIT', kind: 'POSTING', effectiveFrom: '2026-01-01' });
    return { ...b, taxAccountId: (await liability('454', 'Tax payable')).id, salaryAccountId: (await liability('421', 'Salaries payable')).id };
}

type Del = (q: { where: { tenantId: { in: string[] } } }) => Promise<unknown>;

/** What a suite over payments removes, in order, before the ledger world's own tables. */
export function paymentMasterTables(prisma: PrismaClient): Del[] {
    return [
        (q) => prisma.erpPaymentInstruction.deleteMany(q),
        (q) => prisma.erpPaymentBatch.deleteMany(q),
        (q) => prisma.erpPaymentObligation.deleteMany(q),
        (q) => prisma.erpPaymentLimit.deleteMany(q),
        (q) => prisma.erpPayee.deleteMany(q),
        (q) => prisma.erpFilingObligation.deleteMany(q),
        ...bankTables(prisma),
    ];
}

/** A batch of one payment, written directly: what a batch holds, without its usecase. */
export async function preparedLine(
    prisma: PrismaClient, w: LedgerWorld, b: PaymentBook, line: { batchKind: 'TAX' | 'PAYROLL'; obligationId: string; payeeId: string; amountMinor: number },
) {
    const batchNumber = 1 + (await prisma.erpPaymentBatch.count({ where: { bookId: b.bookId } }));
    return prisma.$transaction(async (tx) => {
        const batch = await tx.erpPaymentBatch.create({
            data: {
                tenantId: w.T1, bookId: b.bookId, bankAccountId: b.bankAccountId, batchNumber, batchKind: line.batchKind, currency: 'EUR', executionDay: new Date('2026-02-20'),
                totalMinor: line.amountMinor, lineCount: 1, preparedByUserIds: [w.user.clerk], createdByUserId: w.user.clerk, commandId: cmd(), commandHash: 'test',
            },
        });
        return tx.erpPaymentInstruction.create({
            data: {
                tenantId: w.T1, bookId: b.bookId, batchId: batch.id, position: 1, itemKind: 'OBLIGATION', obligationId: line.obligationId, payeeId: line.payeeId,
                amountMinor: line.amountMinor, currency: 'EUR', endToEndRef: `T-${batch.id.toUpperCase()}`, remittanceText: 'Test',
            },
        });
    });
}

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

/** One request to a real route handler; with `key`, as an API client. */
export async function callRoute(handler: unknown, method: string, tenant: string, url: string, params: Record<string, string>, opts: { body?: unknown; key?: string } = {}) {
    const headers = new Headers();
    if (opts.key) headers.set('authorization', `Bearer ${opts.key}`);
    if (opts.body !== undefined) headers.set('content-type', 'application/json');
    const req = new NextRequest(`http://localhost/api/t/${tenant}/${url}`, { method, headers, ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }) });
    const res = await (handler as Handler)(req, { params: Promise.resolve({ tenantSlug: tenant, ...params }) });
    return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, unknown> | null };
}
