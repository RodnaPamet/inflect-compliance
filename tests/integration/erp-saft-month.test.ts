/**
 * A real month of a small synthetic company as one SAF-T file (Inflect
 * Business P19), against the real database: every count and total in the file
 * is worked out here by hand from what was posted.
 */
// The dispatch pause is the engine's own stop; here a packet's own reason has to show.
jest.mock('@/lib/erp/filing/brake', () => ({ ...jest.requireActual('@/lib/erp/filing/brake'), ERP_FILING_DISPATCH_ACTIVE: true }));

import { writeFileSync } from 'fs';
import type { Prisma } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { saftWorld, months } from '../helpers/erp-saft-world';
import { reasonOf } from '../helpers/erp-ledger-fixture';
import type { AssetBook } from '../helpers/erp-assets-fixture';
import { saftProfile } from '../helpers/erp-saft-files';
import { closeErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { continueErpFilingPacket, getErpFilingPacket, prepareErpFilingPacket, withdrawErpFilingPacket } from '@/app-layer/usecases/erp/filing/packets';
import { saveErpSaftProfile } from '@/app-layer/usecases/erp/saft/profile';
import { getErpSaftReadiness } from '@/app-layer/usecases/erp/saft/readiness';
import { saftFileName } from '@/lib/erp/saft/file-names';
import { validateSaft } from '@/lib/erp/saft/validator';

jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { ...actual, scanBuffer: async () => ({ status: 'CLEAN', engine: 'test', durationMs: 1 }) };
});

const prisma = prismaTestClient();
jest.setTimeout(600_000);
const s = saftWorld(prisma, 'erpsaftmonth');
const OWN = '999999995';

let book: AssetBook;
let invoiceId: string;
let packet: Awaited<ReturnType<typeof s.f.draft>>;

beforeAll(async () => {
    await s.w.setUp();
    book = await s.openBook('SM1', OWN, months(2026, 3));
    const [bg, second] = [await s.t.customer('Клиент & Синове ООД', 'BG', '200000803'), await s.t.customer('Втори клиент АД', 'BG', '200000835')];
    const seller = await s.t.supplier('Доставчик "Тест" ЕООД', 'BG', '200000810');
    const abroad = await s.t.supplier('Muster GmbH', 'DE', '123456788');

    const inv = await s.t.invoice(book, bg, '2026-02-10', 100_000);
    invoiceId = inv.id;
    const exempt = await s.t.invoice(book, second, '2026-02-12', 40_000, 0);
    const note = await s.t.creditNote(inv.id, '2026-02-20', 10_000);
    const bill = await s.t.bill(book, seller, 'F-77', '2026-02-15', 50_000);
    const service = await s.t.bill(book, abroad, 'DE-5', '2026-02-16', 20_000, 0);
    await s.t.classify(book, 'SALES_DOCUMENT', inv.id, 'OUT_DOM_20');
    await s.t.classify(book, 'SALES_DOCUMENT', exempt.id, 'OUT_EXEMPT');
    await s.t.classify(book, 'SALES_DOCUMENT', note.id, 'OUT_DOM_20');
    await s.t.classify(book, 'SUPPLIER_BILL', bill.id, 'IN_DOM_20');
    await s.t.classify(book, 'SUPPLIER_BILL', service.id, 'IN_SERVICE_RC', { protocolDay: '2026-02-16', protocolNumber: '9000000001' });

    await s.post(book, '2026-01-02', [{ accountCode: '503', side: 'DEBIT', amount: '5000.00' }, { accountCode: '101', side: 'CREDIT', amount: '5000.00' }]);
    await s.received(book, '2026-02-25', bg, '700.00');
    await s.paid(book, '2026-02-26', seller, '600.00');
    await s.post(book, '2026-02-27', [{ accountCode: '504', side: 'DEBIT', amount: '100.00' }, { accountCode: '503', side: 'CREDIT', amount: '100.00' }]);

    await s.describeCompany(book);
    await s.describeParties(book);
    await s.mapCodes(book);
    await s.closeMonth(book, '2026-01');
    await s.closeMonth(book, '2026-02');
    packet = await s.f.draft(book.bookId, 'SAF_T', '2026-02');
});
afterAll(async () => {
    await s.tearDown();
    await prisma.$disconnect();
});

/** Change a stored row the database itself would never let change, to see what the file makes of it. */
const tamper = (act: (tx: Prisma.TransactionClient) => Promise<unknown>) => prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
    await act(tx);
});
const blockersOf = (p: { findings: ReadonlyArray<{ severity: string; code: string }> }) => p.findings.filter((x) => x.severity === 'BLOCKER').map((x) => x.code);
const contentOf = (p: { content: unknown }) => p.content as { createdOn: string; fileWritten: boolean; ties: Array<{ code: string; file: string; books: string }> };
const check = (bytes: Uint8Array, periodLabel: string) => validateSaft(bytes, { datasetKind: 'MONTHLY', periodLabel, taxpayerId: OWN, fileName: saftFileName(OWN, periodLabel) });
/** The generated files under tests/fixtures are written only when a person asks for them. */
const keep = (name: string, bytes: Uint8Array) => { if (process.env.WRITE_SAFT_FIXTURES) writeFileSync(`tests/fixtures/erp-saft/generated/${name}`, bytes); };

describe('a month of a small company', () => {
    it('becomes one valid file whose counts and totals are what was posted', async () => {
        expect(blockersOf(packet)).toEqual([]);
        const bytes = await s.fileOf(packet.id);
        keep('monthly_2026_02.xml', bytes);
        const v = check(bytes, '2026-02');
        expect({ status: v.status, errors: v.findings.filter((x) => x.severity !== 'WARNING') }).toEqual({ status: 'VALID', errors: [] });
        // Two sales, their credit note and the protocol for the foreign service; two bills; one receipt and one payment, and never the own transfer.
        expect(v.counts).toMatchObject({ customers: 2, suppliers: 2, transactions: 8, transactionLines: 19, salesInvoices: 4, purchaseInvoices: 2, payments: 2, paymentLines: 2 });
        expect(v.totals).toMatchObject({
            ledgerDebit: '392000', ledgerCredit: '392000', salesDebit: '160000', salesCredit: '10000', purchasesDebit: '70000', purchasesCredit: '0', paymentsDebit: '70000', paymentsCredit: '60000',
        });
    });

    it('ties every section to the closed books', () => {
        const ties = contentOf(packet).ties;
        expect(ties.filter((x) => x.file !== x.books)).toEqual([]);
        expect(ties).toEqual(expect.arrayContaining([
            // 1000 + 200 + 400 - 120 invoiced, 700 received; 500 + 100 + 200 owed, 600 paid.
            { code: 'RECEIVABLE_CLOSING', file: '78000', books: '78000' }, { code: 'PAYABLE_CLOSING', file: '-20000', books: '-20000' },
            { code: 'OPENING_BALANCE', file: '500000', books: '500000' }, { code: 'SALES_COUNT', file: '3', books: '3' }, { code: 'SALES_NET', file: '130000', books: '130000' },
            { code: 'PURCHASES_COUNT', file: '2', books: '2' }, { code: 'PURCHASES_NET', file: '70000', books: '70000' },
            { code: 'SALES_VAT', file: '22000', books: '22000' }, { code: 'PURCHASES_VAT', file: '14000', books: '14000' },
        ]));
    });

    it('keeps names and contact details out of what is stored readable', () => {
        const readable = JSON.stringify([packet.content, packet.findings]);
        for (const name of ['Клиент', 'Доставчик', 'Muster', 'Фамилия', 'office@example.test', '200000803']) expect(readable).not.toContain(name);
    });

    it('gives the same bytes again from the same books', async () => {
        const first = await s.fileOf(packet.id);
        const clerk = await s.t.as('clerk');
        await withdrawErpFilingPacket(clerk, packet.id, { expectedVersion: packet.version, code: 'PREPARED_IN_ERROR' });
        const again = await s.f.draft(book.bookId, 'SAF_T', '2026-02');
        expect(again.id).not.toBe(packet.id);
        expect(contentOf(again).createdOn).toBe(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia' }).format(again.createdAt));
        expect(contentOf(again).createdOn).toBe(contentOf(packet).createdOn);
        expect((await s.fileOf(again.id)).equals(first)).toBe(true);
        packet = again;
    });

    it('is held back from the tax office until the check is confirmed', async () => {
        const seen = await getErpFilingPacket(await s.t.as('clerk'), packet.id);
        expect(seen.handoffStopped).toBe('ERP_SAFT_VALIDATOR_UNVERIFIED');
    });

    it('is not written when one figure of the books differs from its own section, and says by how much', async () => {
        const move = (by: number) => tamper((tx) => tx.$executeRaw`UPDATE "ErpSalesDocument" SET "netMinor" = "netMinor" + ${by}, "vatMinor" = "vatMinor" - ${by} WHERE "id" = ${invoiceId}`);
        await withdrawErpFilingPacket(await s.t.as('clerk'), packet.id, { expectedVersion: packet.version, code: 'PREPARED_IN_ERROR' });
        await move(1);
        const held = await s.f.draft(book.bookId, 'SAF_T', '2026-02');
        await move(-1);
        expect(held.findings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'SALES_NET_DIFFERS', severity: 'BLOCKER', values: { file: '130000', books: '130001' } })]));
        expect({ written: contentOf(held).fileWritten, files: held.files }).toEqual({ written: false, files: [] });
    });
});

describe('a month in which nothing happened', () => {
    it('still becomes a valid file, carrying the balances of the month before', async () => {
        await s.closeMonth(book, '2026-03');
        const empty = await s.f.draft(book.bookId, 'SAF_T', '2026-03');
        expect(blockersOf(empty)).toEqual([]);
        const bytes = await s.fileOf(empty.id);
        keep('monthly_empty_2026_03.xml', bytes);
        const v = check(bytes, '2026-03');
        expect(v.status).toBe('VALID');
        expect(v.totals).toMatchObject({ ledgerDebit: '0', ledgerCredit: '0', salesDebit: '0', purchasesDebit: '0', paymentsDebit: '0' });
        expect(contentOf(empty).ties).toEqual(expect.arrayContaining([
            { code: 'RECEIVABLE_OPENING', file: '78000', books: '78000' }, { code: 'RECEIVABLE_CLOSING', file: '78000', books: '78000' }, { code: 'LEDGER_COUNT', file: '0', books: '0' },
        ]));
    });
});

describe('a month closed without a close run, because nothing was posted in it', () => {
    const plainClose = async (at: AssetBook, periodCode: string) => {
        await s.t.approved(at, 'VAT_RETURN', periodCode);
        const p = await prisma.erpFiscalPeriod.findFirstOrThrow({ where: { bookId: at.bookId, periodCode } });
        await closeErpFiscalPeriod(await s.t.as('controller'), p.id, { expectedVersion: p.version });
        expect(await prisma.erpCloseRun.count({ where: { bookId: at.bookId, periodCode } })).toBe(0);
    };
    const tieOf = (p: { content: unknown }, code: string) => contentOf(p).ties.find((x) => x.code === code);

    it('has its file too: empty before the first entry, and carrying the last locked month after it', async () => {
        const quiet = await s.openBook('SM3', '200000857', months(2026, 3));
        await s.describeCompany(quiet);
        await plainClose(quiet, '2026-01');
        await s.post(quiet, '2026-02-03', [{ accountCode: '499', side: 'DEBIT', amount: '50.00' }, { accountCode: '101', side: 'CREDIT', amount: '50.00' }]);
        await s.mapCodes(quiet);
        await s.closeMonth(quiet, '2026-02');
        await plainClose(quiet, '2026-03');

        const [first, last] = [await s.f.draft(quiet.bookId, 'SAF_T', '2026-01'), await s.f.draft(quiet.bookId, 'SAF_T', '2026-03')];
        expect([blockersOf(first), blockersOf(last)]).toEqual([[], []]);
        expect(tieOf(first, 'CLOSING_BALANCE')).toEqual({ code: 'CLOSING_BALANCE', file: '0', books: '0' });
        expect(tieOf(last, 'CLOSING_BALANCE')).toEqual({ code: 'CLOSING_BALANCE', file: '5000', books: '5000' });
    });
});

describe('what stops a file', () => {
    let other: AssetBook;
    const months2 = months(2026, 2);
    beforeAll(async () => {
        other = await s.openBook('SM2', '200000842', months2);
        await s.post(other, '2026-01-05', [{ accountCode: '503', side: 'DEBIT', amount: '900.00' }, { accountCode: '101', side: 'CREDIT', amount: '900.00' }]);
    });

    it('names what is missing while the month still runs', async () => {
        const r = await getErpSaftReadiness(await s.t.as('reader'), { bookId: other.bookId, periodLabel: '2026-01' });
        expect(r).toMatchObject({ ready: false, complete: true, datasetKind: 'MONTHLY' });
        expect(r.gaps.map((g) => g.code)).toEqual(expect.arrayContaining(['PERIOD_NOT_LOCKED', 'PROFILE_MISSING', 'ACCOUNT_UNMAPPED']));
        expect(r.gaps.find((g) => g.code === 'ACCOUNT_UNMAPPED')?.subjects).toEqual(expect.arrayContaining(['101', '503']));
    });

    it('refuses an open month', async () => {
        await s.describeCompany(other);
        await s.mapCodes(other, ['101']);
        expect(await reasonOf(s.f.draft(other.bookId, 'SAF_T', '2026-01'))).toBe('ERP_SAFT_PERIOD_NOT_LOCKED');
    });

    it('writes no file while an account has no code of the tax office', async () => {
        await s.closeMonth(other, '2026-01');
        // Frozen is not locked: its figures may still be taken again.
        const { id, closeStatus, lockedByUserId, lockedAt, lockedPeriodVersion } = await prisma.erpCloseRun.findFirstOrThrow({ where: { bookId: other.bookId, periodCode: '2026-01' } });
        const run = (data: Prisma.ErpCloseRunUncheckedUpdateInput) => tamper((tx) => tx.erpCloseRun.update({ where: { id }, data }));
        await run({ closeStatus: 'PROVISIONAL', lockedByUserId: null, lockedAt: null, lockedPeriodVersion: null });
        expect(await reasonOf(s.f.draft(other.bookId, 'SAF_T', '2026-01'))).toBe('ERP_SAFT_PERIOD_NOT_LOCKED');
        await run({ closeStatus, lockedByUserId, lockedAt, lockedPeriodVersion });
        const held = await s.f.draft(other.bookId, 'SAF_T', '2026-01');
        expect(held.packetStatus).toBe('DRAFT');
        expect(held.findings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'ACCOUNT_UNMAPPED', severity: 'BLOCKER', subject: '101' })]));
        expect(contentOf(held).fileWritten).toBe(false);
        expect(held.files).toEqual([]);
        const r = await getErpSaftReadiness(await s.t.as('reader'), { bookId: other.bookId, periodLabel: '2026-01' });
        expect(r.gaps).toEqual([{ code: 'ACCOUNT_UNMAPPED', count: 1, subjects: ['101'] }]);
        await withdrawErpFilingPacket(await s.t.as('clerk'), held.id, { expectedVersion: held.version, code: 'PREPARED_IN_ERROR' });
    });

    it('stops a build whose sources changed under it', async () => {
        await s.mapCodes(other);
        expect(await getErpSaftReadiness(await s.t.as('reader'), { bookId: other.bookId, periodLabel: '2026-01' })).toMatchObject({ ready: true, gaps: [] });
        const clerk = await s.t.as('clerk');
        const started = await prepareErpFilingPacket(clerk, { bookId: other.bookId, service: 'SAF_T', periodLabel: '2026-01', commandId: s.t.cmd() });
        expect(started.packetStatus).toBe('BUILDING');
        await saveErpSaftProfile(clerk, { bookId: other.bookId, expectedRevision: 1, profile: saftProfile({ groupPosition: 1, companyName: 'Ново име ЕООД' }) });
        expect(await reasonOf(continueErpFilingPacket(clerk, started.id, { expectedVersion: started.version }))).toBe('ERP_FILING_SOURCE_CHANGED');
    });

    it('prepares nothing for a company outside the duty, and no stock file without a stock record', async () => {
        const asked = '2026-07-01..2026-07-15';
        await s.f.approveRules(other.bookId, 'SAF_T', asked);
        expect(await reasonOf(s.f.draft(other.bookId, 'SAF_T', asked))).toBe('ERP_SAFT_STOCK_SOURCE_MISSING');
        await s.f.approveScope(other.bookId, 'SAF_T', 'OUT_OF_SCOPE');
        expect(await reasonOf(s.f.draft(other.bookId, 'SAF_T', '2026-02'))).toBe('ERP_FILING_OUT_OF_SCOPE');
    });
});
