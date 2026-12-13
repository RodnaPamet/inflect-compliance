/**
 * The deal board and list's pure parts (Inflect Business P04.3): the query
 * the URL names, the API paths the board, the list and the report share, the
 * board's columns and the deals it lays a sent move over, and money shown in
 * its own currency, never converted.
 */
import {
    closeWindow,
    dealFiltersOf,
    dealListPath,
    dealQuery,
    pipelineReportPath,
} from '@/app/t/[tenantSlug]/(app)/crm/deals/filter-defs';
import {
    boardColumns,
    dealsByStage,
    effectiveDeals,
    formatDealAmount,
    inReportingOrder,
    moveNeeds,
    movedDeal,
    newCommandId,
    settledOverrides,
    type CrmDealRow,
    type CrmPipelineSummaryRow,
    type DealOverride,
} from '@/app/t/[tenantSlug]/(app)/crm/deals/deal-ui';

const TODAY = new Date('2026-12-13T10:00:00Z');

function deal(id: string, stageId: string, version = 1, extra: Partial<CrmDealRow> = {}): CrmDealRow {
    return {
        id,
        pipelineId: 'pipe',
        stageId,
        stageName: stageId,
        stageKind: 'OPEN',
        accountId: 'acc',
        accountName: 'Account',
        title: `Deal ${id}`,
        amountMinor: 125000,
        amount: '1250.00',
        currency: 'EUR',
        expectedCloseDate: null,
        ownerUserId: null,
        lostReason: null,
        closedAt: null,
        stageEnteredAt: '2026-12-01T00:00:00.000Z',
        version,
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
        canWork: true,
        ...extra,
    };
}

const eur = (sum: string, count: number) => ({ currency: 'EUR', count, sum, sumMinor: String(Math.round(Number(sum) * 100)) });

/** E02's board: New €1,250, Quote €4,800, Negotiation €3,400, Won €20,500. */
const SUMMARY: CrmPipelineSummaryRow = {
    pipelineId: 'pipe',
    stages: [
        { stageId: 'new', name: 'New', kind: 'OPEN', count: 1, totals: [eur('1250.00', 1)] },
        { stageId: 'quote', name: 'Quote', kind: 'OPEN', count: 1, totals: [eur('4800.00', 1)] },
        { stageId: 'nego', name: 'Negotiation', kind: 'OPEN', count: 1, totals: [eur('3400.00', 1)] },
        { stageId: 'won', name: 'Won', kind: 'WON', count: 2, totals: [eur('20500.00', 2)] },
        { stageId: 'lost', name: 'Lost', kind: 'LOST', count: 0, totals: [] },
    ],
    totals: { all: [eur('29950.00', 5)], open: [eur('9450.00', 3)], won: [eur('20500.00', 2)], lost: [] },
    asOf: '2026-12-13T10:00:00.000Z',
    watermark: null,
};

describe('the URL query', () => {
    it('keeps each named filter and the search, and nothing it cannot read', () => {
        expect(
            dealQuery({ owner: 'u_1', stage: 'st-2', close: 'thisMonth', outcome: 'won', currency: 'eur', q: '  Acme  ' }),
        ).toEqual({ ownerUserId: 'u_1', stageId: 'st-2', close: 'thisMonth', outcome: 'won', currency: 'EUR', q: 'Acme' });
        expect(dealQuery({ owner: 'a b', stage: "x'; drop", close: 'someday', outcome: 'maybe', currency: 'EURO', q: '   ' })).toEqual({});
        expect(dealQuery({})).toEqual({});
    });

    it('reads the close windows as whole UTC days from today', () => {
        expect(closeWindow('past', TODAY)).toEqual({ to: '2026-12-12' });
        expect(closeWindow('thisMonth', TODAY)).toEqual({ from: '2026-12-01', to: '2026-12-31' });
        expect(closeWindow('nextMonth', TODAY)).toEqual({ from: '2027-01-01', to: '2027-01-31' });
        expect(closeWindow('thisQuarter', TODAY)).toEqual({ from: '2026-10-01', to: '2026-12-31' });
        expect(closeWindow('nextMonth', new Date('2027-01-31T00:00:00Z'))).toEqual({ from: '2027-02-01', to: '2027-02-28' });
    });
});

describe('one set of filters for the board, the list and the report', () => {
    const query = dealQuery({ owner: 'u_1', stage: 'nego', close: 'thisMonth', outcome: 'open', currency: 'EUR', q: 'Acme' });

    it('names the same filters in the list path and the report path', () => {
        const list = new URL(dealListPath('pipe', query, TODAY, 'c_1'), 'http://x').searchParams;
        const report = new URL(pipelineReportPath('pipe', query, TODAY), 'http://x').searchParams;
        for (const key of ['pipelineId', 'ownerUserId', 'stageId', 'expectedCloseFrom', 'expectedCloseTo', 'outcome', 'currency', 'q']) {
            expect(list.get(key)).not.toBeNull();
            expect(report.get(key)).toBe(list.get(key));
        }
        expect(list.get('cursor')).toBe('c_1');
        expect(report.get('cursor')).toBeNull();
        expect(report.get('limit')).toBeNull();
    });

    it("gives the server page's first read the same filters", () => {
        expect(dealFiltersOf('pipe', query, TODAY)).toEqual({
            pipelineId: 'pipe',
            ownerUserId: 'u_1',
            stageId: 'nego',
            expectedCloseFrom: '2026-12-01',
            expectedCloseTo: '2026-12-31',
            outcome: 'open',
            currency: 'EUR',
            q: 'Acme',
        });
        expect(dealFiltersOf('pipe', {}, TODAY)).toEqual({
            pipelineId: 'pipe',
            ownerUserId: null,
            stageId: null,
            expectedCloseFrom: null,
            expectedCloseTo: null,
            outcome: null,
            currency: null,
            q: null,
        });
    });
});

describe('the board', () => {
    it("lays out the report's stages in board order, narrowed by stage or outcome", () => {
        expect(boardColumns(SUMMARY, {}).map((c) => c.stageId)).toEqual(['new', 'quote', 'nego', 'won', 'lost']);
        expect(boardColumns(SUMMARY, { outcome: 'open' }).map((c) => c.stageId)).toEqual(['new', 'quote', 'nego']);
        expect(boardColumns(SUMMARY, { outcome: 'won' }).map((c) => c.stageId)).toEqual(['won']);
        expect(boardColumns(SUMMARY, { stageId: 'quote' }).map((c) => c.stageId)).toEqual(['quote']);
        expect(boardColumns(SUMMARY, { stageId: 'quote', outcome: 'won' })).toEqual([]);
    });

    it('shows a sent move at once, and keeps the newer of the server answer and the list', () => {
        const rows = [deal('a', 'new', 3), deal('b', 'quote', 1)];
        const nego = { id: 'nego', name: 'Negotiation', kind: 'OPEN' as const, position: 2, retiredAt: null };
        const pending = new Map<string, DealOverride>([['a', { deal: movedDeal(rows[0]!, nego), pending: true }]]);
        expect(effectiveDeals(rows, pending).map((d) => d.stageId)).toEqual(['nego', 'quote']);

        // The answer is version 4; an older list read does not undo it.
        const answered = new Map<string, DealOverride>([['a', { deal: { ...movedDeal(rows[0]!, nego), version: 4 }, pending: false }]]);
        expect(effectiveDeals(rows, answered)[0]!.stageId).toBe('nego');
        expect(settledOverrides(rows, answered)).toEqual([]);

        // The list catches up at version 4 or later: the list wins and the override goes.
        const caughtUp = [deal('a', 'won', 5), rows[1]!];
        expect(effectiveDeals(caughtUp, answered)[0]!.stageId).toBe('won');
        expect(settledOverrides(caughtUp, answered)).toEqual(['a']);
    });

    it('adds no deal the list did not read, and shows each deal once', () => {
        const rows = [deal('a', 'new'), deal('a', 'new')];
        const stray = new Map<string, DealOverride>([['z', { deal: deal('z', 'won', 9), pending: false }]]);
        expect(effectiveDeals(rows, stray).map((d) => d.id)).toEqual(['a']);
    });

    it('groups deals by stage in the order they were read', () => {
        const by = dealsByStage([deal('a', 'new'), deal('b', 'quote'), deal('c', 'new')]);
        expect(by.get('new')!.map((d) => d.id)).toEqual(['a', 'c']);
        expect(by.get('quote')!.map((d) => d.id)).toEqual(['b']);
    });

    it('asks for a lost reason to lose a deal, and a note to reopen one', () => {
        expect(moveNeeds('OPEN', 'OPEN')).toEqual({ lostReason: false, note: false });
        expect(moveNeeds('OPEN', 'LOST')).toEqual({ lostReason: true, note: false });
        expect(moveNeeds('WON', 'OPEN')).toEqual({ lostReason: false, note: true });
        expect(moveNeeds('LOST', 'WON')).toEqual({ lostReason: false, note: true });
    });

    it('mints a command id the server accepts, a new one each time', () => {
        const a = newCommandId();
        expect(a).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
        expect(newCommandId()).not.toBe(a);
    });
});

describe('money', () => {
    it('shows each amount in its own currency, whole amounts whole', () => {
        expect(formatDealAmount('4650.00', 'EUR', 'en')).toBe('€4,650');
        expect(formatDealAmount('29950.00', 'EUR', 'en')).toBe('€29,950');
        expect(formatDealAmount('1250.50', 'EUR', 'en')).toBe('€1,250.50');
        expect(formatDealAmount('0.00', 'USD', 'en')).toBe('$0');
        // Never through a float: the largest sum the report can return keeps its cents.
        expect(formatDealAmount('99999999999999.99', 'EUR', 'en')).toBe('€99,999,999,999,999.99');
        expect(formatDealAmount('12', 'XYZ1', 'en')).toBe('12 XYZ1');
    });

    it('puts EUR first and the rest by code, never adding them up', () => {
        const order = inReportingOrder([{ currency: 'USD' }, { currency: 'BGN' }, { currency: 'EUR' }]).map((x) => x.currency);
        expect(order).toEqual(['EUR', 'BGN', 'USD']);
    });
});
