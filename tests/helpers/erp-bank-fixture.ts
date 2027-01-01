/**
 * A synthetic treasury for the bank suites (Inflect Business P20): one book
 * with periods January to March 2026, bank control accounts, a customer and
 * a supplier, and the restricted `erp.bank_view` key given to the owner, the
 * controller and the clerk of T1 (and the owner of T2). The reader and the
 * auditor never hold it. Every IBAN is made up.
 */
import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { createErpBook, decideErpAccountingPolicy, draftErpAccountingPolicy, openErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { bindErpSource, createErpIssuerRoute } from '@/app-layer/usecases/erp/routing';
import { addErpTaxRegistration, createErpCustomer, createErpSupplier } from '@/app-layer/usecases/erp/master-records';
import { issueErpSalesInvoice } from '@/app-layer/usecases/erp/sales-documents';
import { postErpSalesDocument } from '@/app-layer/usecases/erp/document-posting';
import { importErpOpening, postErpJournal } from '@/app-layer/usecases/erp/journals';
import { createErpBankAccount, createErpBankProfile } from '@/app-layer/usecases/erp/bank-accounts';
import { importErpBankStatement } from '@/app-layer/usecases/erp/bank-statements';
import type { BankFileMapping } from '@/lib/erp/bank-file';
import type { LedgerWorld } from './erp-ledger-fixture';
import { openErpAreas } from './erp-cutover-fixture';

/** Synthetic IBANs with valid check digits, belonging to nobody. */
export const IBAN_MAIN = ibanOf('BG', 'BNBG96611020345678');
export const IBAN_USD = ibanOf('BG', 'BNBG96611020345679');
export const IBAN_BUYER = ibanOf('BG', 'BNBG96611020349999');

/** An IBAN with its check digits worked out. */
export function ibanOf(country: string, bban: string): string {
    const digits = `${bban}${country}00`.replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
    let mod = 0;
    for (const d of digits) mod = (mod * 10 + Number(d)) % 97;
    return `${country}${String(98 - mod).padStart(2, '0')}${bban}`;
}

export const MAPPING: BankFileMapping = {
    delimiter: ';', encoding: 'utf-8', headerLine: 1, dateFormat: 'DD.MM.YYYY', decimalSeparator: ',', amountStyle: 'SIGNED',
    columns: { bookingDay: 'Date', amount: 'Amount', externalId: 'Ref no', reference: 'Reference', narrative: 'Details', payer: 'Payer', payerAccount: 'Account' },
};

export interface FileLine {
    day: string;
    /** As the bank prints it: `300,00`, `-2,50`. */
    amount: string;
    id?: string;
    reference?: string;
    details?: string;
    payer?: string;
    account?: string;
}

/** A synthetic bank's statement file. `day` is YYYY-MM-DD. */
export function bankFile(lines: readonly FileLine[]): Uint8Array {
    const rows = lines.map((l) => [l.day.split('-').reverse().join('.'), l.amount, l.id ?? '', l.reference ?? '', l.details ?? '', l.payer ?? '', l.account ?? ''].join(';'));
    return Buffer.from(['Date;Amount;Ref no;Reference;Details;Payer;Account', ...rows].join('\r\n'), 'utf8');
}

let seq = 0;
export const cmd = () => `bank-${randomUUID().slice(0, 8)}-${++seq}`;

/** Give a member the restricted keys an OWNER would. */
export async function grantRestricted(prisma: PrismaClient, tenantId: string, userId: string, keys: string[]): Promise<void> {
    await prisma.tenantMembership.updateMany({ where: { tenantId, userId }, data: { restrictedAccess: keys } });
}

export interface BankBook {
    bookId: string;
    customerId: string;
    supplierId: string;
    bankAccountId: string;
    usdAccountId: string;
    profileId: string;
}

/** The accounts postings name. */
export const CODES = { bank: '503', bankUsd: '504', receivable: '411', payable: '401', revenue: '703', vat: '4532', fee: '629', fxGain: '724', fxLoss: '624', transit: '509', capital: '101' } as const;

/** The one customer and one supplier a workspace's bank books share. */
async function parties(clerk: RequestContext) {
    const customerId = (await createErpCustomer(clerk, { legalName: 'Buyer OOD', countryCode: 'BG' })).id;
    await addErpTaxRegistration(clerk, { customerId }, { registrationKind: 'VAT', countryCode: 'BG', registrationNumber: '987654321', validFrom: '2026-01-01' });
    const supplierId = (await createErpSupplier(clerk, { legalName: 'Seller EOOD', countryCode: 'BG' })).id;
    await addErpTaxRegistration(clerk, { supplierId }, { registrationKind: 'VAT', countryCode: 'BG', registrationNumber: '123456789', validFrom: '2026-01-01' });
    return { customerId, supplierId };
}

/** Sets up T1's book with €1,000.00 opening cash when `opening` is given. */
export async function bankBook(prisma: PrismaClient, w: LedgerWorld, opts: { opening?: string; code?: string; beside?: { book: BankBook; ibans: readonly [string, string] } } = {}): Promise<BankBook> {
    for (const who of ['owner', 'controller', 'clerk'] as const) await grantRestricted(prisma, w.T1, w.user[who], ['erp.bank_view']);
    await grantRestricted(prisma, w.T2, w.user.owner2, ['erp.bank_view']);
    const clerk = await w.ctxOf(w.T1, 'clerk');
    const owner = await w.ctxOf(w.T1, 'owner');
    const book = await createErpBook(clerk, { code: opts.code ?? 'BANK', entityLabel: 'Synthetic Ltd', taxpayerId: '123456781', openingPeriod: '2026-01' });
    for (const p of ['2026-02', '2026-03']) await openErpFiscalPeriod(clerk, book.id, { periodCode: p });
    const draft = await draftErpAccountingPolicy(clerk, book.id, {
        effectiveFrom: '2026-01-01', vatStatus: 'REGISTERED', documentSeries: [{ documentKind: 'INVOICE', prefix: '', nextNumber: 1 }],
    });
    await decideErpAccountingPolicy(owner, draft.id, { decision: 'APPROVE', contentHash: draft.contentHash });
    await openErpAreas(prisma, { tenantId: w.T1, bookId: book.id, ownerUserId: w.user.owner, controllerUserId: w.user.controller });
    await createErpIssuerRoute(owner, book.id, { issuer: 'NATIVE_ERP', effectiveFrom: '2026-01-01' });
    const acct = (code: string, nature: 'DEBIT' | 'CREDIT', extra: Record<string, unknown> = {}) =>
        createErpAccount(clerk, book.id, { code, label: `Account ${code}`, nature, kind: 'POSTING', effectiveFrom: '2026-01-01', ...extra });
    await acct(CODES.bank, 'DEBIT', { controlKind: 'BANK' });
    await acct(CODES.bankUsd, 'DEBIT', { controlKind: 'BANK', currency: 'USD' });
    await acct(CODES.receivable, 'DEBIT', { controlKind: 'RECEIVABLE' });
    await acct(CODES.payable, 'CREDIT', { controlKind: 'PAYABLE' });
    await acct(CODES.vat, 'CREDIT', { controlKind: 'VAT' });
    await acct(CODES.revenue, 'CREDIT');
    await acct(CODES.fee, 'DEBIT');
    await acct(CODES.fxGain, 'CREDIT');
    await acct(CODES.fxLoss, 'DEBIT');
    await acct(CODES.transit, 'DEBIT');
    await acct(CODES.capital, 'CREDIT');
    const { customerId, supplierId } = opts.beside?.book ?? await parties(clerk);
    if (opts.opening) {
        const opening = await importErpOpening(clerk, book.id, {
            entryDate: '2026-01-01',
            lines: [
                { accountCode: CODES.bank, side: 'DEBIT', amount: opts.opening },
                { accountCode: CODES.capital, side: 'CREDIT', amount: opts.opening },
            ],
        });
        await postErpJournal(owner, opening.id, { expectedVersion: opening.version });
    }
    const [ibanMain, ibanUsd] = opts.beside?.ibans ?? [IBAN_MAIN, IBAN_USD];
    const main = await createErpBankAccount(clerk, book.id, { label: 'Main account', identifierKind: 'IBAN', identifier: ibanMain, currency: 'EUR', ledgerAccountCode: CODES.bank });
    const usd = await createErpBankAccount(clerk, book.id, { label: 'Dollar account', identifierKind: 'IBAN', identifier: ibanUsd, currency: 'USD', ledgerAccountCode: CODES.bankUsd });
    const profile = await createErpBankProfile(clerk, book.id, { label: 'Synthetic bank', mapping: MAPPING });
    return { bookId: book.id, customerId, supplierId, bankAccountId: main.id, usdAccountId: usd.id, profileId: profile.id };
}

/** Import a synthetic statement. */
export function importLines(
    ctx: RequestContext,
    b: { bankAccountId: string; profileId: string },
    s: { from: string; to: string; opening: string; closing: string; lines: readonly FileLine[]; commandId?: string },
) {
    return importErpBankStatement(ctx, b.bankAccountId, {
        commandId: s.commandId ?? cmd(), profileId: b.profileId, periodFrom: s.from, periodTo: s.to, opening: s.opening, closing: s.closing, bytes: bankFile(s.lines),
    });
}

/** Issue and post an invoice of `net` minor units at 20% VAT; its receivable open item. */
export async function postedInvoice(prisma: PrismaClient, clerk: RequestContext, b: BankBook, netMinor = 40000, day = '2026-02-02', dueDay = '2026-02-20') {
    const lines = [{ label: 'Service', netMinor, vatRateBp: 2000 }];
    const s = await bindErpSource(clerk, {
        bookId: b.bookId, eventId: `evt-${randomUUID()}`, sourceKind: 'NATIVE_ORDER', sourceRef: `SO-${++seq}`, sourceRevision: 1,
        contractVersion: 'erp-source/1', documentDay: day, currency: 'EUR', lines,
    });
    const doc = await issueErpSalesInvoice(clerk, { commandId: cmd(), routedSourceId: s.id, lines, customerId: b.customerId, issueDay: day, dueDay, paymentChannel: 'BANK_TRANSFER' });
    const posted = await postErpSalesDocument(clerk, doc.id, { receivableAccount: CODES.receivable, revenueAccount: CODES.revenue, vatAccount: CODES.vat, expectedVersion: 1 });
    const item = await prisma.erpOpenItem.findFirstOrThrow({ where: { journalId: posted.journals[0].journalId } });
    return { doc, item };
}

type Del = (q: { where: { tenantId: { in: string[] } } }) => Promise<unknown>;

/** What a bank suite removes, in order, before the ledger world's own tables. */
export function bankTables(prisma: PrismaClient): Del[] {
    return [
        (q) => prisma.erpBankApprovalSetting.deleteMany(q),
        (q) => prisma.erpBankMatchTarget.deleteMany(q),
        (q) => prisma.erpBankMatchMovement.deleteMany(q),
        (q) => prisma.erpBankMatch.deleteMany(q),
        (q) => prisma.erpBankFeedCheckpoint.deleteMany(q),
        (q) => prisma.erpBankFeedConnection.deleteMany(q),
        (q) => prisma.erpBankStatementLine.deleteMany(q),
        (q) => prisma.erpBankMovement.deleteMany(q),
        (q) => prisma.erpBankStatement.deleteMany(q),
        (q) => prisma.erpBankStatementProfile.deleteMany(q),
        (q) => prisma.erpBankAccount.deleteMany(q),
        (q) => prisma.erpOpenItemDispute.deleteMany(q),
        (q) => prisma.erpAllocation.deleteMany(q),
        (q) => prisma.erpOpenItem.deleteMany(q),
        (q) => prisma.erpSourceEvent.deleteMany(q),
        (q) => prisma.erpJournalLine.deleteMany(q),
        (q) => prisma.erpJournal.deleteMany({ where: { ...q.where, reversesJournalId: { not: null } } }),
        (q) => prisma.erpJournal.deleteMany(q),
        (q) => prisma.erpSalesDocument.deleteMany(q),
        (q) => prisma.erpRoutedSource.deleteMany(q),
        (q) => prisma.erpIssuerRoute.deleteMany(q),
        (q) => prisma.erpAccount.deleteMany(q),
    ];
}
