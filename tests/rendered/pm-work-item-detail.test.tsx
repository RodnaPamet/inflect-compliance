/**
 * The PM module's work-item detail (Islestone module A3b), rendered as the
 * sheet the list opens.
 *
 *   1. It shows the item's key, state and title, and its properties.
 *   2. A title edit is a PATCH that names the version read (`If-Match`).
 *   3. What a reader may do with a comment is the server's answer on the
 *      comment: Edit and Delete only where it says so.
 *   4. A reader without the edit key gets disabled pickers and no title
 *      editor; one without the delete key gets no Delete.
 *   5. The item's project's live custom fields show with their values, and a
 *      change is a PUT of the one value naming the version read (A5c).
 *   6. While a review round is open the item waits on its reviewers (A13d).
 *   7. A linked page shows its title and leads to it, or that the reader may
 *      not see it, never its id; the pages that name the item are listed (A26c).
 *   8. "Here now" is told what the person is doing here, the description before a
 *      comment, and never what they wrote (A28c).
 *   9. In the Activity, what an automation rule did names the rule, a link only
 *      for a reader of rules (A35e).
 *  10. A comment that asked an agent and the agent's session lead to each other,
 *      with the focus (6.3d).
 *  11. What an import's source recorded is asked for only where the item says an
 *      import brought it (#6904; the list itself is `pm-import.test.tsx`).
 *  12. What is near in meaning is in the Links tab where the deployment opened
 *      that search (6.5c; the list itself is `pm-related.test.tsx`).
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Editor } from '@tiptap/react';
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
    usePathname: () => '/t/acme/pm/work-items/WEB-1',
    useSearchParams: () => new URLSearchParams(mockSearch),
}));


const mockReads: Record<string, unknown> = {};
const mockAsked = new Set<string>();
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string | null) => {
        if (path) mockAsked.add(path);
        return { data: path ? mockReads[path] : undefined, error: undefined, isLoading: false, mutate: jest.fn() };
    },
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme', userId: 'u-ana' }),
    useCurrentUserId: () => 'u-ana',
    usePermissions: () => jest.requireActual('@/lib/permissions').getPermissionsForRole('EDITOR'),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));
jest.mock('@/lib/nav/use-guarded-push', () => ({ useGuardedPush: () => jest.fn() }));

const mockApiGet = jest.fn();
jest.mock('@/lib/api-client', () => ({
    ...jest.requireActual('@/lib/api-client'),
    apiGet: (...args: unknown[]) => mockApiGet(...args),
}));

// The description's editor (A12d2), its chunk loaded at once.
jest.mock('next/dynamic', () => (load: () => Promise<React.ComponentType>) => {
    const Lazy = React.lazy(async () => ({ default: await load() }));
    return function Dynamic(props: Record<string, unknown>) {
        return (
            <React.Suspense fallback={null}>
                <Lazy {...props} />
            </React.Suspense>
        );
    };
});

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

// Who else has the item open is `pm-here-now.test.tsx`; here, what the detail says this person is doing (A28c).
jest.mock('@/components/pm/presence/lazy-here-now', () => ({
    LazyItemHereNow: ({ workItemId, doing }: { workItemId: string; doing: string }) => <span data-testid="here-now">{`${workItemId} ${doing}`}</span>,
}));

import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import { WorkItemDetail } from '@/components/pm/work-items/WorkItemDetail';
import type { WorkItemAffordances, WorkItemDetailData, WorkItemViewConfig } from '@/lib/pm/work-items/types';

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
const READER: WorkItemAffordances = { create: false, edit: false, assign: false, comment: false, delete: false, manageCustomFields: false };

const ITEM: WorkItemDetailData = {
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
    dueDate: null,
    version: 4,
    labelIds: [],
    createdAt: '2026-12-18T10:00:00.000Z',
    updatedAt: '2026-12-18T10:00:00.000Z',
    description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'The links are broken.' }] }] },
    project: { id: 'p-web', keyPrefix: 'WEB', name: 'Website', archivedAt: null },
    state: { id: 's-doing', name: 'In progress', category: 'STARTED' },
    type: { id: 'ty-task', name: 'Task' },
    parent: null,
    labels: [],
    counts: { subItems: 0, comments: 2, watchers: 1 },
    customFields: { 'f-customer': 'Acme' },
};

const FIELDS = [
    { id: 'f-customer', projectId: 'p-web', name: 'Customer', type: 'TEXT', sortKey: 'a0', archived: false, options: [] },
    { id: 'f-old', projectId: 'p-web', name: 'Old field', type: 'TEXT', sortKey: 'a1', archived: true, options: [] },
];

function renderSheet(affordances: WorkItemAffordances = ALL, config: WorkItemViewConfig = CONFIG, over: Partial<WorkItemDetailData> = {}) {
    mockReads['/pm/work-items/w-1'] = { ...ITEM, ...over };
    mockReads['/pm/projects/p-web/custom-fields'] = FIELDS;
    mockReads['/pm/members'] = [
        { id: 'u-ana', name: 'Ana Petrova', email: 'ana@example.test', image: null },
        { id: 'u-bob', name: 'Bob Stone', email: 'bob@example.test', image: null },
    ];
    mockReads['/pm/work-items/w-1/watchers'] = [{ userId: 'u-ana', createdAt: '2026-12-18T10:00:00.000Z' }];
    mockReads['/pm/work-items/w-1/comments'] = {
        items: [
            { id: 'c-mine', workItemId: 'w-1', authorUserId: 'u-ana', body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Mine' }] }] }, editedAt: null, createdAt: '2026-12-18T11:00:00.000Z', affordances: { edit: true, delete: true } },
            { id: 'c-theirs', workItemId: 'w-1', authorUserId: 'u-bob', body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Theirs' }] }] }, editedAt: null, createdAt: '2026-12-18T10:30:00.000Z', affordances: { edit: false, delete: false } },
        ],
        pageInfo: { hasNextPage: false },
    };
    return render(sheet(affordances, config));
}

const cacheOf = () => new Map();
const sheet = (affordances: WorkItemAffordances = ALL, config: WorkItemViewConfig = CONFIG) => (
    <SWRConfig value={{ provider: cacheOf, dedupingInterval: 0 }}>
        <WorkConfigProvider config={config} affordances={affordances}>
            <WorkItemDetail workItemId="w-1" variant="sheet" />
        </WorkConfigProvider>
    </SWRConfig>
);

// jsdom lays nothing out, so a Range has no boxes; the editor asks for them to scroll to the caret.
beforeAll(() => {
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect();
});

const fetchMock = jest.fn();
beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(() => {
    delete mockReads['/pm/work-items/w-1/delegate'];
});

describe('the PM work-item detail', () => {
    it('shows the key, state, title, description and properties', () => {
        renderSheet();
        const body = within(screen.getByTestId('pm-work-item-sheet-body'));
        expect(body.getByText('WEB-1')).toBeInTheDocument();
        expect(body.getAllByText('In progress').length).toBeGreaterThan(0);
        expect(body.getByRole('heading', { name: 'Fix the footer' })).toBeInTheDocument();
        expect(body.getByText('The links are broken.')).toBeInTheDocument();
        expect(body.getByRole('group', { name: 'Properties' })).toBeInTheDocument();
    });

    it('adds a watcher from a button that says so, offering only people who do not watch yet', async () => {
        renderSheet();
        const watchers = within(screen.getByRole('region', { name: 'Watchers' }));
        expect(watchers.queryByRole('combobox', { name: 'Unassigned' })).toBeNull();
        await userEvent.setup().click(watchers.getByRole('combobox', { name: 'Add a watcher' }));
        const offered = (await screen.findAllByRole('option')).map((o) => o.textContent);
        expect(offered.join()).toContain('Bob Stone');
        expect(offered.join()).not.toMatch(/Ana Petrova|Unassigned/);
    });

    it('names an assignee who has no seat, says so in the picker, and offers them to nothing else (8.1d)', async () => {
        const late = { id: 'u-late', name: 'Late Ivanov', email: 'late@example.test', image: null, away: 'NO_SEAT' };
        const view = renderSheet(ALL, CONFIG, { assigneeId: 'u-late' });
        mockReads['/pm/members'] = [...(mockReads['/pm/members'] as unknown[]), late];
        view.rerender(sheet());
        const user = userEvent.setup();
        const assignee = screen.getByRole('combobox', { name: 'Assignee' });
        expect(assignee).toHaveTextContent('Late Ivanov');
        await user.click(assignee);
        expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toContain('Late Ivanov (no seat)');
        await user.keyboard('{Escape}');
        await user.click(within(screen.getByRole('region', { name: 'Watchers' })).getByRole('combobox', { name: 'Add a watcher' }));
        expect((await screen.findAllByRole('option')).map((o) => o.textContent).join()).not.toContain('Late');
    });

    it('says that its project is private, who can see it, and offers those people alone (8.4d)', async () => {
        const open = renderSheet();
        const link = () => screen.getByRole('link', { name: 'Who can see this' });
        expect(link()).toHaveAttribute('href', '/t/acme/pm/projects/WEB/people');
        expect(screen.queryByTestId('pm-private-mark')).toBeNull();
        open.unmount();

        const closed = { ...CONFIG, projects: CONFIG.projects.map((p) => ({ ...p, isPrivate: true as const })) };
        // Who sees this one project; the workspace's list, which the page holds for names, has Bob in it too.
        mockReads['/pm/members?projectId=p-web'] = [{ id: 'u-ana', name: 'Ana Petrova', email: 'ana@example.test', image: null }, { id: 'u-vera', name: 'Vera Lind', email: 'vera@example.test', image: null }];
        renderSheet(ALL, closed);
        expect(screen.getAllByTestId('pm-private-mark')[0]).toHaveTextContent('Private');
        expect(link()).toBeInTheDocument();
        await userEvent.setup().click(within(screen.getByRole('region', { name: 'Watchers' })).getByRole('combobox', { name: 'Add a watcher' }));
        expect((await screen.findAllByRole('option')).map((o) => o.textContent).join()).toBe('Vera Lind');
        delete mockReads['/pm/members?projectId=p-web'];
    });

    it('saves a title edit naming the version read', async () => {
        renderSheet();
        fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify({ ...ITEM, title: 'Fix the footer links', version: 5 }) });
        const input = document.getElementById('pm-title-w-1') as HTMLInputElement;
        fireEvent.change(input, { target: { value: 'Fix the footer links' } });
        await act(async () => {
            fireEvent.blur(input);
        });
        const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
        expect(url).toBe('/api/t/acme/pm/work-items/w-1');
        expect(init.method).toBe('PATCH');
        expect((init.headers as Record<string, string>)['If-Match']).toBe('"4"');
        expect(JSON.parse(init.body as string)).toEqual({ title: 'Fix the footer links' });
    });

    it('keeps a title being typed when a live re-read brings somebody else\'s, and saves it against the version it began from (A28b)', async () => {
        const view = renderSheet();
        const input = () => document.getElementById('pm-title-w-1') as HTMLInputElement;
        fireEvent.change(input(), { target: { value: 'Fix the footer links' } });
        mockReads['/pm/work-items/w-1'] = { ...ITEM, title: 'Fix the page footer', version: 5 };
        view.rerender(sheet());
        expect(input().value).toBe('Fix the footer links');
        fetchMock.mockResolvedValue({ ok: false, status: 409, text: async () => JSON.stringify({ error: { code: 'VERSION_CONFLICT', message: 'x' } }) });
        await act(async () => void fireEvent.blur(input()));
        const [, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
        expect((init.headers as Record<string, string>)['If-Match']).toBe('"4"');
    });

    it.each([
        ['nobody else changed the item', {}, '"4"'],
        ['someone changed its title meanwhile', { version: 5, title: 'Fix the page footer' }, '"5"'],
        ['someone wrote another description meanwhile, which the server then refuses', { version: 5, description: { type: 'doc', content: [] } }, '"4"'],
    ] as Array<[string, Partial<WorkItemDetailData>, string]>)('saves the description as a document: %s (A12d)', async (_when, meanwhile, version) => {
        renderSheet();
        await act(async () => void fireEvent.click(document.getElementById('pm-edit-description-w-1')!));
        const box = (await screen.findByRole('textbox', { name: 'Description' })) as HTMLElement & { editor: Editor };
        const save = screen.getByRole('button', { name: 'Save description' });
        expect(save).toBeDisabled();
        mockReads['/pm/work-items/w-1'] = { ...ITEM, ...meanwhile };
        act(() => void box.editor.commands.insertContentAt(box.editor.state.doc.content.size, { type: 'paragraph', content: [{ type: 'personMention', attrs: { id: 'u-bob' } }] }));
        fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify({ ...ITEM, version: 6 }) });
        await act(async () => void fireEvent.click(save));
        const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
        expect([url, init.method]).toEqual(['/api/t/acme/pm/work-items/w-1', 'PATCH']);
        expect((init.headers as Record<string, string>)['If-Match']).toBe(version);
        expect(JSON.parse(init.body as string)).toEqual({
            description: { type: 'doc', content: [...ITEM.description!.content!, { type: 'paragraph', content: [{ type: 'personMention', attrs: { id: 'u-bob' } }] }] },
        });
    });

    it('says to "Here now" when a comment is being written or the description edited, the description when both, and no longer than that (A28c)', async () => {
        renderSheet();
        const doing = () => screen.getByTestId('here-now').textContent;
        const tab = (name: string) => act(async () => void fireEvent.click(screen.getByRole('radio', { name })));
        const write = async () => {
            await act(async () => void fireEvent.click(document.getElementById('comment-open-w-1')!));
            const opened = doing();
            const box = (await screen.findByRole('textbox', { name: 'Write a comment' })) as HTMLElement & { editor: Editor };
            act(() => void box.editor.commands.insertContent('A thought'));
            return [opened, doing()];
        };
        await tab('Comments');
        // Opening the box is not writing yet.
        expect(await write()).toEqual(['w-1 viewing', 'w-1 writingComment']);
        await tab('Overview');
        expect(doing()).toBe('w-1 viewing');
        await act(async () => void fireEvent.click(document.getElementById('pm-edit-description-w-1')!));
        expect(doing()).toBe('w-1 editingDescription');
        await tab('Comments');
        expect(await write()).toEqual(['w-1 editingDescription', 'w-1 editingDescription']);
    });

    it("offers Edit and Delete on a comment only where the server's answer says so", async () => {
        renderSheet();
        await act(async () => {
            fireEvent.click(screen.getByRole('radio', { name: 'Comments' }));
        });
        const items = screen.getByRole('list', { name: 'Comments' }).querySelectorAll('li');
        expect(within(items[0] as HTMLElement).getByText('Mine')).toBeInTheDocument();
        expect(within(items[0] as HTMLElement).getByRole('button', { name: 'Edit' })).toBeInTheDocument();
        expect(within(items[0] as HTMLElement).getByRole('button', { name: 'Delete' })).toBeInTheDocument();
        expect(within(items[1] as HTMLElement).queryByRole('button', { name: 'Edit' })).toBeNull();
        expect(within(items[1] as HTMLElement).queryByRole('button', { name: 'Delete' })).toBeNull();
    });

    it('leads from a comment that asked an agent to its session on the Overview and back, with the focus (6.3d)', async () => {
        const session = (id: string, commentId: string, over: Record<string, unknown> = {}) => ({
            id, agent: { id: 'ag-1', name: 'Helper' }, status: 'ACTIVE', startedByUserId: 'u-ana', createdAt: '2026-12-18T11:00:00.000Z', pickedUpAt: null, lastSignAt: null, endedAt: null, endReason: null, endedByUserId: null,
            entries: [{ id: `e-${id}`, seq: 1, kind: 'PROMPT', authorUserId: 'u-ana', text: `Said in ${commentId}`, proposalId: null, commentId, commentDeleted: false, createdAt: '2026-12-18T11:00:00.000Z' }],
            earlierEntries: 0, runsHere: false, run: null, tokensUsed: null, startRefusal: null, ...over,
        });
        mockReads['/pm/work-items/w-1/delegate'] = {
            delegate: { id: 'ag-1', name: 'Helper', ready: true },
            sessions: [session('se-2', 'c-mine'), session('se-1', 'c-theirs', { status: 'COMPLETE', endReason: 'FINISHED', endedAt: '2026-12-18T10:45:00.000Z' })],
            proposals: [],
            affordances: { delegate: true, steer: true, decide: true },
        };
        renderSheet();
        const [mine, theirs] = (mockReads['/pm/work-items/w-1/comments'] as { items: Array<Record<string, unknown>> }).items;
        mine!.askedAgent = { id: 'ag-1', name: 'Helper', sessionId: 'se-2' };
        theirs!.askedAgent = { id: 'ag-1', name: 'Helper', sessionId: 'se-1' };
        const tab = (name: string) => act(async () => void fireEvent.click(screen.getByRole('radio', { name })));
        const press = (within_: HTMLElement, name: string) => act(async () => void fireEvent.click(within(within_).getByRole('button', { name })));
        const commentOf = (said: string) => screen.getByText(said).closest('li')!;

        await tab('Comments');
        await press(commentOf('Mine'), 'Open the agent session');
        // The one at work is the section itself.
        const panel = await screen.findByRole('region', { name: 'Agent session' });
        await waitFor(() => expect(panel).toHaveFocus());
        expect(screen.getByRole('radio', { name: 'Overview' })).toBeChecked();
        await press(within(panel).getByText('Said in c-mine').closest('li')!, 'Open the comment');
        await waitFor(() => expect(commentOf('Mine')).toHaveFocus());
        // It takes the focus for this once: a click on a comment later moves nothing.
        act(() => commentOf('Mine').blur());
        expect(commentOf('Mine')).not.toHaveAttribute('tabindex');

        // An earlier session is opened to be read.
        await press(commentOf('Theirs'), 'Open the agent session');
        const earlier = (await screen.findByText('Said in c-theirs')).closest('details')!;
        await waitFor(() => expect(earlier.querySelector('summary')).toHaveFocus());
        expect(earlier.open).toBe(true);
        // Another tab opened by hand leads nowhere.
        await tab('Comments');
        expect(document.activeElement?.closest('li')).toBeNull();
    });

    it('names a linked page by its title or as one the reader may not see, never by its id, and lists the pages and canvases that name the item (A26c, A30a)', async () => {
        const link = (id: string, over: Record<string, unknown>) => ({ id, type: 'PAGE', createdByUserId: 'u-ana', createdAt: '2026-12-18T10:00:00.000Z', ...over });
        mockReads['/pm/work-items/w-1/links'] = [link('l-1', { location: 'pg-1', title: 'Roadmap', access: 'read' }), link('l-2', { location: 'pg-hidden', title: null, access: 'none' })];
        mockReads['/pm/work-items/w-1/pages'] = { readsPages: true, pages: [
            { id: 'pg-3', title: 'Release notes', projectId: null, kind: 'TEXT', firstSeenAt: '2026-12-18T10:00:00.000Z' },
            { id: 'cv-1', title: 'Launch map', projectId: null, kind: 'CANVAS', firstSeenAt: '2026-12-19T10:00:00.000Z' },
        ] };
        renderSheet();
        fireEvent.click(screen.getByRole('radio', { name: 'Links' }));
        const links = within(await screen.findByRole('region', { name: 'Links' }));
        expect(links.getByRole('link', { name: 'Roadmap' })).toHaveAttribute('href', '/t/acme/pm/pages/pg-1');
        expect(links.getByText('No access to this page')).toBeInTheDocument();
        expect(links.getByRole('button', { name: 'Remove the link No access to this page' })).toBeInTheDocument();
        expect(screen.getByTestId('pm-work-item-sheet-body')).not.toHaveTextContent('pg-hidden');
        expect(await links.findByRole('combobox', { name: 'Link a page' })).toBeInTheDocument();
        const naming = within(await screen.findByRole('region', { name: 'Mentioned in pages and canvases' }));
        expect(within(naming.getByRole('list', { name: 'Pages' })).getByRole('link', { name: 'Release notes' })).toHaveAttribute('href', '/t/acme/pm/pages/pg-3');
        expect(within(naming.getByRole('list', { name: 'Canvases' })).getByRole('link', { name: 'Launch map' })).toHaveAttribute('href', '/t/acme/pm/pages/cv-1');
    });

    it('shows what is near in meaning in the Links tab only where the deployment opened that search (6.5c)', async () => {
        const near = { type: 'workItem', id: 'w-7', title: 'The footer is off on phones', subtitle: 'WEB-7', href: '/t/acme/pm/work-items/WEB-7', score: 0.02, matchedIn: 'title', snippet: null, foundBy: 'meaning' };
        mockReads['/pm/work-items/w-1/related'] = { hits: [near], meta: { byMeaning: true } };
        const { unmount } = renderSheet({ ...ALL, related: true });
        expect(screen.queryByRole('region', { name: 'Related by meaning' })).toBeNull();
        fireEvent.click(screen.getByRole('radio', { name: 'Links' }));
        const related = within(await screen.findByRole('region', { name: 'Related by meaning' }));
        expect(related.getByRole('link', { name: 'The footer is off on phones' })).toHaveAttribute('href', '/t/acme/pm/work-items/WEB-7');
        unmount();
        renderSheet();
        fireEvent.click(screen.getByRole('radio', { name: 'Links' }));
        await screen.findByRole('region', { name: 'Mentioned in pages and canvases' });
        expect(screen.queryByRole('region', { name: 'Related by meaning' })).toBeNull();
    });

    it('gives a reader no title editor, disabled pickers and no Delete', () => {
        renderSheet(READER);
        expect(document.getElementById('pm-title-w-1')).toBeNull();
        expect(document.getElementById('pm-delete-w-1')).toBeNull();
        expect(document.getElementById('pm-edit-description-w-1')).toBeNull();
        expect((document.getElementById('pm-state-w-1') as HTMLButtonElement | null)?.disabled).toBe(true);
        expect((document.getElementById('pm-waiting-on-w-1') as HTMLButtonElement | null)?.disabled).toBe(true);
    });

    it("shows the project's live fields with their values, and saves a change as one PUT naming the version read", async () => {
        renderSheet();
        const input = document.getElementById('pm-cf-f-customer-w-1') as HTMLInputElement;
        expect(input.value).toBe('Acme');
        expect(document.getElementById('pm-cf-f-old-w-1')).toBeNull();
        fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify({ ...ITEM, customFields: { 'f-customer': 'Globex' }, version: 5 }) });
        fireEvent.change(input, { target: { value: 'Globex' } });
        await act(async () => {
            fireEvent.blur(input);
        });
        const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
        expect(url).toBe('/api/t/acme/pm/work-items/w-1/custom-fields/f-customer');
        expect(init.method).toBe('PUT');
        expect((init.headers as Record<string, string>)['If-Match']).toBe('"4"');
        expect(JSON.parse(init.body as string)).toEqual({ value: 'Globex' });
    });

    it("puts the item in a cycle of its own team, naming the version read, and offers no other team's or completed cycle (A6c)", async () => {
        renderSheet(ALL, {
            ...CONFIG,
            cycles: [
                { id: 'cy-old', teamId: 't-core', number: 2, name: null, startsOn: '2026-11-30', endsOn: '2026-12-13', status: 'completed' },
                { id: 'cy-now', teamId: 't-core', number: 3, name: null, startsOn: '2026-12-14', endsOn: '2026-12-27', status: 'current' },
                { id: 'cy-next', teamId: 't-core', number: 4, name: 'Launch', startsOn: '2026-12-28', endsOn: '2027-01-10', status: 'upcoming' },
                { id: 'cy-ops', teamId: 't-ops', number: 1, name: 'Ops one', startsOn: '2026-12-14', endsOn: '2026-12-27', status: 'current' },
            ],
        });
        fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify({ ...ITEM, cycleId: 'cy-now', version: 5 }) });
        await userEvent.click(screen.getByRole('combobox', { name: 'Cycle' }));
        expect(await screen.findByRole('option', { name: 'Launch' })).toBeInTheDocument();
        expect(screen.queryByRole('option', { name: 'Ops one' })).toBeNull();
        expect(screen.queryByRole('option', { name: 'Cycle 2' })).toBeNull();
        await userEvent.click(screen.getByRole('option', { name: 'Cycle 3 (current)' }));
        await waitFor(() => expect(fetchMock).toHaveBeenCalled());
        const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
        expect(url).toBe('/api/t/acme/pm/work-items/w-1/cycle');
        expect(init.method).toBe('PUT');
        expect((init.headers as Record<string, string>)['If-Match']).toBe('"4"');
        expect(JSON.parse(init.body as string)).toEqual({ cycleId: 'cy-now' });
    });

    it("aims the item at a milestone of its own project, naming the version read, and offers no other project's (A7b)", async () => {
        renderSheet(ALL, {
            ...CONFIG,
            milestones: [
                { id: 'm-beta', projectId: 'p-web', name: 'Beta', dueDate: '2027-01-15' },
                { id: 'm-ga', projectId: 'p-web', name: 'GA', dueDate: null },
                { id: 'm-mob', projectId: 'p-mob', name: 'Mobile launch', dueDate: null },
            ],
        });
        fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify({ ...ITEM, milestoneId: 'm-ga', version: 5 }) });
        await userEvent.click(screen.getByRole('combobox', { name: 'Milestone' }));
        expect(await screen.findByRole('option', { name: 'Beta' })).toBeInTheDocument();
        expect(screen.queryByRole('option', { name: 'Mobile launch' })).toBeNull();
        await userEvent.click(screen.getByRole('option', { name: 'GA' }));
        await waitFor(() => expect(fetchMock).toHaveBeenCalled());
        const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
        expect(url).toBe('/api/t/acme/pm/work-items/w-1/milestone');
        expect(init.method).toBe('PUT');
        expect((init.headers as Record<string, string>)['If-Match']).toBe('"4"');
        expect(JSON.parse(init.body as string)).toEqual({ milestoneId: 'm-ga' });
    });

    it('shows no Milestone row while the project has none', () => {
        renderSheet(ALL);
        expect(screen.queryByRole('combobox', { name: 'Milestone' })).toBeNull();
    });

    it('sets whom an open item waits on, naming the version read (A10a)', async () => {
        renderSheet();
        fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify({ ...ITEM, waitingOnUserId: 'u-bob', version: 5 }) });
        await userEvent.click(document.getElementById('pm-waiting-on-w-1')!);
        await userEvent.click(await screen.findByRole('option', { name: /Bob Stone/ }));
        await waitFor(() => expect(fetchMock).toHaveBeenCalled());
        const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
        expect(url).toBe('/api/t/acme/pm/work-items/w-1/waiting-on');
        expect(init.method).toBe('PUT');
        expect((init.headers as Record<string, string>)['If-Match']).toBe('"4"');
        expect(JSON.parse(init.body as string)).toEqual({ userId: 'u-bob' });
    });

    it('waits on a firm in the same field, offered after the people by its name; a retired one only where it stands (8.4h)', async () => {
        const firms = [{ id: 'f-acme', name: 'Acme' }, { id: 'f-old', name: 'Globex', retired: true as const }];
        const picker = () => document.getElementById('pm-waiting-on-w-1')!;
        const { unmount } = renderSheet(ALL, { ...CONFIG, firms });
        fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify({ ...ITEM, waitingOnFirm: { id: 'f-acme', name: 'Acme' }, version: 5 }) });
        await userEvent.click(picker());
        expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['Nobody', 'Ana Petrova', 'Bob Stone', 'Acme (firm)']);
        await userEvent.click(screen.getByRole('option', { name: 'Acme (firm)' }));
        await waitFor(() => expect(fetchMock).toHaveBeenCalled());
        const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
        expect([url, JSON.parse(init.body as string)]).toEqual(['/api/t/acme/pm/work-items/w-1/waiting-on', { firmId: 'f-acme' }]);
        unmount();
        const retired = renderSheet(ALL, { ...CONFIG, firms }, { waitingOnFirm: { id: 'f-old', name: 'Globex' } });
        expect(picker()).toHaveTextContent('Globex (retired firm)');
        retired.unmount();
        // One that the workspace got after this page was opened.
        renderSheet(ALL, { ...CONFIG, firms }, { waitingOnFirm: { id: 'f-new', name: 'Initech' } });
        expect(picker()).toHaveTextContent('Initech (firm)');
    });

    it('says a closed item waits on nobody, and offers no picker there (A10a)', () => {
        renderSheet(ALL, CONFIG, { stateCategory: 'DONE' });
        expect(screen.getByText('A closed item waits on nobody.')).toBeInTheDocument();
        expect(document.getElementById('pm-waiting-on-w-1')).toBeNull();
    });

    it('names the open review step\'s reviewers as whom the item waits on, with no picker, and shows the steps (A13d)', async () => {
        const reviewer = { userId: 'u-bob', outcome: null, respondedAt: null, responseText: null, itemVersionAt: null, withdrawnAt: null, withdrawnReason: null, viaRecipientListId: null };
        const step = { id: 'st-1', position: 1, name: 'Peer review', mode: 'ALL', dueInWorkingDays: 3, status: 'OPEN', openedAt: '2026-12-18T10:00:00.000Z', dueOn: '2026-12-23', endedAt: null, skippedByUserId: null, skipReason: null, reviewers: [reviewer], pendingUserIds: ['u-bob'], noReviewersLeft: false, lists: [] };
        const round = { id: 'r-1', number: 1, status: 'OPEN', version: 2, startedAt: '2026-12-18T10:00:00.000Z', startedByUserId: 'u-ana', endedAt: null, endedByUserId: null, endReason: null, steps: [step] };
        mockReads['/pm/work-items/w-1/review'] = { workItemId: 'w-1', itemVersion: 4, rounds: [round], waitingOnReviewerIds: ['u-bob'], viewer: { editSteps: false, send: false, withdraw: false, skip: false, respondStepId: null } };
        try {
            renderSheet();
            expect(screen.getByText('The reviewers of Peer review: Bob Stone')).toBeInTheDocument();
            expect(document.getElementById('pm-waiting-on-w-1')).toBeNull();
            expect(await screen.findByRole('list', { name: 'Reviewers of Peer review' })).toHaveTextContent('Bob Stone');
        } finally {
            delete mockReads['/pm/work-items/w-1/review'];
        }
    });

    it("gives a reader the project's fields read-only", () => {
        renderSheet(READER);
        expect((document.getElementById('pm-cf-f-customer-w-1') as HTMLInputElement).disabled).toBe(true);
    });

    it('says of an item that an agent made by itself whom it made it for, and nothing of any other', () => {
        const byItself = renderSheet(ALL, CONFIG, { byAgent: { id: 'ag-1', name: 'Helper' } });
        expect(screen.getByText(/^Made by: Helper for .+ \(without an approval\)$/)).toBeInTheDocument();
        byItself.unmount();
        renderSheet(ALL, CONFIG, { byAgent: null });
        expect(screen.queryByText(/^Made by:/)).not.toBeInTheDocument();
    });

    it('names the rule behind an Activity entry in place of its actor, linked where the server says so (A35e)', () => {
        const at = '2026-12-18T12:00:00.000Z';
        const change = { kind: 'change', createdAt: at, actorUserId: 'sys_t1', action: 'WORK_ITEM_ASSIGNED', detailsJson: {} };
        mockReads['/pm/work-items/w-1/activity'] = {
            items: [
                { ...change, id: 'a-1', automation: { ruleId: 'r/1', name: 'Assign Ana', linkable: true } },
                { ...change, id: 'a-2', automation: { ruleId: 'r-2', name: null, linkable: false } },
                { ...change, id: 'a-3', actorUserId: 'u-bob' },
                { ...change, id: 'a-4', actorUserId: 'u-bob', action: 'WORK_ITEM_WAITING_ON_CHANGED', firmWait: { from: null, to: 'Acme', toPerson: false } },
                { ...change, id: 'a-5', actorUserId: 'u-bob', action: 'WORK_ITEM_WAITING_ON_CHANGED', firmWait: { from: 'Acme', to: 'Globex', toPerson: false } },
                { ...change, id: 'a-6', actorUserId: 'u-bob', action: 'WORK_ITEM_WAITING_ON_CHANGED', firmWait: { from: 'Acme', to: null, toPerson: true } },
                { ...change, id: 'a-7', actorUserId: 'u-bob', action: 'WORK_ITEM_WAITING_ON_CHANGED', firmWait: { from: 'Acme', to: null, toPerson: false } },
                { ...change, id: 'a-8', actorUserId: 'u-bob', action: 'WORK_ITEM_STATE_CHANGED', detailsJson: { fromStateId: 's-todo', toStateId: 's-doing' }, firmWait: { from: 'Acme', to: null, toPerson: false } },
            ],
            pageInfo: { hasNextPage: false },
        };
        try {
            renderSheet();
            fireEvent.click(screen.getByRole('radio', { name: 'Activity' }));
            const entries = within(screen.getByRole('list', { name: 'Activity' })).getAllByRole('listitem');
            expect(within(entries[0]!).getByRole('link', { name: 'Automation: Assign Ana' })).toHaveAttribute('href', '/t/acme/pm/automations?rule=r%2F1');
            expect(entries[1]).toHaveTextContent(/^Automation: a removed rule /);
            expect(within(entries[1]!).queryByRole('link')).toBeNull();
            expect(entries[2]).toHaveTextContent(/^Bob Stone /);
            // 8.4h: who set it, and when and how it ended.
            expect(entries.slice(3).map((e) => e.textContent!.split(' · ')[0])).toEqual([
                'Bob Stone set this to wait on Acme',
                'Bob Stone changed what this waits on from Acme to Globex',
                'Bob Stone ended the wait on Acme and named a person instead',
                'Bob Stone ended the wait on Acme',
                'Bob Stone moved this from Todo to In progress, which ended the wait on Acme',
            ]);
        } finally {
            delete mockReads['/pm/work-items/w-1/activity'];
        }
    });

    it('asks for what a source recorded only on an item that an import brought (#6904)', async () => {
        const history = '/pm/work-items/w-1/imported-changes';
        mockReads[history] = {
            changes: [{ id: 'i-1', occurredAt: '2025-12-18T12:00:00.000Z', who: 'Ana', field: 'status', from: 'Open', to: 'Done', sourceKind: 'JIRA' }],
            next: null,
            source: { sourceKind: 'JIRA', sourceKey: 'ALP-7' },
        };
        const openActivity = async (over: Partial<WorkItemDetailData>) => {
            mockAsked.clear();
            const { unmount } = renderSheet(ALL, CONFIG, over);
            fireEvent.click(screen.getByRole('radio', { name: 'Activity' }));
            // A lazily loaded part has had its turns.
            await act(async () => {
                for (let i = 0; i < 20; i++) await Promise.resolve();
                await new Promise((r) => setTimeout(r, 0));
            });
            return unmount;
        };
        try {
            const close = await openActivity({ imported: true });
            expect(await screen.findByText(/ALP-7/)).toBeInTheDocument();
            expect(mockAsked).toContain(history);
            close();
            const closeOther = await openActivity({ imported: false });
            expect(mockAsked).toContain('/pm/work-items/w-1/activity');
            expect(mockAsked).not.toContain(history);
            closeOther();
            // A server of the release before, for the minutes that the two run side by side.
            const closeOlder = await openActivity({});
            expect(mockAsked).toContain(history);
            closeOlder();
        } finally {
            delete mockReads[history];
        }
    });
});
