/** A cut-off test, its documents and what it can be made of, as the routes answer them (Infleqt Audit 7e), for the tests of the pages. */
import type { CutoffCheckView, CutoffDocumentView, CutoffDocumentsPageView, CutoffTestView, CutoffTestsView } from '@/app-layer/usecases/audit-inventory-cutoff';

const ANA = { id: 'u-1', name: 'Ana' };
const AT = '2026-01-12T09:00:00.000Z';
const part = (documents: number, value: string, withoutValue = 0) => ({ documents, value, withoutValue });

export const cutoffCheck = (over: Partial<CutoffCheckView> = {}): CutoffCheckView => ({
    ordinal: 1, docNo: 'R-101', flow: 'IN', bookedOn: '2026-01-02', lineCount: 1, bookedValue: '500', wrongValue: null, severalDocuments: false, movedOn: '2025-12-30', notProduced: false, note: null,
    outcome: 'BOOKED_TOO_LATE', correction: '500', isError: true, recordedBy: ANA, recordedAt: AT, ...over,
});

export const cutoffDocument = (over: Partial<CutoffDocumentView> = {}): CutoffDocumentView => ({ docNo: 'R-101', flow: 'IN', bookedOn: '2026-01-02', lines: 1, value: '500', side: 'AFTER', check: null, checks: 0, ...over });

export const cutoffView = (over: Partial<CutoffTestView> = {}): CutoffTestView => ({
    id: 't-1', number: 1, audit: { id: 'a-1', title: 'FY2025', status: 'IN_PROGRESS' },
    dataset: { id: 'd-5', label: 'Movements around year end', deleted: false, linesRemoved: false },
    currency: 'EUR', periodEndOn: '2025-12-31', fromOn: '2025-12-24', toOn: '2026-01-07', count: { id: 'c-1', number: 1, label: 'Main warehouse', countedOn: '2025-12-31' },
    inScope: { IN: { BEFORE: part(2, '1700'), AFTER: part(1, '500') }, OUT: { BEFORE: part(2, '550'), AFTER: part(1, '300') } },
    figures: { inScope: part(6, '3050'), checked: { documents: 5, value: '2150', withoutValue: 0 }, notProduced: 0, notBooked: 1, errors: 5, errorsWithoutValue: 0, tooLate: 2, tooEarly: 2, net: '50', gross: '2250' },
    warnings: ['LINES_WITHOUT_NUMBER'], linesWithoutNumber: 1, linesWithoutNumberValue: '10', lastDayInFile: '2026-01-31', documentsReadable: true, requestsReopened: [],
    notBooked: [cutoffCheck({ docNo: 'R-900', bookedOn: null, lineCount: null, bookedValue: null, wrongValue: '200', outcome: 'NOT_BOOKED', correction: '200' })],
    lastDocuments: [{ flow: 'IN', docNo: 'R-102', place: 'A', bookedOn: ['2025-12-30'] }, { flow: 'OUT', docNo: 'S-299', place: 'A', bookedOn: [] }],
    missingNumbers: { IN: ['0103'], OUT: null },
    closed: false, setAside: null, madeBy: ANA, madeAt: AT, conclusions: [], conclusionOutOfDate: false, standsOn: 'a'.repeat(64), lastSignOff: 0,
    can: { record: true, review: false, setAside: true }, ...over,
});

export const cutoffPage = (documents: CutoffDocumentView[] = [cutoffDocument({ docNo: '1001', bookedOn: '2025-12-31', side: 'BEFORE', lines: 2, value: '900' }), cutoffDocument({ check: cutoffCheck(), checks: 1 })]): CutoffDocumentsPageView => ({ documents, nextAfter: null, unreadable: null });

export const cutoffsView = (over: Partial<CutoffTestsView> = {}): CutoffTestsView => ({
    audit: { id: 'a-1', title: 'FY2025', status: 'IN_PROGRESS' }, closed: false, tests: [],
    choices: {
        movements: [{ datasetId: 'd-5', label: 'Movements around year end', rows: 5000, periodStart: '2025-12-01', periodEnd: '2026-01-31', why: null }],
        listDays: ['2025-12-31'],
        counts: [{ countId: 'c-1', number: 1, label: 'Main warehouse', countedOn: '2025-12-31', setAside: false }],
    },
    can: { make: true }, ...over,
});
