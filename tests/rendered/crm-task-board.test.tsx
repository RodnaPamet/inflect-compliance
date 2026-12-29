/**
 * CRM's task screens (Inflect Business P05.2), rendered over four tasks: two
 * to do (one overdue), one in progress, one done today, and a cancelled one
 * the board leaves off.
 *
 *   1. The list and the board show the same tasks under the same ids, read
 *      from ONE list path; the board's columns are To do, In progress and
 *      Done, in the list's order, and a cancelled task is on none.
 *   2. A card's Complete is the complete command with the version read, and
 *      the list is read again after it; a stale refusal says so and reads
 *      again too.
 *   3. My day, overdue and the team filter change the path the list reads
 *      and the URL, never the rows on screen by themselves.
 *   4. The sheet offers only the commands the task's status allows.
 *   5. The pure parts: the URL's filters, the API path, the create body.
 */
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
    usePathname: () => '/t/acme/crm/tasks',
    useSearchParams: () => new URLSearchParams(window.location.search),
}));

jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme', userId: 'u-ana' }),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

jest.mock('@/components/ui/user-combobox', () => ({
    useTenantMembers: () => ({ data: [{ id: 'u-ana', name: 'Ana Petrova', email: 'ana@example.test' }] }),
    UserCombobox: ({ id }: { id: string }) => <span data-testid={id} />,
}));

const mockToast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn(), message: jest.fn(), dismiss: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({
    ...jest.requireActual('@/components/ui/hooks'),
    useToast: () => mockToast,
}));

/** What a re-read of a path returns, every path read, and how many times each was re-read. */
const mockSwrStore = new Map<string, unknown>();
const mockSwrPaths: string[] = [];
const mockRereads: string[] = [];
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
                    if (path) mockRereads.push(path);
                    reread();
                    return Promise.resolve();
                },
            };
        },
    };
});

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { TasksClient } from '@/app/t/[tenantSlug]/(app)/crm/tasks/TasksClient';
import { TaskSheet } from '@/app/t/[tenantSlug]/(app)/crm/tasks/TaskSheet';
import { taskCreateBody } from '@/app/t/[tenantSlug]/(app)/crm/tasks/TaskFormModal';
import { buildCrmTaskFilters } from '@/app/t/[tenantSlug]/(app)/crm/tasks/filter-defs';
import {
    taskListPath,
    taskListQuery,
    tasksByColumn,
    type CrmTaskRow,
    type CrmTaskStatusValue,
} from '@/app/t/[tenantSlug]/(app)/crm/tasks/task-ui';

function task(id: string, status: CrmTaskStatusValue, over: Partial<CrmTaskRow> = {}): CrmTaskRow {
    return {
        id,
        key: `TSK-${id}`,
        title: `Call ${id}`,
        description: null,
        status,
        version: 1,
        deadline: { kind: 'DATE', on: '2026-12-13', timeZone: 'Europe/Sofia' },
        dueAt: '2026-12-13T21:59:59.999Z',
        overdue: false,
        accountId: `acc-${id}`,
        accountName: `Account ${id}`,
        dealId: null,
        assigneeUserId: 'u-ana',
        createdByUserId: 'u-ana',
        private: false,
        completedAt: status === 'DONE' ? '2026-12-13T09:00:00.000Z' : null,
        canWork: true,
        ...over,
    };
}

const ROWS = [
    task('t1', 'TO_DO', { overdue: true, deadline: { kind: 'DATE', on: '2026-12-10', timeZone: 'Europe/Sofia' } }),
    task('t2', 'IN_PROGRESS'),
    task('t3', 'TO_DO'),
    task('t4', 'DONE'),
    task('t5', 'CANCELLED'),
];

const MY_DAY = taskListQuery({});
const MY_DAY_PATH = taskListPath(MY_DAY);
const BOARD = { when: 'today', view: 'board', task: null } as const;

function renderTasks(over: Partial<React.ComponentProps<typeof TasksClient>> = {}) {
    return render(
        <TasksClient
            initial={{ items: ROWS, nextCursor: null }}
            initialPath={MY_DAY_PATH}
            initialLocation={{ when: 'today', view: 'list', task: null }}
            initialFilters={{}}
            mayCreate
            mayAssign={false}
            {...over}
        />,
    );
}

function jsonResponse(status: number, body: unknown) {
    return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

const cardIds = (root: HTMLElement) =>
    within(root)
        .queryAllByTestId(/^crm-task-card-/)
        .map((el) => el.getAttribute('data-testid')!.replace('crm-task-card-', ''));

const originalFetch = global.fetch;
let fetchMock: jest.Mock;
beforeEach(() => {
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    mockSwrStore.clear();
    mockSwrPaths.length = 0;
    mockRereads.length = 0;
    Object.values(mockToast).forEach((f) => f.mockClear());
    window.history.replaceState(null, '', '/t/acme/crm/tasks');
});
afterAll(() => {
    global.fetch = originalFetch;
});

describe('the list and the board', () => {
    it('show the same tasks under the same ids, from one list path', () => {
        renderTasks();
        const table = screen.getByTestId('crm-tasks-table');
        for (const r of ROWS) expect(within(table).getAllByText(r.title).length).toBeGreaterThan(0);

        fireEvent.click(document.getElementById('crm-tasks-view-board')!);
        expect(window.location.search).toBe('?view=board');
        expect(screen.queryByTestId('crm-tasks-table')).toBeNull();
        expect(cardIds(screen.getByTestId('crm-tasks-column-TO_DO'))).toEqual(['t1', 't3']);
        expect(cardIds(screen.getByTestId('crm-tasks-column-IN_PROGRESS'))).toEqual(['t2']);
        expect(cardIds(screen.getByTestId('crm-tasks-column-DONE'))).toEqual(['t4']);
        expect(screen.queryByTestId('crm-task-card-t5')).toBeNull();

        // Every id on the board is a row of the list, and the only path read is the list's.
        const onBoard = cardIds(screen.getByTestId('crm-tasks-board'));
        expect(onBoard.sort()).toEqual(ROWS.filter((r) => r.status !== 'CANCELLED').map((r) => r.id).sort());
        expect(new Set(mockSwrPaths)).toEqual(new Set([MY_DAY_PATH]));
    });

    it('opens on the board the page names', () => {
        window.history.replaceState(null, '', '/t/acme/crm/tasks?view=board');
        renderTasks({ initialLocation: BOARD });
        expect(screen.getByTestId('crm-tasks-board')).toBeInTheDocument();
        expect(within(screen.getByTestId('crm-task-card-t1')).getByText('Overdue')).toBeInTheDocument();
    });

    it("completes a task from its card with the version read, then reads the list again", async () => {
        window.history.replaceState(null, '', '/t/acme/crm/tasks?view=board');
        fetchMock.mockResolvedValueOnce(jsonResponse(200, { task: { ...task('t1', 'DONE'), version: 2 }, replayed: false }));
        renderTasks({ initialLocation: BOARD });
        await act(async () => {
            fireEvent.click(document.getElementById('crm-task-complete-t1')!);
        });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('/api/t/acme/crm/tasks/t1/complete');
        expect(init.method).toBe('POST');
        expect(JSON.parse(String(init.body))).toEqual({ expectedVersion: 1 });
        expect(mockToast.success).toHaveBeenCalledWith('Task completed');
        expect(mockRereads).toContain(MY_DAY_PATH);
    });

    it('says when a task changed meanwhile, and reads the list again', async () => {
        window.history.replaceState(null, '', '/t/acme/crm/tasks?view=board');
        fetchMock.mockResolvedValueOnce(
            jsonResponse(409, {
                error: {
                    code: 'CONFLICT',
                    message: 'This task was changed by someone else. Reload it and try again.',
                    details: { reason: 'CRM_STALE_VERSION', currentVersion: 2 },
                },
            }),
        );
        renderTasks({ initialLocation: BOARD });
        await act(async () => {
            fireEvent.click(document.getElementById('crm-task-start-t3')!);
        });
        expect(JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body))).toEqual({ expectedVersion: 1 });
        expect(mockToast.error).toHaveBeenCalledWith(expect.stringContaining('Someone changed this task meanwhile'));
        expect(mockRereads).toContain(MY_DAY_PATH);
    });

    it('offers no command on a task the reader may not work', () => {
        window.history.replaceState(null, '', '/t/acme/crm/tasks?view=board');
        renderTasks({ initialLocation: BOARD, initial: { items: [task('t9', 'TO_DO', { canWork: false })], nextCursor: null } });
        expect(screen.getByTestId('crm-task-card-t9')).toBeInTheDocument();
        expect(document.getElementById('crm-task-start-t9')).toBeNull();
        expect(document.getElementById('crm-task-complete-t9')).toBeNull();
    });
});

describe('the filters', () => {
    it('read overdue through the list path, and keep it in the URL', () => {
        renderTasks();
        mockSwrPaths.length = 0;
        fireEvent.click(document.getElementById('crm-tasks-when-overdue')!);
        expect(mockSwrPaths).toContain(taskListPath({ when: 'overdue', who: 'me' }));
        expect(window.location.search).toBe('?when=overdue');
        // The list read under the old filters is never shown under the new.
        expect(screen.queryByText('Call t1')).toBeNull();
    });

    it('read the team filter the URL names, and keep it when the view changes', () => {
        // The filter context reads the address bar itself.
        window.history.replaceState(null, '', '/t/acme/crm/tasks?who=team');
        const teamToday = taskListPath({ when: 'today', who: 'team' });
        expect(teamToday).toBe('/crm/tasks?view=today&limit=50');
        renderTasks({ initialFilters: { who: 'team' }, initialPath: teamToday });
        expect(mockSwrPaths).toContain(teamToday);
        expect(mockSwrPaths).not.toContain(MY_DAY_PATH);

        mockSwrPaths.length = 0;
        fireEvent.click(document.getElementById('crm-tasks-when-overdue')!);
        expect(mockSwrPaths).toContain('/crm/tasks?view=overdue&limit=50');
        expect(window.location.search).toBe('?who=team&when=overdue');
    });

    it('offers mine, the team, nobody, and each colleague but the reader', () => {
        const t = (key: string) => key;
        const [who] = buildCrmTaskFilters(t, t, [{ id: 'u-bob', name: 'Bob Ivanov' }]);
        expect(who.key).toBe('who');
        expect(who.resetBehavior).toBe('resetsToDefault');
        expect(who.options?.map((o) => o.value)).toEqual(['me', 'team', 'unassigned', 'u-bob']);
    });
});

describe('the sheet', () => {
    const renderSheet = (row: CrmTaskRow) => {
        mockSwrStore.set(`/crm/tasks/${row.id}`, row);
        const send = jest.fn().mockResolvedValue(true);
        render(
            <TaskSheet
                taskId={row.id}
                refreshToken={0}
                mayAssign={false}
                assigneeName={() => 'Ana Petrova'}
                commands={{ send, busyId: null }}
                onClose={() => undefined}
            />,
        );
        return send;
    };

    it('offers start, complete and cancel on a task to do', () => {
        const send = renderSheet(task('t3', 'TO_DO'));
        expect(document.getElementById('crm-task-sheet-start')).not.toBeNull();
        expect(document.getElementById('crm-task-sheet-cancel')).not.toBeNull();
        expect(document.getElementById('crm-task-sheet-reopen')).toBeNull();
        fireEvent.click(document.getElementById('crm-task-sheet-complete')!);
        expect(send).toHaveBeenCalledWith(expect.objectContaining({ id: 't3', version: 1 }), 'complete');
    });

    it('offers only reopen on a done task, and no new deadline', () => {
        renderSheet(task('t4', 'DONE'));
        expect(document.getElementById('crm-task-sheet-reopen')).not.toBeNull();
        expect(document.getElementById('crm-task-sheet-complete')).toBeNull();
        expect(document.getElementById('crm-task-sheet-cancel')).toBeNull();
        expect(document.getElementById('crm-task-sheet-reschedule')).toBeNull();
    });

    it('lets somebody take a task that is not theirs', () => {
        const send = renderSheet(task('t6', 'TO_DO', { assigneeUserId: null }));
        fireEvent.click(document.getElementById('crm-task-sheet-take')!);
        expect(send).toHaveBeenCalledWith(expect.objectContaining({ id: 't6' }), 'reassign', { assigneeUserId: 'u-ana' });
    });
});

describe('the pure parts', () => {
    it('reads anything unknown in the URL as My day, mine', () => {
        expect(taskListQuery({ when: 'yesterday', who: 'not a member!' })).toEqual({ when: 'today', who: 'me' });
        expect(taskListQuery({ when: 'done', who: 'u-bob' })).toEqual({ when: 'done', who: 'u-bob' });
        expect(taskListPath(MY_DAY)).toBe('/crm/tasks?view=today&assignee=me&limit=50');
        expect(taskListPath({ when: 'open', who: 'unassigned' }, 'c1')).toBe('/crm/tasks?view=open&assignee=unassigned&limit=50&cursor=c1');
        expect(taskListPath({ when: 'done', who: 'u-bob' })).toBe('/crm/tasks?view=done&assignee=u-bob&limit=50');
    });

    it('puts a task on one column by status, keeping the list order', () => {
        const columns = tasksByColumn(ROWS);
        expect(columns.TO_DO.map((r) => r.id)).toEqual(['t1', 't3']);
        expect(columns.IN_PROGRESS.map((r) => r.id)).toEqual(['t2']);
        expect(columns.DONE.map((r) => r.id)).toEqual(['t4']);
    });

    it('sends a calendar day, a key, and an assignee only for a manager', () => {
        const draft = { accountId: 'acc-1', title: '  Call back  ', description: '', dueOn: '2026-12-31', assigneeUserId: 'u-bob' };
        expect(taskCreateBody(draft, 'tk-0123456789', false)).toEqual({
            accountId: 'acc-1',
            title: 'Call back',
            deadline: { kind: 'DATE', on: '2026-12-31' },
            createKey: 'tk-0123456789',
        });
        expect(taskCreateBody({ ...draft, dueOn: '' }, 'tk-0123456789', true)).toEqual({
            accountId: 'acc-1',
            title: 'Call back',
            deadline: null,
            assigneeUserId: 'u-bob',
            createKey: 'tk-0123456789',
        });
    });
});
