/**
 * Questions in the browser (Islestone module A10c; Islestone's
 * `tests/rendered/questions.test.tsx`, same licensor, its owner decisions 113
 * to 118), rendered:
 *
 *   1. "Mark as answer" is offered on the comments the server says, and
 *      sends the team's Done state, or the one chosen in the dialog when the
 *      team has several; a closed item sends none.
 *   2. The marked answer is pinned under the description, its comment locked
 *      whatever the comment's own affordances say, and "Clear answer" goes
 *      through the undo toast.
 *   3. The item-templates manager's Question preset fills the form for a type
 *      that shows the answer, and is not offered without one.
 *   4. Settings: "Add the Question type" posts to the preset's route.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/pm/work-items/WEB-1',
    useSearchParams: () => new URLSearchParams(),
}));

jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme', userId: 'u-ana' }),
    useCurrentUserId: () => 'u-ana',
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

const mockMembers = [
    { id: 'u-ana', name: 'Ana Petrova', email: 'ana@example.test', image: null },
    { id: 'u-bob', name: 'Bob Stone', email: 'bob@example.test', image: null },
];
const mockReads: Record<string, unknown> = {};
const mockMutate = jest.fn(async () => undefined);
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string | null) => {
        if (path === '/pm/members') return { data: mockMembers, error: undefined, isLoading: false, mutate: jest.fn() };
        return { data: path ? mockReads[path] : undefined, error: undefined, isLoading: false, mutate: mockMutate };
    },
}));

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

// Who else has the item open (A28c) is `pm-here-now.test.tsx`; its room's token would be one more request here.
jest.mock('@/components/pm/presence/lazy-here-now', () => ({ LazyItemHereNow: () => null }));

import { ItemTemplatesManager } from '@/components/pm/work-items/templates/ItemTemplatesManager';
import type { PmSettingsAffordances } from '@/components/pm/settings/settings-data';
import { WorkItemTypesSettings } from '@/components/pm/settings/WorkItemTypesSettings';
import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import { WorkItemDetail } from '@/components/pm/work-items/WorkItemDetail';
import { __resetPendingUndoToastsForTest } from '@/components/ui/hooks/use-toast-with-undo';
import type { CommentRow, WorkItemAffordances, WorkItemDetailData, WorkItemViewConfig } from '@/lib/pm/work-items/types';

const DONE = { id: 's-done', teamId: 't-core', name: 'Done', category: 'DONE' as const, isDefault: true };
const CONFIG: WorkItemViewConfig = {
    projects: [{ id: 'p-web', teamId: 't-core', name: 'Website', keyPrefix: 'WEB', archived: false }],
    teams: [{ id: 't-core', name: 'Core' }],
    states: [{ id: 's-todo', teamId: 't-core', name: 'Todo', category: 'UNSTARTED', isDefault: true }, DONE],
    types: [
        { id: 'ty-task', name: 'Task', icon: null, color: null },
        { id: 'ty-ask', name: 'Ask', icon: null, color: null },
    ],
    labels: [],
    customFields: [],
    cycles: [],
    milestones: [],
    fieldSetEntries: [{ typeId: 'ty-ask', projectId: null, builtInField: 'answer', customFieldId: null, requirement: 'OPTIONAL' }],
};
const SEVERAL_DONE: WorkItemViewConfig = { ...CONFIG, states: [...CONFIG.states, { ...DONE, id: 's-released', name: 'Released', isDefault: false }] };
const ALL: WorkItemAffordances = { create: true, edit: true, assign: true, comment: true, delete: true, manageCustomFields: true };
const MANAGE: PmSettingsAffordances = { manageWorkConfig: true, createProject: true, editProject: true, archiveProject: true, manageCustomFields: true };

const doc = (text: string) => ({ type: 'doc' as const, content: [{ type: 'paragraph' as const, content: [{ type: 'text' as const, text }] }] });
const comment = (id: string, authorUserId: string, text: string, affordances: Partial<NonNullable<CommentRow['affordances']>>): CommentRow =>
    ({ id, workItemId: 'w-1', authorUserId, body: doc(text), editedAt: null, createdAt: '2026-12-18T10:30:00.000Z', affordances: { edit: false, delete: false, markAnswer: false, isAnswer: false, ...affordances } });
const MARKABLE = [comment('c-bob', 'u-bob', 'The port is 5434.', { markAnswer: true }), comment('c-ana', 'u-ana', 'Which port?', { edit: true, delete: true, markAnswer: true })];
const ITEM = {
    id: 'w-1', key: 'WEB-1', number: 1, title: 'Which port?', projectId: 'p-web', teamId: 't-core', typeId: 'ty-ask', stateId: 's-todo', stateCategory: 'UNSTARTED',
    priority: 'NONE', assigneeId: null, createdByUserId: 'u-ana', parentId: null, cycleId: null, milestoneId: null, waitingOnUserId: 'u-bob', recurrenceId: null, occurrenceOn: null, repeats: false, answerCommentId: null,
    sortKey: 'a', startDate: null, dueDate: null, version: 4, labelIds: [], customFields: {}, createdAt: '2026-12-18T10:00:00.000Z', updatedAt: '2026-12-18T10:00:00.000Z',
    description: null, project: { id: 'p-web', name: 'Website', keyPrefix: 'WEB', archivedAt: null }, state: { id: 's-todo', name: 'Todo', category: 'UNSTARTED' },
    type: { id: 'ty-ask', name: 'Ask' }, parent: null, labels: [], counts: { subItems: 0, comments: 2, watchers: 0 }, answer: null,
} as unknown as WorkItemDetailData;
const ANSWERED: Partial<WorkItemDetailData> = {
    stateId: 's-done',
    stateCategory: 'DONE',
    waitingOnUserId: null,
    answerCommentId: 'c-bob',
    answer: { id: 'c-bob', authorUserId: 'u-bob', body: doc('The port is 5434.'), editedAt: null, createdAt: '2026-12-18T10:30:00.000Z' },
};

const fetchMock = jest.fn();
beforeEach(() => {
    __resetPendingUndoToastsForTest();
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify({ ...ITEM, ...ANSWERED, version: 5 }) });
    global.fetch = fetchMock as unknown as typeof fetch;
    for (const k of Object.keys(mockReads)) delete mockReads[k];
});
afterEach(() => jest.useRealTimers());

function renderWith(ui: React.ReactElement, config: WorkItemViewConfig = CONFIG) {
    return render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <WorkConfigProvider config={config} affordances={ALL}>
                {ui}
            </WorkConfigProvider>
        </SWRConfig>,
    );
}

function renderDetail({ over = {}, comments = MARKABLE, config = CONFIG }: { over?: Partial<WorkItemDetailData>; comments?: CommentRow[]; config?: WorkItemViewConfig } = {}) {
    mockReads['/pm/work-items/w-1'] = { ...ITEM, ...over };
    mockReads['/pm/work-items/w-1/comments'] = { items: comments, pageInfo: { hasNextPage: false } };
    renderWith(<WorkItemDetail workItemId="w-1" variant="sheet" />, config);
}
function openComments() {
    fireEvent.click(screen.getByRole('radio', { name: 'Comments' }));
    return within(screen.getByRole('list', { name: 'Comments' }));
}
const markBob = 'Mark the comment by Bob Stone as the answer';
const sent = (n = 0) => {
    const [url, init] = fetchMock.mock.calls[n]! as [string, RequestInit];
    return { url, method: init.method, ifMatch: (init.headers as Record<string, string>)['If-Match'], body: init.body ? (JSON.parse(init.body as string) as unknown) : undefined };
};

describe('"Mark as answer"', () => {
    it('is offered on the comments the server says, and on no other', () => {
        renderDetail({ comments: [comment('c-bob', 'u-bob', 'The port is 5434.', { markAnswer: true }), comment('c-ana', 'u-ana', 'Which port?', { edit: true })] });
        const list = openComments();
        expect(list.getAllByRole('button', { name: /^Mark the comment/ })).toHaveLength(1);
        expect(list.getByRole('button', { name: markBob })).toHaveTextContent('Mark as answer');
    });

    it("marks at once when the team has one Done state, naming the version read", async () => {
        renderDetail();
        fireEvent.click(openComments().getByRole('button', { name: markBob }));
        await waitFor(() => expect(fetchMock).toHaveBeenCalled());
        expect(sent()).toEqual({ url: '/api/t/acme/pm/work-items/w-1/answer', method: 'PUT', ifMatch: '"4"', body: { commentId: 'c-bob', stateId: 's-done' } });
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('asks which Done state when the team has several, the first preselected', async () => {
        renderDetail({ config: SEVERAL_DONE });
        fireEvent.click(openComments().getByRole('button', { name: markBob }));
        const dialog = await screen.findByRole('dialog', { name: 'Mark as answer' });
        expect(fetchMock).not.toHaveBeenCalled();
        const states = within(dialog).getByRole('combobox', { name: 'Done state' });
        expect(states).toHaveTextContent('Done');
        await userEvent.click(states);
        await userEvent.click(await screen.findByRole('option', { name: 'Released' }));
        await userEvent.click(within(dialog).getByRole('button', { name: 'Mark as answer' }));
        await waitFor(() => expect(fetchMock).toHaveBeenCalled());
        expect(sent().body).toEqual({ commentId: 'c-bob', stateId: 's-released' });
    });

    it('sends no Done state on a closed item, and asks for none', async () => {
        renderDetail({ over: { stateCategory: 'CANCELLED' }, config: SEVERAL_DONE });
        fireEvent.click(openComments().getByRole('button', { name: markBob }));
        await waitFor(() => expect(fetchMock).toHaveBeenCalled());
        expect(sent().body).toEqual({ commentId: 'c-bob' });
        expect(screen.queryByRole('dialog')).toBeNull();
    });
});

describe('the marked answer', () => {
    it('is pinned with its author, and its comment is locked even where the comment read is older than the mark', () => {
        renderDetail({ over: ANSWERED, comments: [comment('c-bob', 'u-bob', 'The port is 5434.', { edit: true, delete: true, markAnswer: true }), MARKABLE[1]!] });
        const pinned = within(screen.getByRole('region', { name: 'Answer' }));
        expect(pinned.getByText('The port is 5434.')).toBeInTheDocument();
        expect(pinned.getByText(/Bob Stone/)).toBeInTheDocument();
        const items = openComments().getAllByRole('listitem');
        expect(within(items[0]!).getByText('This is the answer. Clear the answer to edit or delete it.')).toBeInTheDocument();
        expect(within(items[0]!).queryByRole('button')).toBeNull();
        expect(within(items[1]!).getByRole('button', { name: 'Delete' })).toBeInTheDocument();
    });

    it('is cleared through the undo toast: nothing is sent until the window closes', async () => {
        jest.useFakeTimers();
        renderDetail({ over: ANSWERED });
        fireEvent.click(screen.getByRole('button', { name: 'Clear answer' }));
        expect(fetchMock).not.toHaveBeenCalled();
        await act(async () => {
            await jest.advanceTimersByTimeAsync(6000);
        });
        expect(sent()).toMatchObject({ url: '/api/t/acme/pm/work-items/w-1/answer', method: 'DELETE' });
    });

    it('is absent on an item without one', () => {
        renderDetail();
        expect(screen.queryByRole('region', { name: 'Answer' })).toBeNull();
    });
});

describe('the Question preset', () => {
    const manager = <ItemTemplatesManager open onOpenChange={jest.fn()} projectId="p-web" teamId="t-core" projectName="Website" />;

    it('fills the template form for a type that shows the answer, due in 5 days, and saves through the template route', async () => {
        mockReads['/pm/projects/p-web/item-templates?includeArchived=true'] = [];
        renderWith(manager);
        fireEvent.click(screen.getByRole('button', { name: 'Add a Question template' }));
        expect(document.getElementById('pm-tpl-name')).toHaveValue('Question');
        expect(document.getElementById('pm-tpl-due')).toHaveValue('5');
        await act(async () => {
            fireEvent.click(document.getElementById('pm-tpl-save-btn')!);
        });
        expect(sent()).toMatchObject({ url: '/api/t/acme/pm/projects/p-web/item-templates', method: 'POST', body: { name: 'Question', title: 'Question', typeId: 'ty-ask', dueInDays: 5 } });
    });

    it('is not offered when no type shows the answer', () => {
        mockReads['/pm/projects/p-web/item-templates?includeArchived=true'] = [];
        renderWith(manager, { ...CONFIG, fieldSetEntries: [] });
        expect(document.getElementById('pm-tpl-name')).not.toBeNull();
        expect(screen.queryByRole('button', { name: 'Add a Question template' })).toBeNull();
    });

    it('"Add the Question type" offers the name Question and posts to the preset\'s route', async () => {
        mockReads['/pm/work-item-types?includeArchived=true'] = [{ id: 'ty-task', name: 'Task', archivedAt: null }];
        renderWith(<WorkItemTypesSettings affordances={MANAGE} />);
        fireEvent.click(screen.getByRole('button', { name: 'Add the Question type' }));
        const name = document.getElementById('pm-type-name-input') as HTMLInputElement;
        expect(name.value).toBe('Question');
        fireEvent.change(name, { target: { value: 'Asked' } });
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Add type' }));
        });
        expect(sent()).toMatchObject({ url: '/api/t/acme/pm/work-item-types/question-preset', method: 'POST', body: { name: 'Asked' } });
    });

    it('is not offered to a reader who may not manage the work configuration', () => {
        mockReads['/pm/work-item-types?includeArchived=true'] = [{ id: 'ty-task', name: 'Task', archivedAt: null }];
        renderWith(<WorkItemTypesSettings affordances={{ ...MANAGE, manageWorkConfig: false }} />);
        expect(screen.queryByRole('button', { name: 'Add the Question type' })).toBeNull();
    });
});
