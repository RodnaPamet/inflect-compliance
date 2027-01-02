/** What a year's close stored as JSON, read back (Inflect Business P35). */
import {
    statedNoActivity, storedActivityContent, storedActivityDetails, storedAllocations, storedAreas, storedCitFacts, storedComparatives, storedFindings, storedStatements,
} from '@/lib/erp/stored-json';

describe('what was stored', () => {
    it('is handed back as it is when it has its shape', () => {
        const statements = { balanceSheet: [], incomeStatement: [], catalogue: 'c' };
        const comparatives = { source: 'NONE', lines: [] };
        const content = { contract: 'x/1', figures: [] };
        expect(storedStatements(statements)).toBe(statements);
        expect(storedComparatives(comparatives)).toBe(comparatives);
        expect(storedActivityContent(content)).toBe(content);
        expect(storedActivityDetails({ '10510': { now: '5' } })).toEqual({ '10510': { now: '5' } });
        expect(storedFindings([{ code: 'A', severity: 'BLOCKER' }])).toHaveLength(1);
        expect(storedAllocations([{ code: 'RESERVES', minor: '100' }])).toHaveLength(1);
        expect(storedAreas([{ area: 'CASH', outcome: 'MATCHES', adjustedMinor: null }])).toHaveLength(1);
    });

    it('is refused as statements when its lines are gone, never read as zeros', () => {
        for (const bad of [null, undefined, {}, [], 'text', { balanceSheet: [] }]) expect(() => storedStatements(bad)).toThrow(TypeError);
        for (const bad of [null, {}, { source: 'NONE' }]) expect(() => storedComparatives(bad)).toThrow(TypeError);
    });

    it('reads as nothing where nothing was stored', () => {
        expect([storedActivityContent(null), storedAreas(null), storedCitFacts(undefined)]).toEqual([null, null, null]);
        expect([storedActivityDetails(null), storedFindings(null), storedAllocations({})]).toEqual([{}, [], []]);
    });

    it('says no activity only where somebody stated it', () => {
        expect([statedNoActivity({ activity: 'NONE' }), statedNoActivity({ activity: 'ACTIVE' }), statedNoActivity(null), statedNoActivity({})]).toEqual([true, false, false, false]);
    });
});
