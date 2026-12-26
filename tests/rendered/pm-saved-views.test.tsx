/**
 * The PM module's views menu (Islestone module A5c4), rendered: a saved
 * view applied becomes the list's read, the current state saved as a view
 * is what the server stores, and a page whose reader the server gives no
 * views menu shows none.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

let mockViews: unknown[] = [];
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string | null) => {
        if (path === '/pm/members') return { data: [{ id: 'u-ana', name: 'Ana Petrova', email: 'ana@example.test', image: null }], error: undefined, isLoading: false, mutate: jest.fn() };
        if (path === '/pm/views?scope=workspace' || path === '/pm/views?scope=all') return { data: { views: mockViews, truncated: false }, error: undefined, isLoading: false, mutate: jest.fn() };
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
import { ViewsList } from '@/components/pm/views/ViewsList';
import type { SavedViewAffordances, SavedViewData, WorkItemAffordances, WorkItemRow, WorkItemViewConfig } from '@/lib/pm/work-items/types';

const CONFIG: WorkItemViewConfig = {
    projects: [{ id: 'p-web', teamId: 't-core', name: 'Website', keyPrefix: 'WEB', archived: false }],
    teams: [{ id: 't-core', name: 'Core' }],
    states: [{ id: 's-todo', teamId: 't-core', name: 'Todo', category: 'UNSTARTED', isDefault: true }],
    types: [{ id: 'ty-task', name: 'Task', icon: null, color: null }],
    labels: [],
    customFields: [],
    cycles: [],
    milestones: [],
    fieldSetEntries: [],
};
const ALL: WorkItemAffordances = { create: true, edit: true, assign: true, comment: true, delete: true, manageCustomFields: false };
const SAVE: SavedViewAffordances = { savePersonal: true, saveShared: false, moderate: false };

const ROW: WorkItemRow = {
    id: 'w-1', key: 'WEB-1', number: 1, title: 'Fix the footer', projectId: 'p-web', teamId: 't-core', typeId: 'ty-task',
    stateId: 's-todo', stateCategory: 'UNSTARTED', priority: 'HIGH', assigneeId: null, createdByUserId: 'u-ana', parentId: null, cycleId: null, milestoneId: null,
    sortKey: 'a0', startDate: null, dueDate: null, version: 1, labelIds: [],
    createdAt: '2026-12-18T10:00:00.000Z', updatedAt: '2026-12-18T10:00:00.000Z',
};

const MINE: SavedViewData = {
    id: 'v-1', name: 'Urgent first', visibility: 'PERSONAL', projectId: null, project: null, layout: 'LIST',
    config: { filters: { priority: ['HIGH'] }, sort: 'priority', laneBy: 'none' },
    createdByUserId: 'u-ana', mine: true, createdAt: '2026-12-18T10:00:00.000Z', updatedAt: '2026-12-18T10:00:00.000Z',
};

function renderView(savedViews: SavedViewAffordances | null, search = '') {
    mockSearch = search;
    window.history.replaceState({}, '', `/t/acme/pm/work-items${search && `?${search}`}`);
    return render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <WorkConfigProvider config={CONFIG} affordances={ALL}>
                <WorkItemsView scope={{}} title="Work items" viewKey="views-test" savedViews={savedViews} serverFilters={{}} />
            </WorkConfigProvider>
        </SWRConfig>,
    );
}

const fetchMock = jest.fn();
beforeEach(() => {
    window.localStorage.clear();
    mockViews = [MINE];
    mockApiGet.mockReset();
    mockApiGet.mockResolvedValue({ items: [ROW], pageInfo: { hasNextPage: false } });
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
});

describe('the PM views menu (A5c4)', () => {
    it('applies a saved view: its filters and sort become the list read', async () => {
        renderView(SAVE);
        await screen.findByText('Fix the footer');
        await userEvent.click(screen.getByRole('combobox', { name: 'Views' }));
        await userEvent.click(await screen.findByRole('option', { name: 'Urgent first' }));
        await waitFor(() => expect(mockApiGet.mock.calls.at(-1)![0]).toBe('/api/t/acme/pm/work-items?priority=HIGH&order=priority&limit=50'));
    });

    it('saves the current state as a personal view', async () => {
        renderView(SAVE);
        await screen.findByText('Fix the footer');
        fetchMock.mockResolvedValue({ ok: true, status: 201, text: async () => JSON.stringify({ ...MINE, id: 'v-2', name: 'My list' }) });
        await act(async () => {
            fireEvent.click(document.getElementById('pm-save-view-btn')!);
        });
        expect(screen.queryByRole('checkbox', { name: /Share with everyone/ })).toBeNull();
        fireEvent.change(document.getElementById('pm-saved-view-name')!, { target: { value: 'My list' } });
        await act(async () => {
            fireEvent.click(document.getElementById('pm-saved-view-submit')!);
        });
        const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
        expect(url).toBe('/api/t/acme/pm/views');
        expect(init.method).toBe('POST');
        const body = JSON.parse(init.body as string);
        expect(body).toMatchObject({ name: 'My list', visibility: 'PERSONAL', layout: 'LIST', projectId: null });
        expect(body.config).toMatchObject({ filters: {}, sort: 'manual', laneBy: 'none' });
        expect(body.config.columns).toContain('title');
    });

    it('opens a list the assistant showed with its order, and saves it by its own dialog (7.3)', async () => {
        renderView(SAVE, 'priority=HIGH&sort=due&layout=list&save=view');
        // The dialog is open at once, and what it saves is the list in the address.
        const name = await waitFor(() => document.getElementById('pm-saved-view-name')!);
        await waitFor(() => expect(mockApiGet.mock.calls.map(([url]) => url)).toEqual(['/api/t/acme/pm/work-items?priority=HIGH&order=due&limit=50']));
        fetchMock.mockResolvedValue({ ok: true, status: 201, text: async () => JSON.stringify({ ...MINE, id: 'v-3', name: 'High, by date' }) });
        fireEvent.change(name, { target: { value: 'High, by date' } });
        await act(async () => {
            fireEvent.click(document.getElementById('pm-saved-view-submit')!);
        });
        expect(JSON.parse((fetchMock.mock.calls[0]! as [string, RequestInit])[1].body as string)).toMatchObject({ name: 'High, by date', visibility: 'PERSONAL', layout: 'LIST', config: { filters: { priority: ['HIGH'] }, sort: 'due' } });
        // Asked once: neither a reload nor a copied address opens it again.
        expect(window.location.search).toBe('?priority=HIGH&sort=due&layout=list');
    });

    it('opens the lanes and the layout an address names, and no dialog for who may not save (7.3)', async () => {
        renderView({ savePersonal: false, saveShared: false, moderate: false }, 'lanes=assignee&layout=board&save=view');
        expect(await screen.findByRole('combobox', { name: 'Swimlanes' })).toHaveTextContent('By assignee');
        expect(document.getElementById('pm-saved-view-name')).toBeNull();
        // What is not one of them is not taken: the page stays as it was left.
        window.localStorage.clear();
        document.body.innerHTML = '';
        renderView(SAVE, 'sort=nonsense&layout=sideways&lanes=x');
        await screen.findByText('Fix the footer');
        expect(mockApiGet.mock.calls.at(-1)![0]).toBe('/api/t/acme/pm/work-items?order=manual&limit=50');
    });

    it('offers no views menu where the server gives none', async () => {
        renderView(null);
        await screen.findByText('Fix the footer');
        expect(screen.queryByRole('combobox', { name: 'Views' })).toBeNull();
        expect(document.getElementById('pm-save-view-btn')).toBeNull();
    });
});

describe('the PM Views page (A5c4)', () => {
    it("lists every view the member sees, each opening its page with the view applied", async () => {
        mockViews = [MINE, { ...MINE, id: 'v-9', name: 'Web board', visibility: 'SHARED', projectId: 'p-web', project: { keyPrefix: 'WEB', name: 'Website' }, layout: 'BOARD', mine: false }];
        render(
            <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
                <ViewsList title="Views" />
            </SWRConfig>,
        );
        const table = within(screen.getByTestId('pm-saved-views-table'));
        expect(table.getByRole('link', { name: 'Urgent first' })).toHaveAttribute('href', '/t/acme/pm/work-items?view=v-1');
        expect(table.getByRole('link', { name: 'Web board' })).toHaveAttribute('href', '/t/acme/pm/projects/WEB?view=v-9');
        expect(table.getByText('Shared')).toBeInTheDocument();
        expect(table.getByText('Board')).toBeInTheDocument();
    });
});
