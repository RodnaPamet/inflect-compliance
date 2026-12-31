/**
 * The stock value page (Inflect Business P26), rendered over one book.
 *
 *   1. Each view shows what the server read: the values with their totals,
 *      what waits and what ends the wait, the changes, and the setup.
 *   2. "Value stock" asks the server again until nothing is left, and stops
 *      at a draft journal, at an answer that did nothing and at a refusal.
 *   3. A dialog is one command: sent again after no answer it carries the
 *      same id, and it sends amounts as text.
 *   4. A decision names the version and the content on screen, and nobody is
 *      offered the approval of their own work unless the book lets them.
 *   5. A refusal is a sentence, never the reason code, and every code of
 *      every list the page shows has its words in both languages.
 */
import * as React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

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
            v = (v as string).replace(/\{(\w+), plural,((?: (?:=0|one|other) \{[^}]*\})+)\}/g, (_m, name: string, arms: string) => {
                const n = Number(params?.[name]);
                const arm = (which: string) => new RegExp(`${which} \\{([^}]*)\\}`).exec(arms)?.[1];
                return ((n === 0 ? arm('=0') : n === 1 ? arm('one') : undefined) ?? arm('other') ?? '').replace(/#/g, String(n));
            });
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
    usePathname: () => '/t/acme/erp/stock-value',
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

import { StockValueClient } from '@/app/t/[tenantSlug]/(app)/erp/stock-value/StockValueClient';
import { COSTING_CLOSED_CODES } from '@/app-layer/usecases/erp/costing/support';
import { closeApproverPath } from '@/lib/erp/close/close-ui';
import { ERP_SHARE_BASES } from '@/lib/erp/costing/contract';
import {
    ALL_ADJUSTMENT_CAUSES,
    COST_CLOSED_CODES,
    COST_DECISION_STATUSES,
    costAdjustmentPath,
    costAdjustmentsPath,
    costHoldsPath,
    costingBase,
    costingSetupPath,
    costReceiptsPath,
    ERP_ADJUSTMENT_KINDS,
    ERP_COST_HOLD_CODES,
    ERP_COST_METHODS,
    ERP_VALUE_EFFECTS,
    groupPolicies,
    HOLD_ENDS,
    NEW_CHANGE_KINDS,
    notBilledPath,
    POLICY_ACCOUNTS,
    settlesAtMost,
    statedCauses,
    STOCK_VALUE_REFUSALS,
    STOCK_VALUE_RULE_REFUSALS,
    stockValuePath,
    stockValueRefusalKey,
    stockValuesPath,
    typedAmount,
    valueEntriesPath,
    type CostHoldRow,
    type CostPolicyRow,
    type StockValueRow,
    type StockValueView,
} from '@/lib/erp/costing/value-ui';
import en from '../../messages/en.json';
import bg from '../../messages/bg.json';

jest.mock('@/app-layer/usecases/erp/costing/support', () => ({
    COSTING_CLOSED_CODES: (() => {
        // The server module needs Node, so its list is read from the source.
        const source = jest.requireActual('fs').readFileSync(jest.requireActual('path').join(process.cwd(), 'src/app-layer/usecases/erp/costing/support.ts'), 'utf8') as string;
        return [...(/COSTING_CLOSED_CODES = \[([^\]]*)\]/.exec(source)?.[1] ?? '').matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]);
    })(),
}));

const BOOK = { id: 'b1', code: 'MAIN', entityLabel: 'Acme Ltd' };
const TODAY = '2026-03-20';
const GOODS = { itemId: 'i1', sku: 'BOLT', itemLabel: 'Steel bolt', unitCode: 'pcs' };
const PLACE = { warehouseId: 'w1', warehouseCode: 'SOF' };
const NO_WAIT = { movements: 0, days: 0, draftJournals: { refs: [], count: 0 }, undecided: 0, billsDue: 0, holds: [] as Array<{ code: string; count: number }> };

function statusOf(over: Record<string, unknown> = {}) {
    return {
        bookId: 'b1', currency: 'EUR', warehouses: 1, policiesApproved: 1, ready: true, paused: false, throughMovementNumber: 9, lastEntryNo: 9, lastBatchNo: 2,
        stockMinor: '123456', onTheWayMinor: '0', notBilledMinor: '5000', waiting: NO_WAIT, can: { run: true, manage: true, approve: false }, ...over,
    };
}
const READER = statusOf({ can: { run: false, manage: false, approve: false } });
function valueRow(over: Partial<StockValueRow> = {}): StockValueRow {
    return {
        id: 'p1', bookId: 'b1', ...PLACE, ...GOODS, costMethod: 'FIFO', quantity: '10', valueMinor: 12050, writtenDownMinor: 300, unitCost: '12.05', lastEntryNo: 4, lastEntryDay: '2026-03-02', ...over,
    } as unknown as StockValueRow;
}
function hold(over: Partial<CostHoldRow> = {}): CostHoldRow {
    return {
        id: 'h1', ...PLACE, ...GOODS, movementId: null, movementNumber: null, lineNo: 1, quantity: '4', occurredDay: '2026-01-05', holdCode: 'OPENING_COST', orderPrice: null, stated: false, proposed: null, canState: true, ...over,
    } as unknown as CostHoldRow;
}
const HASH = 'c'.repeat(64);
function change(over: Record<string, unknown> = {}) {
    return {
        id: 'c1', adjustmentNo: 12, adjustmentKind: 'WRITE_DOWN', causeCode: 'DAMAGED', adjustmentDay: '2026-03-10', amountMinor: -2500, shareBasis: null, otherAccount: null, evidenceReference: 'Protocol 5',
        adjustmentStatus: 'PREPARED', preparedByUserId: 'u-ana', createdAt: '2026-03-10T08:00:00.000Z', decidedByUserId: null, decidedAt: null, closedCode: null, approvedAlone: false, version: 3, contentHash: HASH,
        can: { approve: true, reject: true }, ...over,
    };
}
function changeDetail(over: Record<string, unknown> = {}) {
    return {
        ...change(), currency: 'EUR', lineCount: 1, nextLine: null,
        lines: [{ id: 'l1', lineNo: 1, targetKind: 'POOL', targetId: 'p1', amountMinor: -2500, about: { ...GOODS, warehouseCode: 'SOF', purchaseOrder: null, movementNumber: null, quantity: '10' } }], ...over,
    };
}
const ACCOUNTS = { inventoryAccount: '304', costOfSalesAccount: '702', receivedAccount: '499', gainAccount: '709', lossAccount: '609', writeDownAccount: '608' };
function policyRow(over: Partial<CostPolicyRow> = {}): CostPolicyRow {
    return {
        id: 'po1', revision: 1, costClassId: null, effectiveFrom: '2026-01-01', costMethod: 'WEIGHTED_AVERAGE', ...ACCOUNTS, policyStatus: 'APPROVED', preparedByUserId: 'u-ana', createdAt: '2026-01-02T08:00:00.000Z',
        decidedByUserId: 'u-boris', decidedAt: '2026-01-03T08:00:00.000Z', closedCode: null, approvedAlone: false, version: 2, contentHash: HASH, can: { decide: false }, ...over,
    } as unknown as CostPolicyRow;
}
function setupOf(over: Record<string, unknown> = {}) {
    return {
        warehouses: [{ id: 'a1', ...PLACE, openingDay: '2026-01-01', openingCount: 2 }], freeWarehouses: [{ id: 'w2', warehouseCode: 'VAR', warehouseLabel: 'Varna' }],
        classes: [{ id: 'k1', code: 'FOOD', label: 'Food', active: true, itemCount: 3, version: 4 }], policies: [policyRow()], can: { manage: true }, ...over,
    };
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
    // Reading who the members are is not a command, so it is answered apart.
    global.fetch = ((url: string, init?: RequestInit) => (init?.body ? fetchMock(url, init) : respond(200, { users: [] }))) as unknown as typeof fetch;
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
    view?: StockValueView;
    status?: unknown;
    setup?: unknown;
    values?: StockValueRow[];
    found?: unknown;
    holds?: CostHoldRow[];
    changes?: unknown[];
    filters?: Record<string, string>;
    userId?: string;
    onePerson?: boolean;
    books?: Array<typeof BOOK>;
}
function show({ view = 'values', status = statusOf(), setup = setupOf(), values = [], found, holds = [], changes = [], filters = {}, userId = 'u-boris', onePerson = false, books = [BOOK] }: Shown = {}) {
    const bookId = books[0]?.id ?? null;
    const seed = (path: string | null, data: unknown) => ({ path, data: data as never });
    window.history.replaceState(null, '', `/t/acme/erp/stock-value?${new URLSearchParams(view === 'values' ? filters : { view, ...filters })}`);
    const totals = found ?? { count: values.length, valueMinor: '12050', writtenDownMinor: '300' };
    return render(
        <StockValueClient
            books={books}
            initialBookId={bookId}
            today={TODAY}
            initialView={view}
            serverFilters={bookId ? { book: bookId, ...filters } : {}}
            viewer={{ userId, onePersonAllowed: onePerson }}
            seeds={{
                status: seed(bookId && costingBase(bookId), status),
                setup: seed(bookId && costingSetupPath(bookId), setup),
                values: seed(bookId && stockValuesPath(bookId, { warehouseId: filters.warehouse }), { currency: 'EUR', items: values, nextCursor: null, found: totals, totals }),
                holds: seed(bookId && costHoldsPath(bookId, {}), { items: holds, nextCursor: null }),
                adjustments: seed(bookId && costAdjustmentsPath(bookId, filters.decision), { currency: 'EUR', items: changes, nextBefore: null }),
                approver: seed(bookId && closeApproverPath(bookId), { secondApprover: !onePerson }),
            }}
        />,
    );
}
const textOf = (id: string) => byId(id)?.textContent ?? '';
const kpi = (name: string) => screen.getByTestId(`erp-stock-value-kpi-${name}`).textContent ?? '';
const runAnswer = (over: Record<string, unknown> = {}) => respond(200, { done: false, waiting: 0, waitingJournalId: null, movementLines: 0, entries: 0, cleared: 0, batchesPosted: 0, ...over });
/** The day, the document and, where there is a choice, the reason. */
function evidence(id: string, cause?: string) {
    if (cause) choose(`${id}-cause`, cause);
    type(`${id}-evidence`, 'Protocol 5');
}
function accountLists() {
    mockSwrStore.set('/erp/books/b1/accounts?kind=POSTING&controlKind=NONE', { items: Object.values(ACCOUNTS).filter((c) => c !== '304').map((code) => ({ code, label: `Account ${code}` })) });
    mockSwrStore.set('/erp/books/b1/accounts?kind=POSTING&controlKind=INVENTORY', { items: [{ code: '304', label: 'Goods' }] });
}
const COMMAND = expect.stringMatching(/\S{8,}/);

describe('the values', () => {
    it('lists goods by warehouse with their cost and value, and the totals of the filter', () => {
        show({ values: [valueRow()] });
        const row = within(screen.getByTestId('erp-stock-values-table')).getByText('Steel bolt').closest('tr') as HTMLElement;
        for (const text of ['BOLT', 'SOF', '10 pcs', '€12.05', '€120.50', '€3.00', 'First in, first out']) expect(row.textContent).toContain(text);
        expect(textOf('erp-stock-values-totals')).toBe('1 row in allWorth €120.50 · lowered by €3.00');
        expect(kpi('stock')).toContain('€1,234.56');
        expect(kpi('onTheWay')).toContain('€0.00');
    });

    it('opens what a value is made of, with every document behind it', async () => {
        const policy = { id: 'po1', revision: 2, effectiveFrom: '2026-01-01', inventoryAccount: '304', costOfSalesAccount: '702', receivedAccount: '499', writeDownAccount: '608' };
        mockSwrStore.set(stockValuePath('b1', 'p1'), {
            ...valueRow(), currency: 'EUR', policy, layerCount: 3,
            layers: [{ id: 'y1', layerNo: 1, acquiredDay: '2026-01-05', quantity: '4', valueMinor: 4800, unitCost: '12', purchaseOrder: { id: 'or1', code: 'PO-0001', lineNo: 1 } }],
        });
        const entry = { ...GOODS, poolId: 'p1', warehouseCode: 'SOF', quantityAfter: '10', valueAfterMinor: 12050, entryDay: '2026-03-02', occurredDay: '2026-03-02', late: false, lines: [], purchaseOrder: null, salesOrder: null, adjustment: null };
        mockSwrStore.set(valueEntriesPath('b1', 'p1'), {
            currency: 'EUR', nextBefore: null,
            items: [
                { ...entry, id: 'e2', entryNo: 2, effect: 'BRAND_NEW', quantityDelta: '0', valueDeltaMinor: -300, movement: null, adjustment: { id: 'c1', number: 12 }, journal: null },
                { ...entry, id: 'e1', entryNo: 1, effect: 'RECEIPT', quantityDelta: '10', valueDeltaMinor: 12350, late: true, occurredDay: '2026-02-27', movement: { id: 'm1', number: 7 }, purchaseOrder: { id: 'or1', code: 'PO-0001' }, journal: { id: 'j1', number: 31 } },
            ],
        });
        show({ values: [valueRow()] });
        await act(async () => { fireEvent.click(screen.getByText('Steel bolt')); });
        expect(textOf('erp-stock-value-facts')).toContain('304');
        expect(textOf('erp-stock-value-layers')).toContain('The oldest 1 of 3 are shown.');
        const entries = byId('erp-stock-value-entries') as HTMLElement;
        for (const text of ['Received', '+€123.50', '+10 pcs', '-€3.00', 'Another change', 'Not in the books yet']) expect(entries.textContent).toContain(text);
        const link = (name: string) => within(entries).getByRole('link', { name }).getAttribute('href');
        expect(link('Movement 7')).toBe('/t/acme/erp/inventory?view=movements&open=m1');
        expect(link('PO-0001')).toBe('/t/acme/erp/purchasing?order=or1');
        expect(link('Journal 31')).toBe('/t/acme/erp/journals/j1');
        expect(entries.textContent).not.toContain('BRAND_NEW');
    });

    it('says what to do when it is empty, and something else when a filter hides everything', () => {
        const { unmount } = show({ status: statusOf({ ready: false, warehouses: 0 }) });
        expect(screen.getByText('No goods valued yet')).toBeInTheDocument();
        expect(byId('erp-stock-value-to-setup')).toBeInTheDocument();
        unmount();
        const again = show({ filters: { warehouse: 'w1' } });
        expect(screen.getByText('No goods match')).toBeInTheDocument();
        again.unmount();
        show({ books: [] });
        expect(screen.getByText('No company books yet')).toBeInTheDocument();
        // Not read is a dash, never a zero.
        expect(kpi('stock')).toContain('—');
        expect(kpi('movements')).toContain('—');
    });

    it('moves between the views and keeps the view in the address', async () => {
        show();
        await press('erp-stock-value-view-setup');
        expect(byId('erp-stock-setup-warehouses')).toBeInTheDocument();
        expect(window.location.search).toContain('view=setup');
        await press('erp-stock-value-view-values');
        expect(window.location.search).not.toContain('view=');
    });
});

describe('valuing the stock', () => {
    it('asks again until it is done and says what it did in all', async () => {
        show();
        fetchMock.mockReturnValueOnce(runAnswer({ movementLines: 40, batchesPosted: 1 })).mockReturnValueOnce(runAnswer({ done: true, movementLines: 2, batchesPosted: 1, waiting: 3 }));
        await press('erp-stock-value-run');
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(sent().url).toBe('/api/t/acme/erp/books/b1/stock-costing/run');
        expect(textOf('erp-stock-value-run-notice')).toContain('Everything that can be valued is valued. 42 movements read, 2 journals posted.');
        expect(mockMutate).toHaveBeenCalled();
        await press('erp-stock-value-run-waiting');
        expect(screen.getByText('Nothing waits')).toBeInTheDocument();
    });

    it('stops at a draft journal and leads to it', async () => {
        show();
        fetchMock.mockReturnValueOnce(runAnswer({ movementLines: 5, waitingJournalId: 'j9' }));
        await press('erp-stock-value-run');
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(byId('erp-stock-value-run-journal')?.getAttribute('href')).toBe('/t/acme/erp/journals/j9');
    });

    it('stops at an answer that did nothing, and at a refusal, each in words', async () => {
        show();
        fetchMock.mockReturnValueOnce(runAnswer({ waiting: 1 }));
        await press('erp-stock-value-run');
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(textOf('erp-stock-value-run-notice')).toContain('the rest waits for something else first');
        fetchMock.mockReturnValueOnce(refuse('ERP_STOCK_COSTING_PAUSED'));
        await press('erp-stock-value-run');
        expect(textOf('erp-stock-value-run-notice')).toContain('Valuing stock is paused. Try again later.');
    });
});

describe('what waits', () => {
    const rows = [
        hold(),
        hold({ id: 'h2', itemLabel: 'Steel nut' }),
        hold({ id: 'h3', itemLabel: 'Paint', holdCode: 'OTHER_CURRENCY', movementId: 'm3', movementNumber: 8, orderPrice: { currency: 'USD', unitPrice: '2.5' }, proposed: { id: 'c1', number: 12 }, canState: false } as Partial<CostHoldRow>),
        hold({ id: 'h4', itemLabel: 'Glue', holdCode: 'NO_POLICY', canState: false } as Partial<CostHoldRow>),
        hold({ id: 'h5', itemLabel: 'Tape', holdCode: 'NO_OPEN_MONTH', canState: false } as Partial<CostHoldRow>),
        hold({ id: 'h6', itemLabel: 'Rope', holdCode: 'SOMETHING_NEW', canState: false } as unknown as Partial<CostHoldRow>),
    ];

    it('says why each row waits and offers only the step that ends the wait', () => {
        show({ view: 'waiting', holds: rows });
        const row = (name: string) => screen.getByText(name).closest('tr') as HTMLElement;
        expect(row('Steel bolt').textContent).toContain('In stock from the start, cost not entered');
        expect(within(row('Steel bolt')).getByRole('button', { name: 'Enter cost' })).toBeInTheDocument();
        expect(row('Paint').textContent).toContain('The order says $2.50 for one pcs');
        expect(within(row('Paint')).getByRole('button').textContent).toBe('Change 12 waits for approval');
        expect(within(row('Glue')).getByRole('button', { name: 'Go to setup' })).toBeInTheDocument();
        expect(within(row('Tape')).getByRole('link', { name: 'Open the months' }).getAttribute('href')).toBe('/t/acme/erp/close');
        expect(row('Rope').textContent).toContain('Waits for something this page cannot name');
        expect(within(row('Rope')).queryByRole('button')).toBeNull();
    });

    it('sends the cost of the chosen rows in one change, and the same command again after no answer', async () => {
        accountLists();
        show({ view: 'waiting', holds: rows });
        await press('erp-stock-value-cost-h1');
        const confirm = () => byId('erp-stated-cost-confirm') as HTMLButtonElement;
        expect(byId('erp-stated-cost-row-h4')).toBeNull();
        type('erp-stated-cost-amount-h1', '40,5');
        await press('erp-stated-cost-row-h2');
        type('erp-stated-cost-amount-h2', '0');
        evidence('erp-stated-cost');
        // Stock counted in has to say which account it comes from.
        expect(confirm().disabled).toBe(true);
        choose('erp-stated-cost-account', '304');
        expect(textOf('erp-stated-cost-total')).toBe('In all: €40.50');
        fetchMock.mockRejectedValueOnce(new TypeError('offline')).mockReturnValueOnce(respond(201, { adjustmentNo: 13 }));
        await press('erp-stated-cost-confirm');
        expect(textOf('erp-stated-cost-error')).toContain('never saved twice');
        await press('erp-stated-cost-confirm');
        expect(sent(0).url).toBe('/api/t/acme/erp/books/b1/stock-costing/adjustments');
        expect(sent(0).body).toEqual({
            commandId: COMMAND, kind: 'STATED_COST', day: TODAY, causeCode: 'OPENING_BALANCE', evidenceReference: 'Protocol 5', otherAccount: '304',
            lines: [{ targetId: 'h1', amount: '40.50' }, { targetId: 'h2', amount: '0.00' }],
        });
        expect(sent(1).body).toEqual(sent(0).body);
        expect(mockToast.success).toHaveBeenCalledWith('Change 13 waits for approval');
        expect(confirm()).toBeNull();
    });

    it('turns a refusal into a sentence with the account it is about, never the code', async () => {
        accountLists();
        show({ view: 'waiting', holds: rows });
        await press('erp-stock-value-cost-h1');
        type('erp-stated-cost-amount-h1', '40');
        choose('erp-stated-cost-account', '702');
        evidence('erp-stated-cost');
        fetchMock.mockReturnValueOnce(refuse('ERP_COST_ACCOUNT_REFUSED', { accountCode: '702' })).mockReturnValueOnce(refuse('ERP_BRAND_NEW'));
        await press('erp-stated-cost-confirm');
        expect(textOf('erp-stated-cost-error')).toBe('This account cannot be used here. Choose another one. Account 702.');
        await press('erp-stated-cost-confirm');
        expect(textOf('erp-stated-cost-error')).toBe('This was not saved. Load the page again and check what is there now.');
    });
});

describe('a new change', () => {
    async function start(kind: string) {
        accountLists();
        show({ view: 'changes' });
        await press('erp-stock-change-new');
        await press(`erp-new-change-${kind}`);
        await press('erp-new-change-confirm');
    }
    const receipt = { movementLineId: 'ml1', entryNo: 3, movementNumber: 7, warehouseCode: 'SOF', ...GOODS, quantity: '10', valueMinor: 12000, occurredDay: '2026-03-01', purchaseOrder: { id: 'or1', code: 'PO-0001', lineNo: 1 } };

    it('shares a late cost between the receipts chosen', async () => {
        mockSwrStore.set(costReceiptsPath('b1', ''), { currency: 'EUR', items: [receipt, { ...receipt, movementLineId: 'ml2', itemLabel: 'Steel nut' }], nextBefore: null });
        await start('LANDED_COST');
        expect(textOf('erp-late-cost-chosen')).toBe('0 receipts chosen');
        await press('erp-late-cost-row-ml2');
        // What was chosen stays when the search finds something else.
        type('erp-late-cost-search', 'zzz');
        expect(byId('erp-late-cost-row-ml2')).toBeInTheDocument();
        expect(byId('erp-late-cost-row-ml1')).toBeNull();
        type('erp-late-cost-amount', '-15');
        choose('erp-late-cost-share', 'QUANTITY');
        choose('erp-late-cost-account', '609');
        evidence('erp-late-cost', 'FREIGHT');
        fetchMock.mockReturnValueOnce(respond(201, { adjustmentNo: 14 }));
        await press('erp-late-cost-confirm');
        expect(sent().body).toEqual({
            commandId: COMMAND, kind: 'LANDED_COST', day: TODAY, causeCode: 'FREIGHT', evidenceReference: 'Protocol 5', amount: '-15.00', shareBasis: 'QUANTITY', otherAccount: '609', lines: [{ targetId: 'ml2' }],
        });
    });

    it('lowers a value by at most what it is', async () => {
        mockSwrStore.set(stockValuesPath('b1', { search: '' }), { currency: 'EUR', items: [valueRow()], nextCursor: null });
        await start('WRITE_DOWN');
        choose('erp-write-change-goods', 'p1');
        evidence('erp-write-change', 'DAMAGED');
        type('erp-write-change-amount', '120.51');
        expect(screen.getByText('Too much: at most €120.50')).toBeInTheDocument();
        expect((byId('erp-write-change-confirm') as HTMLButtonElement).disabled).toBe(true);
        type('erp-write-change-amount', '20.5');
        fetchMock.mockReturnValueOnce(respond(201, { adjustmentNo: 15 }));
        await press('erp-write-change-confirm');
        expect(sent().body).toEqual({ commandId: COMMAND, kind: 'WRITE_DOWN', day: TODAY, causeCode: 'DAMAGED', evidenceReference: 'Protocol 5', lines: [{ targetId: 'p1', amount: '20.50' }] });
    });

    it('raises only what was lowered before', async () => {
        mockSwrStore.set(stockValuesPath('b1', { search: '' }), { currency: 'EUR', items: [valueRow(), valueRow({ id: 'p2', sku: 'NUT', writtenDownMinor: 0 } as unknown as Partial<StockValueRow>)], nextCursor: null });
        await start('WRITE_UP');
        expect(within(screen.getByTestId('erp-write-change-goods')).queryByText(/NUT/)).toBeNull();
        choose('erp-write-change-goods', 'p1');
        type('erp-write-change-amount', '3.01');
        expect(screen.getByText('Too much: at most €3.00')).toBeInTheDocument();
    });

    it('takes goods without a bill off, starting from what is open and never more', async () => {
        const line = { purchaseOrderLineId: 'pl1', purchaseOrder: 'PO-0001', sku: 'BOLT', openMinor: '5000', openSince: '2026-02-01' };
        mockSwrStore.set(notBilledPath('b1'), { currency: 'EUR', lines: [line, { ...line, purchaseOrderLineId: 'pl2', openMinor: '0' }], nextCursor: null });
        await start('SETTLEMENT');
        expect(byId('erp-settlement-row-pl2')).toBeNull();
        await press('erp-settlement-row-pl1');
        expect((byId('erp-settlement-amount-pl1') as HTMLInputElement).value).toBe('50.00');
        type('erp-settlement-amount-pl1', '50.01');
        expect(byId('erp-settlement-limit')).toBeInTheDocument();
        type('erp-settlement-amount-pl1', '49');
        choose('erp-settlement-account', '709');
        evidence('erp-settlement', 'NEVER_BILLED');
        fetchMock.mockReturnValueOnce(respond(201, { adjustmentNo: 16 }));
        await press('erp-settlement-confirm');
        expect(sent().body).toEqual({ commandId: COMMAND, kind: 'SETTLEMENT', day: TODAY, causeCode: 'NEVER_BILLED', evidenceReference: 'Protocol 5', otherAccount: '709', lines: [{ targetId: 'pl1', amount: '49.00' }] });
    });
});

describe('deciding a change', () => {
    async function open(detail: Record<string, unknown> = {}, shown: Shown = {}) {
        mockSwrStore.set(costAdjustmentPath('c1'), changeDetail(detail));
        show({ view: 'changes', changes: [change(detail)], ...shown });
        await act(async () => { fireEvent.click(within(screen.getByTestId('erp-stock-changes-table')).getByText('12')); });
    }

    it('shows what is approved before the button, and names its version and content', async () => {
        await open();
        for (const text of ['-€25.00', 'Damaged', 'Protocol 5']) expect(textOf('erp-stock-change-facts')).toContain(text);
        expect(textOf('erp-stock-change-lines')).toContain('Steel bolt');
        await press('erp-stock-change-approve');
        expect(textOf('erp-stock-change-approving')).toBe('Lower the value: -€25.00 on 1 row.');
        fetchMock.mockReturnValueOnce(respond(200, {}));
        await press('erp-stock-change-approving-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/stock-costing/adjustments/c1/approve', body: { expectedVersion: 3, contentHash: HASH } });
        expect(mockToast.success).toHaveBeenCalledWith('Change 12 approved');
    });

    it('reads a change that moved meanwhile again and asks the person to act again', async () => {
        await open();
        await press('erp-stock-change-approve');
        fetchMock.mockReturnValueOnce(refuse('ERP_STALE_VERSION'));
        await press('erp-stock-change-approving-confirm');
        expect(byId('erp-stock-change-approving')).toBeNull();
        expect(mockToast.error).toHaveBeenCalledWith(expect.stringContaining('please check it and act again'));
        expect(mockMutate).toHaveBeenCalled();
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('rejects with a reason from the list', async () => {
        await open();
        await press('erp-stock-change-reject');
        expect((byId('erp-stock-change-rejecting-confirm') as HTMLButtonElement).disabled).toBe(true);
        choose('erp-stock-change-rejecting-why', 'WRONG_AMOUNT');
        fetchMock.mockReturnValueOnce(respond(200, {}));
        await press('erp-stock-change-rejecting-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/stock-costing/adjustments/c1/reject', body: { expectedVersion: 3, closedCode: 'WRONG_AMOUNT' } });
    });

    it('offers nobody their own work, unless the book lets one person do both, and then says so', async () => {
        await open({}, { userId: 'u-ana' });
        expect(byId('erp-stock-change-approve')).toBeNull();
        expect(byId('erp-stock-change-own')).toBeInTheDocument();
        expect(byId('erp-stock-change-reject')).toBeInTheDocument();
        cleanup();
        await open({}, { userId: 'u-ana', onePerson: true });
        await press('erp-stock-change-approve');
        expect(textOf('erp-stock-change-approving')).toContain('This company lets one person do both');
    });

    it('offers a decided change no step and says who decided it alone', async () => {
        await open({ adjustmentStatus: 'APPROVED', decidedByUserId: 'u-ana', decidedAt: '2026-03-11T08:00:00.000Z', approvedAlone: true, can: { approve: false, reject: false } });
        expect(byId('erp-stock-change-approve')).toBeNull();
        expect(byId('erp-stock-change-reject')).toBeNull();
        expect(byId('erp-stock-change-own')).toBeNull();
        expect(screen.getByText('Prepared and approved by the same person.')).toBeInTheDocument();
    });
});

describe('the setup', () => {
    it('adds a warehouse only once the person said they know it is final', async () => {
        show({ view: 'setup' });
        expect(textOf('erp-stock-setup-warehouses')).toContain('with 2 items in stock');
        await press('erp-stock-setup-warehouse-new');
        choose('erp-cost-warehouse-pick', 'w2');
        expect((byId('erp-cost-warehouse-confirm') as HTMLButtonElement).disabled).toBe(true);
        await press('erp-cost-warehouse-known');
        fetchMock.mockReturnValueOnce(respond(201, { warehouseCode: 'VAR' }));
        await press('erp-cost-warehouse-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/books/b1/stock-costing/warehouses', body: { warehouseId: 'w2' } });
        expect(mockToast.success).toHaveBeenCalledWith('Warehouse VAR added');
    });

    it('adds, renames and stops a cost class, and puts goods in it', async () => {
        mockSwrStore.set('/erp/inventory/items?status=ACTIVE&limit=50', { items: [{ id: 'i1', sku: 'BOLT', itemLabel: 'Steel bolt' }], nextCursor: null });
        show({ view: 'setup' });
        fetchMock.mockImplementation(() => respond(200, { classId: 'k1', added: 1, moved: 0 }));
        await press('erp-stock-setup-class-new');
        type('erp-cost-class-code', 'храна');
        type('erp-cost-class-label', 'Drinks');
        expect((byId('erp-cost-class-confirm') as HTMLButtonElement).disabled).toBe(true);
        type('erp-cost-class-code', 'drinks');
        await press('erp-cost-class-confirm');
        await press('erp-cost-class-rename-k1');
        type('erp-cost-class-label', 'Fresh food');
        await press('erp-cost-class-confirm');
        await press('erp-cost-class-stop-k1');
        await press('erp-cost-class-stop-confirm');
        await press('erp-cost-class-items-k1');
        choose('erp-cost-class-item', 'i1');
        await press('erp-cost-class-items-confirm');
        const base = '/api/t/acme/erp/stock-costing/classes';
        expect([0, 1, 2, 3].map(sent)).toEqual([
            { url: base, body: { code: 'DRINKS', label: 'Drinks' } },
            { url: `${base}/k1`, body: { expectedVersion: 4, label: 'Fresh food' } },
            { url: `${base}/k1`, body: { expectedVersion: 4, active: false } },
            { url: `${base}/k1/items`, body: { itemIds: ['i1'] } },
        ]);
    });

    it('prepares a policy from the last one, and refuses a shared account for goods without a bill', async () => {
        accountLists();
        show({ view: 'setup' });
        await press('erp-stock-setup-policy-new');
        choose('erp-cost-policy-method', 'FIFO');
        choose('erp-cost-policy-receivedAccount', '609');
        expect(byId('erp-cost-policy-shared')).toBeInTheDocument();
        expect((byId('erp-cost-policy-confirm') as HTMLButtonElement).disabled).toBe(true);
        choose('erp-cost-policy-receivedAccount', '499');
        choose('erp-cost-policy-day', '2026-04-01');
        fetchMock.mockReturnValueOnce(respond(201, { revision: 2 }));
        await press('erp-cost-policy-confirm');
        expect(sent().body).toEqual({ commandId: COMMAND, costClassId: null, effectiveFrom: '2026-04-01', costMethod: 'FIFO', ...ACCOUNTS });
        expect(mockToast.success).toHaveBeenCalledWith('Version 2 waits for approval');
    });

    it('starts the first policy on the day the first warehouse was counted in', async () => {
        accountLists();
        show({ view: 'setup', setup: setupOf({ policies: [] }) });
        await press('erp-stock-setup-policy-new');
        choose('erp-cost-policy-method', 'WEIGHTED_AVERAGE');
        for (const k of POLICY_ACCOUNTS) choose(`erp-cost-policy-${k}`, ACCOUNTS[k]);
        fetchMock.mockReturnValueOnce(respond(201, { revision: 1 }));
        await press('erp-cost-policy-confirm');
        expect(sent().body.effectiveFrom).toBe('2026-01-01');
    });

    it('approves a policy by the content on screen, never by the person who prepared it', async () => {
        const waiting = policyRow({ id: 'po2', revision: 2, policyStatus: 'PREPARED', decidedByUserId: null, decidedAt: null, version: 1, can: { decide: true } } as Partial<CostPolicyRow>);
        const { unmount } = show({ view: 'setup', setup: setupOf({ policies: [waiting, policyRow()] }) });
        await press('erp-cost-policy-open-po2');
        for (const code of Object.values(ACCOUNTS)) expect(textOf('erp-cost-policy-facts')).toContain(code);
        await press('erp-cost-policy-approve');
        fetchMock.mockReturnValueOnce(respond(200, {}));
        await press('erp-cost-policy-approving-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/stock-costing/policies/po2/approve', body: { expectedVersion: 1, contentHash: HASH } });
        unmount();
        show({ view: 'setup', userId: 'u-ana', setup: setupOf({ policies: [waiting] }) });
        await press('erp-cost-policy-open-po2');
        expect(byId('erp-cost-policy-approve')).toBeNull();
        expect(byId('erp-cost-policy-own')).toBeInTheDocument();
    });
});

describe('who may change what', () => {
    it('offers a reader nothing to change in any view', () => {
        const views: Array<[StockValueView, string[]]> = [
            ['values', []],
            ['waiting', ['erp-stock-value-cost-h1']],
            ['changes', ['erp-stock-change-new']],
            ['setup', ['erp-stock-setup-warehouse-new', 'erp-stock-setup-class-new', 'erp-stock-setup-policy-new', 'erp-cost-class-items-k1', 'erp-cost-class-rename-k1', 'erp-cost-class-stop-k1']],
        ];
        for (const [view, ids] of views) {
            const { unmount } = show({ view, status: READER, setup: setupOf({ can: { manage: false } }), holds: [hold({ canState: false } as Partial<CostHoldRow>)] });
            expect(byId('erp-stock-value-status')).toBeInTheDocument();
            for (const id of ['erp-stock-value-run', ...ids]) expect(byId(id)).toBeNull();
            unmount();
        }
    });

    it('offers no change to a book whose stock is not valued yet', () => {
        show({ view: 'changes', status: statusOf({ ready: false }) });
        expect(byId('erp-stock-change-new')).toBeNull();
        expect(byId('erp-stock-value-not-ready')).toBeInTheDocument();
    });
});

describe('the words', () => {
    type Words = { [key: string]: string | Words };
    const words = (messages: unknown) => (messages as { modules: { erp: { stockValue: Words } } }).modules.erp.stockValue;
    const flat = (node: Words, at = ''): Array<[string, string]> => Object.entries(node).flatMap(([k, v]) => (typeof v === 'string' ? [[at + k, v] as [string, string]] : flat(v, `${at}${k}.`)));
    const LISTS: Record<string, readonly string[]> = {
        refusal: [...STOCK_VALUE_REFUSALS, 'generic'],
        hold: [...ERP_COST_HOLD_CODES, 'generic'],
        holdEnds: [...ERP_COST_HOLD_CODES, 'generic'],
        effect: [...ERP_VALUE_EFFECTS, 'generic'],
        kind: [...ERP_ADJUSTMENT_KINDS, 'generic'],
        kindHint: NEW_CHANGE_KINDS,
        cause: [...ALL_ADJUSTMENT_CAUSES, 'generic'],
        closed: [...COST_CLOSED_CODES, 'generic'],
        decision: [...COST_DECISION_STATUSES, 'generic'],
        method: ERP_COST_METHODS,
        methodHint: ERP_COST_METHODS,
        share: ERP_SHARE_BASES,
        account: POLICY_ACCOUNTS,
        accountHint: POLICY_ACCOUNTS,
    };

    it.each([['en', en], ['bg', bg]] as const)('has a sentence in %s for every code the server can answer', (_name, messages) => {
        for (const [group, codes] of Object.entries(LISTS)) {
            const said = words(messages)[group] as Words;
            expect(codes.filter((c) => typeof said[c] !== 'string' || said[c] === '')).toEqual([]);
            expect(Object.keys(said).filter((c) => !codes.includes(c))).toEqual([]);
        }
    });

    it('says the same things with the same facts in both languages', () => {
        const facts = (text: string) => [...new Set([...text.matchAll(/\{(\w+)[,}]/g)].map((m) => m[1]))].sort();
        const [a, b] = [flat(words(en)), new Map(flat(words(bg)))];
        expect([...b.keys()].sort()).toEqual(a.map(([k]) => k).sort());
        for (const [key, text] of a) expect([key, facts(b.get(key) ?? '')]).toEqual([key, facts(text)]);
    });

    it('turns down with the reasons the server takes', () => {
        expect([...COST_CLOSED_CODES]).toEqual([...COSTING_CLOSED_CODES]);
    });
});

describe('the rules the page decides by', () => {
    it('reads amounts as they are typed and never as a float', () => {
        expect(['12', '1 200,5', '0', '-3', '12.345', 'abc'].map((v) => typedAmount(v))).toEqual(['12.00', '1200.50', null, null, null, null]);
        expect(typedAmount('0', { zero: true })).toBe('0.00');
        expect(typedAmount('-3', { negative: true })).toBe('-3.00');
    });

    it('settles in the direction of what is open and never past it', () => {
        expect([['50.00', '5000'], ['50.01', '5000'], ['-1.00', '5000'], ['-50.00', '-5000'], ['-50.01', '-5000'], ['1.00', '-5000']].map(([amount, open]) => settlesAtMost(amount, open))).toEqual([true, false, false, true, false, false]);
    });

    it('offers a cost by hand for exactly the waits that take one', () => {
        for (const code of ERP_COST_HOLD_CODES) if (HOLD_ENDS[code] === 'state') expect(statedCauses(code).length).toBeGreaterThan(0);
        expect(statedCauses('OPENING_COST')).toEqual(['OPENING_BALANCE']);
        expect(statedCauses('COST_UNKNOWN')).not.toContain('OPENING_BALANCE');
    });

    it('groups policies by their goods, the general ones first', () => {
        const rows = [policyRow({ id: 'x', costClassId: 'k1' }), policyRow({ id: 'y' }), policyRow({ id: 'z', costClassId: 'k1' })];
        expect(groupPolicies(rows).map((g) => [g.costClassId, g.policies.map((p) => p.id)])).toEqual([[null, ['y']], ['k1', ['x', 'z']]]);
    });

    it('gives the rules the database holds one sentence', () => {
        for (const reason of STOCK_VALUE_RULE_REFUSALS) expect(stockValueRefusalKey(reason)).toBe('RULES');
        expect(stockValueRefusalKey('ERP_CLOSE_SELF_APPROVAL')).toBe('ERP_COST_SELF_APPROVAL');
        expect(stockValueRefusalKey(null)).toBe('generic');
    });
});
