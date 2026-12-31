/**
 * The PM public API's matrix (Islestone module A37b; Islestone's
 * `tests/integration/api-v1-matrix/{scopes,writes}.test.ts`, same licensor; its
 * owner decisions 642, 645, 647 and 648), against a real database. The
 * population is `V1_ROUTES` itself, called through the route files, so a new
 * route is driven here the day it is a row:
 *
 *   - a key with the row's scope alone is answered the row's status, its body
 *     parsed by the row's response schema (the OpenAPI document is that schema);
 *   - a key with every other scope is a 403 (a person's session:
 *     `tests/unit/pm/api-v1-door.test.ts`);
 *   - a Viewer's key reads every row and writes none;
 *   - another workspace's ids are a 404;
 *   - a key limited to another project finds none of this one's rows, and a list
 *     carries none of them.
 */
import { randomUUID } from 'node:crypto';

import { prismaTestClient } from '../helpers/db';
import { PmApiWorld, type ApiCall, type ApiSide } from '../helpers/pm-api-world';
import { DB_AVAILABLE } from './db-helper';
import { getApiWorkspace, resolveApiWorkItemId, updateApiWorkItem } from '@/app-layer/usecases/pm/api-v1';
import { setWorkItemCycle } from '@/app-layer/usecases/pm/cycle';
import { createWorkItem, deleteWorkItem } from '@/app-layer/usecases/pm/work-item';
import { addComment, addWorkItemLink } from '@/app-layer/usecases/pm/work-item-collab';
import { addWorkItemRelation } from '@/app-layer/usecases/pm/work-item-relations';
import { PM_API_KEY_SCOPES } from '@/lib/modules/pm/contract/api-keys';
import { V1_ROUTES, type V1Route } from '@/lib/pm/api/v1/routes';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(180_000);

const world = new PmApiWorld(prismaTestClient(), `pm-v1-${randomUUID().slice(0, 8)}`);
const item = (s: ApiSide, title = 'An item') => createWorkItem(s.ctx, { projectId: s.projectId, typeId: s.typeId, title });
const onItem = async (s: ApiSide, call: ApiCall = {}): Promise<ApiCall> => ({ ...call, params: { workItemId: (await item(s)).id, ...call.params } });

/** What each row is called with, made afresh so no case touches another's. A read with no parameter needs nothing. */
const PREPARE: Record<string, (s: ApiSide) => Promise<ApiCall>> = {
    getProject: async (s) => ({ params: { projectId: s.projectId } }),
    listMilestones: async (s) => ({ params: { projectId: s.projectId } }),
    listCustomFields: async (s) => ({ params: { projectId: s.projectId } }),
    listStatuses: async (s) => ({ params: { teamId: s.teamId } }),
    getWorkItem: (s) => onItem(s),
    listRelations: async (s) => {
        const [one, two] = [await item(s, 'One'), await item(s, 'Two')];
        await addWorkItemRelation(s.ctx, one.id, { type: 'BLOCKS', toId: two.id });
        return { params: { workItemId: one.id } };
    },
    listLinks: async (s) => {
        const one = await item(s);
        await addWorkItemLink(s.ctx, one.id, { type: 'URL', location: 'https://example.com/spec' });
        return { params: { workItemId: one.id } };
    },
    listComments: async (s) => {
        const one = await item(s);
        await addComment(s.ctx, one.id, { body: 'A comment.' });
        return { params: { workItemId: one.id } };
    },
    createWorkItem: async (s) => ({ body: { projectId: s.projectId, typeId: s.typeId, title: 'Made through a key' } }),
    updateWorkItem: async (s) => {
        const one = await item(s);
        return { params: { workItemId: one.id }, body: { title: 'Renamed through a key' }, headers: { 'if-match': `"${one.version}"` } };
    },
    deleteWorkItem: (s) => onItem(s),
    restoreWorkItem: async (s) => {
        const one = await item(s);
        await deleteWorkItem(s.ctx, one.id);
        return { params: { workItemId: one.id } };
    },
    setAssignee: (s) => onItem(s, { body: { assigneeId: s.ctx.userId } }),
    setWaitingOn: (s) => onItem(s, { body: { waitingOnId: s.ctx.userId } }),
    setCycle: (s) => onItem(s, { body: { cycleId: s.cycleId } }),
    setMilestone: (s) => onItem(s, { body: { milestoneId: s.milestoneId } }),
    setLabels: (s) => onItem(s, { body: { labelIds: [s.labelId] } }),
    setCustomFieldValue: (s) => onItem(s, { params: { fieldId: s.fieldId }, body: { value: 'Set through a key' } }),
    createRelation: async (s) => onItem(s, { body: { type: 'BLOCKS', workItemId: (await item(s, 'Two')).id } }),
    deleteRelation: async (s) => {
        const [one, two] = [await item(s, 'One'), await item(s, 'Two')];
        const relation = await addWorkItemRelation(s.ctx, one.id, { type: 'BLOCKS', toId: two.id });
        return { params: { workItemId: one.id, relationId: relation.id } };
    },
    createLink: (s) => onItem(s, { body: { type: 'URL', location: 'https://example.com/spec' } }),
    deleteLink: async (s) => {
        const one = await item(s);
        const link = await addWorkItemLink(s.ctx, one.id, { type: 'URL', location: 'https://example.com/old' });
        return { params: { workItemId: one.id, linkId: link.id } };
    },
    createComment: (s) => onItem(s, { body: { body: 'Commented through a key.' } }),
    updateComment: async (s) => {
        const one = await item(s);
        const comment = await addComment(s.ctx, one.id, { body: 'Before.' });
        return { params: { workItemId: one.id, commentId: comment.id }, body: { body: 'After, through a key.' } };
    },
    deleteComment: async (s) => {
        const one = await item(s);
        const comment = await addComment(s.ctx, one.id, { body: 'Going.' });
        return { params: { workItemId: one.id, commentId: comment.id } };
    },
};
const prepare = (route: V1Route, s: ApiSide): Promise<ApiCall> => PREPARE[route.operationId]?.(s) ?? Promise.resolve({});

const named = (routes: readonly V1Route[]) => routes.map((r) => [`${r.method} ${r.path}`, r] as const);
const READS = V1_ROUTES.filter((r) => r.method === 'GET');
const WRITES = V1_ROUTES.filter((r) => r.method !== 'GET');
/** A row that names something of the workspace, in its path or in its body. */
const NAMES_A_ROW = V1_ROUTES.filter((r) => r.path.includes('{') || r.method !== 'GET');
/** Of those, the ones whose thing is a project's: a team's statuses are every key's to read. */
const OF_A_PROJECT = NAMES_A_ROW.filter((r) => r.operationId !== 'listStatuses');

describeFn('the PM public API, row by row', () => {
    const secrets: Record<string, string> = {};

    beforeAll(async () => {
        await world.build();
        const { a } = world;
        for (const scope of PM_API_KEY_SCOPES) {
            secrets[scope] = await world.key(a.ctx, [scope]);
            secrets[`not ${scope}`] = await world.key(a.ctx, PM_API_KEY_SCOPES.filter((s) => s !== scope));
        }
        secrets.any = secrets['pm:read']!;
        secrets.all = await world.key(a.ctx, PM_API_KEY_SCOPES);
        secrets.elsewhere = await world.key(a.ctx, PM_API_KEY_SCOPES, [a.otherProjectId]);
        // Made while its person was an owner of the module; they are a Viewer now, and the key with them.
        await world.person('vera', a.tenantId, 'ADMIN');
        secrets.viewer = await world.key(world.as('vera', a.tenantId, 'OWNER', 'ADMIN'), PM_API_KEY_SCOPES);
        await world.prisma.tenantModuleRole.create({ data: { tenantId: a.tenantId, userId: world.users.vera!, module: 'PM', role: 'VIEWER' } });
        await item(a, 'Of this project');
    });
    afterAll(() => world.destroy());

    it('every row that names something has its case', () => {
        expect(NAMES_A_ROW.filter((r) => !PREPARE[r.operationId]).map((r) => r.operationId)).toEqual([]);
        expect(V1_ROUTES.length).toBe(READS.length + WRITES.length);
    });

    it.each(named(V1_ROUTES))('%s: its scope alone is answered the documented shape', async (_n, route) => {
        const res = await world.call(route.operationId, secrets[route.scope]!, await prepare(route, world.a));
        expect({ status: res.status, refusal: res.status >= 300 ? res.body : null }).toEqual({ status: route.status ?? 200, refusal: null });
        const parsed = route.response.safeParse(res.body);
        expect(parsed.success ? null : parsed.error.issues.slice(0, 3)).toBeNull();
        expect(res.headers.get('cache-control')).toBe('no-store');
    });

    it.each(named(V1_ROUTES.filter((r) => r.scope !== 'any')))('%s: every other scope together is a 403', async (_n, route) => {
        expect((await world.call(route.operationId, secrets[`not ${route.scope}`]!, await prepare(route, world.a))).status).toBe(403);
    });

    it.each(named(READS))('%s: a Viewer’s key reads it', async (_n, route) => {
        expect((await world.call(route.operationId, secrets.viewer!, await prepare(route, world.a))).status).toBe(200);
    });

    it.each(named(WRITES))('%s: a Viewer’s key is a 403', async (_n, route) => {
        expect((await world.call(route.operationId, secrets.viewer!, await prepare(route, world.a))).status).toBe(403);
    });

    it.each(named(NAMES_A_ROW))('%s: another workspace’s ids are a 404', async (_n, route) => {
        expect((await world.call(route.operationId, secrets.all!, await prepare(route, world.b))).status).toBe(404);
    });

    it.each(named(OF_A_PROJECT))('%s: a key limited to another project is a 404', async (_n, route) => {
        expect((await world.call(route.operationId, secrets.elsewhere!, await prepare(route, world.a))).status).toBe(404);
    });

    it('a list carries what the key may see, and a key says which projects that is', async () => {
        const { a } = world;
        const there = await createWorkItem(a.ctx, { projectId: a.otherProjectId, typeId: a.typeId, title: 'Of the other' });
        const items = await world.call('listWorkItems', secrets.elsewhere!);
        expect((items.body.items as { id: string }[]).map((i) => i.id)).toEqual([there.id]);
        const projects = await world.call('listProjects', secrets.elsewhere!);
        expect((projects.body.items as { id: string }[]).map((p) => p.id)).toEqual([a.otherProjectId]);
        expect((await world.call('getWorkspace', secrets.elsewhere!)).body).toMatchObject({ key: { projectIds: [a.otherProjectId] } });
        expect((await world.call('getWorkspace', secrets.all!)).body).toMatchObject({ key: { projectIds: null } });
        const byKey = await world.call('getWorkItem', secrets.all!, { params: { workItemId: 'APAX-1' } });
        expect(byKey.body).toMatchObject({ id: there.id, key: 'APAX-1' });
        expect((await world.call('getWorkItem', secrets.all!, { params: { workItemId: 'APB-1' } })).status).toBe(404);
    });

    it('learns nothing of the other projects from a relation or a count', async () => {
        const { a } = world;
        const [there, here] = [await createWorkItem(a.ctx, { projectId: a.otherProjectId, typeId: a.typeId, title: 'Seen' }), await item(a, 'Never seen')];
        await addWorkItemRelation(a.ctx, there.id, { type: 'BLOCKS', toId: here.id });
        const relations = await world.call('listRelations', secrets.elsewhere!, { params: { workItemId: there.id } });
        expect(relations.status).toBe(200);
        expect(JSON.stringify(relations.body)).not.toContain('Never seen');
        const relate = await world.call('createRelation', secrets.elsewhere!, { params: { workItemId: there.id }, body: { type: 'RELATES', workItemId: here.id } });
        expect(relate.status).toBe(404);
        await setWorkItemCycle(a.ctx, here.id, { cycleId: a.cycleId });
        const scopeOf = async (key: string) => ((await world.call('listCycles', secrets[key]!)).body.items as { id: string; counts: { scope: number } }[]).find((c) => c.id === a.cycleId)!.counts.scope;
        expect(await scopeOf('all')).toBeGreaterThan(0);
        expect(await scopeOf('elsewhere')).toBe(0);
    });

    it('pages through the items a page at a time, and refuses a query it does not know', async () => {
        await item(world.a, 'One more');
        const first = await world.call('listWorkItems', secrets.all!, { query: '?limit=1' });
        const info = first.body.pageInfo as { nextCursor: string | null; hasNextPage: boolean };
        expect(info.hasNextPage).toBe(true);
        const second = await world.call('listWorkItems', secrets.all!, { query: `?limit=1&cursor=${encodeURIComponent(info.nextCursor!)}` });
        expect((second.body.items as { id: string }[])[0]!.id).not.toBe((first.body.items as { id: string }[])[0]!.id);
        expect((await world.call('listWorkItems', secrets.all!, { query: '?everything=1' })).status).toBe(400);
    });

    it('takes an item by its key or its id, refuses a change of nothing, and names no key where there is none', async () => {
        const { ctx } = world.a;
        const one = await item(world.a, 'By its key');
        expect(await resolveApiWorkItemId(ctx, one.key)).toBe(one.id);
        expect(await resolveApiWorkItemId(ctx, one.id)).toBe(one.id);
        await expect(resolveApiWorkItemId(ctx, 'APA-99999')).rejects.toMatchObject({ status: 404 });
        await expect(updateApiWorkItem(ctx, one.id, { fields: {}, stateId: undefined }, undefined)).rejects.toMatchObject({ status: 400, details: { reason: 'NOTHING_TO_CHANGE' } });
        await expect(getApiWorkspace(ctx)).rejects.toMatchObject({ status: 404 });
    });

    it('refuses a key of another workspace, and says a scope refusal in the audit', async () => {
        const theirs = await world.key(world.b.ctx, PM_API_KEY_SCOPES);
        expect((await world.call('listProjects', theirs)).status).toBe(404);
        const before = await world.prisma.auditLog.count({ where: { tenantId: world.a.tenantId, action: 'AUTHZ_DENIED' } });
        // The write scope holds the item's view key, so only the scope itself can refuse this read.
        const refused = await world.call('listWorkItems', secrets['pm_work_items:write']!);
        expect(refused).toMatchObject({ status: 403, why: 'SCOPE_REQUIRED' });
        expect(await world.prisma.auditLog.count({ where: { tenantId: world.a.tenantId, action: 'AUTHZ_DENIED' } })).toBe(before + 1);
    });
});
