/**
 * Infleqt Audit 6b — the pages of client data around the import: the list of
 * an audit, the choice of a file, and one import in each way it can end.
 *
 *   - "Import data" is offered to whoever may import, into an audit still open;
 *   - a file already imported says so and links to it;
 *   - an import that runs asks again every three seconds, one that ended does not;
 *   - a refused one shows the kinds of mistake, the rows and the download, and
 *     starts the next try from this one; the same data again offers no try;
 *   - what the file did not have is said, never shown as zero;
 *   - deleting asks first, deletes once, and says why when it is refused.
 */
import * as React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

const push = jest.fn();
jest.mock('@/lib/nav/use-guarded-push', () => ({ useGuardedPush: () => push }));
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/audits/datasets',
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));
interface SwrOptions { refreshInterval?: (data: unknown) => number }
let answers: Record<string, unknown>;
const intervals = new Map<string, SwrOptions['refreshInterval']>();
const mutate = jest.fn();
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (key: string | null, options?: SwrOptions) => {
        if (key && options?.refreshInterval) intervals.set(key, options.refreshInterval);
        return { data: key ? answers[key] : undefined, isLoading: false, error: undefined, mutate };
    },
}));
const toast = { success: jest.fn(), error: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({ ...jest.requireActual('@/components/ui/hooks'), useToast: () => toast }));

import { DatasetDetailClient } from '@/app/t/[tenantSlug]/(app)/audits/datasets/[datasetId]/DatasetDetailClient';
import { DatasetsClient } from '@/app/t/[tenantSlug]/(app)/audits/datasets/DatasetsClient';
import { ChooseFileClient } from '@/app/t/[tenantSlug]/(app)/audits/datasets/new/ChooseFileClient';
import type { DatasetDetailView } from '@/app-layer/usecases/audit-datasets';
import en from '../../messages/en.json';

const words = en.auditDatasets;
const byId = (id: string) => document.getElementById(id);

const AUDITS = [
    { id: 'a-old', title: 'FY2024', status: 'COMPLETED' },
    { id: 'a-1', title: 'FY2025', status: 'IN_PROGRESS' },
];
function dataset(over: Partial<DatasetDetailView> = {}): DatasetDetailView {
    return {
        id: 'd-1',
        auditId: 'a-1',
        requestId: 'r-1',
        sourceItemId: 'item-1',
        datasetKind: 'SALES_LINES',
        label: 'Sales 2025',
        status: 'COMPLETE',
        file: { name: 'sales.csv', bytes: 2048, sha256: 'a'.repeat(64), kind: 'csv', sheetName: null },
        presentColumns: ['itemCode', 'onDate', 'quantity', 'amount'],
        blankCells: { itemCode: 1 },
        roundedCells: {},
        fileRows: 5,
        leftOutAbove: 0,
        leftOutBelow: 0,
        leftOutOfPeriod: 2,
        currency: 'EUR',
        vatBasis: 'EXCLUDED',
        periodStart: '2025-01-01',
        periodEnd: '2025-12-31',
        rowsChecked: 3,
        rowsTotal: 3,
        rowsStored: 3,
        refusedRows: 0,
        contentHash: 'b'.repeat(64),
        firstOn: '2025-03-14',
        lastOn: '2025-11-02',
        totals: { quantity: '4', value: '1234567890123456.78', costValue: null },
        valueMissingRows: 0,
        costMissingRows: 3,
        valueDerivedRows: 0,
        costDerivedRows: 0,
        warnings: [],
        failureCode: null,
        failureLine: null,
        sameAsId: null,
        createdAt: '2027-01-05T09:00:00.000Z',
        createdBy: { id: 'u-1', name: 'Ana Auditor' },
        finishedAt: '2027-01-05T09:01:00.000Z',
        deletedAt: null,
        deletedBy: null,
        linesRemovedAt: null,
        linesRemovedBy: null,
        summary: { status: 'READY', failureCode: null, at: '2027-01-05T09:02:00.000Z', triedAgain: false },
        audit: { id: 'a-1', title: 'FY2025', status: 'IN_PROGRESS' },
        request: { id: 'r-1', number: 4, title: 'Sales by line' },
        can: { import: true, readRefusals: true, remove: true, removeLines: false },
        ...over,
    } as DatasetDetailView;
}
const REFUSALS = {
    groups: [{ code: 'NOT_A_DATE', columnNo: 2, header: 'Дата', count: 2 }, { code: 'ROW_TOO_SHORT', columnNo: null, header: '', count: 1 }, { code: 'MOVEMENT_TYPE_UNKNOWN', columnNo: 3, header: 'Вид', count: 2 }],
    texts: [{ code: 'MOVEMENT_TYPE_UNKNOWN', values: [{ text: 'Мостри', count: 2 }] }],
    refusals: [{ lineNo: 7, columnNo: 2, header: 'Дата', code: 'NOT_A_DATE', cellText: 'март' }, { lineNo: 9, columnNo: 1, header: 'Код', code: 'NOT_A_DATE', cellText: null }],
    cut: true,
    listedRows: 2,
    refusedRows: 40,
    nextAfter: null,
};

beforeEach(() => {
    jest.clearAllMocks();
    intervals.clear();
    window.history.replaceState(null, '', '/t/acme/audits/datasets');
    answers = {
        '/audits': { rows: AUDITS, truncated: false },
        '/audits/datasets?auditId=a-1': { datasets: [dataset(), dataset({ id: 'd-2', label: 'Stock', datasetKind: 'STOCK_LIST', status: 'CHECKING', periodStart: null })], nextCursor: null },
        '/audits/datasets?auditId=a-old': { datasets: [], nextCursor: null },
        '/audits/datasets/d-1/rows': { columns: ['itemCode', 'onDate', 'quantity', 'amount'], lines: [{ lineNo: 2, values: ['A-1', '2025-03-14', '2', null] }], nextAfter: 2 },
        '/audits/datasets/d-1/refusals': REFUSALS,
    };
    global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ id: 'd-1' }) })) as never;
});
afterEach(cleanup);

describe('the list', () => {
    it('opens on the newest audit still open, names each import, and asks again only while one runs', () => {
        render(<DatasetsClient tenantSlug="acme" mayImport />);
        expect(byId('client-data-audit')?.textContent).toContain('FY2025');
        const table = within(screen.getByTestId('client-data-table'));
        expect(table.getByRole('link', { name: 'Sales 2025' }).getAttribute('href')).toBe('/t/acme/audits/datasets/d-1');
        expect(table.getByText(words.status.COMPLETE)).toBeTruthy();
        expect(byId('client-data-import')?.getAttribute('href')).toBe('/t/acme/audits/datasets/new?audit=a-1');
        const interval = intervals.get('/audits/datasets?auditId=a-1')!;
        expect(interval(answers['/audits/datasets?auditId=a-1'])).toBe(3000);
        expect(interval({ datasets: [dataset()], nextCursor: null })).toBe(0);
    });

    it('offers no import into a completed audit, and says why; a reader is offered none anywhere', () => {
        render(<DatasetsClient tenantSlug="acme" mayImport initialAuditId="a-old" />);
        expect(byId('client-data-import')).toBeNull();
        expect(byId('client-data-closed')?.textContent).toBe(words.list.closed);
        expect(screen.getByText(words.list.emptyDescRead)).toBeTruthy();
        cleanup();
        render(<DatasetsClient tenantSlug="acme" mayImport={false} />);
        expect(byId('client-data-import')).toBeNull();
        expect(byId('client-data-closed')).toBeNull();
    });

    it('sends a workspace without audits to make one', () => {
        answers['/audits'] = { rows: [], truncated: false };
        render(<DatasetsClient tenantSlug="acme" mayImport />);
        expect(screen.getByText(words.list.noAuditsTitle)).toBeTruthy();
        expect(byId('client-data-audit')).toBeNull();
    });
});

describe('the choice of a file', () => {
    const source = { itemId: 'item 1', name: 'sales.csv', bytes: 2048, promotedAt: '2027-01-04T09:00:00.000Z', request: { id: 'r-1', number: 4, title: 'Sales by line' }, imported: [] };

    it('lists the client’s files with a way to each', () => {
        answers['/audits/datasets/sources?auditId=a-1'] = { sources: [source], cut: true };
        render(<ChooseFileClient tenantSlug="acme" initialAuditId="a-1" />);
        expect(screen.getByRole('link', { name: 'Choose sales.csv' }).getAttribute('href')).toBe('/t/acme/audits/datasets/new?item=item%201');
        expect(screen.getByText('Request 4: Sales by line')).toBeTruthy();
        expect(byId('client-data-choose-cut')).not.toBeNull();
    });

    it('says what is needed first when the client sent none', () => {
        answers['/audits/datasets/sources?auditId=a-1'] = { sources: [], cut: false };
        render(<ChooseFileClient tenantSlug="acme" initialAuditId="a-1" />);
        expect(screen.getByText(words.choose.emptyDesc)).toBeTruthy();
    });
});

describe('one import', () => {
    const draw = (over: Partial<DatasetDetailView> = {}) => {
        answers['/audits/datasets/d-1'] = dataset(over);
        render(<DatasetDetailClient tenantSlug="acme" datasetId="d-1" />);
        return intervals.get('/audits/datasets/d-1')!(answers['/audits/datasets/d-1']);
    };
    const press = async (el: Element | null) => act(async () => { fireEvent.click(el!); });

    it('that runs says how far it is and asks again', () => {
        expect(draw({ status: 'LOADING', rowsStored: 2, can: { import: true, readRefusals: true, remove: false, removeLines: false } })).toBe(3000);
        expect(byId('client-data-running')).not.toBeNull();
        expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('2');
        expect(byId('client-data-delete')).toBeNull();
        expect(byId('client-data-again')).toBeNull();
    });

    it('that is in shows every digit of its totals, what the file did not have, and its rows', () => {
        expect(draw()).toBe(0);
        const detail = byId('client-data-detail')!;
        expect(detail.textContent).toContain('1,234,567,890,123,456.78 EUR');
        expect(within(detail).getAllByText(words.detail.notInFile).length).toBeGreaterThan(0);
        expect(byId('client-data-left-out')).not.toBeNull();
        expect(within(screen.getByTestId('client-data-rows')).getByText('A-1')).toBeTruthy();
        expect(byId('client-data-rows-more')).not.toBeNull();
        expect(byId('client-data-groups')).toBeNull();
    });

    it('that is in says whether it was added up, and asks again only while that may change', () => {
        const summary = (status: string, failureCode: string | null = null, triedAgain = false) => {
            cleanup();
            const again = draw({ summary: { status, failureCode, at: status === 'READY' ? '2027-01-05T09:02:00.000Z' : null, triedAgain } });
            return [again, byId('client-data-summary')!.textContent] as const;
        };
        const said = (title: string, text: string) => title + text;
        expect(summary('PENDING')).toEqual([15_000, said(words.detail.summaryPendingTitle, words.detail.summaryPendingDesc)]);
        expect(summary('PARTIAL', 'TOO_MANY_ITEM_MONTHS')).toEqual([0, said(words.detail.summaryPartialTitle, words.detail.summaryPartialDesc)]);
        expect(summary('FAILED', 'UNEXPECTED', true)).toEqual([15_000, said(words.detail.summaryRetryTitle, words.detail.summaryRetryDesc)]);
        expect(summary('FAILED', 'STOPPED_REPEATEDLY')).toEqual([0, said(words.detail.summaryFailedTitle, words.detail.summaryFailedDesc)]);
        expect(summary('FAILED', 'DOES_NOT_ADD_UP')).toEqual([0, said(words.detail.summaryFailedTitle, words.detail.summaryMismatchDesc)]);
        const [again, ready] = summary('READY');
        expect(again).toBe(0);
        expect(ready).toMatch(/by group and by month: ready since .*2027/);
        // The rows can be read whatever became of it.
        expect(within(screen.getByTestId('client-data-rows')).getByText('A-1')).toBeTruthy();
    });

    it('of a completed audit offers to remove its rows, and says first what goes and what stays', async () => {
        draw({ can: { import: false, readRefusals: true, remove: false, removeLines: true } });
        expect(byId('client-data-delete')).toBeNull();
        await press(byId('client-data-remove-rows'));
        const dialog = within(screen.getByRole('dialog'));
        expect(dialog.getByText(/^Gone for good: .*“Sales 2025”/)).toBeTruthy();
        expect(dialog.getByText(words.detail.removeRowsStays)).toBeTruthy();
        expect(global.fetch).not.toHaveBeenCalled();
        await press(dialog.getByRole('button', { name: words.detail.removeRowsConfirm }));
        expect(global.fetch).toHaveBeenCalledWith(expect.stringContaining('/audits/datasets/d-1/remove-lines'), expect.objectContaining({ method: 'POST' }));
    });

    it('whose rows were removed says who did it and when, and asks for none', () => {
        delete answers['/audits/datasets/d-1/rows'];
        draw({ linesRemovedAt: '2028-02-01T09:00:00.000Z', linesRemovedBy: { id: 'u-2', name: 'Boris Partner' } });
        expect(byId('client-data-rows-removed')?.textContent).toMatch(/Boris Partner removed them on .*2028/);
        expect(byId('client-data-rows-heading')?.closest('section')?.hidden).toBe(true);
        expect(byId('client-data-totals')).not.toBeNull();
        expect(byId('client-data-summary')).not.toBeNull();
    });

    it('that was refused shows why, row by row, with a download and another try from here', () => {
        expect(draw({ status: 'REFUSED', failureCode: 'HAS_REFUSED_ROWS', refusedRows: 40, rowsTotal: 0 })).toBe(0);
        expect(byId('client-data-why')).not.toBeNull();
        expect(byId('client-data-groups')?.textContent).toContain('Мостри');
        expect(within(screen.getByTestId('client-data-refusals')).getByText(words.detail.emptyCell)).toBeTruthy();
        expect(byId('client-data-refusals-cut')).not.toBeNull();
        expect(byId('client-data-refusals-download')?.getAttribute('href')).toBe('/api/t/acme/audits/datasets/d-1/refusals/export');
        expect(byId('client-data-again')?.getAttribute('href')).toBe('/t/acme/audits/datasets/new?item=item-1&from=d-1');
    });

    it('that was refused shows no client cell to somebody who may not read them', () => {
        draw({ status: 'REFUSED', failureCode: 'HAS_REFUSED_ROWS', refusedRows: 40, can: { import: false, readRefusals: false, remove: false, removeLines: false } });
        expect(byId('client-data-why')).not.toBeNull();
        expect(byId('client-data-groups')).toBeNull();
        expect(byId('client-data-refusals-download')).toBeNull();
        expect(byId('client-data-again')).toBeNull();
    });

    it('of data already here links to that data and offers no other try', () => {
        draw({ status: 'REFUSED', failureCode: 'SAME_AS_EXISTING', sameAsId: 'd-0' });
        expect(byId('client-data-same')?.getAttribute('href')).toBe('/t/acme/audits/datasets/d-0');
        expect(byId('client-data-again')).toBeNull();
        expect(byId('client-data-delete')).not.toBeNull();
    });

    it('that failed for no named reason still says so', () => {
        draw({ status: 'FAILED', failureCode: 'A_CODE_OF_ANOTHER_RELEASE' });
        expect(byId('client-data-why')?.textContent).toContain(words.problemElsewhere);
    });

    it('is deleted only after the question is answered, once', async () => {
        draw();
        await press(byId('client-data-delete'));
        expect(global.fetch).not.toHaveBeenCalled();
        await press(screen.getByRole('button', { name: words.detail.deleteConfirm }));
        expect((global.fetch as jest.Mock).mock.calls).toEqual([['/api/t/acme/audits/datasets/d-1', expect.objectContaining({ method: 'DELETE' })]]);
        expect(toast.success).toHaveBeenCalledWith(words.detail.deleted);
        expect(push).not.toHaveBeenCalled();
    });

    it('that was only an attempt goes back to the list once removed', async () => {
        draw({ status: 'REFUSED', failureCode: 'NO_ROWS' });
        await press(byId('client-data-delete'));
        await press(screen.getByRole('button', { name: words.detail.removeConfirm }));
        expect(push).toHaveBeenCalledWith('/t/acme/audits/datasets?audit=a-1');
    });

    it('says why it cannot be deleted, in the page’s own words', async () => {
        global.fetch = jest.fn(async () => ({ ok: false, status: 409, json: async () => ({ error: { message: 'an English sentence', details: { reason: 'DATASET_IN_USE' } } }) })) as never;
        draw();
        await press(byId('client-data-delete'));
        await press(screen.getByRole('button', { name: words.detail.deleteConfirm }));
        expect(toast.error).toHaveBeenCalledWith(words.problem.DATASET_IN_USE);
        expect(toast.success).not.toHaveBeenCalled();
    });

    it('that was deleted stays as a record without its rows', () => {
        draw({ status: 'DELETED', deletedAt: '2027-01-06T09:00:00.000Z', deletedBy: { id: 'u-2', name: 'Boris Partner' }, can: { import: true, readRefusals: true, remove: false, removeLines: false } });
        expect(byId('client-data-deleted')?.textContent).toContain('Boris Partner');
        expect(screen.queryByTestId('client-data-rows')).toBeNull();
        expect(byId('client-data-delete')).toBeNull();
    });
});
