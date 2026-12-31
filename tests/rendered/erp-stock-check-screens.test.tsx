/**
 * The stock check and the audit exports (Inflect Business P26), rendered over
 * one book.
 *
 *   1. A month "agrees" only when something was compared, nothing waits, every
 *      difference is zero and every item was read. Stock kept elsewhere is
 *      said to be that, never agreement.
 *   2. The goods not billed are read for the day a person chooses.
 *   3. An export is asked for once: sent again after no answer it carries the
 *      same id. Its files are then prepared step by step until they are done,
 *      and an interrupted one is continued.
 *   4. Each step is offered as the server says, never the approval of one's
 *      own work, and names the version and the checksum on screen.
 *   5. A refusal is a sentence in the reader's language, never a code.
 */
import { readFileSync } from 'fs';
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
            // The page has two plural texts, both of one shape.
            v = (v as string).replace(/\{(\w+), plural, one \{([^}]*)\} other \{([^}]*)\}\}/g, (_all, name: string, one: string, other: string) =>
                (Number(params?.[name]) === 1 ? one : other).replace('#', String(params?.[name])));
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
    usePathname: () => '/t/acme/erp/stock-reconciliation',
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

import { ExplainedList } from '@/app/t/[tenantSlug]/(app)/erp/close/[runId]/ExplainedList';
import { StockCheckClient } from '@/app/t/[tenantSlug]/(app)/erp/stock-reconciliation/StockCheckClient';
import { closeApproverPath } from '@/lib/erp/close/close-ui';
import {
    ACCOUNT_KINDS,
    costingSetupPath,
    EXPORT_REFS,
    exportFormMissing,
    exportUnchanged,
    notBilledPath,
    STOCK_CHECK_REFUSALS,
    STOCK_CHECK_VIEWS,
    STOCK_CHECK_WAITS,
    STOCK_CLOSED_CODES,
    STOCK_EXPORT_CONTROLS,
    STOCK_EXPORT_STATUSES,
    STOCK_RECORD_KINDS,
    stockExportPath,
    stockExportsPath,
    stockMonthPath,
    stockStanding,
    type NotBilledRow,
    type NotBilledWire,
    type StockAccountRow,
    type StockCheckView,
    type StockCheckViewer,
    type StockExportForm,
    type StockExportWire,
    type StockItemRow,
    type StockMonthWire,
} from '@/lib/erp/costing/check-ui';
import { ERP_COST_HOLD_CODES, ERP_VALUE_EFFECTS } from '@/lib/erp/costing/contract';
import { STOCK_EXPORT_KINDS } from '@/lib/erp/costing/export/contract';
import { repoRelativeFiles } from '../helpers/repo-files';

const BOOK = { id: 'b1', code: 'MAIN', entityLabel: 'Acme Ltd' };
const PERIODS = ['2026-01', '2026-02', '2026-03'].map((periodCode) => ({ periodCode, status: 'OPEN' }));
const TODAY = '2026-04-10';
const ANA: StockCheckViewer = { userId: 'u-ana', manages: true, approves: true, seesOrders: true, onePersonAllowed: false };
const BORIS: StockCheckViewer = { ...ANA, userId: 'u-boris' };
const READER: StockCheckViewer = { ...ANA, userId: 'u-rea', manages: false, approves: false, seesOrders: false };
const HASH = 'a'.repeat(64);

function account(over: Partial<StockAccountRow> = {}): StockAccountRow {
    return {
        accountCode: '304', accountKind: 'INVENTORY', ledgerMinor: '500000', stockMinor: '500000', onTheWayMinor: '0', notPostedMinor: '0', differenceMinor: '0',
        otherJournals: { count: 0, journals: [] }, ...over,
    } as StockAccountRow;
}
function item(over: Partial<StockItemRow> = {}): StockItemRow {
    return {
        warehouseId: 'w1', warehouseCode: 'SOF', itemId: 'i1', sku: 'BOLT-8', unitCode: 'pc', journalQuantity: '12', valuedQuantity: '10', valueMinor: '10000', lateQuantity: '2',
        lateMinor: '2000', waitingQuantity: '0', notReadQuantity: '0', unexplainedQuantity: '0', recordCount: 1,
        records: [
            {
                recordKind: 'VALUED_LATER', occurredDay: '2026-03-30', entryDay: '2026-04-02', quantity: '2', amountMinor: '2000', effect: 'RECEIPT', entryId: 'e1', entryNo: 31, holdId: null,
                holdCode: null, movementId: 'm1', movementNumber: 77, correctionId: null, correctionNumber: null, adjustmentId: null, adjustmentNo: null, purchaseOrderId: 'po1',
                purchaseOrder: 'PO-0009', billId: null,
            },
        ],
        ...over,
    } as StockItemRow;
}
const total = (quantity: string, valueMinor: string) => ({ quantity, valueMinor });
function month(over: Partial<StockMonthWire> = {}): StockMonthWire {
    return {
        periodCode: '2026-03', periodStatus: 'OPEN', startDay: '2026-03-01', endDay: '2026-03-31', currency: 'EUR', live: true,
        warehouses: [
            {
                warehouseId: 'w1', warehouseCode: 'SOF', accountCode: '304', opening: total('100', '400000'), in: total('50', '200000'), out: total('-24', '-90000'),
                adjustments: total('-1', '-10000'), closing: total('125', '500000'),
            },
        ],
        onTheWay: [], accounts: [account()], waiting: [], items: [], nextCursor: null, ...over,
    } as unknown as StockMonthWire;
}
function line(over: Partial<NotBilledRow> = {}): NotBilledRow {
    return {
        purchaseOrderLineId: 'l1', purchaseOrderId: 'po1', purchaseOrder: 'PO-0009', lineNo: 2, supplierId: 's1', supplierLabel: 'Synthetic Supplies EOOD', warehouseId: 'w1',
        warehouseCode: 'SOF', itemId: 'i1', sku: 'BOLT-8', unitCode: 'pc', receivedQuantity: '10', billedQuantity: '4', openMinor: '6000', openSince: '2026-03-11', ageDays: 30, ...over,
    } as NotBilledRow;
}
const billed = (over: Partial<NotBilledWire> = {}): NotBilledWire =>
    ({ asOf: TODAY, currency: 'EUR', openMinor: '7500', withoutOrderMinor: '1500', lines: [line()], nextCursor: null, ...over }) as NotBilledWire;

const NONE = { build: false, approve: false, reject: false, withdraw: false, revise: false, download: false };
const FILES = STOCK_EXPORT_KINDS.map((kind, at) => ({
    kind, name: `STK-0001-r1-${kind}.csv`, rows: at + 1, sha256: String(at).repeat(64), byteLength: 2048, controls: kind === 'stock' ? { closing_qty: '125', closing_value: '5000.00' } : {},
}));
function exported(over: Partial<StockExportWire> = {}): StockExportWire {
    return {
        id: 'x1', bookId: 'b1', exportNumber: 1, seriesId: 'x1', revision: 1, exportStatus: 'PREPARED', startsOn: '2026-01-01', endsOn: '2026-03-31', warehouseIds: ['w1'],
        warehouses: [{ id: 'w1', code: 'SOF', label: 'Sofia' }], auditRef: 'A-7', clientRef: 'C-7', requestRef: 'R-7', exportCode: 'STK-0001', manifestSha256: HASH, preparedByUserId: 'u-ana',
        approvedByUserId: null, approvedAt: null, approvedAlone: false, closedByUserId: null, closedAt: null, closedCode: null, version: 4, createdAt: '2026-04-02T08:00:00.000Z',
        build: { filesRead: 5, parts: 5, rows: 15 }, files: FILES, changes: null, can: { ...NONE, approve: true, reject: true, download: true }, ...over,
    } as unknown as StockExportWire;
}
const building = (over: Partial<StockExportWire> = {}) =>
    exported({ exportStatus: 'BUILDING', files: [], manifestSha256: null, build: { filesRead: 2, parts: 3, rows: 900 }, can: { ...NONE, build: true, reject: true }, ...over } as Partial<StockExportWire>);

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
    // The names of members are read apart, so a test counts only what the page itself asks.
    global.fetch = ((url: string, init?: RequestInit) => (String(url).includes('/users/assignable') ? respond(200, []) : fetchMock(url, init))) as unknown as typeof fetch;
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
    view?: StockCheckView;
    viewer?: StockCheckViewer;
    month?: StockMonthWire;
    billed?: NotBilledWire;
    exports?: StockExportWire[];
    asOf?: string;
}
function show({ view = 'month', viewer = ANA, exports = [], asOf = TODAY, ...data }: Shown = {}) {
    mockSwrStore.set('/erp/books/b1', { periods: PERIODS });
    mockSwrStore.set(closeApproverPath('b1'), { bookId: 'b1', secondApprover: !viewer.onePersonAllowed, revision: 0, history: [], can: { change: false } });
    mockSwrStore.set(stockMonthPath('b1', '2026-03'), data.month ?? month());
    mockSwrStore.set(notBilledPath('b1', asOf), data.billed ?? billed());
    mockSwrStore.set(stockExportsPath('b1'), { items: exports, nextBefore: null });
    mockSwrStore.set(costingSetupPath('b1'), { warehouses: [{ warehouseId: 'w1', warehouseCode: 'SOF' }, { warehouseId: 'w2', warehouseCode: 'VAR' }] });
    for (const e of exports) mockSwrStore.set(stockExportPath(e.id), e);
    const empty = { path: null, data: null };
    return render(
        <StockCheckClient
            books={[BOOK]}
            initialBookId="b1"
            initialPeriods={PERIODS as React.ComponentProps<typeof StockCheckClient>['initialPeriods']}
            today={TODAY}
            initialView={view}
            initialAsOf={asOf}
            serverFilters={{ period: '2026-03' }}
            seeds={{ month: empty, billed: empty, exports: empty, approver: empty }}
            viewer={viewer}
        />,
    );
}
/** Open an export from its row. */
async function open(code = 'STK-0001') {
    await act(async () => void fireEvent.click(screen.getAllByText(code)[0]));
}

describe('a month held against the ledger', () => {
    const standing = () => byId('erp-stock-check-standing')?.textContent ?? '';

    it('says it agrees when every account matches and nothing waits', () => {
        show();
        expect(standing()).toMatch(/^Stock and ledger agree for 2026-03\./);
        expect(screen.getByTestId('erp-stock-check-kpi-value').textContent).toContain('5,000.00');
        expect(byId('erp-stock-check-waits')).toBeNull();
    });

    it('never says it agrees where stock is not kept in the book', () => {
        show({ month: month({ live: false, accounts: [account({ differenceMinor: '0' })] }) });
        expect(standing()).toMatch(/Stock is not kept in this book/);
        expect(standing()).not.toMatch(/agree/);
        expect(byId('erp-stock-check-accounts-table')).toBeNull();
        expect(screen.getByTestId('erp-stock-check-kpi-accounts').textContent).toContain('—');
    });

    it('decides on every term, one at a time', () => {
        const of = (over: Partial<StockMonthWire>, items: StockItemRow[] = [], more = false) => stockStanding(month(over), items, more);
        expect(of({})).toBe('agrees');
        expect(of({ accounts: [] })).toBe('nothing');
        expect(of({ accounts: [account({ differenceMinor: '-1' })] })).toBe('differs');
        expect(of({ waiting: [{ code: 'STOCK_NOT_POSTED', count: 1, refs: [] }] })).toBe('waits');
        expect(of({ waiting: [{ code: 'STOCK_NOT_POSTED', count: 1, refs: [] }], accounts: [account({ differenceMinor: '-1' })] })).toBe('differs');
        expect(of({}, [item({ unexplainedQuantity: '1' })])).toBe('differs');
        expect(of({}, [item({ waitingQuantity: '1' })])).toBe('differs');
        expect(of({}, [item({ notReadQuantity: '1' })])).toBe('differs');
        expect(of({}, [item()], true)).toBe('partRead');
        // Goods valued in a later month are explained, so they break nothing.
        expect(of({}, [item()])).toBe('agrees');
    });

    it('counts what does not agree, names what waits and links to where it is cleared', () => {
        show({
            month: month({
                accounts: [
                    account({ differenceMinor: '12345', notPostedMinor: '700', onTheWayMinor: '800', otherJournals: { count: 3, journals: [{ journalId: 'j9', number: 41, day: '2026-03-12', amountMinor: '12345' }] } }),
                    account({ accountCode: '401', accountKind: 'RECEIVED' }),
                ],
                waiting: [
                    { code: 'STOCK_NOT_POSTED', count: 12, refs: ['2026-03-05'] },
                    { code: 'STOCK_JOURNAL_DRAFT', count: 1, refs: [] },
                    { code: 'A_NEW_WAIT', count: 1, refs: [] },
                ],
            } as Partial<StockMonthWire>),
        });
        expect(standing()).toMatch(/Accounts with a difference: 1\. .*: 0\. Records that wait: 14\./);
        const waits = within(byId('erp-stock-check-waits') as HTMLElement);
        expect(waits.getByText(/Post it\./)).toBeTruthy();
        expect(waits.getByText(/and 11 more/)).toBeTruthy();
        expect(waits.getByText(/Something else of this month waits/)).toBeTruthy();
        expect(waits.getByText('Open stock value').getAttribute('href')).toBe('/t/acme/erp/stock-value?book=b1');
        expect(waits.getByText('Open the draft entries').getAttribute('href')).toBe('/t/acme/erp/journals?book=b1&status=DRAFT&period=2026-03');
        const accounts = within(byId('erp-stock-check-accounts-table') as HTMLElement);
        expect(accounts.getAllByText(/123\.45/).length).toBeGreaterThan(0);
        expect(accounts.getByText(/of it on the way: .*8\.00/)).toBeTruthy();
        expect(accounts.getByText(/^Entry 41, .*123\.45$/).getAttribute('href')).toBe('/t/acme/erp/journals/j9');
        expect(accounts.getByText('and 2 more')).toBeTruthy();
    });

    it('takes each warehouse from its opening to its closing value', () => {
        show();
        const text = byId('erp-stock-check-warehouses-table')?.textContent ?? '';
        for (const part of ['4,000.00', '2,000.00', '900.00', '100.00', '5,000.00', 'Quantity 125']) expect(text).toContain(part);
    });

    it('says the month can still change while it runs', () => {
        show({ month: month({ endDay: '2026-04-30' }) });
        expect(standing()).toMatch(/has not ended/);
    });

    it('reads the rest of the items before it says all is well', async () => {
        show({ month: month({ items: [item()], nextCursor: 'w1:i1' }) });
        expect(standing()).toMatch(/not every item is read yet/);
        expect(screen.getByTestId('erp-stock-check-kpi-items').textContent).toContain('0+');
        fetchMock.mockImplementationOnce(() => respond(200, month({ items: [item({ itemId: 'i2', sku: 'NUT-8', unexplainedQuantity: '3' })] })));
        await press('erp-stock-check-items-more');
        expect(String(fetchMock.mock.calls[0][0])).toContain(`${stockMonthPath('b1', '2026-03')}&cursor=w1%3Ai1`);
        expect(screen.getByText('NUT-8')).toBeTruthy();
        expect(standing()).toMatch(/Items with a difference nobody explained: 1\./);
    });

    it('opens an item with the records behind it', async () => {
        show({ month: month({ items: [item({ recordCount: 4 })] }) });
        await open('BOLT-8');
        const sheet = within(screen.getByRole('dialog'));
        expect(sheet.getAllByText('BOLT-8 in SOF').length).toBeGreaterThan(0);
        expect(sheet.getAllByText('Valued in a later month').length).toBeGreaterThan(0);
        expect(sheet.getByText('Goods received')).toBeTruthy();
        expect(sheet.getByText(/booked on .*Movement 77 · Value entry 31/)).toBeTruthy();
        expect(sheet.getByText('PO-0009').getAttribute('href')).toBe('/t/acme/erp/purchasing?order=po1');
        expect(sheet.getByText('and 3 more')).toBeTruthy();
    });

    it('names an order without a link to somebody who may not open orders', async () => {
        show({ viewer: READER, month: month({ items: [item()] }) });
        await open('BOLT-8');
        expect(within(screen.getByRole('dialog')).getByText('PO-0009').getAttribute('href')).toBeNull();
    });

    it('goes to another view and keeps it in the address', async () => {
        show();
        await press('erp-stock-check-view-billed');
        expect(window.location.search).toContain('view=billed');
        expect(byId('erp-stock-billed-table')).not.toBeNull();
        await press('erp-stock-check-view-month');
        expect(window.location.search).not.toContain('view=');
    });
});

describe('goods received and not billed', () => {
    it('shows the totals, each order line and its age', () => {
        show({ view: 'billed' });
        expect(screen.getByTestId('erp-stock-billed-kpi-open').textContent).toContain('75.00');
        expect(screen.getByTestId('erp-stock-billed-kpi-without').textContent).toContain('15.00');
        const table = within(byId('erp-stock-billed-table') as HTMLElement);
        expect(table.getByText('PO-0009').closest('a')?.getAttribute('href')).toBe('/t/acme/erp/purchasing?order=po1');
        for (const text of ['Synthetic Supplies EOOD', '10 pc', '4 pc', '30 days']) expect(table.getByText(text)).toBeTruthy();
    });

    it('says when goods were billed and did not come', () => {
        show({ view: 'billed', billed: billed({ lines: [line({ openMinor: '-900', openSince: null, ageDays: null })] }) });
        expect(screen.getByText('Billed, and the goods did not come yet')).toBeTruthy();
    });

    it('reads the day a person chooses', async () => {
        show({ view: 'billed' });
        mockSwrStore.set(notBilledPath('b1', '2026-02-28'), billed({ asOf: '2026-02-28', lines: [], openMinor: '0', withoutOrderMinor: '0' }));
        await act(async () => choose('erp-stock-billed-day', '2026-02-28'));
        expect(window.location.search).toContain('asOf=2026-02-28');
        expect(screen.getByText('Everything received is billed')).toBeTruthy();
    });
});

describe('asking for an export', () => {
    async function fill() {
        choose('erp-stock-export-from', '2026-01-01');
        choose('erp-stock-export-to', '2026-03-31');
        type('erp-stock-export-auditRef', 'A-7');
        type('erp-stock-export-clientRef', 'C-7');
        type('erp-stock-export-requestRef', ' R-7 ');
    }

    it('is offered only to a person who keeps the books, and says nothing is sent', () => {
        show({ view: 'exports', viewer: READER });
        expect(byId('erp-stock-export-new')).toBeNull();
        expect(byId('erp-stock-exports-notice')?.textContent).toMatch(/Nothing is sent to Audit.*has not confirmed the file format/);
    });

    it('sends one request, again under the same id after no answer, then prepares the files until they are done', async () => {
        show({ view: 'exports' });
        await press('erp-stock-export-new');
        await fill();
        fetchMock.mockImplementationOnce(() => Promise.reject(new Error('offline')));
        await press('erp-stock-export-form-confirm');
        expect(byId('erp-stock-export-form-error')?.textContent).toMatch(/never carried out twice/);
        mockSwrStore.set(stockExportPath('x1'), building());
        fetchMock
            .mockImplementationOnce(() => respond(201, building({ build: { filesRead: 0, parts: 0, rows: 0 } })))
            .mockImplementationOnce(() => respond(200, { ...building(), done: false }))
            .mockImplementationOnce(() => respond(200, { ...exported(), done: true }));
        await press('erp-stock-export-form-confirm');
        const [first, again] = [sent(0), sent(1)];
        expect(first.url).toBe('/api/t/acme/erp/books/b1/stock-costing/exports');
        expect(first.body).toEqual({ commandId: expect.any(String), startsOn: '2026-01-01', endsOn: '2026-03-31', auditRef: 'A-7', clientRef: 'C-7', requestRef: 'R-7' });
        expect(again.body).toEqual(first.body);
        expect(fetchMock.mock.calls.slice(2).map(([url]) => url)).toEqual(Array(2).fill('/api/t/acme/erp/stock-costing/exports/x1/parts'));
        expect(mockToast.success).toHaveBeenCalledWith('The files are ready.');
        expect(mockMutate).toHaveBeenCalled();
    });

    it('is a new request once a field changes, and names the warehouses chosen', async () => {
        show({ view: 'exports' });
        await press('erp-stock-export-new');
        await fill();
        await press('erp-stock-export-all');
        expect(byId('erp-stock-export-missing')?.textContent).toMatch(/at least one warehouse/);
        expect((byId('erp-stock-export-form-confirm') as HTMLButtonElement).disabled).toBe(true);
        await press('erp-stock-export-w-w2');
        fetchMock.mockImplementation(() => refuse('ERP_EXPORT_NOT_VALUED'));
        await press('erp-stock-export-form-confirm');
        expect(byId('erp-stock-export-form-error')?.textContent).toMatch(/have no value yet/);
        type('erp-stock-export-auditRef', 'A-8');
        await press('erp-stock-export-form-confirm');
        expect(sent(0).body.warehouseIds).toEqual(['w2']);
        expect(sent(1).body.commandId).not.toBe(sent(0).body.commandId);
    });

    it('says what is missing before it is sent', () => {
        const form: StockExportForm = { startsOn: '2026-01-01', endsOn: '2026-03-31', warehouseIds: null, auditRef: 'A', clientRef: 'C', requestRef: 'R' };
        expect(exportFormMissing(form, TODAY)).toBeNull();
        expect(exportFormMissing({ ...form, endsOn: '' }, TODAY)).toBe('dates');
        expect(exportFormMissing({ ...form, endsOn: '2025-12-31' }, TODAY)).toBe('order');
        expect(exportFormMissing({ ...form, endsOn: '2026-04-11' }, TODAY)).toBe('ahead');
        expect(exportFormMissing({ ...form, warehouseIds: [] }, TODAY)).toBe('warehouses');
        expect(exportFormMissing({ ...form, clientRef: ' ' }, TODAY)).toBe('refs');
    });

    it('continues an interrupted one, and says why a step was refused', async () => {
        show({ view: 'exports', exports: [building()] });
        await open();
        expect(byId('erp-stock-export-stopped')?.textContent).toMatch(/Files read: 2\. Rows written: 900\./);
        fetchMock.mockImplementationOnce(() => refuse('ERP_EXPORT_FILE_UNREADABLE'));
        await press('erp-stock-export-continue');
        expect(sent().url).toBe('/api/t/acme/erp/stock-costing/exports/x1/parts');
        expect(byId('erp-stock-export-stopped')?.textContent).toMatch(/cannot be read now.*Continue from there/);
        expect(byId('erp-stock-export-continue')).not.toBeNull();
    });

    it('shows how far it came while it runs', async () => {
        show({ view: 'exports', exports: [building()] });
        await open();
        fetchMock.mockImplementationOnce(() => respond(200, { ...building({ build: { filesRead: 3, parts: 4, rows: 1200 } }), done: false })).mockImplementationOnce(() => new Promise(() => undefined));
        await press('erp-stock-export-continue');
        expect(screen.getByTestId('erp-stock-export-progress').textContent).toMatch(/Files read: 3\. Rows written: 1200\./);
        expect(byId('erp-stock-export-continue')).toBeNull();
        expect(byId('erp-stock-export-reject')).toBeNull();
    });
});

describe('an export', () => {
    it('shows every file with its rows, totals and checksum, and says a person hands them over', async () => {
        show({ view: 'exports', viewer: BORIS, exports: [exported()] });
        await open();
        const sheet = within(screen.getByRole('dialog'));
        for (const f of FILES) {
            expect(sheet.getByText(f.sha256)).toBeTruthy();
            expect(byId(`erp-stock-export-file-${f.kind}`)?.getAttribute('href')).toBe(`/api/t/acme/erp/stock-costing/exports/x1/files/${f.kind}`);
        }
        expect(sheet.getByText(HASH)).toBeTruthy();
        expect(sheet.getByText('Value at the end')).toBeTruthy();
        expect(sheet.getByText(/5,000\.00/)).toBeTruthy();
        expect(sheet.getByText(/1 row ·/)).toBeTruthy();
        expect(byId('erp-stock-export-handover')?.textContent).toMatch(/a person downloads the files and hands them over\. The receiving side has not confirmed/);
    });

    it('offers no download the server does not give', async () => {
        show({ view: 'exports', viewer: READER, exports: [exported({ can: NONE } as Partial<StockExportWire>)] });
        await open();
        for (const id of ['file-stock', 'file-manifest', 'approve-open', 'reject', 'withdraw', 'revise', 'continue']) expect(byId(`erp-stock-export-${id}`)).toBeNull();
        expect(screen.getByText('The files can be downloaded once the export is approved.')).toBeTruthy();
    });

    it('is approved by another person, naming the version and the checksum on screen', async () => {
        show({ view: 'exports', viewer: BORIS, exports: [exported()] });
        await open();
        await press('erp-stock-export-approve-open');
        expect(byId('erp-stock-export-approve-hash')?.textContent).toBe(HASH);
        expect(byId('erp-stock-export-approve-alone')).toBeNull();
        fetchMock.mockImplementationOnce(() => respond(200, exported({ exportStatus: 'APPROVED' })));
        await press('erp-stock-export-approve-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/stock-costing/exports/x1/approve', body: { expectedVersion: 4, manifestSha256: HASH } });
        expect(mockToast.success).toHaveBeenCalledWith('The export is approved.');
    });

    it('is not offered for approval to the person who prepared it, unless one person may', async () => {
        const first = show({ view: 'exports', viewer: ANA, exports: [exported()] });
        await open();
        expect(byId('erp-stock-export-approve-open')).toBeNull();
        expect(byId('erp-stock-export-own')?.textContent).toMatch(/another person approves it/);
        first.unmount();
        show({ view: 'exports', viewer: { ...ANA, onePersonAllowed: true }, exports: [exported()] });
        await open();
        await press('erp-stock-export-approve-open');
        expect(byId('erp-stock-export-approve-alone')?.textContent).toMatch(/marked as approved by one person/);
    });

    it('is read again when it changed meanwhile, and the person acts again', async () => {
        show({ view: 'exports', viewer: BORIS, exports: [exported()] });
        await open();
        await press('erp-stock-export-approve-open');
        fetchMock.mockImplementationOnce(() => refuse('ERP_CONTENT_CHANGED'));
        await press('erp-stock-export-approve-confirm');
        expect(byId('erp-stock-export-approve-confirm')).toBeNull();
        expect(mockMutate).toHaveBeenCalled();
        expect(mockToast.error).toHaveBeenCalledWith(expect.stringMatching(/repeat your step/));
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['reject', exported(), 'OUT_OF_DATE'],
        ['withdraw', exported({ exportStatus: 'APPROVED', can: { ...NONE, withdraw: true, revise: true, download: true } } as Partial<StockExportWire>), 'WRONG_AMOUNT'],
    ])('takes a reason to %s it', async (act_, row, code) => {
        show({ view: 'exports', exports: [row] });
        await open();
        await press(`erp-stock-export-${act_}`);
        expect((byId('erp-stock-export-close-confirm') as HTMLButtonElement).disabled).toBe(true);
        choose('erp-stock-export-close-code', code);
        fetchMock.mockImplementationOnce(() => respond(200, row));
        await press('erp-stock-export-close-confirm');
        expect(sent()).toEqual({ url: `/api/t/acme/erp/stock-costing/exports/x1/${act_}`, body: { expectedVersion: 4, closedCode: code } });
    });

    it('is revised for the same period and warehouses, and comes back when the revision is given up', async () => {
        const approved = exported({ exportStatus: 'APPROVED', can: { ...NONE, revise: true, download: true } } as Partial<StockExportWire>);
        show({ view: 'exports', exports: [approved] });
        await open();
        await press('erp-stock-export-revise');
        expect(screen.queryByTestId('erp-stock-export-from')).toBeNull();
        expect((byId('erp-stock-export-auditRef') as HTMLInputElement).value).toBe('A-7');
        fetchMock.mockImplementationOnce(() => refuse('ERP_EXPORT_OPEN'));
        await press('erp-stock-export-form-confirm');
        expect(sent().body).toMatchObject({ revisionOf: 'x1', startsOn: '2026-01-01', endsOn: '2026-03-31', warehouseIds: ['w1'] });
        expect(byId('erp-stock-export-form-error')?.textContent).toMatch(/Finish it or reject it first/);
        await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Cancel' })));
        expect(byId('erp-stock-export-handover')).not.toBeNull();
    });

    const same = (kind: string) => ({ kind, rows_added: 0, rows_removed: 0, rows_changed: 0, added: [], removed: [], changed: [], rows_compared: true });
    const CHANGES = {
        compared_revision: 1, compared_export_id: 'x1', compared_manifest_sha256: HASH, entries_since: [{ effect: 'landed_cost', booked: 'after_period_end', entries: 2, value_change: '34.50' }],
        files: [{ ...same('stock'), rows_changed: 12, changed: ['SOF|BOLT-8'] }, same('movements'), { ...same('sales'), rows_compared: false }],
        controls: [{ kind: 'stock', control: 'closing_value', before: '5000.00', after: '5034.50' }],
    };

    it('tells in words what a revision changed, and opens the one before it', async () => {
        const second = exported({ id: 'x2', exportNumber: 2, revision: 2, changes: CHANGES as unknown as StockExportWire['changes'] });
        show({ view: 'exports', viewer: BORIS, exports: [second, exported({ exportStatus: 'APPROVED' })] });
        await open();
        const sheet = within(screen.getByRole('dialog'));
        expect(sheet.getByText('What changed since revision 1')).toBeTruthy();
        expect(sheet.getByText(/^Transport, customs and other costs added: 2 new, .*34\.50, booked after the period$/)).toBeTruthy();
        expect(sheet.getByText('Rows changed: 12: SOF / BOLT-8 and 11 more')).toBeTruthy();
        expect(sheet.getByText('Too many rows to compare one by one. Compare the totals below.')).toBeTruthy();
        expect(sheet.getByText(/^Stock on hand, Value at the end: from .*5,000\.00 to .*5,034\.50$/)).toBeTruthy();
        await press('erp-stock-export-open-1');
        expect(screen.getAllByText('STK-0001, revision 1').length).toBeGreaterThan(0);
        expect(screen.queryAllByText('STK-0001, revision 2')).toEqual([]);
    });

    it('is unchanged only when every row was compared', () => {
        const of = (over: object) => exportUnchanged({ ...CHANGES, entries_since: [], controls: [], files: [same('stock')], ...over } as unknown as NonNullable<StockExportWire['changes']>);
        expect(of({})).toBe(true);
        expect(of({ files: [{ ...same('stock'), rows_compared: false }] })).toBe(false);
        expect(of({ files: [{ ...same('stock'), rows_added: 1 }] })).toBe(false);
        expect(of({ entries_since: CHANGES.entries_since })).toBe(false);
        expect(of({ controls: CHANGES.controls })).toBe(false);
    });
});

describe('what a close line explains', () => {
    it('names each item with its quantity and amount, and how many there are', () => {
        render(<ExplainedList itemCode="INVENTORY" currency="EUR" explained={[{ code: 'STOCK_VALUED_LATER', ref: 'SOF BOLT-8', count: 9, quantity: '2', amountMinor: '2000' }, { code: 'A_NEW_CAUSE', ref: 'SOF NUT-8', count: 9 }]} />);
        const box = screen.getByTestId('erp-close-explained-INVENTORY');
        expect(box.textContent).toMatch(/SOF BOLT-8.*2.*20\.00/);
        expect(box.textContent).toMatch(/SOF NUT-8/);
        expect(box.textContent).toMatch(/9/);
        expect(box.textContent).not.toMatch(/A_NEW_CAUSE|STOCK_VALUED_LATER/);
    });

    it('shows nothing when there is nothing to explain', () => {
        const { container } = render(<ExplainedList itemCode="INVENTORY" currency="EUR" explained={[]} />);
        expect(container.textContent).toBe('');
    });
});

describe('the words', () => {
    const catalogue = (locale: string) =>
        (JSON.parse(readFileSync(`messages/${locale}.json`, 'utf8')) as { modules: { erp: { stockCheck: Record<string, unknown> } } }).modules.erp.stockCheck;
    const flat = (node: unknown, path = ''): Array<[string, string]> =>
        typeof node === 'string' ? [[path, node]] : Object.entries(node as Record<string, unknown>).flatMap(([k, v]) => flat(v, path ? `${path}.${k}` : k));
    const LISTS: Record<string, readonly string[]> = {
        view: STOCK_CHECK_VIEWS,
        standing: ['notLive', 'nothing', 'differs', 'waits', 'partRead', 'agrees'],
        wait: [...STOCK_CHECK_WAITS, 'generic'],
        waitPlace: ['value', 'journals', 'bills'],
        accountKind: ACCOUNT_KINDS,
        recordKind: STOCK_RECORD_KINDS,
        effect: [...ERP_VALUE_EFFECTS, 'generic'],
        hold: [...ERP_COST_HOLD_CODES, 'generic'],
        exportStatus: [...STOCK_EXPORT_STATUSES, 'generic'],
        closedCode: [...STOCK_CLOSED_CODES, 'generic'],
        control: [...STOCK_EXPORT_CONTROLS, 'generic'],
        file: STOCK_EXPORT_KINDS,
        create: [...EXPORT_REFS, ...EXPORT_REFS.map((ref) => `${ref}Desc`)],
        'create.missing': ['dates', 'order', 'ahead', 'warehouses', 'refs'],
        'exports.done': ['approve', 'reject', 'withdraw'],
        refusal: [...STOCK_CHECK_REFUSALS, 'generic'],
    };

    it.each(['en', 'bg'])('has a sentence for every code the server can return (%s)', (locale) => {
        const words = new Map(flat(catalogue(locale)));
        expect(Object.entries(LISTS).flatMap(([group, codes]) => codes.map((code) => `${group}.${code}`).filter((key) => !words.get(key)))).toEqual([]);
        expect([...words].filter(([, text]) => /—|ERP_|\b[A-Z]+_[A-Z_]+\b/.test(text))).toEqual([]);
    });

    it('says the same things in both languages, and every key the page names exists', () => {
        const en = new Map(flat(catalogue('en')));
        const bg = new Map(flat(catalogue('bg')));
        expect([...bg.keys()].sort()).toEqual([...en.keys()].sort());
        const holes = (text: string) => [...text.matchAll(/\{(\w+)[},]/g)].map((m) => m[1]).sort().join();
        expect([...en].filter(([key, text]) => holes(text) !== holes(bg.get(key) ?? '')).map(([key]) => key)).toEqual([]);
        const sources = repoRelativeFiles().filter((f) => /\(app\)\/erp\/stock-reconciliation\/.*\.tsx?$/.test(f));
        expect(sources.length).toBeGreaterThan(15);
        const named = sources.flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/'(?:modules\.)?erp\.stockCheck\.([\w.]+)'/g)].map((m) => m[1]));
        expect(named.length).toBeGreaterThan(80);
        expect([...new Set(named)].filter((key) => !en.has(key))).toEqual([]);
    });

    /** The server's own files, read as text: their usecases need a database to load. */
    const USECASES = 'src/app-layer/usecases/erp/costing';
    const text = (file: string) => readFileSync(`${USECASES}/${file}.ts`, 'utf8');

    it('offers exactly the reasons the server takes', () => {
        const listed = /const COSTING_CLOSED_CODES = \[([^\]]+)\]/.exec(text('support'))?.[1] ?? '';
        expect([...listed.matchAll(/'([A-Z_]+)'/g)].map((m) => m[1])).toEqual([...STOCK_CLOSED_CODES]);
    });

    it('covers every refusal, wait and total the server answers with', () => {
        const codes = (source: string, pattern: RegExp) => [...new Set([...source.matchAll(pattern)].map((m) => m[1]))];
        const files = repoRelativeFiles().filter((f) => f.startsWith(`${USECASES}/exports`)).map((f) => readFileSync(f, 'utf8'));
        const reasons = codes([...files, text('reconciliation')].join('\n'), /reason: '(ERP_[A-Z_]+)'/g);
        expect(reasons.length).toBeGreaterThan(8);
        expect(reasons.filter((r) => !(STOCK_CHECK_REFUSALS as readonly string[]).includes(r))).toEqual([]);
        const waits = codes(text('reconciliation'), /\['(STOCK_[A-Z_]+)', w\./g);
        expect(waits.length).toBeGreaterThan(3);
        expect(waits.filter((w) => !(STOCK_CHECK_WAITS as readonly string[]).includes(w))).toEqual([]);
    });
});
