/** The register's balances, batches, roll-forward and changes: pure rules (Inflect Business P18.1). */
import { planAssetEvent } from '@/lib/erp/assets/events';
import {
    depreciationPostings, dueLines, mergePostingLines, registerBalances, rollForward, type AssetFacts, type ComponentFacts,
} from '@/lib/erp/assets/register';

const accounts = { costAccount: '204', accumulatedAccount: '2414', expenseAccount: '603', impairmentAccount: '608', gainAccount: '709', lossAccount: '609' };
const component = (over: Partial<ComponentFacts> = {}): ComponentFacts => ({
    id: 'c1', componentNo: 1, label: 'Machine', costMinor: 120_000, impairedMinor: 0, lastChargedPeriod: null, charged: { BOOK: 0, TAX: 0 },
    schedules: [
        { purpose: 'BOOK', revision: 1, depreciableMinor: 120_000, residualMinor: 0, lifeMonths: 12, annualRateBp: null, priorMinor: 0, firstPeriod: '2026-02' },
        { purpose: 'TAX', revision: 1, depreciableMinor: 120_000, residualMinor: 0, lifeMonths: null, annualRateBp: 3000, priorMinor: 0, firstPeriod: '2026-01' },
    ],
    ...over,
});
const asset = (over: Partial<AssetFacts> = {}): AssetFacts => ({
    id: 'a1', assetNumber: 1, version: 3, accounts, costMinor: 120_000, inServiceOn: '2026-01-15', recognisedOn: '2026-01-15', disposedOn: null,
    components: [component()], allocations: [{ revision: 1, fromPeriod: '2026-01', shares: [{ costCenter: null, department: null, shareBp: 10_000 }] }], ...over,
});
/** Charged through a month, as posted batches leave it. */
const charged = (months: number, lastChargedPeriod: string) => component({ charged: { BOOK: months * 10_000, TAX: (months + 1) * 3_000 }, lastChargedPeriod });
const balanced = (lines: ReadonlyArray<{ side: string; amountMinor: number }>) => lines.reduce((n, l) => n + (l.side === 'DEBIT' ? l.amountMinor : -l.amountMinor), 0);

describe('a month\'s batch', () => {
    it('charges both schedules and posts accounting only', () => {
        const lines = dueLines([asset()], '2026-02');
        expect(lines.map((l) => [l.purpose, l.amountMinor, l.cumulativeMinor])).toEqual([['BOOK', 10_000, 10_000], ['TAX', 6_000, 6_000]]);
        expect(depreciationPostings([asset()], lines, '2026-02')).toEqual([
            { accountCode: '603', side: 'DEBIT', amountMinor: 10_000, costCenter: null, department: null },
            { accountCode: '2414', side: 'CREDIT', amountMinor: 10_000, costCenter: null, department: null },
        ]);
    });
    it('asks nothing more in a month before the last one charged', () => {
        expect(dueLines([asset({ components: [charged(1, '2026-02')] })], '2026-01')).toEqual([]);
    });
    it('is due nothing once charged, or for an asset that left', () => {
        expect(dueLines([asset({ components: [charged(1, '2026-02')] })], '2026-02')).toEqual([]);
        expect(dueLines([asset({ disposedOn: '2026-02-20' })], '2026-02')).toEqual([]);
        expect(dueLines([asset({ recognisedOn: '2026-03-01' })], '2026-02')).toEqual([]);
    });
    it('shares the charge by the allocation of the month and balances', () => {
        const two = asset({ allocations: [
            { revision: 1, fromPeriod: '2026-01', shares: [{ costCenter: null, department: null, shareBp: 10_000 }] },
            { revision: 2, fromPeriod: '2026-03', shares: [{ costCenter: 'A', department: null, shareBp: 3_333 }, { costCenter: 'B', department: 'X', shareBp: 6_667 }] },
        ] });
        const lines = dueLines([two], '2026-03');
        const postings = depreciationPostings([two], lines, '2026-03');
        expect(postings.map((l) => [l.accountCode, l.costCenter, l.amountMinor])).toEqual([['603', 'A', 6_666], ['603', 'B', 13_334], ['2414', null, 20_000]]);
        expect(balanced(postings)).toBe(0);
    });
    it('merges lines on one account and drops zero', () => {
        const l = { accountCode: '603', side: 'DEBIT' as const, costCenter: null, department: null };
        expect(mergePostingLines([{ ...l, amountMinor: 1 }, { ...l, amountMinor: 0 }, { ...l, amountMinor: 2 }])).toEqual([{ ...l, amountMinor: 3 }]);
    });
});

describe('balances and the roll-forward', () => {
    it('holds the cost against what was written off, impairment included', () => {
        const a = asset({ components: [{ ...charged(2, '2026-03'), impairedMinor: 5_000 }] });
        expect([...registerBalances([a], '2026-03-31')]).toEqual([['204', 120_000], ['2414', -25_000]]);
        expect([...registerBalances([a], '2026-01-14')]).toEqual([]);
    });
    it('explains opening, additions, charge and disposal', () => {
        const before = [asset()];
        const added = asset({ id: 'a2', assetNumber: 2, recognisedOn: '2026-03-05', costMinor: 120_000, components: [component({ id: 'c2' })] });
        const after = [asset({ components: [charged(2, '2026-03')], disposedOn: '2026-03-31' }), added];
        const [row] = rollForward(before, after, '2026-02-01', '2026-03-31');
        expect(row).toMatchObject({
            openingCostMinor: 120_000, additionsMinor: 120_000, disposalsMinor: 120_000, closingCostMinor: 120_000,
            openingAccumulatedMinor: 0, chargedMinor: 20_000, releasedMinor: 20_000, closingAccumulatedMinor: 0, agrees: true,
        });
    });
});

describe('a change to an asset', () => {
    const current = asset({ components: [charged(2, '2026-03')] });
    it('waits for the month\'s depreciation and never goes back before a charged month', () => {
        expect(planAssetEvent(asset(), { kind: 'DISPOSAL', proceedsMinor: 0, proceedsAccount: null }, '2026-03-10')).toEqual({ refused: 'DEPRECIATION_DUE' });
        expect(planAssetEvent(current, { kind: 'DISPOSAL', proceedsMinor: 0, proceedsAccount: null }, '2026-02-10')).toEqual({ refused: 'PERIOD_ALREADY_CHARGED' });
    });
    it('disposes at a loss and at a gain, balanced', () => {
        const loss = planAssetEvent(current, { kind: 'DISPOSAL', proceedsMinor: 60_000, proceedsAccount: '411' }, '2026-03-20');
        if ('refused' in loss) throw new Error(loss.refused);
        expect(loss.content.disposal).toMatchObject({ carryingMinor: 100_000, lossMinor: 40_000, gainMinor: 0, taxCarryingMinor: 111_000 });
        expect(balanced(loss.postings)).toBe(0);
        const gain = planAssetEvent(current, { kind: 'DISPOSAL', proceedsMinor: 130_000, proceedsAccount: '411' }, '2026-03-20');
        if ('refused' in gain) throw new Error(gain.refused);
        expect(gain.postings).toContainEqual({ accountCode: '709', side: 'CREDIT', amountMinor: 30_000, costCenter: null, department: null });
        expect(balanced(gain.postings)).toBe(0);
    });
    it('impairs, and spreads what is left over the life left', () => {
        const p = planAssetEvent(current, { kind: 'IMPAIRMENT', components: [{ componentNo: 1, amountMinor: 50_000 }] }, '2026-03-31');
        if ('refused' in p) throw new Error(p.refused);
        expect(p.content.components).toEqual([{ componentId: 'c1', componentNo: 1, firstPeriod: '2026-04', impairedMinor: 50_000, priorMinor: 70_000, depreciableMinor: 50_000, residualMinor: 0, lifeMonths: 10 }]);
        expect(balanced(p.postings)).toBe(0);
        expect(planAssetEvent(current, { kind: 'IMPAIRMENT', components: [{ componentNo: 1, amountMinor: 100_001 }] }, '2026-03-31')).toMatchObject({ refused: 'AMOUNT_ABOVE_CARRYING' });
        expect(planAssetEvent(current, { kind: 'IMPAIRMENT', components: [{ componentNo: 9, amountMinor: 1 }] }, '2026-03-31')).toMatchObject({ refused: 'UNKNOWN_COMPONENT' });
    });
    it('changes the estimate from the next month and posts nothing', () => {
        const p = planAssetEvent(current, { kind: 'ESTIMATE', components: [{ componentNo: 1, remainingLifeMonths: 20, residualMinor: 10_000 }] }, '2026-03-31');
        if ('refused' in p) throw new Error(p.refused);
        expect(p.postings).toEqual([]);
        expect(p.content.components[0]).toMatchObject({ priorMinor: 20_000, depreciableMinor: 90_000, residualMinor: 10_000, lifeMonths: 20, firstPeriod: '2026-04' });
        expect(planAssetEvent(current, { kind: 'ESTIMATE', components: [{ componentNo: 1, remainingLifeMonths: 10, residualMinor: 0 }] }, '2026-03-31')).toMatchObject({ refused: 'NOTHING_CHANGES' });
    });
    it('transfers from a month not charged yet', () => {
        const shares = [{ costCenter: 'A', department: null, shareBp: 10_000 }];
        expect(planAssetEvent(current, { kind: 'TRANSFER', shares }, '2026-04-01')).toMatchObject({ content: { fromPeriod: '2026-04', shares }, postings: [] });
        expect(planAssetEvent(current, { kind: 'TRANSFER', shares }, '2026-03-01')).toEqual({ refused: 'PERIOD_ALREADY_CHARGED' });
    });
});
