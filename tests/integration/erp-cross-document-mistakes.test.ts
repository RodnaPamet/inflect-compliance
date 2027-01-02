/**
 * Six planned mistakes, two suspected blind spots and one ordinary year
 * against ERP's own checks (docs/reasoning/ROADMAP.md, F4 slice 1), on the real
 * database and through the product's usecases. Each test names the check that
 * says it, by its code. A mistake no check says is recorded here by a test
 * whose name begins with NOT CAUGHT, which passes while the gap is there and is
 * meant to fail on the day it is closed. There is one: a late bill taken back
 * while a later month still claims its tax. The ordinary year holds every check
 * to saying nothing where nothing is wrong. The payroll half is in erp-cross-document-payroll.test.ts.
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
import { proposeErpCloseAdjustment } from '@/app-layer/usecases/erp/close/adjustments';
import { freezeErpCloseRun, lockErpCloseRun } from '@/app-layer/usecases/erp/close/lock';
import { decideErpPeriodReopening, requestErpPeriodReopening } from '@/app-layer/usecases/erp/close/reopenings';
import { getErpCloseRun, startErpCloseRun } from '@/app-layer/usecases/erp/close/runs';
import { activateNapAuthority, createErpFiling, handOffErpFiling, recordErpFilingOutcome, requestNapAuthority } from '@/app-layer/usecases/erp/filings';
import { postErpSupplierBill } from '@/app-layer/usecases/erp/document-posting';
import { updateErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { recordErpFilingDecision, recordErpFilingReceipt } from '@/app-layer/usecases/erp/filing/attempt-outcomes';
import { handOffErpFilingAttempt, prepareErpFilingAttempt } from '@/app-layer/usecases/erp/filing/attempts';
import { filingPacketIsCurrentInTx, getErpFilingPacket, readFilingPacketInTx, withdrawErpFilingPacket } from '@/app-layer/usecases/erp/filing/packets';
import { getErpFilingCalendar } from '@/app-layer/usecases/erp/filing/register';
import { draftErpJournal, postErpSourceEvent, postErpJournal, reverseErpJournal } from '@/app-layer/usecases/erp/journals';
import { voidErpSalesDocument } from '@/app-layer/usecases/erp/sales-documents';
import { frozenPackagesInTx } from '@/app-layer/usecases/erp/tax-support';
import { updateErpCustomer } from '@/app-layer/usecases/erp/master-records';
import { saveErpSaftProfile } from '@/app-layer/usecases/erp/saft/profile';
import { decideErpTaxEntry } from '@/app-layer/usecases/erp/tax-entries';
import { recordErpTaxProcessingDecision, recordErpTaxReceipt } from '@/app-layer/usecases/erp/tax-filings';
import { getErpTaxPackage, submitErpTaxPackage } from '@/app-layer/usecases/erp/tax-packages';
import { recordErpTaxCoefficient } from '@/app-layer/usecases/erp/tax-rules';
import { viesStandingsInTx } from '@/app-layer/usecases/erp/tax-standing';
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
/** What the month's close says somebody should know, and which holds nothing. */
const warningsOf = (rows: readonly CloseSourceReading[]) => rows.flatMap((r) => (r.warnings ?? []).map((w) => w.code));
/** What the close says of the tax of moved bills that no month claims: each bill, the sum of all of them, and how many there are. */
const notClaimedOf = (reading: CloseSourceReading) => (reading.warnings ?? []).filter((w) => w.code === 'VAT_NOT_CLAIMED').map((w) => `${w.ref} ${w.amountMinor ?? 'not known'} of ${w.count}`);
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
        taxpayerId: book.taxpayerId, representativeRef: 'REP-1', services, credentialKind: 'KEP', secretRef: 'vault://synthetic/nap', delegationEvidenceRef: 'DEL-1', validFrom: dayFromNow(-1), validTo: dayFromNow(30),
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
        ...(line.taxCode === 'OUT_EU_SERVICE' ? { numberProofRef: 'VIES 1' } : {}),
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

    it('a late bill claimed straight in the next month lets a reopened month close again', async () => {
        // A bill of February comes in when February is closed. March's close holds it until February opens again.
        const late = await t.bill(book, seller, '0000000102', '2026-02-16', 8_000, 2000, { post: false });
        expect(complaintsOf(await closeOf(book, '2026-03'))).toContain('BILL_NOT_POSTED');
        const effects = (await reopen(book, '2026-02', 'LATE_DOCUMENT')).effects;
        // The accepted VAT return is named as one to correct, and the accepted SAF-T file of the same month as one to check.
        expect(effects?.packagesToCorrect).toEqual([{ id: february.vat, taxService: 'VAT_RETURN', packageStatus: 'ACCEPTED' }]);
        expect(effects?.filesToCheck).toEqual([{ id: february.saft, filingService: 'SAF_T' }]);
        // Open again is not changed yet: nothing has been posted.
        expect(await calendarOf(book, '2026-02', 'SAF_T')).toMatchObject({ settled: true, changedSinceFiled: false, nextStep: 'NONE' });
        await postErpSupplierBill(await t.as('clerk'), late.id, { payableAccount: '401', vatAccount: '4531', expectedVersion: late.version });

        // The tax of a purchase may be claimed in a later month, and the product takes that with no second person.
        const straight = await t.classify(book, 'SUPPLIER_BILL', late.id, 'IN_DOM_20', { periodCode: '2026-03' });
        expect(straight).toMatchObject({ entryStatus: 'INCLUDED', periodCode: '2026-03', originPeriodCode: '2026-02', correctionBasis: null });
        // February's return is right and so are its books: what the bill posted here is March's.
        expect(complaintsOf(await closeOf(book, '2026-02'))).toEqual([]);

        // The longer way says the same: decided for February, where it is held, and moved to March by a second person.
        await asLate(await t.classify(book, 'SUPPLIER_BILL', late.id, 'IN_DOM_20', { periodCode: '2026-02' }), 'DISCOVERY_PERIOD', '2026-03');
        expect(complaintsOf(await closeOf(book, '2026-02'))).toEqual([]);

        // Only the bill is explained. A cent beside it still holds the month.
        await centOnVat(book, '2026-02-22', 'DEBIT');
        expect(complaintsOf(await closeOf(book, '2026-02'))).toEqual(['VAT.VAT_MOVEMENT 1']);
        await centOnVat(book, '2026-02-22', 'CREDIT');
        await closeAgain(book, '2026-02');
    });

    it('says the SAF-T file accepted before that bill is not the month\'s any more, until a corrected one is accepted', async () => {
        // The file НАП holds has one purchase and the books have two.
        expect(await calendarOf(book, '2026-02', 'SAF_T')).toMatchObject({ settled: true, overdue: false, changedSinceFiled: true, nextStep: 'CHECK_CHANGED', correctionDueDay: null });
        const shown = async (id: string) => (await getErpFilingPacket(await t.as('reader'), id)).changedSinceFiled;
        expect(await shown(february.saft)).toBe(true);

        const corrected = await f.approved(book.bookId, 'SAF_T', '2026-02', february.saft);
        expect(await calendarOf(book, '2026-02', 'SAF_T')).toMatchObject({ changedSinceFiled: true });
        await acceptFile(corrected.id, (await authorityFor(book, ['SAF_T'])).id);
        expect(await calendarOf(book, '2026-02', 'SAF_T')).toMatchObject({ settled: true, changedSinceFiled: false, nextStep: 'NONE' });
        // The first file is history once НАП holds a newer one.
        expect([await shown(february.saft), await shown(corrected.id)]).toEqual([false, false]);
        february.saft = corrected.id;
    });

    it('says a filed return no longer holds its closed month\'s documents, until the new one is filed', async () => {
        const held = await typedSale(book, '2026-02-25', '0009000001', { taxCode: 'OUT_DOM_20', baseMinor: 10_000, vatMinor: 2_000 }, BULGARIAN);
        // While it waits for the second person, March's close says so.
        expect(complaintsOf(await closeOf(book, '2026-03'))).toContain('VAT_UNDECIDED');
        await asLate(held, 'WRITTEN_NOTICE');

        // From here the return НАП accepted is €20.00 of tax short of the month. The close of it is locked, so the calendar says it.
        expect(await returnNamesItsMonth(february.vat)).toBe(false);
        expect((await listErpTaxSources(await t.as('controller'), { bookId: book.bookId, periodCode: '2026-02' })).counts).toMatchObject({ unresolved: 0, held: 0, blocked: 0 });
        expect(await calendarOf(book, '2026-02', 'VAT_RETURN')).toMatchObject({ settled: true, overdue: false, changedSinceFiled: true, nextStep: 'CHECK_CHANGED' });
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

        // Preparing the new one is not filing it. Filing it is what puts it right.
        const next = await t.approved(book, 'VAT_RETURN', '2026-02');
        expect(await calendarOf(book, '2026-02', 'VAT_RETURN')).toMatchObject({ changedSinceFiled: true });
        await answerTax(await receiveTax(next), 'ACCEPTED');
        expect(await calendarOf(book, '2026-02', 'VAT_RETURN')).toMatchObject({ settled: true, changedSinceFiled: false, nextStep: 'NONE' });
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
    it('takes a late bill claimed straight in the next month, and is signed and closed', async () => {
        const open = await company('CD3', '200000857', ['2026-02', '2026-03']);
        await t.classify(open, 'SALES_DOCUMENT', (await t.invoice(open, buyer, '2026-02-10', 60_000)).id, 'OUT_DOM_20');
        await acceptTax(open, 'VAT_RETURN', '2026-02', await t.approved(open, 'VAT_RETURN', '2026-02'));
        expect(complaintsOf(await closeOf(open, '2026-02'))).toEqual([]);

        // Nobody reopened anything. The bill comes between the return and the close, which is when most late bills come.
        const late = await t.bill(open, seller, '0000000201', '2026-02-24', 8_000);
        expect(await t.classify(open, 'SUPPLIER_BILL', late.id, 'IN_DOM_20', { periodCode: '2026-03' })).toMatchObject({ entryStatus: 'INCLUDED', periodCode: '2026-03', correctionBasis: null });
        expect(complaintsOf(await closeOf(open, '2026-02'))).toEqual([]);
        // March is where the tax is claimed, so March's return is the one that waits for it.
        expect(complaintsOf(await closeOf(open, '2026-03'))).toEqual(['VAT_RETURN_MISSING']);
        const people = await s.close.companyOf(open.bookId);
        const run = await startErpCloseRun(people.owner, { bookId: open.bookId, periodCode: '2026-02', commandId: closeCommand() });
        await people.signAll(run.id);
        const frozen = await freezeErpCloseRun(people.owner, open.bookId, run.id, { expectedVersion: 1 });
        expect((await lockErpCloseRun(people.controller, open.bookId, run.id, { expectedVersion: frozen.version })).closeStatus).toBe('LOCKED');
    });

    /** A month whose return НАП has, with the bills that were there before it. */
    const filedFebruary = async (code: string, taxpayerId: string, before?: (b: AssetBook) => Promise<unknown>) => {
        const b = await company(code, taxpayerId, ['2026-02', '2026-03']);
        await t.classify(b, 'SALES_DOCUMENT', (await t.invoice(b, buyer, '2026-02-10', 60_000)).id, 'OUT_DOM_20');
        await before?.(b);
        await acceptTax(b, 'VAT_RETURN', '2026-02', await t.approved(b, 'VAT_RETURN', '2026-02'));
        expect(complaintsOf(await closeOf(b, '2026-02'))).toEqual([]);
        return b;
    };
    const claimInMarch = (b: AssetBook, billId: string, deduction: 'FULL' | 'PARTIAL' | 'NONE' = 'FULL') =>
        t.classify(b, 'SUPPLIER_BILL', billId, 'IN_DOM_20', { periodCode: '2026-03', lines: [{ lineNo: 1, taxCode: 'IN_DOM_20', deduction }] });
    /** Left out of every return, as two people decided. */
    const leaveOut = async (b: AssetBook, billId: string) => {
        const held = await t.classify(b, 'SUPPLIER_BILL', billId, '', { decision: 'EXCLUDE', exclusionCode: 'BOOKKEEPING_ONLY', periodCode: '2026-03', supportRef: 'MEMO 1', lines: undefined });
        await decideErpTaxEntry(await t.as('controller'), held.id, { expectedVersion: held.version, outcome: 'ACCEPT' });
    };

    it('takes only what the next month claims of the late bill, and still names the rest of its tax', async () => {
        const b = await filedFebruary('CD4', '200000871');
        const february = async () => complaintsOf(await closeOf(b, '2026-02'));
        const late = await t.bill(b, seller, '0000000301', '2026-02-24', 8_000);
        // €16.00 stands as tax to recover, and nobody recovers it: March's return has nothing to compare it with.
        await claimInMarch(b, late.id, 'NONE');
        expect(await february()).toEqual(['VAT.VAT_MOVEMENT 1600']);
        // Two fifths of it may be claimed, and the rest belongs to the cost.
        await claimInMarch(b, late.id, 'PARTIAL');
        await recordErpTaxCoefficient(await t.as('controller'), { bookId: b.bookId, taxYear: 2026, coefficientBp: 4000, calculationRef: 'Calc 1' });
        expect(await february()).toEqual(['VAT.VAT_MOVEMENT 960']);
        await claimInMarch(b, late.id);
        expect(await february()).toEqual([]);

        // A sale's credit note moved to March by a second person is beside it, and a supplier's, typed for March, posts nothing here.
        const sale = await prisma.erpSalesDocument.findFirstOrThrow({ where: { bookId: b.bookId, kind: 'INVOICE' } });
        await asLate(await t.classify(b, 'SALES_DOCUMENT', (await t.creditNote(sale.id, '2026-02-26', 4_000)).id, 'OUT_DOM_20'), 'DISCOVERY_PERIOD', '2026-03');
        await t.classify(b, 'MANUAL', '', '', {
            sourceId: undefined, lines: undefined, subject: 'Синтетично намаление', supportRef: 'Memo 301', evidenceCodes: [],
            manual: {
                register: 'PURCHASES', documentCode: '03', documentNumber: '0000000302', documentDay: '2026-03-02', taxPointDay: '2026-03-02', counterparty: BULGARIAN,
                lines: [{ taxCode: 'IN_DOM_20', baseMinor: -1_000, vatMinor: -200, deduction: 'FULL' }],
            },
        });
        expect(await february()).toEqual([]);

        // The claim is withdrawn, and the bill is in the books as before.
        await leaveOut(b, late.id);
        expect(await february()).toEqual(['VAT.VAT_MOVEMENT 1600']);
    });

    it('holds the month for a bill taken back out of it with its claim left, until it is entered again in its place', async () => {
        let first = '';
        const b = await filedFebruary('CD5', '200000885', async (book) => {
            first = (await t.bill(book, seller, '0000000401', '2026-02-20', 8_000)).id;
            await claimInMarch(book, first);
        });
        const february = async () => complaintsOf(await closeOf(b, '2026-02'));
        const posted = await prisma.erpJournal.findFirstOrThrow({ where: { bookId: b.bookId, source: { sourceId: first } } });
        const back = await reverseErpJournal(await t.as('clerk'), posted.id, { commandId: t.cmd(), entryDate: '2026-02-25' });
        await postErpJournal(await t.as('controller'), back.id, { expectedVersion: back.version });
        expect(await february()).toEqual(['VAT.VAT_MOVEMENT -1600']);
        // The same when the claim goes too: the return was reconciled with a bill the books no longer have.
        await leaveOut(b, first);
        expect(await february()).toEqual(['VAT.VAT_MOVEMENT -1600']);

        const again = await t.bill(b, seller, '0000000402', '2026-02-20', 8_000);
        await claimInMarch(b, again.id);
        expect(await february()).toEqual([]);
        // The same when a second person moves it.
        await moveOn(b, again.id, 'FULL');
        expect(await february()).toEqual([]);
        await centOnVat(b, '2026-02-26', 'DEBIT');
        expect(await february()).toEqual(['VAT.VAT_MOVEMENT 1']);
    });

    it('a smaller bill moved beside one taken back stands for its own tax and no more', async () => {
        let first = '';
        const b = await filedFebruary('CDB', '200000952', async (book) => {
            first = (await t.bill(book, seller, '0000000451', '2026-02-20', 8_000)).id;
            await claimInMarch(book, first);
        });
        const posted = await prisma.erpJournal.findFirstOrThrow({ where: { bookId: b.bookId, source: { sourceId: first } } });
        const back = await reverseErpJournal(await t.as('clerk'), posted.id, { commandId: t.cmd(), entryDate: '2026-02-25' });
        await postErpJournal(await t.as('controller'), back.id, { expectedVersion: back.version });
        await leaveOut(b, first);
        await moveOn(b, (await t.bill(b, seller, '0000000452', '2026-02-20', 2_000)).id, 'FULL');
        expect(complaintsOf(await closeOf(b, '2026-02'))).toEqual(['VAT.VAT_MOVEMENT -1200']);
    });

    it('a moved bill does not cover another one of the same tax that was taken back and is still in a return', async () => {
        let reported = '';
        const b = await filedFebruary('CDG', '200000980', async (book) => {
            reported = (await t.bill(book, seller, '0000000471', '2026-02-20', 8_000)).id;
            await t.classify(book, 'SUPPLIER_BILL', reported, 'IN_DOM_20');
        });
        const february = async () => complaintsOf(await closeOf(b, '2026-02'));
        const posted = await prisma.erpJournal.findFirstOrThrow({ where: { bookId: b.bookId, source: { sourceId: reported } } });
        const back = await reverseErpJournal(await t.as('clerk'), posted.id, { commandId: t.cmd(), entryDate: '2026-02-25' });
        await postErpJournal(await t.as('controller'), back.id, { expectedVersion: back.version });
        await moveOn(b, (await t.bill(b, seller, '0000000472', '2026-02-20', 8_000)).id, 'FULL');
        expect(await february()).toEqual(['VAT.VAT_MOVEMENT -1600']);
        // Left out of February too, it is the return that is out of date.
        await asLate(await t.classify(b, 'SUPPLIER_BILL', reported, '', {
            decision: 'EXCLUDE', exclusionCode: 'BOOKKEEPING_ONLY', periodCode: '2026-02', supportRef: 'MEMO 1', lines: undefined,
        }), 'WRITTEN_NOTICE');
        expect(await february()).toEqual(['VAT_RETURN_OUTDATED']);
    });

    it('NOT CAUGHT: a late bill taken back while the next month still claims its tax', async () => {
        const b = await filedFebruary('CDC', '200000945');
        const late = await t.bill(b, seller, '0000000461', '2026-02-24', 8_000);
        await claimInMarch(b, late.id);
        const posted = await prisma.erpJournal.findFirstOrThrow({ where: { bookId: b.bookId, source: { sourceId: late.id } } });
        const back = await reverseErpJournal(await t.as('clerk'), posted.id, { commandId: t.cmd(), entryDate: '2026-02-25' });
        await postErpJournal(await t.as('controller'), back.id, { expectedVersion: back.version });
        const rows = await closeOf(b, '2026-02');
        expect([complaintsOf(rows), warningsOf(rows)]).toEqual([[], []]);
        const draft = await t.generate(b, 'VAT_RETURN', '2026-03');
        // March's return lists the claim as a correction of an earlier month for a person to sign, as it lists every late claim.
        expect(draft).toMatchObject({ findings: [], boxes: { '40': 1_600, '41': 1_600 }, bridge: { needsSignoff: ['PRIOR_CORRECTION'] } });
        await t.approve(draft);
        const march = await closeOf(b, '2026-03');
        expect([complaintsOf(march), warningsOf(march)]).toEqual([[], []]);
    });

    /** The bill is decided for its own month, where the filed return holds it, and a second person moves it. */
    const moveOn = async (b: AssetBook, billId: string, deduction: 'FULL' | 'PARTIAL' | 'NONE', to = '2026-03') =>
        asLate(await t.classify(b, 'SUPPLIER_BILL', billId, 'IN_DOM_20', { periodCode: '2026-02', lines: [{ lineNo: 1, taxCode: 'IN_DOM_20', deduction }] }), 'DISCOVERY_PERIOD', to);

    const PARTLY = { boxes: { '40': 640 } };
    const recordTwoFifths = async (b: AssetBook) =>
        recordErpTaxCoefficient(await t.as('controller'), { bookId: b.bookId, taxYear: 2026, coefficientBp: 4000, calculationRef: 'Calc 1' });

    it('says how much tax of a bill a second person moved is claimed in no month, and the month does not wait for it', async () => {
        const b = await filedFebruary('CD7', '200000906');
        const vat = () => vatOf(b, '2026-02');
        const quiet = await vat();
        expect(quiet).not.toHaveProperty('warnings');
        const late = await t.bill(b, seller, '0000000501', '2026-02-24', 8_000);
        /** The month agrees whatever is said of the bill, and a signature made before stays good. */
        let watermark: string | null = null;
        const says = async () => {
            const reading = await vat();
            expect(reading.agrees).toBe(true);
            watermark ??= reading.watermark;
            expect(reading.watermark).toBe(watermark);
            return notClaimedOf(reading);
        };
        // €16.00 stands as tax to recover, and March claims nothing of it.
        await moveOn(b, late.id, 'NONE');
        expect(await says()).toEqual(['0000000501 1600 of 1']);
        // How much March may claim of it is not known before the year's share is recorded, and that is no zero.
        await moveOn(b, late.id, 'PARTIAL');
        expect(await says()).toEqual(['0000000501 not known of 1']);
        await recordTwoFifths(b);
        expect(await says()).toEqual(['0000000501 960 of 1']);
        expect(await t.generate(b, 'VAT_RETURN', '2026-03')).toMatchObject(PARTLY);
        // It is said of the month the bill stands in, not of the one that claims it.
        expect(notClaimedOf(await vatOf(b, '2026-03'))).toEqual([]);
        // A second bill, and a third that March claims in full.
        const other = await t.bill(b, seller, '0000000502', '2026-02-24', 1_000);
        await moveOn(b, other.id, 'NONE');
        await moveOn(b, (await t.bill(b, seller, '0000000503', '2026-02-24', 3_000)).id, 'FULL');
        // A sale's own document, moved too, is not one of them.
        const sale = await prisma.erpSalesDocument.findFirstOrThrow({ where: { bookId: b.bookId, kind: 'INVOICE' } });
        await asLate(await t.classify(b, 'SALES_DOCUMENT', (await t.creditNote(sale.id, '2026-02-26', 4_000)).id, 'OUT_DOM_20'), 'DISCOVERY_PERIOD', '2026-03');
        expect(notClaimedOf(await vat())).toEqual(['0000000501 1160 of 2', '0000000502 1160 of 2']);
        // Claimed in full, each has nothing to say.
        await moveOn(b, late.id, 'FULL');
        expect(notClaimedOf(await vat())).toEqual(['0000000502 200 of 1']);
        await moveOn(b, other.id, 'FULL');
        expect(await vat()).not.toHaveProperty('warnings');
        // Claimed straight in March, a bill is taken only as far as it is claimed: the difference says it, and the month waits.
        await claimInMarch(b, late.id, 'PARTIAL');
        expect(complaintsOf([await vat()])).toEqual(['VAT.VAT_MOVEMENT 960']);
        expect(notClaimedOf(await vat())).toEqual(['0000000501 960 of 1']);
    });

    it('a bill the ledger took at another rate than its return is said for what stays on the account', async () => {
        const b = await filedFebruary('CDF', '200000973');
        const foreign = await t.bill(b, seller, '0000000531', '2026-02-24', 10_000, 2000, { currency: 'USD', rate: '0.93', post: false });
        await postErpSupplierBill(await t.as('clerk'), foreign.id, { payableAccount: '401', vatAccount: '4531', rate: '0.92', expectedVersion: foreign.version });
        await recordTwoFifths(b);
        // 18.60 of tax, of which March claims 7.44. The account took 18.40.
        await moveOn(b, foreign.id, 'PARTIAL');
        expect(notClaimedOf(await vatOf(b, '2026-02'))).toEqual(['0000000531 1096 of 1']);
        await moveOn(b, foreign.id, 'NONE');
        expect(notClaimedOf(await vatOf(b, '2026-02'))).toEqual(['0000000531 1840 of 1']);
        await moveOn(b, foreign.id, 'FULL');
        expect(await vatOf(b, '2026-02')).not.toHaveProperty('warnings');
    });

    it('a month signed and locked with that warning stays as it was locked', async () => {
        const b = await filedFebruary('CDD', '200000959');
        const late = await t.bill(b, seller, '0000000511', '2026-02-24', 8_000);
        await moveOn(b, late.id, 'PARTIAL');
        await closeAgain(b, '2026-02');
        const locked = async () => {
            const run = await prisma.erpCloseRun.findFirstOrThrow({ where: { bookId: b.bookId, periodCode: '2026-02', closeStatus: 'LOCKED' } });
            return getErpCloseRun(await t.as('owner'), b.bookId, run.id);
        };
        const before = await locked();
        await recordTwoFifths(b);
        expect(notClaimedOf(await vatOf(b, '2026-02'))).toEqual(['0000000511 960 of 1']);
        expect(await locked()).toEqual(before);
        expect(before.items.find((i) => i.itemCode === 'VAT')).toMatchObject({ itemStatus: 'SIGNED', current: true });
    });

    it('a moved bill taken back in the later month stands nowhere, and is not warned of', async () => {
        const b = await filedFebruary('CDE', '200000966');
        const late = await t.bill(b, seller, '0000000521', '2026-02-24', 8_000);
        await moveOn(b, late.id, 'NONE');
        expect(notClaimedOf(await vatOf(b, '2026-02'))).toEqual(['0000000521 1600 of 1']);
        const posted = await prisma.erpJournal.findFirstOrThrow({ where: { bookId: b.bookId, source: { sourceId: late.id } } });
        const back = await reverseErpJournal(await t.as('clerk'), posted.id, { commandId: t.cmd(), entryDate: '2026-03-05' });
        await postErpJournal(await t.as('controller'), back.id, { expectedVersion: back.version });
        expect(await vatOf(b, '2026-02')).not.toHaveProperty('warnings');
    });

    it('no journal and no closing entry of a person takes that rest off the VAT account: only the bill\'s own entry does', async () => {
        const b = await filedFebruary('CD8', '200000913');
        const february = async () => complaintsOf(await closeOf(b, '2026-02'));
        const late = await t.bill(b, seller, '0000000601', '2026-02-24', 8_000);
        await recordTwoFifths(b);
        await claimInMarch(b, late.id, 'PARTIAL');
        expect(await february()).toEqual(['VAT.VAT_MOVEMENT 960']);

        // The €9.60 belongs to the cost, and only the bill's own entry puts it there (erp-bill-tax-to-cost.test.ts).
        const clerk = await t.as('clerk');
        const lines = [{ accountCode: '602', side: 'DEBIT' as const, amount: '9.60' }, { accountCode: '4531', side: 'CREDIT' as const, amount: '9.60' }];
        expect(await reasonOf(draftErpJournal(clerk, b.bookId, { commandId: t.cmd(), entryDate: '2026-02-26', memo: 'Tax to cost', lines }))).toBe('ERP_CONTROL_ACCOUNT_PROTECTED');
        const people = await s.close.companyOf(b.bookId);
        const run = await startErpCloseRun(people.owner, { bookId: b.bookId, periodCode: '2026-02', commandId: closeCommand() });
        expect(await reasonOf(proposeErpCloseAdjustment(people.owner, b.bookId, run.id, {
            adjustmentKind: 'ACCRUAL', lines, reversesOn: '2026-03-01', evidenceReference: 'NOTE-1', commandId: closeCommand(),
        }))).toBe('ERP_CLOSE_ACCOUNT_CONTROL');
        // February's accepted return is not prepared again for a bill that is not in it, and March waits for February.
        expect(await reasonOf(t.generate(b, 'VAT_RETURN', '2026-02'))).toBe('ERP_TAX_PERIOD_FILED');
        expect(await reasonOf(startErpCloseRun(people.owner, { bookId: b.bookId, periodCode: '2026-03', commandId: closeCommand() }))).toBe('ERP_PERIOD_EARLIER_OPEN');

        // The second person's move lets the month close and leaves the rest on the account.
        await moveOn(b, late.id, 'PARTIAL');
        expect(await february()).toEqual([]);
        // Claimed in February itself by a written notice, a changed return goes to НАП.
        await claimInMarch(b, late.id, 'PARTIAL');
        await asLate(await t.classify(b, 'SUPPLIER_BILL', late.id, 'IN_DOM_20', { periodCode: '2026-02', lines: [{ lineNo: 1, taxCode: 'IN_DOM_20', deduction: 'PARTIAL' }] }), 'WRITTEN_NOTICE');
        expect(await february()).toContain('VAT_RETURN_OUTDATED');
        expect(await t.approved(b, 'VAT_RETURN', '2026-02')).toMatchObject(PARTLY);
        expect(await february()).toEqual([]);
    });

    it('a bill posted as a cost from the start has nothing to move, and one entered again under another number is the long way round', async () => {
        const b = await filedFebruary('CD9', '200000920');
        const february = async () => complaintsOf(await closeOf(b, '2026-02'));
        // Posted as a cost from the start, tax that may not be deducted is on no VAT account, and there is nothing to explain.
        const clerk = await t.as('clerk');
        const asCost = { payableAccount: '401', vatRecoverable: false };
        const cost = await t.bill(b, seller, '0000000701', '2026-02-24', 8_000, 2000, { post: false });
        await postErpSupplierBill(clerk, cost.id, { ...asCost, expectedVersion: cost.version });
        await moveOn(b, cost.id, 'NONE');
        expect(await february()).toEqual([]);
        expect(await vatOf(b, '2026-02')).not.toHaveProperty('warnings');

        const late = await t.bill(b, seller, '0000000702', '2026-02-24', 8_000);
        await claimInMarch(b, late.id, 'NONE');
        expect(await february()).toEqual(['VAT.VAT_MOVEMENT 1600']);
        await moveOn(b, late.id, 'NONE');
        expect(notClaimedOf(await vatOf(b, '2026-02'))).toEqual(['0000000702 1600 of 1']);
        const posted = await prisma.erpJournal.findFirstOrThrow({ where: { bookId: b.bookId, source: { sourceId: late.id } } });
        const back = await reverseErpJournal(clerk, posted.id, { commandId: t.cmd(), entryDate: '2026-02-25' });
        await postErpJournal(await t.as('controller'), back.id, { expectedVersion: back.version });
        const { version } = await prisma.erpSupplierBill.findUniqueOrThrow({ where: { id: late.id } });
        expect(await reasonOf(postErpSupplierBill(clerk, late.id, { ...asCost, expectedVersion: version }))).toBe('ERP_SOURCE_PAYLOAD_CHANGED');
        expect(await reasonOf(t.bill(b, seller, '0000000702', '2026-02-24', 8_000))).toBe('ERP_BILL_DUPLICATE');

        // Under another number it is taken. The books then hold a number no document has (ЗСч чл. 6 ал. 1 т. 1): moving the tax to cost is the way.
        const again = await t.bill(b, seller, '0000000702-A', '2026-02-24', 8_000, 2000, { post: false });
        await postErpSupplierBill(clerk, again.id, { ...asCost, expectedVersion: again.version });
        await leaveOut(b, again.id);
        expect(await february()).toEqual([]);
        expect(await vatOf(b, '2026-02')).not.toHaveProperty('warnings');
        await closeAgain(b, '2026-02');
        expect((await prisma.erpFiscalPeriod.findFirstOrThrow({ where: { bookId: b.bookId, periodCode: '2026-02' } })).status).toBe('CLOSED');
        const onVat = await prisma.erpJournalLine.aggregate({ where: { account: { code: '4531' }, journal: { bookId: b.bookId, status: 'POSTED' } }, _sum: { debitMinor: true, creditMinor: true } });
        expect(Number(onVat._sum.debitMinor) - Number(onVat._sum.creditMinor)).toBe(0);
    });

    it('a moved bill is counted once, however often it is moved or decided, and never for a cent beside it', async () => {
        const b = await filedFebruary('CDA', '200000938');
        const february = async () => complaintsOf(await closeOf(b, '2026-02'));
        const late = await t.bill(b, seller, '0000000801', '2026-02-24', 8_000);
        for (const decide of [() => moveOn(b, late.id, 'FULL'), () => claimInMarch(b, late.id), () => moveOn(b, late.id, 'FULL', '2026-04'), () => claimInMarch(b, late.id)]) {
            await decide();
            expect(await february()).toEqual([]);
        }
        await centOnVat(b, '2026-02-22', 'DEBIT');
        expect(await february()).toEqual(['VAT.VAT_MOVEMENT 1']);
    });
});

// ─── The second blind spot: a VIES statement nobody prepared ──────────────

describe('a month with a supply to another member state', () => {
    it('is told of the VIES statement it owes, in the close and in the calendar, and may be closed first', async () => {
        await typedSale(book, '2026-04-05', '0009000002', { taxCode: 'OUT_EU_SERVICE', baseMinor: 250_000, vatMinor: 0 }, GERMAN);
        const draft = await t.generate(book, 'VAT_RETURN', '2026-04');
        expect(draft.boxes).toMatchObject({ '17': 250_000 });
        expect(JSON.stringify([draft.findings, draft.bridge])).not.toContain('VIES');
        const accepted = await acceptTax(book, 'VAT_RETURN', '2026-04', await t.approve(draft));
        const stored = await prisma.erpTaxPackage.findUniqueOrThrow({ where: { id: accepted.id }, select: { manifestJson: true } });
        expect(stored.manifestJson).toMatchObject({ vies: { required: true, rows: 1, servicesMinor: 250_000 } });
        const reading = await closeOf(book, '2026-04');
        expect(complaintsOf(reading)).toEqual([]);
        expect(warningsOf(reading)).toEqual(['VIES_NOT_PREPARED']);
        await closeAgain(book, '2026-04');
        expect(await calendarOf(book, '2026-04', 'VAT_RETURN')).toMatchObject({ settled: true });
        expect(await calendarOf(book, '2026-04', 'VIES_RETURN')).toMatchObject({
            position: 'IN_SCOPE', filing: null, taxPackage: null, dueDay: '2026-05-14', settled: false, overdue: true, changedSinceFiled: false, nextStep: 'USE_TAX_PACKAGES',
        });
        // A month without such a supply owes none, and is not in the list.
        for (const month of ['2026-02', '2026-03']) expect(await calendarOf(book, month, 'VIES_RETURN')).toBeUndefined();
    });

    it('stays owed once it is in the register, and cannot be waved away there', async () => {
        const owner = await t.as('owner');
        const filing = await createErpFiling(owner, { bookId: book.bookId, service: 'VIES_RETURN', periodLabel: '2026-04', deadline: '2026-05-14' });
        expect(await calendarOf(book, '2026-04', 'VIES_RETURN')).toMatchObject({ settled: false, overdue: true, nextStep: 'USE_TAX_PACKAGES' });
        expect(await reasonOf(recordErpFilingOutcome(owner, filing.id, { outcome: 'NOT_REQUIRED', expectedVersion: filing.version }))).toBe('ERP_FILING_REQUIRED');
        const statement = await t.approved(book, 'VIES_RETURN', '2026-04');
        await handOffErpFiling(owner, filing.id, { authorityId: (await authorityFor(book, ['VIES_RETURN'])).id, expectedVersion: filing.version });
        await answerTax(await receiveTax(statement), 'ACCEPTED');
        expect(await calendarOf(book, '2026-04', 'VIES_RETURN')).toMatchObject({ settled: true, changedSinceFiled: false, nextStep: 'NONE' });
        expect(warningsOf(await closeOf(book, '2026-04'))).toEqual([]);
    });

    it('says a filed statement no longer holds the month\'s supplies once a second one is added', async () => {
        const held = await typedSale(book, '2026-04-20', '0009000003', { taxCode: 'OUT_EU_SERVICE', baseMinor: 70_000, vatMinor: 0 }, GERMAN);
        await asLate(held, 'WRITTEN_NOTICE');
        const again = await t.approved(book, 'VAT_RETURN', '2026-04');
        expect(again.boxes).toMatchObject({ '17': 320_000 });
        await answerTax(await receiveTax(again), 'ACCEPTED');

        const statement = await prisma.erpTaxPackage.findFirstOrThrow({ where: { bookId: book.bookId, taxService: 'VIES_RETURN', periodCode: '2026-04' } });
        expect(statement.manifestJson).toMatchObject({ vies: { servicesMinor: 250_000 } });
        expect(await calendarOf(book, '2026-04', 'VIES_RETURN')).toMatchObject({ settled: true, overdue: false, changedSinceFiled: true, nextStep: 'CHECK_CHANGED' });
        expect(complaintsOf(await closeOf(book, '2026-04'))).toEqual([]);
        expect(warningsOf(await closeOf(book, '2026-04'))).toEqual(['VIES_CHANGED']);

        // Preparing the next one is not filing it: until then НАП holds the first.
        const next = await t.approved(book, 'VIES_RETURN', '2026-04');
        expect(await calendarOf(book, '2026-04', 'VIES_RETURN')).toMatchObject({ changedSinceFiled: true });
        await answerTax(await receiveTax(next), 'ACCEPTED');
        expect(await calendarOf(book, '2026-04', 'VIES_RETURN')).toMatchObject({ settled: true, changedSinceFiled: false, nextStep: 'NONE' });
        expect(warningsOf(await closeOf(book, '2026-04'))).toEqual([]);
    });

    it('asks for no VIES statement of a book that is not registered for VAT, which could not prepare one', async () => {
        const b = await company('CD6', '200000899', ['2026-02', '2026-03']);
        await typedSale(b, '2026-02-05', '0009000021', { taxCode: 'OUT_EU_SERVICE', baseMinor: 50_000, vatMinor: 0 }, GERMAN);
        expect(await calendarOf(b, '2026-02', 'VIES_RETURN')).toMatchObject({ overdue: true, nextStep: 'USE_TAX_PACKAGES' });
        const ctx = await t.as('owner');
        const standings = async () => [...await runInTenantContext(ctx, (db) => viesStandingsInTx(db, { tenantId: ctx.tenantId, bookId: b.bookId }, ['2026-02', '2026-03']))];
        const owed = ['2026-02', { required: true, changedSinceFiled: false }];
        // A month with no such sale has nothing to say, and one whose sale was all given back owes no statement.
        expect(await standings()).toEqual([owed]);
        await typedSale(b, '2026-03-05', '0009000022', { taxCode: 'OUT_EU_SERVICE', baseMinor: 50_000, vatMinor: 0 }, GERMAN);
        await typedSale(b, '2026-03-06', '0009000023', { taxCode: 'OUT_EU_SERVICE', baseMinor: -50_000, vatMinor: 0 }, GERMAN, '03');
        expect(await standings()).toEqual([owed, ['2026-03', { required: false, changedSinceFiled: false }]]);
        await tamper((tx) => tx.$executeRaw`UPDATE "ErpAccountingPolicy" SET "vatStatus" = 'NOT_REGISTERED' WHERE "bookId" = ${b.bookId}`);
        expect(await reasonOf(t.generate(b, 'VIES_RETURN', '2026-02'))).toBe('ERP_TAX_NOT_REGISTERED');
        expect([await calendarOf(b, '2026-02', 'VIES_RETURN'), warningsOf(await closeOf(b, '2026-02'))]).toEqual([undefined, []]);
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
        say(month, [...complaintsOf(rows).map((x) => `CLOSE ${x}`), ...warningsOf(rows).map((x) => `CLOSE warns ${x}`)]);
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
        /** A bill that comes after the month's return was filed and before it is closed: its tax is claimed in the next month. */
        const billedLate = async (day: string, next: string) =>
            t.classify(b, 'SUPPLIER_BILL', (await t.bill(b, seller, '0000002002', day, 9_000)).id, 'IN_DOM_20', { periodCode: next });
        const beforeClosing: Record<string, () => Promise<unknown>> = {
            '2026-07': () => reducedLate('2026-07', '2026-07-30', '2026-08'), '2026-10': () => billedLate('2026-10-30', '2026-11'),
        };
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
            await fileMonth(month, beforeClosing[month]);
        }
        expect(alarms).toEqual([]);
        // What a person was asked to explain, and each is a real difference: June's books hold the tax that July
        // claims, July's the reduction that August reports, and October's the late bill that November claims.
        expect(explained).toEqual(['2026-06 TIMING', '2026-07 PRIOR_CORRECTION', '2026-08 PRIOR_CORRECTION', '2026-11 PRIOR_CORRECTION']);
    });

    it('leave a calendar with nothing owed, and every filed return naming its own month', async () => {
        const { rows } = await getErpFilingCalendar(await t.as('owner'), { bookId: b.bookId, year: 2026 });
        const due = rows.filter((r) => YEAR.includes(r.periodLabel));
        expect(due.filter((r) => r.service === 'VAT_RETURN')).toHaveLength(11);
        expect(due.filter((r) => r.service === 'SAF_T')).toHaveLength(11);
        expect(due.filter((r) => !r.settled || r.overdue || r.changedSinceFiled).map((r) => `${r.service} ${r.periodLabel}`)).toEqual([]);
        // Only the three months with a supply to another member state are asked for a statement.
        expect(due.filter((r) => r.service === 'VIES_RETURN').map((r) => r.periodLabel)).toEqual(['2026-03', '2026-04', '2026-05']);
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
        // The product does not make that comparison of an answered file. It asks whether anything was posted since, and nothing was.
        for (const id of filed.saft.values()) expect(await shownCurrent(id)).toBe(true);
        const { rows } = await getErpFilingCalendar(await t.as('owner'), { bookId: b.bookId, year: 2026 });
        expect(rows.filter((r) => r.service === 'SAF_T' && r.changedSinceFiled)).toEqual([]);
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
        expect(await calendarOf(b, '2026-03', 'VIES_RETURN')).toMatchObject({ settled: true, changedSinceFiled: false, nextStep: 'NONE' });
        expect(warningsOf(await closeOf(b, '2026-03'))).toEqual([]);
        // Comparing the statement by the entries it names would call it wrong. Its one row did not change.
        expect(await returnNamesItsMonth(statement.id)).toBe(false);
    });

    it('reopened and closed again with no change, name nothing new to correct', async () => {
        const effects = (await reopen(b, '2026-11', 'ERROR_CORRECTION')).effects;
        expect(effects?.packagesToCorrect.map((p) => p.taxService)).toEqual(['VAT_RETURN']);
        expect(effects?.filesToCheck?.map((x) => x.id)).toEqual([filed.saft.get('2026-11')]);
        expect(complaintsOf(await closeOf(b, '2026-11'))).toEqual([]);
        await closeAgain(b, '2026-11');
        expect(await returnNamesItsMonth(filed.vat.get('2026-11') as string)).toBe(true);
        for (const service of ['VAT_RETURN', 'SAF_T']) expect(await calendarOf(b, '2026-11', service)).toMatchObject({ settled: true, changedSinceFiled: false, nextStep: 'NONE' });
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
        expect(warningsOf(await closeOf(b, DECEMBER))).toEqual([]);
        const file = await f.approved(b.bookId, 'SAF_T', DECEMBER);
        expect((await acceptFile(file.id, rights.id)).status).toBe('ACCEPTED');
        for (const service of ['VAT_RETURN', 'SAF_T']) expect(await calendarOf(b, DECEMBER, service)).toMatchObject({ settled: true, overdue: false, changedSinceFiled: false });
    });
});
