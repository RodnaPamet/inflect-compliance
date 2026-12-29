/**
 * An agent as a work item's delegate (Islestone module 6.3a; its ADR 0003),
 * against a real database as `app_user`, the agent's side through the REAL
 * `/api/mcp` route with real keys:
 *
 *   - a person stays the assignee: an unassigned item becomes the person's who
 *     hands it over, and one whose assignee is taken away loses its agent;
 *   - only a signed-in person who may, and only to an agent that could work:
 *     active, not stopped, granted the three session tools, holding a key;
 *   - one live session per item, in the database; an ended one is frozen and an
 *     entry is written once;
 *   - whatever changes the item ends the session: another assignee, another
 *     agent, closing it, deleting it;
 *   - the agent reads and writes its own sessions alone, as its key sees the
 *     item; its words are encrypted, refused with a secret in them, and in no
 *     audit entry;
 *   - the job ends what fell silent, what a stopped agent still holds and what
 *     somebody started who may no longer; a question waits;
 *   - a run is never offered the session tools.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';
import { POST } from '@/app/api/mcp/route';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { DelegateRepository } from '@/app-layer/repositories/pm/DelegateRepository';
import type { RequestContext } from '@/app-layer/types';
import { createApiKey } from '@/app-layer/usecases/api-keys';
import { readModuleAgents } from '@/app-layer/usecases/module-agents';
import { delegateWorkItem, getWorkItemDelegate, listDelegateOptions, promptDelegate, removeDelegate, stopDelegate } from '@/app-layer/usecases/pm/delegate';
import { starterContext } from '@/app-layer/usecases/pm/delegate-shared';
import { reportDelegatedWork, sweepDelegateSessions } from '@/app-layer/usecases/pm/delegated-work';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { assignWorkItem, createWorkItem, deleteWorkItem, getWorkItem, setWorkItemState } from '@/app-layer/usecases/pm/work-item';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { removeTenantMember } from '@/app-layer/usecases/tenant-admin';
import { resolveMcpInvocation } from '@/lib/mcp/auth';
import { MCP_MODULE_PERSON_TOOL_NAMES } from '@/lib/mcp/tool-catalogue';
import { listReadToolDescriptors, runReadTool } from '@/lib/mcp/tools/registry';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { DELEGATE_TOOL_NAMES } from '@/lib/pm/delegate/types';
import { hashForLookup } from '@/lib/security/encryption';

/** Every change notice published, oldest first. */
const mockNotices: Array<Record<string, unknown>> = [];
jest.mock('@/lib/pm/live/publish', () => ({
    ...jest.requireActual('@/lib/pm/live/publish'),
    publishChangeNotices: async (_tenantId: string, notices: Array<Record<string, unknown>>) => {
        mockNotices.push(...notices);
        return true;
    },
}));

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-dlg-a-${SUITE}`;
const B = `pm-dlg-b-${SUITE}`;
const TENANTS = [A, B];
const [LIST, GET_ONE, REPORT] = DELEGATE_TOOL_NAMES;
const PERSON_TOOL_NAMES: readonly string[] = MCP_MODULE_PERSON_TOOL_NAMES.PM;
const SCOPES = ['mcp:read', 'mcp:propose', 'pm:read', 'pm_work_items:read'];
const MINUTE = 60_000;
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

const users: Record<string, string> = {};
const agents: Record<string, string> = {};
const project: Record<string, string> = {};
let orgId = '';
let typeId = '';
let doneStateId = '';
/** The helper's key, and the second agent's. */
let token = '';
let token2 = '';

const nameOf = (key: string) => `${key} ${SUITE}`;

function as(key: string, tenantId = A, pmRole = 'OWNER', inflectRole: Role = 'OWNER'): RequestContext {
    const moduleRoles = { PM: pmRole };
    return makeRequestContext(inflectRole, {
        tenantId,
        tenantSlug: tenantId,
        userId: users[key],
        heldModules: ['PM'],
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(inflectRole), moduleRoles as never),
    });
}
const olive = () => as('olive');
const max = () => as('max', A, 'MEMBER', 'EDITOR');
const vera = () => as('vera', A, 'VIEWER', 'READER');

async function mint(agentKey: string, projectIds?: string[], by = olive()): Promise<{ id: string; plaintext: string }> {
    const input = { name: `key ${randomUUID().slice(0, 6)}`, scopes: SCOPES, agentId: agents[agentKey], ...(projectIds ? { moduleLimits: { PM: { projectIds } } } : {}) };
    const { id, plaintext } = await createApiKey(by, input as never);
    return { id, plaintext };
}

interface Reply {
    result?: { isError?: boolean; content?: Array<{ text: string }>; tools?: Array<{ name: string; annotations?: Record<string, boolean> }> };
    error?: { code: number; message: string; data?: unknown };
}
async function rpc(key: string, method: string, params?: unknown): Promise<Reply> {
    const req = new NextRequest('http://localhost/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) }),
    });
    const res = await POST(req, { params: Promise.resolve({}) } as never);
    expect(res.status).toBe(200);
    return (await res.json()) as Reply;
}
interface Work {
    sessionId: string;
    status: string;
    endReason?: string;
    entries?: Array<{ seq: number; kind: string; from: unknown; text: string; proposalId: string | null }>;
    workItem?: { key: string; descriptionText: string };
    items?: Array<{ sessionId: string; status: string; workItem: { key: string } }>;
    hidden?: number;
    seq?: number;
}
async function tool(key: string, name: string, args: unknown = {}): Promise<Work> {
    const reply = await rpc(key, 'tools/call', { name, arguments: args });
    if (reply.error || reply.result?.isError) throw new Error(`${name}: ${JSON.stringify(reply)}`);
    return JSON.parse(reply.result!.content![0]!.text) as Work;
}
/** What a refused call says. */
async function refusedWith(key: string, name: string, args: unknown): Promise<string> {
    const reply = await rpc(key, 'tools/call', { name, arguments: args });
    expect(reply.error !== undefined || reply.result?.isError === true).toBe(true);
    return JSON.stringify(reply);
}
const report = (sessionId: string, kind: string, text: string, over: Record<string, unknown> = {}, key = token) => tool(key, REPORT, { sessionId, kind, text, ...over });

const newItem = (title: string, over: Record<string, unknown> = {}, by = olive()) => createWorkItem(by, { projectId: project.one!, typeId, title, ...over } as never);
const reason = (code: string) => ({ details: expect.objectContaining({ reason: code }) });
const liveOf = async (itemId: string) => (await prisma.delegateSession.findFirst({ where: { workItemId: itemId, status: { in: ['PENDING', 'ACTIVE', 'AWAITING_INPUT'] } } }))!;
const lastOf = async (itemId: string) => prisma.delegateSession.findFirstOrThrow({ where: { workItemId: itemId }, orderBy: { createdAt: 'desc' } });
/** An item handed to an agent, and the session it began. */
async function handed(title: string, agentKey = 'helper', by = olive(), text?: string) {
    const item = await newItem(title);
    const answer = await delegateWorkItem(by, item.id, { agentId: agents[agentKey]!, text });
    return { item, sessionId: answer.sessions[0]!.id };
}
const trail = (entityId: string) => prisma.auditLog.findMany({ where: { tenantId: A, entityId }, orderBy: { createdAt: 'asc' }, select: { action: true, userId: true, actorType: true, details: true, detailsJson: true, metadataJson: true } });
const sweeper = (tenantId = A) => buildTenantSystemJobContext({ tenantId, job: 'pm-delegate-session-sweep' });

describeFn('an agent as a work item’s delegate', () => {
    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = TENANTS.join(',');
        orgId = (await prisma.organization.create({ data: { name: `pm-dlg-${SUITE}`, slug: `pm-dlg-${SUITE}` } })).id;
        await prisma.tenant.createMany({ data: TENANTS.map((id) => ({ id, name: id, slug: id, organizationId: orgId })) });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        const people: Array<[string, string, Role]> = [['olive', A, 'OWNER'], ['max', A, 'EDITOR'], ['vera', A, 'READER'], ['leo', A, 'EDITOR'], ['bea', B, 'OWNER']];
        for (const [key, tenantId, role] of people) {
            const email = `pm-dlg-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: nameOf(key) } })).id;
            await prisma.tenantMembership.create({ data: { tenantId, userId: users[key]!, role } });
        }
        const reads = ['pm_get_work_item', 'pm_propose_comment'];
        const register: Array<[string, string, string, readonly string[]]> = [
            ['helper', A, 'olive', [...DELEGATE_TOOL_NAMES, ...reads]],
            ['second', A, 'max', DELEGATE_TOOL_NAMES],
            // Reads work items and has no session tools; and one with the tools and no key.
            ['reader', A, 'olive', reads],
            ['keyless', A, 'olive', DELEGATE_TOOL_NAMES],
            ['theirs', B, 'bea', DELEGATE_TOOL_NAMES],
        ];
        for (const [key, tenantId, owner, tools] of register) {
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
            await prisma.registeredAgentTool.createMany({ data: tools.map((toolName) => ({ tenantId, agentId: agent.id, toolName, grantedByUserId: users[owner]! })) });
        }
        for (const [name, keyPrefix, by] of [['one', 'DLA', olive()], ['two', 'DLB', olive()], ['theirs', 'DLX', as('bea', B)]] as const) {
            const teamId = (await createTeam(by, { name: `Team ${name}` })).id;
            project[name] = (await createProject(by, { teamId, name: `Project ${name}`, keyPrefix })).id;
            if (name === 'one') doneStateId = (await prisma.workflowState.findFirstOrThrow({ where: { tenantId: A, teamId, category: 'DONE' } })).id;
        }
        typeId = (await listWorkItemTypes(olive()))[0]!.id;
        token = (await mint('helper')).plaintext;
        token2 = (await mint('second')).plaintext;
        await mint('reader');
        await mint('theirs', undefined, as('bea', B));
    });

    afterEach(async () => {
        // Each test's sessions end with it, so none meets another's.
        await prisma.delegateSession.updateMany({ where: { tenantId: { in: TENANTS }, status: { in: ['PENDING', 'ACTIVE', 'AWAITING_INPUT'] } }, data: { status: 'COMPLETE', endReason: 'FINISHED', endedAt: new Date() } });
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        const mine = { where: { tenantId: { in: TENANTS } } };
        await deleteAuditRowsForTenants(prisma, TENANTS);
        await prisma.agentProposal.deleteMany(mine);
        await prisma.agentKillSwitch.deleteMany(mine);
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

    it('handed over, picked up, asked, answered and finished', async () => {
        const item = await newItem('Order the boards', { description: 'Three boards for floor 2' });
        const before = item.version;
        const given = await delegateWorkItem(max(), item.id, { agentId: agents.helper!, text: '<b>Order</b> what the drawing asks for' });
        expect(given.delegate).toEqual({ id: agents.helper, name: nameOf('helper'), ready: true });
        expect(given.affordances).toEqual({ delegate: true, steer: true, decide: true });
        const [session] = given.sessions;
        expect(session).toMatchObject({ status: 'PENDING', startedByUserId: users.max, pickedUpAt: null, endedAt: null, agent: { id: agents.helper, name: nameOf('helper') } });
        expect(session!.entries).toEqual([expect.objectContaining({ seq: 1, kind: 'PROMPT', authorUserId: users.max, text: 'Order what the drawing asks for' })]);
        // Nobody was assigned, so whoever handed it over answers for it.
        const row = await prisma.workItem.findUniqueOrThrow({ where: { id: item.id } });
        expect(row).toMatchObject({ assigneeId: users.max, delegateAgentId: agents.helper });
        expect(row.version).toBeGreaterThan(before);

        const held = await tool(token, LIST);
        expect(held).toMatchObject({ hidden: 0, items: [{ sessionId: session!.id, status: 'PENDING', workItem: { key: item.key } }] });
        expect(await refusedWith(token, REPORT, { sessionId: session!.id, kind: 'THOUGHT', text: 'Too soon' })).toContain('Read this agent session before you report on it.');
        const work = await tool(token, GET_ONE, { sessionId: session!.id });
        expect(work).toMatchObject({ status: 'ACTIVE', workItem: { key: item.key, descriptionText: 'Three boards for floor 2' } });
        expect(work.entries).toEqual([expect.objectContaining({ kind: 'PROMPT', from: { userId: users.max } })]);

        expect(await report(session!.id, 'THOUGHT', 'The drawing asks for three.')).toMatchObject({ status: 'ACTIVE', seq: 2 });
        expect(await report(session!.id, 'QUESTION', 'Which supplier?')).toMatchObject({ status: 'AWAITING_INPUT', seq: 3 });
        // A thought while it waits leaves the question open.
        expect(await report(session!.id, 'THOUGHT', 'Two suppliers have them.')).toMatchObject({ status: 'AWAITING_INPUT' });
        const answered = await promptDelegate(max(), item.id, { text: 'The first one' });
        expect(answered.sessions[0]).toMatchObject({ status: 'ACTIVE' });
        expect((await tool(token, GET_ONE, { sessionId: session!.id })).entries!.map((e) => e.kind)).toEqual(['PROMPT', 'THOUGHT', 'QUESTION', 'THOUGHT', 'PROMPT']);
        expect(await report(session!.id, 'RESPONSE', 'Ordered, due on Friday.')).toMatchObject({ status: 'COMPLETE', seq: 6 });

        const seen = await getWorkItemDelegate(vera(), item.id);
        expect(seen.delegate).toMatchObject({ id: agents.helper });
        expect(seen.affordances).toEqual({ delegate: false, steer: false, decide: false });
        expect(seen.sessions[0]).toMatchObject({ status: 'COMPLETE', endReason: 'FINISHED', endedByUserId: null, earlierEntries: 0 });
        expect(seen.sessions[0]!.entries.at(-1)).toMatchObject({ kind: 'RESPONSE', text: 'Ordered, due on Friday.', authorUserId: null });

        // An ended session says so to its agent, and takes nothing more.
        expect(await tool(token, GET_ONE, { sessionId: session!.id })).toEqual(expect.objectContaining({ status: 'COMPLETE', endReason: 'FINISHED' }));
        expect(await refusedWith(token, REPORT, { sessionId: session!.id, kind: 'THOUGHT', text: 'One more' })).toContain('This agent session has ended.');
        await expect(promptDelegate(max(), item.id, { text: 'Thanks' })).rejects.toMatchObject(reason('DELEGATE_NOT_WORKING'));
        // The agent stays the item's delegate, and may be handed it again.
        expect((await delegateWorkItem(max(), item.id, { agentId: agents.helper! })).sessions.map((s) => s.status)).toEqual(['PENDING', 'COMPLETE']);

        // At rest: sealed. In the trail: the agent and the session by id, and nobody's words.
        const raw = await prisma.$queryRaw<Array<{ entryText: string }>>`SELECT "entryText" FROM "pm"."DelegateEntry" WHERE "sessionId" = ${session!.id}`;
        expect(raw).toHaveLength(6);
        for (const { entryText } of raw) expect(entryText).toMatch(/^v[12]:/);
        const written = await trail(item.id);
        expect(written.map((r) => r.action)).toEqual(expect.arrayContaining(['WORK_ITEM_ASSIGNED', 'WORK_ITEM_DELEGATED', 'WORK_ITEM_DELEGATE_SESSION_ENDED']));
        const ended = written.find((r) => r.action === 'WORK_ITEM_DELEGATE_SESSION_ENDED')!;
        expect(ended.metadataJson).toMatchObject({ delegateAgentId: agents.helper, delegateSessionId: session!.id, status: 'COMPLETE', endReason: 'FINISHED' });
        const words = JSON.stringify(written);
        for (const said of ['drawing', 'supplier', 'Friday', 'first one']) expect(words).not.toContain(said);
    });

    it('offers the agents that could work now, and hands work to no other', async () => {
        const names = async (by = olive()) => (await listDelegateOptions(by)).map((o) => o.name);
        expect(await names()).toEqual([nameOf('helper'), nameOf('second')].sort());
        expect((await listDelegateOptions(max())).find((o) => o.id === agents.second)).toEqual({ id: agents.second, name: nameOf('second'), ownerUserId: users.max, runsHere: false });
        await expect(listDelegateOptions(vera())).rejects.toMatchObject({ status: 403 });

        const item = await newItem('Nobody to hand this to');
        for (const key of ['reader', 'keyless', 'theirs']) {
            await expect(delegateWorkItem(olive(), item.id, { agentId: agents[key]! })).rejects.toMatchObject(reason('DELEGATE_NOT_AVAILABLE'));
        }
        await prisma.registeredAgent.update({ where: { id: agents.second }, data: { status: 'SUSPENDED' } });
        expect(await names()).toEqual([nameOf('helper')]);
        await prisma.registeredAgent.update({ where: { id: agents.second }, data: { status: 'ACTIVE' } });

        const kill = await prisma.agentKillSwitch.create({ data: { tenantId: A, agentId: agents.helper, reason: 'Drill', engagedByUserId: users.olive! } });
        expect(await names()).toEqual([nameOf('second')]);
        await expect(delegateWorkItem(olive(), item.id, { agentId: agents.helper! })).rejects.toMatchObject(reason('DELEGATE_NOT_AVAILABLE'));
        await prisma.agentKillSwitch.delete({ where: { id: kill.id } });
        expect(await prisma.workItem.findUniqueOrThrow({ where: { id: item.id } })).toMatchObject({ assigneeId: null, delegateAgentId: null });
    });

    it('reads an agent’s name and standing by its id, and none that left the register', async () => {
        const read = () => runInPmReadContext(olive(), async (db) => Object.fromEntries([...(await readModuleAgents(db, olive(), [agents.helper!, agents.second!, agents.theirs!, 'nobody'])).values()].map((a) => [a.id, a.standing])));
        expect(await read()).toEqual({ [agents.helper!]: 'READY', [agents.second!]: 'READY' });
        const kill = await prisma.agentKillSwitch.create({ data: { tenantId: A, agentId: agents.helper, reason: 'Drill', engagedByUserId: users.olive! } });
        await prisma.registeredAgent.update({ where: { id: agents.second }, data: { status: 'SUSPENDED' } });
        expect(await read()).toEqual({ [agents.helper!]: 'STOPPED', [agents.second!]: 'NOT_ACTIVE' });
        await prisma.agentKillSwitch.delete({ where: { id: kill.id } });
        await prisma.registeredAgent.update({ where: { id: agents.second }, data: { status: 'ACTIVE', deletedAt: new Date() } });
        expect(await read()).toEqual({ [agents.helper!]: 'READY' });
        await prisma.registeredAgent.update({ where: { id: agents.second }, data: { deletedAt: null } });
    });

    it('is a signed-in person’s to do, on an open item, once per agent, at the version they read', async () => {
        const item = await newItem('Whose hands');
        await expect(delegateWorkItem(vera(), item.id, { agentId: agents.helper! })).rejects.toMatchObject({ status: 403 });
        for (const actor of [{ apiKeyId: 'k1' }, { apiKeyId: 'k1', agentId: agents.second }]) {
            await expect(delegateWorkItem({ ...olive(), ...actor }, item.id, { agentId: agents.helper! })).rejects.toMatchObject({ status: 403 });
        }
        await expect(delegateWorkItem(olive(), item.id, { agentId: agents.helper!, text: 'x'.repeat(8001) })).rejects.toMatchObject(reason('DELEGATE_TEXT_TOO_LONG'));
        await expect(delegateWorkItem(olive(), item.id, { agentId: agents.helper! }, item.version + 7)).rejects.toMatchObject({ status: 409 });
        expect(await prisma.delegateSession.count({ where: { workItemId: item.id } })).toBe(0);

        await delegateWorkItem(olive(), item.id, { agentId: agents.helper! }, item.version);
        await expect(delegateWorkItem(max(), item.id, { agentId: agents.helper! })).rejects.toMatchObject(reason('ALREADY_DELEGATED'));
        await expect(promptDelegate(vera(), item.id, { text: 'Hurry' })).rejects.toMatchObject({ status: 403 });
        await expect(promptDelegate(max(), item.id, { text: ' <i></i> ' })).rejects.toMatchObject(reason('DELEGATE_TEXT_EMPTY'));

        const closed = await newItem('Done with');
        await setWorkItemState(olive(), closed.id, { stateId: doneStateId });
        await expect(delegateWorkItem(olive(), closed.id, { agentId: agents.helper! })).rejects.toMatchObject(reason('DELEGATE_ITEM_CLOSED'));
        // Another workspace finds no such item.
        await expect(getWorkItemDelegate(as('bea', B), item.id)).rejects.toMatchObject({ status: 404 });
        await expect(delegateWorkItem(as('bea', B), item.id, { agentId: agents.theirs! })).rejects.toMatchObject({ status: 404 });
    });

    it('a person stops the agent, takes it off, or puts another on', async () => {
        const { item, sessionId } = await handed('Stop and start');
        const stopped = await stopDelegate(max(), item.id);
        expect(stopped.delegate).toMatchObject({ id: agents.helper });
        expect(stopped.sessions[0]).toMatchObject({ id: sessionId, status: 'COMPLETE', endReason: 'ENDED_BY_PERSON', endedByUserId: users.max });
        await expect(stopDelegate(max(), item.id)).rejects.toMatchObject(reason('DELEGATE_NOT_WORKING'));

        // The same agent again leaves the item as it is, and still asks for the version the person read.
        const { version: now } = await getWorkItem(olive(), item.id);
        await expect(delegateWorkItem(olive(), item.id, { agentId: agents.helper! }, now - 1)).rejects.toMatchObject({ status: 409 });
        const first = (await delegateWorkItem(olive(), item.id, { agentId: agents.helper! }, now)).sessions[0]!.id;
        expect((await getWorkItem(olive(), item.id)).version).toBe(now);
        const other = await delegateWorkItem(olive(), item.id, { agentId: agents.second! });
        expect(other.delegate).toMatchObject({ id: agents.second });
        expect(other.sessions.map((s) => [s.status, s.endReason])).toEqual([['PENDING', null], ['COMPLETE', 'DELEGATE_CHANGED'], ['COMPLETE', 'ENDED_BY_PERSON']]);
        expect((await tool(token, GET_ONE, { sessionId: first })).endReason).toBe('DELEGATE_CHANGED');
        expect((await tool(token2, LIST)).items!.map((i) => i.workItem.key)).toEqual([item.key]);

        const off = await removeDelegate(olive(), item.id);
        expect(off.delegate).toBeNull();
        expect(off.sessions[0]).toMatchObject({ status: 'COMPLETE', endReason: 'ENDED_BY_PERSON', endedByUserId: users.olive });
        const { version } = await getWorkItem(olive(), item.id);
        expect((await removeDelegate(olive(), item.id)).delegate).toBeNull();
        expect((await getWorkItem(olive(), item.id)).version).toBe(version);
        expect((await prisma.workItem.findUniqueOrThrow({ where: { id: item.id } })).assigneeId).toBe(users.olive);
        expect((await trail(item.id)).filter((r) => r.action === 'WORK_ITEM_DELEGATE_STOPPED')).toHaveLength(2);
    });

    it('what changes the item ends its session, whichever way it changes', async () => {
        const reassigned = await handed('Another assignee');
        await assignWorkItem(olive(), reassigned.item.id, { assigneeId: users.max! });
        expect(await lastOf(reassigned.item.id)).toMatchObject({ status: 'COMPLETE', endReason: 'ASSIGNEE_CHANGED', endedByUserId: null });
        expect((await prisma.workItem.findUniqueOrThrow({ where: { id: reassigned.item.id } })).delegateAgentId).toBe(agents.helper);

        const unassigned = await handed('Nobody answers for it');
        await assignWorkItem(olive(), unassigned.item.id, { assigneeId: null });
        expect(await lastOf(unassigned.item.id)).toMatchObject({ status: 'COMPLETE', endReason: 'ASSIGNEE_REMOVED' });
        expect(await prisma.workItem.findUniqueOrThrow({ where: { id: unassigned.item.id } })).toMatchObject({ assigneeId: null, delegateAgentId: null });

        const closed = await handed('Closed meanwhile');
        await setWorkItemState(olive(), closed.item.id, { stateId: doneStateId });
        expect(await lastOf(closed.item.id)).toMatchObject({ status: 'COMPLETE', endReason: 'ITEM_CLOSED' });

        const gone = await handed('Deleted meanwhile');
        await deleteWorkItem(olive(), gone.item.id);
        expect(await lastOf(gone.item.id)).toMatchObject({ status: 'COMPLETE', endReason: 'ITEM_DELETED' });
        // Its agent learns why, and nothing of the item.
        expect(await tool(token, GET_ONE, { sessionId: gone.sessionId })).toEqual({ sessionId: gone.sessionId, status: 'COMPLETE', endReason: 'ITEM_DELETED', endedAt: expect.any(String) });
    });

    it('an agent reaches its own sessions, as its key sees the item, and names its own proposals', async () => {
        const { item, sessionId } = await handed('Mine alone');
        const listed = (await rpc(token, 'tools/list')).result!.tools!;
        // A session is an agent's: it brings none of what a person's assistant alone reads (6.4e).
        expect(listed.filter((t) => PERSON_TOOL_NAMES.includes(t.name))).toEqual([]);
        for (const name of PERSON_TOOL_NAMES) expect((await rpc(token, 'tools/call', { name, arguments: {} })).error?.message).toBe(`Unknown MCP tool: ${name}`);
        const named = listed.filter((t) => (DELEGATE_TOOL_NAMES as readonly string[]).includes(t.name));
        expect(named.map((t) => [t.name, t.annotations!.readOnlyHint, t.annotations!.destructiveHint]).sort()).toEqual([[GET_ONE, false, false], [LIST, true, false], [REPORT, false, false]].sort());

        expect((await tool(token2, LIST)).items).toEqual([]);
        for (const [name, args] of [[GET_ONE, { sessionId }], [REPORT, { sessionId, kind: 'THOUGHT', text: 'Not mine' }]] as const) {
            expect(await refusedWith(token2, name, args)).toContain('Agent session not found');
        }
        // A key kept to another project knows that it holds something, and not what.
        const elsewhere = (await mint('helper', [project.two!])).plaintext;
        expect(await tool(elsewhere, LIST)).toEqual({ items: [], hidden: 1 });
        expect(await refusedWith(elsewhere, GET_ONE, { sessionId })).not.toContain('Mine alone');
        expect((await liveOf(item.id)).status).toBe('PENDING');

        await tool(token, GET_ONE, { sessionId });
        const made = await rpc(token, 'tools/call', { name: 'pm_propose_comment', arguments: { items: [{ workItem: item.key, comment: 'Two are in stock.' }], rationale: 'The stock list says so.' } });
        const [proposalId] = (JSON.parse(made.result!.content![0]!.text) as { proposalIds: string[] }).proposalIds;
        // The link of a shared sheet carries an id that looks like a key, and is none (#6809).
        const sheet = 'https://contoso.sharepoint.com/:x:/s/Stock/EdT3kQ9vRb1MnYx7LwZ0aGcBp5HsJf2UeKo8NiVq4XyTgA?e=4Rk2Lm';
        expect(await report(sessionId, 'ACTION', `Proposed a comment, from ${sheet}`, { proposalId })).toMatchObject({ status: 'ACTIVE' });
        // The server named it as it was queued, without the reason its key wrote for the reviewer; what the agent says of it stands beside that (H7).
        expect((await getWorkItemDelegate(olive(), item.id)).sessions[0]!.entries).toMatchObject([{ kind: 'ACTION', text: 'Proposed a change.', proposalId }, { kind: 'ACTION', text: `Proposed a comment, from ${sheet}`, proposalId: null }]);
        expect(await refusedWith(token, REPORT, { sessionId, kind: 'THOUGHT', text: 'x', proposalId })).toContain('Only an action names a proposal.');
        expect(await refusedWith(token, REPORT, { sessionId, kind: 'ACTION', text: 'x', proposalId: 'nobody-s' })).toContain('Proposal not found');

        const secret = `AKIA${'IOSFODNN7EXAMPLE'}`;
        const said = await refusedWith(token, REPORT, { sessionId, kind: 'RESPONSE', text: `The key is ${secret}` });
        expect(said).not.toContain(secret);
        // The door's guard refuses it, and so does the use case, whichever door it is reached by.
        await expect(reportDelegatedWork({ ...olive(), agentId: agents.helper }, { sessionId, kind: 'RESPONSE', text: `The key is ${secret}` })).rejects.toMatchObject(reason('DELEGATE_ENTRY_SECRET'));
        await expect(reportDelegatedWork(olive(), { sessionId, kind: 'RESPONSE', text: 'As a person' })).rejects.toMatchObject(reason('AGENT_ONLY'));
        expect((await liveOf(item.id)).lastSeq).toBe(2);

        expect(await report(sessionId, 'ERROR', 'The supplier’s page is down.')).toMatchObject({ status: 'ERROR' });
        expect(await lastOf(item.id)).toMatchObject({ status: 'ERROR', endReason: 'AGENT_FAILED' });
    });

    it('ends when whoever handed it over may no longer, at the pick up and when they leave', async () => {
        const { item, sessionId } = await handed('Max handed this', 'helper', max());
        expect(await starterContext(A, users.max!)).toMatchObject({ tenantId: A, userId: users.max, role: 'EDITOR' });
        await prisma.tenantMembership.update({ where: { tenantId_userId: { tenantId: A, userId: users.max! } }, data: { role: 'READER' } });
        try {
            expect(await starterContext(A, users.max!)).toBeNull();
            expect(await tool(token, GET_ONE, { sessionId })).toEqual(expect.objectContaining({ status: 'ERROR', endReason: 'STARTER_NOT_AUTHORISED' }));
        } finally {
            await prisma.tenantMembership.update({ where: { tenantId_userId: { tenantId: A, userId: users.max! } }, data: { role: 'EDITOR' } });
        }
        expect((await lastOf(item.id)).pickedUpAt).toBeNull();

        const leo = as('leo', A, 'MEMBER', 'EDITOR');
        const left = await handed('Leo handed this', 'helper', leo);
        await assignWorkItem(olive(), left.item.id, { assigneeId: users.olive! });
        await delegateWorkItem(leo, left.item.id, { agentId: agents.helper! });
        const membership = await prisma.tenantMembership.findUniqueOrThrow({ where: { tenantId_userId: { tenantId: A, userId: users.leo! } } });
        mockNotices.length = 0;
        await removeTenantMember(olive(), { membershipId: membership.id });
        // An open page of the item is told, though nothing else on the item changed.
        expect(mockNotices).toContainEqual(expect.objectContaining({ id: left.item.id, part: 'delegate' }));
        expect(await starterContext(A, users.leo!)).toBeNull();
        expect(await lastOf(left.item.id)).toMatchObject({ status: 'ERROR', endReason: 'STARTER_NOT_AUTHORISED', startedByUserId: users.leo });
        // The item is somebody else's, so its agent stays on it.
        expect(await prisma.workItem.findUniqueOrThrow({ where: { id: left.item.id } })).toMatchObject({ assigneeId: users.olive, delegateAgentId: agents.helper });
        expect((await trail(membership.id)).map((r) => r.action)).toContain('WORK_ITEM_DELEGATE_SESSIONS_ENDED_ON_MEMBER_REMOVAL');
    });

    it('the job ends the silent and what a stopped agent holds; a question waits', async () => {
        const waiting = await handed('Not picked up');
        const working = await handed('Working');
        const asking = await handed('Asking');
        for (const s of [working, asking]) await tool(token, GET_ONE, { sessionId: s.sessionId });
        await report(asking.sessionId, 'QUESTION', 'Which floor?');
        const now = Date.now();

        expect(await sweepDelegateSessions(await sweeper(), new Date(now + 29 * MINUTE))).toEqual({ checked: 3, ended: 0 });
        expect(await sweepDelegateSessions(await sweeper(B), new Date(now + 48 * 60 * MINUTE))).toEqual({ checked: 0, ended: 0 });
        expect(await sweepDelegateSessions(await sweeper(), new Date(now + 31 * MINUTE))).toEqual({ checked: 3, ended: 1 });
        expect(await lastOf(working.item.id)).toMatchObject({ status: 'STALE', endReason: 'SILENT' });
        expect(await sweepDelegateSessions(await sweeper(), new Date(now + 25 * 60 * MINUTE))).toEqual({ checked: 2, ended: 1 });
        expect(await lastOf(waiting.item.id)).toMatchObject({ status: 'STALE', endReason: 'NOT_PICKED_UP' });
        expect((await liveOf(asking.item.id)).status).toBe('AWAITING_INPUT');
        const row = (await trail(working.item.id)).find((r) => r.action === 'WORK_ITEM_DELEGATE_SESSION_ENDED')!;
        expect(row).toMatchObject({ metadataJson: expect.objectContaining({ endReason: 'SILENT' }) });

        // A sign of life between the job's read and its write keeps the session.
        const alive = await handed('Alive after all');
        await tool(token, GET_ONE, { sessionId: alive.sessionId });
        const read = await liveOf(alive.item.id);
        await runInPmContext(olive(), async (db) => {
            await DelegateRepository.sign(db, olive(), read, new Date(now + 5 * MINUTE));
            expect(await DelegateRepository.end(db, olive(), read, { status: 'STALE', endReason: 'SILENT' }, new Date(), { status: 'ACTIVE', lastSignAt: read.lastSignAt })).toBe(false);
        });

        const kill = await prisma.agentKillSwitch.create({ data: { tenantId: A, agentId: null, reason: 'Drill', engagedByUserId: users.olive! } });
        expect((await getWorkItemDelegate(olive(), alive.item.id)).delegate).toMatchObject({ ready: false });
        expect(await sweepDelegateSessions(await sweeper())).toEqual({ checked: 2, ended: 2 });
        await prisma.agentKillSwitch.delete({ where: { id: kill.id } });
        expect(await lastOf(asking.item.id)).toMatchObject({ status: 'ERROR', endReason: 'KILLED' });

        const retired = await handed('Agent put away', 'second');
        await prisma.registeredAgent.update({ where: { id: agents.second }, data: { status: 'SUSPENDED' } });
        expect(await sweepDelegateSessions(await sweeper())).toEqual({ checked: 1, ended: 1 });
        await prisma.registeredAgent.update({ where: { id: agents.second }, data: { status: 'ACTIVE' } });
        expect(await lastOf(retired.item.id)).toMatchObject({ status: 'ERROR', endReason: 'AGENT_NOT_ACTIVE' });
    });

    it('the database holds the rules by itself', async () => {
        const { item, sessionId } = await handed('Held by the table', 'helper', olive(), 'Look at it');
        const base = { tenantId: A, workItemId: item.id, invocation: 'DELEGATION' as const, startedByUserId: users.olive! };
        const inPm = (work: Parameters<typeof runInPmContext>[1]) => runInPmContext(olive(), work);
        await expect(inPm((db) => db.delegateSession.create({ data: { ...base, agentId: agents.helper! } }))).rejects.toThrow(/Unique constraint/);
        await expect(inPm((db) => db.delegateSession.create({ data: { ...base, agentId: agents.second! } }))).rejects.toThrow(/DELEGATE_SESSION_NOT_DELEGATE/);
        await expect(inPm((db) => db.delegateSession.updateMany({ where: { id: sessionId }, data: { agentId: agents.second! } }))).rejects.toThrow(/DELEGATE_SESSION_FIXED/);
        await expect(inPm((db) => db.delegateSession.updateMany({ where: { id: sessionId }, data: { status: 'STALE', endReason: 'FINISHED', endedAt: new Date() } }))).rejects.toThrow(/DelegateSession_end_reason/);
        await expect(inPm((db) => db.$executeRaw`UPDATE "pm"."DelegateEntry" SET "seq" = 9 WHERE "sessionId" = ${sessionId}`)).rejects.toThrow(/permission denied/);
        for (const table of ['delegateSession', 'delegateEntry'] as const) {
            await expect(inPm((db) => (db[table] as typeof db.delegateSession).deleteMany({ where: { tenantId: A } }))).rejects.toThrow(/permission denied/);
        }
        // As the owner of the tables too, whom no grant stops.
        await expect(prisma.$executeRaw`UPDATE "pm"."DelegateEntry" SET "seq" = 9 WHERE "sessionId" = ${sessionId}`).rejects.toThrow(/DELEGATE_ENTRY_FROZEN/);
        await expect(prisma.$executeRaw`DELETE FROM "pm"."DelegateEntry" WHERE "sessionId" = ${sessionId}`).rejects.toThrow(/DELEGATE_ENTRY_KEPT/);
        await expect(prisma.$executeRaw`DELETE FROM "pm"."DelegateSession" WHERE "id" = ${sessionId}`).rejects.toThrow(/DELEGATE_SESSION_KEPT/);
        await expect(prisma.$executeRaw`UPDATE "pm"."WorkItem" SET "delegateAgentId" = 'x' WHERE "assigneeId" IS NULL AND "tenantId" = ${A}`).rejects.toThrow(/WorkItem_delegate_needs_assignee/);
        await stopDelegate(olive(), item.id);
        await expect(prisma.$executeRaw`UPDATE "pm"."DelegateSession" SET "endReason" = 'FINISHED' WHERE "id" = ${sessionId}`).rejects.toThrow(/DELEGATE_SESSION_ENDED/);

        // Another workspace reads none of it, and the purge of the item takes it all.
        const bea = as('bea', B);
        expect(await runInPmContext(bea, (db) => db.delegateSession.count({ where: { workItemId: item.id } }))).toBe(0);
        expect(await runInPmContext(olive(), (db) => db.delegateEntry.count({ where: { sessionId } }))).toBe(1);
        expect(await runInPmContext({ ...olive(), heldModules: [] }, (db) => db.delegateEntry.count({ where: { sessionId } }))).toBe(0);
        await prisma.workItem.delete({ where: { id: item.id } });
        expect(await prisma.delegateSession.count({ where: { workItemId: item.id } })).toBe(0);
        expect(await prisma.delegateEntry.count({ where: { sessionId } })).toBe(0);
    });

    it('a run is not offered the session tools', async () => {
        const run = await resolveMcpInvocation({ ...olive(), agentId: agents.helper }, { externalCatalogues: 'NOT_READ' });
        const names = (inv: typeof run) => listReadToolDescriptors(inv).map((t) => t.name);
        expect(names(run)).toContain('pm_get_work_item');
        expect(names(run).filter((n) => (DELEGATE_TOOL_NAMES as readonly string[]).includes(n))).toEqual([]);
        await expect(runReadTool(run, LIST, {})).rejects.toThrow(LIST);
        // Nor those of a person's assistant (6.4e).
        expect(names(run).filter((n) => PERSON_TOOL_NAMES.includes(n))).toEqual([]);
        for (const name of PERSON_TOOL_NAMES) await expect(runReadTool(run, name, {})).rejects.toThrow(name);
        // The same grants, called with the agent's own key.
        expect(names({ ...run, ownRecordTools: true })).toEqual(expect.arrayContaining([...DELEGATE_TOOL_NAMES]));
    });
});
