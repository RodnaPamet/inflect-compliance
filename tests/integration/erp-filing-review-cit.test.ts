/**
 * A year's corporate tax worked by hand beside the product's (Inflect
 * Business P19), against the real database. Synthetic company, no live
 * service.
 *
 * The year 2026 in euro. October: 50,000.00 of capital; machine A for
 * 2,400.00 and machine B for 1,200.00, over 12 months, tax category IV (50%).
 *   Books, from November: A 200.00 and B 100.00 a month, two months = 600.00.
 *   Tax, from October: A 100.00 and B 50.00 a month, three months = 450.00.
 * December: sales 60,000.00; services 18,000.00, of which 450.00 are fines;
 * donations 7,000.00, of which 6,500.00 may be taken up to a tenth of the
 * profit and 500.00 not at all; B is sold for 700.00 at a carrying amount of
 * 1,200.00 - 200.00 = 1,000.00 and a tax value of 1,200.00 - 150.00 = 1,050.00.
 *
 *   Accounting result  60,000 + 700 - 18,000 - 7,000 - 600 - 1,000 = 34,100.00
 *   Donations taken    10% of 34,100.00 = 3,410.00; refused 3,090.00 + 500.00 = 3,590.00
 *   Added              600.00 + 1,000.00 + 450.00 + 3,590.00 = 5,640.00
 *   Taken off          450.00 + 1,050.00 = 1,500.00
 *   Before losses      34,100.00 + 5,640.00 - 1,500.00 = 38,240.00
 *   Losses             of 2020, 900.00: too old. Of 2023, 3,000.00 less 500.00 used:
 *                      2,500.00. Of 2025: 1,239.95. Together 3,739.95
 *   Tax result         34,500.05; the tax is 3,450.005, so 3,450.01
 *   Advances           1,000.00 + 1,000.00 + 1,700.02 = 3,700.02; overpaid 250.01
 */
// The dispatch pause is the engine's own stop; here a packet's own reason has to show.
jest.mock('@/lib/erp/filing/brake', () => ({ ...jest.requireActual('@/lib/erp/filing/brake'), ERP_FILING_DISPATCH_ACTIVE: true }));

import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { closeCommand, closeLine, closeWorld, type CloseCompany } from '../helpers/erp-close';
import { assetWorld, COMPUTERS, type AssetBook } from '../helpers/erp-assets-fixture';
import { filingWorld } from '../helpers/erp-filing-fixture';
import { activityNumberFor } from '../helpers/erp-year-end';
import { createErpAssetClass } from '@/app-layer/usecases/erp/assets/classes';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { decideErpCloseAdjustment, proposeErpCloseAdjustment } from '@/app-layer/usecases/erp/close/adjustments';
import { freezeErpCloseRun, lockErpCloseRun } from '@/app-layer/usecases/erp/close/lock';
import { getErpCloseRun, startErpCloseRun } from '@/app-layer/usecases/erp/close/runs';
import { addErpCitEntry, type CitEntryInput } from '@/app-layer/usecases/erp/cit/entries';
import { estimateErpCorporateTax } from '@/app-layer/usecases/erp/cit/estimate';
import { setErpCitFacts } from '@/app-layer/usecases/erp/cit/facts';
import { approveErpFilingPacket, continueErpFilingPacket, getErpFilingPacket, prepareErpFilingPacket, submitErpFilingPacket } from '@/app-layer/usecases/erp/filing/packets';
import type { CitContent } from '@/lib/erp/cit/contract';

const prisma = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpcitrev', { explicitT1: true });
const cw = closeWorld(prisma, w);
const a = assetWorld(prisma, w);
const f = filingWorld(prisma, w, a.t);

const SERVICE = 'CIT_ANNUAL_RETURN' as const;
const MARCH = new Date('2027-03-15T09:00:00Z');
const D = (code: string, amount: string) => closeLine(code, 'DEBIT', amount);
const C = (code: string, amount: string) => closeLine(code, 'CREDIT', amount);
/** The year above, in cents, by the row of the agency's form. */
const BY_HAND = {
    '7010': '60000', '7020': '100000', '7092': '45000', '7096': '359000', '8010': '40000', '8020': '110000', '8210': '373995',
} as const;
const TOTALS = {
    accountingResultMinor: '3410000', resultBeforeLossesMinor: '3824000', taxResultMinor: '3450005', taxDueMinor: '345001', advancesMinor: '370002', balanceMinor: '-25001',
};

let c: CloseCompany;
let runId = '';
const version = async () => (await getErpCloseRun(c.owner, c.bookId, runId)).version;
const state = (over: Partial<CitEntryInput>) => addErpCitEntry(c.clerk, {
    bookId: c.bookId, taxYear: 2026, entryKind: 'ADJUSTMENT', entryCode: '7092', amount: '0', proofRef: 'DMS-1', explanation: null, commandId: a.cmd(), ...over,
});
async function adjust(input: Omit<Parameters<typeof proposeErpCloseAdjustment>[3], 'commandId' | 'evidenceReference'>) {
    const p = await proposeErpCloseAdjustment(c.owner, c.bookId, runId, { ...input, evidenceReference: 'CIT-2026', commandId: closeCommand() });
    await decideErpCloseAdjustment(c.controller, c.bookId, p.id, { decision: 'APPROVE', expectedVersion: 1 });
}
const amounts = (content: Pick<CitContent, 'computation'>) =>
    Object.fromEntries(Object.keys(BY_HAND).map((code) => [code, content.computation.rows.find((r) => r.code === code)?.amountMinor]));

beforeAll(async () => {
    await w.setUp();
    c = await cw.company(['2026-10', '2026-11', '2026-12']);
    const more: ReadonlyArray<readonly [string, 'DEBIT' | 'CREDIT', string]> = [
        ['204', 'DEBIT', 'BS.A.II.2'], ['2414', 'CREDIT', 'BS.A.II.2'], ['499', 'DEBIT', 'BS.B.II.4'], ['603', 'DEBIT', 'PL.14'], ['608', 'DEBIT', 'PL.14'], ['609', 'DEBIT', 'PL.15'],
        ['709', 'CREDIT', 'PL.4'], ['695', 'DEBIT', 'PL.17'],
    ];
    for (const [code, nature, statementLine] of more) {
        await createErpAccount(c.owner, c.bookId, { code, label: `Account ${code}`, nature, kind: 'POSTING', effectiveFrom: '2026-10-01', statementLine });
    }
    const klass = await createErpAssetClass(c.clerk, c.bookId, { code: 'COMP', label: 'Computers', usefulLifeMonths: 12, taxCategory: 'IV', ...COMPUTERS });
    const book = { bookId: c.bookId, classId: klass.id } as AssetBook;
    await c.post('2026-10-01', [D('501', '50000.00'), C('101', '50000.00')]);
    const machine = async (amount: string, minor: number) => {
        const journalId = await c.post('2026-10-05', [D('499', amount), C('501', amount)]);
        return a.approved(book, a.draftOf(book, '', '2026-10-05', minor, { source: { kind: 'JOURNAL', journalId, accountCode: '499' } }));
    };
    await machine('2400.00', 240_000);
    const b = await machine('1200.00', 120_000);
    await a.charge(book, '2026-10');
    await c.closeMonth('2026-10');
    await a.charge(book, '2026-11');
    await c.closeMonth('2026-11');

    await c.post('2026-12-05', [D('501', '60000.00'), C('702', '60000.00')]);
    await c.post('2026-12-06', [D('602', '18000.00'), C('501', '18000.00')]);
    await c.post('2026-12-07', [D('609', '7000.00'), C('501', '7000.00')]);
    await a.charge(book, '2026-12');
    await a.changed(book, b.id, '2026-12-18', { kind: 'DISPOSAL', proceedsMinor: 70_000, proceedsAccount: '499' });

    await setErpCitFacts(c.clerk, {
        bookId: c.bookId, taxYear: 2026, activity: 'ACTIVE', lossElection: 'ELECTED', advanceRegime: 'QUARTERLY', overpaidUse: 'REFUND', expectedVersion: 0,
        donations: { limit10: '6500.00', limit50: '0', limit15: '0', outside: '500.00' },
    });
    await state({ amount: '450.00', explanation: 'Fines' });
    await state({ entryKind: 'LOSS', entryCode: '2020', amount: '900.00', used: '0' });
    await state({ entryKind: 'LOSS', entryCode: '2025', amount: '1239.95', used: '0' });
    await state({ entryKind: 'LOSS', entryCode: '2023', amount: '3000.00', used: '500.00' });
    for (const [entryCode, occurredOn, amount] of [['03', '2026-04-15', '1000.00'], ['06', '2026-07-15', '1000.00'], ['09', '2026-10-15', '1700.02']]) await state({ entryKind: 'ADVANCE', entryCode, occurredOn, amount });
});
afterAll(async () => {
    await cw.tearDown([...f.ownTables(), ...a.tables()]);
    await prisma.$disconnect();
});

describe('the corporate tax of a year, by hand and by the product', () => {
    it('stands on books and an asset register that say what the hand says', async () => {
        const [ledger] = await prisma.$queryRaw<{ income: number; cost: number }[]>`
            SELECT sum(l."creditMinor" - l."debitMinor") FILTER (WHERE a."code" LIKE '7%')::int AS income, sum(l."debitMinor" - l."creditMinor") FILTER (WHERE a."code" LIKE '6%')::int AS cost
            FROM "ErpJournalLine" l JOIN "ErpJournal" j ON j."id" = l."journalId" JOIN "ErpAccount" a ON a."id" = l."accountId" WHERE j."bookId" = ${c.bookId} AND j."status" = 'POSTED'`;
        // The sale of B stands at 700.00 against 1,000.00, whichever accounts carry the two.
        expect(ledger.income - ledger.cost).toBe(3_410_000);
        const plans = await prisma.$queryRaw<{ plan: string; charged: number }[]>`
            SELECT l."schedulePurpose"::text AS plan, sum(l."amountMinor")::int AS charged FROM "ErpDepreciationLine" l JOIN "ErpDepreciationRun" r ON r."id" = l."runId"
            WHERE r."bookId" = ${c.bookId} AND r."runStatus" = 'POSTED' GROUP BY 1 ORDER BY 1`;
        expect(plans).toEqual([{ plan: 'BOOK', charged: 60_000 }, { plan: 'TAX', charged: 45_000 }]);
    });

    it('is the same to the cent when the year is frozen, and the close books that amount', async () => {
        runId = (await startErpCloseRun(c.owner, { bookId: c.bookId, periodCode: '2026-12', commandId: closeCommand() })).id;
        await freezeErpCloseRun(c.owner, c.bookId, runId, { expectedVersion: await version() });
        const e = await estimateErpCorporateTax(c.clerk, { bookId: c.bookId, taxYear: 2026 });
        expect(e.computation).toMatchObject(TOTALS);
        expect(amounts(e)).toEqual(BY_HAND);
        expect(e.closingEntry).toMatchObject({ dueMinor: '345001', toBookMinor: '345001' });
        // The oldest loss still in time goes first, and one out of time goes nowhere.
        expect(e.computation.losses.years.filter((y) => y.year < 2026).map((y) => [y.year, y.usedMinor, y.state])).toEqual([[2020, '0', 'EXPIRED'], [2023, '250000', 'USED_UP'], [2025, '123995', 'USED_UP']]);

        await adjust({ adjustmentKind: 'CORPORATE_TAX', lines: [D('695', '3450.01'), C('498', '3450.01')] });
        await adjust({ adjustmentKind: 'CLOSING_TRANSFER', resultAccountCode: '123' });
        await c.signAll(runId);
        await freezeErpCloseRun(c.owner, c.bookId, runId, { expectedVersion: await version() });
        await lockErpCloseRun(c.controller, c.bookId, runId, { expectedVersion: await version() });
        const [kept] = await prisma.$queryRaw<{ profit: number }[]>`
            SELECT sum(l."creditMinor" - l."debitMinor")::int AS profit FROM "ErpJournalLine" l JOIN "ErpJournal" j ON j."id" = l."journalId" JOIN "ErpAccount" a ON a."id" = l."accountId"
            WHERE j."bookId" = ${c.bookId} AND j."status" = 'POSTED' AND a."code" = '123'`;
        expect(kept.profit).toBe(3_410_000 - 345_001);
    });

    it('is the same in the packet two people settle, and that packet is not handed over as the agency\'s form', async () => {
        await f.approveScope(c.bookId, SERVICE);
        await f.approveRules(c.bookId, SERVICE, '2026');
        await activityNumberFor(c.owner, c.bookId);
        const started = await prepareErpFilingPacket(c.clerk, { bookId: c.bookId, service: SERVICE, periodLabel: '2026', commandId: a.cmd() }, MARCH);
        const draft = await continueErpFilingPacket(c.clerk, started.id, { expectedVersion: started.version }, MARCH);
        const content = draft.content as unknown as CitContent;
        expect(draft).toMatchObject({ packetStatus: 'DRAFT', blockerCount: 0 });
        expect(content).toMatchObject({ document: 'WORKING_SCHEDULE', computation: TOTALS });
        expect(amounts(content)).toEqual(BY_HAND);

        const submitted = await submitErpFilingPacket(c.clerk, draft.id, { expectedVersion: draft.version }, MARCH);
        const approve = { expectedVersion: submitted.version, contentHash: submitted.contentHash as string, acceptedWarnings: submitted.warningCodes };
        expect(await reasonOf(approveErpFilingPacket(c.clerk, submitted.id, approve, MARCH))).not.toBe('resolved');
        const approved = await approveErpFilingPacket(c.controller, submitted.id, approve, MARCH);
        expect(approved).toMatchObject({ packetStatus: 'APPROVED', contentHash: draft.contentHash });
        expect(await getErpFilingPacket(c.clerk, draft.id)).toMatchObject({ current: true, handoffStopped: 'ERP_CIT_FORM_NOT_PUBLISHED' });
        expect(await prisma.erpFilingAttempt.count({ where: { bookId: c.bookId } })).toBe(0);
    });
});
