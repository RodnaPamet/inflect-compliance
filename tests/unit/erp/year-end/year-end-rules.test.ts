/** The yearly count, the owner's decision and where each step of a year's end stands (Inflect Business P35.3). */
import { allocationsFor, checkAllocations, INVENTORY_AREAS, inventoryAreas, inventoryExempt } from '@/lib/erp/year-end/rules';
import { isIncomingNumber, typedMinor, typedThousands, yearEndNextStep, yearEndStandings, type YearEndWire } from '@/lib/erp/year-end/year-end-ui';

const areas = (change: Partial<Record<string, { outcome: string; adjustedMinor?: string | null }>> = {}) => INVENTORY_AREAS.map((area) => ({ area, outcome: 'AGREES', ...change[area] }));

describe('the yearly count', () => {
    it('is not owed up to 130,000 of net sales', () => {
        expect([inventoryExempt(BigInt(13_000_000)), inventoryExempt(BigInt(13_000_001))]).toEqual([true, false]);
    });
    it('takes every area once, with the amount of each difference', () => {
        expect(inventoryAreas(areas({ STOCK: { outcome: 'ADJUSTED', adjustedMinor: '-1250' } }))).toEqual(expect.arrayContaining([{ area: 'STOCK', outcome: 'ADJUSTED', adjustedMinor: '-1250' }]));
    });
    it.each([
        ['an area left out', areas().slice(1), 'FIXED_ASSETS'],
        ['an area named twice', [...areas(), { area: 'CASH', outcome: 'AGREES' }], 'CASH'],
        ['an area it does not know', [...areas(), { area: 'GOLD', outcome: 'AGREES' }], 'areas'],
        ['a difference with no amount', areas({ BANK: { outcome: 'ADJUSTED' } }), 'BANK'],
        ['a difference of nothing', areas({ BANK: { outcome: 'ADJUSTED', adjustedMinor: '0' } }), 'BANK'],
        ['an amount where the books agree', areas({ BANK: { outcome: 'AGREES', adjustedMinor: '5' } }), 'BANK'],
    ])('refuses %s', (_name, given, wrong) => { expect(inventoryAreas(given)).toEqual({ wrong }); });
});

describe('where the result goes', () => {
    it('has places for a profit, others for a loss, and none for neither', () => {
        expect(allocationsFor(BigInt(1))).toContain('DIVIDEND');
        expect(allocationsFor(BigInt(-1))).toContain('CARRIED_FORWARD');
        expect(checkAllocations(BigInt(0), [])).toEqual({ ok: [] });
    });
    it('covers the whole result, of a loss as well', () => {
        expect(checkAllocations(BigInt(1000), [{ code: 'DIVIDEND', minor: '900' }, { code: 'RESERVES', minor: '100' }])).toHaveProperty('ok');
        expect(checkAllocations(BigInt(-1000), [{ code: 'CARRIED_FORWARD', minor: '1000' }])).toHaveProperty('ok');
    });
    it.each([
        ['a part short', 1000, [{ code: 'DIVIDEND', minor: '900' }], 'TOTAL', '100'],
        ['a part too much', 1000, [{ code: 'DIVIDEND', minor: '1100' }], 'TOTAL', '-100'],
        ['a dividend out of a loss', -1000, [{ code: 'DIVIDEND', minor: '1000' }], 'CODE', '1000'],
        ['one place twice', 1000, [{ code: 'DIVIDEND', minor: '500' }, { code: 'DIVIDEND', minor: '500' }], 'CODE', '500'],
        ['an amount below zero', 1000, [{ code: 'DIVIDEND', minor: '-5' }], 'AMOUNT', '1000'],
    ])('refuses %s', (_name, result, given, wrong, leftMinor) => { expect(checkAllocations(BigInt(result), given)).toEqual({ wrong, leftMinor }); });
});

describe('the steps of a year\'s end', () => {
    const year = (change: Record<string, unknown> = {}) => ({
        noActivity: false, inventory: { items: [] }, activityReport: { items: [] }, taxReturn: null, ownerDecision: { items: [] }, statements: { set: null, published: null }, ...change,
    }) as unknown as YearEndWire;
    const report = (reportStatus: string, toCorrect = false) => ({ activityReport: { items: [{ reportStatus, toCorrect }] } });

    it('start with the count', () => {
        const s = yearEndStandings(year());
        expect(Object.values(s)).toEqual(['TODO', 'TODO', 'TODO', 'TODO', 'TODO']);
        expect(yearEndNextStep(s)).toBe('INVENTORY');
    });
    it('put a filed report to be corrected before everything else', () => {
        const s = yearEndStandings(year(report('FILED', true)));
        expect(s.ACTIVITY).toBe('ATTENTION');
        expect(yearEndNextStep(s)).toBe('ACTIVITY');
    });
    it.each([['DRAFT', 'WAITING'], ['APPROVED', 'WAITING'], ['FILED', 'DONE'], ['INVALIDATED', 'TODO']])('read a report that is %s as %s', (status, standing) => {
        expect(yearEndStandings(year(report(status))).ACTIVITY).toBe(standing);
    });
    it('ask for no report and no publication in a year with no activity', () => {
        expect(yearEndStandings(year({ noActivity: true }))).toMatchObject({ ACTIVITY: 'NOT_NEEDED', STATEMENTS: 'NOT_NEEDED', TAX_RETURN: 'TODO' });
    });
    it('say when the owner decided on a result that moved since', () => {
        expect(yearEndStandings(year({ ownerDecision: { items: [{ decisionStatus: 'ACTIVE', outdated: true }] } })).OWNER_DECISION).toBe('ATTENTION');
    });
    it('end with nothing left', () => {
        const done = { INVENTORY: 'DONE', ACTIVITY: 'NOT_NEEDED', TAX_RETURN: 'DONE', OWNER_DECISION: 'DONE', STATEMENTS: 'NOT_NEEDED' } as const;
        expect(yearEndNextStep(done)).toBeNull();
    });
});

it('reads what a person types', () => {
    expect([typedMinor('1 250,50'), typedMinor('-5', true), typedMinor('-5'), typedMinor('abc')]).toEqual(['125050', '-500', null, null]);
    expect([typedThousands('12'), typedThousands('-3'), typedThousands('012'), typedThousands('1,5'), typedThousands('-0')]).toEqual(['12', '-3', null, null, null]);
    expect([isIncomingNumber('НСИ-2026/1234'), isIncomingNumber(''), isIncomingNumber('<b>')]).toEqual([true, false, false]);
});
