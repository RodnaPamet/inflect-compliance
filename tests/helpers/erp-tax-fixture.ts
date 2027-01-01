/**
 * A VAT-registered synthetic book for the tax suites (Inflect Business P17):
 * documents issued and posted through the product's own commands, the
 * decisions about them, and the people who approve. No live service, no
 * signing credential and no real taxpayer: every number here is made up.
 */
import type { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import type { LedgerPerson, LedgerWorld } from './erp-ledger-fixture';
import { createErpBook, decideErpAccountingPolicy, draftErpAccountingPolicy, openErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { addErpTaxRegistration, createErpCustomer, createErpSupplier } from '@/app-layer/usecases/erp/master-records';
import { bindErpSource, createErpIssuerRoute } from '@/app-layer/usecases/erp/routing';
import { issueErpSalesInvoice, issueErpSalesNote } from '@/app-layer/usecases/erp/sales-documents';
import { approveErpSupplierBill, captureErpSupplierBill } from '@/app-layer/usecases/erp/supplier-bills';
import { postErpSalesDocument, postErpSupplierBill } from '@/app-layer/usecases/erp/document-posting';
import { BRIDGE_SIGNOFF_CODES } from '@/lib/erp/vat/bridge';
import { ERP_BILL_FLAGS } from '@/lib/erp/bills';
import { decideErpTaxSource, type ErpTaxEntryInput } from '@/app-layer/usecases/erp/tax-entries';
import { getErpTaxRules, reviewErpTaxRules, saveErpTaxFiler } from '@/app-layer/usecases/erp/tax-rules';
import {
    approveErpTaxPackage, generateErpTaxPackage, signErpTaxDifference, submitErpTaxPackage,
} from '@/app-layer/usecases/erp/tax-packages';
import { activateNapAuthority, createErpFiling, handOffErpFiling, requestNapAuthority } from '@/app-layer/usecases/erp/filings';
import { openErpAreas } from './erp-cutover-fixture';

const SALES = { receivableAccount: '411', revenueAccount: '703', vatAccount: '4532' };
const PURCHASES = { payableAccount: '401', vatAccount: '4531' };

/** The people of НАП's files. The personal number is a pattern, not a person's. */
export const FILER = {
    legalName: 'Синтетична фирма ООД', address: 'София, ул. Примерна 1', submitterId: '0000000000', submitterName: 'Тестов Подател',
    submitterCity: 'София', submitterPostcode: '1000', submitterAddress: 'ул. Примерна 1', submitterCapacity: 'R' as const,
};

export type TaxService = 'VAT_RETURN' | 'VIES_RETURN';

export interface TaxBook {
    readonly bookId: string;
    readonly taxpayerId: string;
}

export function taxWorld(prisma: PrismaClient, w: LedgerWorld) {
    let seq = 0;
    const cmd = () => `tax-${randomUUID().slice(0, 8)}-${++seq}`;
    const as = (person: LedgerPerson) => w.ctxOf(person === 'owner2' ? w.T2 : w.T1, person);

    /** A book registered for VAT, with accounts, a native issuer, approved VAT rules and a filer. */
    async function openTaxBook(code: string, taxpayerId: string, periods: string[], opts: { reviewed?: boolean } = {}): Promise<TaxBook> {
        const clerk = await as('clerk');
        const owner = await as('owner');
        const [opening, ...rest] = periods;
        const book = await createErpBook(clerk, { code, entityLabel: `Tax ${code} OOD`, taxpayerId, vatNumber: `BG${taxpayerId}`, openingPeriod: opening });
        for (const p of rest) await openErpFiscalPeriod(clerk, book.id, { periodCode: p });
        const draft = await draftErpAccountingPolicy(clerk, book.id, {
            effectiveFrom: `${opening}-01`, vatStatus: 'REGISTERED', documentSeries: [{ documentKind: 'INVOICE', prefix: '', nextNumber: 1 }, { documentKind: 'PROTOCOL', prefix: '', nextNumber: 1 }],
        });
        await decideErpAccountingPolicy(owner, draft.id, { decision: 'APPROVE', contentHash: draft.contentHash });
        await openErpAreas(prisma, { tenantId: owner.tenantId, bookId: book.id, ownerUserId: owner.userId, controllerUserId: clerk.userId });
        await createErpIssuerRoute(owner, book.id, { issuer: 'NATIVE_ERP', effectiveFrom: `${opening}-01` });
        const acct = (c: string, nature: 'DEBIT' | 'CREDIT', extra: Record<string, unknown> = {}) =>
            createErpAccount(clerk, book.id, { code: c, label: `Account ${c}`, nature, kind: 'POSTING', effectiveFrom: `${opening}-01`, ...extra });
        await acct('411', 'DEBIT', { controlKind: 'RECEIVABLE' });
        await acct('703', 'CREDIT');
        await acct('4532', 'CREDIT', { controlKind: 'VAT' });
        await acct('4531', 'DEBIT', { controlKind: 'VAT' });
        await acct('401', 'CREDIT', { controlKind: 'PAYABLE' });
        await acct('602', 'DEBIT');
        await saveErpTaxFiler(clerk, { bookId: book.id, expectedRevision: 0, filer: FILER });
        if (opts.reviewed !== false) await approveRules({ bookId: book.id, taxpayerId }, periods[0]);
        return { bookId: book.id, taxpayerId };
    }

    async function approveRules(book: TaxBook, periodCode: string) {
        const rules = await getErpTaxRules(await as('controller'), { bookId: book.bookId, periodCode });
        return reviewErpTaxRules(await as('controller'), {
            bookId: book.bookId, periodCode, rulesetHash: rules.hash, reviewOutcome: 'APPROVED', opinionRef: 'Synthetic opinion 1',
        });
    }

    async function customer(legalName: string, countryCode: string, vat: string | null) {
        const clerk = await as('clerk');
        const { id } = await createErpCustomer(clerk, { legalName, countryCode });
        if (vat) await addErpTaxRegistration(clerk, { customerId: id }, { registrationKind: 'VAT', countryCode, registrationNumber: vat, validFrom: '2025-01-01' });
        return id;
    }

    async function supplier(legalName: string, countryCode: string, vat: string | null) {
        const clerk = await as('clerk');
        const { id } = await createErpSupplier(clerk, { legalName, countryCode });
        if (vat) await addErpTaxRegistration(clerk, { supplierId: id }, { registrationKind: 'VAT', countryCode, registrationNumber: vat, validFrom: '2025-01-01' });
        return id;
    }

    /** An issued and posted invoice. */
    async function invoice(book: TaxBook, customerId: string, day: string, netMinor: number, vatRateBp = 2000, opts: { post?: boolean } = {}) {
        const clerk = await as('clerk');
        const lines = [{ label: 'Услуга', netMinor, vatRateBp }];
        const source = await bindErpSource(clerk, {
            bookId: book.bookId, eventId: `evt-${randomUUID()}`, sourceKind: 'NATIVE_ORDER', sourceRef: `SO-${++seq}`, sourceRevision: 1,
            contractVersion: 'erp-source/1', documentDay: day, currency: 'EUR', lines,
        });
        const doc = await issueErpSalesInvoice(clerk, {
            commandId: cmd(), routedSourceId: source.id, lines, customerId, issueDay: day, dueDay: '2027-01-31', paymentChannel: 'BANK_TRANSFER',
        } as Parameters<typeof issueErpSalesInvoice>[1]);
        if (opts.post !== false) await postErpSalesDocument(clerk, doc.id, { ...SALES, expectedVersion: doc.version });
        return doc;
    }

    async function creditNote(invoiceId: string, day: string, netMinor: number, vatRateBp = 2000, opts: { post?: boolean } = {}) {
        const clerk = await as('clerk');
        const note = await issueErpSalesNote(clerk, invoiceId, {
            commandId: cmd(), kind: 'CREDIT_NOTE', lines: [{ label: 'Услуга', netMinor, vatRateBp }], noteReason: 'PRICE_CHANGE', taxPointDay: day,
            issueDay: day, paymentChannel: 'BANK_TRANSFER',
        } as Parameters<typeof issueErpSalesNote>[2]);
        if (opts.post !== false) await postErpSalesDocument(clerk, note.id, { ...SALES, expectedVersion: note.version });
        return note;
    }

    const money = (minor: number) => `${Math.trunc(minor / 100)}.${String(minor % 100).padStart(2, '0')}`;

    /** A captured, approved and posted bill. */
    async function bill(book: TaxBook, supplierId: string, number: string, day: string, netMinor: number, vatRateBp = 2000, opts: { post?: boolean; currency?: string; rate?: string } = {}) {
        const currency = opts.currency ?? 'EUR';
        const vatMinor = Math.round((netMinor * vatRateBp) / 10000);
        const text = [`NUMBER: ${number} @9900`, `DATE: ${day} @9700`, `CURRENCY: ${currency} @9900`, `TOTAL: ${money(netMinor + vatMinor)} @9600`, `LINE: ${vatRateBp} ${money(netMinor)} @9400`, randomUUID()].join('\n');
        const captured = await captureErpSupplierBill(await as('clerk'), { bookId: book.bookId, supplierId, commandId: cmd(), mimeType: 'text/plain', bytes: Buffer.from(text, 'utf8') });
        const approved = await approveErpSupplierBill(await as('controller'), captured.bill.id, {
            expectedVersion: captured.bill.version, billNumber: number, documentDay: day, dueDay: '2027-01-31', currency,
            lines: [{ vatRateBp, net: money(netMinor) }], total: money(netMinor + vatMinor), expenseAccountCode: '602',
            // A bill states its currency's units per euro; `rate` is the ledger's, the other way round.
            ...(opts.rate ? { eurRate: (1 / Number(opts.rate)).toFixed(6), eurRateDay: day } : {}),
            acknowledgedFlags: [...ERP_BILL_FLAGS],
        } as Parameters<typeof approveErpSupplierBill>[2]);
        if (opts.post !== false) await postErpSupplierBill(await as('clerk'), approved.id, { ...PURCHASES, ...(opts.rate ? { rate: opts.rate } : {}), expectedVersion: approved.version });
        return approved;
    }

    type Decision = Partial<ErpTaxEntryInput>;
    async function classify(book: TaxBook, sourceKind: 'SALES_DOCUMENT' | 'SUPPLIER_BILL' | 'MANUAL', sourceId: string, taxCode: string, over: Decision = {}) {
        return decideErpTaxSource(await as('clerk'), {
            bookId: book.bookId, commandId: cmd(), sourceKind, sourceId, decision: 'INCLUDE',
            lines: [{ lineNo: 1, taxCode, deduction: sourceKind === 'SUPPLIER_BILL' ? 'FULL' : null }], ...over,
        });
    }

    async function generate(book: TaxBook, service: TaxService, periodCode: string, over: Partial<Parameters<typeof generateErpTaxPackage>[1]> = {}) {
        return generateErpTaxPackage(await as('clerk'), { bookId: book.bookId, service, periodCode, commandId: cmd(), ...over });
    }

    /** Signed and submitted by the clerk, approved by the controller. */
    async function approve(draft: Awaited<ReturnType<typeof generate>>, now?: Date) {
        let version = draft.version;
        for (const group of draft.bridge.needsSignoff) {
            const code = BRIDGE_SIGNOFF_CODES[group][0];
            const difference = draft.bridge.groups.find((g) => g.code === group)?.differenceMinor ?? 0;
            const signed = await signErpTaxDifference(await as('clerk'), draft.id, {
                groupCode: group, differenceMinor: difference, signoffCode: code, explanation: 'Checked against the source documents.', expectedVersion: version,
            } as Parameters<typeof signErpTaxDifference>[2]);
            version = signed.version;
        }
        const submitted = await submitErpTaxPackage(await as('clerk'), draft.id, { expectedVersion: version }, now);
        return approveErpTaxPackage(await as('controller'), draft.id, { expectedVersion: submitted.version }, now);
    }

    async function approved(book: TaxBook, service: TaxService, periodCode: string, now?: Date) {
        return approve(await generate(book, service, periodCode), now);
    }

    /** The filing register's row, handed to the portal under a live synthetic authority. */
    async function handOff(book: TaxBook, service: TaxService, periodCode: string, deadline: string, now?: Date) {
        const owner = await as('owner');
        const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
        const requested = await requestNapAuthority(owner, {
            taxpayerId: book.taxpayerId, representativeRef: 'REP-1', services: [service], credentialKind: 'KEP', secretRef: 'vault://synthetic/nap', delegationEvidenceRef: 'DEL-1',
            validFrom: day(-1), validTo: day(30),
        } as Parameters<typeof requestNapAuthority>[1]);
        const authority = await activateNapAuthority(await as('controller'), requested.authority.id, { activationCode: requested.activationCode, expectedVersion: 1 });
        const filing = await createErpFiling(owner, { bookId: book.bookId, service, periodLabel: periodCode, deadline });
        return handOffErpFiling(owner, filing.id, { authorityId: authority.id, expectedVersion: filing.version }, now);
    }

    /** The tax tables and everything the documents above wrote, children first. */
    function tables() {
        type Q = { where: { tenantId: { in: string[] } } };
        return [
            (q: Q) => prisma.erpTaxPackageEvent.deleteMany(q),
            (q: Q) => prisma.erpTaxBridgeSignoff.deleteMany(q),
            (q: Q) => prisma.erpTaxPackageFile.deleteMany(q),
            async (q: Q) => {
                for (;;) {
                    // An amendment names the package it amends, so the newest go first.
                    const named = await prisma.erpTaxPackage.findMany({ where: { ...q.where, amendsPackageId: { not: null } }, select: { amendsPackageId: true } });
                    const free = { ...q.where, id: { notIn: named.map((n) => n.amendsPackageId as string) } };
                    if ((await prisma.erpTaxPackage.deleteMany({ where: free })).count === 0) return;
                }
            },
            async (q: Q) => {
                for (;;) {
                    const rows = await prisma.erpTaxEntry.findMany({ where: q.where, select: { supersedesEntryId: true, originalEntryId: true } });
                    const named = rows.flatMap((r) => [r.supersedesEntryId, r.originalEntryId]).filter((id): id is string => id !== null);
                    if ((await prisma.erpTaxEntry.deleteMany({ where: { ...q.where, id: { notIn: named } } })).count === 0) return;
                }
            },
            (q: Q) => prisma.erpSelfChargeProtocol.deleteMany(q),
            (q: Q) => prisma.erpTaxApproverSetting.deleteMany(q),
            (q: Q) => prisma.erpTaxCoefficient.deleteMany(q),
            (q: Q) => prisma.erpTaxFilerProfile.deleteMany(q),
            (q: Q) => prisma.erpTaxRulesetReview.deleteMany(q),
            (q: Q) => prisma.erpFilingObligation.deleteMany(q),
            (q: Q) => prisma.erpNapAuthority.deleteMany(q),
            (q: Q) => prisma.erpDueReminder.deleteMany(q),
            (q: Q) => prisma.erpOpenItemDispute.deleteMany(q),
            (q: Q) => prisma.erpAllocation.deleteMany(q),
            (q: Q) => prisma.erpOpenItem.deleteMany(q),
            (q: Q) => prisma.erpSourceEvent.deleteMany(q),
            (q: Q) => prisma.erpJournalLine.deleteMany(q),
            (q: Q) => prisma.erpJournal.deleteMany(q),
            async (q: Q) => {
                const files = await prisma.erpSupplierBill.findMany({ where: q.where, select: { fileRecordId: true } });
                await prisma.erpSupplierBill.deleteMany(q);
                await prisma.fileRecord.deleteMany({ where: { id: { in: files.map((f) => f.fileRecordId) } } });
            },
            (q: Q) => prisma.erpSalesDocument.deleteMany({ where: { ...q.where, relatesToDocumentId: { not: null } } }),
            (q: Q) => prisma.erpSalesDocument.deleteMany(q),
            (q: Q) => prisma.erpRoutedSource.deleteMany(q),
            (q: Q) => prisma.erpIssuerRoute.deleteMany(q),
            (q: Q) => prisma.erpAccount.deleteMany(q),
        ];
    }

    return { cmd, as, openTaxBook, approveRules, customer, supplier, invoice, creditNote, bill, classify, generate, approve, approved, handOff, tables };
}
