/**
 * P16.1 — ERP SALES ISSUANCE (Inflect Business), against the real database
 * with row-level security live.
 *
 * What the part carries: a routed source revision whose issuer is ERP is
 * issued once, with a gapless number, its tax point, buyer, seller and lines
 * frozen; a retry from a new session answers with the same document; a CRM
 * invoice request is issued only to the customer its CRM account is mapped
 * to; settlements that need a fiscal receipt, an unclassified settlement and
 * a foreign buyer are held and never numbered; notes relate to an issued
 * invoice, cross periods, and a credit note never credits more than is left;
 * a void keeps the number and is refused once a note exists; the rendering
 * is the stored hash; the brake stops issuance and leaves reading; the
 * database refuses what the usecases refuse; another workspace sees nothing
 * and a workspace without ERP reaches nothing.
 */
import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { lockPeriodForTest } from '../helpers/erp-close';
import { runInTenantContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { closeErpFiscalPeriod, createErpBook, decideErpAccountingPolicy, draftErpAccountingPolicy, openErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { bindErpSource, createErpIssuerRoute, type ErpSourceInput } from '@/app-layer/usecases/erp/routing';
import { addErpTaxRegistration, createErpCustomer } from '@/app-layer/usecases/erp/master-records';
import { mapErpCrmRecord } from '@/app-layer/usecases/erp/record-mappings';
import {
    getErpSalesDocument,
    issueErpSalesInvoice,
    issueErpSalesNote,
    listErpSalesDocuments,
    renderErpSalesDocument,
    voidErpSalesDocument,
} from '@/app-layer/usecases/erp/sales-documents';
import { openErpAreas } from '../helpers/erp-cutover-fixture';

const brake = { active: true };
jest.mock('@/lib/erp/issuance-brake', () => ({
    get ERP_ISSUANCE_ACTIVE() {
        return brake.active;
    },
    ERP_FISCAL_RECEIPT_CHANNELS_ACTIVE: false,
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const w = ledgerWorld(prisma, 'erps');

const LINES = [
    { label: 'Service', netMinor: 10000, vatRateBp: 2000 },
    { label: 'Book', netMinor: 1000, vatRateBp: 900 },
];
let seq = 0;
const cmd = () => `sale-${randomUUID().slice(0, 8)}-${++seq}`;

let bookId = '';
let customerId = '';
let foreignId = '';

function source(over: Partial<ErpSourceInput> = {}): ErpSourceInput {
    return {
        bookId, eventId: `evt-${randomUUID()}`, sourceKind: 'NATIVE_ORDER', sourceRef: `SO-${++seq}`, sourceRevision: 1,
        contractVersion: 'erp-source/1', documentDay: '2026-02-10', currency: 'EUR', lines: LINES, ...over,
    };
}

async function bound(clerk: RequestContext, over: Partial<ErpSourceInput> = {}) {
    const s = source(over);
    const b = await bindErpSource(clerk, s);
    return { id: b.id, lines: s.lines, day: s.documentDay };
}

beforeAll(async () => {
    await w.setUp();
    const clerk = await w.ctxOf(w.T1, 'clerk');
    const owner = await w.ctxOf(w.T1, 'owner');
    const book = await createErpBook(clerk, { code: 'SALES', entityLabel: 'Synthetic Ltd', taxpayerId: '123456789', openingPeriod: '2026-01' });
    bookId = book.id;
    for (const p of ['2026-02', '2026-03']) await openErpFiscalPeriod(clerk, bookId, { periodCode: p });
    const draft = await draftErpAccountingPolicy(clerk, bookId, {
        effectiveFrom: '2026-01-01', vatStatus: 'REGISTERED', documentSeries: [{ documentKind: 'INVOICE', prefix: '', nextNumber: 1 }],
    });
    await decideErpAccountingPolicy(owner, draft.id, { decision: 'APPROVE', contentHash: draft.contentHash });
    await openErpAreas(prisma, { tenantId: w.T1, bookId, ownerUserId: w.user.owner, controllerUserId: w.user.controller });
    await createErpIssuerRoute(owner, bookId, { issuer: 'NATIVE_ERP', effectiveFrom: '2026-01-01' });
    const customer = await createErpCustomer(clerk, { legalName: 'Buyer OOD', countryCode: 'BG' });
    customerId = customer.id;
    await addErpTaxRegistration(clerk, { customerId }, { registrationKind: 'VAT', countryCode: 'BG', registrationNumber: '987654321', validFrom: '2026-01-01' });
    foreignId = (await createErpCustomer(clerk, { legalName: 'Kunde GmbH', countryCode: 'DE' })).id;
});

afterAll(async () => {
    await w.tearDown([
        (q) => prisma.erpSalesDocument.deleteMany({ where: { ...q.where, relatesToDocumentId: { not: null } } }),
        (q) => prisma.erpSalesDocument.deleteMany(q),
        (q) => prisma.erpCrmMapping.deleteMany(q),
        (q) => prisma.erpRoutedSource.deleteMany(q),
        (q) => prisma.erpIssuerRoute.deleteMany(q),
    ]);
    await prisma.$disconnect();
});

describe('ERP sales issuance', () => {
    test('an invoice is numbered once, frozen, and a retry from a new session answers with it', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const b = await bound(clerk);
        const input = { commandId: cmd(), routedSourceId: b.id, lines: b.lines, customerId, issueDay: '2026-02-12', dueDay: '2026-04-30', paymentChannel: 'BANK_TRANSFER' as const };
        const first = await issueErpSalesInvoice(clerk, input);
        expect(first).toMatchObject({
            status: 'ISSUED', kind: 'INVOICE', taxPointDay: '2026-02-10', issueDay: '2026-02-12', fiscalTreatment: 'NO_RECEIPT',
            netMinor: 11000, vatMinor: 2090, grossMinor: 13090, replayed: false, version: 1,
        });
        expect(first.documentNumber).toMatch(/^\d{10}$/);
        expect(first.dueDay).toBe('2026-04-30');
        expect((await renderErpSalesDocument(clerk, first.id)).text).toContain('Due: 2026-04-30');
        expect(first.buyer).toMatchObject({ legalName: 'Buyer OOD', vatNumber: 'BG987654321' });
        expect(first.seller).toEqual({ entityLabel: 'Synthetic Ltd', taxpayerId: '123456789', vatNumber: null });
        expect('commandHash' in first).toBe(false);

        // The same command, then the same content from another session under a new command.
        expect((await issueErpSalesInvoice(clerk, input))).toMatchObject({ id: first.id, replayed: true });
        const other = await w.ctxOf(w.T1, 'owner');
        expect(await issueErpSalesInvoice(other, { ...input, commandId: cmd() })).toMatchObject({ id: first.id, documentNumber: first.documentNumber, replayed: true });
        // The same command with other content, and the same source with other content.
        expect(await reasonOf(issueErpSalesInvoice(clerk, { ...input, issueDay: '2026-02-13' }))).toBe('ERP_SALES_COMMAND_REUSED');
        expect(await reasonOf(issueErpSalesInvoice(clerk, { ...input, commandId: cmd(), issueDay: '2026-02-13' }))).toBe('ERP_SALES_SOURCE_ISSUED');
        const rows = await prisma.erpSalesDocument.count({ where: { tenantId: w.T1, routedSourceId: b.id } });
        expect(rows).toBe(1);

        // The next document takes the next number.
        const b2 = await bound(clerk);
        const second = await issueErpSalesInvoice(clerk, { ...input, commandId: cmd(), routedSourceId: b2.id, lines: b2.lines });
        expect(Number(second.documentNumber)).toBe(Number(first.documentNumber) + 1);

        // A customer renamed afterwards leaves the document as it was.
        await prisma.erpCustomer.update({ where: { id: customerId }, data: { legalName: 'Renamed OOD' } });
        expect((await getErpSalesDocument(clerk, first.id)).buyer.legalName).toBe('Buyer OOD');
        await prisma.erpCustomer.update({ where: { id: customerId }, data: { legalName: 'Buyer OOD' } });
    });

    test('lines, buyer mapping, issue day and source state are checked', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const b = await bound(clerk);
        const base = { commandId: cmd(), routedSourceId: b.id, lines: b.lines, customerId, issueDay: '2026-02-10', dueDay: '2026-04-30', paymentChannel: 'BANK_TRANSFER' as const };
        expect(await reasonOf(issueErpSalesInvoice(clerk, { ...base, lines: [{ label: 'Service', netMinor: 9999, vatRateBp: 2000 }] }))).toBe('ERP_SALES_LINES_DIFFER');
        expect(await reasonOf(issueErpSalesInvoice(clerk, { ...base, issueDay: '2026-02-16' }))).toBe('ERP_SALES_ISSUE_DAY');
        expect(await reasonOf(issueErpSalesInvoice(clerk, { ...base, issueDay: '2026-02-09' }))).toBe('ERP_SALES_ISSUE_DAY');
        expect(await reasonOf(issueErpSalesInvoice(clerk, { ...base, crmAccountId: 'crm-1' }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(issueErpSalesInvoice(clerk, { ...base, dueDay: '2026-02-09' }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(issueErpSalesInvoice(clerk, { ...base, dueDay: '2027-02-11' }))).toBe('ERP_FIELD_INVALID');

        // A CRM invoice request names the CRM account an effective mapping ties to the buyer.
        const crm = await bound(clerk, { sourceKind: 'CRM_INVOICE_REQUEST', contractVersion: 'crm-invoice-request/1', sourceRef: `INV-${seq}` });
        const crmInput = { ...base, commandId: cmd(), routedSourceId: crm.id, lines: crm.lines };
        expect(await reasonOf(issueErpSalesInvoice(clerk, crmInput))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(issueErpSalesInvoice(clerk, { ...crmInput, crmAccountId: 'crm-acct-unmapped' }))).toBe('ERP_SALES_BUYER_UNMAPPED');
        await mapErpCrmRecord(clerk, { commandId: cmd(), crmEntity: 'CRM_ACCOUNT', crmRecordId: 'crm-acct-1', erpRecordId: customerId });
        expect(await reasonOf(issueErpSalesInvoice(clerk, { ...crmInput, crmAccountId: 'crm-acct-1', customerId: foreignId }))).toBe('ERP_SALES_BUYER_UNMAPPED');
        const crmDoc = await issueErpSalesInvoice(clerk, { ...crmInput, crmAccountId: 'crm-acct-1' });
        expect(crmDoc.status).toBe('ISSUED');

        // A source the external handoff issues is not ERP's.
        const owner = await w.ctxOf(w.T1, 'owner');
        const extBook = await createErpBook(clerk, { code: 'EXT', entityLabel: 'Other Ltd', taxpayerId: '111222333', openingPeriod: '2026-02' });
        const draft = await draftErpAccountingPolicy(clerk, extBook.id, {
            effectiveFrom: '2026-01-01', vatStatus: 'REGISTERED', documentSeries: [{ documentKind: 'INVOICE', prefix: 'E', nextNumber: 1 }],
        });
        await decideErpAccountingPolicy(owner, draft.id, { decision: 'APPROVE', contentHash: draft.contentHash });
        await createErpIssuerRoute(owner, extBook.id, { issuer: 'EXTERNAL_HANDOFF', effectiveFrom: '2026-01-01' });
        const ext = await bound(clerk, { bookId: extBook.id });
        expect(await reasonOf(issueErpSalesInvoice(clerk, { ...base, commandId: cmd(), routedSourceId: ext.id }))).toBe('ERP_SOURCE_NOT_NATIVE');
    });

    test('a sale needing a fiscal receipt, an unclassified one and a foreign buyer are held, never numbered', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const issue = async (channel: string, over: Record<string, unknown> = {}) => {
            const b = await bound(clerk);
            return issueErpSalesInvoice(clerk, {
                commandId: cmd(), routedSourceId: b.id, lines: b.lines, customerId, issueDay: '2026-02-10', dueDay: '2026-04-30',
                paymentChannel: channel as 'CASH', ...over,
            });
        };
        expect(await issue('CASH')).toMatchObject({ status: 'HELD', holdCode: 'OUTLET_UNCLASSIFIED', documentNumber: null, fiscalTreatment: 'FISCAL_RECEIPT' });
        expect(await issue('CARD', { outletRef: 'shop-1' })).toMatchObject({ status: 'HELD', holdCode: 'FISCAL_RECEIPT_CHANNEL_OFF', number: null });
        expect(await issue('COURIER_CASH', { outletRef: 'shop-1' })).toMatchObject({ status: 'HELD', holdCode: 'FISCAL_RECEIPT_CHANNEL_OFF' });
        expect(await issue('NOT_CLASSIFIED')).toMatchObject({ status: 'HELD', holdCode: 'PAYMENT_UNCLASSIFIED', fiscalTreatment: 'NOT_CLASSIFIED' });
        const foreign = await issue('BANK_TRANSFER', { customerId: foreignId });
        expect(foreign).toMatchObject({ status: 'HELD', holdCode: 'CROSS_BORDER_UNSUPPORTED' });
        expect(await issue('LICENSED_POSTAL_TRANSFER')).toMatchObject({ status: 'ISSUED', fiscalTreatment: 'NO_RECEIPT' });
        expect(await reasonOf(renderErpSalesDocument(clerk, foreign.id))).toBe('ERP_SALES_DOCUMENT_STATE');
        expect(await reasonOf(voidErpSalesDocument(clerk, foreign.id, { expectedVersion: 1, voidCode: 'ISSUED_IN_ERROR' }))).toBe('ERP_SALES_DOCUMENT_STATE');

        // Numbers stay gapless: held documents took none.
        const numbers = (await prisma.erpSalesDocument.findMany({
            where: { tenantId: w.T1, bookId, number: { not: null } }, select: { number: true }, orderBy: { number: 'asc' },
        })).map((r) => r.number as number);
        expect(numbers).toEqual(numbers.map((_n, i) => numbers[0] + i));
    });

    test('notes relate to an issued invoice, cross periods, and a credit note never credits more than is left', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const b = await bound(clerk);
        const inv = await issueErpSalesInvoice(clerk, { commandId: cmd(), routedSourceId: b.id, lines: b.lines, customerId, issueDay: '2026-02-10', dueDay: '2026-04-30', paymentChannel: 'BANK_TRANSFER' });
        const note = (over: Record<string, unknown> = {}) => issueErpSalesNote(clerk, inv.id, {
            commandId: cmd(), kind: 'CREDIT_NOTE', lines: [{ label: 'Return', netMinor: 4000, vatRateBp: 2000 }], noteReason: 'RETURN',
            taxPointDay: '2026-03-05', issueDay: '2026-03-06', paymentChannel: 'BANK_TRANSFER', ...over,
        } as Parameters<typeof issueErpSalesNote>[2]);
        const credit = await note();
        expect(credit).toMatchObject({ kind: 'CREDIT_NOTE', status: 'ISSUED', relatesToDocumentId: inv.id, taxPointDay: '2026-03-05', grossMinor: 4800 });
        expect(Number(credit.documentNumber)).toBeGreaterThan(Number(inv.documentNumber));
        expect((await renderErpSalesDocument(clerk, credit.id)).text).toContain(`Relates to invoice: ${inv.documentNumber}`);
        expect(await reasonOf(note({ lines: [{ label: 'Return', netMinor: 6001, vatRateBp: 2000 }] }))).toBe('ERP_SALES_CREDIT_EXCEEDS');
        await note({ kind: 'DEBIT_NOTE', noteReason: 'PRICE_CHANGE', dueDay: '2026-04-30', lines: [{ label: 'Extra', netMinor: 1, vatRateBp: 2000 }] });
        expect((await note({ lines: [{ label: 'Return', netMinor: 6001, vatRateBp: 2000 }] })).status).toBe('ISSUED');
        expect(await reasonOf(note({ lines: [{ label: 'Return', netMinor: 1, vatRateBp: 900 }], taxPointDay: '2026-02-09', issueDay: '2026-02-10' }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(note({ lines: [{ label: 'Return', netMinor: 0, vatRateBp: 900 }] }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(note({ dueDay: '2026-04-30' }))).toBe('ERP_FIELD_INVALID');
        expect(credit.dueDay).toBeNull();
        expect(await reasonOf(issueErpSalesNote(clerk, credit.id, {
            commandId: cmd(), kind: 'CREDIT_NOTE', lines: [{ label: 'x', netMinor: 1, vatRateBp: 900 }], noteReason: 'RETURN',
            taxPointDay: '2026-03-05', issueDay: '2026-03-05', paymentChannel: 'BANK_TRANSFER',
        }))).toBe('ERP_SALES_NOTE_TARGET');
        // A cash refund is held: ERP issues no storno receipt.
        expect(await note({ paymentChannel: 'CASH', outletRef: 'shop-1', lines: [{ label: 'Return', netMinor: 1, vatRateBp: 900 }] }))
            .toMatchObject({ status: 'HELD', fiscalTreatment: 'STORNO_RECEIPT' });
        // With a note issued, the invoice is corrected by notes, never voided.
        expect(await reasonOf(voidErpSalesDocument(clerk, inv.id, { expectedVersion: 1, voidCode: 'ISSUED_IN_ERROR' }))).toBe('ERP_SALES_CORRECT_BY_NOTE');
    });

    test('a void keeps the number; a closed period refuses it; the brake stops issuance and leaves reading', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const b = await bound(clerk, { documentDay: '2026-03-02' });
        const inv = await issueErpSalesInvoice(clerk, { commandId: cmd(), routedSourceId: b.id, lines: b.lines, customerId, issueDay: '2026-03-02', dueDay: '2026-04-30', paymentChannel: 'BANK_TRANSFER' });
        const rendered = await renderErpSalesDocument(clerk, inv.id);
        expect(rendered.sha256).toBe(inv.artifactSha256);
        expect(await reasonOf(voidErpSalesDocument(clerk, inv.id, { expectedVersion: 2, voidCode: 'DUPLICATE' }))).toBe('ERP_STALE_VERSION');
        const voided = await voidErpSalesDocument(clerk, inv.id, { expectedVersion: 1, voidCode: 'DUPLICATE' });
        expect(voided).toMatchObject({ status: 'VOIDED', voidCode: 'DUPLICATE', documentNumber: inv.documentNumber, version: 2, replayed: false });
        expect(await voidErpSalesDocument(clerk, inv.id, { expectedVersion: 1, voidCode: 'DUPLICATE' })).toMatchObject({ replayed: true });
        expect((await renderErpSalesDocument(clerk, inv.id)).sha256).toBe(inv.artifactSha256);

        brake.active = false;
        try {
            const b2 = await bound(clerk, { documentDay: '2026-03-02' });
            expect(await reasonOf(issueErpSalesInvoice(clerk, { commandId: cmd(), routedSourceId: b2.id, lines: b2.lines, customerId, issueDay: '2026-03-02', dueDay: '2026-04-30', paymentChannel: 'BANK_TRANSFER' }))).toBe('ERP_ISSUANCE_PAUSED');
            expect((await listErpSalesDocuments(clerk, { bookId })).items.length).toBeGreaterThan(0);
            expect((await renderErpSalesDocument(clerk, inv.id)).documentNumber).toBe(inv.documentNumber);
        } finally {
            brake.active = true;
        }

        // An invoice of a period closed afterwards is corrected by a note.
        const b3 = await bound(clerk, { documentDay: '2026-02-20' });
        const feb = await issueErpSalesInvoice(clerk, { commandId: cmd(), routedSourceId: b3.id, lines: b3.lines, customerId, issueDay: '2026-02-20', dueDay: '2026-04-30', paymentChannel: 'BANK_TRANSFER' });
        const owner = await w.ctxOf(w.T1, 'owner');
        const period = async (code: string) => prisma.erpFiscalPeriod.findFirstOrThrow({ where: { tenantId: w.T1, bookId, periodCode: code } });
        const january = await period('2026-01');
        // January holds nothing, but a registered month still owes its return.
        expect(await reasonOf(closeErpFiscalPeriod(owner, january.id, { expectedVersion: january.version }))).toBe('ERP_PERIOD_NEEDS_CLOSE_RUN');
        await lockPeriodForTest(prisma, january.id, w.user.owner);
        // February holds an invoice nobody posted, so it closes only through a period close.
        const february = await period('2026-02');
        expect(await reasonOf(closeErpFiscalPeriod(owner, february.id, { expectedVersion: february.version }))).toBe('ERP_PERIOD_NEEDS_CLOSE_RUN');
        await lockPeriodForTest(prisma, february.id, w.user.owner);
        expect(await reasonOf(voidErpSalesDocument(clerk, feb.id, { expectedVersion: 1, voidCode: 'ISSUED_IN_ERROR' }))).toBe('ERP_SALES_CORRECT_BY_NOTE');
        // A credit note in the open March period still corrects it.
        expect((await issueErpSalesNote(clerk, feb.id, {
            commandId: cmd(), kind: 'CREDIT_NOTE', lines: [{ label: 'Error', netMinor: 10000, vatRateBp: 2000 }], noteReason: 'ERROR_CORRECTION',
            taxPointDay: '2026-03-03', issueDay: '2026-03-03', paymentChannel: 'BANK_TRANSFER',
        })).status).toBe('ISSUED');
    });

    test('the database freezes a document, and nobody deletes one', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const b = await bound(clerk, { documentDay: '2026-03-04' });
        const inv = await issueErpSalesInvoice(clerk, { commandId: cmd(), routedSourceId: b.id, lines: b.lines, customerId, issueDay: '2026-03-04', dueDay: '2026-04-30', paymentChannel: 'BANK_TRANSFER' });
        const set = (data: Record<string, unknown>) => runInTenantContext(clerk, (db) => db.erpSalesDocument.updateMany({ where: { id: inv.id }, data }));
        await expect(set({ number: 999999, version: 2 })).rejects.toThrow(/ERP_SALES_DOCUMENT_FIXED/);
        await expect(set({ grossMinor: 1, version: 2 })).rejects.toThrow(/ERP_SALES_DOCUMENT_FIXED|violates check/);
        await expect(set({ buyerJson: { legalName: 'Other' }, version: 2 })).rejects.toThrow(/ERP_SALES_DOCUMENT_FIXED/);
        await expect(set({ taxPointDay: new Date('2026-03-03'), version: 2 })).rejects.toThrow(/ERP_SALES_DOCUMENT_FIXED|violates check/);
        await expect(runInTenantContext(clerk, (db) => db.erpSalesDocument.deleteMany({ where: { id: inv.id } }))).rejects.toThrow(/permission denied/);
        // A second document cannot take a given number.
        const row = await prisma.erpSalesDocument.findUniqueOrThrow({ where: { id: inv.id } });
        await expect(prisma.erpSalesDocument.create({
            data: {
                ...row, id: undefined, commandId: `dup-${randomUUID()}`, routedSourceId: (await bound(clerk, { documentDay: '2026-03-04' })).id,
                sellerJson: row.sellerJson as object, buyerJson: row.buyerJson as object, linesJson: row.linesJson as object,
            } as never,
        })).rejects.toThrow(/Unique constraint|ErpSalesDocument_bookId_number_key/);
    });

    test('another workspace sees nothing; a workspace without ERP and a non-person reach nothing', async () => {
        const reader = await w.ctxOf(w.T1, 'reader');
        const mine = await listErpSalesDocuments(reader, { bookId });
        expect(mine.items.length).toBeGreaterThan(0);
        expect(await reasonOf(issueErpSalesInvoice(reader, {
            commandId: cmd(), routedSourceId: mine.items[0].routedSourceId ?? 'x', lines: LINES, customerId, issueDay: '2026-02-10', dueDay: '2026-04-30', paymentChannel: 'BANK_TRANSFER',
        }))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
        const other = await w.ctxOf(w.T2, 'owner2');
        expect((await listErpSalesDocuments(other)).items).toEqual([]);
        expect(await reasonOf(getErpSalesDocument(other, mine.items[0].id))).toBe('status-404');
        const off = await w.ctxOf(w.T3, 'owner3');
        expect(await reasonOf(listErpSalesDocuments(off))).toMatch(/MODULE_NOT_GRANTED|MODULE_NOT_HELD/);
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const job = { ...clerk, actorType: 'JOB' } as RequestContext;
        expect(await reasonOf(voidErpSalesDocument(job, mine.items[0].id, { expectedVersion: 1, voidCode: 'DUPLICATE' }))).toBe('ERP_PERSON_REQUIRED');
    });
});
