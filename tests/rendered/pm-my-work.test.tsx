/**
 * My Work, the PM module's home (Islestone module A3d), rendered.
 *
 *   1. Six sections ("To review" since A13d), each reading the list with its own filter for the
 *      signed-in person, closed categories left out unless chosen.
 *   2. Each section shows its rows, its count and its own empty state.
 *   3. "Due soon" names the server's window.
 *   4. The create trigger comes from the server's affordances.
 *   5. The person's load in one line (A21c), only where the server says they may see workload.
 *   6. "An agent asks you" (6.3b) stands above the sections, only while an agent does.
 *   7. The first steps (8.2) stand above everything while the server hands them over; an item begun
 *      there, or anywhere on the page, starts in a real project and not in the sample.
 *   8. "Send feedback" (9.1) stands in the header only where the deployment names a form.
 *   9. `?create=1`, where the app's "New work item" shortcut leads, opens the dialog (8.5).
 *  10. Each section's table is a landmark of its own name; no axe violations with several filled (#6907).
 */
import * as React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'jest-axe';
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
    usePathname: () => '/t/acme/pm',
    useSearchParams: () => new URLSearchParams(mockSearch),
}));

jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme' }),
    useCurrentUserId: () => 'u-ana',
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

const mockWorkloadReads: string[] = [];
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string | null) => {
        if (path?.startsWith('/pm/workload?')) {
            mockWorkloadReads.push(path);
            const mine = { userId: 'u-ana', name: 'Ana', active: true, capacity: [2400, 2400], weeklyMinutes: [2400, 2400], timeOffMinutes: [0, 0], timeOffDays: [[], []], allocated: [600, 0], over: [0, 0], share: null, later: 0, noDates: { count: 0, minutes: 0 }, notEstimated: 0, pointsWork: { count: 0, points: 0 } };
            return { data: { weeks: ['2026-12-21', '2026-12-28'], people: [mine], unassigned: null }, error: undefined, isLoading: false, mutate: jest.fn() };
        }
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

import { MyWorkView } from '@/components/pm/work-items/MyWorkView';
import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import type { FirstStepsData } from '@/lib/pm/first-steps/types';
import type { ViewProject, WorkItemAffordances, WorkItemRow, WorkItemViewConfig } from '@/lib/pm/work-items/types';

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
const ALL: WorkItemAffordances = { create: true, edit: true, assign: true, comment: true, delete: true, manageCustomFields: true };
const READ: WorkItemAffordances = { create: false, edit: false, assign: false, comment: false, delete: false, manageCustomFields: false };

const MINE: WorkItemRow = {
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
    assigneeId: 'u-ana',
    createdByUserId: 'u-bo',
    parentId: null,
    cycleId: null, milestoneId: null,
    sortKey: 'a0',
    startDate: null,
    dueDate: null,
    version: 1,
    labelIds: [],
    createdAt: '2026-12-18T10:00:00.000Z',
    updatedAt: '2026-12-18T10:00:00.000Z',
};

function renderMyWork(opts: { affordances?: WorkItemAffordances; search?: string; settingsHref?: string; feedbackHref?: string; showWorkload?: boolean; firstSteps?: FirstStepsData; projects?: ViewProject[] } = {}) {
    mockSearch = opts.search ?? '';
    window.history.replaceState({}, '', `/t/acme/pm${mockSearch ? `?${mockSearch}` : ''}`);
    return render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <WorkConfigProvider config={opts.projects ? { ...CONFIG, projects: opts.projects } : CONFIG} affordances={opts.affordances ?? ALL}>
                <MyWorkView userId="u-ana" title="Islestone" description="Your work items" serverFilters={Object.fromEntries(new URLSearchParams(mockSearch))} settingsHref={opts.settingsHref} feedbackHref={opts.feedbackHref} showWorkload={opts.showWorkload} firstSteps={opts.firstSteps} />
            </WorkConfigProvider>
        </SWRConfig>,
    );
}

/** What waits on Ana, assigned to somebody else (A12a). */
const WAITING: WorkItemRow = { ...MINE, id: 'w-2', key: 'WEB-2', number: 2, title: 'Approve the copy', assigneeId: 'u-bo', waitingOnUserId: 'u-ana' };
let mockWaiting = false;
/** What an open review step asks Ana about (A13d). */
const REVIEWING: WorkItemRow = { ...MINE, id: 'w-3', key: 'WEB-3', number: 3, title: 'Check the contract', assigneeId: 'u-bo', review: { state: 'open', roundNumber: 1, step: { name: 'Legal', dueOn: '2026-12-28', pendingCount: 2 } } };
let mockReviewing = false;
/** What Ana's agent asks her about (6.3b). */
const ASKED: WorkItemRow = { ...MINE, id: 'w-4', key: 'WEB-4', number: 4, title: 'Order the boards', delegate: { agentId: 'ag-1', name: 'Nightly', status: 'AWAITING_INPUT' } };
let mockAsking: 'no' | 'yes' | 'more' | 'fails' = 'no';

beforeEach(() => {
    mockApiGet.mockReset();
    mockWaiting = false;
    mockReviewing = false;
    mockAsking = 'no';
    // Only the "Assigned to me" read finds the item, and "Waiting on me" or "To review" when a test says so.
    mockApiGet.mockImplementation(async (url: string) => {
        const q = new URL(url, 'http://x').searchParams;
        const assigned = q.get('assigneeId') === 'u-ana' && !q.get('due');
        const waiting = q.get('waitingOnId') === 'me' && mockWaiting;
        const reviewing = q.get('reviewerId') === 'me' && mockReviewing;
        if (q.get('agentAsks') === 'me' && mockAsking !== 'no') {
            if (mockAsking === 'fails') throw new Error('down');
            if (q.get('cursor')) return { items: [{ ...ASKED, id: 'w-5', key: 'WEB-5', title: 'Second question' }], pageInfo: { hasNextPage: false } };
            return { items: [ASKED], pageInfo: mockAsking === 'more' ? { hasNextPage: true, nextCursor: 'c1' } : { hasNextPage: false } };
        }
        return { items: assigned ? [MINE] : waiting ? [WAITING] : reviewing ? [REVIEWING] : [], pageInfo: { hasNextPage: false } };
    });
});

const OPEN = encodeURIComponent('BACKLOG,UNSTARTED,STARTED');

describe('My Work', () => {
    it('reads each section with its own filter for the person, closed categories left out', async () => {
        renderMyWork();
        await within(screen.getByTestId('pm-my-work-assigned')).findByText('Fix the footer');
        const reads = mockApiGet.mock.calls.map((c) => c[0] as string);
        expect(reads).toEqual(
            expect.arrayContaining([
                `/api/t/acme/pm/work-items?stateCategory=${OPEN}&reviewerId=me&order=manual&limit=25`,
                `/api/t/acme/pm/work-items?stateCategory=${OPEN}&assigneeId=u-ana&order=manual&limit=25`,
                `/api/t/acme/pm/work-items?stateCategory=${OPEN}&waitingOnId=me&order=manual&limit=25`,
                `/api/t/acme/pm/work-items?stateCategory=${OPEN}&createdById=u-ana&order=manual&limit=25`,
                `/api/t/acme/pm/work-items?stateCategory=${OPEN}&watching=me&order=manual&limit=25`,
                `/api/t/acme/pm/work-items?stateCategory=${OPEN}&assigneeId=u-ana&due=soon&order=manual&limit=25`,
            ]),
        );
        expect(screen.getByText(/Done and cancelled items are hidden/)).toBeInTheDocument();
    });

    it("reads the category the address names instead of the open ones", async () => {
        renderMyWork({ search: 'stateCategory=DONE' });
        await within(screen.getByTestId('pm-my-work-assigned')).findByText('Fix the footer');
        const reads = mockApiGet.mock.calls.map((c) => c[0] as string);
        expect(reads).toContain('/api/t/acme/pm/work-items?stateCategory=DONE&assigneeId=u-ana&order=manual&limit=25');
        expect(screen.queryByText(/Done and cancelled items are hidden/)).toBeNull();
    });

    it('shows each section with its rows, its count, or its own empty state, and names the due window', async () => {
        renderMyWork();
        const assigned = screen.getByTestId('pm-my-work-assigned');
        await within(assigned).findByText('Fix the footer');
        expect(within(assigned).getByRole('heading', { name: 'Assigned to me' })).toBeInTheDocument();
        expect(within(assigned).getByText('1')).toBeInTheDocument();
        expect(await within(screen.getByTestId('pm-my-work-watching')).findByText('Nothing you watch matches these filters.')).toBeInTheDocument();
        expect(within(screen.getByTestId('pm-my-work-dueSoon')).getByText('Your open items that are overdue or due within 7 days.')).toBeInTheDocument();
    });

    it("names each section's table for its section, so that a screen reader's list of landmarks tells them apart (#6907)", async () => {
        mockWaiting = true;
        mockReviewing = true;
        mockAsking = 'yes';
        const { container } = renderMyWork();
        for (const title of ['Order the boards', 'Check the contract', 'Fix the footer', 'Approve the copy']) await screen.findByText(title);
        const tables = screen.getAllByRole('region').filter((r) => r.hasAttribute('aria-label'));
        expect(tables.map((r) => r.getAttribute('aria-label'))).toEqual([
            'Work items: An agent asks you (scrollable)',
            'Work items: To review (scrollable)',
            'Work items: Assigned to me (scrollable)',
            'Work items: Waiting on me (scrollable)',
        ]);
        // The mirrored DataTable's row-chevron column has no header text, as other list pages' tests note.
        expect(await axe(container, { rules: { 'empty-table-header': { enabled: false } } })).toHaveNoViolations();
    });

    it('shows its own columns only (the review one since A13d): the others the column gear hides stay with the list, which has the gear', async () => {
        renderMyWork();
        const assigned = within(screen.getByTestId('pm-my-work-assigned'));
        await assigned.findByText('Fix the footer');
        expect(assigned.getAllByRole('columnheader').map((h) => h.textContent).filter(Boolean)).toEqual(['Key', 'Title', 'State', 'Priority', 'Assignee', 'Due', 'Review']);
    });

    it("shows what waits on the person, after what is assigned, with its own empty state (A12a, decision 849)", async () => {
        mockWaiting = true;
        const { unmount } = renderMyWork();
        const waiting = screen.getByTestId('pm-my-work-waitingOn');
        expect(await within(waiting).findByText('Approve the copy')).toBeInTheDocument();
        expect(within(waiting).getByRole('heading', { name: 'Waiting on me' })).toBeInTheDocument();
        expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['To review', 'Assigned to me', 'Waiting on me', 'Created by me', 'Watching', 'Due soon']);
        unmount();
        mockWaiting = false;
        renderMyWork();
        expect(await within(screen.getByTestId('pm-my-work-waitingOn')).findByText('Nothing open waits on you and matches these filters.')).toBeInTheDocument();
    });

    it('shows what asks the person to review, first, with where the review stands (A13d)', async () => {
        mockReviewing = true;
        const { unmount } = renderMyWork();
        const section = screen.getByTestId('pm-my-work-toReview');
        expect(await within(section).findByText('Check the contract')).toBeInTheDocument();
        expect(within(section).getByRole('heading', { name: 'To review' })).toBeInTheDocument();
        expect(within(section).getByText(/Legal/)).toBeInTheDocument();
        unmount();
        mockReviewing = false;
        renderMyWork();
        expect(await within(screen.getByTestId('pm-my-work-toReview')).findByText('No open review step asks you, among the items that match these filters.')).toBeInTheDocument();
    });

    it('puts what an agent asks above the rest, names the agent and its state, pages, and opens the item (6.3b)', async () => {
        mockAsking = 'more';
        renderMyWork();
        const section = within(await screen.findByTestId('pm-my-work-agentAsks'));
        expect(section.getByRole('heading', { name: 'An agent asks you' })).toBeInTheDocument();
        expect(screen.getAllByRole('heading', { level: 2 })[0]).toHaveTextContent('An agent asks you');
        expect(section.getAllByRole('columnheader').map((h) => h.textContent).filter(Boolean)).toEqual(['Key', 'Title', 'State', 'Priority', 'Assignee', 'Due', 'Review', 'Delegate']);
        expect(section.getByText('Order the boards')).toBeInTheDocument();
        expect(section.getByText('Nightly')).toBeInTheDocument();
        expect(section.getByText('Has a question')).toBeInTheDocument();
        // Its own order, whatever the page's: the oldest question first.
        expect(mockApiGet.mock.calls.map((c) => c[0] as string)).toContain(`/api/t/acme/pm/work-items?stateCategory=${OPEN}&agentAsks=me&order=asked&limit=25`);
        await userEvent.click(section.getByRole('button', { name: 'Load more in An agent asks you' }));
        expect(await section.findByText('Second question')).toBeInTheDocument();
        await userEvent.click(section.getByText('Order the boards'));
        expect(await screen.findByRole('dialog')).toBeInTheDocument();
    });

    it('says nothing of agents while none asks, and says so when it could not be read (6.3b)', async () => {
        const { unmount } = renderMyWork();
        await within(screen.getByTestId('pm-my-work-assigned')).findByText('Fix the footer');
        expect(mockApiGet.mock.calls.map((c) => c[0] as string).filter((u) => u.includes('agentAsks=me'))).toHaveLength(1);
        expect(screen.queryByTestId('pm-my-work-agentAsks')).toBeNull();
        unmount();
        mockAsking = 'fails';
        renderMyWork();
        expect(await within(await screen.findByTestId('pm-my-work-agentAsks')).findByText('The work items could not be loaded. Try again.')).toBeInTheDocument();
    });

    it('offers the create trigger only from the server affordances', async () => {
        const { unmount } = renderMyWork({ affordances: ALL });
        await within(screen.getByTestId('pm-my-work-assigned')).findByText('Fix the footer');
        expect(document.getElementById('pm-new-work-item-btn')).not.toBeNull();
        unmount();
        renderMyWork({ affordances: READ });
        await within(screen.getByTestId('pm-my-work-assigned')).findByText('Fix the footer');
        expect(document.getElementById('pm-new-work-item-btn')).toBeNull();
    });

    it("opens the create dialog for the app's shortcut, only where there is something to create in (8.5)", async () => {
        const { unmount } = renderMyWork({ search: 'create=1' });
        expect(await screen.findByRole('dialog', { name: 'New work item' })).toBeInTheDocument();
        unmount();
        for (const opts of [{ affordances: READ }, { projects: [] }, { projects: [{ ...CONFIG.projects[0], archived: true }] }]) {
            const view = renderMyWork({ search: 'create=1', ...opts });
            await within(screen.getByTestId('pm-my-work-assigned')).findByText('Fix the footer');
            expect(screen.queryByRole('dialog')).toBeNull();
            view.unmount();
        }
        renderMyWork();
        await within(screen.getByTestId('pm-my-work-assigned')).findByText('Fix the footer');
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it("links the module's settings only when the server hands the link (pm_admin.view)", async () => {
        const { unmount } = renderMyWork({ settingsHref: '/t/acme/admin/pm' });
        await within(screen.getByTestId('pm-my-work-assigned')).findByText('Fix the footer');
        expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute('href', '/t/acme/admin/pm');
        unmount();
        renderMyWork({ affordances: READ });
        await within(screen.getByTestId('pm-my-work-assigned')).findByText('Fix the footer');
        expect(screen.queryByRole('link', { name: 'Settings' })).toBeNull();
    });

    it('offers "Send feedback" only where the deployment names a form (9.1)', async () => {
        const { unmount } = renderMyWork();
        await screen.findByTestId('pm-my-work');
        expect(screen.queryByRole('button', { name: 'Send feedback' })).toBeNull();
        unmount();
        renderMyWork({ feedbackHref: 'https://feedback.example.com/pm-forms/abc123' });
        expect(await screen.findByRole('button', { name: 'Send feedback' })).toBeInTheDocument();
    });

    it("says the person's load in one line, and reads none for a person who may not see workload (A21c)", async () => {
        const { unmount } = renderMyWork();
        await within(screen.getByTestId('pm-my-work-assigned')).findByText('Fix the footer');
        expect(mockWorkloadReads).toEqual([]);
        unmount();
        renderMyWork({ showWorkload: true });
        expect(await screen.findByTestId('pm-my-workload-line')).toHaveTextContent('This week 10h of 40h · next week 0h of 40h');
        expect(new Set(mockWorkloadReads)).toEqual(new Set(['/pm/workload?weeks=2&userId=me']));
    });

    it('shows the first steps above everything while there are any, and begins an item in a real project (8.2)', async () => {
        const first: FirstStepsData = { steps: [{ id: 'project', done: true }, { id: 'item', done: false }], offerSample: true, sampleKeyPrefix: 'SAMPLE' };
        const sample: ViewProject = { id: 'p-sample', teamId: 't-core', name: 'A sample project', keyPrefix: 'SAMPLE', archived: false, sample: true };
        const { unmount } = renderMyWork({ firstSteps: first, projects: [sample, ...CONFIG.projects] });
        const card = await screen.findByTestId('pm-first-steps');
        expect(screen.getAllByRole('heading', { level: 2 })[0]).toHaveTextContent('First steps');
        await userEvent.click(within(card).getByRole('button', { name: 'New work item' }));
        const dialog = within(await screen.findByRole('dialog'));
        await waitFor(() => expect(dialog.getAllByRole('combobox').map((c) => c.textContent)).toContain('Website (WEB)'));
        unmount();

        // With the sample alone there is no real project yet: the item comes second.
        const only = renderMyWork({ firstSteps: first, projects: [sample] });
        expect(await screen.findByText('It goes into a project, so create one first.')).toBeInTheDocument();
        only.unmount();

        renderMyWork();
        await within(screen.getByTestId('pm-my-work-assigned')).findByText('Fix the footer');
        expect(screen.queryByTestId('pm-first-steps')).toBeNull();
    });
});
