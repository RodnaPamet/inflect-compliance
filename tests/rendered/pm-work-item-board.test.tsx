/**
 * The PM module's board (Islestone module A3c), rendered.
 *
 *   1. A project's board has one column per state, in category order, each
 *      reading the list with its own state.
 *   2. A keyboard move picks a card up, steps it to the next column with
 *      every step announced, drops it, and sends the move route the new
 *      state with the version read; the card keeps focus.
 *   3. A reader who may not edit gets no Move menu, and Space says so.
 *   4. Lanes by priority group the cards under a heading per value.
 *   5. The list's Board toggle shows the board and remembers it per view.
 *   6. The board has no axe violations.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { SWRConfig } from 'swr';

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
    usePathname: () => '/t/acme/pm/projects/WEB',
    useSearchParams: () => new URLSearchParams(mockSearch),
}));

jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme' }),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string | null) => {
        if (path === '/pm/members') return { data: [{ id: 'u-ana', name: 'Ana Petrova', email: 'ana@example.test', image: null }], error: undefined, isLoading: false, mutate: jest.fn() };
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

import { axe } from 'jest-axe';

import { stateColumns, type LaneBy } from '@/components/pm/work-items/board/board-model';
import { WorkItemBoard } from '@/components/pm/work-items/board/WorkItemBoard';
import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import { WorkItemsView } from '@/components/pm/work-items/WorkItemsView';
import type { WorkItemAffordances, WorkItemRow, WorkItemViewConfig } from '@/lib/pm/work-items/types';

const CONFIG: WorkItemViewConfig = {
    projects: [{ id: 'p-web', teamId: 't-core', name: 'Website', keyPrefix: 'WEB', archived: false }],
    teams: [{ id: 't-core', name: 'Core' }],
    states: [
        { id: 's-done', teamId: 't-core', name: 'Done', category: 'DONE', isDefault: true },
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
const READ: WorkItemAffordances = { create: false, edit: false, assign: false, comment: false, delete: false, manageCustomFields: false };

function item(over: Partial<WorkItemRow>): WorkItemRow {
    return {
        id: 'w-1',
        key: 'WEB-1',
        number: 1,
        title: 'Fix the footer',
        projectId: 'p-web',
        teamId: 't-core',
        typeId: 'ty-task',
        stateId: 's-todo',
        stateCategory: 'UNSTARTED',
        priority: 'HIGH',
        assigneeId: null,
        createdByUserId: 'u-ana',
        parentId: null,
        cycleId: null, milestoneId: null,
        sortKey: 'a0',
        startDate: null,
        dueDate: null,
        version: 1,
        labelIds: [],
        createdAt: '2026-12-18T10:00:00.000Z',
        updatedAt: '2026-12-18T10:00:00.000Z',
        ...over,
    };
}

const ROWS = [item({}), item({ id: 'w-2', key: 'WEB-2', title: 'Write the brief', priority: 'NONE', sortKey: 'a1' })];

/** Each column's read answers with the rows in its state. */
function answerColumns(rows: WorkItemRow[]) {
    mockApiGet.mockImplementation(async (url: string) => {
        const stateId = new URL(url, 'http://x').searchParams.get('stateId');
        return { items: stateId ? rows.filter((r) => r.stateId === stateId) : rows, pageInfo: { hasNextPage: false } };
    });
}

const STAGE: WorkItemViewConfig['customFields'][number] = {
    id: 'cf-stage',
    projectId: 'p-web',
    name: 'Stage',
    type: 'SELECT',
    archived: false,
    options: [
        { id: 'o-draft', name: 'Draft', archived: false, color: null },
        { id: 'o-live', name: 'Live', archived: false, color: null },
    ],
};

function renderBoard(opts: { affordances?: WorkItemAffordances; laneBy?: LaneBy; fields?: WorkItemViewConfig['customFields']; cycles?: WorkItemViewConfig['cycles']; milestones?: WorkItemViewConfig['milestones']; scope?: { projectId?: string } } = {}) {
    const can = opts.affordances ?? ALL;
    return render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <WorkConfigProvider config={{ ...CONFIG, customFields: opts.fields ?? CONFIG.customFields, cycles: opts.cycles ?? CONFIG.cycles, milestones: opts.milestones ?? CONFIG.milestones }} affordances={can}>
                <WorkItemBoard
                    scope={opts.scope ?? { projectId: 'p-web' }}
                    columns={stateColumns(CONFIG.states)}
                    laneBy={opts.laneBy ?? 'none'}
                    onOpen={jest.fn()}
                    canEdit={can.edit}
                    canAssign={can.assign}
                />
            </WorkConfigProvider>
        </SWRConfig>,
    );
}

const column = (name: string) => screen.getByRole('region', { name });
const card = (key: string, title: string) => screen.getByRole('button', { name: `${key}: ${title}` });
const announcements = () => screen.getByRole('status', { name: 'Board announcements' });

const fetchMock = jest.fn();
beforeEach(() => {
    mockSearch = '';
    mockApiGet.mockReset();
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
    window.localStorage.clear();
    answerColumns(ROWS);
});

describe('the PM board', () => {
    it('lays out one column per state, in category order, each reading its own state', async () => {
        renderBoard();
        await screen.findByText('Fix the footer');
        const names = within(screen.getByRole('region', { name: 'Board' }))
            .getAllByRole('region')
            .map((r) => r.getAttribute('aria-label'));
        expect(names).toEqual(['Todo', 'In progress', 'Done']);
        expect(within(column('Todo')).getByText('Write the brief')).toBeInTheDocument();
        // A card is the containing block of its words for screen readers: outside one they widened the page past a phone's screen.
        for (const card of document.querySelectorAll('[data-work-item-card]')) expect(card).toHaveClass('relative');
        const reads = mockApiGet.mock.calls.map((c) => c[0] as string);
        expect(reads).toContain('/api/t/acme/pm/work-items?projectId=p-web&stateId=s-todo&order=manual&limit=50');
        expect(reads).toContain('/api/t/acme/pm/work-items?projectId=p-web&stateId=s-doing&order=manual&limit=50');
    });

    it('shows no count in a column until its first answer, so that a column still loading does not say 0', async () => {
        mockApiGet.mockImplementation(() => new Promise(() => {}));
        renderBoard();
        await waitFor(() => expect(mockApiGet).toHaveBeenCalled());
        expect(column('Todo')).not.toHaveTextContent('0');
    });

    it('moves a card to the next column by keyboard, announcing each step, and sends the version read', async () => {
        renderBoard();
        await screen.findByText('Fix the footer');
        fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify(item({ stateId: 's-doing', stateCategory: 'STARTED', version: 2 })) });
        const c = card('WEB-1', 'Fix the footer');
        c.focus();
        fireEvent.keyDown(c, { key: ' ' });
        expect(announcements()).toHaveTextContent('Picked up WEB-1. Todo, position 1 of 2.');
        fireEvent.keyDown(card('WEB-1', 'Fix the footer'), { key: 'ArrowRight' });
        expect(announcements()).toHaveTextContent('In progress, position 1 of 1.');
        await act(async () => {
            fireEvent.keyDown(card('WEB-1', 'Fix the footer'), { key: ' ' });
        });
        await waitFor(() => expect(within(column('In progress')).getByText('Fix the footer')).toBeInTheDocument());
        expect(announcements()).toHaveTextContent('Dropped WEB-1 in In progress at position 1.');
        const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
        expect(url).toBe('/api/t/acme/pm/work-items/w-1/move');
        expect(init.method).toBe('POST');
        expect(JSON.parse(init.body as string)).toEqual({ stateId: 's-doing' });
        expect((init.headers as Record<string, string>)['If-Match']).toBe('"1"');
        expect(card('WEB-1', 'Fix the footer')).toHaveFocus();
    });

    it('gives a reader no Move menu, and Space says the card cannot move', async () => {
        renderBoard({ affordances: READ });
        await screen.findByText('Fix the footer');
        expect(screen.queryByRole('button', { name: 'Move WEB-1 to another column' })).toBeNull();
        const c = card('WEB-1', 'Fix the footer');
        c.focus();
        fireEvent.keyDown(c, { key: ' ' });
        expect(announcements()).toHaveTextContent('You cannot move work items.');
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('groups the cards into lanes by priority, under a heading per value', async () => {
        renderBoard({ laneBy: 'priority' });
        await screen.findByText('Fix the footer');
        expect(screen.getByRole('heading', { name: 'High' })).toBeInTheDocument();
        expect(screen.getByRole('heading', { name: 'No priority' })).toBeInTheDocument();
    });

    it("groups the cards by a field's options, and a move across lanes writes the field (A5c3)", async () => {
        answerColumns([item({ customFields: { 'cf-stage': 'o-live' } }), item({ id: 'w-2', key: 'WEB-2', title: 'Write the brief', priority: 'NONE', sortKey: 'a1' })]);
        renderBoard({ laneBy: 'cf:cf-stage', fields: [STAGE] });
        await screen.findByText('Fix the footer');
        expect(screen.getByRole('heading', { name: 'Live' })).toBeInTheDocument();
        expect(screen.getByRole('heading', { name: 'No value' })).toBeInTheDocument();
        expect(screen.queryByRole('heading', { name: 'Draft' })).toBeNull();
        fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify(item({ version: 2 })) });
        const c = card('WEB-1', 'Fix the footer');
        c.focus();
        fireEvent.keyDown(c, { key: ' ' });
        fireEvent.keyDown(card('WEB-1', 'Fix the footer'), { key: 'ArrowDown' });
        expect(announcements()).toHaveTextContent('Lane No value.');
        await act(async () => {
            fireEvent.keyDown(card('WEB-1', 'Fix the footer'), { key: ' ' });
        });
        await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith('/custom-fields/cf-stage'))).toBe(true));
        const put = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/custom-fields/cf-stage'))! as [string, RequestInit];
        expect(put[0]).toBe('/api/t/acme/pm/work-items/w-1/custom-fields/cf-stage');
        expect(put[1].method).toBe('PUT');
        expect(JSON.parse(put[1].body as string)).toEqual({ value: null });
    });

    it("groups the cards by cycle, oldest first, and a move across lanes sets the item's cycle (A6c3)", async () => {
        const cycles = [
            { id: 'cy-2', teamId: 't-core', number: 2, name: 'Launch', startsOn: '2026-12-28', endsOn: '2027-01-10', status: 'upcoming' as const },
            { id: 'cy-1', teamId: 't-core', number: 1, name: null, startsOn: '2026-12-14', endsOn: '2026-12-27', status: 'current' as const },
        ];
        answerColumns([item({ cycleId: 'cy-1' }), item({ id: 'w-2', key: 'WEB-2', title: 'Write the brief', priority: 'NONE', sortKey: 'a1', cycleId: 'cy-2' })]);
        renderBoard({ laneBy: 'cycle', cycles });
        await screen.findByText('Fix the footer');
        const headings = screen.getAllByRole('heading').map((h) => h.textContent);
        expect(headings.indexOf('Cycle 1')).toBeLessThan(headings.indexOf('Launch'));
        fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify(item({ cycleId: 'cy-2', version: 2 })) });
        const c = card('WEB-1', 'Fix the footer');
        c.focus();
        fireEvent.keyDown(c, { key: ' ' });
        fireEvent.keyDown(card('WEB-1', 'Fix the footer'), { key: 'ArrowDown' });
        expect(announcements()).toHaveTextContent('Lane Launch.');
        await act(async () => {
            fireEvent.keyDown(card('WEB-1', 'Fix the footer'), { key: ' ' });
        });
        await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith('/w-1/cycle'))).toBe(true));
        const put = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/w-1/cycle'))! as [string, RequestInit];
        expect(put[1].method).toBe('PUT');
        expect(JSON.parse(put[1].body as string)).toEqual({ cycleId: 'cy-2' });
    });

    it("groups the cards by milestone in the project's order, and a move across lanes sets the item's milestone (A7b)", async () => {
        const milestones = [
            { id: 'm-beta', projectId: 'p-web', name: 'Beta', dueDate: null },
            { id: 'm-ga', projectId: 'p-web', name: 'GA', dueDate: null },
        ];
        answerColumns([item({ milestoneId: 'm-beta' }), item({ id: 'w-2', key: 'WEB-2', title: 'Write the brief', priority: 'NONE', sortKey: 'a1', milestoneId: 'm-ga' })]);
        renderBoard({ laneBy: 'milestone', milestones });
        await screen.findByText('Fix the footer');
        const headings = screen.getAllByRole('heading').map((h) => h.textContent);
        expect(headings.indexOf('Beta')).toBeLessThan(headings.indexOf('GA'));
        fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify(item({ milestoneId: 'm-ga', version: 2 })) });
        const c = card('WEB-1', 'Fix the footer');
        c.focus();
        fireEvent.keyDown(c, { key: ' ' });
        fireEvent.keyDown(card('WEB-1', 'Fix the footer'), { key: 'ArrowDown' });
        expect(announcements()).toHaveTextContent('Lane GA.');
        await act(async () => {
            fireEvent.keyDown(card('WEB-1', 'Fix the footer'), { key: ' ' });
        });
        await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith('/w-1/milestone'))).toBe(true));
        const put = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/w-1/milestone'))! as [string, RequestInit];
        expect(put[1].method).toBe('PUT');
        expect(JSON.parse(put[1].body as string)).toEqual({ milestoneId: 'm-ga' });
    });

    it('keeps a card in its milestone lane on a board across projects: no move between lanes is offered (A7b)', async () => {
        const milestones = [
            { id: 'm-beta', projectId: 'p-web', name: 'Beta', dueDate: null },
            { id: 'm-ga', projectId: 'p-web', name: 'GA', dueDate: null },
        ];
        answerColumns([item({ milestoneId: 'm-beta' }), item({ id: 'w-2', key: 'WEB-2', title: 'Write the brief', priority: 'NONE', sortKey: 'a1', milestoneId: 'm-ga' })]);
        renderBoard({ laneBy: 'milestone', milestones, scope: {} });
        await screen.findByText('Fix the footer');
        const c = card('WEB-1', 'Fix the footer');
        c.focus();
        fireEvent.keyDown(c, { key: ' ' });
        fireEvent.keyDown(card('WEB-1', 'Fix the footer'), { key: 'ArrowDown' });
        expect(announcements()).not.toHaveTextContent('Lane GA.');
    });

    it('groups the cards by whom they wait on, and a move across lanes sets it (A10a)', async () => {
        answerColumns([item({ waitingOnUserId: 'u-ana' }), item({ id: 'w-2', key: 'WEB-2', title: 'Write the brief', priority: 'NONE', sortKey: 'a1' })]);
        renderBoard({ laneBy: 'waitingOn' });
        await screen.findByText('Fix the footer');
        const headings = screen.getAllByRole('heading').map((h) => h.textContent);
        expect(headings.indexOf('Ana Petrova')).toBeLessThan(headings.indexOf('Waiting on nobody'));
        fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify(item({ version: 2 })) });
        const c = card('WEB-1', 'Fix the footer');
        c.focus();
        fireEvent.keyDown(c, { key: ' ' });
        fireEvent.keyDown(card('WEB-1', 'Fix the footer'), { key: 'ArrowDown' });
        expect(announcements()).toHaveTextContent('Lane Waiting on nobody.');
        await act(async () => {
            fireEvent.keyDown(card('WEB-1', 'Fix the footer'), { key: ' ' });
        });
        await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith('/w-1/waiting-on'))).toBe(true));
        const put = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/w-1/waiting-on'))! as [string, RequestInit];
        expect(put[1].method).toBe('PUT');
        expect(JSON.parse(put[1].body as string)).toEqual({ userId: null });
    });

    it('gives a firm that is waited on a lane of its own after the people, and its name on the card (8.4h)', async () => {
        const acme = { id: 'f-acme', name: 'Acme' };
        answerColumns([
            item({ waitingOnFirm: acme }),
            item({ id: 'w-2', key: 'WEB-2', title: 'Write the brief', sortKey: 'a1', waitingOnUserId: 'u-ana' }),
            item({ id: 'w-3', key: 'WEB-3', title: 'Order the glass', sortKey: 'a2' }),
        ]);
        renderBoard({ laneBy: 'waitingOn' });
        await screen.findByText('Fix the footer');
        const lanes = screen.getAllByRole('heading').map((h) => h.textContent).filter((h) => ['Ana Petrova', 'Acme', 'Waiting on nobody'].includes(h!));
        expect(lanes).toEqual(['Ana Petrova', 'Acme', 'Waiting on nobody']);
        const whole = (id: string) => document.querySelector<HTMLElement>(`[data-work-item-card="${id}"]`)!;
        expect(whole('w-1')).toHaveTextContent('Waiting on Acme');
        expect(whole('w-2')).not.toHaveTextContent('Waiting on');
        // Over into it from the person above: one write, of the firm.
        fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify(item({ id: 'w-2', waitingOnFirm: acme, version: 2 })) });
        card('WEB-2', 'Write the brief').focus();
        fireEvent.keyDown(card('WEB-2', 'Write the brief'), { key: ' ' });
        fireEvent.keyDown(card('WEB-2', 'Write the brief'), { key: 'ArrowDown' });
        expect(announcements()).toHaveTextContent('Lane Acme.');
        await act(async () => {
            fireEvent.keyDown(card('WEB-2', 'Write the brief'), { key: ' ' });
        });
        await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith('/w-2/waiting-on'))).toBe(true));
        const put = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/w-2/waiting-on'))! as [string, RequestInit];
        expect(JSON.parse(put[1].body as string)).toEqual({ firmId: 'f-acme' });
    });

    it('sets no waiting-on lane in a closed column: the move alone clears it (A10a)', async () => {
        answerColumns([
            item({ id: 'w-2', key: 'WEB-2', title: 'Write the brief', sortKey: 'a1', waitingOnUserId: 'u-ana', stateId: 's-doing', stateCategory: 'STARTED' }),
            item({ stateId: 's-doing', stateCategory: 'STARTED' }),
        ]);
        renderBoard({ laneBy: 'waitingOn' });
        await screen.findByText('Fix the footer');
        fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify(item({ stateId: 's-done', stateCategory: 'DONE', version: 2 })) });
        const c = card('WEB-1', 'Fix the footer');
        c.focus();
        fireEvent.keyDown(c, { key: ' ' });
        fireEvent.keyDown(card('WEB-1', 'Fix the footer'), { key: 'ArrowUp' });
        fireEvent.keyDown(card('WEB-1', 'Fix the footer'), { key: 'ArrowRight' });
        expect(announcements()).toHaveTextContent('Done');
        await act(async () => {
            fireEvent.keyDown(card('WEB-1', 'Fix the footer'), { key: ' ' });
        });
        await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith('/w-1/move'))).toBe(true));
        expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith('/waiting-on'))).toBe(false);
    });

    it("marks a card whose agent has a live session, in words and with the agent's name for a screen reader (6.3b)", async () => {
        const delegate = (status: 'ACTIVE' | 'AWAITING_INPUT' | null, name: string | null = 'Nightly') => ({ agentId: 'ag-1', name, status });
        answerColumns([
            item({ delegate: delegate('ACTIVE') }),
            item({ id: 'w-2', key: 'WEB-2', title: 'Asked', sortKey: 'a1', delegate: delegate('AWAITING_INPUT', null) }),
            item({ id: 'w-3', key: 'WEB-3', title: 'Ended', sortKey: 'a2', delegate: delegate(null) }),
            item({ id: 'w-4', key: 'WEB-4', title: 'Nobody’s', sortKey: 'a3', delegate: null }),
        ]);
        const { container } = renderBoard();
        await screen.findByText('Fix the footer');
        const on = (id: string) => document.querySelector(`[data-work-item-card="${id}"]`)!.textContent;
        expect(on('w-1')).toContain('Agent Nightly: Working');
        expect(on('w-2')).toContain('Agent Removed agent: Has a question');
        for (const id of ['w-3', 'w-4']) expect(on(id)).not.toMatch(/Agent|Nightly/);
        expect(await axe(container)).toHaveNoViolations();
    });

    it('has no axe violations', async () => {
        const { container } = renderBoard();
        await screen.findByText('Write the brief');
        expect(await axe(container)).toHaveNoViolations();
    });
});

describe("the list's Board toggle", () => {
    it('shows the board and remembers it for the view', async () => {
        const view = () => (
            <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
                <WorkConfigProvider config={CONFIG} affordances={ALL}>
                    <WorkItemsView scope={{ projectId: 'p-web', teamId: 't-core' }} title="Website" viewKey="project:p-web" serverFilters={{}} />
                </WorkConfigProvider>
            </SWRConfig>
        );
        const { unmount } = render(view());
        await screen.findByTestId('pm-work-items-table');
        await act(async () => {
            fireEvent.click(screen.getByRole('radio', { name: 'Board' }));
        });
        expect(await screen.findByTestId('pm-work-item-board')).toBeInTheDocument();
        expect(screen.queryByTestId('pm-work-items-table')).toBeNull();
        unmount();
        render(view());
        expect(await screen.findByTestId('pm-work-item-board')).toBeInTheDocument();
    });
});
