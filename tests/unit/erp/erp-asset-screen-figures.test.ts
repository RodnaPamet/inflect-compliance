/** What the fixed-asset pages read, print and offer. */
import {
    assetChangeVariant, assetChargesPath, assetClassesPath, assetExportPath, assetHref, assetListPath, assetMoney, assetNumberText, assetPeriods, assetRefusalFacts,
    assetRefusalKey, assetStatusVariant, assetSteps, assetViewOf, carryingOf, changeSteps, closedReasonKey, currentAssetPeriod, defaultMovementWindow, depreciationLinesPath,
    depreciationPath, depreciationSteps, depreciationVariant, forecastMonths, movementLines, percentText, postedMonths, preparablePeriods, rollForwardPath, sumMinor,
    writtenOffOf, type AssetChargeRow, type AssetComponentWire, type AssetPeriod, type AssetViewer, type RollForwardLine,
} from '@/lib/erp/assets/register-ui';

const month = (periodCode: string, status = 'OPEN'): AssetPeriod => ({ periodCode, status });
/** `Intl` puts a non-breaking space before a currency; the figure is what matters. */
const plain = (text: string) => text.replace(/[\u00a0\u202f]/g, ' ');

describe('the months a register speaks about', () => {
    const months = [month('2027-01'), month('2025-12', 'CLOSED'), month('2026-02'), month('2026-01', 'CLOSED')];

    it('starts with the euro and is in order', () => {
        expect(assetPeriods(months).map((p) => p.periodCode)).toEqual(['2026-01', '2026-02', '2027-01']);
    });
    it.each([
        ['the month begun', '2026-02-10', '2026-02'],
        ['the last one before a gap', '2026-07-01', '2026-02'],
        ['the first where none has begun', '2025-11-30', '2026-01'],
    ])('opens on %s', (_name, today, code) => {
        expect(currentAssetPeriod(months, today)).toBe(code);
    });
    it('has no month and no window where the book has none', () => {
        expect(currentAssetPeriod([month('2025-12')], '2026-02-10')).toBeNull();
        expect(defaultMovementWindow([], '2026-02-10')).toBeNull();
    });
    it('shows movements over the year so far, never across a year', () => {
        expect(defaultMovementWindow(months, '2026-02-10')).toEqual({ from: '2026-01', to: '2026-02' });
        expect(defaultMovementWindow(months, '2027-03-01')).toEqual({ from: '2027-01', to: '2027-01' });
    });
    it.each([
        ['the first open month before any batch', null, '2026-02'],
        ['the one after the last posted', '2026-02', '2027-01'],
        ['the first open one when every later month is posted', '2027-01', '2026-02'],
    ])('offers %s for a batch', (_name, lastPosted, first) => {
        expect(preparablePeriods(months, lastPosted)).toEqual({ codes: ['2026-02', '2027-01'], first });
    });
    it('offers none where every month is closed', () => {
        expect(preparablePeriods([month('2026-01', 'CLOSED')], null)).toEqual({ codes: [], first: '' });
    });
});

describe('paths', () => {
    it('carries only what a filter states and knows', () => {
        expect(assetListPath('b/1')).toBe('/erp/books/b%2F1/assets?limit=100');
        expect(assetListPath('b1', { status: 'ACTIVE', classId: 'c1', search: ` ${'x'.repeat(120)} ` })).toBe(
            `/erp/books/b1/assets?assetStatus=ACTIVE&classId=c1&search=${'x'.repeat(100)}&limit=100`,
        );
        expect(assetListPath('b1', { status: 'GONE' })).toBe('/erp/books/b1/assets?limit=100');
        expect(assetClassesPath('b1')).toBe('/erp/books/b1/assets/classes');
        expect(rollForwardPath('b1', '2026-01', '2026-03')).toBe('/erp/books/b1/assets/roll-forward?fromPeriod=2026-01&toPeriod=2026-03');
        expect(assetExportPath('b1', '2026-03')).toBe('/erp/books/b1/assets/export?periodCode=2026-03');
        expect(assetChargesPath('b1', 'a1')).toBe('/erp/books/b1/assets/a1/charges?limit=100');
    });
    it('leaves out a month or a state that does not read', () => {
        expect(depreciationPath('b1')).toBe('/erp/books/b1/depreciation?limit=100');
        expect(depreciationPath('b1', { periodCode: '2026-13', runStatus: 'LOST' })).toBe('/erp/books/b1/depreciation?limit=100');
        expect(depreciationPath('b1', { periodCode: '2026-03', runStatus: 'POSTED' })).toBe('/erp/books/b1/depreciation?periodCode=2026-03&runStatus=POSTED&limit=100');
        expect(depreciationLinesPath('b1', 'r 1')).toBe('/erp/books/b1/depreciation/r%201?limit=100');
    });
    it('takes the book along to the asset\'s own page', () => {
        expect(assetHref('acme', 'b&1', 'a1')).toBe('/t/acme/erp/assets/a1?book=b%261');
        expect(assetNumberText(12)).toBe('A-12');
    });
    it('opens a view it knows, else the register', () => {
        expect(assetViewOf('classes')).toBe('classes');
        expect(assetViewOf('other')).toBe('register');
        expect(assetViewOf(undefined)).toBe('register');
    });
});

describe('states and refusals', () => {
    it('keeps a state it does not know neutral', () => {
        expect([assetStatusVariant('ACTIVE'), assetStatusVariant('NEW')]).toEqual(['success', 'neutral']);
        expect([depreciationVariant('PREPARED'), depreciationVariant('NEW')]).toEqual(['warning', 'neutral']);
        expect([assetChangeVariant('REJECTED'), assetChangeVariant('NEW')]).toEqual(['error', 'neutral']);
    });
    it('has a general sentence for a code it does not know', () => {
        expect([closedReasonKey('SOURCE_CHANGED'), closedReasonKey(null)]).toEqual(['SOURCE_CHANGED', 'generic']);
        expect([assetRefusalKey('ERP_STALE_VERSION'), assetRefusalKey(null), assetRefusalKey('ERP_NEW')]).toEqual(['ERP_STALE_VERSION', 'generic', 'generic']);
    });
    const nothing = { remainingMinor: null, earliest: null, periodCode: null, capBp: null, rateRequired: false, accountCode: null };
    it('reads the figures a refusal names', () => {
        const details = { remainingMinor: '-500', earliest: '2026-03-01', periodCode: '2026-02', capBp: 3_000, refusal: 'RATE_REQUIRED', accountCode: '204' };
        expect(assetRefusalFacts(details)).toEqual({ remainingMinor: '-500', earliest: '2026-03-01', periodCode: '2026-02', capBp: 3_000, rateRequired: true, accountCode: '204' });
    });
    it.each([
        ['no details', null],
        ['values of another kind', { remainingMinor: 500, earliest: 1, periodCode: '2026', capBp: '3000', refusal: 'RATE_ABOVE_CAP', accountCode: null }],
        ['an amount that is not whole cents', { remainingMinor: '5.00' }],
    ])('says nothing it cannot read: %s', (_name, details) => {
        expect(assetRefusalFacts(details)).toEqual(nothing);
    });
});

describe('amounts', () => {
    it('prints cents in the reader\'s locale', () => {
        expect(assetMoney('123456', 'EUR', 'en-GB')).toBe('€1,234.56');
        expect(plain(assetMoney(-5, 'EUR', 'bg'))).toBe('-0,05 €');
    });
    it('still prints the figure for a currency that is no code', () => {
        expect(assetMoney('150', 'EURO', 'en-GB')).toBe('1.50 EURO');
    });
    it('keeps two decimals of a percentage', () => {
        expect(percentText(3_333, 'en-GB')).toBe('33.33%');
        expect(percentText(10_000, 'en-GB')).toBe('100%');
        expect(sumMinor([])).toBe('0');
    });
});

describe('the movements table', () => {
    const row = (over: Partial<RollForwardLine> = {}): RollForwardLine => ({
        costAccount: '204', accumulatedAccount: '2414', openingCostMinor: '100000', additionsMinor: '50000', disposalsMinor: '20000', closingCostMinor: '130000',
        openingAccumulatedMinor: '30000', broughtInMinor: '1000', chargedMinor: '7000', impairedMinor: '2000', releasedMinor: '15000', closingAccumulatedMinor: '25000',
        agrees: true, ...over,
    });
    const across = (l: ReturnType<typeof movementLines>[number]) =>
        [l.openingMinor, l.addedMinor, l.chargedMinor ?? '0', l.impairedMinor ?? '0', l.disposedMinor].reduce((n, v) => n + Number(v), 0) - Number(l.closingMinor);

    it('is empty without rows', () => {
        expect(movementLines([])).toEqual([]);
    });
    it('prints cost and written off per pair, then over all with what is carried', () => {
        const lines = movementLines([row(), row({ costAccount: '205', accumulatedAccount: '2415' })]);
        expect(lines.map((l) => [l.id, l.account, l.measure])).toEqual([
            ['204|2414:cost', '204', 'cost'], ['204|2414:written-off', '2414', 'writtenOff'], ['205|2415:cost', '205', 'cost'], ['205|2415:written-off', '2415', 'writtenOff'],
            ['all:cost', null, 'cost'], ['all:written-off', null, 'writtenOff'], ['all:carrying', null, 'carrying'],
        ]);
        expect(lines[6]).toEqual({
            id: 'all:carrying', account: null, measure: 'carrying', openingMinor: '140000', addedMinor: '98000', chargedMinor: '-14000', impairedMinor: '-4000',
            disposedMinor: '-10000', closingMinor: '210000',
        });
    });
    it('has no charge on a cost line, which is not a charge of zero', () => {
        expect(movementLines([row()])[0]).toMatchObject({ chargedMinor: null, impairedMinor: null, disposedMinor: '-20000' });
    });
    it('adds up across on every line', () => {
        expect(movementLines([row()]).map(across)).toEqual([0, 0, 0, 0, 0]);
    });
});

describe('one component\'s months', () => {
    const charge = (over: Partial<AssetChargeRow>) =>
        ({ componentNo: 1, periodCode: '2026-02', purpose: 'BOOK', amountMinor: '100', cumulativeMinor: '100', journalId: 'j1', ...over }) as unknown as AssetChargeRow;

    it('pairs accounting with tax and leaves other components out', () => {
        const months = postedMonths([
            charge({ periodCode: '2026-03', amountMinor: '100', cumulativeMinor: '200', journalId: 'j2' }), charge({ periodCode: '2026-03', componentNo: 2, amountMinor: '9' }),
            charge({}), charge({ purpose: 'TAX', amountMinor: '60', cumulativeMinor: '120', journalId: null }),
        ], 1, false);
        expect(months).toEqual([
            { periodCode: '2026-03', bookMinor: '100', bookCumulativeMinor: '200', taxMinor: null, taxCumulativeMinor: null, journalId: 'j2' },
            { periodCode: '2026-02', bookMinor: '100', bookCumulativeMinor: '100', taxMinor: '60', taxCumulativeMinor: '120', journalId: 'j1' },
        ]);
    });
    it('adds two batches of one month and keeps the furthest total, whichever comes first', () => {
        const [m] = postedMonths([
            charge({ amountMinor: '20', cumulativeMinor: '120', journalId: 'j9' }), charge({ journalId: null }),
            charge({ purpose: 'TAX', amountMinor: '5', cumulativeMinor: '5' }), charge({ purpose: 'TAX', amountMinor: '6', cumulativeMinor: '11' }),
        ], 1, false);
        expect(m).toEqual({ periodCode: '2026-02', bookMinor: '120', bookCumulativeMinor: '120', taxMinor: '11', taxCumulativeMinor: '11', journalId: 'j9' });
    });
    it('holds back the oldest month while there is more to read', () => {
        const rows = [charge({ periodCode: '2026-03' }), charge({})];
        expect(postedMonths(rows, 1, true).map((m) => m.periodCode)).toEqual(['2026-03']);
        expect(postedMonths(rows, 1, false).map((m) => m.periodCode)).toEqual(['2026-03', '2026-02']);
        expect(postedMonths([], 1, true)).toEqual([]);
    });
    it('lines up the coming months of both schedules, oldest first', () => {
        const component = {
            schedules: [
                { purpose: 'BOOK', forecast: [{ periodCode: '2026-02', amountMinor: '100', cumulativeMinor: '100' }, { periodCode: '2026-03', amountMinor: '100', cumulativeMinor: '200' }] },
                { purpose: 'TAX', forecast: [{ periodCode: '2026-01', amountMinor: '30', cumulativeMinor: '30' }, { periodCode: '2026-02', amountMinor: '30', cumulativeMinor: '60' }] },
            ],
        } as unknown as AssetComponentWire;
        expect(forecastMonths(component).map((m) => [m.periodCode, m.bookMinor, m.taxMinor, m.taxCumulativeMinor])).toEqual([
            ['2026-01', null, '30', '30'], ['2026-02', '100', '30', '60'], ['2026-03', '100', null, null],
        ]);
    });
    it('adds the accounting value over the components, never the tax one', () => {
        const asset = {
            components: [
                { schedules: [{ purpose: 'TAX', carryingMinor: '1', writtenOffMinor: '2' }, { purpose: 'BOOK', carryingMinor: '700', writtenOffMinor: '300' }] },
                { schedules: [{ purpose: 'BOOK', carryingMinor: '50', writtenOffMinor: '0' }] },
                { schedules: [] },
            ],
        } as unknown as Parameters<typeof carryingOf>[0];
        expect([carryingOf(asset), writtenOffOf(asset)]).toEqual(['750', '300']);
    });
});

describe('the steps that take no approval', () => {
    const viewer = (over: Partial<AssetViewer> = {}): AssetViewer => ({ userId: 'me', manages: true, approves: false, onePersonAllowed: false, ...over });
    const steps = (assetStatus: string, who = viewer(), eventStatus?: string) => assetSteps({
        assetStatus, preparedByUserId: 'me', events: eventStatus ? [{ eventStatus }] : [],
    } as unknown as Parameters<typeof assetSteps>[0], who);

    it.each([
        ['DRAFT', { submit: true, withdraw: true, change: false }],
        ['PENDING_APPROVAL', { submit: false, withdraw: true, change: false, approve: false }],
        ['ACTIVE', { submit: false, withdraw: false, change: true }],
        ['DISPOSED', { submit: false, withdraw: false, change: false }],
    ])('of an asset that is %s', (status, offered) => {
        expect(steps(status)).toMatchObject(offered);
    });
    it('offers a change only once the last one is decided', () => {
        expect(steps('ACTIVE', viewer(), 'PROPOSED').change).toBe(false);
        expect(steps('ACTIVE', viewer(), 'APPROVED').change).toBe(true);
    });
    it('offers a reader nothing', () => {
        const reader = viewer({ manages: false });
        expect(Object.values(steps('DRAFT', reader))).not.toContain(true);
        expect(Object.values(changeSteps({ eventStatus: 'PROPOSED', proposedByUserId: 'me' } as Parameters<typeof changeSteps>[0], reader))).not.toContain(true);
        expect(depreciationSteps({ runStatus: 'PREPARED', preparedByUserId: 'me' } as Parameters<typeof depreciationSteps>[0], reader).discard).toBe(false);
    });
    it('lets a manager take back a change or a batch that waits', () => {
        expect(changeSteps({ eventStatus: 'PROPOSED', proposedByUserId: 'ana' } as Parameters<typeof changeSteps>[0], viewer())).toMatchObject({ withdraw: true, approve: false, reject: false });
        expect(depreciationSteps({ runStatus: 'POSTED', preparedByUserId: 'me' } as Parameters<typeof depreciationSteps>[0], viewer()).discard).toBe(false);
    });
});
