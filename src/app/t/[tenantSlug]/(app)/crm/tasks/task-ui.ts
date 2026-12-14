/**
 * What CRM's task screens share (Inflect Business P05.2): the row shape a
 * page hands its client (dates as ISO strings, as the API returns them as
 * JSON), the list's filters read the same way on the server and in the
 * browser, the board's three columns, and a create key.
 *
 * Pure, so the server page and the client islands import the same shapes.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';

export type CrmTaskStatusValue = 'TO_DO' | 'IN_PROGRESS' | 'DONE' | 'CANCELLED';

export type CrmTaskDeadlineRow = { kind: 'DATE'; on: string; timeZone: string } | { kind: 'TIME'; at: string; timeZone: string };

export interface CrmTaskRow {
    id: string;
    key: string | null;
    title: string;
    description: string | null;
    status: CrmTaskStatusValue;
    version: number;
    deadline: CrmTaskDeadlineRow | null;
    dueAt: string | null;
    overdue: boolean;
    accountId: string;
    accountName: string;
    dealId: string | null;
    assigneeUserId: string | null;
    createdByUserId: string;
    private: boolean;
    completedAt: string | null;
    /** The caller may change it; the server asks again on every command. */
    canWork: boolean;
}

export const TASK_STATUS_VARIANT: Record<CrmTaskStatusValue, StatusBadgeVariant> = {
    TO_DO: 'info',
    IN_PROGRESS: 'warning',
    DONE: 'success',
    CANCELLED: 'neutral',
};

/** The board's columns, in order. A cancelled task is on no column (no list but `all` holds one). */
export const TASK_BOARD_COLUMNS = ['TO_DO', 'IN_PROGRESS', 'DONE'] as const satisfies readonly CrmTaskStatusValue[];

/** The list's rows by board column, each keeping the list's order: the board shows exactly the list's tasks. */
export function tasksByColumn(rows: readonly CrmTaskRow[]): Record<(typeof TASK_BOARD_COLUMNS)[number], CrmTaskRow[]> {
    const out = { TO_DO: [] as CrmTaskRow[], IN_PROGRESS: [] as CrmTaskRow[], DONE: [] as CrmTaskRow[] };
    for (const row of rows) if (row.status !== 'CANCELLED') out[row.status].push(row);
    return out;
}

const iso = (d: Date | string | null | undefined): string | null => (d == null ? null : typeof d === 'string' ? d : d.toISOString());

/** A task row for a client, from the usecase's list item. */
export function taskRowOf(t: {
    id: string;
    key: string | null;
    title: string;
    description: string | null;
    status: string;
    version: number;
    deadline: { kind: 'DATE'; on: string; timeZone: string } | { kind: 'TIME'; at: Date | string; timeZone: string } | null;
    dueAt: Date | string | null;
    overdue: boolean;
    accountId: string;
    accountName: string;
    dealId: string | null;
    assigneeUserId: string | null;
    createdByUserId: string;
    private: boolean;
    completedAt: Date | string | null;
    canWork: boolean;
}): CrmTaskRow {
    return {
        id: t.id,
        key: t.key,
        title: t.title,
        description: t.description,
        status: t.status as CrmTaskStatusValue,
        version: t.version,
        deadline: t.deadline === null ? null : t.deadline.kind === 'DATE' ? t.deadline : { ...t.deadline, at: iso(t.deadline.at)! },
        dueAt: iso(t.dueAt),
        overdue: t.overdue,
        accountId: t.accountId,
        accountName: t.accountName,
        dealId: t.dealId,
        assigneeUserId: t.assigneeUserId,
        createdByUserId: t.createdByUserId,
        private: t.private,
        completedAt: iso(t.completedAt),
        canWork: t.canWork,
    };
}

/**
 * Lay a command's answer over a row the list holds: the answer carries the
 * task's new state and version, the list keeps what only it knows.
 */
export function withCommandAnswer(row: CrmTaskRow, answer: Omit<CrmTaskRow, 'accountName' | 'canWork'>): CrmTaskRow {
    return { ...row, ...taskRowOf({ ...answer, accountName: row.accountName, canWork: row.canWork }) };
}

// ─── The list's filters ─────────────────────────────────────────────

/** When: My day (due today, or done today), overdue, everything open, or done. */
export const TASK_WHEN_VALUES = ['today', 'overdue', 'open', 'done'] as const;
/** Whose: mine, the whole team's, or nobody's yet. A colleague's id names theirs. */
export const TASK_WHO_VALUES = ['me', 'team', 'unassigned'] as const;
export type TaskWhen = (typeof TASK_WHEN_VALUES)[number];
/** `me`, `team`, `unassigned`, or a colleague's user id. */
export type TaskWho = (typeof TASK_WHO_VALUES)[number] | (string & {});

export interface TaskListQuery {
    when: TaskWhen;
    who: TaskWho;
}

const MEMBER_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Reads a `when` the URL names; anything else is My day. */
export function taskWhenOf(raw: string | null | undefined): TaskWhen {
    return (TASK_WHEN_VALUES as readonly string[]).includes(raw ?? '') ? (raw as TaskWhen) : 'today';
}

/** Reads a `who` the URL names; anything else is mine. */
export function taskWhoOf(raw: string | null | undefined): TaskWho {
    return raw && ((TASK_WHO_VALUES as readonly string[]).includes(raw) || MEMBER_ID.test(raw)) ? raw : 'me';
}

/** The list query the URL names; anything else reads as My day, mine. */
export function taskListQuery(raw: { when?: string | null; who?: string | null }): TaskListQuery {
    return { when: taskWhenOf(raw.when), who: taskWhoOf(raw.who) };
}

/** The usecase's query for it: the whole team is no assignee at all. */
export function taskApiQuery(query: TaskListQuery): { view: TaskWhen; assignee?: string } {
    return { view: query.when, ...(query.who === 'team' ? {} : { assignee: query.who }) };
}

export const TASK_PAGE_SIZE = 50;

/** The API path of one page of the list. */
export function taskListPath(query: TaskListQuery, cursor?: string | null): string {
    const api = taskApiQuery(query);
    const params = new URLSearchParams({ view: api.view });
    if (api.assignee) params.set('assignee', api.assignee);
    params.set('limit', String(TASK_PAGE_SIZE));
    if (cursor) params.set('cursor', cursor);
    return `/crm/tasks?${params.toString()}`;
}

/** One create key per opening of the new-task dialog, kept across retries. */
export function newTaskCreateKey(): string {
    const c = globalThis.crypto;
    if (c && typeof c.randomUUID === 'function') return `tk-${c.randomUUID()}`;
    const bytes = new Uint8Array(16);
    c.getRandomValues(bytes);
    return `tk-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}
