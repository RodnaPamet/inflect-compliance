/** Depreciation, the register and changes at their edges: late months, disposals, sums that must balance. */
import { chargedAfter, forecastAfter, scheduleIn, splitByShares, type AssetSchedule } from '@/lib/erp/assets/depreciation';
import { planAssetEvent, type FixedAssetChange } from '@/lib/erp/assets/events';
import {
    assetWrittenOff, componentWrittenOff, creditLine, debitLine, depreciationPostings, lastChargedPeriod, mergePostingLines, openingWrittenOff, rollForward, sharesIn,
    type AssetFacts, type ComponentFacts,
} from '@/lib/erp/assets/register';

const book = (over: Partial<AssetSchedule> = {}): AssetSchedule => ({
    purpose: 'BOOK', revision: 1, depreciableMinor: 120_000, residualMinor: 0, lifeMonths: 12, annualRateBp: null, priorMinor: 0, firstPeriod: '2026-02', ...over,
});
const tax = (over: Partial<AssetSchedule> = {}): AssetSchedule => ({
    purpose: 'TAX', revision: 1, depreciableMinor: 120_000, residualMinor: 0, lifeMonths: null, annualRateBp: 3_000, priorMinor: 0, firstPeriod: '2026-01', ...over,
});
/** Charged through March: two months of accounting, three of tax. */
const component = (over: Partial<ComponentFacts> = {}): ComponentFacts => ({
    id: 'c1', componentNo: 1, label: 'Machine', costMinor: 120_000, impairedMinor: 0, lastChargedPeriod: '2026-03', charged: { BOOK: 20_000, TAX: 9_000 },
    schedules: [book(), tax()], ...over,
});
const accounts = { costAccount: '204', accumulatedAccount: '2414', expenseAccount: '603', impairmentAccount: '608', gainAccount: '709', lossAccount: '609' };
const whole = { costCenter: null, department: null, shareBp: 10_000 };
const asset = (over: Partial<AssetFacts> = {}): AssetFacts => ({
    id: 'a1', assetNumber: 1, version: 1, accounts, costMinor: 120_000, inServiceOn: '2026-01-15', recognisedOn: '2026-01-15', disposedOn: null,
    components: [component()], allocations: [{ revision: 1, fromPeriod: '2026-01', shares: [whole] }], ...over,
});
function planned(facts: AssetFacts, change: FixedAssetChange, day = '2026-03-31') {
    const plan = planAssetEvent(facts, change, day);
    if ('refused' in plan) throw new Error(plan.refused);
    return plan;
}

describe('a schedule', () => {
    it('charges in one month where no life is known, and nothing in tax where no rate is', () => {
        expect(chargedAfter(book({ lifeMonths: null }), 120_000, 1)).toBe(120_000);
        expect(chargedAfter(tax({ annualRateBp: null }), 120_000, 12)).toBe(0);
        expect(chargedAfter(book(), 120_000, 0)).toBe(0);
    });
    it('is the newest revision that has begun, in whatever order they are stored', () => {
        const [first, second] = [book(), book({ revision: 2, firstPeriod: '2026-06' })];
        expect(scheduleIn([second, first], 'BOOK', '2026-06')).toBe(second);
        expect(scheduleIn([second, first], 'BOOK', '2026-05')).toBe(first);
        expect(scheduleIn([first, second], 'TAX', '2026-06')).toBeNull();
    });
});

describe('the months still to come', () => {
    it('has none without a schedule of the kind, or once everything is written off', () => {
        expect(forecastAfter([tax()], 'BOOK', 120_000, '2026-01', 0, 12)).toEqual({ months: [], truncated: false });
        expect(forecastAfter([book()], 'BOOK', 120_000, '2026-03', 120_000, 12)).toEqual({ months: [], truncated: false });
    });
    it('starts at the first month of the earliest revision, in whatever order they are stored', () => {
        const later = book({ revision: 2, firstPeriod: '2026-03', priorMinor: 10_000, depreciableMinor: 110_000, lifeMonths: 2 });
        const { months } = forecastAfter([later, book()], 'BOOK', 120_000, '2025-06', 0, 12);
        expect(months).toEqual([
            { periodCode: '2026-02', amountMinor: 10_000, cumulativeMinor: 10_000 }, { periodCode: '2026-03', amountMinor: 55_000, cumulativeMinor: 65_000 },
            { periodCode: '2026-04', amountMinor: 55_000, cumulativeMinor: 120_000 },
        ]);
    });
    it('catches up in the first month and says when it stops early', () => {
        // One euro at 0.01% a year takes ten thousand years: the forecast stops after a hundred and says so.
        const slow = forecastAfter([tax({ annualRateBp: 1, depreciableMinor: 100, residualMinor: 0, priorMinor: 0 })], 'TAX', 100, '2026-01', 0, 120);
        expect(slow).toEqual({ months: [{ periodCode: '2125-12', amountMinor: 1, cumulativeMinor: 1 }], truncated: true });
        expect(forecastAfter([book()], 'BOOK', 120_000, '2026-03', 0, 2)).toEqual({
            months: [{ periodCode: '2026-04', amountMinor: 30_000, cumulativeMinor: 30_000 }, { periodCode: '2026-05', amountMinor: 10_000, cumulativeMinor: 40_000 }], truncated: true,
        });
    });
    it('leaves out a month too small to charge a cent', () => {
        const { months } = forecastAfter([book({ depreciableMinor: 2, lifeMonths: 4 })], 'BOOK', 2, '2026-01', 0, 12);
        expect(months.map((m) => m.periodCode)).toEqual(['2026-03', '2026-05']);
    });
});

describe('shares of a cost', () => {
    const share = (shareBp: number) => ({ ...whole, shareBp });
    it.each([
        ['an equal split gives the odd cent to the first', 101, [5_000, 5_000], [51, 50]],
        ['the larger remainder comes first', 10, [3_300, 6_700], [3, 7]],
        ['the largest remainder first, wherever it stands', 100, [1_010, 1_080, 7_910], [10, 11, 79]],
        ['nothing to split', 0, [5_000, 5_000], [0, 0]],
    ])('%s', (_name, amount, shares, expected) => {
        expect(splitByShares(amount, shares.map(share))).toEqual(expected);
    });
    it('are the newest ones that have begun, else the first', () => {
        const shares = (costCenter: string) => [{ ...whole, costCenter }];
        const a = asset({ allocations: [{ revision: 3, fromPeriod: '2026-05', shares: shares('C') }, { revision: 2, fromPeriod: '2026-03', shares: shares('B') }, { revision: 1, fromPeriod: '2026-02', shares: shares('A') }] });
        expect(sharesIn(a, '2026-06')[0].costCenter).toBe('C');
        expect(sharesIn(a, '2026-04')[0].costCenter).toBe('B');
        // A month before every allocation reads the first one stored.
        expect(sharesIn(a, '2026-01')[0].costCenter).toBe('C');
    });
});

describe('what is written off', () => {
    it('counts impairment in accounting only, and what was written off before', () => {
        const c = component({ impairedMinor: 5_000, schedules: [book({ priorMinor: 1_000 }), book({ revision: 2, priorMinor: 90_000 }), tax({ priorMinor: 700 })] });
        expect([openingWrittenOff(c, 'BOOK'), componentWrittenOff(c, 'BOOK'), componentWrittenOff(c, 'TAX')]).toEqual([1_000, 26_000, 9_700]);
        expect(assetWrittenOff(asset({ components: [c, component({ id: 'c2' })] }), 'BOOK')).toBe(46_000);
        expect(openingWrittenOff(component({ schedules: [] }), 'TAX')).toBe(0);
    });
    it('names the newest month charged over the components', () => {
        const parts = (...periods: Array<string | null>) => asset({ components: periods.map((lastChargedPeriod, i) => component({ id: `c${i}`, lastChargedPeriod })) });
        expect(lastChargedPeriod(parts('2026-02', null, '2026-04', '2026-03'))).toBe('2026-04');
        expect(lastChargedPeriod(parts(null))).toBeNull();
    });
});

describe('a batch\'s journal', () => {
    it('leaves out an asset with a tax line only, and adds components of one asset together', () => {
        const idle = asset({ id: 'a2', assetNumber: 2 });
        const lines = [
            { assetId: 'a1', purpose: 'BOOK' as const, amountMinor: 600 }, { assetId: 'a1', purpose: 'BOOK' as const, amountMinor: 400 }, { assetId: 'a2', purpose: 'TAX' as const, amountMinor: 9 },
        ];
        expect(depreciationPostings([asset(), idle], lines, '2026-03')).toEqual([debitLine('603', 1_000), creditLine('2414', 1_000)]);
    });
    it('puts debits first, then accounts and dimensions in order', () => {
        const at = (accountCode: string, costCenter: string | null) => ({ ...debitLine(accountCode, 1), costCenter });
        const merged = mergePostingLines([creditLine('204', 3), at('609', null), at('603', 'B'), at('603', 'A')]);
        expect(merged.map((l) => [l.side, l.accountCode, l.costCenter])).toEqual([['DEBIT', '603', 'A'], ['DEBIT', '603', 'B'], ['DEBIT', '609', null], ['CREDIT', '204', null]]);
    });
});

describe('how the register moved', () => {
    it('counts only the window\'s own charge and impairment of an asset held before', () => {
        const [row] = rollForward([asset()], [asset({ components: [component({ charged: { BOOK: 30_000, TAX: 12_000 }, impairedMinor: 4_000 })] })], '2026-04-01', '2026-04-30');
        expect(row).toMatchObject({ openingAccumulatedMinor: 20_000, chargedMinor: 10_000, impairedMinor: 4_000, closingAccumulatedMinor: 34_000, additionsMinor: 0, disposalsMinor: 0, agrees: true });
    });
    it('brings in what an added asset had written off before', () => {
        const taken = asset({ recognisedOn: '2026-04-01', components: [component({ charged: { BOOK: 0, TAX: 0 }, schedules: [book({ priorMinor: 7_000 })] })] });
        const [row] = rollForward([], [taken], '2026-04-01', '2026-04-30');
        expect(row).toMatchObject({ openingCostMinor: 0, additionsMinor: 120_000, broughtInMinor: 7_000, chargedMinor: 0, closingAccumulatedMinor: 7_000, agrees: true });
    });
    it('adds and releases an asset bought and sold in one window', () => {
        const [row] = rollForward([], [asset({ recognisedOn: '2026-04-01', disposedOn: '2026-04-30' })], '2026-04-01', '2026-04-30');
        expect(row).toMatchObject({ additionsMinor: 120_000, disposalsMinor: 120_000, closingCostMinor: 0, chargedMinor: 20_000, releasedMinor: 20_000, closingAccumulatedMinor: 0, agrees: true });
    });
    it('counts nothing of an asset gone before the window or not yet there', () => {
        const rows = rollForward([asset({ disposedOn: '2026-03-31' })], [asset({ disposedOn: '2026-03-31' }), asset({ id: 'a2', recognisedOn: '2026-05-01' })], '2026-04-01', '2026-04-30');
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ openingCostMinor: 0, additionsMinor: 0, disposalsMinor: 0, closingCostMinor: 0, chargedMinor: 0, agrees: true });
    });
    it('says when the balances and the movements tell two stories', () => {
        const recosted = asset({ costMinor: 130_000 });
        expect(rollForward([asset()], [recosted], '2026-04-01', '2026-04-30')[0]).toMatchObject({ openingCostMinor: 120_000, closingCostMinor: 130_000, agrees: false });
        const rewritten = asset({ components: [component({ schedules: [book({ priorMinor: 500 }), tax()] })] });
        expect(rollForward([asset()], [rewritten], '2026-04-01', '2026-04-30')[0]).toMatchObject({ openingAccumulatedMinor: 20_000, closingAccumulatedMinor: 20_500, agrees: false });
    });
    it('keeps one row per pair of accounts, in order', () => {
        const other = asset({ id: 'a2', accounts: { ...accounts, costAccount: '201', accumulatedAccount: '2411' } });
        const rows = rollForward([], [asset(), other, asset({ id: 'a3' })], '2026-04-01', '2026-04-30');
        expect(rows.map((r) => [r.costAccount, r.closingCostMinor])).toEqual([['201', 120_000], ['204', 240_000]]);
    });
});

describe('a change to an asset', () => {
    it('scraps it for nothing: the whole carrying amount is lost', () => {
        const { content, postings } = planned(asset(), { kind: 'DISPOSAL', proceedsMinor: 0, proceedsAccount: null });
        expect(content.disposal).toEqual({
            costMinor: 120_000, writtenOffMinor: 20_000, carryingMinor: 100_000, proceedsMinor: 0, proceedsAccount: null, gainMinor: 0, lossMinor: 100_000, taxCarryingMinor: 111_000,
        });
        expect(postings).toEqual([debitLine('2414', 20_000), debitLine('609', 100_000), creditLine('204', 120_000)]);
    });
    it('sells it at its carrying amount with no result to post', () => {
        const { content, postings } = planned(asset(), { kind: 'DISPOSAL', proceedsMinor: 100_000, proceedsAccount: '411' });
        expect(content.disposal).toMatchObject({ gainMinor: 0, lossMinor: 0 });
        expect(postings).toEqual([debitLine('2414', 20_000), debitLine('411', 100_000), creditLine('204', 120_000)]);
    });
    it('lowers a residual value an impairment leaves no room for', () => {
        const facts = asset({ components: [component({ schedules: [book({ depreciableMinor: 90_000, residualMinor: 30_000 }), tax()], charged: { BOOK: 15_000, TAX: 9_000 } })] });
        const { content } = planned(facts, { kind: 'IMPAIRMENT', components: [{ componentNo: 1, amountMinor: 80_000 }] });
        expect(content.components[0]).toMatchObject({ priorMinor: 95_000, residualMinor: 25_000, depreciableMinor: 0, lifeMonths: 10 });
    });
    it('keeps at least one month of life, and lists components in order', () => {
        const spent = (componentNo: number) => component({
            id: `c${componentNo}`, componentNo, schedules: [book({ lifeMonths: 2, depreciableMinor: 20_000, residualMinor: 100_000 }), tax()],
        });
        const { content, postings } = planned(asset({ components: [spent(1), spent(2)], costMinor: 240_000 }), {
            kind: 'IMPAIRMENT', components: [{ componentNo: 2, amountMinor: 1_000 }, { componentNo: 1, amountMinor: 500 }],
        });
        expect(content.components.map((c) => [c.componentNo, c.impairedMinor, c.lifeMonths])).toEqual([[1, 500, 1], [2, 1_000, 1]]);
        expect(content.impairmentMinor).toBe(1_500);
        expect(postings).toEqual([debitLine('608', 1_500), creditLine('2414', 1_500)]);
    });
    it('keeps the first month of a schedule that has not begun', () => {
        const waiting = asset({ components: [component({ schedules: [book({ firstPeriod: '2026-09' })], charged: { BOOK: 0, TAX: 0 }, lastChargedPeriod: null })] });
        const { content } = planned(waiting, { kind: 'ESTIMATE', components: [{ componentNo: 1, remainingLifeMonths: 24, residualMinor: 0 }] });
        expect(content.components[0]).toMatchObject({ firstPeriod: '2026-09', lifeMonths: 24, depreciableMinor: 120_000 });
    });
    it('gives a component with no accounting schedule figures from the next month', () => {
        const bare = asset({ components: [component({ schedules: [], charged: { BOOK: 0, TAX: 0 }, lastChargedPeriod: null })] });
        const { content } = planned(bare, { kind: 'IMPAIRMENT', components: [{ componentNo: 1, amountMinor: 20_000 }] });
        expect(content.components[0]).toMatchObject({ firstPeriod: '2026-04', residualMinor: 0, depreciableMinor: 100_000, lifeMonths: 1 });
    });
    it('refuses a residual value above what is left, naming the component', () => {
        expect(planAssetEvent(asset(), { kind: 'ESTIMATE', components: [{ componentNo: 1, remainingLifeMonths: 5, residualMinor: 100_001 }] }, '2026-03-31')).toEqual({
            refused: 'RESIDUAL_ABOVE_CARRYING', componentNo: 1,
        });
    });

    const shares = [{ costCenter: 'A', department: null, shareBp: 4_000 }, { costCenter: 'B', department: 'X', shareBp: 6_000 }];
    const shared = asset({ allocations: [{ revision: 1, fromPeriod: '2026-01', shares }] });
    it('refuses a transfer to the shares in force', () => {
        // Stored shares come back with their fields in another order.
        const again = shares.map(({ costCenter, department, shareBp }) => ({ shareBp, department, costCenter }));
        expect(planAssetEvent(shared, { kind: 'TRANSFER', shares: again }, '2026-04-01')).toEqual({ refused: 'NOTHING_CHANGES' });
    });
    it.each([
        ['another cost centre', [{ ...shares[0], costCenter: 'C' }, shares[1]]],
        ['another department', [shares[0], { ...shares[1], department: 'Y' }]],
        ['another split', [{ ...shares[0], shareBp: 5_000 }, { ...shares[1], shareBp: 5_000 }]],
        ['fewer shares', [{ ...shares[0], shareBp: 10_000 }]],
    ])('takes a transfer to %s', (_name, to) => {
        expect(planned(shared, { kind: 'TRANSFER', shares: to }, '2026-04-01').content).toEqual({
            fromPeriod: '2026-04', shares: to, components: [], impairmentMinor: 0, disposal: null,
        });
    });
    it('transfers an asset nothing was charged on yet', () => {
        const fresh = asset({ components: [component({ lastChargedPeriod: null, charged: { BOOK: 0, TAX: 0 } })] });
        expect(planned(fresh, { kind: 'TRANSFER', shares }, '2026-01-20').content.fromPeriod).toBe('2026-01');
    });
});
