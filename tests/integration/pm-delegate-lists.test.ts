/**
 * A work item's agent where items are listed (Islestone module 6.3b, lists),
 * against a real database as `app_user`:
 *
 *   - every read a list or a card shows carries the agent, its name in the
 *     register and where its live session stands; the public API and the
 *     agents' own tools do not;
 *   - the filter: an agent, several, any, none, beside other filters, in the
 *     timeline and the calendar as in the list, and never past what the reader
 *     may see; its options are the agents that visible items name;
 *   - My Work's "An agent asks you": the assignee and whoever handed the item
 *     over, the oldest question first, page by page, nobody else.
 */
import { PrismaClient, type DelegateSessionStatus, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';
import { WorkItemQuerySchema } from '@/app-layer/schemas/pm/work-item.schemas';
import type { RequestContext } from '@/app-layer/types';
import { createApiKey } from '@/app-layer/usecases/api-keys';
import { getAgentWorkItem } from '@/app-layer/usecases/pm/agent-reads';
import { delegateWorkItem, removeDelegate } from '@/app-layer/usecases/pm/delegate';
import { listDelegatesInUse } from '@/app-layer/usecases/pm/delegate-lists';
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { assignWorkItem, createWorkItem, deleteWorkItem, getWorkItem, getWorkItemByKey, listDeletedWorkItems, listSubItems, listWorkItems, setWorkItemState, type ListWorkItemsQuery } from '@/app-layer/usecases/pm/work-item';
import { getWorkItemCalendar } from '@/app-layer/usecases/pm/work-item-calendar';
import { getWorkItemRows } from '@/app-layer/usecases/pm/work-item-rows';
import { getWorkItemTimeline } from '@/app-layer/usecases/pm/work-item-timeline';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { serializeWorkItem, serializeWorkItemSummary } from '@/lib/pm/api/v1/serialize';
import { DELEGATE_TOOL_NAMES } from '@/lib/pm/delegate/types';
import { hashForLookup } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-dll-a-${SUITE}`;
const B = `pm-dll-b-${SUITE}`;
const TENANTS = [A, B];
const LIVE = { in: ['PENDING', 'ACTIVE', 'AWAITING_INPUT'] as DelegateSessionStatus[] };
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

const users: Record<string, string> = {};
const agents: Record<string, string> = {};
const project: Record<string, string> = {};
let orgId = '';
let typeId = '';
let doneStateId = '';

const nameOf = (key: string) => `${key} ${SUITE}`;

function as(key: string, tenantId = A, pmRole = 'OWNER', inflectRole: Role = 'OWNER', over: Partial<RequestContext> = {}): RequestContext {
    const moduleRoles = { PM: pmRole };
    return makeRequestContext(inflectRole, {
        tenantId,
        tenantSlug: tenantId,
        userId: users[key],
        heldModules: ['PM'],
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(inflectRole), moduleRoles as never),
        ...over,
    });
}
const olive = () => as('olive');
const max = () => as('max', A, 'MEMBER', 'EDITOR');
const leo = () => as('leo', A, 'MEMBER', 'EDITOR');
const vera = () => as('vera', A, 'VIEWER', 'READER');
const bea = () => as('bea', B);
/** Olive through a key that sees project one alone. */
const limited = () => as('olive', A, 'OWNER', 'OWNER', { apiKeyId: 'key-of-one-project', apiKeyModuleLimits: { PM: { projectIds: [project.one!] } } } as Partial<RequestContext>);

const newItem = (title: string, over: Record<string, unknown> = {}, by = olive()) => createWorkItem(by, { projectId: project.one!, typeId, title, ...over } as never);

/** An item of `assignee`, handed over by `by`, its session moved to `status`. */
async function handed(title: string, o: { agent?: string; assignee?: string; by?: RequestContext; status?: 'PENDING' | 'ACTIVE' | 'AWAITING_INPUT'; over?: Record<string, unknown> } = {}) {
    const by = o.by ?? olive();
    const item = await newItem(title, { assigneeId: users[o.assignee ?? 'max'], ...o.over }, by.tenantId === A ? olive() : by);
    await delegateWorkItem(by, item.id, { agentId: agents[o.agent ?? 'helper']! });
    if (o.status && o.status !== 'PENDING') await move(item.id, o.status);
    return item;
}
async function move(itemId: string, status: DelegateSessionStatus): Promise<void> {
    const now = new Date();
    const live = await prisma.delegateSession.findFirstOrThrow({ where: { workItemId: itemId, status: LIVE } });
    await prisma.delegateSession.update({ where: { id: live.id }, data: { status, pickedUpAt: live.pickedUpAt ?? now, lastSignAt: now } });
}
const titles = async (by: RequestContext, query: ListWorkItemsQuery) => (await listWorkItems(by, { limit: 100, ...query })).items.map((i) => i.title);
const glance = (agent: string, status: string | null) => ({ agentId: agents[agent], name: nameOf(agent), status });
const asking = (query: ListWorkItemsQuery = {}): ListWorkItemsQuery => ({ agentAsks: 'me', order: 'asked', ...query });

describeFn('a work item’s agent in lists', () => {
    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = TENANTS.join(',');
        orgId = (await prisma.organization.create({ data: { name: `pm-dll-${SUITE}`, slug: `pm-dll-${SUITE}` } })).id;
        await prisma.tenant.createMany({ data: TENANTS.map((id) => ({ id, name: id, slug: id, organizationId: orgId })) });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        const people: Array<[string, string, Role]> = [['olive', A, 'OWNER'], ['max', A, 'EDITOR'], ['vera', A, 'READER'], ['leo', A, 'EDITOR'], ['bea', B, 'OWNER']];
        for (const [key, tenantId, role] of people) {
            const email = `pm-dll-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: nameOf(key) } })).id;
            await prisma.tenantMembership.create({ data: { tenantId, userId: users[key]!, role } });
        }
        for (const [key, tenantId, owner] of [['helper', A, 'olive'], ['second', A, 'max'], ['theirs', B, 'bea']] as const) {
            const aiSystem = await prisma.aiSystem.create({ data: { tenantId, name: `Host ${key} ${SUITE}`, ownerUserId: users[owner]! } });
            const agent = await prisma.registeredAgent.create({
                data: {
                    tenantId,
                    aiSystemId: aiSystem.id,
                    name: nameOf(key),
                    autonomyLevel: 2,
                    dataAccessScope: 'READ_TENANT_DATA',
                    reversibility: 'REVERSIBLE',
                    provenance: 'FIRST_PARTY',
                    ownerUserId: users[owner]!,
                    status: 'ACTIVE',
                    riskTier: 'LOW',
                    riskTierScoredAt: new Date(),
                },
            });
            agents[key] = agent.id;
            await prisma.registeredAgentTool.createMany({ data: DELEGATE_TOOL_NAMES.map((toolName) => ({ tenantId, agentId: agent.id, toolName, grantedByUserId: users[owner]! })) });
            await createApiKey(tenantId === A ? olive() : bea(), { name: `key ${key}`, scopes: ['mcp:read', 'mcp:propose', 'pm:read', 'pm_work_items:read'], agentId: agent.id } as never);
        }
        for (const [name, keyPrefix, by] of [['one', 'DLA', olive()], ['two', 'DLB', olive()], ['theirs', 'DLX', bea()]] as const) {
            const teamId = (await createTeam(by, { name: `Team ${name}` })).id;
            project[name] = (await createProject(by, { teamId, name: `Project ${name}`, keyPrefix })).id;
            if (name === 'one') doneStateId = (await prisma.workflowState.findFirstOrThrow({ where: { tenantId: A, teamId, category: 'DONE' } })).id;
        }
        typeId = (await listWorkItemTypes(olive()))[0]!.id;
    });

    afterEach(async () => {
        // Each test's items leave the lists with it, and their sessions end.
        await prisma.workItem.updateMany({ where: { tenantId: { in: TENANTS }, deletedAt: null }, data: { deletedAt: new Date() } });
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        const mine = { where: { tenantId: { in: TENANTS } } };
        await deleteAuditRowsForTenants(prisma, TENANTS);
        await prisma.registeredAgentTool.deleteMany(mine);
        await prisma.tenantApiKey.deleteMany(mine);
        await prisma.registeredAgent.deleteMany(mine);
        await prisma.aiSystem.deleteMany(mine);
        await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
        await prisma.notification.deleteMany(mine);
        await prisma.notificationOutbox.deleteMany(mine);
        await prisma.workItem.updateMany({ ...mine, data: { assigneeId: null } });
        await prisma.tenantMembership.deleteMany(mine);
        await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        const uids = Object.values(users);
        await deleteAuditRowsForUsers(prisma, uids);
        await prisma.user.deleteMany({ where: { id: { in: uids } } });
        await prisma.$disconnect();
    });

    describe('the row', () => {
        it('names the agent and where its session stands, on every read a view shows', async () => {
            const parent = await newItem('Parent');
            expect(parent.delegate).toBeNull();
            const item = await handed('Boards', { over: { parentId: parent.id } });
            const plain = await newItem('Nobody’s');

            const rows = async () => new Map((await listWorkItems(vera(), { limit: 100 })).items.map((i) => [i.id, i.delegate]));
            expect(await rows()).toEqual(new Map([[parent.id, null], [plain.id, null], [item.id, glance('helper', 'PENDING')]]));
            await move(item.id, 'ACTIVE');
            expect((await rows()).get(item.id)).toEqual(glance('helper', 'ACTIVE'));
            await move(item.id, 'AWAITING_INPUT');

            const asks = glance('helper', 'AWAITING_INPUT');
            expect((await getWorkItem(vera(), item.id)).delegate).toEqual(asks);
            expect((await getWorkItemByKey(vera(), item.key)).item.delegate).toEqual(asks);
            expect((await listSubItems(vera(), parent.id)).items.map((i) => i.delegate)).toEqual([asks]);
            expect((await getWorkItemRows(vera(), [item.id, plain.id])).rows).toEqual([expect.objectContaining({ id: item.id, delegate: asks }), expect.objectContaining({ id: plain.id, delegate: null })]);

            // Once it ends, the agent stays on the item with nothing live.
            await prisma.delegateSession.updateMany({ where: { workItemId: item.id }, data: { status: 'COMPLETE', endReason: 'FINISHED', endedAt: new Date() } });
            expect((await rows()).get(item.id)).toEqual(glance('helper', null));
        });

        it('a write answers it, and taking the assignee away takes the agent', async () => {
            const item = await handed('Reassigned', { status: 'ACTIVE' });
            expect((await assignWorkItem(olive(), item.id, { assigneeId: users.leo! })).delegate).toEqual(glance('helper', null));
            expect((await assignWorkItem(olive(), item.id, { assigneeId: null })).delegate).toBeNull();
        });

        it('has no name once the agent left the register', async () => {
            const item = await handed('Left', { agent: 'second' });
            await prisma.registeredAgent.update({ where: { id: agents.second! }, data: { deletedAt: new Date() } });
            try {
                expect((await getWorkItem(olive(), item.id)).delegate).toEqual({ agentId: agents.second, name: null, status: 'PENDING' });
                expect(await listDelegatesInUse(olive())).toEqual([{ id: agents.second, name: null }]);
            } finally {
                await prisma.registeredAgent.update({ where: { id: agents.second! }, data: { deletedAt: null } });
            }
        });

        it('never carries the bare id, and the public API and the agents’ tools answer nothing of it', async () => {
            const item = await handed('Private', { status: 'ACTIVE' });
            const [row] = (await listWorkItems(olive(), {})).items;
            const detail = await getWorkItem(olive(), item.id);
            for (const one of [row!, detail]) expect(one).not.toHaveProperty('delegateAgentId');
            await deleteWorkItem(olive(), item.id);
            expect((await listDeletedWorkItems(olive())).rows.find((r) => r.id === item.id)).not.toHaveProperty('delegateAgentId');

            const other = await handed('Private too', { status: 'ACTIVE' });
            for (const out of [serializeWorkItemSummary(row!), serializeWorkItem(detail as never), await getAgentWorkItem(limited(), other.id)]) {
                const text = JSON.stringify(out);
                expect(text).not.toMatch(/delegate/i);
                expect(text).not.toContain(agents.helper);
                expect(text).not.toContain(nameOf('helper'));
            }
        });
    });

    describe('the filter', () => {
        it('takes an agent, several, any and none, alone and together', async () => {
            await handed('H');
            await handed('S', { agent: 'second' });
            await newItem('N');
            const by = (delegate: string, over: ListWorkItemsQuery = {}) => titles(vera(), { delegate, ...over });
            expect(await by(agents.helper!)).toEqual(['H']);
            expect(await by(`${agents.helper},${agents.second}`)).toEqual(['H', 'S']);
            expect(await by('any')).toEqual(['H', 'S']);
            expect(await by('none')).toEqual(['N']);
            expect(await by(`none,${agents.second}`)).toEqual(['S', 'N']);
            expect(await by('any,none')).toEqual(['H', 'S', 'N']);
            expect(await by(`any,${agents.second}`)).toEqual(['H', 'S']);
            expect(await by('no-such-agent')).toEqual([]);
        });

        it('narrows beside the other filters, page by page', async () => {
            for (const n of [1, 2, 3]) await handed(`Mine ${n}`);
            await handed('Leo’s', { assignee: 'leo' });
            const query = { delegate: agents.helper!, assigneeId: users.max!, limit: 2 };
            const first = await listWorkItems(olive(), query);
            const next = await listWorkItems(olive(), { ...query, cursor: first.pageInfo.nextCursor });
            expect([...first.items, ...next.items].map((i) => i.title)).toEqual(['Mine 1', 'Mine 2', 'Mine 3']);
            expect(next.pageInfo).toEqual({ hasNextPage: false });
        });

        it('holds in the timeline and the calendar as in the list', async () => {
            const dates = { startDate: '2027-03-01', dueDate: '2027-03-05' };
            await handed('Planned', { over: dates });
            await newItem('Undelegated', dates);
            const timeline = await getWorkItemTimeline(olive(), { delegate: 'any' });
            expect(timeline.rows.map((r) => r.title)).toEqual(['Planned']);
            const calendar = await getWorkItemCalendar(olive(), { delegate: agents.helper, from: '2027-03-01', to: '2027-03-31' } as never);
            expect(calendar.items.map((r) => r.title)).toEqual(['Planned']);
        });

        it('never reaches past what the reader may see', async () => {
            await handed('Seen');
            await handed('Hidden', { agent: 'second', over: { projectId: project.two } });
            expect(await titles(olive(), { delegate: 'any' })).toEqual(['Seen', 'Hidden']);
            expect(await titles(limited(), { delegate: 'any' })).toEqual(['Seen']);
            expect(await titles(limited(), { delegate: agents.second! })).toEqual([]);
            expect(await listDelegatesInUse(limited())).toEqual([{ id: agents.helper, name: nameOf('helper') }]);
        });
    });

    describe('the agents in use', () => {
        const ids = async (by: RequestContext) => (await listDelegatesInUse(by)).map((a) => a.id);

        it('are those live items name, by name, for every reader', async () => {
            expect(await listDelegatesInUse(vera())).toEqual([]);
            const second = await handed('S', { agent: 'second' });
            await handed('H 1');
            await handed('H 2');
            expect(await listDelegatesInUse(vera())).toEqual([{ id: agents.helper, name: nameOf('helper') }, { id: agents.second, name: nameOf('second') }]);
            await removeDelegate(olive(), second.id);
            expect(await ids(vera())).toEqual([agents.helper]);
        });

        it('leave out deleted items and archived projects, as the lists do', async () => {
            const gone = await handed('Deleted');
            await deleteWorkItem(olive(), gone.id);
            await handed('Archived', { agent: 'second', over: { projectId: project.two } });
            expect(await ids(olive())).toEqual([agents.second]);
            await setProjectArchived(olive(), project.two!, true);
            try {
                expect(await ids(olive())).toEqual([]);
                expect(await titles(olive(), { delegate: 'any' })).toEqual([]);
            } finally {
                await setProjectArchived(olive(), project.two!, false);
            }
        });

        it('are the workspace’s own', async () => {
            await handed('Ours');
            await handed('Theirs', { agent: 'theirs', assignee: 'bea', by: bea(), over: { projectId: project.theirs, typeId: (await listWorkItemTypes(bea()))[0]!.id } });
            expect(await ids(olive())).toEqual([agents.helper]);
            expect(await ids(bea())).toEqual([agents.theirs]);
            expect(await titles(bea(), { delegate: agents.helper! })).toEqual([]);
        });
    });

    describe('“An agent asks you”', () => {
        it('is the assignee’s and the starter’s, and nobody else’s', async () => {
            // Max's, handed over by Olive: both are asked. Leo's own: only Leo.
            await handed('Both', { status: 'AWAITING_INPUT' });
            await handed('Leo’s', { assignee: 'leo', by: leo(), status: 'AWAITING_INPUT' });
            await handed('Working', { status: 'ACTIVE' });
            await handed('Not started');
            expect(await titles(max(), asking())).toEqual(['Both']);
            expect(await titles(olive(), asking())).toEqual(['Both']);
            expect(await titles(leo(), asking())).toEqual(['Leo’s']);
            expect(await titles(vera(), asking())).toEqual([]);
        });

        it('puts the oldest open question first and keeps its place while more are asked', async () => {
            const [a, b, c] = [await handed('A'), await handed('B'), await handed('C')];
            for (const item of [b, a, c]) await move(item.id, 'AWAITING_INPUT');
            await move(b.id, 'AWAITING_INPUT');
            expect(await titles(max(), asking())).toEqual(['B', 'A', 'C']);
            // Answered, and asking again: a new question goes to the end.
            await move(b.id, 'ACTIVE');
            expect(await titles(max(), asking())).toEqual(['A', 'C']);
            await move(b.id, 'AWAITING_INPUT');
            expect(await titles(max(), asking())).toEqual(['A', 'C', 'B']);
        });

        it('pages without losing or repeating a row, also between two of one moment', async () => {
            const made = [];
            for (const n of [1, 2, 3, 4, 5]) made.push(await handed(`Q${n}`, { status: 'AWAITING_INPUT' }));
            const at = new Date('2026-12-01T10:00:00.000Z');
            await prisma.delegateSession.updateMany({ where: { workItemId: { in: made.map((m) => m.id) } }, data: { waitsSince: at } });
            const seen: string[] = [];
            let cursor: string | undefined;
            do {
                const page = await listWorkItems(max(), asking({ limit: 2, cursor }));
                expect(page.items.length).toBeLessThanOrEqual(2);
                expect(page.items.every((i) => i.delegate?.status === 'AWAITING_INPUT')).toBe(true);
                seen.push(...page.items.map((i) => i.title));
                cursor = page.pageInfo.nextCursor;
            } while (cursor);
            expect([...seen].sort()).toEqual(['Q1', 'Q2', 'Q3', 'Q4', 'Q5']);
        });

        it('leaves with the session: closed, reassigned, deleted', async () => {
            const [closed, moved, deleted] = [await handed('Closed', { status: 'AWAITING_INPUT' }), await handed('Moved', { status: 'AWAITING_INPUT' }), await handed('Deleted', { status: 'AWAITING_INPUT' })];
            await setWorkItemState(olive(), closed.id, { stateId: doneStateId });
            await assignWorkItem(olive(), moved.id, { assigneeId: users.leo! });
            await deleteWorkItem(olive(), deleted.id);
            for (const by of [olive(), max(), leo()]) expect(await titles(by, asking())).toEqual([]);
            // The time belongs to the waiting alone.
            expect(await prisma.delegateSession.count({ where: { tenantId: A, status: { not: 'AWAITING_INPUT' }, waitsSince: { not: null } } })).toBe(0);
        });

        it('takes the other filters and the reader’s visibility', async () => {
            await handed('Seen', { status: 'AWAITING_INPUT', over: { priority: 'HIGH' } });
            await handed('Hidden', { status: 'AWAITING_INPUT', over: { projectId: project.two } });
            expect(await titles(olive(), asking())).toEqual(['Seen', 'Hidden']);
            expect(await titles(limited(), asking())).toEqual(['Seen']);
            expect(await titles(olive(), asking({ priority: 'LOW' }))).toEqual([]);
            expect(await titles(olive(), asking({ q: 'hidden' }))).toEqual(['Hidden']);
            expect(await titles(bea(), asking())).toEqual([]);
            // As any filter, it also stands in the list's other orders.
            expect(await titles(olive(), { agentAsks: 'me' })).toEqual(['Seen', 'Hidden']);
        });

        it('has an order of its own, and only it', async () => {
            await expect(listWorkItems(olive(), { order: 'asked' })).rejects.toMatchObject({ status: 400 });
            await expect(listWorkItems(olive(), asking({ cursor: 'nonsense' }))).rejects.toMatchObject({ status: 400 });
            expect(WorkItemQuerySchema.safeParse({ agentAsks: 'me', order: 'asked' }).success).toBe(true);
            expect(WorkItemQuerySchema.safeParse({ agentAsks: users.max }).success).toBe(false);
        });
    });

    it('the database holds the time of a waiting session, and only of one', async () => {
        const item = await handed('Held', { status: 'AWAITING_INPUT' });
        await expect(prisma.delegateSession.updateMany({ where: { workItemId: item.id }, data: { waitsSince: null } })).rejects.toThrow(/DelegateSession_waits_since/);
    });
});
