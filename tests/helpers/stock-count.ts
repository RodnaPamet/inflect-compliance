/** A test count and its blind sheet as the routes answer them (Infleqt Audit 7b), for the tests of the pages. */
import type { CountLineView, CountView } from '@/app-layer/usecases/audit-inventory-counts';
import type { CountSheetView, OwnEntry, SheetLine } from '@/app-layer/usecases/audit-inventory-counting';

export const bookLine = (over: Partial<CountLineView> = {}): CountLineView => ({
    id: 'l-1', basis: 'DRAWN', code: 'K-100', name: 'Copper kettle', group: null, unit: 'pcs', place: 'Main hall', bookQuantity: '777', bookValue: '15540', inList: 'YES', listLineNo: 12, hitAt: '4000.5', runningTo: '15540', addedBy: null, addedAt: '2025-12-30T08:00:00.000Z', state: 'TO_COUNT', ...over,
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
