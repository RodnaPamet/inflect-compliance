/**
 * P18.H — A CLOSED MONTH BESIDE ITS TAX RETURN (Inflect Business), against the
 * real database: what each source of a month still owes keeps the month open,
 * an empty month included, and a return that no longer says what the month says
 * is never the return a close stands on.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { closeCommand, closeWorld, type CloseCompany } from '../helpers/erp-close';
import { assetWorld, type AssetBook } from '../helpers/erp-assets-fixture';
import { decideErpPeriodReopening, requestErpPeriodReopening } from '@/app-layer/usecases/erp/close/reopenings';
import { getErpCloseRun, startErpCloseRun } from '@/app-layer/usecases/erp/close/runs';
import { closeErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { turnOnErpCorrectionApproval } from '@/app-layer/usecases/erp/correction-approval';
import { bindErpSource, createErpIssuerRoute, recordErpExternalResult, reviewErpRoutedSource, type ErpSourceInput } from '@/app-layer/usecases/erp/routing';
import { decideErpTaxEntry } from '@/app-layer/usecases/erp/tax-entries';
import { recordErpTaxProcessingDecision, recordErpTaxReceipt } from '@/app-layer/usecases/erp/tax-filings';

jest.mock('@/lib/storage/av-scan', () => ({
    ...jest.requireActual('@/lib/storage/av-scan'),
    scanBuffer: jest.fn(async () => ({ status: 'CLEAN' })),
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpprt', { explicitT1: true });
const cw = closeWorld(prisma, w);
const a = assetWorld(prisma, w);
const { t } = a;

const LINES: ReadonlyArray<readonly [string, string]> = [
    ['411', 'BS.B.II.1'], ['703', 'PL.1'], ['4532', 'BS.E.8.3'], ['4531', 'BS.B.II.4'], ['401', 'BS.E.4'], ['602', 'PL.11'], ['204', 'BS.A.II.2'], ['2414', 'BS.A.II.2'], ['603', 'PL.14'],
];

/** A VAT-registered book with an asset class, its accounts on statement lines, its rules approved. */
async function open(code: string, taxpayerId: string, periods: string[]): Promise<{ c: CloseCompany; book: AssetBook }> {
    const book = await a.openAssetBook(code, taxpayerId, periods);
    await t.approveRules(book, periods[0]);
    for (const [account, statementLine] of LINES) {
        await prisma.erpAccount.updateMany({ where: { bookId: book.bookId, code: account }, data: { statementLine, version: { increment: 1 } } });
    }
    return { c: await cw.companyOf(book.bookId), book };
}

const directly = async (c: CloseCompany, periodCode: string) => {
    const p = await c.period(periodCode);
    return closeErpFiscalPeriod(c.controller, p.id, { expectedVersion: p.version });
};
/** The month's row as an unmediated write would close it. */
const closeRow = (c: CloseCompany, periodCode: string) =>
    prisma.erpFiscalPeriod.updateMany({ where: { bookId: c.bookId, periodCode }, data: { status: 'CLOSED', version: { increment: 1 }, closedAt: new Date(), closedByUserId: w.user.controller } });

beforeAll(async () => w.setUp());
afterAll(async () => {
    await cw.tearDown([(q) => prisma.erpCorrectionApprovalRule.deleteMany(q), ...a.tables()]);
    await prisma.$disconnect();
});

describe('a month nothing was posted in', () => {
    it('does not close past a depreciation charge nobody posted', async () => {
        const { c, book } = await open('PRA', '204000117', ['2026-01', '2026-02']);
        const b = await a.bill(book, '2026-01-05', 120_000);
        await a.approved(book, a.draftOf(book, b.id, '2026-01-05', 120_000));
        await a.charge(book, '2026-01'); // The tax charge begins in the month of service.
        await t.classify(book, 'SUPPLIER_BILL', b.id, 'IN_DOM_20');
        await t.approved(book, 'VAT_RETURN', '2026-01', new Date('2026-02-05T09:00:00Z'));
        await c.closeMonth('2026-01');
        expect(await reasonOf(directly(c, '2026-02'))).toBe('ERP_PERIOD_NEEDS_CLOSE_RUN');
        await expect(closeRow(c, '2026-02')).rejects.toThrow('ERP_PERIOD_NEEDS_CLOSE_RUN');
    });

    it('does not close past the nil VAT return it still owes', async () => {
        const { c, book } = await open('PRN', '204000172', ['2026-01']);
        expect(await reasonOf(directly(c, '2026-01'))).toBe('ERP_PERIOD_NEEDS_CLOSE_RUN');
        await t.approved(book, 'VAT_RETURN', '2026-01', new Date('2026-02-05T09:00:00Z'));
        expect(await directly(c, '2026-01')).toMatchObject({ status: 'CLOSED' });
    });
});

const reopen = async (c: CloseCompany, periodCode: string) => {
    const asked = await requestErpPeriodReopening(c.owner, {
        bookId: c.bookId, periodCode, periodVersion: (await c.period(periodCode)).version, requestCode: 'TAX_CORRECTION', evidenceReference: 'MEMO-1', commandId: closeCommand(),
    });
    return decideErpPeriodReopening(c.controller, c.bookId, asked.id, { decision: 'APPROVE', expectedVersion: 1 });
};
const start = (c: CloseCompany, periodCode: string) => startErpCloseRun(c.owner, { bookId: c.bookId, periodCode, commandId: closeCommand() });
/** What the VAT line of a close says now. */
const vatOf = async (c: CloseCompany, runId: string) => {
    const item = (await getErpCloseRun(c.owner, c.bookId, runId)).items.find((i) => i.itemCode === 'VAT');
    const reading = item?.reading as { agrees: boolean; blockers: Array<{ code: string }>; figures: Array<{ differenceMinor: string }> };
    return { agrees: reading.agrees, blockers: reading.blockers.map((b) => b.code), differences: reading.figures.map((f) => f.differenceMinor) };
};
const MARCH = new Date('2026-03-05T09:00:00Z');

/** February with one sale of EUR 1,000 and its VAT, its return approved, handed off and accepted, the month closed. */
async function filed(code: string, taxpayerId: string, buyerVat: string) {
    const { c, book } = await open(code, taxpayerId, ['2026-02', '2026-03', '2026-04']);
    const buyer = await t.customer(`Buyer ${code} OOD`, 'BG', buyerVat);
    const sale = await t.invoice(book, buyer, '2026-02-15', 100_000);
    await t.classify(book, 'SALES_DOCUMENT', sale.id, 'OUT_DOM_20');
    const approved = await t.approved(book, 'VAT_RETURN', '2026-02', MARCH);
    return { c, book, buyer, sale, approved };
}

/** The approved return handed off, received and accepted by hand, as НАП's portal would answer. */
async function accepted(book: AssetBook, approved: { id: string; version: number }) {
    const owner = await t.as('owner');
    await t.handOff(book, 'VAT_RETURN', '2026-02', '2026-03-14');
    const received = await recordErpTaxReceipt(owner, approved.id, {
        expectedVersion: approved.version, incomingNumber: `NAP-${book.taxpayerId}`, receivedAt: new Date().toISOString(), acquisition: 'PORTAL', commandId: t.cmd(),
    });
    return recordErpTaxProcessingDecision(owner, approved.id, {
        expectedVersion: received.version, outcome: 'ACCEPTED', decidedAt: new Date().toISOString(), acquisition: 'PORTAL', commandId: t.cmd(),
    });
}

describe('a month reopened after its return was approved', () => {
    it('asks for a new return when a sale without VAT joins it, though the VAT accounts did not move', async () => {
        const { c, book, buyer, approved } = await filed('PRB', '204000118', 'BG203000112');
        await accepted(book, approved);
        await c.closeMonth('2026-02');
        expect((await reopen(c, '2026-02')).effects).toMatchObject({ packagesInvalidated: [], packagesToCorrect: [{ id: approved.id, packageStatus: 'ACCEPTED' }] });
        const late = await t.invoice(book, buyer, '2026-02-20', 50_000, 0);
        const run = await start(c, '2026-02');
        expect((await vatOf(c, run.id)).blockers).toEqual(['VAT_UNDECIDED']);
        const held = await t.classify(book, 'SALES_DOCUMENT', late.id, 'OUT_EXEMPT');
        expect(held).toMatchObject({ entryStatus: 'HELD', holdCode: 'PERIOD_FILED' });
        expect((await vatOf(c, run.id)).blockers).toEqual(['VAT_UNDECIDED']);
        await decideErpTaxEntry(c.controller, held.id, { expectedVersion: held.version, outcome: 'ACCEPT', correctionBasis: 'WRITTEN_NOTICE' });
        // The VAT accounts say what the accepted return said, but the return leaves the sale out.
        expect(await vatOf(c, run.id)).toEqual({ agrees: false, blockers: ['VAT_RETURN_OUTDATED'], differences: ['0'] });
        const corrected = await t.approved(book, 'VAT_RETURN', '2026-02', MARCH);
        expect(corrected.id).not.toBe(approved.id);
        expect(await vatOf(c, run.id)).toEqual({ agrees: true, blockers: [], differences: ['0'] });
        expect((await prisma.erpTaxPackage.findUniqueOrThrow({ where: { id: approved.id } })).packageStatus).toBe('ACCEPTED');
        await c.signAll(run.id);
    });

    it('closes again when a late purchase is reported in the month it was found', async () => {
        const { c, book, approved } = await filed('PRC', '204000119', 'BG203000113');
        await accepted(book, approved);
        await c.closeMonth('2026-02');
        await reopen(c, '2026-02');
        const late = await a.bill(book, '2026-02-25', 20_000);
        const run = await start(c, '2026-02');
        const held = await t.classify(book, 'SUPPLIER_BILL', late.id, 'IN_DOM_20');
        await decideErpTaxEntry(c.controller, held.id, { expectedVersion: held.version, outcome: 'ACCEPT', correctionBasis: 'DISCOVERY_PERIOD', periodCode: '2026-03' });
        expect(await vatOf(c, run.id)).toMatchObject({ agrees: true, blockers: [] });
    });

    it('names a return approved and handed off, keeps it, and waits for a new one after the tax office refused it', async () => {
        const { c, book, approved } = await filed('PRD', '204000120', 'BG203000114');
        await t.handOff(book, 'VAT_RETURN', '2026-02', '2026-03-14');
        await c.closeMonth('2026-02');
        const first = (await reopen(c, '2026-02')).effects;
        expect(first).toMatchObject({ packagesInvalidated: [], packagesToCorrect: [{ id: approved.id, taxService: 'VAT_RETURN', packageStatus: 'APPROVED' }] });
        await c.closeMonth('2026-02');
        const receipt = await recordErpTaxReceipt(c.owner, approved.id, {
            expectedVersion: approved.version, incomingNumber: 'NAP-204000120', receivedAt: new Date().toISOString(), acquisition: 'PORTAL', commandId: t.cmd(),
        });
        const refused = await recordErpTaxProcessingDecision(c.owner, approved.id, {
            expectedVersion: receipt.version, outcome: 'REJECTED', rejectionCodes: ['E-01'], decidedAt: new Date().toISOString(), acquisition: 'PORTAL', commandId: t.cmd(),
        });
        expect(refused.packageStatus).toBe('REJECTED');
        // The month stays closed; opened again, it does not close on the refused return.
        await reopen(c, '2026-02');
        const run = await start(c, '2026-02');
        expect(await vatOf(c, run.id)).toMatchObject({ agrees: false, blockers: ['VAT_RETURN_REJECTED'] });
        await t.approved(book, 'VAT_RETURN', '2026-02', MARCH);
        expect(await vatOf(c, run.id)).toMatchObject({ agrees: true, blockers: [] });
        const kept = await prisma.erpTaxPackage.findMany({ where: { bookId: c.bookId, taxService: 'VAT_RETURN' }, orderBy: { revision: 'asc' }, select: { packageStatus: true, packetHash: true } });
        expect(kept.map((p) => [p.packageStatus, p.packetHash !== null])).toEqual([['REJECTED', true], ['APPROVED', true]]);
    });
});

describe('a correction of a document the other issuer sent', () => {
    it('holds its month until both approvals are given', async () => {
        const c = await cw.company(['2026-01', '2026-02']);
        await createErpIssuerRoute(c.owner, c.bookId, { issuer: 'EXTERNAL_HANDOFF', effectiveFrom: '2026-01-01' });
        await createErpIssuerRoute(c.owner, c.bookId, { issuer: 'NATIVE_ERP', effectiveFrom: '2026-02-01' });
        await turnOnErpCorrectionApproval(c.owner);
        const source = (sourceRevision: number, documentDay: string): ErpSourceInput => ({
            bookId: c.bookId, eventId: `evt-${closeCommand()}`, sourceKind: 'NATIVE_ORDER', sourceRef: 'SO-1', sourceRevision, contractVersion: 'erp-source/1', documentDay, currency: 'EUR',
            lines: [{ label: 'Service', netMinor: 10_000, vatRateBp: 0 }],
        });
        const sent = await bindErpSource(c.clerk, source(1, '2026-01-10'));
        await recordErpExternalResult(c.clerk, sent.id, { outcome: 'ISSUED', externalDocumentRef: 'EXT-1', expectedVersion: sent.version });
        const held = await bindErpSource(c.clerk, source(2, '2026-02-03'));
        await directly(c, '2026-01');
        const run = await start(c, '2026-02');
        const waits = async () => {
            const item = (await getErpCloseRun(c.owner, c.bookId, run.id)).items.find((i) => i.itemCode === 'UNPOSTED');
            return (item?.reading as { blockers: Array<{ code: string }> }).blockers.map((b) => b.code);
        };
        expect(await waits()).toEqual(['SOURCE_HELD']);
        const first = await reviewErpRoutedSource(c.owner, held.id, { decision: 'CONFIRMED', expectedVersion: held.version });
        expect(first).toMatchObject({ status: 'HELD_FOR_REVIEW', awaitsSecondApproval: true });
        expect(await waits()).toEqual(['SOURCE_HELD']);
        expect(await reasonOf(directly(c, '2026-02'))).toBe('ERP_PERIOD_NEEDS_CLOSE_RUN');
        await expect(closeRow(c, '2026-02')).rejects.toThrow('ERP_PERIOD_NEEDS_CLOSE_RUN');
        await reviewErpRoutedSource(c.controller, held.id, { decision: 'CONFIRMED', expectedVersion: first.version });
        expect(await waits()).toEqual([]);
    });
});
