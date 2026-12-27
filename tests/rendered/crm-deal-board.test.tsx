/**
 * The deal board and list (Inflect Business P04.3), rendered over E02's
 * five-deal fixture: New €1,250, Quote €4,800, Negotiation €3,400 and Won
 * €20,500 (two deals), €29,950 in all.
 *
 *   1. The board and the totals agree with the report: every column, the
 *      open pipeline and what was won, per currency.
 *   2. The keyboard's Move menu sends ONE move command (destination, the
 *      version read, one command id), shows the card moved at once, and
 *      takes the server's totals after: New €0, Negotiation €4,650, Won
 *      €20,500, open €9,450, all €29,950.
 *   3. A stale move is put back where the server holds the deal; an
 *      unanswered move is offered again under the SAME command id.
 *   4. Losing a deal asks why before it is sent.
 *   5. The board and the list read the same filtered pages.
 *   6. The page opens on what a link to it names, and follows one while it is
 *      open (#6857).
 *   7. The pure parts of the sheet and the form: which move may be
 *      corrected, and what an edit sends.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

jest.mock('next-intl', () => {
    const en = jest.requireActual('../../messages/en.json') as Record<string, unknown>;
    const resolve = (ns: string, key: string): unknown =>
        `${ns}.${key}`.split('.').reduce<unknown>(
            (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
            en,
        );
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    const make = (ns: string) => {
        const hit = cache.get(ns);
        if (hit) return hit;
        const t = (key: string, params?: Record<string, unknown>) => {
            let v = resolve(ns, key);
            if (typeof v !== 'string') return key;
            if (params) {
                // The one ICU plural the board uses: `{count, plural, one {# deal} other {# deals}}`.
                v = (v as string).replace(/\{count, plural, one \{# (\w+)\} other \{# (\w+)\}\}/, (_m, one: string, other: string) =>
                    `${String(params.count)} ${params.count === 1 ? one : other}`,
                );
                for (const [p, val] of Object.entries(params)) v = (v as string).replace(new RegExp('\\{' + p + '\\}', 'g'), String(val));
            }
            return v as string;
        };
        cache.set(ns, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

/** The router's address, where that is not the window's yet. */
let mockRouterAddress: string | null = null;
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/crm/deals',
    useSearchParams: () => new URLSearchParams(mockRouterAddress ?? window.location.search),
}));

jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme' }),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

jest.mock('@/components/ui/user-combobox', () => ({
    useTenantMembers: () => ({ data: [{ id: 'u-ana', name: 'Ana Petrova', email: 'ana@example.test' }] }),
}));

/** What a re-read of a path returns, and every path read, in order. */
const mockSwrStore = new Map<string, unknown>();
const mockSwrPaths: string[] = [];
jest.mock('@/lib/hooks/use-tenant-swr', () => {
    const { useReducer } = jest.requireActual('react') as typeof import('react');
    return {
        useTenantSWR: (path: string | null, options?: { fallbackData?: unknown }) => {
            const [, reread] = useReducer((n: number) => n + 1, 0);
            if (path) mockSwrPaths.push(path);
            return {
                data: path && mockSwrStore.has(path) ? mockSwrStore.get(path) : options?.fallbackData,
                error: undefined,
                isLoading: false,
                isValidating: false,
                mutate: () => {
                    reread();
                    return Promise.resolve();
                },
            };
        },
    };
});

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
        <select
            data-testid={id}
            value={selected?.value ?? '__none'}
            onChange={(e) => setSelected(options.find((o) => o.value === e.target.value) ?? null)}
        >
            <option value="__none">—</option>
            {options.map((o) => (
                <option key={o.value} value={o.value}>
                    {o.label}
                </option>
            ))}
        </select>
    ),
}));

// The menu itself is the real one (`role="menu"`, arrow keys); only the
// floating layer is replaced, so the test does not depend on a portal.
jest.mock('@/components/ui/popover', () => {
    const actual = jest.requireActual('@/components/ui/popover') as typeof import('@/components/ui/popover');
    const { cloneElement } = jest.requireActual('react') as typeof import('react');
    function Popover({
        children,
        content,
        openPopover,
        setOpenPopover,
    }: {
        children: React.ReactElement<{ onClick?: () => void }>;
        content: React.ReactNode;
        openPopover: boolean;
        setOpenPopover: (open: boolean) => void;
    }) {
        return (
            <>
                {cloneElement(children, { onClick: () => setOpenPopover(!openPopover) })}
                {openPopover ? content : null}
            </>
        );
    }
    return { ...actual, Popover: Object.assign(Popover, { Menu: actual.Popover.Menu, Item: actual.Popover.Item }) };
});

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { DealsClient } from '@/app/t/[tenantSlug]/(app)/crm/deals/DealsClient';
import { correctableChange } from '@/app/t/[tenantSlug]/(app)/crm/deals/DealSheet';
import { dealChanges } from '@/app/t/[tenantSlug]/(app)/crm/deals/DealFormModal';
import { dealListPath, pipelineReportPath } from '@/app/t/[tenantSlug]/(app)/crm/deals/filter-defs';
import type {
    CrmDealRow,
    CrmPipelineRow,
    CrmPipelineSummaryRow,
    CrmStageChangeRow,
    CrmStageKindValue,
    CrmStageRow,
} from '@/app/t/[tenantSlug]/(app)/crm/deals/deal-ui';

const TODAY_TEXT = '2026-12-13';
const TODAY = new Date(`${TODAY_TEXT}T00:00:00Z`);

const stage = (id: string, name: string, kind: CrmStageKindValue, position: number | null): CrmStageRow => ({
    id,
    name,
    kind,
    position,
    retiredAt: null,
});
const STAGES = [
    stage('new', 'New', 'OPEN', 0),
    stage('quote', 'Quote', 'OPEN', 1),
    stage('nego', 'Negotiation', 'OPEN', 2),
    stage('won', 'Won', 'WON', null),
    stage('lost', 'Lost', 'LOST', null),
];
const byId = new Map(STAGES.map((s) => [s.id, s]));
const PIPELINES: CrmPipelineRow[] = [{ id: 'pipe', name: 'Sales', isDefault: true, version: 1, stages: STAGES, retiredStages: [] }];

function deal(id: string, stageId: string, amount: string, version = 1): CrmDealRow {
    const s = byId.get(stageId)!;
    return {
        id,
        pipelineId: 'pipe',
        stageId,
        stageName: s.name,
        stageKind: s.kind,
        accountId: `acc-${id}`,
        accountName: `Account ${id}`,
        title: `Deal ${id}`,
        amountMinor: Math.round(Number(amount) * 100),
        amount,
        currency: 'EUR',
        expectedCloseDate: null,
        ownerUserId: 'u-ana',
        lostReason: null,
        closedAt: s.kind === 'OPEN' ? null : '2026-12-10T00:00:00.000Z',
        stageEnteredAt: '2026-12-01T00:00:00.000Z',
        version,
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
        canWork: true,
    };
}

const FIVE = [
    deal('d1', 'new', '1250.00'),
    deal('d2', 'quote', '4800.00'),
    deal('d3', 'nego', '3400.00'),
    deal('d4', 'won', '12000.00'),
    deal('d5', 'won', '8500.00'),
];

const eur = (sum: string, count: number) => ({ currency: 'EUR', count, sum, sumMinor: String(Math.round(Number(sum) * 100)) });
function summaryOf(columns: Array<[string, string, number]>): CrmPipelineSummaryRow {
    return {
        pipelineId: 'pipe',
        stages: columns.map(([id, sum, count]) => {
            const s = byId.get(id)!;
            return { stageId: id, name: s.name, kind: s.kind, count, totals: count ? [eur(sum, count)] : [] };
        }),
        totals: { all: [eur('29950.00', 5)], open: [eur('9450.00', 3)], won: [eur('20500.00', 2)], lost: [] },
        asOf: '2026-12-13T10:00:00.000Z',
        watermark: '2026-12-01T00:00:00.000Z',
    };
}
const BEFORE = summaryOf([
    ['new', '1250.00', 1],
    ['quote', '4800.00', 1],
    ['nego', '3400.00', 1],
    ['won', '20500.00', 2],
    ['lost', '0', 0],
]);
const AFTER = summaryOf([
    ['new', '0', 0],
    ['quote', '4800.00', 1],
    ['nego', '4650.00', 2],
    ['won', '20500.00', 2],
    ['lost', '0', 0],
]);

const LIST_PATH = dealListPath('pipe', {}, TODAY);
const REPORT_PATH = pipelineReportPath('pipe', {}, TODAY);

function board(over: Partial<React.ComponentProps<typeof DealsClient>> = {}) {
    return (
        <DealsClient
            pipelines={PIPELINES}
            pipelineId="pipe"
            initial={{ items: FIVE, nextCursor: null }}
            initialPath={LIST_PATH}
            initialSummary={BEFORE}
            initialSummaryPath={REPORT_PATH}
            initialFilters={{}}
            currencies={['EUR']}
            today={TODAY_TEXT}
            mayCreate
            mayAssign
            {...over}
        />
    );
}
const renderBoard = (over: Partial<React.ComponentProps<typeof DealsClient>> = {}) => render(board(over));

function jsonResponse(status: number, body: unknown) {
    return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

const column = (id: string) => screen.getByTestId(`crm-deals-column-${id}`);
const columnTotal = (id: string) => document.getElementById(`crm-deals-column-${id}-total`)!.textContent;
const tile = (id: 'all' | 'open' | 'won') => document.getElementById(`crm-deals-total-${id}`)!.textContent;

/** Open a card's Move menu and choose a stage, as the keyboard's menu does. */
function moveByMenu(dealId: string, stageName: string) {
    fireEvent.click(document.getElementById(`crm-deal-move-${dealId}`)!);
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: stageName }));
}

/** Let the answers already given settle. */
const settle = () => act(async () => {});

const originalFetch = global.fetch;
let fetchMock: jest.Mock;
beforeEach(() => {
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    mockSwrStore.clear();
    mockSwrPaths.length = 0;
    mockRouterAddress = null;
    window.history.replaceState(null, '', '/t/acme/crm/deals');
    window.sessionStorage.clear();
});
afterAll(() => {
    global.fetch = originalFetch;
});

describe('the deal board', () => {
    it("shows each column's total and the three totals as the report gives them", () => {
        renderBoard();
        expect(columnTotal('new')).toContain('€1,250');
        expect(columnTotal('quote')).toContain('€4,800');
        expect(columnTotal('nego')).toContain('€3,400');
        expect(columnTotal('won')).toContain('€20,500');
        expect(columnTotal('lost')).toContain('€0');
        expect(within(column('won')).getAllByTestId(/^crm-deal-card-/)).toHaveLength(2);
        expect(tile('all')).toContain('€29,950');
        expect(tile('all')).toContain('5 deals');
        expect(tile('open')).toContain('€9,450');
        expect(tile('won')).toContain('€20,500');
    });

    it('moves €1,250 from New to Negotiation by the Move menu: one command, then the server totals', async () => {
        let answer!: (r: Response) => void;
        fetchMock.mockReturnValueOnce(new Promise<Response>((resolve) => (answer = resolve)));
        renderBoard();

        moveByMenu('d1', 'Negotiation');

        // One command: the destination, the version read, one command id.
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('/api/t/acme/crm/deals/d1/moves');
        expect(init.method).toBe('POST');
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        expect(body).toEqual({ stageId: 'nego', expectedVersion: 1, commandId: expect.stringMatching(/^mv-[A-Za-z0-9-]{8,}$/) });

        // Shown at once, marked as on its way.
        expect(within(column('nego')).getByTestId('crm-deal-card-d1')).toHaveAttribute('aria-busy', 'true');
        expect(within(column('new')).queryByTestId('crm-deal-card-d1')).toBeNull();

        // The server answers; the report is read again.
        mockSwrStore.set(REPORT_PATH, AFTER);
        await act(async () => {
            answer(jsonResponse(201, { deal: { ...deal('d1', 'nego', '1250.00', 2) }, result: { stageId: 'nego', version: 2 }, replayed: false }));
        });

        expect(within(column('nego')).getByTestId('crm-deal-card-d1')).not.toHaveAttribute('aria-busy');
        expect(columnTotal('new')).toContain('€0');
        expect(columnTotal('nego')).toContain('€4,650');
        expect(columnTotal('won')).toContain('€20,500');
        expect(tile('open')).toContain('€9,450');
        expect(tile('won')).toContain('€20,500');
        expect(tile('all')).toContain('€29,950');
        expect(document.getElementById('crm-deals-announcer')!.textContent).toBe('Deal d1 moved to Negotiation.');
    });

    it('moves the same deal by pointer: dragged onto Negotiation, one command; dropped on its own column, none (P04.H)', async () => {
        fetchMock.mockResolvedValueOnce(
            jsonResponse(201, { deal: { ...deal('d1', 'nego', '1250.00', 2) }, result: { stageId: 'nego', version: 2 }, replayed: false }),
        );
        renderBoard();
        const dataTransfer = { setData: jest.fn(), getData: jest.fn(), effectAllowed: '', dropEffect: '' };
        const card = () => document.querySelector('[data-testid="crm-deal-card-d1"]') as HTMLElement;
        expect(card()).toHaveAttribute('draggable', 'true');

        // Dropped back on its own column: nothing is sent.
        fireEvent.dragStart(card(), { dataTransfer });
        fireEvent.dragOver(column('new'), { dataTransfer });
        fireEvent.drop(column('new'), { dataTransfer });
        fireEvent.dragEnd(card(), { dataTransfer });
        expect(fetchMock).not.toHaveBeenCalled();

        // Dragged onto Negotiation: the move command, as the Move menu sends it.
        mockSwrStore.set(REPORT_PATH, AFTER);
        fireEvent.dragStart(card(), { dataTransfer });
        fireEvent.dragOver(column('nego'), { dataTransfer });
        fireEvent.drop(column('nego'), { dataTransfer });
        await settle();
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('/api/t/acme/crm/deals/d1/moves');
        expect(JSON.parse(String(init.body))).toEqual({ stageId: 'nego', expectedVersion: 1, commandId: expect.stringMatching(/^mv-/) });
        expect(within(column('nego')).getByTestId('crm-deal-card-d1')).not.toHaveAttribute('aria-busy');
        expect(columnTotal('new')).toContain('€0');
        expect(columnTotal('nego')).toContain('€4,650');
        expect(tile('all')).toContain('€29,950');
    });

    it('puts a stale move back where the server holds the deal', async () => {
        const latest = deal('d1', 'quote', '1250.00', 3);
        fetchMock.mockResolvedValueOnce(
            jsonResponse(409, {
                error: {
                    code: 'CONFLICT',
                    message: 'This deal was changed by someone else. It is shown as it is now.',
                    details: { reason: 'CRM_STALE_VERSION', currentVersion: 3, latest },
                },
            }),
        );
        renderBoard();
        moveByMenu('d1', 'Negotiation');
        await settle();

        expect(within(column('quote')).getByTestId('crm-deal-card-d1')).toBeInTheDocument();
        expect(within(column('nego')).queryByTestId('crm-deal-card-d1')).toBeNull();
        expect(document.getElementById('crm-deals-move-notice')!.textContent).toContain('was changed by someone else');
        expect(document.getElementById('crm-deals-move-retry')).toBeNull();
    });

    it('offers an unanswered move again under the same command id', async () => {
        fetchMock.mockRejectedValueOnce(new TypeError('network down'));
        renderBoard();
        moveByMenu('d1', 'Negotiation');
        await settle();

        // Back where it was, and the person is told it can be sent again.
        expect(within(column('new')).getByTestId('crm-deal-card-d1')).toBeInTheDocument();
        expect(document.getElementById('crm-deals-move-notice')!.textContent).toContain('will not move twice');

        fetchMock.mockResolvedValueOnce(jsonResponse(200, { deal: deal('d1', 'nego', '1250.00', 2), replayed: true }));
        await act(async () => {
            fireEvent.click(document.getElementById('crm-deals-move-retry')!);
        });

        expect(fetchMock).toHaveBeenCalledTimes(2);
        const first = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body)) as { commandId: string };
        const second = JSON.parse(String((fetchMock.mock.calls[1] as [string, RequestInit])[1].body)) as { commandId: string };
        expect(second.commandId).toBe(first.commandId);
        expect(within(column('nego')).getByTestId('crm-deal-card-d1')).toBeInTheDocument();
        expect(document.getElementById('crm-deals-move-notice')).toBeNull();
    });

    it('asks why before it loses a deal, and sends the reason with the move', async () => {
        fetchMock.mockResolvedValueOnce(jsonResponse(201, { deal: { ...deal('d2', 'lost', '4800.00', 2), lostReason: 'PRICE' } }));
        renderBoard();
        moveByMenu('d2', 'Lost');
        expect(fetchMock).not.toHaveBeenCalled();

        fireEvent.click(document.getElementById('crm-deal-move-save')!);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(screen.getByText('Choose why the deal was lost.')).toBeInTheDocument();

        fireEvent.change(screen.getByTestId('crm-deal-move-lost-reason'), { target: { value: 'PRICE' } });
        await act(async () => {
            fireEvent.click(document.getElementById('crm-deal-move-save')!);
        });
        const body = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body)) as Record<string, unknown>;
        expect(body).toMatchObject({ stageId: 'lost', expectedVersion: 1, lostReason: 'PRICE' });
        expect(within(column('lost')).getByTestId('crm-deal-card-d2')).toBeInTheDocument();
    });
});

describe('the board and the list read the same filtered pages', () => {
    it('keeps the filters when the view changes', () => {
        window.history.replaceState(null, '', '/t/acme/crm/deals?owner=u-ana');
        renderBoard({ initialFilters: { owner: 'u-ana' } });
        const filtered = dealListPath('pipe', { ownerUserId: 'u-ana' }, TODAY);
        const filteredReport = pipelineReportPath('pipe', { ownerUserId: 'u-ana' }, TODAY);
        expect(mockSwrPaths).toContain(filtered);
        expect(mockSwrPaths).toContain(filteredReport);

        mockSwrPaths.length = 0;
        fireEvent.click(document.getElementById('crm-deals-view-list')!);
        expect(window.location.search).toContain('view=list');
        expect(window.location.search).toContain('owner=u-ana');
        expect(screen.getByTestId('crm-deals-table')).toBeInTheDocument();
        expect(mockSwrPaths).toContain(filtered);
        expect(mockSwrPaths).toContain(filteredReport);
        expect(mockSwrPaths.filter((p) => p.startsWith('/crm/deals?') || p.startsWith('/crm/reports/'))).toEqual(
            expect.not.arrayContaining([LIST_PATH, REPORT_PATH]),
        );
    });

    it('opens on the list, and on the open deal, the URL names', () => {
        window.history.replaceState(null, '', '/t/acme/crm/deals?view=list');
        renderBoard();
        expect(screen.getByTestId('crm-deals-table')).toBeInTheDocument();
        expect(screen.queryByTestId('crm-deals-board')).toBeNull();
        for (const d of FIVE) expect(screen.getAllByText(d.title).length).toBeGreaterThan(0);
    });
});

describe('a link to the deals (#6857)', () => {
    const openDeal = () => screen.queryByTestId('crm-deal-sheet') !== null || mockSwrPaths.some((p) => p.startsWith('/crm/deals/'));

    it('opens the deal it names while the window is still at the page it is on', () => {
        window.history.replaceState(null, '', '/t/acme/crm/orders?order=o-1');
        mockRouterAddress = `deal=${FIVE[0]!.id}&view=list`;
        renderBoard();
        expect(screen.getByTestId('crm-deals-table')).toBeInTheDocument();
        expect(openDeal()).toBe(true);
    });

    it('is followed on the open page, again after the deal was closed there', async () => {
        const { rerender } = renderBoard();
        expect(openDeal()).toBe(false);
        const link = () => {
            window.history.replaceState(null, '', `/t/acme/crm/deals?deal=${FIVE[0]!.id}`);
            rerender(board());
        };
        link();
        expect(await screen.findByRole('dialog')).toBeInTheDocument();

        fireEvent.click(document.querySelector('[data-sheet-close]')!);
        expect(window.location.search).toBe('');
        rerender(board());
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

        link();
        expect(await screen.findByRole('dialog')).toBeInTheDocument();
    });

    it('is told to the router by the page itself, so that the same link is a change again', () => {
        const written = jest.spyOn(window.history, 'replaceState');
        renderBoard();
        fireEvent.click(document.getElementById('crm-deals-view-list')!);
        // The router does not hear of an entry written with its own state.
        expect(written.mock.lastCall![0]).toBeNull();
        written.mockRestore();
    });
});

describe("the sheet's and the form's pure parts", () => {
    const change = (over: Partial<CrmStageChangeRow>): CrmStageChangeRow => ({
        id: 'c1',
        kind: 'MOVED',
        fromStageId: 'new',
        toStageId: 'nego',
        fromPipelineId: 'pipe',
        toPipelineId: 'pipe',
        fromVersion: 1,
        toVersion: 2,
        lostReason: null,
        moveNote: null,
        correctsChangeId: null,
        actorUserId: 'u-ana',
        createdAt: '2026-12-13T10:00:00.000Z',
        ...over,
    });
    const live = new Map(STAGES.map((s) => [s.id, s]));

    it('offers to correct only the latest move, back to a live stage', () => {
        const moved = deal('d1', 'nego', '1250.00', 2);
        expect(correctableChange(moved, [change({})], live)).toEqual({ change: change({}), to: live.get('new') });
        expect(correctableChange(moved, [change({ kind: 'CREATED', fromStageId: null, fromVersion: null })], live)).toBeNull();
        expect(correctableChange({ ...moved, version: 3 }, [change({})], live)).toBeNull();
        expect(correctableChange(moved, [change({ fromStageId: 'retired' })], live)).toBeNull();
        expect(correctableChange(moved, [], live)).toBeNull();
    });

    it('sends only what an edit changed, with the version read', () => {
        const d = deal('d1', 'new', '1250.00', 4);
        const draft = { accountId: null, title: d.title, amount: '1250', currency: 'eur', expectedCloseDate: '', ownerUserId: 'u-ana' };
        expect(dealChanges(d, draft, true)).toEqual({ expectedVersion: 4 });
        expect(dealChanges(d, { ...draft, amount: '1250,5' }, true)).toEqual({ expectedVersion: 4, amount: '1250.5' });
        expect(dealChanges(d, { ...draft, title: ' Renamed ', expectedCloseDate: '2027-01-31' }, true)).toEqual({
            expectedVersion: 4,
            title: 'Renamed',
            expectedCloseDate: '2027-01-31',
        });
        // A seller cannot hand a deal to somebody else.
        expect(dealChanges(d, { ...draft, ownerUserId: 'u-bob' }, false)).toEqual({ expectedVersion: 4 });
        expect(dealChanges(d, { ...draft, ownerUserId: 'u-bob' }, true)).toEqual({ expectedVersion: 4, ownerUserId: 'u-bob' });
    });
});
