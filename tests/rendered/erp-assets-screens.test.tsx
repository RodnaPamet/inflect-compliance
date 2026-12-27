/**
 * The fixed-asset screens (Inflect Business P18), rendered over one book.
 *
 *   1. The register lists what the server read, says what is missing when it
 *      is empty, and offers a new asset only to a person who keeps the books.
 *   2. A dialog is one command: sent again after no answer it carries the
 *      same id, and every step names the version on screen.
 *   3. A refusal is a sentence, never the reason code; a record that changed
 *      meanwhile closes the dialog and is read again.
 *   4. Nobody is offered the approval of their own work.
 *   5. Accounting and tax depreciation stand side by side, and a month with
 *      no charge is a dash, never a zero.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

jest.mock('next-intl', () => {
    const en = jest.requireActual('../../messages/en.json') as Record<string, unknown>;
    const resolve = (ns: string, key: string): unknown =>
        `${ns}.${key}`.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), en);
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    const make = (ns: string) => {
        const hit = cache.get(ns);
        if (hit) return hit;
        const t = (key: string, params?: Record<string, unknown>) => {
            let v = resolve(ns, key);
            if (typeof v !== 'string') return key;
            if (params) for (const [p, val] of Object.entries(params)) v = (v as string).replace(new RegExp('\\{' + p + '\\}', 'g'), String(val));
            return v as string;
        };
        cache.set(ns, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

const mockPush = jest.fn();
const mockRefresh = jest.fn();
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: mockPush, replace: jest.fn(), refresh: mockRefresh, back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/erp/assets',
    useSearchParams: () => new URLSearchParams(window.location.search),
}));

jest.mock('@/lib/tenant-context-provider', () => {
    const context = { tenantSlug: 'acme' };
    const apiUrl = (path: string) => `/api/t/acme${path}`;
    return {
        ...jest.requireActual('@/lib/tenant-context-provider'),
        useTenantContext: () => context,
        useTenantHref: () => (path: string) => `/t/acme${path}`,
        useTenantApiUrl: () => apiUrl,
    };
});

const mockToast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn(), message: jest.fn(), dismiss: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({
    ...jest.requireActual('@/components/ui/hooks'),
    useToast: () => mockToast,
}));

const mockSwrStore = new Map<string, unknown>();
const mockMutate = jest.fn(() => Promise.resolve());
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string | null, options?: { fallbackData?: unknown }) => ({
        data: path && mockSwrStore.has(path) ? mockSwrStore.get(path) : options?.fallbackData,
        error: undefined,
        isLoading: false,
        isValidating: false,
        mutate: mockMutate,
    }),
}));

jest.mock('@/components/ui/combobox', () => ({
    Combobox: ({
        id,
        options,
        selected,
        setSelected,
    }: {
        id: string;
        options: Array<{ value: string; label: string }>;
        selected: { value: string } | null;
        setSelected: (o: { value: string; label: string } | null) => void;
    }) => (
        <select data-testid={id} value={selected?.value ?? '__none'} onChange={(e) => setSelected(options.find((o) => o.value === e.target.value) ?? null)}>
            <option value="__none">—</option>
            {options.map((o) => (
                <option key={o.value} value={o.value}>
                    {o.label}
                </option>
            ))}
        </select>
    ),
}));

jest.mock('@/components/ui/date-picker/date-picker', () => ({
    DatePicker: ({ id, onChange }: { id: string; onChange: (d: Date | null) => void }) => (
        <input data-testid={id} onChange={(e) => onChange(e.target.value ? new Date(`${e.target.value}T00:00:00`) : null)} />
    ),
}));

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { AssetsClient } from '@/app/t/[tenantSlug]/(app)/erp/assets/AssetsClient';
import { AssetClient } from '@/app/t/[tenantSlug]/(app)/erp/assets/[assetId]/AssetClient';
import {
    assetChargesPath,
    assetClassesPath,
    assetListPath,
    depreciationLinesPath,
    depreciationPath,
    rollForwardPath,
    type AssetClassRow,
    type AssetDetailWire,
    type AssetEventWire,
    type AssetRow,
    type AssetView,
    type AssetViewer,
    type DepreciationRunRow,
    type RollForwardWire,
} from '@/lib/erp/assets/register-ui';
import { closeApproverPath } from '@/lib/erp/close/close-ui';

const BOOK = { id: 'b1', code: 'MAIN', entityLabel: 'Acme Ltd' };
const PERIODS = ['2026-01', '2026-02', '2026-03'].map((periodCode) => ({ periodCode, status: 'OPEN' }));
const KEEPER: AssetViewer = { userId: 'u-ana', manages: true, approves: false, onePersonAllowed: false };
const APPROVER: AssetViewer = { ...KEEPER, userId: 'u-boris', manages: false, approves: true };
const BOTH: AssetViewer = { ...KEEPER, approves: true };
const READER: AssetViewer = { ...KEEPER, userId: 'u-rea', manages: false };
/** The preparer, in a book where the owner let one person approve. */
const ALONE: AssetViewer = { ...BOTH, onePersonAllowed: true };

const ACCOUNTS = {
    costAccount: '204', accumulatedAccount: '2414', expenseAccount: '603', impairmentAccount: '608', gainAccount: '709', lossAccount: '609',
};
function classRow(over: Partial<AssetClassRow> = {}): AssetClassRow {
    return { id: 'c1', bookId: 'b1', code: 'MACH', label: 'Machines', ...ACCOUNTS, usefulLifeMonths: 60, taxCategory: 'II', classStatus: 'ACTIVE', version: 3, ...over } as unknown as AssetClassRow;
}
function assetRow(over: Partial<AssetRow> = {}): AssetRow {
    return {
        id: 'a1', bookId: 'b1', assetNumber: 7, label: 'Milling machine', currency: 'EUR', costMinor: '1200000', writtenOffMinor: '40000', carryingMinor: '1160000',
        acquiredOn: '2026-01-10', inServiceOn: '2026-01-12', assetStatus: 'ACTIVE', assetClass: { code: 'MACH', label: 'Machines' }, version: 5, ...over,
    } as unknown as AssetRow;
}
function runRow(over: Partial<DepreciationRunRow> = {}): DepreciationRunRow {
    return {
        id: 'r1', bookId: 'b1', runNo: 4, periodCode: '2026-02', currency: 'EUR', bookTotalMinor: '20000', taxTotalMinor: '30000', runStatus: 'PREPARED', journalId: null,
        preparedByUserId: 'u-ana', approvedAt: null, closedCode: null, version: 2, createdAt: '2026-03-01T08:00:00.000Z', ...over,
    } as unknown as DepreciationRunRow;
}
function event(over: Partial<AssetEventWire> = {}): AssetEventWire {
    return {
        id: 'e1', bookId: 'b1', assetId: 'a1', eventNo: 1, eventKind: 'IMPAIRMENT', evidenceReference: 'Protocol 12', eventStatus: 'PROPOSED', journalId: null,
        proposedByUserId: 'u-ana', decidedByUserId: null, decidedAt: null, closedCode: null, version: 6, createdAt: '2026-03-01T08:00:00.000Z', effectiveOn: '2026-02-28',
        change: {}, content: {
            fromPeriod: '2026-03', shares: null, impairmentMinor: 10000, disposal: null,
            components: [{ componentNo: 1, lifeMonths: 57, depreciableMinor: 1150000, residualMinor: 0 }],
        }, ...over,
    } as unknown as AssetEventWire;
}
function detail(over: Partial<AssetDetailWire> = {}): AssetDetailWire {
    const revision = { revision: 1, firstPeriod: '2026-02', priorMinor: '0', depreciableMinor: '1200000', residualMinor: '0' };
    return {
        id: 'a1', bookId: 'b1', assetNumber: 7, label: 'Milling machine', classId: 'c1', currency: 'EUR', sourceKind: 'SUPPLIER_BILL', sourceBillId: 'bill1',
        sourceJournalId: 'j1', sourceAccount: '207', sourceReference: 'INV-77', itAssetId: null, acquiredOn: '2026-01-10', inServiceOn: '2026-01-12', disposedOn: null,
        costMinor: '1200000', accounts: ACCOUNTS, assetStatus: 'ACTIVE', capitalizationJournalId: null, preparedByUserId: 'u-ana', approvedByUserId: 'u-boris',
        closedCode: null, version: 5, assetClass: { code: 'MACH', label: 'Machines', taxCategory: 'II' }, recognisedOn: '2026-01-12',
        components: [
            {
                id: 'k1', componentNo: 1, label: 'Milling machine', costMinor: '1200000', impairedMinor: '0', lastChargedPeriod: '2026-02',
                schedules: [
                    {
                        purpose: 'BOOK', writtenOffMinor: '20000', carryingMinor: '1180000', chargedMinor: '20000', revisions: [{ ...revision, lifeMonths: 60, annualRateBp: null }],
                        forecast: [{ periodCode: '2026-03', amountMinor: '20000', cumulativeMinor: '40000' }], forecastTruncated: false,
                    },
                    {
                        purpose: 'TAX', writtenOffMinor: '60000', carryingMinor: '1140000', chargedMinor: '60000', revisions: [{ ...revision, lifeMonths: null, annualRateBp: 3000 }],
                        forecast: [
                            { periodCode: '2026-03', amountMinor: '30000', cumulativeMinor: '90000' },
                            { periodCode: '2026-04', amountMinor: '30000', cumulativeMinor: '120000' },
                        ],
                        forecastTruncated: false,
                    },
                ],
            },
        ],
        allocations: [{ revision: 1, fromPeriod: '2026-02', shares: [{ costCenter: 'CC1', department: null, shareBp: 10000 }] }],
        events: [], eventsTruncated: false, ...over,
    } as unknown as AssetDetailWire;
}

function respond(status: number, body: unknown) {
    return Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body), text: () => Promise.resolve(JSON.stringify(body)) } as Response);
}
const refuse = (reason: string, extra: Record<string, unknown> = {}) =>
    respond(409, { error: { code: 'CONFLICT', message: 'Refused by the server.', details: { reason, ...extra } } });

let fetchMock: jest.Mock;
beforeEach(() => {
    mockSwrStore.clear();
    for (const mock of [mockPush, mockRefresh, mockMutate, mockToast.error, mockToast.success]) mock.mockClear();
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
});

function sent(call = 0): { url: string; body: Record<string, unknown> } {
    const [url, init] = fetchMock.mock.calls[call] as [string, RequestInit];
    return { url, body: JSON.parse(String(init.body)) as Record<string, unknown> };
}
const byId = (id: string) => document.getElementById(id);
async function press(id: string) {
    const button = byId(id);
    if (!button) throw new Error(`No #${id} on the page`);
    await act(async () => {
        fireEvent.click(button);
    });
}
function choose(id: string, value: string) {
    fireEvent.change(screen.getByTestId(id), { target: { value } });
}
function type(id: string, value: string) {
    fireEvent.change(byId(id) as HTMLInputElement, { target: { value } });
}


interface Shown {
    view?: AssetView;
    viewer?: AssetViewer;
    assets?: AssetRow[];
    classes?: AssetClassRow[];
    runs?: DepreciationRunRow[];
    movements?: RollForwardWire;
    filters?: Record<string, string>;
    books?: Array<typeof BOOK>;
}
function renderRegister({ view = 'register', viewer = KEEPER, assets = [], classes = [classRow()], runs = [], movements, filters = {}, books = [BOOK] }: Shown = {}) {
    const bookId = books[0]?.id ?? null;
    window.history.replaceState(null, '', `/t/acme/erp/assets?${new URLSearchParams(filters)}`);
    return render(
        <AssetsClient
            books={books}
            initialBookId={bookId}
            initialPeriods={PERIODS}
            today="2026-03-20"
            initialView={view}
            serverFilters={bookId ? { book: bookId, ...filters } : {}}
            viewer={viewer}
            seeds={{
                classes: { path: bookId && assetClassesPath(bookId), data: { classes } as never },
                assets: { path: bookId && assetListPath(bookId, { status: filters.status }), data: { assets, nextCursor: null } as never },
                movements: { path: bookId && rollForwardPath(bookId, '2026-01', '2026-03'), data: movements ?? null },
                runs: { path: bookId && depreciationPath(bookId), data: { runs, nextCursor: null } as never },
                approver: { path: bookId && closeApproverPath(bookId), data: { bookId, secondApprover: !viewer.onePersonAllowed, revision: 0, history: [], can: { change: false } } as never },
            }}
        />,
    );
}
const money = (text: string | null | undefined) => (text ?? '').replace(/[\s\u00a0,.€]/g, '');

describe('the register', () => {
    it('lists each asset with its cost, what is written off and what it is carried at, and opens it', () => {
        renderRegister({ assets: [assetRow()] });
        const table = screen.getByTestId('erp-assets-table');
        const row = within(table).getByText('Milling machine').closest('tr') as HTMLElement;
        for (const amount of ['1200000', '40000', '1160000']) expect(money(row.textContent)).toContain(amount);
        expect(within(row).getByText('In use')).toBeInTheDocument();
        fireEvent.click(row);
        expect(mockPush).toHaveBeenCalledWith('/t/acme/erp/assets/a1?book=b1');
        expect(byId('erp-assets-export')?.getAttribute('href')).toBe('/api/t/acme/erp/books/b1/assets/export?periodCode=2026-03');
    });

    it('says what to do when it is empty, and says something else when a filter hides everything', () => {
        const { unmount } = renderRegister();
        expect(screen.getByText('No assets yet')).toBeInTheDocument();
        unmount();
        renderRegister({ filters: { status: 'DISPOSED' } });
        expect(screen.getByText('No matching assets')).toBeInTheDocument();
    });

    it('asks for a class first: without one there is no account to draft an asset to', () => {
        renderRegister({ classes: [classRow({ classStatus: 'RETIRED' } as Partial<AssetClassRow>)] });
        expect(byId('erp-assets-needs-class')).toBeInTheDocument();
        expect(byId('erp-assets-new')).toBeNull();
    });

    it('offers nothing to change to a reader, in any view', () => {
        const views: Array<[AssetView, string[]]> = [
            ['register', ['erp-assets-new', 'erp-assets-needs-class']],
            ['depreciation', ['erp-depreciation-new']],
            ['classes', ['erp-asset-class-new', 'erp-asset-class-edit-c1', 'erp-asset-class-retire-c1']],
        ];
        for (const [view, ids] of views) {
            const { unmount } = renderRegister({ view, viewer: READER, assets: [assetRow()] });
            expect(byId('erp-assets-status')).toBeInTheDocument();
            for (const id of ids) expect(byId(id)).toBeNull();
            unmount();
        }
    });

    it('names no book when the workspace has none', () => {
        renderRegister({ books: [] });
        expect(screen.getByText('No books yet')).toBeInTheDocument();
        expect(byId('erp-assets-new')).toBeNull();
    });
});

describe('a new asset', () => {
    beforeEach(() => {
        mockSwrStore.set('/erp/supplier-bills?bookId=b1&status=APPROVED&limit=100', {
            items: [
                { id: 'bill1', billNumber: 'INV-77', documentDay: '2026-01-10', currency: 'EUR', netMinor: 1200000, journalId: 'j1' },
                { id: 'bill2', billNumber: 'INV-78', documentDay: '2026-01-11', currency: 'EUR', netMinor: 500, journalId: null },
            ],
            nextCursor: null,
        });
    });
    const fill = () => {
        choose('erp-asset-bill', 'bill1');
        type('erp-asset-label', 'Milling machine');
        choose('erp-asset-class', 'c1');
        choose('erp-asset-acquired', '2026-01-10');
        choose('erp-asset-in-service', '2026-01-12');
        type('erp-asset-reference', 'INV-77');
    };

    it('drafts from a posted bill, starting from its amount, and sends the same command again after no answer', async () => {
        renderRegister();
        await press('erp-assets-new');
        expect(within(screen.getByTestId('erp-asset-bill')).queryByText(/INV-78/)).toBeNull();
        fill();
        fetchMock.mockRejectedValueOnce(new TypeError('offline')).mockReturnValueOnce(respond(201, { id: 'a9' }));
        await press('erp-asset-new-confirm');
        expect(byId('erp-asset-new-error')?.textContent).toMatch(/not done twice/);
        await press('erp-asset-new-confirm');
        const [first, again] = [sent(0), sent(1)];
        expect(first.url).toBe('/api/t/acme/erp/books/b1/assets');
        expect(first.body).toEqual({
            commandId: expect.stringMatching(/\S{8,}/), label: 'Milling machine', classId: 'c1', source: { kind: 'SUPPLIER_BILL', billId: 'bill1' }, reference: 'INV-77',
            acquiredOn: '2026-01-10', inServiceOn: '2026-01-12', components: [{ label: 'Milling machine', cost: '12000.00' }],
        });
        expect(again.body).toEqual(first.body);
        expect(mockPush).toHaveBeenCalledWith('/t/acme/erp/assets/a9?book=b1');
    });

    it('names what is missing without asking the server, and gives a refusal its figure', async () => {
        renderRegister();
        await press('erp-assets-new');
        await press('erp-asset-new-confirm');
        expect(byId('erp-asset-new-error')?.textContent).toBe('Name the asset.');
        // Beside the buttons, not at the end of the part that scrolls.
        expect(byId('erp-asset-new')?.contains(byId('erp-asset-new-error'))).toBe(false);
        expect(fetchMock).not.toHaveBeenCalled();
        fill();
        fetchMock.mockReturnValueOnce(refuse('ERP_ASSET_ABOVE_SOURCE', { remainingMinor: '250000' }));
        await press('erp-asset-new-confirm');
        const said = byId('erp-asset-new-error')?.textContent ?? '';
        expect(said).toMatch(/left to capitalise/);
        expect(money(said)).toContain('250000');
        expect(said).not.toContain('ERP_');
    });

    it('takes an opening record with what was written off before', async () => {
        renderRegister();
        await press('erp-assets-new');
        await press('erp-asset-source-OPENING');
        type('erp-asset-label', 'Old press');
        choose('erp-asset-class', 'c1');
        choose('erp-asset-opening-period', '2026-01');
        choose('erp-asset-acquired', '2024-05-02');
        choose('erp-asset-in-service', '2024-05-02');
        type('erp-asset-reference', 'Inventory 3');
        type('erp-asset-component-cost-0', '6000');
        type('erp-asset-component-life-0', '40');
        type('erp-asset-component-prior-book-0', '2000,50');
        fetchMock.mockReturnValueOnce(respond(201, { id: 'a10' }));
        await press('erp-asset-new-confirm');
        expect(sent().body).toMatchObject({
            source: { kind: 'OPENING', openingPeriod: '2026-01' }, components: [{ label: 'Old press', cost: '6000.00', lifeMonths: 40, priorBook: '2000.50' }],
        });
    });
});

describe('the movements', () => {
    const row = {
        costAccount: '204', accumulatedAccount: '2414', openingCostMinor: '0', additionsMinor: '1200000', disposalsMinor: '0', closingCostMinor: '1200000',
        openingAccumulatedMinor: '0', broughtInMinor: '0', chargedMinor: '40000', impairedMinor: '0', releasedMinor: '0', closingAccumulatedMinor: '40000', agrees: false,
    };
    it('shows cost, written off and carried at, and names the accounts the ledger differs on', () => {
        renderRegister({ view: 'movements', movements: { currency: 'EUR', agrees: false, rows: [row] } as unknown as RollForwardWire });
        const table = screen.getByTestId('erp-assets-movements-table');
        const carried = within(table).getByText('Carried at').closest('tr') as HTMLElement;
        expect(money(carried.textContent)).toContain('1160000');
        const cost = within(table).getAllByText('Cost')[0].closest('tr') as HTMLElement;
        expect(cost.textContent).toContain('—');
        expect(byId('erp-assets-movements-notice')?.textContent).toContain('204 / 2414');
    });

    it('reads nothing while the first month is after the last', () => {
        renderRegister({ view: 'movements', filters: { from: '2026-03', to: '2026-01' } });
        expect(byId('erp-assets-window-notice')).toBeInTheDocument();
        expect(byId('erp-assets-export')).toBeNull();
    });
});

describe('the depreciation batches', () => {
    const openBatch = (run: DepreciationRunRow, viewer: AssetViewer) => {
        mockSwrStore.set(depreciationLinesPath('b1', 'r1'), {
            ...run, nextCursor: null,
            lines: [{ id: 'l1', assetId: 'a1', assetNumber: 7, assetLabel: 'Milling machine', componentNo: 1, componentLabel: 'Spindle', purpose: 'TAX', amountMinor: '30000', cumulativeMinor: '60000' }],
        });
        renderRegister({ view: 'depreciation', viewer, runs: [run] });
        fireEvent.click(within(screen.getByTestId('erp-depreciation-table')).getByText('2026-02').closest('tr') as HTMLElement);
    };

    it('prepares the first open month after the last posted one', async () => {
        renderRegister({ view: 'depreciation', runs: [runRow({ runStatus: 'POSTED', periodCode: '2026-01' })] });
        await press('erp-depreciation-new');
        expect(screen.getByTestId('erp-depreciation-period')).toHaveValue('2026-02');
        fetchMock.mockReturnValueOnce(refuse('ERP_DEPRECIATION_EARLIER_DUE', { periodCode: '2026-01' }));
        await press('erp-depreciation-prepare-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/books/b1/depreciation', body: { commandId: expect.any(String), periodCode: '2026-02' } });
        expect(byId('erp-depreciation-prepare-error')?.textContent).toMatch(/earlier open month.*2026-01/);
    });

    it('says who approves it, and never offers the approval to the person who prepared it', () => {
        openBatch(runRow(), BOTH);
        expect(byId('erp-depreciation-batch-stands')?.textContent).toMatch(/You prepared this batch/);
        expect(byId('erp-depreciation-approve')).toBeNull();
        expect(byId('erp-depreciation-discard')).toBeInTheDocument();
        expect(within(screen.getByTestId('erp-depreciation-lines-table')).getByText('Tax')).toBeInTheDocument();
    });

    it('offers it to the person who prepared it where one person is enough, and says it will be marked', async () => {
        openBatch(runRow(), ALONE);
        expect(byId('erp-depreciation-batch-stands')?.textContent).not.toMatch(/You prepared this batch/);
        await press('erp-depreciation-approve');
        expect(byId('erp-asset-step-alone')?.textContent).toMatch(/marked as approved by one person/);
    });

    it('marks a batch one person prepared and approved', () => {
        openBatch(runRow({ runStatus: 'POSTED', approvedAt: '2026-03-02T08:00:00.000Z', approvedAlone: true }), READER);
        expect(screen.getByRole('dialog').textContent).toMatch(/Approved by one person/);
    });

    it('approves at the version on screen, and a batch that changed is read again', async () => {
        openBatch(runRow(), APPROVER);
        expect(byId('erp-depreciation-discard')).toBeNull();
        await press('erp-depreciation-approve');
        fetchMock.mockReturnValueOnce(refuse('ERP_STALE_VERSION'));
        await press('erp-asset-step-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/books/b1/depreciation/r1/approve', body: { expectedVersion: 2 } });
        expect(byId('erp-asset-step')).toBeNull();
        expect(mockToast.error).toHaveBeenCalledWith(expect.stringMatching(/repeat your step/));
        expect(mockMutate).toHaveBeenCalled();
    });

    it('discards with a reason from the list', async () => {
        openBatch(runRow(), KEEPER);
        await press('erp-depreciation-discard');
        expect(byId('erp-asset-close-confirm')).toBeDisabled();
        choose('erp-asset-close-reason', 'WRONG_AMOUNT');
        fetchMock.mockReturnValueOnce(respond(200, {}));
        await press('erp-asset-close-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/books/b1/depreciation/r1/discard', body: { expectedVersion: 2, closedCode: 'WRONG_AMOUNT' } });
        expect(mockToast.success).toHaveBeenCalledWith('The batch is discarded.');
    });
});

describe('the classes', () => {
    it('sends only what changed, with the version, and says when nothing did', async () => {
        renderRegister({ view: 'classes' });
        await press('erp-asset-class-edit-c1');
        await press('erp-asset-class-form-confirm');
        expect(byId('erp-asset-class-form-error')?.textContent).toBe('Nothing is changed yet.');
        type('erp-asset-class-life', '72');
        fetchMock.mockReturnValueOnce(respond(200, {}));
        await press('erp-asset-class-form-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/books/b1/assets/classes/c1', body: { expectedVersion: 3, usefulLifeMonths: 72 } });
        expect((fetchMock.mock.calls[0] as [string, RequestInit])[1].method).toBe('PATCH');
    });

    it('retires after asking', async () => {
        renderRegister({ view: 'classes' });
        await press('erp-asset-class-retire-c1');
        expect(fetchMock).not.toHaveBeenCalled();
        fetchMock.mockReturnValueOnce(respond(200, {}));
        await press('erp-asset-class-retire-confirm');
        expect(sent().body).toEqual({ expectedVersion: 3, retire: true });
    });
});

const openTab = (name: string) => fireEvent.click(screen.getByRole('tab', { name: new RegExp(name) }));

describe('one asset', () => {
    it('shows accounting beside tax for each component', () => {
        render(<AssetClient asset={detail()} viewer={READER} />);
        expect(money(screen.getByTestId('erp-asset-schedule-BOOK').textContent)).toContain('1180000');
        expect(money(screen.getByTestId('erp-asset-schedule-TAX').textContent)).toContain('1140000');
        expect(screen.getByTestId('erp-asset-schedule-TAX').textContent).toContain('30');
        for (const act of ['submit', 'approve', 'change', 'reject', 'withdraw']) expect(byId(`erp-asset-${act}`)).toBeNull();
    });

    it('lines up posted and coming months, and a month with no charge is a dash', () => {
        mockSwrStore.set(assetChargesPath('b1', 'a1'), {
            charges: [
                { id: 'h2', componentNo: 1, periodCode: '2026-02', purpose: 'BOOK', amountMinor: '20000', cumulativeMinor: '20000', journalId: 'j5' },
                { id: 'h3', componentNo: 1, periodCode: '2026-02', purpose: 'TAX', amountMinor: '30000', cumulativeMinor: '60000', journalId: null },
                { id: 'h1', componentNo: 1, periodCode: '2026-01', purpose: 'TAX', amountMinor: '30000', cumulativeMinor: '30000', journalId: null },
            ],
            nextCursor: null,
        });
        render(<AssetClient asset={detail()} viewer={READER} />);
        openTab('Schedule');
        const posted = screen.getByTestId('erp-asset-posted-table');
        const january = within(posted).getByText('2026-01').closest('tr') as HTMLElement;
        expect(january.textContent).toContain('—');
        expect(january.textContent).not.toMatch(/\b0[.,]00/);
        const february = within(posted).getByText('2026-02').closest('tr') as HTMLElement;
        expect(within(february).getByRole('link')).toHaveAttribute('href', '/t/acme/erp/journals/j5');
        const april = within(screen.getByTestId('erp-asset-forecast-table')).getByText('2026-04').closest('tr') as HTMLElement;
        expect(april.textContent).toContain('—');
        expect(money(april.textContent)).toContain('120000');
    });

    it('tells the preparer that another person decides, and offers them no approval', () => {
        render(<AssetClient asset={detail({ assetStatus: 'PENDING_APPROVAL' })} viewer={BOTH} />);
        expect(byId('erp-asset-own-work')).toBeInTheDocument();
        expect(byId('erp-asset-approve')).toBeNull();
        expect(byId('erp-asset-reject')).toBeNull();
        expect(byId('erp-asset-withdraw')).toBeInTheDocument();
    });

    it('lets the preparer decide where one person is enough, after saying so', async () => {
        const { unmount } = render(<AssetClient asset={detail({ assetStatus: 'PENDING_APPROVAL', sourceAccount: '204' })} viewer={ALONE} />);
        expect(byId('erp-asset-own-work')).toBeNull();
        expect(byId('erp-asset-reject')).toBeInTheDocument();
        await press('erp-asset-approve');
        expect(byId('erp-asset-step-alone')?.textContent).toMatch(/marked as approved by one person/);
        unmount();
        render(<AssetClient asset={detail({ assetStatus: 'PENDING_APPROVAL', sourceAccount: '204' })} viewer={{ ...ALONE, userId: 'u-boris' }} />);
        await press('erp-asset-approve');
        expect(byId('erp-asset-step-alone')).toBeNull();
    });

    it('marks an asset and a change one person approved alone', () => {
        const { unmount } = render(<AssetClient asset={detail({ approvedAlone: false })} viewer={READER} />);
        expect(document.body.textContent).not.toMatch(/Approved by one person/);
        unmount();
        const own = render(<AssetClient asset={detail({ approvedAlone: true })} viewer={READER} />);
        expect(document.body.textContent).toMatch(/Approved by one person/);
        own.unmount();
        render(<AssetClient asset={detail({ events: [event({ eventStatus: 'POSTED', approvedAlone: true })] })} viewer={READER} />);
        openTab('Changes');
        expect(screen.getByTestId('erp-asset-change-1').textContent).toMatch(/Approved by one person/);
    });

    it('approves at the version on screen, with an entry date only where an entry moves the cost', async () => {
        const { unmount } = render(<AssetClient asset={detail({ assetStatus: 'PENDING_APPROVAL', sourceAccount: '204' })} viewer={APPROVER} />);
        await press('erp-asset-approve');
        expect(screen.queryByTestId('erp-asset-step-entry-date')).toBeNull();
        unmount();
        render(<AssetClient asset={detail({ assetStatus: 'PENDING_APPROVAL' })} viewer={APPROVER} />);
        await press('erp-asset-approve');
        choose('erp-asset-step-entry-date', '2026-01-15');
        fetchMock.mockReturnValueOnce(respond(200, {}));
        await press('erp-asset-step-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/books/b1/assets/a1/approve', body: { expectedVersion: 5, entryDate: '2026-01-15' } });
        expect(mockRefresh).toHaveBeenCalled();
    });

    it('reads a changed asset again and asks the person to act again', async () => {
        render(<AssetClient asset={detail({ assetStatus: 'DRAFT' })} viewer={KEEPER} />);
        await press('erp-asset-submit');
        fetchMock.mockReturnValueOnce(refuse('ERP_STALE_VERSION'));
        await press('erp-asset-step-confirm');
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(byId('erp-asset-step')).toBeNull();
        expect(mockRefresh).toHaveBeenCalled();
        expect(mockToast.error).toHaveBeenCalledWith(expect.stringMatching(/repeat your step/));
    });

    it('carries nothing once disposed of, and says only what was written off before', () => {
        const sold = detail({ assetStatus: 'DISPOSED' });
        for (const c of sold.components) for (const s of c.schedules) s.carryingMinor = '0';
        render(<AssetClient asset={sold} viewer={READER} />);
        expect(money(byId('erp-asset-written-off')?.textContent)).toContain('20000');
        expect(money(byId('erp-asset-written-off')?.textContent)).not.toContain('1200000');
        expect(money(byId('erp-asset-carrying')?.textContent)).toMatch(/\D0+$|^0+$/);
    });

    it('says why a closed asset was closed', () => {
        render(<AssetClient asset={detail({ assetStatus: 'REJECTED', closedCode: 'WRONG_LIFE' } as Partial<AssetDetailWire>)} viewer={KEEPER} />);
        expect(byId('erp-asset-stands')?.textContent).toMatch(/rejected.*wrong life/i);
    });
});

describe('a change to an asset', () => {
    it('proposes an impairment of the components named', async () => {
        render(<AssetClient asset={detail()} viewer={KEEPER} />);
        await press('erp-asset-change');
        await press('erp-asset-change-kind-IMPAIRMENT');
        choose('erp-asset-change-day', '2026-02-28');
        type('erp-asset-change-reference', 'Protocol 12');
        await press('erp-asset-change-confirm');
        expect(byId('erp-asset-change-error')?.textContent).toMatch(/at least one component/);
        type('erp-asset-change-amount-1', '100');
        fetchMock.mockReturnValueOnce(refuse('ERP_ASSET_DEPRECIATION_DUE', { earliest: '2026-02' })).mockReturnValueOnce(respond(201, {}));
        await press('erp-asset-change-confirm');
        expect(byId('erp-asset-change-error')?.textContent).toMatch(/^Post the depreciation/);
        await press('erp-asset-change-confirm');
        expect(sent(0)).toEqual({
            url: '/api/t/acme/erp/books/b1/assets/a1/events',
            body: { commandId: expect.any(String), effectiveOn: '2026-02-28', reference: 'Protocol 12', change: { kind: 'IMPAIRMENT', components: [{ componentNo: 1, amount: '100.00' }] } },
        });
        expect(sent(1).body.commandId).toBe(sent(0).body.commandId);
        expect(mockToast.success).toHaveBeenCalledWith('The change waits for approval.');
    });

    it('starts a transfer from the shares in force, and they must make 100%', async () => {
        render(<AssetClient asset={detail()} viewer={KEEPER} />);
        await press('erp-asset-change');
        expect(byId('erp-asset-share-percent-0')).toHaveValue('100');
        choose('erp-asset-change-day', '2026-03-01');
        type('erp-asset-change-reference', 'Order 4');
        type('erp-asset-share-percent-0', '60');
        await press('erp-asset-change-confirm');
        expect(byId('erp-asset-change-error')?.textContent).toBe('The shares make 100% together.');
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('waits for one decision at a time, made by somebody else at its own version', async () => {
        const { unmount } = render(<AssetClient asset={detail({ events: [event()] })} viewer={BOTH} />);
        expect(byId('erp-asset-change')).toBeNull();
        expect(byId('erp-asset-change-waits')).toBeInTheDocument();
        openTab('Changes');
        expect(byId('erp-asset-change-approve')).toBeNull();
        expect(byId('erp-asset-change-withdraw')).toBeInTheDocument();
        unmount();
        const alone = render(<AssetClient asset={detail({ events: [event()] })} viewer={ALONE} />);
        openTab('Changes');
        await press('erp-asset-change-approve');
        expect(byId('erp-asset-step-alone')).toBeInTheDocument();
        alone.unmount();

        render(<AssetClient asset={detail({ events: [event()] })} viewer={APPROVER} />);
        openTab('Changes');
        expect(screen.getByTestId('erp-asset-change-1').textContent).toContain('Protocol 12');
        await press('erp-asset-change-reject');
        choose('erp-asset-close-reason', 'MISSING_EVIDENCE');
        fetchMock.mockReturnValueOnce(respond(200, {}));
        await press('erp-asset-close-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/books/b1/assets/a1/events/e1/reject', body: { expectedVersion: 6, closedCode: 'MISSING_EVIDENCE' } });
    });

    it('says there are none so far', () => {
        render(<AssetClient asset={detail()} viewer={READER} />);
        openTab('Changes');
        expect(screen.getByText('No changes yet')).toBeInTheDocument();
    });
});
