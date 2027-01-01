/**
 * Six planned mistakes, two suspected blind spots and one ordinary year
 * against ERP's own checks (docs/reasoning/ROADMAP.md, F4 slice 1), on the real
 * database and through the product's usecases. Each test names the check that
 * says it, by its code. A test whose name begins with NOT CAUGHT records what no
 * check says today, and one that begins with FALSE ALARM an objection to work
 * that is right. Both pass because the gap is there, and are meant to fail on
 * the day it is closed. The payroll half is in
 * erp-cross-document-payroll.test.ts.
 *
 * Synthetic companies and numbers only, and nothing leaves: the two switches
 * that keep a SAF-T file here are opened by this file to reach what comes after
 * them.
 */
const stand = { dispatch: true, validator: 'VERIFIED' };
jest.mock('@/lib/erp/filing/brake', () => Object.defineProperties({ ...jest.requireActual('@/lib/erp/filing/brake') }, {
    ERP_FILING_DISPATCH_ACTIVE: { enumerable: true, get: () => stand.dispatch },
    SAFT_VALIDATOR_STATUS: { enumerable: true, get: () => stand.validator },
}));
jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { ...actual, scanBuffer: async () => ({ status: 'CLEAN', engine: 'test', durationMs: 1 }) };
});

import { randomUUID } from 'crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { closeCommand } from '../helpers/erp-close';
import { reasonOf } from '../helpers/erp-ledger-fixture';
import { saftProfile } from '../helpers/erp-saft-files';
import { months, saftWorld } from '../helpers/erp-saft-world';
import type { AssetBook } from '../helpers/erp-assets-fixture';
import { closeErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { readCloseReadingsInTx } from '@/app-layer/usecases/erp/close/items';
import { freezeErpCloseRun, lockErpCloseRun } from '@/app-layer/usecases/erp/close/lock';
import { decideErpPeriodReopening, requestErpPeriodReopening } from '@/app-layer/usecases/erp/close/reopenings';
import { getErpCloseRun, signErpCloseItem, startErpCloseRun } from '@/app-layer/usecases/erp/close/runs';
import { activateNapAuthority, createErpFiling, handOffErpFiling, recordErpFilingOutcome, requestNapAuthority } from '@/app-layer/usecases/erp/filings';
import { postErpSupplierBill } from '@/app-layer/usecases/erp/document-posting';
import { updateErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { recordErpFilingDecision, recordErpFilingReceipt } from '@/app-layer/usecases/erp/filing/attempt-outcomes';
import { handOffErpFilingAttempt, prepareErpFilingAttempt } from '@/app-layer/usecases/erp/filing/attempts';
import { filingPacketIsCurrentInTx, getErpFilingPacket, readFilingPacketInTx, withdrawErpFilingPacket } from '@/app-layer/usecases/erp/filing/packets';
import { getErpFilingCalendar } from '@/app-layer/usecases/erp/filing/register';
import { postErpSourceEvent } from '@/app-layer/usecases/erp/journals';
import { voidErpSalesDocument } from '@/app-layer/usecases/erp/sales-documents';
import { frozenPackagesInTx } from '@/app-layer/usecases/erp/tax-support';
import { updateErpCustomer } from '@/app-layer/usecases/erp/master-records';
import { saveErpSaftProfile } from '@/app-layer/usecases/erp/saft/profile';
import { decideErpTaxEntry } from '@/app-layer/usecases/erp/tax-entries';
import { recordErpTaxProcessingDecision, recordErpTaxReceipt } from '@/app-layer/usecases/erp/tax-filings';
import { getErpTaxPackage, submitErpTaxPackage } from '@/app-layer/usecases/erp/tax-packages';
import { listErpTaxSources } from '@/app-layer/usecases/erp/tax-sources';
import { runInTenantContext } from '@/lib/db-context';
import type { CloseSourceReading } from '@/lib/erp/close/contract';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(600_000);
const s = saftWorld(prisma, 'erpcross');
const { t, f } = s;
const DAY = 86_400_000;
const dayFromNow = (offset: number) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);
const SHA = 'd'.repeat(64);
type Moved = { id: string; version: number };
type Service = 'VAT_RETURN' | 'VIES_RETURN';

let buyer = '';
let seller = '';
beforeAll(async () => {
    await s.w.setUp();
    buyer = await t.customer('Клиент ООД', 'BG', '200000803');
    seller = await t.supplier('Доставчик ЕООД', 'BG', '200000810');
});
afterAll(async () => {
    await s.tearDown();
    await prisma.$disconnect();
});

// ─── What a person reads ──────────────────────────────────────────────────

/** The sources of one month's close as they read now. */
async function closeOf(book: AssetBook, periodCode: string): Promise<CloseSourceReading[]> {
    const ctx = await t.as('owner');
    const { byCode } = await runInTenantContext(ctx, (db) => readCloseReadingsInTx(db, ctx.tenantId, book.bookId, periodCode));
    return [...byCode.values()] as CloseSourceReading[];
}
const vatOf = async (book: AssetBook, periodCode: string) => (await closeOf(book, periodCode)).find((r) => r.code === 'VAT') as CloseSourceReading;
/** Everything the month's close says is wrong: its blockers, and each figure that differs with by how much. */
const complaintsOf = (rows: readonly CloseSourceReading[]) => rows.filter((r) => r.applies).flatMap((r) => [
    ...r.blockers.map((b) => b.code), ...r.figures.filter((x) => x.differenceMinor !== '0').map((x) => `${r.code}.${x.figure} ${x.differenceMinor}`),
]);
const calendarOf = async (book: AssetBook, periodLabel: string, service: string) =>
    (await getErpFilingCalendar(await t.as('owner'), { bookId: book.bookId, year: 2026 })).rows.find((r) => r.service === service && r.periodLabel === periodLabel);
/** Whether the product's own comparison, which it does not make for an answered file, still finds the file the same. */
async function stillGives(packetId: string): Promise<boolean> {
    const ctx = await t.as('owner');
    return runInTenantContext(ctx, async (db) => filingPacketIsCurrentInTx(db, ctx, await readFilingPacketInTx(db, ctx, packetId)));
}
const shownCurrent = async (packetId: string) => (await getErpFilingPacket(await t.as('reader'), packetId)).current;
/** Whether a filed return still names exactly the entries its month holds: what the close asks of one month. */
async function returnNamesItsMonth(packageId: string): Promise<boolean> {
    const p = await prisma.erpTaxPackage.findUniqueOrThrow({ where: { id: packageId } });
    const now = await prisma.erpTaxEntry.findMany({ where: { bookId: p.bookId, periodCode: p.periodCode, entryStatus: 'INCLUDED' }, select: { id: true } });
    return [...p.entryIds].sort().join() === now.map((e) => e.id).sort().join();
}

// ─── What people do ───────────────────────────────────────────────────────

async function authorityFor(book: AssetBook, services: string[]): Promise<{ id: string }> {
    const { authority, activationCode } = await requestNapAuthority(await t.as('owner'), {
        taxpayerId: book.taxpayerId, representativeRef: 'REP-1', services, secretRef: 'vault://synthetic/nap', delegationEvidenceRef: 'DEL-1', validFrom: dayFromNow(-1), validTo: dayFromNow(30),
    } as Parameters<typeof requestNapAuthority>[1]);
    return activateNapAuthority(await t.as('controller'), authority.id, { activationCode, expectedVersion: 1 });
}

let receipts = 0;
const receiveTax = async (p: Moved, incomingNumber = `2200-T${++receipts}`, now = new Date()) => recordErpTaxReceipt(await t.as('owner'), p.id, {
    expectedVersion: p.version, incomingNumber, receivedAt: now.toISOString(), acquisition: 'PORTAL', commandId: t.cmd(),
}, now);
const answerTax = async (p: Moved, outcome: 'ACCEPTED' | 'REJECTED', now = new Date()) => recordErpTaxProcessingDecision(await t.as('owner'), p.id, {
    expectedVersion: p.version, outcome, decidedAt: now.toISOString(), acquisition: 'PORTAL', commandId: t.cmd(), ...(outcome === 'REJECTED' ? { rejectionCodes: ['BOX_MISMATCH'] } : {}),
}, now);
/** An approved return filed in the portal and accepted. */
async function acceptTax(book: AssetBook, service: Service, periodCode: string, approved: Moved, now?: Date) {
    const has = await prisma.erpFilingObligation.findFirst({ where: { bookId: book.bookId, service, periodLabel: periodCode } });
    if (!has) await t.handOff(book, service, periodCode, `${periodCode.slice(0, 5)}12-14`, now);
    return answerTax(await receiveTax(approved, undefined, now), 'ACCEPTED', now);
}

const attempt = async (packetId: string, authorityId: string) => {
    const owner = await t.as('owner');
    return prepareErpFilingAttempt(owner, { packetId, authorityId, ownerUserId: owner.userId as string, commandId: t.cmd() });
};
const handOffFile = async (a: Moved, now?: Date) => handOffErpFilingAttempt(await t.as('owner'), a.id, { expectedVersion: a.version, commandId: t.cmd() }, now);
const receiveFile = async (a: Moved, incomingNumber = `2200-S${++receipts}`) => recordErpFilingReceipt(await t.as('owner'), a.id, {
    expectedVersion: a.version, incomingNumber, receivedAt: new Date().toISOString(), acquisition: 'PORTAL', noticeSha256: SHA, commandId: t.cmd(),
});
const answerFile = async (a: Moved, outcome: 'ACCEPTED' | 'REJECTED') => recordErpFilingDecision(await t.as('owner'), a.id, {
    expectedVersion: a.version, outcome, decidedAt: new Date().toISOString(), acquisition: 'PORTAL', noticeSha256: SHA, commandId: t.cmd(), ...(outcome === 'REJECTED' ? { rejectionCodes: ['HEADER-07'] } : {}),
});
const acceptFile = async (packetId: string, authorityId: string) => answerFile(await receiveFile(await handOffFile(await attempt(packetId, authorityId))), 'ACCEPTED');

/** Two people open the latest closed month again. */
async function reopen(book: AssetBook, periodCode: string, requestCode: 'LATE_DOCUMENT' | 'ERROR_CORRECTION') {
    const period = await prisma.erpFiscalPeriod.findFirstOrThrow({ where: { bookId: book.bookId, periodCode } });
    const asked = await requestErpPeriodReopening(await t.as('owner'), { bookId: book.bookId, periodCode, periodVersion: period.version, requestCode, evidenceReference: 'NOTE-1', commandId: closeCommand() });
    return decideErpPeriodReopening(await t.as('controller'), book.bookId, asked.id, { decision: 'APPROVE', expectedVersion: 1 });
}
const closeAgain = async (book: AssetBook, periodCode: string) => (await s.close.companyOf(book.bookId)).closeMonth(periodCode);

/** A cent put on the VAT account through the ledger's own service, naming no document. */
const centOnVat = async (book: AssetBook, day: string, side: 'DEBIT' | 'CREDIT') => {
    const eventId = `cent-${randomUUID()}`;
    return postErpSourceEvent(await t.as('owner'), book.bookId, {
        eventId, sourceSystem: 'TEST', documentType: 'ENTRY', sourceId: eventId, revision: 1, effectType: 'POST', entryDate: day, subledger: 'VAT',
        lines: [{ accountCode: '4532', side, amount: '0.01' }, { accountCode: '602', side: side === 'DEBIT' ? 'CREDIT' : 'DEBIT', amount: '0.01' }],
    });
};
/** Change a stored row the database itself never lets change: no usecase can make this mistake. */
const tamper = (act: (tx: Prisma.TransactionClient) => Promise<unknown>) => prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
    await act(tx);
});
/** A supply ERP holds no document for, typed by a person. */
const typedSale = (book: AssetBook, day: string, documentNumber: string, line: { taxCode: string; baseMinor: number; vatMinor: number }, counterparty: { legalName: string; countryCode: string; vatNumber: string }, documentCode: '01' | '03' = '01') =>
    t.classify(book, 'MANUAL', '', '', {
        sourceId: undefined, lines: undefined, subject: 'Синтетична доставка', supportRef: `Memo ${documentNumber}`, evidenceCodes: line.taxCode.startsWith('OUT_EU') ? ['CONTRACT'] : [],
        manual: { register: 'SALES', documentCode, documentNumber, documentDay: day, taxPointDay: day, counterparty, lines: [{ ...line, deduction: null }] },
    });
const asLate = async (held: Moved, correctionBasis: 'DISCOVERY_PERIOD' | 'WRITTEN_NOTICE' | 'REPLACE_BEFORE_DEADLINE', periodCode?: string, now?: Date) =>
    decideErpTaxEntry(await t.as('controller'), held.id, { expectedVersion: held.version, outcome: 'ACCEPT', correctionBasis, periodCode }, now);
const BULGARIAN = { legalName: 'Партньор ООД', countryCode: 'BG', vatNumber: 'BG123456789' };
const GERMAN = { legalName: 'Buyer GmbH', countryCode: 'DE', vatNumber: 'DE123456788' };

/** A company with money and everything a SAF-T file says of it. */
async function company(code: string, taxpayerId: string, periods: string[]) {
    const made = await s.openBook(code, taxpayerId, periods);
    await s.post(made, `${periods[0]}-02`, [{ accountCode: '503', side: 'DEBIT', amount: '5000.00' }, { accountCode: '101', side: 'CREDIT', amount: '5000.00' }]);
    await s.describeCompany(made);
    return made;
}

// ─── The six planned mistakes ─────────────────────────────────────────────

let book: AssetBook;
let sale: { id: string };
/** February as it was filed. */
const february = { vat: '', saft: '', number: '' };

describe('the planned mistakes, one company from February to March', () => {
    beforeAll(async () => {
        book = await company('CD1', '999999995', ['2026-02', '2026-03', '2026-04']);
        sale = await t.invoice(book, buyer, '2026-02-10', 100_000);
        await t.classify(book, 'SALES_DOCUMENT', sale.id, 'OUT_DOM_20');
        await t.classify(book, 'SUPPLIER_BILL', (await t.bill(book, seller, '0000000101', '2026-02-15', 40_000)).id, 'IN_DOM_20');
        await s.describeParties(book);
        await s.mapCodes(book);
    });

    it('a cent on the VAT account that no document explains stops the return until a person signs it', async () => {
        await centOnVat(book, '2026-02-20', 'CREDIT');
        const draft = await t.generate(book, 'VAT_RETURN', '2026-02');
        expect(draft.bridge.needsSignoff).toEqual(['LEDGER_ONLY']);
        expect(draft.bridge.groups.find((g) => g.code === 'LEDGER_ONLY')).toMatchObject({ ledgerMinor: 1, returnMinor: 0, differenceMinor: -1 });
        expect(await reasonOf(submitErpTaxPackage(await t.as('clerk'), draft.id, { expectedVersion: draft.version }))).toBe('ERP_TAX_DIFFERENCE_UNSIGNED');
        await centOnVat(book, '2026-02-20', 'DEBIT');
        // The draft was made before the cent was taken back, so it is not the one that goes on.
        expect(await reasonOf(submitErpTaxPackage(await t.as('clerk'), draft.id, { expectedVersion: draft.version }))).toBe('ERP_TAX_PACKAGE_SOURCE_CHANGED');
    });

    it('a cent posted after the return was approved, or missing from the open items, holds the month', async () => {
        const approved = await t.approved(book, 'VAT_RETURN', '2026-02');
        expect(complaintsOf(await closeOf(book, '2026-02'))).toEqual([]);
        await centOnVat(book, '2026-02-21', 'CREDIT');
        expect(complaintsOf(await closeOf(book, '2026-02'))).toEqual(['VAT.VAT_MOVEMENT -1']);
        await centOnVat(book, '2026-02-21', 'DEBIT');

        // Written past the database's own guard: no usecase leaves an open item a cent short.
        const move = (by: number) => tamper((tx) => tx.$executeRaw`UPDATE "ErpOpenItem" SET "signedMinor" = "signedMinor" + ${by} WHERE "tenantId" = ${s.w.T1} AND "bookId" = ${book.bookId} AND "customerId" = ${buyer}`);
        await move(-1);
        expect(complaintsOf(await closeOf(book, '2026-02'))).toEqual(['RECEIVABLES.ACCOUNT_BALANCE 1']);
        await move(1);
        expect(complaintsOf(await closeOf(book, '2026-02'))).toEqual([]);

        const accepted = await acceptTax(book, 'VAT_RETURN', '2026-02', approved);
        Object.assign(february, { vat: accepted.id, number: accepted.incomingNumber });
    });

    it('a credit note that arrives after its month was filed holds that month, the next return and the next close', async () => {
        await t.classify(book, 'SALES_DOCUMENT', (await t.invoice(book, buyer, '2026-03-03', 50_000)).id, 'OUT_DOM_20');
        const note = await t.creditNote(sale.id, '2026-02-27', 10_000);
        for (const month of ['2026-02', '2026-03']) expect(complaintsOf(await closeOf(book, month))).toContain('VAT_UNDECIDED');

        const held = await t.classify(book, 'SALES_DOCUMENT', note.id, 'OUT_DOM_20');
        expect(held).toMatchObject({ entryStatus: 'HELD', holdCode: 'PERIOD_FILED', originPeriodCode: '2026-02' });
        const waiting = await t.generate(book, 'VAT_RETURN', '2026-03');
        expect(waiting.findings.filter((x) => x.severity === 'BLOCKER').map((x) => x.code)).toEqual(['UNRESOLVED_SOURCE', 'ENTRY_HELD']);
        for (const month of ['2026-02', '2026-03']) expect(complaintsOf(await closeOf(book, month))).toContain('VAT_UNDECIDED');

        // Reported in March, the month it was found in. February's return stands as filed, and its close agrees.
        await asLate(held, 'DISCOVERY_PERIOD', '2026-03');
        expect(complaintsOf(await closeOf(book, '2026-02'))).toEqual([]);
        await closeAgain(book, '2026-02');
    });

    it('a cent between the books and the SAF-T file writes no file, and says by how much', async () => {
        // Again past the database's guard: an issued invoice never changes.
        const move = (by: number) => tamper((tx) => tx.$executeRaw`UPDATE "ErpSalesDocument" SET "netMinor" = "netMinor" + ${by}, "vatMinor" = "vatMinor" - ${by} WHERE "id" = ${sale.id}`);
        await move(1);
        const held = await f.draft(book.bookId, 'SAF_T', '2026-02');
        await move(-1);
        expect(held.findings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'SALES_NET_DIFFERS', severity: 'BLOCKER', values: { file: '90000', books: '90001' } })]));
        expect(held.files).toEqual([]);
        await withdrawErpFilingPacket(await t.as('clerk'), held.id, { expectedVersion: held.version, code: 'PREPARED_IN_ERROR' });
    });

    it('an acknowledged SAF-T file that is then turned down is owed again, with a day', async () => {
        const rights = await authorityFor(book, ['SAF_T']);
        const first = await f.approved(book.bookId, 'SAF_T', '2026-02');
        const received = await receiveFile(await handOffFile(await attempt(first.id, rights.id)));
        expect(await calendarOf(book, '2026-02', 'SAF_T')).toMatchObject({ settled: false, nextStep: 'RECORD_DECISION', filing: { status: 'HANDED_OFF', filingReference: null } });
        await answerFile(received, 'REJECTED');
        const owed = await calendarOf(book, '2026-02', 'SAF_T');
        expect(owed).toMatchObject({ settled: false, nextStep: 'CORRECT_REJECTION' });
        expect(owed?.correctionDueDay).toMatch(/^\d{4}-\d\d-\d\d$/);

        await saveErpSaftProfile(await t.as('clerk'), { bookId: book.bookId, expectedRevision: 1, profile: saftProfile({ companyName: 'Поправено име ЕООД' }) });
        const second = await f.approved(book.bookId, 'SAF_T', '2026-02', first.id);
        await acceptFile(second.id, rights.id);
        expect(await calendarOf(book, '2026-02', 'SAF_T')).toMatchObject({ settled: true, correctionDueDay: null });
        february.saft = second.id;
    });

    // ─── The first blind spot: filed, and then the books changed ──────────

    it('FALSE ALARM: a late bill claimed straight in the next month keeps a reopened month from closing again', async () => {
        // A bill of February comes in when February is closed. March's close holds it until February opens again.
        const late = await t.bill(book, seller, '0000000102', '2026-02-16', 8_000, 2000, { post: false });
        expect(complaintsOf(await closeOf(book, '2026-03'))).toContain('BILL_NOT_POSTED');
        const effects = (await reopen(book, '2026-02', 'LATE_DOCUMENT')).effects;
        // The accepted VAT return is named as one to correct. The accepted SAF-T file of the same month is not, by any name.
        expect(effects?.packagesToCorrect).toEqual([{ id: february.vat, taxService: 'VAT_RETURN', packageStatus: 'ACCEPTED' }]);
        expect(JSON.stringify(effects)).not.toContain(february.saft);
        expect(Object.keys(effects ?? {}).sort()).toEqual(['packagesInvalidated', 'packagesToCorrect', 'statementsInvalidated', 'statementsToCorrect']);
        await postErpSupplierBill(await t.as('clerk'), late.id, { payableAccount: '401', vatAccount: '4531', expectedVersion: late.version });

        // The tax of a purchase may be claimed in a later month, and the product takes that with no second person.
        const straight = await t.classify(book, 'SUPPLIER_BILL', late.id, 'IN_DOM_20', { periodCode: '2026-03' });
        expect(straight).toMatchObject({ entryStatus: 'INCLUDED', periodCode: '2026-03', originPeriodCode: '2026-02', correctionBasis: null });
        // February's return is right and so are its books. Its close calls the bill's tax a difference, and cannot be locked.
        expect(complaintsOf(await closeOf(book, '2026-02'))).toEqual(['VAT.VAT_MOVEMENT 1600']);

        // The way out: decide it for February, where it is held, and have a second person move it to March.
        await asLate(await t.classify(book, 'SUPPLIER_BILL', late.id, 'IN_DOM_20', { periodCode: '2026-02' }), 'DISCOVERY_PERIOD', '2026-03');
        expect(complaintsOf(await closeOf(book, '2026-02'))).toEqual([]);
        await closeAgain(book, '2026-02');
    });

    it('NOT CAUGHT: the SAF-T file accepted before that bill still reads as right', async () => {
        // The file НАП holds has one purchase and the books have two. The product can tell, and nobody asks it to.
        expect(await stillGives(february.saft)).toBe(false);
        expect(await shownCurrent(february.saft)).toBe(true);
        expect(await calendarOf(book, '2026-02', 'SAF_T')).toMatchObject({ settled: true, overdue: false, nextStep: 'NONE', correctionDueDay: null });
        expect(complaintsOf(await closeOf(book, '2026-03'))).toEqual(['VAT_RETURN_MISSING']);
    });

    it('NOT CAUGHT: a supply decided into a filed and closed month, whose new return nobody prepares', async () => {
        const held = await typedSale(book, '2026-02-25', '0009000001', { taxCode: 'OUT_DOM_20', baseMinor: 10_000, vatMinor: 2_000 }, BULGARIAN);
        // While it waits for the second person, March's close says so.
        expect(complaintsOf(await closeOf(book, '2026-03'))).toContain('VAT_UNDECIDED');
        await asLate(held, 'WRITTEN_NOTICE');

        // From here the return НАП accepted is €20.00 of tax short of the month. No page a person reads on the way says it.
        expect(await returnNamesItsMonth(february.vat)).toBe(false);
        expect((await listErpTaxSources(await t.as('controller'), { bookId: book.bookId, periodCode: '2026-02' })).counts).toMatchObject({ unresolved: 0, held: 0, blocked: 0 });
        expect((await getErpTaxPackage(await t.as('controller'), february.vat)).current).toBe(true);
        expect(await calendarOf(book, '2026-02', 'VAT_RETURN')).toMatchObject({ settled: true, overdue: false, nextStep: 'NONE' });
        expect(complaintsOf(await closeOf(book, '2026-03'))).toEqual(['VAT_RETURN_MISSING']);
        // The close of February would say it if it were read again. A locked month shows what it was locked with.
        expect((await vatOf(book, '2026-02')).blockers.map((b) => b.code)).toEqual(['VAT_RETURN_OUTDATED']);
        const locked = await prisma.erpCloseRun.findFirstOrThrow({ where: { bookId: book.bookId, periodCode: '2026-02', closeStatus: 'LOCKED' } });
        const shown = (await getErpCloseRun(await t.as('owner'), book.bookId, locked.id)).items.find((i) => i.itemCode === 'VAT');
        expect(shown).toMatchObject({ itemStatus: 'SIGNED', current: true });
        // Somebody who prepares February's SAF-T file again is stopped by it. Nothing asks for that file: the one accepted stands.
        const file = await f.draft(book.bookId, 'SAF_T', '2026-02', february.saft);
        expect(file.findings.filter((x) => x.severity === 'BLOCKER').map((x) => x.code)).toContain('VAT_RETURN_SALES_DIFFERS');
        await withdrawErpFilingPacket(await t.as('clerk'), file.id, { expectedVersion: file.version, code: 'PREPARED_IN_ERROR' });

        // Preparing it is possible, and is what puts it right.
        await answerTax(await receiveTax(await t.approved(book, 'VAT_RETURN', '2026-02')), 'ACCEPTED');
        expect((await vatOf(book, '2026-02')).blockers).toEqual([]);
    });

    // ─── The rest of the planned mistakes, in March ───────────────────────

    let march: Moved;
    let ready: Moved;

    it('a mandate that ran out files neither a VAT return nor a SAF-T file', async () => {
        const later = new Date(Date.now() + 40 * DAY);
        march = await t.approved(book, 'VAT_RETURN', '2026-03');
        const owner = await t.as('owner');
        const forVat = await authorityFor(book, ['VAT_RETURN']);
        const filing = await createErpFiling(owner, { bookId: book.bookId, service: 'VAT_RETURN', periodLabel: '2026-03', deadline: '2026-04-14' });
        expect(await reasonOf(handOffErpFiling(owner, filing.id, { authorityId: forVat.id, expectedVersion: filing.version }, later))).toBe('ERP_NAP_AUTHORITY_EXPIRED');
        expect(await calendarOf(book, '2026-03', 'VAT_RETURN')).toMatchObject({ settled: false, overdue: true, filing: { status: 'OPEN' } });

        await closeAgain(book, '2026-03');
        const rights = await authorityFor(book, ['SAF_T']);
        ready = await attempt((await f.approved(book.bookId, 'SAF_T', '2026-03')).id, rights.id);
        expect(await reasonOf(handOffFile(ready, later))).toBe('ERP_NAP_AUTHORITY_EXPIRED');

        await handOffErpFiling(owner, filing.id, { authorityId: forVat.id, expectedVersion: filing.version });
        ready = await handOffFile(ready);
    });

    it('a number НАП gave one filing is taken by no other, whichever service it was for', async () => {
        expect(await reasonOf(receiveTax(march, february.number))).toBe('ERP_TAX_INCOMING_NUMBER_USED');
        expect(await reasonOf(receiveFile(ready, february.number))).toBe('ERP_TAX_INCOMING_NUMBER_USED');
        await answerFile(await receiveFile(ready), 'ACCEPTED');
        march = await receiveTax(march, '2200-MAR');
    });

    it('an acknowledged VAT return that is then rejected is owed again, in the calendar and in the close', async () => {
        expect(await calendarOf(book, '2026-03', 'VAT_RETURN')).toMatchObject({ settled: false, filing: { status: 'HANDED_OFF', filingReference: null } });
        await answerTax(march, 'REJECTED');
        // March is closed, so the calendar is where a person meets it.
        expect(await calendarOf(book, '2026-03', 'VAT_RETURN')).toMatchObject({ settled: false, overdue: true, nextStep: 'USE_TAX_PACKAGES', taxPackage: { packageStatus: 'REJECTED' } });
        expect((await vatOf(book, '2026-03')).blockers.map((b) => b.code)).toEqual(['VAT_RETURN_REJECTED']);
        await answerTax(await receiveTax(await t.approved(book, 'VAT_RETURN', '2026-03')), 'ACCEPTED');
        expect(await calendarOf(book, '2026-03', 'VAT_RETURN')).toMatchObject({ settled: true });
    });
});

describe('a month that is filed and not closed yet', () => {
    it('FALSE ALARM: takes a late bill claimed straight in the next month, and can then not be closed', async () => {
        const open = await company('CD3', '200000857', ['2026-02', '2026-03']);
        await t.classify(open, 'SALES_DOCUMENT', (await t.invoice(open, buyer, '2026-02-10', 60_000)).id, 'OUT_DOM_20');
        await acceptTax(open, 'VAT_RETURN', '2026-02', await t.approved(open, 'VAT_RETURN', '2026-02'));
        expect(complaintsOf(await closeOf(open, '2026-02'))).toEqual([]);

        // Nobody reopened anything. The bill comes between the return and the close, which is when most late bills come.
        const late = await t.bill(open, seller, '0000000201', '2026-02-24', 8_000);
        expect(await t.classify(open, 'SUPPLIER_BILL', late.id, 'IN_DOM_20', { periodCode: '2026-03' })).toMatchObject({ entryStatus: 'INCLUDED', periodCode: '2026-03', correctionBasis: null });
        expect(complaintsOf(await closeOf(open, '2026-02'))).toEqual(['VAT.VAT_MOVEMENT 1600']);
        const people = await s.close.companyOf(open.bookId);
        const run = await startErpCloseRun(people.owner, { bookId: open.bookId, periodCode: '2026-02', commandId: closeCommand() });
        const vatLine = async () => (await getErpCloseRun(people.owner, open.bookId, run.id)).items.find((i) => i.itemCode === 'VAT')?.version as number;
        expect(await reasonOf(signErpCloseItem(people.owner, open.bookId, run.id, 'VAT', { expectedVersion: await vatLine() }))).toBe('ERP_CLOSE_SOURCE_UNRESOLVED');

        await asLate(await t.classify(open, 'SUPPLIER_BILL', late.id, 'IN_DOM_20', { periodCode: '2026-02' }), 'DISCOVERY_PERIOD', '2026-03');
        expect(complaintsOf(await closeOf(open, '2026-02'))).toEqual([]);
        await people.signAll(run.id);
        const frozen = await freezeErpCloseRun(people.owner, open.bookId, run.id, { expectedVersion: 1 });
        expect((await lockErpCloseRun(people.controller, open.bookId, run.id, { expectedVersion: frozen.version })).closeStatus).toBe('LOCKED');
    });
});

// ─── The second blind spot: a VIES statement nobody prepared ──────────────

describe('a month with a supply to another member state', () => {
    it('NOT CAUGHT: is closed, and its VAT return accepted, with no word of the VIES statement it owes', async () => {
        await typedSale(book, '2026-04-05', '0009000002', { taxCode: 'OUT_EU_SERVICE', baseMinor: 250_000, vatMinor: 0 }, GERMAN);
        const draft = await t.generate(book, 'VAT_RETURN', '2026-04');
        expect(draft.boxes).toMatchObject({ '17': 250_000 });
        expect(JSON.stringify([draft.findings, draft.bridge])).not.toContain('VIES');
        const accepted = await acceptTax(book, 'VAT_RETURN', '2026-04', await t.approve(draft));
        expect(complaintsOf(await closeOf(book, '2026-04'))).toEqual([]);
        await closeAgain(book, '2026-04');
        expect(await calendarOf(book, '2026-04', 'VAT_RETURN')).toMatchObject({ settled: true });
        expect(await calendarOf(book, '2026-04', 'VIES_RETURN')).toBeUndefined();

        // The return worked it out and stored it, and no read gives it back.
        const stored = await prisma.erpTaxPackage.findUniqueOrThrow({ where: { id: accepted.id }, select: { manifestJson: true } });
        expect(stored.manifestJson).toMatchObject({ vies: { required: true, rows: 1, servicesMinor: 250_000 } });
        expect(accepted).not.toHaveProperty('manifestJson');
        expect(accepted).not.toHaveProperty('vies');
    });

    it('is named once somebody puts the statement in the register, and cannot be waved away there', async () => {
        const owner = await t.as('owner');
        const filing = await createErpFiling(owner, { bookId: book.bookId, service: 'VIES_RETURN', periodLabel: '2026-04', deadline: '2026-05-14' });
        expect(await calendarOf(book, '2026-04', 'VIES_RETURN')).toMatchObject({ settled: false, overdue: true, nextStep: 'USE_TAX_PACKAGES' });
        expect(await reasonOf(recordErpFilingOutcome(owner, filing.id, { outcome: 'NOT_REQUIRED', expectedVersion: filing.version }))).toBe('ERP_FILING_REQUIRED');
        const statement = await t.approved(book, 'VIES_RETURN', '2026-04');
        await handOffErpFiling(owner, filing.id, { authorityId: (await authorityFor(book, ['VIES_RETURN'])).id, expectedVersion: filing.version });
        await answerTax(await receiveTax(statement), 'ACCEPTED');
        expect(await calendarOf(book, '2026-04', 'VIES_RETURN')).toMatchObject({ settled: true });
    });

    it('NOT CAUGHT: a second EU supply added to the month corrects the VAT return, and leaves the filed statement short', async () => {
        const held = await typedSale(book, '2026-04-20', '0009000003', { taxCode: 'OUT_EU_SERVICE', baseMinor: 70_000, vatMinor: 0 }, GERMAN);
        await asLate(held, 'WRITTEN_NOTICE');
        const again = await t.approved(book, 'VAT_RETURN', '2026-04');
        expect(again.boxes).toMatchObject({ '17': 320_000 });
        await answerTax(await receiveTax(again), 'ACCEPTED');

        const statement = await prisma.erpTaxPackage.findFirstOrThrow({ where: { bookId: book.bookId, taxService: 'VIES_RETURN', periodCode: '2026-04' } });
        expect(statement.manifestJson).toMatchObject({ vies: { servicesMinor: 250_000 } });
        expect((await getErpTaxPackage(await t.as('controller'), statement.id)).current).toBe(true);
        expect(await calendarOf(book, '2026-04', 'VIES_RETURN')).toMatchObject({ settled: true, overdue: false, nextStep: 'NONE' });
        expect(complaintsOf(await closeOf(book, '2026-04'))).toEqual([]);
        expect(await reasonOf(t.approved(book, 'VIES_RETURN', '2026-04'))).toBe('resolved');
    });
});

// ─── Twelve months in which nothing is wrong ──────────────────────────────

describe('ordinary months, January to December', () => {
    const YEAR = months(2026, 11);
    const DECEMBER = '2026-12';
    let b: AssetBook;
    let rights: { id: string };
    const alarms: string[] = [];
    const explained: string[] = [];
    const filed = { vat: new Map<string, string>(), saft: new Map<string, string>() };
    const say = (month: string, what: readonly string[]) => { for (const x of what) alarms.push(`${month} ${x}`); };

    /** Prepare the month's return, writing down whatever it objects to. */
    async function returnOf(month: string, now?: Date) {
        const draft = await t.generate(b, 'VAT_RETURN', month);
        say(month, draft.findings.filter((x) => x.severity === 'BLOCKER').map((x) => `VAT_RETURN ${x.code}`));
        for (const group of draft.bridge.needsSignoff) explained.push(`${month} ${group}`);
        return t.approve(draft, now);
    }
    async function fileMonth(month: string, beforeClosing: () => Promise<unknown> = async () => undefined, close: () => Promise<unknown> = () => closeAgain(b, month)) {
        const vat = await acceptTax(b, 'VAT_RETURN', month, await returnOf(month));
        filed.vat.set(month, vat.id);
        await beforeClosing();
        const rows = await closeOf(b, month);
        say(month, complaintsOf(rows).map((x) => `CLOSE ${x}`));
        const empty = (await prisma.erpJournal.count({ where: { bookId: b.bookId, period: { periodCode: month } } })) === 0;
        if (empty) {
            const p = await prisma.erpFiscalPeriod.findFirstOrThrow({ where: { bookId: b.bookId, periodCode: month } });
            await closeErpFiscalPeriod(await t.as('controller'), p.id, { expectedVersion: p.version });
        } else {
            await close();
        }
        const file = await f.approved(b.bookId, 'SAF_T', month);
        say(month, file.findings.filter((x) => x.severity === 'BLOCKER').map((x) => `SAF_T ${x.code}`));
        const answered = await acceptFile(file.id, rights.id);
        expect(answered.status).toBe('ACCEPTED');
        filed.saft.set(month, file.id);
    }

    beforeAll(async () => {
        b = await company('CD2', '200000842', [...YEAR, DECEMBER]);
        rights = await authorityFor(b, ['SAF_T']);
    });

    it('are worked, returned, closed and filed without one objection', async () => {
        const retail = await t.customer('Втори клиент АД', 'BG', '200000835');
        const maker = await t.supplier('Lieferant GmbH', 'DE', '987654328');
        const sold = new Map<string, string>();
        const statementOf = async (month: string) => acceptTax(b, 'VIES_RETURN', month, await t.approved(b, 'VIES_RETURN', month));
        /** A price reduction for this month, written after its return was filed and before it is closed: the next month reports it. */
        const reducedLate = async (month: string, day: string, next: string) =>
            asLate(await t.classify(b, 'SALES_DOCUMENT', (await t.creditNote(sold.get(month) as string, day, 4_000)).id, 'OUT_DOM_20'), 'DISCOVERY_PERIOD', next);
        for (const [i, month] of YEAR.entries()) {
            // September is quiet: nothing is sold, bought or paid.
            if (month !== '2026-09') {
                const invoice = await t.invoice(b, i % 2 ? buyer : retail, i === 0 ? '2026-01-31' : `${month}-05`, 100_000 + i * 1_111);
                sold.set(month, invoice.id);
                await t.classify(b, 'SALES_DOCUMENT', invoice.id, 'OUT_DOM_20');
                await t.classify(b, 'SUPPLIER_BILL', (await t.bill(b, seller, `0000001${String(i).padStart(3, '0')}`, i === 0 ? '2026-01-31' : `${month}-08`, 33_333 + i)).id, 'IN_DOM_20');
                await s.received(b, `${month}-20`, i % 2 ? buyer : retail, '400.00');
                await s.paid(b, `${month}-22`, seller, '150.00');
                // A price reduction inside the month it belongs to.
                if (month === '2026-02') await t.classify(b, 'SALES_DOCUMENT', (await t.creditNote(invoice.id, '2026-02-18', 5_000)).id, 'OUT_DOM_20');
                if (month === '2026-05') await t.classify(b, 'SALES_DOCUMENT', (await t.invoice(b, buyer, '2026-05-12', 20_000, 0)).id, 'OUT_EXEMPT');
                // A June bill whose tax is claimed in July, as the law allows.
                if (month === '2026-06') await t.classify(b, 'SUPPLIER_BILL', (await t.bill(b, seller, '0000002001', '2026-06-29', 12_000)).id, 'IN_DOM_20', { periodCode: '2026-07' });
                // An EU service with its statement prepared.
                if (month === '2026-03') {
                    await typedSale(b, '2026-03-11', '0009100001', { taxCode: 'OUT_EU_SERVICE', baseMinor: 90_000, vatMinor: 0 }, GERMAN);
                    await statementOf(month);
                }
                // March's invoice is reduced in April, and April's EU invoice in May: each belongs to the month of its note.
                // ERP issues no invoice to another country, so the EU documents were written elsewhere and are typed.
                if (month === '2026-04') {
                    await t.classify(b, 'SALES_DOCUMENT', (await t.creditNote(sold.get('2026-03') as string, '2026-04-14', 6_000)).id, 'OUT_DOM_20');
                    await typedSale(b, '2026-04-16', '0009100011', { taxCode: 'OUT_EU_SERVICE', baseMinor: 80_000, vatMinor: 0 }, GERMAN);
                    await statementOf(month);
                }
                if (month === '2026-05') {
                    await typedSale(b, '2026-05-15', '0009100012', { taxCode: 'OUT_EU_SERVICE', baseMinor: -9_000, vatMinor: 0 }, GERMAN, '03');
                    await statementOf(month);
                }
                // Goods from another member state, taxed by the buyer under a protocol of its own.
                if (month === '2026-01') await t.classify(b, 'SUPPLIER_BILL', (await t.bill(b, maker, 'RE-77', '2026-01-31', 50_000, 0)).id, 'IN_EU_GOODS_RC', { protocolDay: '2026-01-31', protocolNumber: '42' });
                // An invoice written twice, and taken back before it was posted. Its number stays in the sales register.
                if (month === '2026-10') {
                    const twice = await t.invoice(b, buyer, '2026-10-06', 10_000, 2000, { post: false });
                    await voidErpSalesDocument(await t.as('clerk'), twice.id, { expectedVersion: twice.version, voidCode: 'DUPLICATE' });
                    await t.classify(b, 'SALES_DOCUMENT', twice.id, 'OUT_VOIDED');
                }
            }
            if (i === 0) { await s.describeParties(b); await s.mapCodes(b); }
            if (month === '2026-02') { await s.describeParties(b); await s.mapCodes(b); }
            await fileMonth(month, month === '2026-07' ? () => reducedLate(month, '2026-07-30', '2026-08') : undefined);
        }
        expect(alarms).toEqual([]);
        // What a person was asked to explain, and each is a real difference: June's books hold the tax that July
        // claims, and July's books hold the reduction that August reports.
        expect(explained).toEqual(['2026-06 TIMING', '2026-07 PRIOR_CORRECTION', '2026-08 PRIOR_CORRECTION']);
    });

    it('leave a calendar with nothing owed, and every filed return naming its own month', async () => {
        const { rows } = await getErpFilingCalendar(await t.as('owner'), { bookId: b.bookId, year: 2026 });
        const due = rows.filter((r) => YEAR.includes(r.periodLabel));
        expect(due.filter((r) => r.service === 'VAT_RETURN')).toHaveLength(11);
        expect(due.filter((r) => r.service === 'SAF_T')).toHaveLength(11);
        expect(due.filter((r) => !r.settled || r.overdue).map((r) => `${r.service} ${r.periodLabel}`)).toEqual([]);
        const changed: string[] = [];
        for (const [month, id] of filed.vat) if (!(await returnNamesItsMonth(id))) changed.push(month);
        expect(changed).toEqual([]);
    });

    it('read a file the same whatever order the database keeps the month\'s return and VIES statement in', async () => {
        const ctx = await t.as('owner');
        const kept = async () => (await prisma.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "ErpTaxPackage" WHERE "bookId" = ${b.bookId} AND "periodCode" = '2026-03' ORDER BY ctid`).map((r) => r.id);
        /** Write the two rows back one after the other. Any receipt or answer moves a row too, but not to a place a test can choose. */
        const rewrite = (ids: readonly string[]) => tamper(async (tx) => {
            await tx.$executeRaw`CREATE TEMP TABLE "moved" ON COMMIT DROP AS SELECT * FROM "ErpTaxPackage" WHERE "id" = ANY(${ids})`;
            await tx.$executeRaw`DELETE FROM "ErpTaxPackage" WHERE "id" = ANY(${ids})`;
            for (const id of ids) await tx.$executeRaw`INSERT INTO "ErpTaxPackage" SELECT * FROM "moved" WHERE "id" = ${id}`;
        });
        const file = filed.saft.get('2026-03') as string;
        const both = await kept();
        expect(both).toHaveLength(2);
        const [orders, read] = [new Set<string>(), new Set<string>()];
        for (const wanted of [both, [...both].reverse()]) {
            // The second row can start a new page before the first one's, so it may take another try.
            for (let turn = 0; turn < 20 && !orders.has(wanted.join()); turn += 1) {
                await rewrite(wanted);
                orders.add((await kept()).join());
                read.add((await runInTenantContext(ctx, (db) => frozenPackagesInTx(db, ctx.tenantId, b.bookId, '2026-03'))).map((r) => r.taxService).join());
                expect(await stillGives(file)).toBe(true);
            }
        }
        expect(orders.size).toBe(2);
        expect([...read]).toEqual(['VAT_RETURN,VIES_RETURN']);
    });

    it('would raise a false alarm if every filed SAF-T file were compared by its source hash', async () => {
        const before = new Map<string, boolean>();
        for (const [month, id] of filed.saft) before.set(month, await stillGives(id));
        const customer = await prisma.erpCustomer.findUniqueOrThrow({ where: { id: buyer } });
        await updateErpCustomer(await t.as('clerk'), customer.id, { legalName: 'Клиент и партньори ООД', expectedVersion: customer.version });
        const after: string[] = [];
        for (const [month, id] of filed.saft) if (!(await stillGives(id))) after.push(month);
        // January's was marked as soon as February brought a party and codes January never used. One new name marks the whole year.
        expect([...before].filter(([, same]) => !same).map(([month]) => month)).toEqual(['2026-01']);
        expect(after).toEqual(YEAR);
        // The product does not make that comparison of an answered file, so nobody sees it today.
        for (const id of filed.saft.values()) expect(await shownCurrent(id)).toBe(true);
    });

    it('take a domestic credit note into a month with a VIES statement, which stays right as it was filed', async () => {
        const march = await prisma.erpSalesDocument.findFirstOrThrow({ where: { bookId: b.bookId, kind: 'INVOICE', issueDay: new Date('2026-03-05') } });
        const statement = await prisma.erpTaxPackage.findFirstOrThrow({ where: { bookId: b.bookId, taxService: 'VIES_RETURN', periodCode: '2026-03' } });
        // The note is typed: March is closed, and this is about what the VAT return and the statement say of each other.
        const held = await typedSale(b, '2026-03-28', '0009100002', { taxCode: 'OUT_DOM_20', baseMinor: 7_000, vatMinor: 1_400 }, BULGARIAN);
        await asLate(held, 'WRITTEN_NOTICE');
        await answerTax(await receiveTax(await t.approved(b, 'VAT_RETURN', '2026-03')), 'ACCEPTED');
        expect(march.status).toBe('ISSUED');

        const seen = await getErpTaxPackage(await t.as('controller'), statement.id);
        expect(seen.current).toBe(true);
        expect(await calendarOf(b, '2026-03', 'VIES_RETURN')).toMatchObject({ settled: true, nextStep: 'NONE' });
        // Comparing the statement by the entries it names would call it wrong. Its one row did not change.
        expect(await returnNamesItsMonth(statement.id)).toBe(false);
    });

    it('reopened and closed again with no change, name nothing new to correct', async () => {
        const effects = (await reopen(b, '2026-11', 'ERROR_CORRECTION')).effects;
        expect(effects?.packagesToCorrect.map((p) => p.taxService)).toEqual(['VAT_RETURN']);
        expect(complaintsOf(await closeOf(b, '2026-11'))).toEqual([]);
        await closeAgain(b, '2026-11');
        expect(await returnNamesItsMonth(filed.vat.get('2026-11') as string)).toBe(true);
        expect(await calendarOf(b, '2026-11', 'VAT_RETURN')).toMatchObject({ settled: true });
    });

    afterEach(() => { jest.useRealTimers(); });
    it('end with December, whose result is transferred, without one objection', async () => {
        await t.classify(b, 'SALES_DOCUMENT', (await t.invoice(b, buyer, '2026-12-07', 140_000)).id, 'OUT_DOM_20');
        await t.classify(b, 'SUPPLIER_BILL', (await t.bill(b, seller, '0000001012', '2026-12-09', 40_000)).id, 'IN_DOM_20');
        // A year is returned, closed and filed after it ends. Only the date moves, and only until that day has come.
        jest.useFakeTimers({
            now: new Date(Math.max(Date.now(), Date.parse('2027-01-01T10:00:00Z'))),
            doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
        });
        for (const [code, statementLine] of [['411', 'BS.B.II.1'], ['4532', 'BS.E.8.3'], ['703', 'PL.1']]) {
            const account = await prisma.erpAccount.findFirstOrThrow({ where: { bookId: b.bookId, code }, select: { id: true, version: true } });
            await updateErpAccount(await t.as('clerk'), account.id, { expectedVersion: account.version, statementLine });
        }
        // Approves December's return, puts the other accounts on their statement lines, moves the result to 123 and closes.
        await s.closeYear(b, '2026');
        const approved = await prisma.erpTaxPackage.findFirstOrThrow({ where: { bookId: b.bookId, taxService: 'VAT_RETURN', periodCode: DECEMBER } });
        await acceptTax(b, 'VAT_RETURN', DECEMBER, approved);
        expect(complaintsOf(await closeOf(b, DECEMBER))).toEqual([]);
        const file = await f.approved(b.bookId, 'SAF_T', DECEMBER);
        expect((await acceptFile(file.id, rights.id)).status).toBe('ACCEPTED');
        for (const service of ['VAT_RETURN', 'SAF_T']) expect(await calendarOf(b, DECEMBER, service)).toMatchObject({ settled: true, overdue: false });
    });
});
