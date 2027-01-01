/** A test count, its results and its blind sheet as the routes answer them (Infleqt Audit 7b), for the tests of the pages. */
import type { CountLineView, CountView } from '@/app-layer/usecases/audit-inventory-counts';
import type { ConclusionView, CountResultsView, ResultEntry, ResultLine } from '@/app-layer/usecases/audit-inventory-count-results';
import type { OpenLines } from '@/lib/audit-inventory/results';
import type { CountSheetView, OwnEntry, SheetLine } from '@/app-layer/usecases/audit-inventory-counting';

export const bookLine = (over: Partial<CountLineView> = {}): CountLineView => ({
    id: 'l-1', basis: 'DRAWN', code: 'K-100', name: 'Copper kettle', group: null, unit: 'pcs', place: 'Main hall', bookQuantity: '777', bookValue: '15540', inList: 'YES', listLineNo: 12, hitAt: '4000.5', secondHitAt: null, runningTo: '15540', addedBy: null, addedAt: '2025-12-30T08:00:00.000Z', state: 'TO_COUNT', ...over,
});

export const countView = (over: Partial<CountView> = {}): CountView => ({
    id: 'c-1', number: 2, label: 'Main hall at year end', method: 'VALUE',
    list: { datasetId: 'd-1', label: 'Stock at year end', day: '2025-12-31', currency: 'EUR', contentHash: 'c0ffee', deleted: false, fileKey: '["feed01",null]' },
    places: [], countedOn: '2025-12-30', countMoment: 'END_OF_DAY', progress: { all: 2, toCount: 1, counted: 1, notCounted: 0, withdrawn: 0 }, drawsFromList: 2, conclusion: null, setAside: null,
    drawnAt: '2025-12-30T08:00:00.000Z', drawnBy: { id: 'u-1', name: 'Ana' }, version: 3,
    audit: { id: 'a-1', title: 'FY2025', status: 'IN_PROGRESS' }, closed: false,
    draw: {
        file: { name: 'stock.csv', sha256: 'feed01' },
        reading: {
            sheet: null, headerLine: 3, firstLine: null, lastLine: 1_204, leftOutAbove: 0, leftOutBelow: 1,
            columns: [{ field: 'itemCode', column: 1, header: 'Item' }, { field: 'quantity', column: 4, header: 'Pieces' }, { field: 'amount', column: 6, header: 'Worth' }, { field: 'unitCost', column: 5, header: 'Each' }, { field: 'warehouse', column: 2, header: 'Hall' }],
        },
        byPlace: true, methodVersion: 1, tolerable: '30000', certainty: 95, factor: '3.00', asked: null, sizeReason: null, populationUnits: 1_200, populationValue: '2500000',
        leftOut: [{ reason: 'NO_VALUE', units: 3, value: null }], rounds: [{ total: '2500000', asked: null, interval: '10000', taken: 1, takenValue: '15540' }], interval: '10000', startAt: '4000.5', seed: null, redrawReason: 'The hall was closed',
    },
    draws: [
        { id: 'c-0', number: 1, label: 'First try', method: 'VALUE', drawnAt: '2025-12-29T08:00:00.000Z', drawnBy: { id: 'u-1', name: 'Ana' }, setAside: true },
        { id: 'c-1', number: 2, label: 'Main hall at year end', method: 'VALUE', drawnAt: '2025-12-30T08:00:00.000Z', drawnBy: { id: 'u-1', name: 'Ana' }, setAside: false },
    ],
    newerList: null,
    requestsReopened: [],
    lines: [bookLine(), bookLine({ id: 'l-2', basis: 'CERTAIN', code: 'P-200', name: 'Iron pan', hitAt: null, state: 'COUNTED' })],
    can: { count: true, setAside: true, print: true }, ...over,
});

export const ownEntry = (over: Partial<OwnEntry> = {}): OwnEntry => ({
    id: 'e-1', round: 1, kind: 'COUNTED', quantity: '40', typedAs: null, notClients: '0', damaged: '0', spot: null, countedOn: '2025-12-30', countedAt: '2025-12-30T10:00:00.000Z', cameIn: '0', wentOut: '0', fromPaper: false, remarkCode: null, note: null, recordedAt: '2025-12-30T10:00:01.000Z', ...over,
});

export const sheetLine = (over: Partial<SheetLine> = {}): SheetLine => ({
    id: 'l-1', code: 'K-100', name: 'Copper kettle', unit: 'pcs', place: 'Main hall', state: 'TO_COUNT', round: 1, parts: 0, askedAgain: false, canWithdraw: false, mine: [], earlier: [], others: [], ...over,
});

export const sheetView = (over: Partial<CountSheetView> = {}): CountSheetView => ({
    count: { id: 'c-1', number: 2, label: 'Main hall at year end', method: 'VALUE', byPlace: true, countedOn: '2025-12-30', countMoment: 'END_OF_DAY', setAside: null, drawsFromList: 2 },
    audit: { id: 'a-1', title: 'FY2025' }, closed: false, can: { count: true, print: true }, places: ['Main hall', 'Yard'], placeRecords: [],
    lines: [sheetLine(), sheetLine({ id: 'l-2', code: 'P-200', name: 'Iron pan' }), sheetLine({ id: 'l-3', code: 'P-20', name: 'Tin pan', place: 'Yard' })], ...over,
});

const ANA = { id: 'u-1', name: 'Ana' };
export const resultEntry = (over: Partial<ResultEntry> = {}): ResultEntry => ({
    id: 'e-1', ordinal: 1, round: 1, kind: 'COUNTED', counts: true, quantity: '940.5', typedAs: null, notClients: '0', damaged: '0', spot: null, replacesEntryId: null, countedOn: '2025-12-31', countMoment: 'END_OF_DAY', dayCorrected: false,
    countedAt: null, cameIn: '0', wentOut: '0', fromPaper: false, remarkCode: null, note: null, by: ANA, at: '2025-12-31T10:00:00.000Z', ...over,
});

/** 990 in the books, 940.5 counted: 49.5 too few, worth 495, which stands for 500 of a step of 10,000. */
export const resultLine = (over: Partial<ResultLine> = {}): ResultLine => ({
    id: 'l-1', basis: 'DRAWN', hits: 1, code: 'A05', name: 'Copper kettle', group: null, unit: 'pcs', place: 'Main hall', bookQuantity: '990', bookValue: '9900', inList: 'YES', listLineNo: 6,
    state: 'COUNTED', counted: '940.5', notClients: '0', damaged: '0', why: null, difference: '-49.5', differenceValue: '-495', decision: null, error: '-49.5', errorValue: '-495', projected: '-500', checkedOtherwise: false, saidOtherwise: false,
    round: 1, parts: 1, askedAgain: false, entries: [resultEntry()], decisions: [], canDecide: true, ...over,
});

export const openLines = (over: Partial<OpenLines> = {}): OpenLines => ({ toCount: 0, undecided: 0, notCounted: 0, needsComparison: 0, notInList: 0, damaged: 0, ...over });
export const conclusionView = (over: Partial<ConclusionView> = {}): ConclusionView => ({
    ordinal: 1, text: 'Right', by: ANA, at: '2026-01-03T09:00:00.000Z', review: null, rulesChanged: false,
    figures: { why: null, said: { total: '-950', tooHigh: '-1150', tooLow: '200', errors: 3, limit: '31525', verdict: 'NOT_ENOUGH' }, open: openLines({ undecided: 2 }), records: { lines: 3, entries: 3, places: 0, decisions: 0 } },
    ...over,
});

const summaryOf = ({ lines: _lines, draws: _draws, draw: _draw, audit: _audit, closed: _closed, newerList: _newerList, can: _can, ...summary }: CountView) => summary;

/** The worked example of the design: 950 too high, up to 31,525, and 30,000 is the most the audit can live with. */
export const resultsView = (over: Partial<CountResultsView> = {}): CountResultsView => {
    const figures = { certain: '-650', drawn: '-300', total: '-950', tooHigh: '-1150', tooLow: '200', errors: 3, limit: { amount: '31525', noErrors: '30000', forErrors: '875', certain: '650', notDrawnFrom: '0' }, verdict: 'NOT_ENOUGH' as const };
    return {
        count: summaryOf(countView()), audit: { id: 'a-1', title: 'FY2025', status: 'IN_PROGRESS' }, closed: false,
        draw: { method: 'VALUE', tolerable: '30000', certainty: 95, interval: '10000.00', populationUnits: 10, populationValue: '70000', leftOut: [] },
        projection: { why: null, lines: { all: 3, toCount: 0, notComparable: 0, notCounted: 0, checkedOtherwise: 0, saidOtherwise: 0 }, notDrawnFrom: null, before: figures, after: figures },
        byHand: { errors: 0, withoutValue: 0, tooHigh: '0', tooLow: '0' }, otherDraws: [],
        open: openLines({ undecided: 2 }),
        lines: [
            resultLine(),
            resultLine({ id: 'l-2', basis: 'CERTAIN', code: 'A02', name: 'Iron pan', bookQuantity: '1300', bookValue: '26000', counted: '1267.5', difference: '-32.5', differenceValue: '-650', error: '-32.5', errorValue: '-650', projected: '-650', entries: [resultEntry({ id: 'e-2', quantity: '1267.5' })] }),
            resultLine({ id: 'l-3', code: 'A09', name: 'Tin pan', place: '', bookQuantity: '700', bookValue: '7000', counted: '700', difference: '0', differenceValue: '0', error: '0', errorValue: '0', projected: '0', canDecide: false, entries: [resultEntry({ id: 'e-3', quantity: '700' })] }),
        ],
        conclusions: [], conclusionOutOfDate: false, since: null, lastSignOff: 0, attachments: [], evidenceSince: { attached: 0, takenOff: 0 }, records: { lines: 3, entries: 3, places: 0, decisions: 0 }, standsOn: 'f'.repeat(64), can: { record: true, review: false, export: true }, ...over,
    };
};
