/**
 * The place of a guest of a project (Islestone module 8.4g), rendered in English and
 * Bulgarian, with jest-axe:
 *
 *   1. The frame names the workspace and holds a guest's three pages, the language, their
 *      account and the way out, and nothing of the product's own menu.
 *   2. Every page the list opens to them offers only addresses that are on the list, asks
 *      only for what is on it, and offers the acts of their level in that project.
 *
 * The second is asked of the list itself: `fetch` answers a request that is not on it with
 * the 403 the edge would give and keeps its name, and every link on the page is read back.
 */
import * as React from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'jest-axe';
import { SWRConfig } from 'swr';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
let mockPath = '/t/acme/pm/projects';
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => mockPath,
    useSearchParams: () => new URLSearchParams(),
}));
const mockSignOut = jest.fn();
jest.mock('next-auth/react', () => ({ signOut: (...args: unknown[]) => mockSignOut(...args) }));
// Each lazy part at once, so that what it would ask for is asked here.
jest.mock('next/dynamic', () => (load: () => Promise<React.ComponentType | { default: React.ComponentType }>) => {
    const Lazy = React.lazy(async () => {
        const made = await load();
        return 'default' in made ? made : { default: made };
    });
    return function Dynamic(props: Record<string, unknown>) {
        return (
            <React.Suspense fallback={null}>
                <Lazy {...props} />
            </React.Suspense>
        );
    };
});

import { GuestFrame } from '@/components/guest/GuestFrame';
import { guestMayOpen } from '@/components/guest/guest-view';
import { ChecklistRecordsList } from '@/components/pm/checklists/record/ChecklistRecordsList';
import { ChecklistRecordView } from '@/components/pm/checklists/record/ChecklistRecordView';
import { InboxView } from '@/components/pm/inbox/InboxView';
import { NotificationPreferencesView } from '@/components/pm/inbox/NotificationPreferencesView';
import { MilestonesView } from '@/components/pm/milestones/MilestonesView';
import { MilestoneView } from '@/components/pm/milestones/MilestoneView';
import { PageTreeView } from '@/components/pm/pages/PageTreeView';
import { PageView } from '@/components/pm/pages/PageView';
import { StatusReportsView } from '@/components/pm/status/reports/StatusReportsView';
import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import { ProjectsList } from '@/components/pm/work-items/ProjectsList';
import { WorkItemDetail } from '@/components/pm/work-items/WorkItemDetail';
import { WorkItemsView } from '@/components/pm/work-items/WorkItemsView';
import { getPermissionsForRole } from '@/lib/permissions';
import { pmGuestAccessTo } from '@/lib/modules/pm/contract/guest-routes';
import type { ChecklistRecordData } from '@/lib/pm/checklists/record-types';
import type { PreferencesData } from '@/lib/modules/pm/notification-preferences';
import type { PageDetail } from '@/lib/pm/pages/types';
import type { IsoWeekday } from '@/app-layer/domain/pm/schedule/calendar';
import { encodeTimeline } from '@/lib/pm/work-items/timeline-wire';
import type { WorkItemAffordances, WorkItemDetailData, WorkItemViewConfig } from '@/lib/pm/work-items/types';
import { TenantProvider } from '@/lib/tenant-context-provider';
import { TooltipProvider } from '@inflect/ui/components/ui/tooltip';

const NOTHING: WorkItemAffordances = { create: false, edit: false, assign: false, comment: false, delete: false, manageCustomFields: false, files: true };
const COMMENT: WorkItemAffordances = { ...NOTHING, comment: true };
const CONTRIBUTE: WorkItemAffordances = { ...COMMENT, create: true, edit: true, assign: true };

const BRIDGE = { id: 'p-1', teamId: 't-1', name: 'Bridge', keyPrefix: 'BRG', archived: false };
const QUAY = { id: 'p-2', teamId: 't-1', name: 'Quay', keyPrefix: 'QUY', archived: false };
const config = (bridge: WorkItemAffordances, quay: WorkItemAffordances = NOTHING): WorkItemViewConfig => ({
    projects: [{ ...BRIDGE, offers: bridge }, { ...QUAY, offers: quay }],
    teams: [{ id: 't-1', name: 'Site', estimateUnit: 'POINTS' }],
    states: [
        { id: 's-1', teamId: 't-1', name: 'Todo', category: 'UNSTARTED', isDefault: true },
        { id: 's-2', teamId: 't-1', name: 'Doing', category: 'STARTED', isDefault: true },
    ],
    types: [{ id: 'ty-1', name: 'Task', icon: null, color: null }],
    labels: [{ id: 'l-1', teamId: null, name: 'Steel', color: '#336699' }],
    customFields: [],
    cycles: [],
    milestones: [{ id: 'm-1', projectId: 'p-1', name: 'Opens', dueDate: '2027-03-01', sortKey: 'a0' }],
    fieldSetEntries: [],
} as unknown as WorkItemViewConfig);
const text = (s: string) => ({ type: 'doc' as const, content: [{ type: 'paragraph' as const, content: [{ type: 'text' as const, text: s }] }] });
const item = (id: string, project: typeof BRIDGE, more: Partial<WorkItemDetailData> = {}): WorkItemDetailData => ({
    id, key: `${project.keyPrefix}-1`, number: 1, title: 'Pour the deck', projectId: project.id, teamId: 't-1', typeId: 'ty-1', stateId: 's-2', stateCategory: 'STARTED', priority: 'HIGH', assigneeId: 'u-ana', createdByUserId: 'u-ana', parentId: null,
    cycleId: null, milestoneId: 'm-1', sortKey: 'a0', startDate: null, dueDate: '2027-02-01', version: 4, labelIds: ['l-1'], createdAt: '2026-12-18T10:00:00.000Z', updatedAt: '2026-12-18T10:00:00.000Z', description: text('In two parts.'),
    project: { id: project.id, keyPrefix: project.keyPrefix, name: project.name, archivedAt: null }, state: { id: 's-2', name: 'Doing', category: 'STARTED' }, type: { id: 'ty-1', name: 'Task' }, parent: null, labels: [], counts: { subItems: 0, comments: 1, watchers: 1 }, customFields: {},
    ...more,
} as WorkItemDetailData);
const comment = (may: boolean) => ({ id: 'c-1', authorUserId: 'u-guest', body: text('Ready on Monday'), mentions: [], editedAt: null, createdAt: '2026-12-18T11:00:00.000Z', attachments: [], affordances: { edit: may, delete: may, markAnswer: false } });
const PAGE: PageDetail = {
    page: { id: 'pg-1', projectId: 'p-1', parentId: null, title: 'Site log', kind: 'TEXT', canvasKind: null, version: 1, createdByUserId: 'u-ana', createdAt: '2026-12-18T10:00:00.000Z', updatedAt: '2026-12-18T10:00:00.000Z', contentUpdatedAt: '2026-12-18T10:00:00.000Z' } as PageDetail['page'],
    scope: { kind: 'project', projectId: 'p-1', name: 'Bridge', keyPrefix: 'BRG', archived: false, isPrivate: false } as PageDetail['scope'],
    ancestors: [], level: 1, subpageFits: true, children: { pages: [], nextCursor: null } as unknown as PageDetail['children'], affordances: { view: true, create: false, edit: false, delete: false }, files: true,
};
const MILESTONE = { id: 'm-1', projectId: 'p-1', name: 'Opens', dueDate: '2027-03-01', sortKey: 'a0', progress: { scope: 4, started: 1, done: 1 }, late: true };
const RECORD = {
    id: 'rec-1', projectId: 'p-1', checklistId: 'cl-1', checklistName: 'Handover', versionNumber: 2, name: 'Deck', status: 'COMPLETED', workItemId: null, startedByUserId: 'u-ana', startedAt: '2027-01-13T10:00:00.000Z', completedAt: '2027-01-13T12:00:00.000Z', cancelledAt: null,
    counts: { checks: 0, recorded: 0, passed: 0, failed: 0, notApplicable: 0 }, project: { id: 'p-1', name: 'Bridge', keyPrefix: 'BRG', archived: false }, recipientListId: null, workItem: null, completedByUserId: 'u-ana', cancelledByUserId: null, cancelReason: null, contentHash: 'c'.repeat(64),
    supersedesChecklistRecordId: null, version: 1, newerVersionNumber: null, sections: [], removed: [], missing: [], people: { 'u-ana': 'Ana' }, pdf: null, viewer: { record: false, openWorkItem: false, edit: false, manage: false, complete: false, signs: [] },
} as unknown as ChecklistRecordData;
const SUMMARY = { id: 'rec-1', projectId: 'p-1', checklistId: 'cl-1', checklistName: 'Handover', name: 'Deck', status: 'COMPLETED', counts: RECORD.counts, startedByName: 'Ana', startedAt: '2027-01-13T10:00:00.000Z' };
const REPORT = { id: 'r-1', definitionId: 'd-1', name: 'Weekly', period: { from: '2031-03-10', to: '2031-03-16' }, revision: 1, state: 'FILED', createdAt: '2031-03-17T09:00:00.000Z', filedAt: '2031-03-17T10:00:00.000Z', by: 'Ana', startedByItself: false };

const PREFERENCES = { rows: [{ type: 'PM_WORK_ITEM_ASSIGNED', inApp: true, email: 'IMMEDIATE', isDefault: true, effectiveInApp: true, effectiveEmail: 'IMMEDIATE', inAppCap: null, emailCap: null, emailChoices: ['OFF', 'IMMEDIATE'] }] } as unknown as PreferencesData;
/** The calendar opens at the month of the reader's own clock. */
const TODAY = new Date().toISOString().slice(0, 10);
const CARD = { id: 'w-1', key: 'BRG-1', title: 'Pour the deck', projectId: 'p-1', teamId: 't-1', typeId: 'ty-1', stateCategory: 'STARTED' as const, assigneeId: 'u-ana', parentId: null, milestoneId: 'm-1', startDate: null, dueDate: TODAY, version: 4 };
const WEEK = { id: 'cal', teamId: null, timeZone: 'Europe/Sofia', workingWeekdays: [1, 2, 3, 4, 5] as IsoWeekday[], holidays: [] };

/** What the server answers, by the path below `/pm/`; what is not here is an empty answer. */
const answersOf = (may: boolean): Record<string, unknown> => ({
    'inbox/unread-count': { count: 120 },
    members: [{ id: 'u-ana', name: 'Ana', email: '', image: null }, { id: 'u-guest', name: 'Gita', email: '', image: null }],
    'work-items': { items: [item('w-1', BRIDGE)], pageInfo: { hasNextPage: false } },
    'work-items/w-1': item('w-1', BRIDGE),
    'work-items/w-2': item('w-2', QUAY),
    ...Object.fromEntries(['w-1', 'w-2'].flatMap((id) => [
        [`work-items/${id}/comments`, { items: [comment(may)], pageInfo: { hasNextPage: false } }],
        [`work-items/${id}/activity`, { items: [], pageInfo: { hasNextPage: false } }],
        [`work-items/${id}/ancestry`, { goals: [], initiative: null, parents: [], directGoals: [], hiddenLevels: 0 }],
        [`work-items/${id}/sub-items`, { items: [], pageInfo: { hasNextPage: false } }],
        [`work-items/${id}/links`, []],
        [`work-items/${id}/relations`, { outgoing: [], incoming: [] }],
        [`work-items/${id}/pages`, { pages: [], hidden: 0 }],
        [`work-items/${id}/attachments`, { attachments: [], viewer: { attach: may, attachToComment: true } }],
        [`work-items/${id}/checklist-records`, { records: [], hidden: 0, openedFrom: null, viewer: { start: false } }],
    ])),
    'work-items/calendar': { from: TODAY, to: TODAY, asOf: TODAY, items: [{ ...CARD, cycleId: null }], noDueDate: 0, cycles: [], milestones: [], projects: [{ id: 'p-1', name: 'Bridge', keyPrefix: 'BRG', dueDate: null, archived: false }], calendar: WEEK, omitted: [], truncated: [] },
    'work-items/timeline': encodeTimeline({ asOf: TODAY, rows: [{ ...CARD, sortKey: 'a0', actualStart: null, actualFinish: null, calendarId: 'cal', context: false }], edges: [], calendars: [WEEK], milestones: [], projects: [{ id: 'p-1', name: 'Bridge', keyPrefix: 'BRG', dueDate: null, archived: false }], hiddenDependencies: 0, omittedContextRows: 0 }),
    'projects/p-1/type-fields': [],
    'projects/p-2/type-fields': [],
    pages: { pages: [], nextCursor: null },
    'notification-preferences': PREFERENCES,
    'projects/p-1/custom-fields': [],
    'projects/p-2/custom-fields': [],
    'projects/p-1/milestones': [MILESTONE],
    'projects/p-1/status-reports': { reports: [REPORT], timeZone: 'Europe/Sofia', nextCursor: null },
    'pages/pg-1': PAGE,
    'pages/pg-1/content': { content: null, contentUpdatedAt: null },
    'pages/pg-1/comments': { comments: [], viewer: { comment: may } },
    'pages/pg-1/attachments': { attachments: [], embedded: [], viewer: { attach: false } },
    'checklist-records': { records: [SUMMARY], nextCursor: null },
    'checklist-records/rec-1': RECORD,
    inbox: { items: [], pageInfo: { hasNextPage: false }, unreadCount: 0 },
});

/** Requests that are not on the list: the edge refuses them, and a page that sends one is at fault. */
let refused: string[] = [];
let asked: string[] = [];
/** Reads that are on the list and that this suite has no answer for: a fixture is missing. */
let unanswered: string[] = [];
function installFetch(may: boolean): void {
    refused = [];
    asked = [];
    unanswered = [];
    const answers = answersOf(may);
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).replace(/^https?:\/\/[^/]+/, '').split('?')[0]!;
        const method = init?.method ?? 'GET';
        asked.push(`${method} ${path}`);
        const listed = pmGuestAccessTo(path.replace(/^\/api\/t\/acme/, '/api/t/[slug]'), method) !== null;
        if (!listed) refused.push(`${method} ${path}`);
        if (listed && !(path.replace('/api/t/acme/pm/', '') in answers)) unanswered.push(path);
        const body = listed ? (answers[path.replace('/api/t/acme/pm/', '')] ?? {}) : { error: { code: 'FORBIDDEN', message: 'Not on the list' } };
        const said = JSON.stringify(body);
        return { ok: listed, status: listed ? 200 : 403, url: path, headers: new Headers({ 'content-type': 'application/json' }), json: async () => JSON.parse(said), text: async () => said } as Response;
    }) as unknown as typeof fetch;
}

function show(ui: React.ReactElement, over: { others?: boolean; menu?: boolean } = {}) {
    return render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
            <TenantProvider
                value={{
                    userId: 'u-guest', tenantId: 't-1', tenantSlug: 'acme', tenantName: 'Acme Works', role: 'READER', membershipRole: 'PROJECT_GUEST',
                    permissions: { canRead: false, canWrite: false, canAdmin: false, canAudit: false, canExport: false },
                    appPermissions: getPermissionsForRole('PROJECT_GUEST'), modules: { processCanvas: false, pm: true },
                }}
            >
                <TooltipProvider>
                    <GuestFrame otherWorkspaces={over.others ?? false} menu={over.menu}>
                        {ui}
                    </GuestFrame>
                </TooltipProvider>
            </TenantProvider>
        </SWRConfig>,
    );
}
const settled = () => act(async () => new Promise((done) => setTimeout(done, 60)));
/** Every address the page offers that a guest may not open. */
const closedLinks = () => [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')!).filter((href) => !guestMayOpen(href));
/** The product's tables leave the head of the chevron's column empty (the neighbours' suites say the same). */
const accessible = async (container: Element) => expect(await axe(container, { rules: { 'empty-table-header': { enabled: false } } })).toHaveNoViolations();
const buttons = () => screen.getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent ?? '');

beforeAll(() => {
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect();
});
beforeEach(() => {
    mockLocale = 'en';
    mockPath = '/t/acme/pm/projects';
    mockSignOut.mockClear();
    window.localStorage.clear();
});

describe("a guest's frame", () => {
    it('names the workspace and holds what a guest has, and nothing of the product', async () => {
        installFetch(false);
        const { container } = show(<p>Here</p>);
        await settled();
        expect(screen.getByText('Acme Works')).toBeInTheDocument();
        expect(screen.getByText('You are a guest here')).toBeInTheDocument();
        const menu = within(screen.getByRole('navigation', { name: 'What is open to you' })).getAllByRole('link');
        expect(menu.map((a) => [a.textContent, a.getAttribute('href'), a.getAttribute('aria-current')])).toEqual([
            ['Projects', '/t/acme/pm/projects', 'page'],
            ['Work items', '/t/acme/pm/work-items', null],
            ['Inbox99+ unread notifications', '/t/acme/pm/inbox', null],
        ]);
        expect(screen.getByRole('main')).toHaveTextContent('Here');
        expect(screen.queryByRole('link', { name: 'Your workspaces' })).toBeNull();
        expect(screen.getByRole('link', { name: 'Account' })).toHaveAttribute('href', '/account/profile');
        await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
        expect(mockSignOut).toHaveBeenCalledWith({ callbackUrl: '/login' });
        expect([refused, closedLinks(), unanswered]).toEqual([[], [], []]);
        await accessible(container);
    });

    it('while a code is owed it has no menu, and for somebody with other workspaces a way to them', async () => {
        installFetch(false);
        show(<p>Code</p>, { menu: false, others: true });
        await settled();
        expect(screen.queryByRole('navigation', { name: 'What is open to you' })).toBeNull();
        expect(screen.getByRole('link', { name: 'Your workspaces' })).toHaveAttribute('href', '/tenants');
        expect(asked).toEqual([]);
    });

    it('marks the page inside it, and reads in Bulgarian', async () => {
        mockLocale = 'bg';
        mockPath = '/t/acme/pm/work-items/BRG-1';
        installFetch(false);
        const { container } = show(<p>Тук</p>);
        await settled();
        expect(screen.getByRole('link', { name: 'Работни елементи' })).toHaveAttribute('aria-current', 'page');
        expect(screen.getByText('Вие сте гост тук')).toBeInTheDocument();
        expect(container.textContent).not.toMatch(/guestArea|[A-Za-z]{4,}\.[A-Za-z]/);
        await accessible(container);
    });
});

describe('a page as a guest has it', () => {
    /** Each page the list opens, as the server's answers for a guest make it. */
    const PAGES: Record<string, (offers: WorkItemAffordances) => React.ReactElement> = {
        projects: () => <ProjectsList title="Projects" projects={[BRIDGE, QUAY]} teams={[{ id: 't-1', name: 'Site' }]} />,
        'a project': (offers) => (
            <WorkConfigProvider config={config(offers)} affordances={offers}>
                <WorkItemsView scope={{ projectId: 'p-1', teamId: 't-1' }} title="Bridge" viewKey="project:p-1" savedViews={null} back={{ smart: true }} />
            </WorkConfigProvider>
        ),
        'the work items': (offers) => (
            <WorkConfigProvider config={config(offers)} affordances={NOTHING}>
                <WorkItemsView scope={{}} title="Work items" viewKey="workspace" savedViews={null} />
            </WorkConfigProvider>
        ),
        'a work item': (offers) => (
            <WorkConfigProvider config={config(offers)} affordances={NOTHING}>
                <WorkItemDetail workItemId="w-1" variant="page" back={{ smart: true }} />
            </WorkConfigProvider>
        ),
        milestones: () => <MilestonesView project={{ ...BRIDGE, isPrivate: false }} initialMilestones={[MILESTONE] as never} affordances={{ manageMilestones: false, planItems: false }} back={{ smart: true }} />,
        'a milestone': (offers) => (
            <WorkConfigProvider config={config(offers)} affordances={offers}>
                <MilestoneView project={BRIDGE} initialMilestone={MILESTONE as never} affordances={{ manageMilestones: false, planItems: false }} savedViews={null} back={{ smart: true }} />
            </WorkConfigProvider>
        ),
        "the project's pages": () => <PageTreeView scope={PAGE.scope} initialChildren={PAGE.children} affordances={PAGE.affordances} trees={[]} back={{ smart: true }} />,
        'a page': () => <PageView initialDetail={PAGE} trees={[]} back={{ smart: true }} />,
        'checklist records': () => <ChecklistRecordsList title="Records" description="Carried out" tabsBase="/pm/projects/BRG/checklists" projectId="p-1" projects={[BRIDGE]} canStart={false} back={{ smart: true }} />,
        'a checklist record': () => <ChecklistRecordView initial={RECORD} hasWorkConfig={false} back={{ smart: true }} />,
        'status reports': () => <StatusReportsView project={{ id: 'p-1', key: 'BRG', name: 'Bridge', archived: false } as never} viewerId="u-guest" canWrite={false} back={{ smart: true }} />,
        inbox: () => <InboxView title="Inbox" initialType={null} />,
        'notification preferences': () => <NotificationPreferencesView initial={PREFERENCES} back={{ smart: true }} />,
    };
    const LEVELS = { READ: NOTHING, CONTRIBUTE } as const;

    it.each(Object.keys(PAGES).flatMap((name) => (['READ', 'CONTRIBUTE'] as const).map((level) => [name, level] as const)))('%s, to a guest who may %s: asks for and leads to what is on the list alone', async (name, level) => {
        installFetch(level === 'CONTRIBUTE');
        const { container } = show(PAGES[name]!(LEVELS[level]));
        await settled();
        await waitFor(() => expect(screen.getAllByRole('heading').length).toBeGreaterThan(0));
        expect([refused, closedLinks(), unanswered]).toEqual([[], [], []]);
        await accessible(container);
        // Every tab of an item, each with reads of its own.
        for (const tab of screen.queryAllByRole('tab')) await userEvent.click(tab);
        await settled();
        expect([refused, closedLinks(), unanswered]).toEqual([[], [], []]);
    });

    // Whoever opens one from an email has no page behind them: `sessionStorage` is empty.
    it.each([
        ['a project', 'projects/BRG', 'Projects', '/t/acme/pm/projects', 'Projects'],
        ['a work item', 'work-items/BRG-1', 'Work items', '/t/acme/pm/work-items', 'Work items'],
        ['milestones', 'projects/BRG/milestones', 'Project', '/t/acme/pm/projects/BRG', 'Projects'],
        ['a milestone', 'projects/BRG/milestones/m-1', 'Milestones', '/t/acme/pm/projects/BRG/milestones', 'Projects'],
        ["the project's pages", 'projects/BRG/pages', 'Project', '/t/acme/pm/projects/BRG', 'Projects'],
        ['a page', 'pages/pg-1', 'Bridge pages', '/t/acme/pm/projects/BRG/pages', 'Projects'],
        ['checklist records', 'projects/BRG/checklists/records', 'Project', '/t/acme/pm/projects/BRG', 'Projects'],
        ['a checklist record', 'checklists/records/rec-1', 'Checklist records of Bridge', '/t/acme/pm/projects/BRG/checklists/records', 'Projects'],
        ['status reports', 'projects/BRG/status/reports', 'Project', '/t/acme/pm/projects/BRG', 'Projects'],
        ['notification preferences', 'inbox/notification-preferences', 'Inbox', '/t/acme/pm/inbox', 'Inbox'],
    ])('%s, opened directly, has a way up that is open to them and a tab that says where it is', async (name, address, up, href, tab) => {
        mockPath = `/t/acme/pm/${address}`;
        installFetch(false);
        show(PAGES[name]!(NOTHING));
        await settled();
        const back = screen.getByTestId('page-header-back');
        expect([back.textContent, back.getAttribute('href')]).toEqual([`Back to ${up}`, href]);
        const active = within(screen.getByRole('navigation', { name: 'What is open to you' })).getAllByRole('link').filter((a) => a.hasAttribute('aria-current'));
        expect(active.map((a) => a.textContent!.replace(/99\+.*/, ''))).toEqual([tab]);
    });

    it.each(['board', 'timeline', 'calendar'])('the work items as a %s are read and moved by nobody there', async (layout) => {
        window.localStorage.setItem('inflect:pm:work-items:layout:project:p-1', JSON.stringify(layout));
        window.localStorage.setItem('inflect:pm:work-items:timeline-mode', JSON.stringify('table'));
        installFetch(true);
        show(PAGES['a project']!(CONTRIBUTE));
        await settled();
        expect([refused, closedLinks(), unanswered]).toEqual([[], [], []]);
        expect(document.body.textContent).toContain('Pour the deck');
        expect(document.querySelectorAll('[draggable="true"], [data-movable]').length).toBe(0);
        expect(buttons().filter((b) => /^(move|change dates|shift|add a dependency|auto-schedule|link)/i.test(b))).toEqual([]);
    });

    it("an item offers what the level gives in its own project, opened from a list of several", async () => {
        const open = async (id: string) => {
            installFetch(id === 'w-1');
            const shown = show(
                <WorkConfigProvider config={config(CONTRIBUTE, NOTHING)} affordances={NOTHING}>
                    <WorkItemDetail workItemId={id} variant="sheet" />
                </WorkConfigProvider>,
            );
            await settled();
            const offered = { title: screen.queryByRole('textbox', { name: 'Title' }) !== null, describe: buttons().includes('Edit description'), state: !(document.getElementById(`pm-state-${id}`) as HTMLButtonElement).disabled, labels: !(document.getElementById(`pm-labels-${id}`) as HTMLButtonElement).disabled };
            shown.unmount();
            return offered;
        };
        // Labels are changed through a route no guest has, at any level.
        expect(await open('w-1')).toEqual({ title: true, describe: true, state: true, labels: false });
        expect(await open('w-2')).toEqual({ title: false, describe: false, state: false, labels: false });
    });

    it('nothing of the agent, the reviews, the watchers, the repeating or who may see it stands on an item', async () => {
        installFetch(true);
        const { container } = show(PAGES['a work item']!(CONTRIBUTE));
        await settled();
        for (const words of ['Repeats', 'Watchers', 'Who can see this', 'Delegate', 'Hand over', 'Review steps']) expect(container.textContent).not.toContain(words);
        expect(buttons().join('|')).not.toMatch(/watch|review|delete/i);
    });

    it('whoever only comments is offered a comment, and no file with it', async () => {
        for (const [offers, files] of [[COMMENT, false], [CONTRIBUTE, true]] as const) {
            installFetch(true);
            const shown = show(
                <WorkConfigProvider config={config(offers)} affordances={offers}>
                    <WorkItemDetail workItemId="w-1" variant="sheet" />
                </WorkConfigProvider>,
            );
            await settled();
            await userEvent.click(screen.getByRole('radio', { name: 'Comments' }));
            await userEvent.click(document.getElementById('comment-open-w-1')!);
            if (files) await screen.findByRole('button', { name: 'Attach files' });
            await settled();
            expect(screen.queryByRole('button', { name: 'Attach files' }) !== null).toBe(files);
            shown.unmount();
        }
    });

    it('says that no project is open, that no report was filed, and offers no digest', async () => {
        installFetch(false);
        const none = show(<ProjectsList title="Projects" projects={[]} teams={[]} />);
        await settled();
        expect(screen.getByText('No project is open to you here at the moment. Ask whoever invited you.')).toBeInTheDocument();
        none.unmount();
        const preferences = show(PAGES['notification preferences']!(NOTHING));
        await settled();
        expect(preferences.container.textContent).not.toMatch(/digest|review/i);
        preferences.unmount();
        const inbox = show(PAGES.inbox!(NOTHING));
        await settled();
        await userEvent.click(document.getElementById('pm-inbox-kind')!);
        expect((await screen.findAllByRole('option')).map((o) => o.textContent).join('|')).not.toMatch(/timesheet|automation|import/i);
        inbox.unmount();
    });
});
