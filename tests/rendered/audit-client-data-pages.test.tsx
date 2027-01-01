/**
 * Infleqt Audit 6b — the pages of client data around the import: the list of
 * an audit, the choice of a file, and one import in each way it can end.
 *
 *   - "Import data" is offered to whoever may import, into an audit still open;
 *   - a file already imported says so and links to it;
 *   - an import that runs asks again every three seconds, one that ended does not;
 *   - one that waits says why and when it goes on, and may be stopped after a question;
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
        failureLimit: null,
        rowsHeld: null,
        waiting: null,
        cancelledBy: null,
        sameAsId: null,
        createdAt: '2027-01-05T09:00:00.000Z',
        createdBy: { id: 'u-1', name: 'Ana Auditor' },
        finishedAt: '2027-01-05T09:01:00.000Z',
        deletedAt: null,
        deletedBy: null,
        linesRemovedAt: null,
        linesRemovedBy: null,
        summary: { status: 'READY', failureCode: null, at: '2027-01-05T09:02:00.000Z', triedAgain: false, waitsUntil: null },
        audit: { id: 'a-1', title: 'FY2025', status: 'IN_PROGRESS' },
        request: { id: 'r-1', number: 4, title: 'Sales by line' },
        requestReopened: null,
        sourceFile: { deletedAt: null, keptYears: null },
        sameAs: null,
        can: { import: true, readRefusals: true, cancel: false, remove: true, removeLines: false, summariseAgain: false },
        ...over,
    } as DatasetDetailView;
}
const REFUSALS = {
    groups: [{ code: 'NOT_A_DATE', columnNo: 2, header: 'Дата', count: 2 }, { code: 'ROW_TOO_SHORT', columnNo: null, header: '', count: 1 }, { code: 'MOVEMENT_TYPE_UNKNOWN', columnNo: 3, header: 'Вид', count: 2 }],
    texts: [{ code: 'MOVEMENT_TYPE_UNKNOWN', values: [{ text: 'Мостри', count: 2 }] }],
    refusals: [{ lineNo: 7, columnNo: 2, header: 'Дата', code: 'NOT_A_DATE', cellText: 'март' }, { lineNo: 9, columnNo: 1, header: 'Код', code: 'VALUE_MISSING', cellText: null }, { lineNo: 11, columnNo: null, header: null, code: 'ROW_TOO_SHORT', cellText: null }],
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
        cleanup();
        answers['/audits/datasets/sources?auditId=a-1'] = { sources: [], cut: false, closed: true };
        render(<ChooseFileClient tenantSlug="acme" initialAuditId="a-1" />);
        expect(byId('client-data-choose-closed')?.textContent).toBe(words.list.closed);
        expect(screen.queryByText(words.choose.emptyDesc)).toBeNull();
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
        expect(draw({ status: 'LOADING', rowsStored: 2, can: { import: true, readRefusals: true, cancel: false, remove: false, removeLines: false, summariseAgain: false } })).toBe(3000);
        expect(byId('client-data-running')).not.toBeNull();
        expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('2');
        expect(byId('client-data-delete')).toBeNull();
        expect(byId('client-data-again')).toBeNull();
    });

    describe('that has not ended', () => {
        const NOBODY = { rowsChecked: 0, rowsTotal: 0, rowsStored: 0 };
        const bar = () => screen.queryByRole('progressbar');

        it('says that it waits for its turn, without a bar that moves', () => {
            draw({ status: 'QUEUED', ...NOBODY, waiting: { until: '2027-01-05T12:00:30.000Z', quietHours: false } });
            expect(byId('client-data-waits')?.textContent).toContain(words.detail.waitingDesc);
            expect(bar()).toBeNull();
        });

        it('says at what hour it goes on after the night, and that what is stored is kept', () => {
            const until = '2027-01-06T05:30:00.000Z';
            draw({ status: 'LOADING', rowsTotal: 10, rowsStored: 5, waiting: { until, quietHours: true } });
            const clock = `${String(new Date(until).getHours()).padStart(2, '0')}:30`;
            expect(byId('client-data-waits')?.textContent).toContain(`goes on by itself at ${clock}.`);
            expect(byId('client-data-waits')?.textContent).toContain(words.detail.waitsKept);
            cleanup();
            draw({ status: 'CHECKING', ...NOBODY, waiting: { until: null, quietHours: false } });
            expect(byId('client-data-waits')?.textContent).toBe(words.detail.waitsInterrupted);
        });

        it('says that a half-way one stands behind another, and not that it was interrupted', () => {
            draw({ status: 'LOADING', rowsTotal: 10, rowsStored: 5, waiting: { until: '2027-01-06T05:30:30.000Z', quietHours: false } });
            expect(byId('client-data-waits')?.textContent).toBe(`${words.detail.waitsItsTurn} ${words.detail.waitsKept}`);
        });

        it('shows one clock, the reader’s, for when it began and when it goes on', () => {
            jest.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(-120);
            draw({ status: 'LOADING', rowsTotal: 10, rowsStored: 5, createdAt: '2027-01-06T00:08:00.000Z', waiting: { until: '2027-01-06T05:30:00.000Z', quietHours: true } });
            const said = byId('client-data-detail')!.textContent!;
            jest.restoreAllMocks();
            expect(said).toContain('by itself at 07:30');
            expect(said).toContain('02:08');
            expect(said).not.toContain('00:08');
        });

        it('is stopped by who may, after a question that says what is lost', async () => {
            draw({ status: 'LOADING' });
            expect(byId('client-data-stop')).toBeNull();
            cleanup();
            draw({ status: 'LOADING', can: { import: true, readRefusals: true, cancel: true, remove: false, removeLines: false, summariseAgain: false } });
            await press(byId('client-data-stop'));
            const dialog = screen.getByRole('dialog');
            expect(dialog.textContent).toContain('“Sales 2025” is stopped, and the rows imported so far are removed.');
            expect(global.fetch).not.toHaveBeenCalled();
            await press(within(dialog).getByRole('button', { name: words.detail.stop }));
            expect(global.fetch).toHaveBeenCalledWith('/api/t/acme/audits/datasets/d-1/cancel', expect.objectContaining({ method: 'POST' }));
            expect(toast.success).toHaveBeenCalledWith(words.detail.stopped);
            expect(mutate).toHaveBeenCalled();
        });

        it('says who stopped it', () => {
            draw({ status: 'CANCELLED', cancelledBy: { id: 'u-2', name: 'Boris Partner' }, endedAt: '2027-01-05T09:01:00.000Z' });
            expect(byId('client-data-detail')?.textContent).toMatch(/Boris Partner stopped it on .*2027.*Nothing was imported\./);
        });
    });

    it('that is over a limit says the limit, and for Excel the way round it', () => {
        const why = (over: Partial<DatasetDetailView>) => {
            cleanup();
            draw(over);
            return byId('client-data-why')?.textContent;
        };
        const tooMany = { status: 'REFUSED', failureCode: 'TABULAR_TOO_MANY_ROWS' };
        expect(why({ ...tooMany, failureLimit: 3_000_000 })).toContain('3,000,000');
        const workbook = why({ ...tooMany, failureLimit: 200_000, file: { name: 'a.xlsx', bytes: 1, sha256: 'a', kind: 'xlsx', sheetName: 'S' } });
        expect(workbook).toContain('more than 200,000 rows');
        expect(workbook).toContain('CSV, which may have 3,000,000');
        // Stored before the limit was kept beside the code.
        expect(why(tooMany)).toContain(words.problem.OVER_A_LIMIT);
        expect(why({ status: 'FAILED', failureCode: 'WORKSPACE_FULL', rowsHeld: 9_500_000, rowsTotal: 750_000 })).toContain('already holds 9,500,000 rows of client data. With the 750,000 of this file it would be over its limit of 10,000,000. A partner or a manager can delete');
        expect(why({ status: 'FAILED', failureCode: 'NO_DISK_ROOM' })).toContain(words.problem.NO_DISK_ROOM);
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

    it('shows its fingerprint as text, not as the face of a button named something else', () => {
        draw();
        expect(screen.getByText('b'.repeat(64)).closest('button')).toBeNull();
    });

    it('reads out each stage from one place, also the end', () => {
        const view = () => <DatasetDetailClient tenantSlug="acme" datasetId="d-1" />;
        answers['/audits/datasets/d-1'] = dataset({ status: 'LOADING' });
        const { rerender } = render(view());
        const line = byId('client-data-announcement')!;
        expect([line.getAttribute('role'), line.textContent]).toEqual(['status', words.detail.loadingTitle]);
        answers['/audits/datasets/d-1'] = dataset();
        rerender(view());
        expect(byId('client-data-announcement')).toBe(line);
        expect(line.textContent).toMatch(/^Imported:/);
        answers['/audits/datasets/d-1'] = dataset({ status: 'REFUSED', failureCode: 'NO_ROWS' });
        rerender(view());
        expect(line.textContent).toBe(words.detail.refusedTitle);
    });

    it('says when its request was reopened after the import, and what to do next only to whoever imports', () => {
        const back = { request: { id: 'r-1', number: 4, title: 'Sales by line' }, state: 'SENT_BACK', on: '2027-01-09T09:00:00.000Z', added: 0 } as const;
        const draw = (over: Partial<DatasetDetailView>) => {
            cleanup();
            answers['/audits/datasets/d-1'] = dataset(over);
            render(<DatasetDetailClient tenantSlug="acme" datasetId="d-1" />);
            return byId('request-reopened');
        };
        expect(draw({})).toBeNull();
        const notice = draw({ requestReopened: back })!;
        expect(notice.textContent).toContain(words.reopened.title);
        expect(notice.textContent).toContain('Request R-4 (Sales by line) was reopened after the import of this data started. It was last sent back to the client on ');
        expect(notice.textContent).toContain(words.reopened.next.SENT_BACK);
        // It is about the data on this page, so it neither names it nor speaks of work done with it.
        expect([...notice.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(['/t/acme/audits/requests/r-1']);
        expect(notice.textContent).not.toContain(words.reopened.next.work);
        expect(draw({ requestReopened: back, can: { ...dataset().can, import: false } })!.textContent).not.toContain(words.reopened.next.SENT_BACK);
        expect(draw({ requestReopened: { ...back, state: 'ACCEPTED_AGAIN', added: 1 } })!.textContent).toContain('and accepted again on 09 Jan 2027');

        cleanup();
        answers['/audits/datasets?auditId=a-1'] = { datasets: [dataset({ requestReopened: back }), dataset({ id: 'd-2', label: 'Stock' })], nextCursor: null };
        render(<DatasetsClient tenantSlug="acme" mayImport />);
        expect(document.body.textContent!.split(words.reopened.short)).toHaveLength(2);
    });

    it('says what each warning is about', () => {
        answers['/audits/datasets/d-1'] = dataset({ datasetKind: 'STOCK_LIST', warnings: ['AMOUNT_FAR_FROM_PRICE:2', 'LAST_ROW_IS_THE_SUM:quantity', 'HEADER_SAYS_OTHER_CURRENCY:amount', 'HEADER_SAYS_OTHER_VAT:amount', 'DAYS_OF_TWO_KINDS:lastMovementOn:3:1', 'OUT_ABOVE_ZERO:4', 'IN_BELOW_ZERO:1'] as never });
        render(<DatasetDetailClient tenantSlug="acme" datasetId="d-1" />);
        const said = byId('client-data-detail')!.textContent!;
        for (const part of ['the amount is less than half of the quantity times the price', 'In the last row, “Quantity” is exactly the sum', 'The column name of “Total cost” says another currency', 'contradicts the choice about VAT', '“Last movement” held', 'Most of what went out adds to the stock', 'Most of what came in takes from the stock']) expect(said).toContain(part);
        expect(said).not.toContain(words.warning.OTHER);
    });

    it('that is in says whether it was added up, and asks again only while that may change', () => {
        const summary = (status: string, failureCode: string | null = null, triedAgain = false) => {
            cleanup();
            const again = draw({ summary: { status, failureCode, at: status === 'READY' ? '2027-01-05T09:02:00.000Z' : null, triedAgain, waitsUntil: null } });
            return [again, byId('client-data-summary')!.textContent] as const;
        };
        const said = (title: string, text: string) => title + text;
        expect(summary('PENDING')).toEqual([15_000, said(words.detail.summaryPendingTitle, words.detail.summaryPendingDesc)]);
        expect(summary('PARTIAL', 'TOO_MANY_ITEM_MONTHS')).toEqual([0, said(words.detail.summaryPartialTitle, words.detail.summaryPartialDesc)]);
        expect(summary('FAILED', 'UNEXPECTED', true)).toEqual([15_000, said(words.detail.summaryRetryTitle, words.detail.summaryRetryDesc)]);
        expect(summary('FAILED', 'STOPPED_REPEATEDLY')).toEqual([0, said(words.detail.summaryFailedTitle, words.detail.summaryFailedDesc + words.detail.summaryAgainWho)]);
        expect(summary('FAILED', 'DOES_NOT_ADD_UP')).toEqual([0, said(words.detail.summaryFailedTitle, words.detail.summaryMismatchDesc + words.detail.summaryAgainWho)]);
        cleanup();
        draw({ summary: { status: 'PENDING', failureCode: null, at: null, triedAgain: false, waitsUntil: '2027-01-06T05:30:00.000Z' } });
        expect(byId('client-data-summary')!.textContent).toMatch(new RegExp(`^${words.detail.summaryNightTitle}.* at \\d\\d:30 `));
        const [again, ready] = summary('READY');
        expect(again).toBe(0);
        expect(ready).toMatch(/by group and by month: ready since .*2027/);
        // The rows can be read whatever became of it.
        expect(within(screen.getByTestId('client-data-rows')).getByText('A-1')).toBeTruthy();
    });

    it('whose summaries failed for good has them made again by who may', async () => {
        draw({ summary: { status: 'FAILED', failureCode: 'UNEXPECTED', at: null, triedAgain: false, waitsUntil: null }, can: { import: true, readRefusals: true, cancel: false, remove: true, removeLines: false, summariseAgain: true } });
        expect(byId('client-data-summary')?.textContent).toContain(words.detail.summaryAgainHint);
        expect(byId('client-data-summary')?.textContent).not.toContain(words.detail.summaryAgainWho);
        await press(byId('client-data-summarise-again'));
        expect(global.fetch).toHaveBeenCalledWith('/api/t/acme/audits/datasets/d-1/summarise', expect.objectContaining({ method: 'POST' }));
        expect(toast.success).toHaveBeenCalledWith(words.detail.summaryAsked);
    });

    describe('of a completed audit', () => {
        const REMOVABLE = { import: false, readRefusals: true, cancel: false, remove: false, removeLines: true, summariseAgain: false };
        const asked = async (over: Partial<DatasetDetailView> = {}) => {
            draw({ can: REMOVABLE, ...over });
            await press(byId('client-data-remove-rows'));
            return screen.getByRole('dialog');
        };

        it('offers to remove its rows, and says first why, what goes and what stays', async () => {
            const dialog = await asked();
            expect(byId('client-data-delete')).toBeNull();
            expect(within(dialog).getByText(words.detail.removeRowsWhy)).toBeTruthy();
            expect(within(dialog).getByText(/^Gone for good: .*“Sales 2025”/)).toBeTruthy();
            expect(within(dialog).getByText(words.detail.removeRowsStays)).toBeTruthy();
            expect(within(dialog).getByText(words.detail.fileStays)).toBeTruthy();
            expect(within(dialog).queryByText(words.detail.removeRowsMonths)).toBeNull();
            expect(global.fetch).not.toHaveBeenCalled();
            await press(within(dialog).getByRole('button', { name: words.detail.removeRowsConfirm }));
            expect(global.fetch).toHaveBeenCalledWith(expect.stringContaining('/audits/datasets/d-1/remove-lines'), expect.objectContaining({ method: 'POST' }));
        });

        it('says that the client’s file is gone, or that it will go, and never then that it stays', async () => {
            const gone = await asked({ sourceFile: { deletedAt: '2031-02-03T04:05:06.000Z', keptYears: 5 } });
            expect(gone.textContent).toMatch(/file was deleted on .*2031, so these rows cannot be brought back/);
            expect(gone.textContent).not.toContain(words.detail.fileStays);
            cleanup();
            expect((await asked({ sourceFile: { deletedAt: null, keptYears: 5 } })).textContent).toContain('This workspace deletes client files');
        });

        it('says what is lost for good when the months of each item were not kept', async () => {
            const dialog = await asked({ summary: { status: 'PARTIAL', failureCode: 'TOO_MANY_ITEM_MONTHS', at: '2027-01-05T09:02:00.000Z', triedAgain: false, waitsUntil: null } });
            expect(within(dialog).getByText(words.detail.removeRowsMonths)).toBeTruthy();
        });
    });

    describe('whose rows were removed', () => {
        const REMOVED = { linesRemovedAt: '2028-02-01T09:00:00.000Z', linesRemovedBy: { id: 'u-2', name: 'Boris Partner' } };
        const notice = () => byId('client-data-rows-removed')!.textContent!;
        const COMPLETED = { audit: { id: 'a-1', title: 'FY2025', status: 'COMPLETED' } };

        it('says who did it and when, and asks for none', () => {
            delete answers['/audits/datasets/d-1/rows'];
            draw({ ...REMOVED, ...COMPLETED });
            expect(notice()).toMatch(/Boris Partner removed them on .*2028/);
            expect(notice()).not.toContain(words.detail.rowsAgain);
            expect(byId('client-data-rows-heading')?.closest('section')?.hidden).toBe(true);
            expect(byId('client-data-totals')).not.toBeNull();
            expect(byId('client-data-summary')).not.toBeNull();
        });

        it('says how to have them again once the audit is open, or that they cannot be had', () => {
            draw(REMOVED);
            expect(notice()).toContain(words.detail.rowsAgain);
            cleanup();
            draw({ ...REMOVED, sourceFile: { deletedAt: '2031-02-03T04:05:06.000Z', keptYears: 5 } });
            expect(notice()).not.toContain(words.detail.rowsAgain);
            expect(notice()).toMatch(/deleted on .*2031, so these rows cannot be brought back/);
        });

        it('is deleted with its summaries, and not with rows that went long ago', async () => {
            draw(REMOVED);
            await press(byId('client-data-delete'));
            const dialog = screen.getByRole('dialog').textContent!;
            expect(dialog).toMatch(/rows of “Sales 2025” were removed on .*2028\. Now its summaries are deleted for good too/);
            expect(dialog).not.toMatch(/All .* rows/);
        });

        it('says so in the list, beside how many there were', () => {
            answers['/audits/datasets?auditId=a-1'] = { datasets: [dataset(REMOVED)], nextCursor: null };
            render(<DatasetsClient tenantSlug="acme" mayImport />);
            expect(within(screen.getByTestId('client-data-table')).getByText(words.list.rowsRemoved)).toBeTruthy();
            cleanup();
            answers['/audits/datasets?auditId=a-1'] = { datasets: [dataset()], nextCursor: null };
            render(<DatasetsClient tenantSlug="acme" mayImport />);
            expect(within(screen.getByTestId('client-data-table')).queryByText(words.list.rowsRemoved)).toBeNull();
        });
    });

    it('that was refused shows why, row by row, with a download and another try from here', () => {
        expect(draw({ status: 'REFUSED', failureCode: 'HAS_REFUSED_ROWS', refusedRows: 40, rowsTotal: 0 })).toBe(0);
        expect(byId('client-data-why')).not.toBeNull();
        expect(byId('client-data-groups')?.textContent).toContain('Мостри');
        expect(within(screen.getByTestId('client-data-refusals')).getByText(words.detail.emptyCell)).toBeTruthy();
        // Of a row refused whole nothing is quoted, which is not to say that it was empty.
        expect(within(screen.getByTestId('client-data-refusals')).getByText('—')).toBeTruthy();
        expect(byId('client-data-refusals-cut')).not.toBeNull();
        expect(byId('client-data-refusals-download')?.getAttribute('href')).toBe('/api/t/acme/audits/datasets/d-1/refusals/export');
        expect(byId('client-data-again')?.getAttribute('href')).toBe('/t/acme/audits/datasets/new?item=item-1&from=d-1');
    });

    it('that was refused shows no client cell to somebody who may not read them', () => {
        draw({ status: 'REFUSED', failureCode: 'HAS_REFUSED_ROWS', refusedRows: 40, can: { import: false, readRefusals: false, cancel: false, remove: false, removeLines: false, summariseAgain: false } });
        expect(byId('client-data-why')).not.toBeNull();
        expect(byId('client-data-groups')).toBeNull();
        expect(byId('client-data-refusals-download')).toBeNull();
        expect(byId('client-data-again')).toBeNull();
    });

    it('of data already here links to that data and offers no other try', () => {
        draw({ status: 'REFUSED', failureCode: 'SAME_AS_EXISTING', sameAsId: 'd-0', sameAs: 'WHOLE' });
        expect(byId('client-data-why')?.textContent).toContain(words.problem.SAME_AS_EXISTING);
        expect(byId('client-data-same')?.getAttribute('href')).toBe('/t/acme/audits/datasets/d-0');
        expect(byId('client-data-again')).toBeNull();
        expect(byId('client-data-delete')).not.toBeNull();
    });

    it('of more rows than a file may have leads to the request, where no choice helps', () => {
        const tooMany = { status: 'REFUSED', failureCode: 'TABULAR_TOO_MANY_ROWS' };
        draw({ ...tooMany, failureLimit: 3_000_000 });
        expect(byId('client-data-again')).toBeNull();
        expect(byId('client-data-request')?.getAttribute('href')).toBe('/t/acme/audits/requests/r-1');
        cleanup();
        // Another sheet of the workbook may be shorter.
        draw({ ...tooMany, failureLimit: 200_000, file: { name: 'a.xlsx', bytes: 1, sha256: 'a', kind: 'xlsx', sheetName: 'S' } });
        expect([byId('client-data-request'), byId('client-data-again')]).not.toContain(null);
        cleanup();
        // Refused under a lower limit than there is now.
        draw({ ...tooMany, failureLimit: 100_000 });
        expect(byId('client-data-request')).toBeNull();
        expect(byId('client-data-again')).not.toBeNull();
    });

    it('of data here without its rows, or since deleted, says so and offers another try', () => {
        const same = { status: 'REFUSED', failureCode: 'SAME_AS_EXISTING', sameAsId: 'd-0' };
        draw({ ...same, sameAs: 'WITHOUT_ROWS' });
        expect(byId('client-data-why')?.textContent).toContain(words.detail.sameWithoutRows);
        expect(byId('client-data-why')?.textContent).not.toContain(words.problem.SAME_AS_EXISTING);
        expect(byId('client-data-same')).not.toBeNull();
        expect(byId('client-data-again')).not.toBeNull();
        cleanup();
        draw({ ...same, sameAs: 'DELETED' });
        expect(byId('client-data-why')?.textContent).toContain(words.detail.sameDeleted);
        expect(byId('client-data-same')).toBeNull();
        expect(byId('client-data-again')).not.toBeNull();
    });

    it('that failed for no named reason still says so', () => {
        draw({ status: 'FAILED', failureCode: 'A_CODE_OF_ANOTHER_RELEASE' });
        expect(byId('client-data-why')?.textContent).toContain(words.problemElsewhere);
    });

    it('is deleted only after the question is answered, once', async () => {
        draw();
        await press(byId('client-data-delete'));
        expect(screen.getByRole('dialog').textContent).toMatch(/All .* rows of “Sales 2025” are deleted for good, with the summaries .*can be imported again/);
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

    it('names the test count and the valuation that need it, where they can be opened', async () => {
        global.fetch = jest.fn(async () => ({ ok: false, status: 409, json: async () => ({ error: { message: 'an English sentence', details: { reason: 'DATASET_IN_USE', uses: [{ kind: 'COUNT', id: 'c-7', number: 7 }, { kind: 'VALUATION', id: 'r-8', number: 8 }] } } }) })) as never;
        draw();
        await press(byId('client-data-delete'));
        await press(screen.getByRole('button', { name: words.detail.deleteConfirm }));
        const notice = byId('client-data-in-use')!;
        expect(notice.textContent).toContain(words.problem.DATASET_IN_USE);
        expect([...notice.querySelectorAll('a')].map((link) => [link.getAttribute('href'), /\d/.exec(link.textContent!)?.[0]])).toEqual([
            ['/t/acme/audits/inventory/counts/c-7', '7'],
            ['/t/acme/audits/inventory/valuation/r-8', '8'],
        ]);
        expect(toast.success).not.toHaveBeenCalled();
    });

    it('that was deleted stays as a record without its rows', () => {
        draw({ status: 'DELETED', deletedAt: '2027-01-06T09:00:00.000Z', deletedBy: { id: 'u-2', name: 'Boris Partner' }, can: { import: true, readRefusals: true, cancel: false, remove: false, removeLines: false, summariseAgain: false } });
        expect(byId('client-data-deleted')?.textContent).toContain('Boris Partner');
        expect(screen.queryByTestId('client-data-rows')).toBeNull();
        expect(byId('client-data-delete')).toBeNull();
    });
});
