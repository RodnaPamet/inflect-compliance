/**
 * The part of a bill's VAT that no return may take goes to the cost of what
 * was bought (docs/reasoning/ROADMAP.md, F4), on the real database and through
 * the product's usecases. The amounts are worked by hand beside each test.
 *
 * Synthetic companies and numbers only.
 */
jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { ...actual, scanBuffer: async () => ({ status: 'CLEAN', engine: 'test', durationMs: 1 }) };
});

/** What somebody else does after the figures were read and before the entry is written. */
const mockMeanwhile: { act: (() => Promise<unknown>) | null } = { act: null };
jest.mock('@/app-layer/usecases/erp/journals', () => {
    const actual = jest.requireActual('@/app-layer/usecases/erp/journals');
    return {
        ...actual,
        postErpSourceEvent: async (...args: unknown[]) => {
            const act = mockMeanwhile.act;
            mockMeanwhile.act = null;
            await act?.();
            return actual.postErpSourceEvent(...args);
        },
    };
});

import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { closeCommand } from '../helpers/erp-close';
import { reasonOf } from '../helpers/erp-ledger-fixture';
import { saftWorld } from '../helpers/erp-saft-world';
import type { AssetBook } from '../helpers/erp-assets-fixture';
import { draftErpAsset } from '@/app-layer/usecases/erp/assets/assets';
import { getErpBillTaxToCost, moveErpBillTaxToCost } from '@/app-layer/usecases/erp/bill-tax-to-cost';
import { readCloseReadingsInTx } from '@/app-layer/usecases/erp/close/items';
import { freezeErpCloseRun } from '@/app-layer/usecases/erp/close/lock';
import { getErpCloseRun, startErpCloseRun } from '@/app-layer/usecases/erp/close/runs';
import { postErpSupplierBill } from '@/app-layer/usecases/erp/document-posting';
import { postErpJournal, reverseErpJournal } from '@/app-layer/usecases/erp/journals';
import { updateErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { decideErpPeriodReopening, requestErpPeriodReopening } from '@/app-layer/usecases/erp/close/reopenings';
import { decideErpAccountingPolicy, draftErpAccountingPolicy } from '@/app-layer/usecases/erp/books';
import { decideErpTaxEntry } from '@/app-layer/usecases/erp/tax-entries';
import { recordErpTaxCoefficient } from '@/app-layer/usecases/erp/tax-rules';
import { runInTenantContext } from '@/lib/db-context';
import type { CloseSourceReading } from '@/lib/erp/close/contract';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(600_000);
const s = saftWorld(prisma, 'erptaxcost');
const { t, a } = s;
type Deduction = 'FULL' | 'PARTIAL' | 'NONE';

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

// ─── What a person reads and does ─────────────────────────────────────────

const clerk = () => t.as('clerk');
const stateOf = async (billId: string) => getErpBillTaxToCost(await clerk(), billId);
const move = async (billId: string, expectedAmountMinor: number, costAccount?: string) => moveErpBillTaxToCost(await clerk(), billId, { expectedAmountMinor, costAccount });
/** What both accounts hold: the VAT still to recover, and the cost. */
const holds = async (b: AssetBook, cost = '602') => ({ vat: await a.balance(b, '4531'), cost: await a.balance(b, cost) });

async function vatOf(b: AssetBook, periodCode: string): Promise<CloseSourceReading> {
    const ctx = await t.as('owner');
    const { byCode } = await runInTenantContext(ctx, (db) => readCloseReadingsInTx(db, ctx.tenantId, b.bookId, periodCode));
    return ([...byCode.values()] as CloseSourceReading[]).find((r) => r.code === 'VAT') as CloseSourceReading;
}
/** What the month's VAT line waits for, and by how much its figures differ. */
const waitsFor = (r: CloseSourceReading) => [
    ...r.blockers.map((x) => [x.code, x.ref, x.amountMinor].filter(Boolean).join(' ')), ...r.figures.filter((x) => x.differenceMinor !== '0').map((x) => `${x.figure} ${x.differenceMinor}`),
];
const warns = (r: CloseSourceReading) => (r.warnings ?? []).map((x) => [x.code, x.ref, x.amountMinor ?? 'not known'].join(' '));
const both = async (b: AssetBook, periodCode: string) => {
    const r = await vatOf(b, periodCode);
    return { waits: waitsFor(r), warns: warns(r) };
};
const QUIET = { waits: [], warns: [] };

const lines = (deduction: Deduction) => [{ lineNo: 1, taxCode: 'IN_DOM_20', deduction }];
const claim = (b: AssetBook, billId: string, deduction: Deduction, periodCode?: string) => t.classify(b, 'SUPPLIER_BILL', billId, 'IN_DOM_20', { lines: lines(deduction), ...(periodCode ? { periodCode } : {}) });
/** A second person moves a bill of a filed month to a later return. */
const moveOn = async (b: AssetBook, billId: string, deduction: Deduction, from: string, to: string) => {
    const held = await claim(b, billId, deduction, from);
    return decideErpTaxEntry(await t.as('controller'), held.id, { expectedVersion: held.version, outcome: 'ACCEPT', correctionBasis: 'DISCOVERY_PERIOD', periodCode: to });
};
const recordShare = async (b: AssetBook, coefficientBp = 4000) =>
    recordErpTaxCoefficient(await t.as('controller'), { bookId: b.bookId, taxYear: 2026, coefficientBp, calculationRef: `Calc ${coefficientBp}` });
/** Take a posted entry back, as two people do it. */
async function takeBack(journalId: string, entryDate: string) {
    const back = await reverseErpJournal(await clerk(), journalId, { commandId: t.cmd(), entryDate });
    return postErpJournal(await t.as('controller'), back.id, { expectedVersion: back.version });
}
/** Whether the month's SAF-T file can be written: every figure of it agrees with the books and the return. */
const saftObjects = async (b: AssetBook, periodCode: string) => {
    await s.describeCompany(b);
    await s.describeParties(b);
    await s.mapCodes(b);
    return (await s.f.approved(b.bookId, 'SAF_T', periodCode)).findings.filter((x) => x.severity === 'BLOCKER').map((x) => x.code);
};
const closeMonth = async (b: AssetBook, periodCode: string) => (await s.close.companyOf(b.bookId)).closeMonth(periodCode);

/** A company with money and a sale, and February's return approved unless it waits. */
async function company(code: string, taxpayerId: string, periods: string[], opts: { filed?: boolean } = {}) {
    const b = await s.openBook(code, taxpayerId, periods);
    await s.post(b, `${periods[0]}-02`, [{ accountCode: '503', side: 'DEBIT', amount: '5000.00' }, { accountCode: '101', side: 'CREDIT', amount: '5000.00' }]);
    await t.classify(b, 'SALES_DOCUMENT', (await t.invoice(b, buyer, `${periods[0]}-10`, 60_000)).id, 'OUT_DOM_20');
    if (opts.filed) await t.approved(b, 'VAT_RETURN', periods[0]);
    return b;
}

// ─── The worked examples ──────────────────────────────────────────────────

describe('a bill of EUR 80.00 and EUR 16.00 of VAT, in its own month', () => {
    let b: AssetBook;
    let bill: { id: string };
    beforeAll(async () => {
        b = await company('TC1', '200003016', ['2026-02', '2026-03']);
        bill = await t.bill(b, seller, '0000000101', '2026-02-24', 8_000);
    });

    it('waits for the decision, then for the year\'s share, and then says EUR 9.60', async () => {
        expect(await stateOf(bill.id)).toEqual({ state: 'UNDECIDED' });
        expect(await reasonOf(move(bill.id, 960))).toBe('ERP_TAX_TO_COST_UNDECIDED');
        await claim(b, bill.id, 'PARTIAL');
        expect(await stateOf(bill.id)).toEqual({ state: 'SHARE_MISSING' });
        expect(await reasonOf(move(bill.id, 960))).toBe('ERP_TAX_TO_COST_SHARE_MISSING');
        expect((await both(b, '2026-02')).warns).toEqual(['VAT_NOT_CLAIMED 0000000101 not known']);
        await recordShare(b);
        // Two fifths of 16.00 is claimed: 6.40. The other 9.60 is part of the price.
        expect(await stateOf(bill.id)).toEqual({ state: 'READY', amountMinor: 960, currency: 'EUR', entryDate: '2026-02-24', ownMonth: true, costAccountCode: '602', vatAccountCode: '4531' });
        expect((await both(b, '2026-02')).warns).toEqual(['VAT_NOT_CLAIMED 0000000101 960']);
        expect(await holds(b)).toEqual({ vat: 1_600, cost: 8_000 });
    });

    it('refuses another amount, an account that is not there and one a subledger keeps, and writes nothing', async () => {
        expect(await reasonOf(move(bill.id, 961))).toBe('ERP_TAX_TO_COST_CHANGED');
        expect(await reasonOf(move(bill.id, 960, '999'))).toBe('ERP_ACCOUNT_UNKNOWN');
        expect(await reasonOf(move(bill.id, 960, '401'))).toBe('ERP_POSTING_ACCOUNT_ROLE');
        expect(await reasonOf(move(bill.id, 960, '4532'))).toBe('ERP_POSTING_ACCOUNT_ROLE');
        expect(await reasonOf(move(bill.id, 960, 'not an account'))).toBe('ERP_FIELD_INVALID');
        expect(await prisma.erpSourceEvent.count({ where: { bookId: b.bookId, sourceSystem: 'ERP_BILL_TAX' } })).toBe(0);
    });

    it('is posted once however often it is asked, also by two people at the same moment', async () => {
        const two = await Promise.allSettled([move(bill.id, 960), (async () => moveErpBillTaxToCost(await t.as('owner'), bill.id, { expectedAmountMinor: 960 }))()]);
        const done = two.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
        expect(done.length).toBeGreaterThan(0);
        expect(new Set(done.map((d) => d.journalId)).size).toBe(1);
        const again = await move(bill.id, 960);
        expect(again).toMatchObject({ journalId: done[0].journalId, posted: true, replayed: true });
        expect(await prisma.erpSourceEvent.count({ where: { bookId: b.bookId, sourceSystem: 'ERP_BILL_TAX' } })).toBe(1);
        // The cost is 89.60, and the VAT account holds only the 6.40 February claims.
        expect(await holds(b)).toEqual({ vat: 640, cost: 8_960 });
        expect(await stateOf(bill.id)).toEqual({ state: 'MOVED', journalId: again.journalId, amountMinor: 960, currency: 'EUR' });
        expect(await reasonOf(move(bill.id, 640))).toBe('ERP_TAX_TO_COST_MADE');
        expect(await reasonOf(move(bill.id, 960, '603'))).toBe('ERP_TAX_TO_COST_MADE');
    });

    it('names the bill and its number, and leaves what is owed to the supplier alone', async () => {
        const event = await prisma.erpSourceEvent.findFirstOrThrow({ where: { bookId: b.bookId, sourceSystem: 'ERP_BILL_TAX' }, include: { journal: { include: { lines: { include: { account: true }, orderBy: { lineNo: 'asc' } } } } } });
        expect(event).toMatchObject({ sourceId: bill.id, documentType: 'SUPPLIER_BILL', effectType: 'TAX_TO_COST' });
        expect(event.journal?.lines.map((l) => [l.account.code, l.debitMinor, l.creditMinor])).toEqual([['602', 960, 0], ['4531', 0, 960]]);
        const owed = await prisma.erpOpenItem.findMany({ where: { bookId: b.bookId, supplierId: seller } });
        expect(owed.map((i) => Math.abs(i.signedMinor))).toEqual([9_600]);
    });

    it('leaves the month\'s return with nothing to sign, and the month closes without a word', async () => {
        const draft = await t.generate(b, 'VAT_RETURN', '2026-02');
        // Output 120.00, credit 6.40 in box 42's share.
        expect(draft).toMatchObject({ findings: [], boxes: { '40': 640 }, bridge: { differenceMinor: 0, needsSignoff: [] } });
        await t.approve(draft);
        expect(await both(b, '2026-02')).toEqual(QUIET);
        await closeMonth(b, '2026-02');
        expect(await saftObjects(b, '2026-02')).toEqual([]);
    });
});

describe('the rest of the amounts', () => {
    it('puts all of it in the cost when nothing may be claimed, and nothing when all of it is', async () => {
        const b = await company('TC2', '200003023', ['2026-02', '2026-03']);
        const none = await t.bill(b, seller, '0000000201', '2026-02-24', 8_000);
        await claim(b, none.id, 'NONE');
        await move(none.id, 1_600);
        expect(await holds(b)).toEqual({ vat: 0, cost: 9_600 });
        const all = await t.bill(b, seller, '0000000202', '2026-02-24', 1_000);
        await claim(b, all.id, 'FULL');
        expect(await stateOf(all.id)).toEqual({ state: 'NOTHING' });
        expect(await reasonOf(move(all.id, 200))).toBe('ERP_TAX_TO_COST_NOTHING');
        // Nor is there anything in a bill whose tax was a cost from the start, or that is not posted.
        const asCost = await t.bill(b, seller, '0000000203', '2026-02-24', 1_000, 2000, { post: false });
        await claim(b, asCost.id, 'NONE');
        expect(await stateOf(asCost.id)).toEqual({ state: 'NOTHING' });
        await postErpSupplierBill(await clerk(), asCost.id, { payableAccount: '401', vatRecoverable: false, expectedVersion: asCost.version });
        expect(await stateOf(asCost.id)).toEqual({ state: 'NOTHING' });
        await t.approved(b, 'VAT_RETURN', '2026-02');
        expect(await both(b, '2026-02')).toEqual(QUIET);
    });

    it('takes what stands in the books of a bill in dollars, not what its return works out', async () => {
        const b = await company('TC3', '200003030', ['2026-02', '2026-03']);
        const usd = await t.bill(b, seller, '0000000211', '2026-02-24', 10_000, 2000, { currency: 'USD', rate: '0.93', post: false });
        await postErpSupplierBill(await clerk(), usd.id, { payableAccount: '401', vatAccount: '4531', rate: '0.92', expectedVersion: usd.version });
        await claim(b, usd.id, 'PARTIAL');
        await recordShare(b);
        // 20.00 dollars of tax: 18.40 in the books at 0.92, 18.60 in the return at 0.93, of which two fifths, 7.44, is claimed.
        await move(usd.id, 1_096);
        expect(await holds(b)).toEqual({ vat: 744, cost: 9_200 + 1_096 });
        expect((await both(b, '2026-02')).warns).toEqual([]);
    });

    it('keeps the cents of four small bills: 13 of 21 each, while the return rounds the month once', async () => {
        const b = await company('TC4', '200003048', ['2026-02', '2026-03']);
        await recordShare(b);
        for (const no of ['0000000221', '0000000222', '0000000223', '0000000224']) {
            const small = await t.bill(b, seller, no, '2026-02-24', 105);
            await claim(b, small.id, 'PARTIAL');
            // Two fifths of 0.21 is 0.084: 0.08 claimed and 0.13 in the cost.
            await move(small.id, 13);
        }
        expect(await holds(b)).toEqual({ vat: 32, cost: 420 + 52 });
        // Two fifths of 0.84 is 0.34. The two cents between are the rounding a person signs, as before this entry existed.
        const draft = await t.generate(b, 'VAT_RETURN', '2026-02');
        expect(draft).toMatchObject({ boxes: { '40': 34 }, bridge: { needsSignoff: ['PARTIAL'] } });
        expect(draft.bridge.groups.find((g) => g.code === 'PARTIAL')?.differenceMinor).toBe(-2);
        await t.approve(draft);
        expect(await both(b, '2026-02')).toEqual(QUIET);
    });

    it('may go to another cost account than the bill\'s own', async () => {
        const b = await company('TC5', '200003055', ['2026-02', '2026-03']);
        const bill = await t.bill(b, seller, '0000000231', '2026-02-24', 8_000);
        await claim(b, bill.id, 'NONE');
        await move(bill.id, 1_600, '609');
        expect([await holds(b), await a.balance(b, '609')]).toEqual([{ vat: 0, cost: 8_000 }, 1_600]);
        expect(await stateOf(bill.id)).toMatchObject({ state: 'MOVED', amountMinor: 1_600 });
    });
});

// ─── Bills that came after the return ─────────────────────────────────────

describe('a bill of a month whose return is filed', () => {
    it('moved to March by a second person, closes February without a word', async () => {
        const b = await company('TD1', '200003062', ['2026-02', '2026-03'], { filed: true });
        const late = await t.bill(b, seller, '0000000301', '2026-02-24', 8_000);
        await recordShare(b);
        await moveOn(b, late.id, 'PARTIAL', '2026-02', '2026-03');
        expect(await both(b, '2026-02')).toEqual({ waits: [], warns: ['VAT_NOT_CLAIMED 0000000301 960'] });
        expect(await stateOf(late.id)).toMatchObject({ state: 'READY', amountMinor: 960, entryDate: '2026-02-24', ownMonth: true });
        await move(late.id, 960);
        expect(await both(b, '2026-02')).toEqual(QUIET);
        await closeMonth(b, '2026-02');
        // March claims its 6.40, and the year's books hold 89.60 of cost.
        const march = await t.generate(b, 'VAT_RETURN', '2026-03');
        expect(march).toMatchObject({ findings: [], boxes: { '40': 640 }, bridge: { needsSignoff: ['PRIOR_CORRECTION'] } });
        await t.approve(march);
        expect(await both(b, '2026-03')).toEqual(QUIET);
        expect(await holds(b)).toEqual({ vat: 640, cost: 8_960 });
    });

    it('claimed straight in March, stops holding February once its rest is in the cost', async () => {
        const b = await company('TD2', '200003071', ['2026-02', '2026-03'], { filed: true });
        const late = await t.bill(b, seller, '0000000311', '2026-02-24', 8_000);
        await recordShare(b);
        await claim(b, late.id, 'PARTIAL', '2026-03');
        expect(await both(b, '2026-02')).toEqual({ waits: ['VAT_MOVEMENT 960'], warns: ['VAT_NOT_CLAIMED 0000000311 960'] });
        await move(late.id, 960);
        expect(await both(b, '2026-02')).toEqual(QUIET);
        await closeMonth(b, '2026-02');
        expect((await prisma.erpFiscalPeriod.findFirstOrThrow({ where: { bookId: b.bookId, periodCode: '2026-02' } })).status).toBe('CLOSED');
    });

    it('goes to the first open month when its own is closed, and the closed month stays as it was locked', async () => {
        const b = await company('TD3', '200003087', ['2026-02', '2026-03', '2026-04'], { filed: true });
        const late = await t.bill(b, seller, '0000000321', '2026-02-24', 8_000);
        await recordShare(b);
        await moveOn(b, late.id, 'PARTIAL', '2026-02', '2026-03');
        const runId = await closeMonth(b, '2026-02');
        const locked = async () => getErpCloseRun(await t.as('owner'), b.bookId, runId);
        const before = await locked();

        expect(await stateOf(late.id)).toMatchObject({ state: 'READY', amountMinor: 960, entryDate: '2026-03-01', ownMonth: false });
        await move(late.id, 960);
        const event = await prisma.erpSourceEvent.findFirstOrThrow({ where: { bookId: b.bookId, sourceSystem: 'ERP_BILL_TAX' }, include: { journal: true } });
        expect(event.journal).toMatchObject({ entryDate: new Date('2026-03-01T00:00:00Z'), status: 'POSTED' });
        expect(await locked()).toEqual(before);
        expect((await both(b, '2026-02')).warns).toEqual([]);

        // March's return claims 6.40 of a bill February's books hold, and lists the entry as tax that may not be deducted.
        const march = await t.generate(b, 'VAT_RETURN', '2026-03');
        expect(march).toMatchObject({ findings: [], boxes: { '40': 640 } });
        await t.approve(march);
        expect(await both(b, '2026-03')).toEqual(QUIET);
        await closeMonth(b, '2026-03');
        expect(await saftObjects(b, '2026-03')).toEqual([]);
    });

    it('made in a month whose return is already approved, is explained there and is no new difference', async () => {
        const b = await company('TD4', '200003094', ['2026-02', '2026-03'], { filed: true });
        const late = await t.bill(b, seller, '0000000331', '2026-02-24', 8_000);
        await moveOn(b, late.id, 'NONE', '2026-02', '2026-03');
        await closeMonth(b, '2026-02');
        await t.approved(b, 'VAT_RETURN', '2026-03');
        expect(await both(b, '2026-03')).toEqual(QUIET);
        await move(late.id, 1_600);
        expect(await stateOf(late.id)).toMatchObject({ state: 'MOVED' });
        expect(await both(b, '2026-03')).toEqual(QUIET);
        expect(await holds(b)).toEqual({ vat: 0, cost: 9_600 });
        await closeMonth(b, '2026-03');
    });

    it('moved after its month was signed and frozen, asks for the signature again', async () => {
        const b = await company('TD5', '200003105', ['2026-02', '2026-03'], { filed: true });
        const late = await t.bill(b, seller, '0000000341', '2026-02-24', 8_000);
        await moveOn(b, late.id, 'NONE', '2026-02', '2026-03');
        const people = await s.close.companyOf(b.bookId);
        const run = await startErpCloseRun(people.owner, { bookId: b.bookId, periodCode: '2026-02', commandId: closeCommand() });
        await people.signAll(run.id);
        await freezeErpCloseRun(people.owner, b.bookId, run.id, { expectedVersion: 1 });
        const state = await stateOf(late.id);
        expect(state).toMatchObject({ state: 'READY', entryDate: '2026-02-24' });
        await move(late.id, 1_600);
        const after = await getErpCloseRun(people.owner, b.bookId, run.id);
        expect(after.items.find((i) => i.itemCode === 'VAT')?.current).toBe(false);
        expect(await both(b, '2026-02')).toEqual(QUIET);
    });
});

describe('a bill a later month claims, moved after its own return saw it', () => {
    it('with nothing claimed, is in the cost and holds February no more than before', async () => {
        const b = await company('TJ1', '200003803', ['2026-02', '2026-03']);
        const bill = await t.bill(b, seller, '0000000801', '2026-02-24', 8_000);
        await claim(b, bill.id, 'NONE', '2026-03');
        await t.approved(b, 'VAT_RETURN', '2026-02');
        expect(await both(b, '2026-02')).toEqual({ waits: [], warns: ['VAT_NOT_CLAIMED 0000000801 1600'] });
        await move(bill.id, 1_600);
        expect(await both(b, '2026-02')).toEqual(QUIET);
        await closeMonth(b, '2026-02');
    });

    it('stays put right when another share of the year is recorded, whichever came first, the bill or the return', async () => {
        const b = await company('TJ2', '200003817', ['2026-02', '2026-03']);
        const seen = await t.bill(b, seller, '0000000811', '2026-02-24', 8_000);
        await recordShare(b);
        await claim(b, seen.id, 'PARTIAL', '2026-03');
        await t.approved(b, 'VAT_RETURN', '2026-02');
        const late = await t.bill(b, seller, '0000000812', '2026-02-25', 1_000);
        await claim(b, late.id, 'PARTIAL', '2026-03');
        await move(seen.id, 960);
        await move(late.id, 120);
        expect(await both(b, '2026-02')).toEqual(QUIET);
        await recordShare(b, 5000);
        expect(await both(b, '2026-02')).toEqual(QUIET);
        expect([await stateOf(seen.id), await stateOf(late.id)]).toMatchObject([{ state: 'MOVED' }, { state: 'MOVED' }]);
    });
});

// ─── The year's end ───────────────────────────────────────────────────────

describe('December', () => {
    it('waits for every bill of the year, names them, and closes once their VAT is in the cost', async () => {
        const b = await company('TE1', '200003112', ['2026-11', '2026-12'], { filed: true });
        const november = await t.bill(b, seller, '0000000401', '2026-11-24', 8_000);
        await moveOn(b, november.id, 'NONE', '2026-11', '2026-12');
        // November says it and does not wait.
        expect(await both(b, '2026-11')).toEqual({ waits: [], warns: ['VAT_NOT_CLAIMED 0000000401 1600'] });
        await closeMonth(b, '2026-11');
        const december = await t.bill(b, seller, '0000000402', '2026-12-09', 1_000);
        await claim(b, december.id, 'PARTIAL');
        expect(await both(b, '2026-12')).toMatchObject({ waits: expect.arrayContaining(['VAT_YEAR_NOT_IN_COST 0000000401', 'VAT_YEAR_NOT_IN_COST 0000000402']), warns: [] });
        await recordShare(b);
        // What the year's own share changes is a line of December's return (ЗДДС чл. 73 ал. 8), and no entry of any bill.
        await t.classify(b, 'MANUAL', '', '', {
            sourceId: undefined, lines: undefined, subject: 'Годишна корекция', supportRef: 'Calc 2026', evidenceCodes: ['ANNUAL_CALCULATION'],
            manual: {
                register: 'PURCHASES', documentCode: '09', documentNumber: '2026', documentDay: '2026-12-31', taxPointDay: '2026-12-31',
                counterparty: { legalName: 'Tax TE1 OOD', countryCode: 'BG', vatNumber: `BG${b.taxpayerId}` }, lines: [{ taxCode: 'ADJ_ANNUAL_CREDIT', baseMinor: 0, vatMinor: 10, deduction: null }],
            },
        });
        const ended = new Date('2027-01-02T10:00:00Z');
        const draft = await t.generate(b, 'VAT_RETURN', '2026-12');
        expect(draft.findings).toEqual([]);
        await t.approve(draft, ended);
        // 16.00 of November's bill and 1.20 of December's.
        expect(await both(b, '2026-12')).toEqual({ waits: ['VAT_YEAR_NOT_IN_COST 0000000401 1720', 'VAT_YEAR_NOT_IN_COST 0000000402 1720'], warns: [] });
        expect(await reasonOf(closeMonth(b, '2026-12'))).not.toBe('resolved');
        expect(await stateOf(november.id)).toMatchObject({ state: 'READY', amountMinor: 1_600, entryDate: '2026-12-01', ownMonth: false });
        await move(november.id, 1_600);
        await move(december.id, 120);
        expect(await both(b, '2026-12')).toEqual(QUIET);
        expect(await holds(b)).toEqual({ vat: 80, cost: 9_000 + 1_720 });
        // The share is worked out again at the year's end. The bills already put right stay so.
        await recordShare(b, 5000);
        expect(await both(b, '2026-12')).toEqual(QUIET);
    });

    it('does not wait for a bill that January claims, which is known when December is closed', async () => {
        const b = await company('TE2', '200003124', ['2026-12', '2027-01'], { filed: true });
        const bill = await t.bill(b, seller, '0000000411', '2026-12-20', 8_000);
        await claim(b, bill.id, 'FULL', '2027-01');
        expect(await both(b, '2026-12')).toEqual(QUIET);
        expect(await stateOf(bill.id)).toEqual({ state: 'NOTHING' });
    });
});

describe('December, where the easy way to put it right is not there', () => {
    it('closes over a bill January\'s return tells of with nothing claimed, once it is in the cost', async () => {
        const b = await company('TK1', '200003824', ['2026-12', '2027-01']);
        const bill = await t.bill(b, seller, '0000000821', '2026-12-20', 8_000);
        await claim(b, bill.id, 'NONE', '2027-01');
        await t.approved(b, 'VAT_RETURN', '2026-12');
        expect((await vatOf(b, '2026-12')).figures.every((f) => f.differenceMinor === '0')).toBe(true);
        await move(bill.id, 1_600);
        expect(await both(b, '2026-12')).toEqual(QUIET);
    });

    it('waits also when the company left the VAT register before it, and takes the entry', async () => {
        const b = await company('TK2', '200003831', ['2026-11', '2026-12']);
        const bill = await t.bill(b, seller, '0000000831', '2026-11-20', 8_000);
        await claim(b, bill.id, 'NONE');
        await t.approved(b, 'VAT_RETURN', '2026-11');
        await closeMonth(b, '2026-11');
        const left = await draftErpAccountingPolicy(await clerk(), b.bookId, { effectiveFrom: '2026-12-01', vatStatus: 'NOT_REGISTERED', documentSeries: [{ documentKind: 'INVOICE', prefix: '', nextNumber: 1 }] });
        await decideErpAccountingPolicy(await t.as('owner'), left.id, { decision: 'APPROVE', contentHash: left.contentHash });
        expect(await both(b, '2026-12')).toEqual({ waits: ['VAT_YEAR_NOT_IN_COST 0000000831 1600'], warns: [] });
        await move(bill.id, 1_600);
        expect(await both(b, '2026-12')).toEqual(QUIET);
        expect(await holds(b)).toEqual({ vat: 0, cost: 9_600 });
        // Anything else on a VAT account is still not explained there.
        await t.bill(b, seller, '0000000832', '2026-12-05', 1_000);
        expect((await both(b, '2026-12')).waits).toEqual(['VAT_NOT_REGISTERED']);
    });

    it('names a bill taken out of every return after its tax was moved', async () => {
        const b = await company('TK3', '200003849', ['2026-12', '2027-01']);
        const bill = await t.bill(b, seller, '0000000841', '2026-12-10', 8_000);
        await recordShare(b);
        await claim(b, bill.id, 'PARTIAL');
        await move(bill.id, 960);
        expect((await both(b, '2026-12')).waits.filter((x) => x.startsWith('VAT_YEAR'))).toEqual([]);
        const out = await t.classify(b, 'SUPPLIER_BILL', bill.id, 'IN_DOM_20', { decision: 'EXCLUDE', exclusionCode: 'BOOKKEEPING_ONLY', supportRef: 'Note 1', lines: undefined });
        await decideErpTaxEntry(await t.as('controller'), out.id, { expectedVersion: out.version, outcome: 'ACCEPT' });
        expect(await stateOf(bill.id)).toMatchObject({ state: 'MOVED_OTHERWISE' });
        expect((await both(b, '2026-12')).waits).toContain('VAT_YEAR_COST_CHANGED 0000000841');
    });

    it('does not wait for what a fixed asset already carries, and says so', async () => {
        const b = await company('TK4', '200003856', ['2026-12', '2027-01'], { filed: true });
        const bill = await t.bill(b, seller, '0000000851', '2026-12-10', 100_000);
        await claim(b, bill.id, 'NONE', '2027-01');
        const moved = await move(bill.id, 20_000);
        await a.approved(b, {
            commandId: a.cmd(), label: 'Laptop', classId: b.classId, source: { kind: 'SUPPLIER_BILL', billId: bill.id }, reference: 'INV-1', acquiredOn: '2026-12-10', inServiceOn: '2026-12-10',
            components: [{ label: 'Laptop', costMinor: 120_000 }],
        });
        await claim(b, bill.id, 'FULL', '2027-01');
        expect(await stateOf(bill.id)).toMatchObject({ state: 'KEPT_BY_ASSET', amountMinor: 20_000 });
        expect(await reasonOf(move(bill.id, 20_000))).toBe('ERP_TAX_TO_COST_IN_ASSET');
        expect(await reasonOf(reverseErpJournal(await clerk(), moved.journalId, { commandId: t.cmd(), entryDate: '2026-12-25' }))).toBe('ERP_TAX_TO_COST_IN_ASSET');
        const december = await both(b, '2026-12');
        expect(december.waits.filter((x) => x.startsWith('VAT_YEAR'))).toEqual([]);
        expect(december.warns).toEqual(['VAT_COST_IN_ASSET 0000000851 not known']);
    });
});

// ─── Changing one's mind ──────────────────────────────────────────────────

describe('an entry already made', () => {
    it('is taken back like any other and made again, and holds the bill\'s own entry meanwhile', async () => {
        const b = await company('TF1', '200003137', ['2026-02', '2026-03']);
        const bill = await t.bill(b, seller, '0000000501', '2026-02-20', 8_000);
        await claim(b, bill.id, 'NONE');
        const first = await move(bill.id, 1_600);
        const posting = await prisma.erpJournal.findFirstOrThrow({ where: { bookId: b.bookId, source: { sourceSystem: 'ERP_BILLS', sourceId: bill.id } } });
        expect(await reasonOf(reverseErpJournal(await clerk(), posting.id, { commandId: t.cmd(), entryDate: '2026-02-25' }))).toBe('ERP_TAX_TO_COST_STANDS');

        // Decided otherwise after the entry: the close says it, and nothing is moved until that entry is gone.
        await claim(b, bill.id, 'FULL');
        expect(await stateOf(bill.id)).toMatchObject({ state: 'MOVED_OTHERWISE', journalId: first.journalId, amountMinor: 1_600 });
        expect((await both(b, '2026-02')).warns).toEqual(['VAT_COST_CHANGED 0000000501 not known']);
        expect(await reasonOf(move(bill.id, 1_600))).toBe('ERP_TAX_TO_COST_TAKE_BACK');
        await takeBack(first.journalId, '2026-02-25');
        expect(await stateOf(bill.id)).toEqual({ state: 'NOTHING' });
        expect(await holds(b)).toEqual({ vat: 1_600, cost: 8_000 });

        await recordShare(b);
        await claim(b, bill.id, 'PARTIAL');
        const second = await move(bill.id, 960);
        expect(second).toMatchObject({ posted: true, replayed: false });
        expect(second.journalId).not.toBe(first.journalId);
        expect(await holds(b)).toEqual({ vat: 640, cost: 8_960 });

        // Both gone, the bill's own entry goes too, and nothing is left behind.
        await takeBack(second.journalId, '2026-02-26');
        const back = await reverseErpJournal(await clerk(), posting.id, { commandId: t.cmd(), entryDate: '2026-02-26' });
        expect(await reasonOf(move(bill.id, 960))).toBe('ERP_TAX_TO_COST_BILL_REVERSED');
        await postErpJournal(await t.as('controller'), back.id, { expectedVersion: back.version });
        expect(await stateOf(bill.id)).toEqual({ state: 'NOTHING' });
        expect(await holds(b)).toEqual({ vat: 0, cost: 0 });
    });

    it('is taken back in the first open month only, and made again no earlier, so that no month holds it twice', async () => {
        const b = await company('TF5', '200004602', ['2026-02', '2026-03']);
        const bill = await t.bill(b, seller, '0000000541', '2026-02-10', 8_000);
        await claim(b, bill.id, 'NONE');
        const first = await move(bill.id, 1_600);
        const inMarch = () => ({ commandId: t.cmd(), entryDate: '2026-03-02' });
        expect(await reasonOf(reverseErpJournal(await clerk(), first.journalId, inMarch()))).toBe('ERP_TAX_TO_COST_REVERSE_MONTH');
        // February closes, so March is the first open month.
        await t.approved(b, 'VAT_RETURN', '2026-02');
        await closeMonth(b, '2026-02');
        await takeBack(first.journalId, '2026-03-02');
        expect(await stateOf(bill.id)).toMatchObject({ state: 'READY', amountMinor: 1_600, entryDate: '2026-03-01', ownMonth: false });
        // February opens again. It still holds the first entry, so the next one stays in March.
        const february = await prisma.erpFiscalPeriod.findFirstOrThrow({ where: { bookId: b.bookId, periodCode: '2026-02' } });
        const asked = await requestErpPeriodReopening(await t.as('owner'), { bookId: b.bookId, periodCode: '2026-02', periodVersion: february.version, requestCode: 'LATE_DOCUMENT', evidenceReference: 'NOTE-1', commandId: closeCommand() });
        await decideErpPeriodReopening(await t.as('controller'), b.bookId, asked.id, { expectedVersion: asked.version, decision: 'APPROVE' });
        expect(await stateOf(bill.id)).toMatchObject({ state: 'READY', entryDate: '2026-03-01', ownMonth: false });
        await move(bill.id, 1_600);
        expect(await holds(b)).toEqual({ vat: 0, cost: 9_600 });
    });

    it('is not written over what somebody else did between the look and the entry', async () => {
        const b = await company('TF4', '200003500', ['2026-02', '2026-03'], { filed: true });
        const bill = await t.bill(b, seller, '0000000531', '2026-02-20', 8_000);
        await recordShare(b);
        await moveOn(b, bill.id, 'NONE', '2026-02', '2026-03');
        // The bill is decided again: 9.60 is left now, and not 16.00.
        mockMeanwhile.act = () => moveOn(b, bill.id, 'PARTIAL', '2026-02', '2026-03');
        expect(await reasonOf(move(bill.id, 1_600))).toBe('ERP_TAX_TO_COST_CHANGED');
        // Its month is closed: the entry would stand on another day than the one shown.
        mockMeanwhile.act = () => closeMonth(b, '2026-02');
        expect(await reasonOf(move(bill.id, 960))).toBe('ERP_TAX_TO_COST_CHANGED');
        expect(await holds(b)).toEqual({ vat: 1_600, cost: 8_000 });
        expect(await move(bill.id, 960)).toMatchObject({ posted: true });
    });

    it('on an account two people keep, waits for the second one and is not in the cost before', async () => {
        const b = await company('TF2', '200003144', ['2026-02', '2026-03']);
        const cost = await prisma.erpAccount.findFirstOrThrow({ where: { bookId: b.bookId, code: '609' } });
        await updateErpAccount(await t.as('owner'), cost.id, { expectedVersion: cost.version, restricted: true });
        const bill = await t.bill(b, seller, '0000000511', '2026-02-20', 8_000);
        await claim(b, bill.id, 'NONE');
        const made = await move(bill.id, 1_600, '609');
        expect(made).toMatchObject({ posted: false, replayed: false });
        expect(await move(bill.id, 1_600, '609')).toEqual({ ...made, replayed: true });
        expect(await stateOf(bill.id)).toMatchObject({ state: 'WAITS_FOR_SECOND_PERSON', journalId: made.journalId, amountMinor: 1_600 });
        expect((await both(b, '2026-02')).warns).toEqual(['VAT_NOT_CLAIMED 0000000511 1600']);
        const draft = await prisma.erpJournal.findUniqueOrThrow({ where: { id: made.journalId } });
        await postErpJournal(await t.as('controller'), draft.id, { expectedVersion: draft.version });
        expect(await stateOf(bill.id)).toMatchObject({ state: 'MOVED' });
        expect((await both(b, '2026-02')).warns).toEqual([]);
    });

    it('is not made while no month is open', async () => {
        const b = await company('TF3', '200003151', ['2026-02'], { filed: true });
        const bill = await t.bill(b, seller, '0000000521', '2026-02-20', 8_000);
        const held = await claim(b, bill.id, 'NONE', '2026-02');
        await decideErpTaxEntry(await t.as('controller'), held.id, { expectedVersion: held.version, outcome: 'ACCEPT', correctionBasis: 'DISCOVERY_PERIOD', periodCode: '2026-03' });
        await closeMonth(b, '2026-02');
        expect(await stateOf(bill.id)).toEqual({ state: 'NO_OPEN_MONTH' });
        expect(await reasonOf(move(bill.id, 1_600))).toBe('ERP_TAX_TO_COST_NO_OPEN_MONTH');
    });
});

// ─── A fixed asset ────────────────────────────────────────────────────────

describe('an asset bought with VAT that may not be deducted', () => {
    it('takes the VAT into its cost once it is moved, no more, and then keeps it there', async () => {
        const b = await company('TG1', '200003169', ['2026-02', '2026-03']);
        const bill = await t.bill(b, seller, '0000000601', '2026-02-10', 100_000);
        await claim(b, bill.id, 'NONE');
        const draft = (costMinor: number) => ({
            commandId: a.cmd(), label: 'Laptop', classId: b.classId, source: { kind: 'SUPPLIER_BILL' as const, billId: bill.id }, reference: 'INV-1', acquiredOn: '2026-02-10', inServiceOn: '2026-02-10',
            components: [{ label: 'Laptop', costMinor }],
        });
        expect(await reasonOf(a.approved(b, draft(120_000)))).toBe('ERP_ASSET_ABOVE_SOURCE');
        const moved = await move(bill.id, 20_000);
        expect(await reasonOf(a.approved(b, draft(120_001)))).toBe('ERP_ASSET_ABOVE_SOURCE');
        const asset = await a.approved(b, draft(120_000));
        expect(asset).toMatchObject({ assetStatus: 'ACTIVE', costMinor: '120000' });
        // 1,200.00 left the bill's account for the asset's.
        expect([await a.balance(b, '602'), await a.balance(b, '204'), await a.balance(b, '4531')]).toEqual([0, 120_000, 0]);
        expect(await reasonOf(reverseErpJournal(await clerk(), moved.journalId, { commandId: t.cmd(), entryDate: '2026-02-25' }))).toBe('ERP_TAX_TO_COST_IN_ASSET');
    });

    it('is held to the same by the database itself', async () => {
        const b = await company('TG2', '200003176', ['2026-02', '2026-03']);
        const bill = await t.bill(b, seller, '0000000611', '2026-02-10', 100_000);
        await claim(b, bill.id, 'NONE');
        const draft = async (costMinor: number) => draftErpAsset(await clerk(), b.bookId, {
            commandId: a.cmd(), label: 'Laptop', classId: b.classId, source: { kind: 'SUPPLIER_BILL', billId: bill.id }, reference: 'INV-1', acquiredOn: '2026-02-10', inServiceOn: '2026-02-10',
            components: [{ label: 'Laptop', costMinor }],
        });
        const submit = (id: string) => prisma.fixedAsset.update({ where: { id }, data: { assetStatus: 'PENDING_APPROVAL', submittedAt: new Date(), version: 2 } });
        const first = await move(bill.id, 20_000);
        const [whole, above] = [await draft(120_000), await draft(1)];
        await takeBack(first.journalId, '2026-02-25');
        await expect(submit(whole.id)).rejects.toThrow('ERP_ASSET_ABOVE_SOURCE');
        await move(bill.id, 20_000);
        await submit(whole.id);
        await expect(submit(above.id)).rejects.toThrow('ERP_ASSET_ABOVE_SOURCE');
    });
});

// ─── Who may ──────────────────────────────────────────────────────────────

describe('the door', () => {
    it('is closed to a reader, a key, an agent and another workspace', async () => {
        const b = await company('TH1', '200003183', ['2026-02', '2026-03']);
        const bill = await t.bill(b, seller, '0000000701', '2026-02-20', 8_000);
        await claim(b, bill.id, 'NONE');
        const ask = (ctx: Awaited<ReturnType<typeof clerk>>) => moveErpBillTaxToCost(ctx, bill.id, { expectedAmountMinor: 1_600 });
        await expect(ask(await t.as('reader'))).rejects.toMatchObject({ status: 403 });
        await expect(ask({ ...(await clerk()), apiKeyId: 'key-1' })).rejects.toMatchObject({ status: 403 });
        await expect(ask({ ...(await clerk()), agentId: 'agent-1' })).rejects.toMatchObject({ status: 403 });
        await expect(ask(await s.w.ctxOf(s.w.T2, 'owner2'))).rejects.toMatchObject({ status: 404 });
        await expect(getErpBillTaxToCost(await s.w.ctxOf(s.w.T2, 'owner2'), bill.id)).rejects.toMatchObject({ status: 404 });
        expect(await getErpBillTaxToCost(await t.as('reader'), bill.id)).toMatchObject({ state: 'READY', amountMinor: 1_600 });
        expect(await prisma.erpSourceEvent.count({ where: { bookId: b.bookId, sourceSystem: 'ERP_BILL_TAX' } })).toBe(0);
    });
});
