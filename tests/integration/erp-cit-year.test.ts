/**
 * A year's corporate tax (Inflect Business P19), against the real database,
 * from journals, a fixed-asset register and a close somebody really locked to
 * an approved packet. No live service is reached and no real taxpayer is
 * named.
 *
 * The year 2026 (EUR), worked by hand. November: 10,000.00 capital; two
 * machines bought, A for 1,200.00 and B for 600.00, over 12 months, in tax
 * category IV (50%). The books charge from December, 100.00 and 50.00; the
 * tax plan from November, twice 50.00 and 25.00: 150.00. December: sales of
 * 20,000.00 and services of 5,000.00, of which 300.00 are fines; then B is
 * scrapped at 550.00, its tax value 550.00. Accounting profit 20,000.00 -
 * 5,000.00 - 150.00 - 550.00 = 14,300.00. Added back 150.00, 550.00 and the
 * fines 300.00; taken off 150.00 and 550.00: 14,600.00. A loss of 2024 of
 * 4,000.00, 1,000.00 of it used, takes 3,000.00: 11,600.00, and the tax is
 * 1,160.00. Advances of 1,000.00 leave 160.00 to pay.
 */
// The dispatch pause is the engine's own stop; here a packet's own reason has to show.
jest.mock('@/lib/erp/filing/brake', () => ({ ...jest.requireActual('@/lib/erp/filing/brake'), ERP_FILING_DISPATCH_ACTIVE: true }));

import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { closeCommand, closeLine, closeWorld, type CloseCompany } from '../helpers/erp-close';
import { assetWorld, COMPUTERS, type AssetBook } from '../helpers/erp-assets-fixture';
import { statementsFixture } from '../helpers/erp-statements-fixture';
import { filingWorld } from '../helpers/erp-filing-fixture';
import { activityNumberFor, proofOf } from '../helpers/erp-year-end';
import { runInTenantContext } from '@/lib/db-context';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { createErpAssetClass } from '@/app-layer/usecases/erp/assets/classes';
import { closeErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { decideErpCloseAdjustment, proposeErpCloseAdjustment } from '@/app-layer/usecases/erp/close/adjustments';
import { freezeErpCloseRun, lockErpCloseRun } from '@/app-layer/usecases/erp/close/lock';
import { getErpCloseRun, startErpCloseRun } from '@/app-layer/usecases/erp/close/runs';
import { addErpCitEntry, removeErpCitEntry, type CitEntryInput } from '@/app-layer/usecases/erp/cit/entries';
import { estimateErpCorporateTax } from '@/app-layer/usecases/erp/cit/estimate';
import { setErpCitFacts, type CitFactsInput } from '@/app-layer/usecases/erp/cit/facts';
import { readCitStandingInTx } from '@/app-layer/usecases/erp/cit/source';
import { getErpCitProfile, saveErpCitProfile } from '@/app-layer/usecases/erp/cit/profile';
import { getErpCitYear } from '@/app-layer/usecases/erp/cit/year';
import { keepErpActivityReport, recordErpActivityNumber } from '@/app-layer/usecases/erp/year-end/activity-reports';
import {
    approveErpFilingPacket, continueErpFilingPacket, getErpFilingPacket, prepareErpFilingPacket, readErpFilingFile, settleFilingPacketInTx, submitErpFilingPacket,
} from '@/app-layer/usecases/erp/filing/packets';
import type { CitContent } from '@/lib/erp/cit/contract';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpcit', { explicitT1: true });
const cw = closeWorld(prisma, w);
const a = assetWorld(prisma, w);
const f = filingWorld(prisma, w, a.t);
const fs = statementsFixture(prisma, w);

const YEAR = { taxYear: 2026 };
const SERVICE = 'CIT_ANNUAL_RETURN' as const;
const MARCH = new Date('2027-03-15T09:00:00Z');
const D = (code: string, amount: string) => closeLine(code, 'DEBIT', amount);
const C = (code: string, amount: string) => closeLine(code, 'CREDIT', amount);

let c: CloseCompany;
let runId = '';
let fines = '';
let first: Awaited<ReturnType<typeof continueErpFilingPacket>>;

const facts = (over: Partial<CitFactsInput> = {}): CitFactsInput => ({
    bookId: c.bookId, ...YEAR, activity: 'ACTIVE', lossElection: 'ELECTED', advanceRegime: 'QUARTERLY', overpaidUse: null, expectedVersion: 0, ...over,
});
const entry = (over: Partial<CitEntryInput>): CitEntryInput => ({
    bookId: c.bookId, ...YEAR, entryKind: 'ADJUSTMENT', entryCode: '7092', amount: '300.00', proofRef: 'DMS-FINES-1', explanation: 'Fines of the year', commandId: a.cmd(), ...over,
});
const version = async () => (await getErpCloseRun(c.owner, c.bookId, runId)).version;
async function adjust(input: Omit<Parameters<typeof proposeErpCloseAdjustment>[3], 'commandId' | 'evidenceReference'>) {
    const p = await proposeErpCloseAdjustment(c.owner, c.bookId, runId, { ...input, evidenceReference: 'CIT-2026', commandId: closeCommand() });
    return () => decideErpCloseAdjustment(c.controller, c.bookId, p.id, { decision: 'APPROVE', expectedVersion: 1 });
}
async function draft(by: RequestContext, correctsPacketId?: string, now = MARCH) {
    const p = await prepareErpFilingPacket(by, { bookId: c.bookId, service: SERVICE, periodLabel: '2026', correctsPacketId, commandId: a.cmd() }, now);
    return continueErpFilingPacket(by, p.id, { expectedVersion: p.version }, now);
}
async function approved(d: Awaited<ReturnType<typeof draft>>, now = MARCH) {
    const s = await submitErpFilingPacket(c.clerk, d.id, { expectedVersion: d.version }, now);
    return approveErpFilingPacket(c.controller, s.id, { expectedVersion: s.version, contentHash: s.contentHash as string, acceptedWarnings: s.warningCodes }, now);
}
/**
 * What an accepted filing leaves on its attempt. The form of 2026 is not
 * published, so no attempt can be opened for this year yet: the row is written
 * with the triggers put aside for this one write, and the packet then settles
 * through the engine, which reads it.
 */
async function authorityAccepted(packetId: string) {
    const p = await prisma.erpFilingPacket.findUniqueOrThrow({ where: { id: packetId } });
    await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        await tx.erpFilingAttempt.create({
            data: {
                tenantId: p.tenantId, bookId: p.bookId, filingId: 'synthetic-filing', packetId, packetHash: p.packetHash as string, filingService: SERVICE, adapterCode: 'nra-portal-cit/1',
                attemptChannel: 'PORTAL_HANDOFF', attemptNo: 1, attemptStatus: 'ACCEPTED', ownerUserId: c.clerk.userId as string, authorityId: 'synthetic-authority', dispatchedAt: MARCH,
                dispatchedByUserId: c.clerk.userId as string, incomingNumber: 'SYNTHETIC-1', receivedAt: MARCH, settledAt: MARCH, commandId: a.cmd(), commandHash: 'b'.repeat(64), version: 4, createdByUserId: c.clerk.userId as string,
            },
        });
    });
}
const rowOf = (content: Pick<CitContent, 'computation'>, code: string) => content.computation.rows.find((r) => r.code === code)?.amountMinor;
const codes = (findings: ReadonlyArray<{ code: string }>) => findings.map((x) => x.code);

beforeAll(async () => {
    await w.setUp();
    c = await cw.company(['2026-11', '2026-12']);
    const more: ReadonlyArray<readonly [string, 'DEBIT' | 'CREDIT', string]> = [
        ['204', 'DEBIT', 'BS.A.II.2'], ['2414', 'CREDIT', 'BS.A.II.2'], ['499', 'DEBIT', 'BS.B.II.4'], ['603', 'DEBIT', 'PL.14'], ['608', 'DEBIT', 'PL.14'], ['609', 'DEBIT', 'PL.15'],
        ['709', 'CREDIT', 'PL.4'], ['695', 'DEBIT', 'PL.17'],
    ];
    for (const [code, nature, statementLine] of more) {
        await createErpAccount(c.owner, c.bookId, { code, label: `Account ${code}`, nature, kind: 'POSTING', effectiveFrom: '2026-11-01', statementLine });
    }
    const klass = await createErpAssetClass(c.clerk, c.bookId, { code: 'COMP', label: 'Computers', usefulLifeMonths: 12, taxCategory: 'IV', ...COMPUTERS });
    const book = { bookId: c.bookId, classId: klass.id } as AssetBook;
    await c.post('2026-11-02', [D('501', '10000.00'), C('101', '10000.00')]);
    const bought = async (amount: string, minor: number) => {
        const journalId = await c.post('2026-11-03', [D('499', amount), C('501', amount)]);
        return a.approved(book, a.draftOf(book, '', '2026-11-03', minor, { source: { kind: 'JOURNAL', journalId, accountCode: '499' } }));
    };
    await bought('1200.00', 120_000);
    const scrapped = await bought('600.00', 60_000);
    await a.charge(book, '2026-11');
    await c.closeMonth('2026-11');

    await c.post('2026-12-05', [D('501', '20000.00'), C('702', '20000.00')]);
    await c.post('2026-12-06', [D('602', '5000.00'), C('501', '5000.00')]);
    await a.charge(book, '2026-12');
    await a.changed(book, scrapped.id, '2026-12-15', { kind: 'DISPOSAL', proceedsMinor: 0 });
});
afterAll(async () => {
    await cw.tearDown([...f.ownTables(), ...a.tables()]);
    await prisma.$disconnect();
});

describe('what a person states', () => {
    it('is written once, by version, and only by somebody who keeps the books', async () => {
        const auditor = await w.ctxOf(w.T1, 'auditor');
        expect(await reasonOf(setErpCitFacts(auditor, facts()))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
        expect(await reasonOf(addErpCitEntry(auditor, entry({})))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
        const one = await setErpCitFacts(c.clerk, facts());
        expect(one).toMatchObject({ version: 1, replayed: false, facts: { activity: 'ACTIVE', donations: null } });
        // The same statement again changes nobody's authorship.
        expect(await setErpCitFacts(c.owner, facts())).toMatchObject({ version: 1, replayed: true, updatedByUserId: c.clerk.userId });
        expect(await reasonOf(setErpCitFacts(c.clerk, facts({ overpaidUse: 'REFUND' })))).toBe('ERP_STALE_VERSION');
        const two = await setErpCitFacts(c.clerk, facts({ expectedVersion: 1, donations: { limit10: '100.00', limit50: '0', limit15: '0', outside: '12.5' } }));
        expect(two).toMatchObject({ version: 2, facts: { donations: { limit10: '10000', limit50: '0', limit15: '0', outside: '1250' } } });
        await setErpCitFacts(c.clerk, facts({ expectedVersion: 2 }));
        expect(await reasonOf(setErpCitFacts(c.clerk, facts({ taxYear: 2019 })))).toBe('ERP_FILING_NO_RULES');
        expect(await reasonOf(setErpCitFacts(c.clerk, facts({ expectedVersion: 3, donations: { limit10: '1' } })))).toBe('ERP_FIELD_INVALID');
    });

    it('takes an entry once per command, refuses a row the books compute, and never keeps two of a loss', async () => {
        const input = entry({ explanation: '<b>Fines</b> of the year' });
        const made = await addErpCitEntry(c.clerk, input);
        fines = made.id;
        expect(made).toMatchObject({ amountMinor: '30000', entryStatus: 'ACTIVE', citExplanation: sanitizePlainText('Fines of the year'), replayed: false });
        expect(await addErpCitEntry(c.clerk, input)).toMatchObject({ id: made.id, replayed: true });
        expect(await reasonOf(addErpCitEntry(c.clerk, { ...input, amount: '301.00' }))).toBe('ERP_COMMAND_REUSED');
        const stored = await prisma.$queryRaw<{ x: string }[]>`SELECT "citExplanation" AS x FROM "ErpCitEntry" WHERE "id" = ${made.id}`;
        expect(stored[0].x).toMatch(/^v[12]:/);

        expect(await reasonOf(addErpCitEntry(c.clerk, entry({ entryCode: '7060' })))).toBe('ERP_CIT_ROW_AUTOMATIC');
        expect(await reasonOf(addErpCitEntry(c.clerk, entry({ entryCode: '7010' })))).toBe('ERP_CIT_ROW_AUTOMATIC');
        expect(await reasonOf(addErpCitEntry(c.clerk, entry({ entryCode: '7999' })))).toBe('ERP_CIT_ROW_UNKNOWN');
        expect(await reasonOf(addErpCitEntry(c.clerk, entry({ explanation: '  ' })))).toBe('ERP_CIT_EXPLANATION_NEEDED');
        expect(await reasonOf(addErpCitEntry(c.clerk, entry({ amount: '0' })))).toBe('ERP_FIELD_INVALID');
        const added = await addErpCitEntry(c.clerk, entry({ entryCode: '7010', amount: '5.00', addition: true }));
        const gone = await removeErpCitEntry(c.clerk, added.id, { expectedVersion: 1 });
        expect(gone).toMatchObject({ entryStatus: 'REMOVED', removedByUserId: c.clerk.userId, version: 2 });
        expect(await removeErpCitEntry(c.clerk, added.id, { expectedVersion: 1 })).toMatchObject({ replayed: true });
        expect(await reasonOf(removeErpCitEntry(c.clerk, added.id, { expectedVersion: 2 }))).toBe('ERP_CIT_ENTRY_REMOVED');

        // A key rotation may wrap the explanation again, but never back from the workspace's own key to the master key.
        const wrap = (text: string) => prisma.$executeRaw`UPDATE "ErpCitEntry" SET "citExplanation" = ${text} WHERE "id" = ${added.id}`;
        const [{ x: sealed }] = await prisma.$queryRaw<{ x: string }[]>`SELECT "citExplanation" AS x FROM "ErpCitEntry" WHERE "id" = ${added.id}`;
        expect(await wrap('v2:rewrapped')).toBe(1);
        await expect(wrap('v1:rewrapped')).rejects.toThrow('ERP_CIT_ENTRY_FIXED');
        // The sealed text goes back past the trigger, so the later tests still read it.
        await prisma.$transaction([prisma.$executeRaw`SET LOCAL session_replication_role = replica`, wrap(sealed)]);

        const loss = entry({ entryKind: 'LOSS', entryCode: '2024', amount: '4000.00', used: '1000.00', proofRef: 'DDFL-2024', explanation: null });
        expect(await addErpCitEntry(c.clerk, loss)).toMatchObject({ amountMinor: '400000', usedMinor: '100000' });
        expect(await reasonOf(addErpCitEntry(c.clerk, { ...loss, commandId: a.cmd() }))).toBe('ERP_CIT_ENTRY_EXISTS');
        for (const wrong of [{ entryCode: '2026' }, { entryCode: '2023', used: '4000.01' }, { entryCode: '2023', occurredOn: '2026-04-15' }]) {
            expect(await reasonOf(addErpCitEntry(c.clerk, { ...loss, ...wrong, commandId: a.cmd() }))).toBe('ERP_FIELD_INVALID');
        }
        const advance = entry({ entryKind: 'ADVANCE', entryCode: '06', amount: '1000.00', occurredOn: '2026-07-10', proofRef: 'BANK-0710', explanation: null });
        expect(await addErpCitEntry(c.clerk, advance)).toMatchObject({ occurredOn: '2026-07-10' });
        for (const wrong of [{ entryCode: '13' }, { entryCode: '07', occurredOn: '2025-12-31' }, { entryCode: '07', occurredOn: '2999-01-01' }, { entryCode: '07', occurredOn: null }]) {
            expect(await reasonOf(addErpCitEntry(c.clerk, { ...advance, ...wrong, commandId: a.cmd() }))).toBe('ERP_FIELD_INVALID');
        }
    });
});

describe('before the year is locked', () => {
    it('computes nothing on an open month', async () => {
        expect(await reasonOf(estimateErpCorporateTax(c.clerk, { bookId: c.bookId, ...YEAR }))).toBe('ERP_CIT_MONTHS_NOT_CLOSED');
        const open = await getErpCitYear(c.clerk, { bookId: c.bookId, ...YEAR });
        expect(open).toMatchObject({ facts: { version: 3 }, reading: { basis: null, unavailable: 'ERP_CIT_MONTHS_NOT_CLOSED', months: ['2026-12'] } });
        expect(open.entries.map((e) => [e.entryKind, e.entryStatus])).toEqual(expect.arrayContaining([['LOSS', 'ACTIVE'], ['ADJUSTMENT', 'REMOVED']]));
        expect((await getErpCitYear(c.clerk, { bookId: c.bookId, taxYear: 2019 })).reading.unavailable).toBe('ERP_FILING_NO_RULES');
    });

    it('works the tax out of the frozen December, and only the close books it', async () => {
        runId = (await startErpCloseRun(c.owner, { bookId: c.bookId, periodCode: '2026-12', commandId: closeCommand() })).id;
        await freezeErpCloseRun(c.owner, c.bookId, runId, { expectedVersion: await version() });
        const journals = await prisma.erpJournal.count({ where: { bookId: c.bookId } });
        const e = await estimateErpCorporateTax(c.clerk, { bookId: c.bookId, ...YEAR });
        expect(e.computation).toMatchObject({ accountingResultMinor: '1430000', resultBeforeLossesMinor: '1460000', taxResultMinor: '1160000', taxDueMinor: '116000', advancesMinor: '100000', balanceMinor: '16000' });
        expect(e.close).toMatchObject({ basis: 'PROVISIONAL', bookedTaxMinor: '0', frozen: { periodCode: '2026-12', closeRunId: runId, resultBeforeTaxMinor: '1430000' } });
        expect(e.closingEntry).toMatchObject({ periodCode: '2026-12', runId, dueMinor: '116000', bookedMinor: '0', toBookMinor: '116000', proposed: null });
        expect(e.findings.filter((x) => x.severity === 'BLOCKER')).toEqual([]);
        expect(e.findings).toContainEqual(expect.objectContaining({ code: 'CIT_DISPOSAL_MONTH_CHARGED', severity: 'WARNING' }));
        expect(await prisma.erpJournal.count({ where: { bookId: c.bookId } })).toBe(journals);

        const approve = await adjust({ adjustmentKind: 'CORPORATE_TAX', lines: [D('695', '1160.00'), C('498', '1160.00')] });
        expect((await estimateErpCorporateTax(c.reader, { bookId: c.bookId, ...YEAR })).closingEntry.proposed).toMatchObject({ version: 1 });
        await approve();
        await (await adjust({ adjustmentKind: 'CLOSING_TRANSFER', resultAccountCode: '123' }))();
        await c.signAll(runId);
        await freezeErpCloseRun(c.owner, c.bookId, runId, { expectedVersion: await version() });
        // The booked tax and the transfer move neither the result nor the tax.
        expect(await estimateErpCorporateTax(c.clerk, { bookId: c.bookId, ...YEAR })).toMatchObject({ computation: e.computation, closingEntry: { bookedMinor: '116000', toBookMinor: '0', proposed: null } });
        await f.approveScope(c.bookId, SERVICE);
        expect(await reasonOf(draft(c.clerk))).toBe('ERP_CIT_YEAR_NOT_LOCKED');
        await lockErpCloseRun(c.controller, c.bookId, runId, { expectedVersion: await version() });
        expect(await reasonOf(estimateErpCorporateTax(c.clerk, { bookId: c.bookId, ...YEAR }))).toBe('ERP_CIT_YEAR_LOCKED');
    });
});

/** What form 1010 asks about a company that does not exist. */
const COMPANY = {
    companyName: 'Synthetic EOOD', entityKind: 'NON_FINANCIAL', address: { region: null, municipality: null, city: 'София', street: 'ул. Примерна 1', postalCode: '1000' },
    representatives: [{ name: 'Лице Първо', personalNumber: '12345678' }], accountant: { kind: 'PERSON', name: 'Лице Второ', personalNumber: '87654321', tie: 'CONTRACT' },
    activityCode: '62100', activityName: 'Компютърно програмиране', hasPlaceAbroad: false, hasIncomeAbroad: false, refund: null,
};

describe('the packet of the year', () => {
    it('waits for the number of the activity report', async () => {
        await f.approveRules(c.bookId, SERVICE, '2026');
        const early = await draft(c.clerk);
        expect(early).toMatchObject({ packetStatus: 'DRAFT', blockerCount: 1 });
        expect(early.findings).toContainEqual(expect.objectContaining({ code: 'CIT_ACTIVITY_REPORT_NOT_FILED', severity: 'BLOCKER' }));
        expect(await reasonOf(submitErpFilingPacket(c.clerk, early.id, { expectedVersion: early.version }, MARCH))).toBe('ERP_FILING_PACKET_BLOCKED');
        await activityNumberFor(c.owner, c.bookId, 2026, MARCH);
        expect(await reasonOf(submitErpFilingPacket(c.clerk, early.id, { expectedVersion: early.version }, MARCH))).toBe('ERP_FILING_SOURCE_CHANGED');
    });

    it('keeps the company\'s details sealed, and writes them into the agency\'s file alone', async () => {
        const auditor = await w.ctxOf(w.T1, 'auditor');
        expect(await reasonOf(saveErpCitProfile(auditor, { bookId: c.bookId, expectedRevision: 0, profile: COMPANY }))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
        expect(await reasonOf(saveErpCitProfile(c.clerk, { bookId: c.bookId, expectedRevision: 0, profile: { ...COMPANY, activityCode: 'x' } }))).toBe('ERP_FIELD_INVALID');
        await saveErpCitProfile(c.clerk, { bookId: c.bookId, expectedRevision: 0, profile: COMPANY });
        expect(await reasonOf(saveErpCitProfile(c.clerk, { bookId: c.bookId, expectedRevision: 0, profile: { ...COMPANY, companyName: 'Other' } }))).toBe('ERP_STALE_VERSION');
        const shown = await getErpCitProfile(c.reader, { bookId: c.bookId });
        expect(shown).toMatchObject({ details: { revision: 1, profile: { representatives: [{ name: 'Лице Първо', personalNumber: '******5678' }] } }, can: { edit: false } });
        const [{ x }] = await prisma.$queryRaw<{ x: string }[]>`SELECT "citProfileJson" AS x FROM "ErpCitProfile" WHERE "bookId" = ${c.bookId}`;
        expect(x).toMatch(/^v2:/);
        const logged = await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "AuditLog" WHERE "tenantId" = ${w.T1} AND "detailsJson"::text ~ '12345678|87654321|Лице'`;
        expect(logged[0].n).toBe(0);

        const d = await draft(c.clerk);
        const file = await readErpFilingFile(c.clerk, d.id, 'CIT_RETURN_XML');
        const xml = file.bytes.toString('utf8');
        expect(file.contentType).toBe('application/xml; charset=utf-8');
        expect(file.fileName).toContain('-rehearsal-2025-layout.xml');
        expect(xml).toContain('<egn>12345678</egn>');
        expect(xml).toContain('<finnum>SYN-2026-1/10.02.2027</finnum>');
        expect(JSON.stringify(d.content)).not.toMatch(/12345678|87654321/);
        first = d;
    });

    it('states every row with where it came from, as a working schedule', async () => {
        const d = first;
        const content = d.content as unknown as CitContent;
        expect(d).toMatchObject({ packetStatus: 'DRAFT', blockerCount: 0, contributorUserIds: [c.clerk.userId] });
        expect(codes(d.findings)).toEqual(expect.arrayContaining(['CIT_STATEMENTS_NOT_APPROVED', 'CIT_DISPOSAL_MONTH_CHARGED', 'CIT_FORM_NOT_PUBLISHED']));
        expect(content).toMatchObject({ document: 'WORKING_SCHEDULE', taxYear: 2026, currency: 'EUR', close: { basis: 'LOCKED', bookedTaxMinor: '116000', approvedStatements: null } });
        expect(Object.fromEntries(['0100', '0200', '7010', '7020', '7092', '8010', '8020'].map((code) => [code, rowOf(content, code)]))).toEqual({
            '0100': '2000000', '0200': '570000', '7010': '15000', '7020': '55000', '7092': '30000', '8010': '15000', '8020': '55000',
        });
        expect(content.computation.rows.find((r) => r.code === '7092')?.sources).toEqual([expect.objectContaining({ kind: 'ENTRY', entryId: fines, amountMinor: '30000' })]);
        expect(content.computation).toMatchObject({ taxDueMinor: '116000', balanceMinor: '16000', losses: { deductedMinor: '300000' } });
        const json = await readErpFilingFile(c.clerk, d.id, 'CIT_SCHEDULE');
        expect(json).toMatchObject({ contentType: 'application/json; charset=utf-8' });
        expect(JSON.parse(json.bytes.toString('utf8'))).toEqual(content);
        const csv = (await readErpFilingFile(c.clerk, d.id, 'CIT_SCHEDULE_CSV')).bytes.toString('utf8');
        expect(csv).toContain('Не е образецът на НАП');
        expect(csv).toMatch(/"7092"[^\n]*"300\.00"[^\n]*ENTRY/);
        // Nobody's explanation travels in the packet.
        expect(JSON.stringify(content) + csv).not.toContain('Fines');
        first = d;
    });

    it('sends the draft back when an amount it repeats is taken out, and takes a new one', async () => {
        await removeErpCitEntry(c.clerk, fines, { expectedVersion: 1 });
        expect(await reasonOf(submitErpFilingPacket(c.clerk, first.id, { expectedVersion: first.version }, MARCH))).toBe('ERP_FILING_SOURCE_CHANGED');
        // Without the fines the tax is 30.00 lower than what is booked, and that stops the packet.
        const lower = await draft(c.clerk);
        expect(lower).toMatchObject({ content: { computation: { taxDueMinor: '113000' } } });
        expect(lower.findings).toContainEqual(expect.objectContaining({ code: 'CIT_BOOKED_TAX_DIFFERS', severity: 'BLOCKER' }));
        expect(await reasonOf(submitErpFilingPacket(c.clerk, lower.id, { expectedVersion: lower.version }, MARCH))).toBe('ERP_FILING_PACKET_BLOCKED');
        fines = (await addErpCitEntry(c.controller, entry({}))).id;
        expect(await reasonOf(submitErpFilingPacket(c.clerk, lower.id, { expectedVersion: lower.version }, MARCH))).toBe('ERP_FILING_SOURCE_CHANGED');
    });

    it('is approved only by somebody whose own statements it does not repeat', async () => {
        const mixed = await draft(c.clerk);
        const s = await submitErpFilingPacket(c.clerk, mixed.id, { expectedVersion: mixed.version }, MARCH);
        const yes = { expectedVersion: s.version, contentHash: s.contentHash as string, acceptedWarnings: s.warningCodes };
        expect(await reasonOf(approveErpFilingPacket(c.controller, s.id, yes, MARCH))).toBe('ERP_FILING_SELF_APPROVAL');
        const ok = await approveErpFilingPacket(c.owner, s.id, yes, MARCH);
        expect(ok).toMatchObject({ packetStatus: 'APPROVED', approvedAlone: false });
        // The form of 2026 is not published, so nothing is handed off.
        expect(await getErpFilingPacket(c.clerk, ok.id)).toMatchObject({ current: true, handoffStopped: 'ERP_CIT_FORM_NOT_PUBLISHED' });
        first = ok;
    });

    it('keeps an approved packet as it was when a source moves, and corrects it by a new one', async () => {
        const before = first.contentHash;
        await removeErpCitEntry(c.clerk, fines, { expectedVersion: 1 });
        await addErpCitEntry(c.clerk, entry({ proofRef: 'DMS-FINES-2' }));
        await fs.profile(c);
        const statements = await fs.approved(c);
        expect(await getErpFilingPacket(c.clerk, first.id)).toMatchObject({ current: false, packet: { packetStatus: 'APPROVED', contentHash: before } });
        // The authority's answer to what was sent may come after the books moved.
        await authorityAccepted(first.id);
        await runInTenantContext(c.owner, (db) => settleFilingPacketInTx(db, c.owner, first.id, 'ACCEPTED', MARCH));
        expect(await reasonOf(draft(c.clerk))).toBe('ERP_FILING_ALREADY_ACCEPTED');
        const july = new Date('2027-07-05T09:00:00Z');
        // A first approved set corrects nothing. The same year's second one does, and the filed report has to answer for it.
        await prisma.erpActivityReport.updateMany({ where: { bookId: c.bookId, reportStatus: 'FILED' }, data: { correctionRequiredAt: july, version: { increment: 1 } } });
        const waiting = await draft(c.clerk, first.id, july);
        expect(waiting.findings).toContainEqual(expect.objectContaining({ code: 'CIT_ACTIVITY_REPORT_TO_CORRECT', severity: 'BLOCKER' }));
        const report = await prisma.erpActivityReport.findFirstOrThrow({ where: { bookId: c.bookId, reportStatus: 'FILED' } });
        const keep = (code: 'NO_FIGURE_CHANGED' | 'CORRECTION_WINDOW_CLOSED', now: Date) => keepErpActivityReport(c.controller, c.bookId, report.id, { expectedVersion: report.version, code }, now);
        // It was filed without a worksheet, so there are no figures to compare, and it can still be corrected.
        expect(await reasonOf(keep('NO_FIGURE_CHANGED', july))).toBe('ERP_ACTIVITY_FIGURES_DIFFER');
        expect(await reasonOf(keep('CORRECTION_WINDOW_CLOSED', july))).toBe('ERP_ACTIVITY_STILL_CORRECTABLE');
        await recordErpActivityNumber(c.owner, c.bookId, { commandId: a.cmd(), fiscalYear: 2026, incomingNumber: 'SYN-2026-2', filedOn: '2027-07-04', proof: proofOf('DMS-NSI-2'), corrects: report.id }, july);
        expect(await reasonOf(submitErpFilingPacket(c.clerk, waiting.id, { expectedVersion: waiting.version }, july))).toBe('ERP_FILING_SOURCE_CHANGED');
        const next = await approved(await draft(c.clerk, first.id, july), july);
        expect(next).toMatchObject({ amendsPacketId: first.id, amendmentBasis: 'STATUTORY_CORRECTION', packetStatus: 'APPROVED' });
        expect(next.content).toMatchObject({ close: { approvedStatements: { setId: statements.id, contentHash: statements.contentHash } } });
        expect(codes(next.findings)).not.toContain('CIT_STATEMENTS_NOT_APPROVED');
        const kept = await getErpFilingPacket(c.clerk, first.id);
        expect(kept.packet).toMatchObject({ packetStatus: 'APPROVED', settledOutcome: 'ACCEPTED', contentHash: before });
        expect(kept.revisions.map((r) => r.revision)).toEqual(Array.from({ length: next.revision }, (_, i) => next.revision - i));
        expect(next.contentHash).not.toBe(before);
        expect((next.content as unknown as CitContent).computation.losses.years).toEqual([expect.objectContaining({ year: 2024, leftMinor: '0', state: 'USED_UP' })]);
    });

    it('is read by an auditor and by nobody of another workspace', async () => {
        const auditor = await w.ctxOf(w.T1, 'auditor');
        expect(await getErpCitYear(auditor, { bookId: c.bookId, ...YEAR })).toMatchObject({ reading: { basis: 'LOCKED', unavailable: null, computation: { taxDueMinor: '116000' } } });
        expect(await reasonOf(removeErpCitEntry(auditor, fines, { expectedVersion: 1 }))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
        const other = await w.ctxOf(w.T2, 'owner2');
        const missing = { status: 404 };
        await expect(getErpCitYear(other, { bookId: c.bookId, ...YEAR })).rejects.toMatchObject(missing);
        await expect(estimateErpCorporateTax(other, { bookId: c.bookId, ...YEAR })).rejects.toMatchObject(missing);
        await expect(setErpCitFacts(other, facts())).rejects.toMatchObject(missing);
        await expect(removeErpCitEntry(other, fines, { expectedVersion: 1 })).rejects.toMatchObject(missing);
        expect(await runInTenantContext(other, (db) => db.erpCitEntry.count())).toBe(0);
        await expect(runInTenantContext(c.owner, (db) => db.erpCitEntry.deleteMany({ where: { id: fines } }))).rejects.toThrow(/permission denied/);
    });
});

describe('a year with nothing in it', () => {
    it('is final once its months are closed, and says no return may be owed', async () => {
        const quiet = await cw.company(['2025-12']);
        const at = { bookId: quiet.bookId, taxYear: 2025 };
        // The books began in December, so the eleven months before it are nobody's to close; a year before them has no books at all.
        const standing = (taxYear: number) => runInTenantContext(quiet.clerk, (db) => readCitStandingInTx(db, w.T1, quiet.bookId, taxYear));
        expect((await standing(2025)).closes.slice(0, 2).map((m) => m.periodStatus)).toEqual(['NOT_OPENED', 'NOT_OPENED']);
        expect(await standing(2024)).toMatchObject({ basis: null });
        expect((await getErpCitYear(quiet.clerk, at)).reading).toMatchObject({ basis: null, months: ['2025-12'] });
        await quiet.closeMonth('2025-12');
        await setErpCitFacts(quiet.clerk, { ...at, activity: 'NONE', expectedVersion: 0 });
        const read = (await getErpCitYear(quiet.clerk, at)).reading;
        expect(read).toMatchObject({ basis: 'LOCKED', months: [], computation: { taxDueMinor: '0', balanceMinor: '0' } });
        expect(codes(read.findings ?? [])).toContain('CIT_NO_RETURN_NEEDED');
    });

    it('hands what is left of a loss, in euro, to the year after', async () => {
        const months = Array.from({ length: 12 }, (_, m) => `2026-${String(m + 1).padStart(2, '0')}`);
        const next = await cw.company(['2025-12', ...months]);
        const at = (taxYear: number) => ({ bookId: next.bookId, taxYear });
        const loss = (taxYear: number, amount: string): CitEntryInput => ({ ...entry({ entryKind: 'LOSS', entryCode: '2023', amount, used: '0', proofRef: 'DDFL-2023', explanation: null }), ...at(taxYear) });
        await next.closeMonth('2025-12');
        await setErpCitFacts(next.clerk, { ...facts({ advanceRegime: 'NONE' }), ...at(2025) });
        await addErpCitEntry(next.clerk, loss(2025, '1955.83'));
        await f.approveScope(next.bookId, SERVICE);
        await f.approveRules(next.bookId, SERVICE, '2025');
        await activityNumberFor(next.owner, next.bookId, 2025);
        const p = await f.approved(next.bookId, SERVICE, '2025');
        expect((p.content as unknown as CitContent)).toMatchObject({ currency: 'BGN', computation: { losses: { years: [{ year: 2023, leftMinor: '195583' }] } } });
        // 2025's form is published, so this one may leave.
        expect((await getErpFilingPacket(next.clerk, p.id)).handoffStopped).toBeNull();

        // Months with nothing in them close by themselves.
        for (const month of months.slice(0, 11)) {
            const { id, version: read } = await next.period(month);
            await closeErpFiscalPeriod(next.owner, id, { expectedVersion: read });
        }
        const run = await startErpCloseRun(next.owner, { bookId: next.bookId, periodCode: '2026-12', commandId: closeCommand() });
        await freezeErpCloseRun(next.owner, next.bookId, run.id, { expectedVersion: run.version });
        await setErpCitFacts(next.clerk, { ...facts({ advanceRegime: 'NONE' }), ...at(2026) });
        const read = async () => codes((await getErpCitYear(next.clerk, at(2026))).reading.findings ?? []);
        const wrong = await addErpCitEntry(next.clerk, loss(2026, '1955.83'));
        expect(await read()).toContain('CIT_LOSS_DIFFERS_FROM_PRIOR');
        await removeErpCitEntry(next.clerk, wrong.id, { expectedVersion: 1 });
        await addErpCitEntry(next.clerk, loss(2026, '1000.00'));
        expect(await read()).not.toContain('CIT_LOSS_DIFFERS_FROM_PRIOR');
    });
});
