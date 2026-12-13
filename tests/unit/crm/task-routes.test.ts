/**
 * CRM's task and private-note API (Inflect Business P05.1c): the ROUTES. The
 * usecases' gates, scoping, version checks and replays are proved against the
 * database in `tests/integration/crm-tasks.test.ts`; this file proves what
 * only the route decides:
 *
 *   • each handler asks its CRM key before the usecase runs, so a caller
 *     without it gets a 403, never the usecase's answer;
 *   • every body is strict: a workspace, a module, a creator, a due version
 *     or a reader in it is a 400;
 *   • a create takes its key from the body or the `Idempotency-Key` header,
 *     the body winning, and a replay answers 200 where a new task answers 201;
 *   • each command hands its usecase the task, the version it read and only
 *     what it takes; a stale one answers 409 with the task as it is now;
 *   • a private note names its account by the path, never by the body.
 */

import { strictMock } from '../../helpers/strict-mock';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const getTenantCtxMock = jest.fn<any, [unknown, unknown]>();
jest.mock('@/app-layer/context', () => ({
    getTenantCtx: (params: unknown, req: unknown) => getTenantCtxMock(params, req),
}));
jest.mock('@/lib/audit', () =>
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntryOrQueue: jest.fn(async () => ({ recorded: 'chain' as const, auditId: 'audit-x' })),
        appendAuditEntry: jest.fn(async () => ({ id: 'audit-x', entryHash: 'hash-x', previousHash: null })),
    }),
);

const calls: { name: string; args: unknown[] }[] = [];
function stub(name: string, result: unknown = { task: { id: 'task-1' }, replayed: false }) {
    return jest.fn(async (...args: unknown[]) => {
        calls.push({ name, args });
        return typeof result === 'function' ? (result as (...a: unknown[]) => unknown)(...args) : result;
    });
}
function staleAt9(_ctx: unknown, _id: unknown, input: unknown) {
    const expected = typeof input === 'number' ? input : (input as { expectedVersion: number }).expectedVersion;
    if (expected === 9) {
        const { ConflictError } = require('@/lib/errors/types');
        throw new ConflictError('This task was changed by someone else. Reload it and try again.', {
            reason: 'CRM_STALE_VERSION',
            latest: { id: 'task-1', version: 10, status: 'DONE' },
        });
    }
    return { task: { id: 'task-1', version: expected + 1 }, replayed: false };
}
jest.mock('@/app-layer/usecases/crm/tasks', () => ({
    listCrmTasks: stub('listCrmTasks', { items: [], nextCursor: null }),
    createCrmTask: stub('createCrmTask', (_ctx: unknown, input: { createKey?: string }) => ({
        task: { id: 'task-1' },
        replayed: input.createKey === 'seen-before',
    })),
    getCrmTask: stub('getCrmTask', { id: 'task-1' }),
    editCrmTask: stub('editCrmTask', staleAt9),
    startCrmTask: stub('startCrmTask', staleAt9),
    completeCrmTask: stub('completeCrmTask', staleAt9),
    reopenCrmTask: stub('reopenCrmTask', staleAt9),
    cancelCrmTask: stub('cancelCrmTask', staleAt9),
    reassignCrmTask: stub('reassignCrmTask', staleAt9),
    rescheduleCrmTask: stub('rescheduleCrmTask', staleAt9),
}));
jest.mock('@/app-layer/usecases/crm/private-notes', () => ({
    listCrmPrivateNotes: stub('listCrmPrivateNotes', { items: [], nextCursor: null }),
    addCrmPrivateNote: stub('addCrmPrivateNote', { id: 'note-1' }),
    updateCrmPrivateNote: stub('updateCrmPrivateNote', { id: 'note-1' }),
    deleteCrmPrivateNote: stub('deleteCrmPrivateNote', { id: 'note-1' }),
}));

import { NextRequest } from 'next/server';
import { getPermissionsForRole } from '@/lib/permissions';
import * as tasks from '@/app/api/t/[tenantSlug]/crm/tasks/route';
import * as task from '@/app/api/t/[tenantSlug]/crm/tasks/[taskId]/route';
import * as start from '@/app/api/t/[tenantSlug]/crm/tasks/[taskId]/start/route';
import * as complete from '@/app/api/t/[tenantSlug]/crm/tasks/[taskId]/complete/route';
import * as reopen from '@/app/api/t/[tenantSlug]/crm/tasks/[taskId]/reopen/route';
import * as cancel from '@/app/api/t/[tenantSlug]/crm/tasks/[taskId]/cancel/route';
import * as reassign from '@/app/api/t/[tenantSlug]/crm/tasks/[taskId]/reassign/route';
import * as reschedule from '@/app/api/t/[tenantSlug]/crm/tasks/[taskId]/reschedule/route';
import * as notes from '@/app/api/t/[tenantSlug]/crm/accounts/[accountId]/private-notes/route';
import * as note from '@/app/api/t/[tenantSlug]/crm/private-notes/[noteId]/route';
import { CRM_TASK_VIEW_VALUES } from '@/app-layer/schemas/crm/task.schemas';
import type { CrmTaskViewFilter } from '@/app-layer/usecases/crm/tasks';

type CrmKey = 'view' | 'accounts_manage';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Handler = (req: NextRequest, args: { params: Promise<any> }) => Promise<Response>;

function ctxWithout(missing: CrmKey | null) {
    const base = getPermissionsForRole('OWNER');
    return {
        requestId: 'req-1',
        userId: 'user-1',
        tenantId: 'tenant-A',
        tenantSlug: 'acme',
        role: 'OWNER',
        permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: true, canExport: true },
        appPermissions: { ...base, crm: { ...base.crm, ...(missing ? { [missing]: false } : {}) } },
        heldModules: ['CRM'],
    };
}

const P = { tenantSlug: 'acme', taskId: 'task-1', accountId: 'acc-1', noteId: 'note-1' };

interface Case {
    name: string;
    handler: Handler;
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
    key: CrmKey;
    usecase: string;
    body?: Record<string, unknown>;
    query?: string;
}

const V = { expectedVersion: 3 };

const CASES: Case[] = [
    { name: 'tasks GET', handler: tasks.GET, method: 'GET', key: 'view', usecase: 'listCrmTasks', query: '?view=today&assignee=me&timeZone=Europe/Sofia&limit=20' },
    {
        name: 'tasks POST',
        handler: tasks.POST,
        method: 'POST',
        key: 'accounts_manage',
        usecase: 'createCrmTask',
        body: { accountId: 'acc-1', title: 'Call back about the quote', deadline: { kind: 'DATE', on: '2026-12-31' } },
    },
    { name: 'task GET', handler: task.GET, method: 'GET', key: 'view', usecase: 'getCrmTask' },
    { name: 'task PATCH', handler: task.PATCH, method: 'PATCH', key: 'accounts_manage', usecase: 'editCrmTask', body: { ...V, title: 'Call back' } },
    { name: 'start POST', handler: start.POST, method: 'POST', key: 'accounts_manage', usecase: 'startCrmTask', body: V },
    { name: 'complete POST', handler: complete.POST, method: 'POST', key: 'accounts_manage', usecase: 'completeCrmTask', body: V },
    { name: 'reopen POST', handler: reopen.POST, method: 'POST', key: 'accounts_manage', usecase: 'reopenCrmTask', body: V },
    { name: 'cancel POST', handler: cancel.POST, method: 'POST', key: 'accounts_manage', usecase: 'cancelCrmTask', body: V },
    {
        name: 'reassign POST',
        handler: reassign.POST,
        method: 'POST',
        key: 'accounts_manage',
        usecase: 'reassignCrmTask',
        body: { ...V, assigneeUserId: 'user-2' },
    },
    {
        name: 'reschedule POST',
        handler: reschedule.POST,
        method: 'POST',
        key: 'accounts_manage',
        usecase: 'rescheduleCrmTask',
        body: { ...V, deadline: { kind: 'TIME', at: '2026-12-31T15:00:00Z', timeZone: 'Europe/Sofia' } },
    },
    { name: 'notes GET', handler: notes.GET, method: 'GET', key: 'view', usecase: 'listCrmPrivateNotes' },
    { name: 'notes POST', handler: notes.POST, method: 'POST', key: 'accounts_manage', usecase: 'addCrmPrivateNote', body: { text: 'Prefers calls after 4' } },
    { name: 'note PATCH', handler: note.PATCH, method: 'PATCH', key: 'accounts_manage', usecase: 'updateCrmPrivateNote', body: { text: 'Prefers calls after 5' } },
    { name: 'note DELETE', handler: note.DELETE, method: 'DELETE', key: 'accounts_manage', usecase: 'deleteCrmPrivateNote' },
];

function byName(name: string): Case {
    return CASES.find((c) => c.name === name) as Case;
}

function call(c: Case, body: Record<string, unknown> | undefined = c.body, headers: Record<string, string> = {}, query = c.query) {
    const req = new NextRequest(`http://localhost/api/t/acme/crm/x${query ?? ''}`, {
        method: c.method,
        ...(body !== undefined ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } } : {}),
    });
    return c.handler(req, { params: Promise.resolve(P) });
}

beforeEach(() => {
    calls.length = 0;
    getTenantCtxMock.mockReset();
    getTenantCtxMock.mockResolvedValue(ctxWithout(null));
});

describe('CRM task routes', () => {
    it('covers every task and private-note handler on disk', () => {
        const exported = [tasks, task, start, complete, reopen, cancel, reassign, reschedule, notes, note].flatMap((m) =>
            Object.values(m).filter((v) => typeof v === 'function'),
        );
        expect(new Set(CASES.map((c) => c.handler))).toEqual(new Set(exported));
    });

    it.each(CASES.map((c) => [c.name, c] as const))('%s refuses a caller without its key, before the usecase', async (_n, c) => {
        getTenantCtxMock.mockResolvedValue(ctxWithout(c.key));
        const res = await call(c);
        expect(res.status).toBe(403);
        expect(calls).toEqual([]);
    });

    it.each(CASES.map((c) => [c.name, c] as const))('%s reaches its usecase with the key', async (_n, c) => {
        const res = await call(c);
        expect(res.status).toBeLessThan(300);
        expect(calls.map((x) => x.name)).toEqual([c.usecase]);
        expect(calls[0].args[0]).toMatchObject({ tenantId: 'tenant-A', userId: 'user-1' });
    });

    it.each(CASES.filter((c) => c.body).map((c) => [c.name, c] as const))(
        '%s refuses a body naming a workspace, a module, a creator, a due version or a reader',
        async (_n, c) => {
            for (const extra of [
                { tenantId: 'tenant-B' },
                { sourceModule: 'ERP' },
                { createdByUserId: 'someone' },
                { dueVersion: 4 },
                { visibleToUserId: 'someone' },
                { authorUserId: 'someone' },
            ]) {
                const res = await call(c, { ...c.body, ...extra });
                expect(res.status).toBe(400);
            }
            expect(calls).toEqual([]);
        },
    );

    it('passes the list filters through, and refuses a view it does not know', async () => {
        await call(byName('tasks GET'));
        expect(calls[0].args[1]).toEqual({ view: 'today', assignee: 'me', timeZone: 'Europe/Sofia', limit: 20 });
        calls.length = 0;
        expect((await call(byName('tasks GET'), undefined, {}, '?view=someday')).status).toBe(400);
        expect(calls).toEqual([]);
    });

    it('keeps its list views equal to the usecase’s', () => {
        const all: Record<CrmTaskViewFilter, true> = { open: true, today: true, overdue: true, done: true, cancelled: true, all: true };
        const views: readonly CrmTaskViewFilter[] = CRM_TASK_VIEW_VALUES;
        expect([...views].sort()).toEqual(Object.keys(all).sort());
    });

    it('takes a task’s Idempotency-Key as its create key; a replay answers 200, a new task 201', async () => {
        const c = byName('tasks POST');
        expect((await call(c, c.body, { 'idempotency-key': 'k-00000001' })).status).toBe(201);
        expect(calls[0].args[1]).toMatchObject({ accountId: 'acc-1', createKey: 'k-00000001' });
        expect((await call(c, c.body, { 'idempotency-key': 'seen-before' })).status).toBe(200);
        await call(c, { ...c.body, createKey: 'from-body-1' }, { 'idempotency-key': 'from-header' });
        expect(calls[2].args[1]).toMatchObject({ createKey: 'from-body-1' });
    });

    it('refuses a deadline that is neither a day nor an instant, and an instant with no offset', async () => {
        const c = byName('tasks POST');
        for (const deadline of [{ kind: 'WEEK', on: '2026-W52' }, { kind: 'TIME', at: '2026-12-31 15:00' }, { kind: 'DATE', on: '2026-12-31', extra: 1 }]) {
            expect((await call(c, { ...c.body, deadline })).status).toBe(400);
        }
        expect(calls).toEqual([]);
    });

    it('hands each command its task, the version it read and only what it takes', async () => {
        await call(byName('start POST'));
        await call(byName('reopen POST'));
        await call(byName('cancel POST'));
        expect(calls.map((x) => x.args.slice(1))).toEqual([
            ['task-1', 3],
            ['task-1', 3],
            ['task-1', 3],
        ]);
        calls.length = 0;
        await call(byName('complete POST'), { ...V, completedAt: '2026-12-13T09:00:00+02:00' });
        await call(byName('reassign POST'), { ...V, assigneeUserId: null });
        await call(byName('reschedule POST'), { ...V, deadline: null });
        await call(byName('task PATCH'), { ...V, description: null });
        expect(calls.map((x) => x.args.slice(1))).toEqual([
            ['task-1', { expectedVersion: 3, completedAt: '2026-12-13T09:00:00+02:00' }],
            ['task-1', { expectedVersion: 3, assigneeUserId: null }],
            ['task-1', { expectedVersion: 3, deadline: null }],
            ['task-1', { expectedVersion: 3, description: null }],
        ]);
    });

    it('refuses a command without the version it read', async () => {
        for (const c of CASES.filter((x) => x.body && 'expectedVersion' in (x.body ?? {}))) {
            const { expectedVersion: _drop, ...rest } = c.body as Record<string, unknown>;
            void _drop;
            expect((await call(c, rest)).status).toBe(400);
        }
        expect(calls).toEqual([]);
    });

    it('answers a stale command 409 with the task as it is now', async () => {
        const res = await call(byName('complete POST'), { expectedVersion: 9 });
        expect(res.status).toBe(409);
        const body = await res.json();
        expect(body.error.details).toMatchObject({ reason: 'CRM_STALE_VERSION', latest: { version: 10, status: 'DONE' } });
    });

    it('names a private note’s account by the path, never the body', async () => {
        const res = await call(byName('notes POST'), { text: 'Prefers calls after 4', dealId: 'deal-1' });
        expect(res.status).toBe(201);
        expect(calls[0].args[1]).toEqual({ text: 'Prefers calls after 4', dealId: 'deal-1', accountId: 'acc-1' });
        expect((await call(byName('notes POST'), { text: 'x', accountId: 'acc-2' })).status).toBe(400);
        calls.length = 0;
        await call(byName('notes GET'), undefined, {}, '?accountId=acc-2&limit=5');
        expect(calls[0].args[1]).toEqual({ limit: 5, accountId: 'acc-1' });
    });
});
