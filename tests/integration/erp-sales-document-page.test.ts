/**
 * What the page of one sales document reads (/erp/invoices/[invoiceId]):
 * the notes made for it, its entries in the ledger, and whether a void would
 * still be taken. The page's answer is held to the void itself, so the page
 * never offers what the server refuses.
 */
import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { lockPeriodForTest } from '../helpers/erp-close';
import { openErpAreas } from '../helpers/erp-cutover-fixture';
import { createErpBook, decideErpAccountingPolicy, draftErpAccountingPolicy, openErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { bindErpSource, createErpIssuerRoute } from '@/app-layer/usecases/erp/routing';
import { createErpCustomer } from '@/app-layer/usecases/erp/master-records';
import { installErpStarterChart } from '@/app-layer/usecases/erp/ledger-accounts';
import { postErpSalesDocument } from '@/app-layer/usecases/erp/document-posting';
import {
    getErpSalesDocumentPage, issueErpSalesInvoice, issueErpSalesNote, voidErpSalesDocument,
} from '@/app-layer/usecases/erp/sales-documents';
import { drawUpErpCancellationProtocol, printErpCancellationProtocol } from '@/app-layer/usecases/erp/sales-cancellation';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const w = ledgerWorld(prisma, 'erpsdp');
const LINES = [{ label: 'Service', netMinor: 10000, vatRateBp: 2000 }];
const cmd = () => `page-${randomUUID()}`;
let bookId = '';
let customerId = '';

async function invoice(day: string, paymentChannel: 'BANK_TRANSFER' | 'CASH' = 'BANK_TRANSFER') {
    const clerk = await w.ctxOf(w.T1, 'clerk');
    const source = await bindErpSource(clerk, {
        bookId, eventId: cmd(), sourceKind: 'NATIVE_ORDER', sourceRef: cmd(), sourceRevision: 1,
        contractVersion: 'erp-source/1', documentDay: day, currency: 'EUR', lines: LINES,
    });
    return issueErpSalesInvoice(clerk, { commandId: cmd(), routedSourceId: source.id, lines: LINES, customerId, issueDay: day, dueDay: '2026-04-30', paymentChannel });
}

const pageOf = async (id: string) => getErpSalesDocumentPage(await w.ctxOf(w.T1, 'reader'), id);
const voidOf = async (id: string, expectedVersion: number) =>
    voidErpSalesDocument(await w.ctxOf(w.T1, 'clerk'), id, { expectedVersion, voidCode: 'ISSUED_IN_ERROR' });

beforeAll(async () => {
    await w.setUp();
    const clerk = await w.ctxOf(w.T1, 'clerk');
    const owner = await w.ctxOf(w.T1, 'owner');
    const book = await createErpBook(clerk, { code: 'PAGE', entityLabel: 'Synthetic Ltd', taxpayerId: '123456789', openingPeriod: '2026-01' });
    bookId = book.id;
    await openErpFiscalPeriod(clerk, bookId, { periodCode: '2026-02' });
    const draft = await draftErpAccountingPolicy(clerk, bookId, {
        effectiveFrom: '2026-01-01', vatStatus: 'REGISTERED', documentSeries: [{ documentKind: 'INVOICE', prefix: '', nextNumber: 1 }],
    });
    await decideErpAccountingPolicy(owner, draft.id, { decision: 'APPROVE', contentHash: draft.contentHash });
    await openErpAreas(prisma, { tenantId: w.T1, bookId, ownerUserId: w.user.owner, controllerUserId: w.user.controller });
    await createErpIssuerRoute(owner, bookId, { issuer: 'NATIVE_ERP', effectiveFrom: '2026-01-01' });
    await installErpStarterChart(clerk, bookId);
    customerId = (await createErpCustomer(clerk, { legalName: 'Buyer OOD', countryCode: 'BG' })).id;
});

afterAll(async () => {
    await w.tearDown([
        (q) => prisma.erpOpenItem.deleteMany(q),
        (q) => prisma.erpSourceEvent.deleteMany(q),
        (q) => prisma.erpJournalLine.deleteMany(q),
        (q) => prisma.erpJournal.deleteMany(q),
        (q) => prisma.erpSalesDocument.deleteMany({ where: { ...q.where, relatesToDocumentId: { not: null } } }),
        (q) => prisma.erpSalesDocument.deleteMany(q),
        (q) => prisma.erpRoutedSource.deleteMany(q),
        (q) => prisma.erpIssuerRoute.deleteMany(q),
        (q) => prisma.erpAccount.deleteMany(q),
    ]);
    await prisma.$disconnect();
});

describe('the cancellation protocol of a voided document', () => {
    const drawUp = async (id: string, expectedVersion: number, replacedByDocumentId: string | null, now?: Date) =>
        drawUpErpCancellationProtocol(await w.ctxOf(w.T1, 'clerk'), id, { expectedVersion, replacedByDocumentId }, now);

    test('is drawn up once the document is voided, names the later one in its place, and prints', async () => {
        const wrong = await invoice('2026-02-16');
        expect(await reasonOf(drawUp(wrong.id, 1, null))).toBe('ERP_SALES_DOCUMENT_STATE');
        await voidOf(wrong.id, 1);
        const right = await invoice('2026-02-17');
        expect((await pageOf(wrong.id)).cancellation).toMatchObject({ replacement: null, candidates: [{ id: right.id }], candidatesTruncated: false });
        const done = await drawUp(wrong.id, 2, right.id);
        expect(done).toMatchObject({ status: 'VOIDED', voidCode: 'ISSUED_IN_ERROR', replacedByDocumentId: right.id, version: 3, replayed: false });
        expect(await drawUp(wrong.id, 2, right.id)).toMatchObject({ version: 3, replayed: true });
        expect((await pageOf(wrong.id)).cancellation?.replacement).toMatchObject({ id: right.id, documentNumber: right.documentNumber });
        const file = await printErpCancellationProtocol(await w.ctxOf(w.T1, 'reader'), wrong.id, 'bg');
        expect(file.bytes.subarray(0, 4).toString()).toBe('%PDF');
        expect(await drawUp(wrong.id, 3, null)).toMatchObject({ replacedByDocumentId: null, version: 4 });
    });

    test('takes no earlier, voided or foreign document, no stale version, no reader, and nothing after June 2028', async () => {
        const earlier = await invoice('2026-02-18');
        const wrong = await invoice('2026-02-18');
        await voidOf(wrong.id, 1);
        const gone = await invoice('2026-02-18');
        await voidOf(gone.id, 1);
        for (const id of [earlier.id, gone.id, wrong.id, 'nosuchdocument00000000000']) expect(await reasonOf(drawUp(wrong.id, 2, id))).toBe('ERP_CANCELLATION_REPLACEMENT');
        expect(await reasonOf(drawUp(wrong.id, 1, null))).toBe('ERP_STALE_VERSION');
        expect(await reasonOf(drawUp(wrong.id, 2, null, new Date('2028-06-30T22:00:00Z')))).toBe('ERP_CANCELLATION_PROTOCOL_ENDED');
        await expect(drawUpErpCancellationProtocol(await w.ctxOf(w.T1, 'reader'), wrong.id, { expectedVersion: 2, replacedByDocumentId: null })).rejects.toMatchObject({ status: 403 });
        expect(await reasonOf(printErpCancellationProtocol(await w.ctxOf(w.T1, 'reader'), wrong.id, 'en'))).toBe('ERP_SALES_DOCUMENT_STATE');
    });

    test('the database lets a voided document gain only its protocol', async () => {
        const wrong = await invoice('2026-02-19');
        const issued = await invoice('2026-02-19');
        const set = (id: string, sql: string) => prisma.$executeRawUnsafe(`UPDATE "ErpSalesDocument" SET ${sql}, "version" = "version" + 1 WHERE "id" = $1`, id);
        await expect(set(issued.id, `"cancelProtocolDay" = '2026-02-20'`)).rejects.toThrow(/only a voided document/);
        await voidOf(wrong.id, 1);
        await expect(set(wrong.id, `"cancelProtocolDay" = '2026-02-20', "voidCode" = 'DUPLICATE'`)).rejects.toThrow(/only gains its protocol/);
        await expect(set(wrong.id, `"status" = 'ISSUED', "cancelProtocolDay" = '2026-02-20'`)).rejects.toThrow(/only gains its protocol/);
        await expect(set(wrong.id, `"cancelProtocolDay" = '2026-02-20', "grossMinor" = 1`)).rejects.toThrow(/never changes/);
        await expect(set(wrong.id, `"cancelProtocolDay" = '2026-02-20', "replacedByDocumentId" = "id"`)).rejects.toThrow(/later issued document/);
    });
});

describe('the page of one sales document', () => {
    test('an issued invoice may be voided, and a void takes it; a held or voided one is not issued', async () => {
        const doc = await invoice('2026-02-10');
        expect(await pageOf(doc.id)).toMatchObject({ document: { id: doc.id }, related: [], relatedTruncated: false, journals: [], voidBlock: null });
        expect(await voidOf(doc.id, 1)).toMatchObject({ status: 'VOIDED' });
        expect((await pageOf(doc.id)).voidBlock).toBe('NOT_ISSUED');
        const held = await invoice('2026-02-10', 'CASH');
        expect(await pageOf(held.id)).toMatchObject({ document: { status: 'HELD' }, voidBlock: 'NOT_ISSUED' });
    });

    test('a posted invoice shows its entry, and a note corrects it', async () => {
        const doc = await invoice('2026-02-11');
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const posted = await postErpSalesDocument(clerk, doc.id, { expectedVersion: 1, receivableAccount: '411', revenueAccount: '703', vatAccount: '4532' });
        const page = await pageOf(doc.id);
        expect(page.voidBlock).toBe('POSTED');
        expect(page.journals).toEqual([{
            effectType: 'BILLING', id: posted.journals[0].journalId, number: posted.journals[0].number, status: 'POSTED', entryDate: '2026-02-11',
        }]);
        expect(await reasonOf(voidOf(doc.id, 2))).toBe('ERP_SALES_CORRECT_BY_NOTE');
    });

    test('an invoice names its notes and a note its invoice; neither is another\'s', async () => {
        const doc = await invoice('2026-02-12');
        const other = await invoice('2026-02-12');
        const note = await issueErpSalesNote(await w.ctxOf(w.T1, 'clerk'), doc.id, {
            commandId: cmd(), kind: 'CREDIT_NOTE', lines: [{ label: 'Return', netMinor: 4000, vatRateBp: 2000 }], noteReason: 'RETURN',
            taxPointDay: '2026-02-13', issueDay: '2026-02-13', paymentChannel: 'BANK_TRANSFER',
        });
        expect(await pageOf(doc.id)).toMatchObject({ related: [{ id: note.id, kind: 'CREDIT_NOTE', documentNumber: note.documentNumber }], voidBlock: 'HAS_NOTES' });
        expect(await reasonOf(voidOf(doc.id, 1))).toBe('ERP_SALES_CORRECT_BY_NOTE');
        expect(await pageOf(note.id)).toMatchObject({ related: [{ id: doc.id, kind: 'INVOICE' }], voidBlock: null });
        expect((await pageOf(other.id)).related).toEqual([]);
    });

    test('a closed month blocks a void, and nobody outside the workspace reads the page', async () => {
        const doc = await invoice('2026-01-20');
        const january = await prisma.erpFiscalPeriod.findFirstOrThrow({ where: { tenantId: w.T1, bookId, periodCode: '2026-01' } });
        await lockPeriodForTest(prisma, january.id, w.user.owner);
        expect((await pageOf(doc.id)).voidBlock).toBe('PERIOD_NOT_OPEN');
        expect(await reasonOf(voidOf(doc.id, 1))).toBe('ERP_SALES_CORRECT_BY_NOTE');
        expect(await reasonOf(getErpSalesDocumentPage(await w.ctxOf(w.T2, 'owner2'), doc.id))).toBe('status-404');
    });
});
