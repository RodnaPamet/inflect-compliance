/**
 * The PM module's work-item list (Islestone module A3), rendered.
 *
 *   1. It paints the server's cursor page, naming each state from the view
 *      configuration and each assignee from the module's roster.
 *   2. The category filter lives in the address and is the server's query:
 *      the list reads `/pm/work-items` with the category the address names.
 *   3. What the page offers comes from the server's affordances: the create
 *      trigger, the Deleted view and the row checkboxes only for a reader who
 *      may make the change.
 *   4. A create sends the form to `POST /pm/work-items`, and the new row
 *      joins the list from the server's answer and the list read again.
 *   5. A refused create keeps the dialog open with the server's sentence.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { SWRConfig } from 'swr';
import userEvent from '@testing-library/user-event';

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

let mockSearch = '';
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/pm/work-items',
    useSearchParams: () => new URLSearchParams(mockSearch),
}));

jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme' }),
    useCurrentUserId: () => 'u-ana',
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

const mockAna = { id: 'u-ana', name: 'Ana Petrova', email: 'ana@example.test', image: null };
let mockMembers: unknown[] = [mockAna];
const mockTenantReads: Array<string | null> = [];
/** 6.3b: the agents items name; one has left the register. */
const mockAgentsInUse = { items: [{ id: 'ag-1', name: 'Nightly' }, { id: 'ag-2', name: null }] };
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string | null) => {
        mockTenantReads.push(path);
        if (path === '/pm/members') return { data: mockMembers, error: undefined, isLoading: false, mutate: jest.fn() };
        if (path === '/pm/delegates/in-use') return { data: mockAgentsInUse, error: undefined, isLoading: false, mutate: jest.fn() };
        return { data: undefined, error: undefined, isLoading: false, mutate: jest.fn() };
    },
}));

const mockApiGet = jest.fn();
jest.mock('@/lib/api-client', () => ({
    ...jest.requireActual('@/lib/api-client'),
    apiGet: (...args: unknown[]) => mockApiGet(...args),
}));

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import { WorkItemsView } from '@/components/pm/work-items/WorkItemsView';
import type { WorkItemAffordances, WorkItemRow, WorkItemViewConfig } from '@/lib/pm/work-items/types';

const CONFIG: WorkItemViewConfig = {
    projects: [{ id: 'p-web', teamId: 't-core', name: 'Website', keyPrefix: 'WEB', archived: false }],
    teams: [{ id: 't-core', name: 'Core' }],
    states: [
        { id: 's-todo', teamId: 't-core', name: 'Todo', category: 'UNSTARTED', isDefault: true },
        { id: 's-doing', teamId: 't-core', name: 'In progress', category: 'STARTED', isDefault: true },
    ],
    types: [{ id: 'ty-task', name: 'Task', icon: null, color: null }],
    labels: [],
    customFields: [],
    cycles: [],
    milestones: [],
    fieldSetEntries: [],
};
const ALL: WorkItemAffordances = { create: true, edit: true, assign: true, comment: true, delete: true, manageCustomFields: true };
const NONE: WorkItemAffordances = { create: false, edit: false, assign: false, comment: false, delete: false, manageCustomFields: false };

function item(over: Partial<WorkItemRow>): WorkItemRow {
    return {
        id: 'w-1',
        key: 'WEB-1',
        number: 1,
        title: 'Fix the footer',
        projectId: 'p-web',
        teamId: 't-core',
        typeId: 'ty-task',
        stateId: 's-doing',
        stateCategory: 'STARTED',
        priority: 'HIGH',
        assigneeId: 'u-ana',
        createdByUserId: 'u-ana',
        parentId: null,
        cycleId: null, milestoneId: null,
        sortKey: 'a0',
        startDate: null,
        dueDate: '2026-12-24',
        version: 1,
        labelIds: [],
        createdAt: '2026-12-18T10:00:00.000Z',
        updatedAt: '2026-12-18T10:00:00.000Z',
        ...over,
    };
}

const FIELDS: WorkItemViewConfig['customFields'] = [
    { id: 'cf-stage', projectId: 'p-web', name: 'Stage', type: 'SELECT', archived: false, options: [{ id: 'o-draft', name: 'Draft', archived: false, color: null }, { id: 'o-live', name: 'Live', archived: false, color: null }] },
];

function renderList(opts: { search?: string; affordances?: WorkItemAffordances; fields?: WorkItemViewConfig['customFields']; projectId?: string; scope?: { projectId?: string; teamId?: string; cycleId?: string; milestoneId?: string }; summary?: React.ReactNode; cycles?: WorkItemViewConfig['cycles']; milestones?: WorkItemViewConfig['milestones']; links?: React.ReactNode; forecast?: boolean } = {}) {
    mockSearch = opts.search ?? '';
    window.history.replaceState({}, '', `/t/acme/pm/work-items${mockSearch ? `?${mockSearch}` : ''}`);
    const serverFilters = Object.fromEntries(new URLSearchParams(mockSearch));
    return render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <WorkConfigProvider config={{ ...CONFIG, customFields: opts.fields ?? [], cycles: opts.cycles ?? [], milestones: opts.milestones ?? [] }} affordances={opts.affordances ?? ALL}>
                <WorkItemsView scope={opts.scope ?? (opts.projectId ? { projectId: opts.projectId } : {})} title="Work items" viewKey="test" serverFilters={serverFilters} summary={opts.summary} links={opts.links} forecast={opts.forecast} />
            </WorkConfigProvider>
        </SWRConfig>,
    );
}

function table() {
    return within(screen.getByTestId('pm-work-items-table'));
}

const fetchMock = jest.fn();
beforeEach(() => {
    mockApiGet.mockReset();
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
    mockApiGet.mockResolvedValue({ items: [item({}), item({ id: 'w-2', key: 'WEB-2', title: 'Write the brief', stateId: 's-todo', stateCategory: 'UNSTARTED', assigneeId: null, priority: 'NONE', sortKey: 'a1' })], pageInfo: { hasNextPage: false } });
});

describe('the PM work-item list', () => {
    it("the server's page is loading, never empty: the remembered layout is known only in the browser", () => {
        const html = renderToString(
            <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
                <WorkConfigProvider config={CONFIG} affordances={ALL}>
                    <WorkItemsView scope={{}} title="Work items" viewKey="test" serverFilters={{}} />
                </WorkConfigProvider>
            </SWRConfig>,
        );
        expect(html).toContain('Work items');
        expect(html).not.toContain('No work items yet');
    });

    it('the bulk bar says "Assign" and can take the assignee off every chosen item', async () => {
        const user = userEvent.setup();
        renderList();
        const row = (await table().findByText('Fix the footer')).closest('tr')!;
        await user.click(within(row).getByRole('checkbox'));
        fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify({ items: [], updated: 1 }) });
        expect(await screen.findByRole('combobox', { name: 'Set state' })).toBeInTheDocument();
        await user.click(screen.getByRole('combobox', { name: 'Assign' }));
        await user.click(await screen.findByRole('option', { name: 'Unassigned' }));
        await waitFor(() => expect(fetchMock).toHaveBeenCalled());
        const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
        expect(url).toContain('/pm/work-items/bulk');
        expect(JSON.parse(init.body as string)).toEqual({ workItemIds: ['w-1'], assigneeId: null });
    });

    it("paints the server's page, naming states from the configuration and assignees from the roster", async () => {
        renderList();
        expect(await table().findByText('Fix the footer')).toBeInTheDocument();
        expect(table().getByText('WEB-2')).toBeInTheDocument();
        expect(table().getByText('In progress')).toBeInTheDocument();
        expect(table().getByText('Ana Petrova')).toBeInTheDocument();
        expect(table().getAllByText('Unassigned').length).toBeGreaterThan(0);
        expect(table().queryByText('u-ana')).toBeNull();
        expect(mockApiGet.mock.calls[0]![0]).toBe('/api/t/acme/pm/work-items?order=manual&limit=50');
    });

    it('names an assignee who has no seat or is deactivated, and offers the item to neither (8.1d)', async () => {
        mockMembers = [mockAna, { id: 'u-late', name: 'Late Ivanov', email: 'late@example.test', image: null, away: 'NO_SEAT' }, { id: 'u-gone', name: 'Gone Petkov', email: '', image: null, away: 'DEACTIVATED' }];
        try {
            mockApiGet.mockResolvedValue({ items: [item({ assigneeId: 'u-late' }), item({ id: 'w-2', key: 'WEB-2', title: 'Write the brief', sortKey: 'a1', assigneeId: 'u-gone' })], pageInfo: { hasNextPage: false } });
            const user = userEvent.setup();
            renderList();
            expect(await table().findByText('Late Ivanov')).toBeInTheDocument();
            expect(table().getByText('Gone Petkov')).toBeInTheDocument();
            await user.click(within((await table().findByText('Fix the footer')).closest('tr')!).getByRole('checkbox'));
            await user.click(await screen.findByRole('combobox', { name: 'Assign' }));
            const offered = (await screen.findAllByRole('option')).map((o) => o.textContent).join();
            expect(offered).toContain('Ana Petrova');
            expect(offered).not.toMatch(/Ivanov|Petkov/);
        } finally {
            mockMembers = [mockAna];
        }
    });

    it('reads the list with the category the address names', async () => {
        renderList({ search: 'stateCategory=STARTED' });
        await table().findByText('Fix the footer');
        expect(mockApiGet.mock.calls[0]![0]).toBe('/api/t/acme/pm/work-items?stateCategory=STARTED&order=manual&limit=50');
    });

    it('sends the chosen sort to the server and remembers it for the view (A5c2)', async () => {
        window.localStorage.clear();
        const { unmount } = renderList();
        await table().findByText('Fix the footer');
        await userEvent.click(screen.getByRole('combobox', { name: 'Sort by' }));
        await userEvent.click(await screen.findByRole('option', { name: 'Priority' }));
        await waitFor(() => expect(mockApiGet.mock.calls.at(-1)![0]).toBe('/api/t/acme/pm/work-items?order=priority&limit=50'));
        unmount();
        mockApiGet.mockClear();
        renderList();
        await table().findByText('Fix the footer');
        expect(mockApiGet.mock.calls[0]![0]).toBe('/api/t/acme/pm/work-items?order=priority&limit=50');
        window.localStorage.clear();
    });

    it("offers a project's sortable field as a sort, read with its value rows (A5c2)", async () => {
        window.localStorage.clear();
        renderList({ fields: FIELDS, projectId: 'p-web' });
        await table().findByText('Fix the footer');
        await userEvent.click(screen.getByRole('combobox', { name: 'Sort by' }));
        await userEvent.click(await screen.findByRole('option', { name: 'Stage' }));
        await waitFor(() => expect(mockApiGet.mock.calls.at(-1)![0]).toBe('/api/t/acme/pm/work-items?projectId=p-web&order=cf%3Acf-stage&limit=50'));
        window.localStorage.clear();
    });

    it('shows a field column the person turned on, with each row\'s value (A5c2)', async () => {
        window.localStorage.clear();
        window.localStorage.setItem('inflect:pm:col-vis:work-items:test', JSON.stringify(['key', 'title', 'cf:cf-stage']));
        mockApiGet.mockResolvedValue({ items: [item({ customFields: { 'cf-stage': 'o-live' } }), item({ id: 'w-2', key: 'WEB-2', title: 'Write the brief', sortKey: 'a1' })], pageInfo: { hasNextPage: false } });
        renderList({ fields: FIELDS, projectId: 'p-web' });
        await table().findByText('Fix the footer');
        expect(await table().findByText('Live')).toBeInTheDocument();
        expect(table().getByRole('columnheader', { name: /Stage/ })).toBeInTheDocument();
        window.localStorage.clear();
    });

    it("a cycle's page reads that cycle's items of its team, shows its summary and offers no cycle filter (A6c2)", async () => {
        const cycles = [{ id: 'cy-1', teamId: 't-core', number: 3, name: null, startsOn: '2026-12-14', endsOn: '2026-12-27', status: 'current' as const }];
        renderList({ scope: { teamId: 't-core', cycleId: 'cy-1' }, summary: <p>Cycle figures</p>, cycles });
        await table().findByText('Fix the footer');
        expect(mockApiGet.mock.calls[0]![0]).toBe('/api/t/acme/pm/work-items?teamId=t-core&cycleId=cy-1&order=manual&limit=50');
        expect(screen.getByText('Cycle figures')).toBeInTheDocument();
    });

    it("a milestone's page reads that milestone's items of its project, shows its summary and its links (A7b)", async () => {
        const milestones = [{ id: 'm-beta', projectId: 'p-web', name: 'Beta', dueDate: null }];
        renderList({ scope: { projectId: 'p-web', teamId: 't-core', milestoneId: 'm-beta' }, summary: <p>Milestone figures</p>, links: <a href="/x">Milestones</a>, milestones });
        await table().findByText('Fix the footer');
        expect(mockApiGet.mock.calls[0]![0]).toBe('/api/t/acme/pm/work-items?projectId=p-web&milestoneId=m-beta&order=manual&limit=50');
        expect(screen.getByText('Milestone figures')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Milestones' })).toBeInTheDocument();
    });

    it("reads the milestone filter from the address as the list's milestoneId (A7b1)", async () => {
        const milestones = [{ id: 'm-beta', projectId: 'p-web', name: 'Beta', dueDate: null }];
        renderList({ search: 'milestoneId=m-beta,none', milestones });
        await table().findByText('Fix the footer');
        expect(mockApiGet.mock.calls[0]![0]).toBe('/api/t/acme/pm/work-items?milestoneId=m-beta%2Cnone&order=manual&limit=50');
    });

    it("reads the cycle filter from the address as the list's cycleId (A6c1)", async () => {
        const cycles = [{ id: 'cy-1', teamId: 't-core', number: 3, name: null, startsOn: '2026-12-14', endsOn: '2026-12-27', status: 'current' as const }];
        renderList({ search: 'cycleId=current,none', cycles });
        await table().findByText('Fix the footer');
        expect(mockApiGet.mock.calls[0]![0]).toBe('/api/t/acme/pm/work-items?cycleId=current%2Cnone&order=manual&limit=50');
    });

    it("reads the waiting-on filter from the address as the list's waitingOnId (A10a)", async () => {
        renderList({ search: 'waitingOnId=u-ana,none' });
        await table().findByText('Fix the footer');
        expect(mockApiGet.mock.calls[0]![0]).toBe('/api/t/acme/pm/work-items?waitingOnId=u-ana%2Cnone&order=manual&limit=50');
    });

    it('shows the Waiting on column the person turned on, naming the person (A10a)', async () => {
        window.localStorage.clear();
        window.localStorage.setItem('inflect:pm:col-vis:work-items:test', JSON.stringify(['key', 'title', 'waitingOn']));
        mockApiGet.mockResolvedValue({ items: [item({ assigneeId: null, waitingOnUserId: 'u-ana' })], pageInfo: { hasNextPage: false } });
        renderList();
        await table().findByText('Fix the footer');
        expect(table().getByRole('columnheader', { name: /Waiting on/ })).toBeInTheDocument();
        expect(table().getByText('Ana Petrova')).toBeInTheDocument();
        window.localStorage.clear();
    });

    it("reads the delegate filter from the address as the list's delegate, and offers the agents in use (6.3b)", async () => {
        renderList({ search: 'delegate=ag-1' });
        await table().findByText('Fix the footer');
        expect(mockApiGet.mock.calls[0]![0]).toBe('/api/t/acme/pm/work-items?delegate=ag-1&order=manual&limit=50');
        // The chip names the agent, never its id.
        const chip = await screen.findByRole('button', { name: /Nightly/ });
        await userEvent.click(chip);
        expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(expect.arrayContaining(['Any agent', 'No agent', 'Nightly', 'Removed agent']));
        await userEvent.click(screen.getByRole('option', { name: 'No agent' }));
        await waitFor(() => expect(mockApiGet.mock.calls.at(-1)![0]).toBe('/api/t/acme/pm/work-items?delegate=ag-1%2Cnone&order=manual&limit=50'));
    });

    it('shows the Delegate column the person turned on: the agent, and its state in words while a session is live (6.3b)', async () => {
        window.localStorage.clear();
        const { unmount } = renderList();
        await table().findByText('Fix the footer');
        expect(table().queryByRole('columnheader', { name: /Delegate/ })).toBeNull();
        unmount();
        window.localStorage.setItem('inflect:pm:col-vis:work-items:test', JSON.stringify(['key', 'title', 'delegate']));
        const handed = (n: number, delegate: WorkItemRow['delegate']) => item({ id: `w-${n}`, key: `WEB-${n}`, title: `Item ${n}`, sortKey: `a${n}`, delegate });
        mockApiGet.mockResolvedValue({
            items: [
                handed(1, { agentId: 'ag-1', name: 'Nightly', status: 'PENDING' }),
                handed(2, { agentId: 'ag-1', name: 'Nightly', status: 'ACTIVE' }),
                handed(3, { agentId: 'ag-1', name: 'Nightly', status: 'AWAITING_INPUT' }),
                handed(4, { agentId: 'ag-2', name: null, status: null }),
                handed(5, null),
            ],
            pageInfo: { hasNextPage: false },
        });
        renderList();
        await table().findByText('Item 1');
        expect(table().getByRole('columnheader', { name: /Delegate/ })).toBeInTheDocument();
        const at = table().getAllByRole('columnheader').findIndex((h) => h.textContent === 'Delegate');
        const cell = (n: number) => within(table().getByText(`Item ${n}`).closest('tr')!).getAllByRole('cell')[at]!.textContent;
        expect([1, 2, 3, 4, 5].map(cell)).toEqual(['NightlyWaiting to start', 'NightlyWorking', 'NightlyHas a question', 'Removed agent', '']);
        window.localStorage.clear();
    });

    it('creates an item that waits on somebody (A10a)', async () => {
        renderList();
        await table().findByText('Fix the footer');
        fetchMock.mockResolvedValue({ ok: true, status: 201, text: async () => JSON.stringify(item({ id: 'w-3', key: 'WEB-3', title: 'Ask legal', waitingOnUserId: 'u-ana' })) });
        await act(async () => {
            fireEvent.click(document.getElementById('pm-new-work-item-btn')!);
        });
        fireEvent.change(document.getElementById('pm-work-item-title-input')!, { target: { value: 'Ask legal' } });
        await userEvent.click(document.getElementById('pm-work-item-waiting-on-input')!);
        await userEvent.click(await screen.findByRole('option', { name: /Ana Petrova/ }));
        await act(async () => {
            fireEvent.click(document.getElementById('pm-work-item-create-submit')!);
        });
        const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
        expect(url).toBe('/api/t/acme/pm/work-items');
        expect(JSON.parse(init.body as string)).toMatchObject({ title: 'Ask legal', waitingOnUserId: 'u-ana' });
    });

    it('reads a field condition from the address as cf.<id> (A5c2)', async () => {
        renderList({ fields: FIELDS, projectId: 'p-web', search: 'cf.cf-stage=o-live' });
        await table().findByText('Fix the footer');
        expect(mockApiGet.mock.calls[0]![0]).toContain('cf.cf-stage=any%3Ao-live');
    });

    it('offers the create trigger and the Deleted view only from the server affordances', async () => {
        const { unmount } = renderList({ affordances: ALL });
        await table().findByText('Fix the footer');
        expect(document.getElementById('pm-new-work-item-btn')).not.toBeNull();
        expect(document.getElementById('pm-deleted-work-items-btn')).not.toBeNull();
        unmount();
        renderList({ affordances: NONE });
        await table().findByText('Fix the footer');
        expect(document.getElementById('pm-new-work-item-btn')).toBeNull();
        expect(document.getElementById('pm-deleted-work-items-btn')).toBeNull();
        expect(table().queryAllByRole('checkbox')).toHaveLength(0);
    });

    it('offers the forecast of the current filters only when the server page says so (A23c)', async () => {
        const { unmount } = renderList({ search: 'priority=HIGH', forecast: true });
        await table().findByText('Fix the footer');
        fireEvent.click(screen.getByRole('button', { name: 'Forecast' }));
        expect(await screen.findByRole('dialog', { name: 'Forecast' })).toBeInTheDocument();
        await waitFor(() => expect(mockTenantReads).toContain('/pm/analytics/forecast?priority=HIGH&record=1'));
        unmount();
        renderList();
        await table().findByText('Fix the footer');
        expect(screen.queryByRole('button', { name: 'Forecast' })).toBeNull();
    });

    it('creates a work item and shows the server row', async () => {
        renderList();
        await table().findByText('Fix the footer');
        const created = item({ id: 'w-3', key: 'WEB-3', title: 'New landing page', stateId: 's-todo', stateCategory: 'UNSTARTED', sortKey: 'a2' });
        fetchMock.mockResolvedValue({ ok: true, status: 201, text: async () => JSON.stringify(created) });
        // The list is read again after the create, and the server now holds the row.
        mockApiGet.mockResolvedValue({ items: [item({}), created], pageInfo: { hasNextPage: false } });
        await act(async () => {
            fireEvent.click(document.getElementById('pm-new-work-item-btn')!);
        });
        fireEvent.change(document.getElementById('pm-work-item-title-input')!, { target: { value: 'New landing page' } });
        await act(async () => {
            fireEvent.click(document.getElementById('pm-work-item-create-submit')!);
        });
        const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
        expect(url).toBe('/api/t/acme/pm/work-items');
        expect(init.method).toBe('POST');
        expect(JSON.parse(init.body as string)).toEqual({ projectId: 'p-web', typeId: 'ty-task', title: 'New landing page', stateId: 's-todo', priority: 'NONE' });
        await waitFor(() => expect(table().getByText('New landing page')).toBeInTheDocument());
    });

    it('closes a blank create dialog on Escape and puts the focus back on its button; a half-typed one asks first', async () => {
        // jsdom answers every media query with `false`, which reads as a phone;
        // there the sheet itself takes the focus, so that no keyboard rises.
        const real = window.matchMedia;
        window.matchMedia = ((query: string) => ({ ...real(query), matches: /min-width/.test(query) })) as typeof window.matchMedia;
        const user = userEvent.setup();
        renderList();
        await table().findByText('Fix the footer');
        const trigger = document.getElementById('pm-new-work-item-btn')!;
        await user.click(trigger);
        await waitFor(() => expect(document.getElementById('pm-work-item-title-input')).toHaveFocus());
        await user.keyboard('{Escape}');
        await waitFor(() => expect(document.getElementById('pm-work-item-title-input')).toBeNull());
        expect(trigger).toHaveFocus();

        await user.click(trigger);
        await waitFor(() => expect(document.getElementById('pm-work-item-title-input')).toHaveFocus());
        await user.keyboard('Half typed{Escape}');
        await user.click(await screen.findByRole('button', { name: 'Keep editing' }));
        expect(document.getElementById('pm-work-item-title-input')).toHaveValue('Half typed');
        window.matchMedia = real;
    });

    it("keeps the dialog open with the server's sentence when the create is refused", async () => {
        renderList();
        await table().findByText('Fix the footer');
        fetchMock.mockResolvedValue({ ok: false, status: 409, url: '/api/t/acme/pm/work-items', json: async () => ({ error: { code: 'CONFLICT', message: 'The project is archived.' } }) });
        await act(async () => {
            fireEvent.click(document.getElementById('pm-new-work-item-btn')!);
        });
        fireEvent.change(document.getElementById('pm-work-item-title-input')!, { target: { value: 'Late idea' } });
        await act(async () => {
            fireEvent.click(document.getElementById('pm-work-item-create-submit')!);
        });
        expect(document.getElementById('pm-work-item-create-error')?.textContent).toBe('The project is archived.');
        expect((document.getElementById('pm-work-item-title-input') as HTMLInputElement).value).toBe('Late idea');
    });
});
