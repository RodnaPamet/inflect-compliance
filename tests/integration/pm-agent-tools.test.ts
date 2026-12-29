/**
 * The PM module's agent tools through the one MCP funnel (Islestone 6.2; its
 * ADR 0003 section 4: an agent's authority only narrows). The REAL `/api/mcp`
 * route with REAL agent-bound keys, made as a person makes them:
 *
 *   - an agent sees what the person it acts for sees, and with a key limited to
 *     one project that project alone: in a list, a search, by key, in a
 *     relation, and nothing in another workspace;
 *   - its key may hold the module's read scopes and none that writes, gives it
 *     no key that writes even where a scope would, and is refused at the public
 *     API, so its grants, policy card and kill switch judge every read;
 *   - a tool follows its scope, the person's role in the module and the module:
 *     take one away and it is gone;
 *   - a run the worker executes carries the same: the person's role in the
 *     module, or the key's project limit.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';
import { POST } from '@/app/api/mcp/route';
import { GET as listProjectsRoute } from '@/app/api/t/[tenantSlug]/pm/v1/projects/route';
import { scanEgress, scanInjection } from '@/app-layer/ai/guard';
import { stringEdges } from '@/app-layer/ai/guard/own-texts';
import type { RequestContext } from '@/app-layer/types';
import { grantAgentTool } from '@/app-layer/usecases/agent-tool-exposure';
import { createApiKey } from '@/app-layer/usecases/api-keys';
import { getAgentWorkItem, getAgentWorkSetup, listAgentWorkItemComments } from '@/app-layer/usecases/pm/agent-reads';
import { createProject, listProjects } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem, listWorkItems } from '@/app-layer/usecases/pm/work-item';
import { addComment } from '@/app-layer/usecases/pm/work-item-collab';
import { addWorkItemRelation } from '@/app-layer/usecases/pm/work-item-relations';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { rebuildRunContext } from '@/app-layer/usecases/workflow-runs';
import { verifyApiKey } from '@/lib/auth/api-key-auth';
import { MCP_MODULE_PERSON_TOOL_NAMES, MCP_MODULE_READ_TOOL_NAMES } from '@/lib/mcp/tool-catalogue';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-agt-a-${SUITE}`;
const B = `pm-agt-b-${SUITE}`;
const TENANTS = [A, B];
/** What a key is offered here: the search by meaning waits for its evaluation record (6.5d, `pm-find-related.test.ts`), and a grant of it changes nothing. */
const GRANTED = [...MCP_MODULE_READ_TOOL_NAMES.PM];
const TOOLS = GRANTED.filter((t) => t !== 'pm_find_related');
const READS = ['mcp:read', 'pm:read', 'pm_work_items:read'];
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

const users: Record<string, string> = {};
const agents: Record<string, string> = {};
const project: Record<string, string> = {};
const item: Record<string, { id: string; key: string }> = {};
let orgId = '';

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

/** A key a person makes for an agent, as the API keys page makes it. */
async function mint(by: RequestContext, scopes: string[], projectIds?: string[]): Promise<{ id: string; plaintext: string }> {
    const input = { name: `agent key ${randomUUID().slice(0, 6)}`, scopes, agentId: agents[by.tenantId], ...(projectIds ? { moduleLimits: { PM: { projectIds } } } : {}) };
    const key = await createApiKey(by, input as never);
    return { id: key.id, plaintext: key.plaintext };
}

interface Reply {
    result?: { isError?: boolean; content?: Array<{ text: string }>; tools?: Array<{ name: string }> };
    error?: { code: number; message: string };
}
async function rpc(token: string, method: string, params?: unknown): Promise<Reply> {
    const req = new NextRequest('http://localhost/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) }),
    });
    const res = await POST(req, { params: Promise.resolve({}) } as never);
    expect(res.status).toBe(200);
    return (await res.json()) as Reply;
}
const offered = async (token: string) => (await rpc(token, 'tools/list')).result!.tools!.map((t) => t.name).filter((n) => n.startsWith('pm_'));
const call = (token: string, name: string, args: unknown = {}) => rpc(token, 'tools/call', { name, arguments: args });
/** What a tool answered; a refusal is a test failure that says why. */
async function read<T>(token: string, name: string, args: unknown = {}): Promise<T> {
    const reply = await call(token, name, args);
    if (reply.error || reply.result?.isError) throw new Error(`${name}: ${JSON.stringify(reply)}`);
    return JSON.parse(reply.result!.content![0]!.text) as T;
}
const refused = (reply: Reply) => reply.error !== undefined || reply.result?.isError === true;

type Items = { items: Array<{ id: string; key: string }> };

describeFn('the PM module’s agent tools through /api/mcp', () => {
    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = TENANTS.join(',');
        orgId = (await prisma.organization.create({ data: { name: `pm-agt-${SUITE}`, slug: `pm-agt-${SUITE}` } })).id;
        await prisma.tenant.createMany({ data: TENANTS.map((id) => ({ id, name: id, slug: id, organizationId: orgId })) });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const [key, tenantId, role] of [['olive', A, 'OWNER'], ['adam', A, 'ADMIN'], ['bea', B, 'OWNER']] as Array<[string, string, Role]>) {
            const email = `pm-agt-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } })).id;
            await prisma.tenantMembership.create({ data: { tenantId, userId: users[key]!, role } });
        }
        for (const [tenantId, owner] of [[A, 'olive'], [B, 'bea']] as const) {
            const aiSystem = await prisma.aiSystem.create({ data: { tenantId, name: `Helper host ${SUITE}`, ownerUserId: users[owner]! } });
            const agent = await prisma.registeredAgent.create({
                data: {
                    tenantId,
                    aiSystemId: aiSystem.id,
                    name: `Helper ${SUITE}`,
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
            agents[tenantId] = agent.id;
            await prisma.registeredAgentTool.createMany({
                data: GRANTED.map((toolName) => ({ tenantId, agentId: agent.id, toolName, grantedByUserId: users[owner]! })),
            });
        }
        for (const [name, keyPrefix, by] of [['one', 'AGA', as('olive')], ['two', 'AGB', as('olive')], ['theirs', 'AGX', as('bea', B)]] as const) {
            const teamId = (await createTeam(by, { name: `Team ${name}` })).id;
            const typeId = (await listWorkItemTypes(by))[0]!.id;
            project[name] = (await createProject(by, { teamId, name: `Project ${name}`, keyPrefix })).id;
            const made = await createWorkItem(by, { projectId: project[name]!, typeId, title: `Ledger ${name}`, description: `Reconcile ${name}` });
            item[name] = { id: made.id, key: made.key };
        }
        await addComment(as('olive'), item.one!.id, { body: 'Waiting for the bank' });
        await addWorkItemRelation(as('olive'), item.one!.id, { type: 'BLOCKS', toId: item.two!.id });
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
        await prisma.tenantMembership.deleteMany(mine);
        await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        const uids = Object.values(users);
        await deleteAuditRowsForUsers(prisma, uids);
        await prisma.user.deleteMany({ where: { id: { in: uids } } });
    });

    it('offers the tools and reads what the person it acts for sees', async () => {
        const { plaintext } = await mint(as('olive'), READS);
        expect((await offered(plaintext)).sort()).toEqual([...TOOLS].sort());

        const setup = await read<{ today: string; teams: Array<{ statuses: unknown[]; estimateUnit: string | null }>; types: unknown[]; members: Array<Record<string, unknown>> }>(plaintext, 'pm_get_setup');
        expect(setup.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(setup.teams).toHaveLength(2);
        expect(setup.teams[0]!.statuses.length).toBeGreaterThan(0);
        // What a number of the team's estimates means (7.1b); neither team has one here.
        expect(setup.teams.map((t) => t.estimateUnit)).toEqual([null, null]);
        expect(setup.types.length).toBeGreaterThan(0);
        expect(setup.members.map((m) => m.id).sort()).toEqual([users.olive, users.adam].sort());
        for (const m of setup.members) expect(Object.keys(m).sort()).toEqual(['id', 'name', 'role']);

        expect((await read<Items>(plaintext, 'pm_list_projects')).items.map((p) => p.id).sort()).toEqual([project.one, project.two].sort());
        expect((await read<Items>(plaintext, 'pm_list_work_items')).items.map((i) => i.key).sort()).toEqual([item.one!.key, item.two!.key].sort());
        expect((await read<Items>(plaintext, 'pm_list_work_items', { projectId: project.two })).items.map((i) => i.key)).toEqual([item.two!.key]);
        expect((await read<Items>(plaintext, 'pm_list_milestones', { projectId: project.one })).items).toEqual([]);
        expect((await read<Items>(plaintext, 'pm_list_cycles')).items).toEqual([]);

        const one = await read<Record<string, unknown> & { relations: Array<{ workItem: Record<string, unknown> }> }>(plaintext, 'pm_get_work_item', { workItem: item.one!.key });
        expect(one).toMatchObject({ id: item.one!.id, descriptionText: 'Reconcile one', subItems: { items: [], pageInfo: { hasNextPage: false } } });
        expect(one).not.toHaveProperty('description');
        expect(one.relations[0]!.workItem).toMatchObject({ key: item.two!.key, hidden: false });
        const comments = await read<{ items: Array<Record<string, unknown>> }>(plaintext, 'pm_list_work_item_comments', { workItem: item.one!.id });
        expect(comments.items).toEqual([expect.objectContaining({ bodyText: 'Waiting for the bank', authorId: users.olive })]);
        expect(comments.items[0]).not.toHaveProperty('body');
        const found = await read<{ hits: Array<{ id: string }> }>(plaintext, 'pm_search', { query: 'ledger' });
        expect(found.hits.map((h) => h.id).sort()).toEqual([item.one!.id, item.two!.id].sort());

        // Word for word what the person's own reads answer, whether an item is named by its key or its id.
        const olive = as('olive');
        const own = async (answer: Promise<unknown>) => JSON.parse(JSON.stringify(await answer)) as unknown;
        // Goals are for a person: no API key may read them, so an agent's is not told of any (6.2c).
        const { goals, ...hers } = (await own(getAgentWorkSetup(olive))) as Record<string, unknown>;
        const { goalId, ...hersOfOne } = (await own(getAgentWorkItem(olive, item.one!.id))) as Record<string, unknown>;
        expect([goals, goalId]).toEqual([[], null]);
        expect(setup).toEqual(hers);
        expect(one).toEqual(hersOfOne);
        expect(comments).toEqual(await own(listAgentWorkItemComments(olive, item.one!.key, {})));
    });

    it('with a key limited to a project, reads that project alone', async () => {
        const { plaintext } = await mint(as('olive'), READS, [project.one!]);
        expect((await read<Items>(plaintext, 'pm_list_projects')).items.map((p) => p.id)).toEqual([project.one]);
        expect((await read<Items>(plaintext, 'pm_list_work_items')).items.map((i) => i.key)).toEqual([item.one!.key]);
        expect((await read<{ hits: Array<{ id: string }> }>(plaintext, 'pm_search', { query: 'ledger' })).hits.map((h) => h.id)).toEqual([item.one!.id]);
        expect(refused(await call(plaintext, 'pm_get_work_item', { workItem: item.two!.key }))).toBe(true);
        expect(refused(await call(plaintext, 'pm_list_milestones', { projectId: project.two }))).toBe(true);
        const one = await read<{ relations: Array<{ workItem: unknown }> }>(plaintext, 'pm_get_work_item', { workItem: item.one!.key });
        expect(one.relations.map((r) => r.workItem)).toEqual([{ id: item.two!.id, hidden: true }]);
    });

    it('reads nothing of another workspace, by id, by key or by a member it does not take', async () => {
        const { plaintext } = await mint(as('olive'), READS);
        expect(refused(await call(plaintext, 'pm_get_work_item', { workItem: item.theirs!.id }))).toBe(true);
        expect(refused(await call(plaintext, 'pm_get_work_item', { workItem: item.theirs!.key }))).toBe(true);
        expect((await read<Items>(plaintext, 'pm_list_work_items', { projectId: project.theirs })).items).toEqual([]);
        expect(refused(await call(plaintext, 'pm_list_work_items', { tenantId: B }))).toBe(true);
    });

    it('has none of the tools a person’s assistant alone has, whatever the key and the register say (6.4e)', async () => {
        const person = [...MCP_MODULE_PERSON_TOOL_NAMES.PM];
        const { plaintext } = await mint(as('olive'), READS);
        // Written past the register, which grants no such name.
        const grants = person.map((toolName) => ({ tenantId: A, agentId: agents[A]!, toolName, grantedByUserId: users.olive! }));
        await prisma.registeredAgentTool.createMany({ data: grants });
        try {
            expect((await offered(plaintext)).filter((n) => (person as string[]).includes(n))).toEqual([]);
            for (const name of person) expect((await call(plaintext, name, { pageId: 'x', cycleId: 'x', query: 'x', measure: 'counts' })).error?.message).toBe(`Unknown MCP tool: ${name}`);
        } finally {
            await prisma.registeredAgentTool.deleteMany({ where: { tenantId: A, toolName: { in: person } } });
        }
        for (const toolName of person) await expect(grantAgentTool(as('olive'), agents[A]!, { toolName } as never)).rejects.toMatchObject({ status: 400 });
        for (const scope of ['pm_analytics:read', 'pm_pages:read', 'pm_cycles:read']) await expect(mint(as('olive'), ['mcp:read', scope])).rejects.toMatchObject({ status: 400 });
    });

    it('follows the key’s scopes, the person’s role in the module, and the module', async () => {
        const configuration = await mint(as('olive'), ['mcp:read', 'pm:read']);
        expect(refused(await call(configuration.plaintext, 'pm_list_work_items'))).toBe(true);
        expect((await read<{ hits: unknown[] }>(configuration.plaintext, 'pm_search', { query: 'ledger' })).hits).toEqual([]);

        const everything = await mint(as('olive'), ['mcp:read', '*']);
        expect(refused(await call(everything.plaintext, 'pm_list_projects'))).toBe(true);

        const { plaintext } = await mint(as('adam', A, 'ADMIN', 'ADMIN'), READS);
        expect((await read<Items>(plaintext, 'pm_list_projects')).items).toHaveLength(2);
        await prisma.tenantMembership.update({ where: { tenantId_userId: { tenantId: A, userId: users.adam! } }, data: { status: 'DEACTIVATED' } });
        const left = await POST(
            new NextRequest('http://localhost/api/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${plaintext}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) }),
            { params: Promise.resolve({}) } as never,
        );
        expect(left.status).toBe(401);
        await prisma.tenantMembership.update({ where: { tenantId_userId: { tenantId: A, userId: users.adam! } }, data: { status: 'ACTIVE' } });

        process.env.MODULE_PREVIEW_PM_TENANTS = B;
        try {
            expect(await offered(plaintext)).toEqual([]);
            expect(refused(await call(plaintext, 'pm_list_projects'))).toBe(true);
        } finally {
            process.env.MODULE_PREVIEW_PM_TENANTS = TENANTS.join(',');
        }
    });

    it('gives an agent’s key nothing that writes, and keeps it out of the public API', async () => {
        for (const scope of ['pm_work_items:write', 'pm_comments:write', 'pm_work_items:delete']) {
            await expect(mint(as('olive'), ['mcp:read', scope])).rejects.toMatchObject({ details: { reason: 'AGENT_KEY_MODULE_SCOPE', scopes: [scope] } });
        }
        // A row that names one all the same, as a hand on the database would leave it.
        const { id, plaintext } = await mint(as('olive'), READS);
        await prisma.tenantApiKey.update({ where: { id }, data: { scopes: [...READS, 'pm_work_items:write', 'pm_work_items:delete'] } });
        const verified = await verifyApiKey(plaintext, null);
        if (!verified.valid) throw new Error(verified.reason);
        const held = verified.ctx.appPermissions as unknown as Record<string, Record<string, boolean>>;
        const inModule = Object.entries(held).filter(([domain]) => domain === 'pm' || domain.startsWith('pm_'));
        expect(inModule.flatMap(([domain, actions]) => Object.keys(actions).filter((a) => actions[a]).map((a) => `${domain}.${a}`)).sort()).toEqual([
            'pm.view',
            'pm_cycles.view',
            'pm_projects.view',
            'pm_work_items.view',
        ]);

        const res = await listProjectsRoute(
            new NextRequest(`http://localhost/api/t/${A}/pm/v1/projects`, { headers: { authorization: `Bearer ${plaintext}` } }),
            { params: Promise.resolve({ tenantSlug: A }) } as never,
        );
        expect(res.status).toBe(403);
        expect(JSON.stringify(await res.json())).toContain('AGENT_USES_TOOLS');
    });

    it('a run the worker executes carries the person’s role in the module, or the key’s projects', async () => {
        const run = {
            id: `run-${SUITE}`,
            workflowKey: 'profile:test',
            tenantId: A,
            startedByUserId: users.olive!,
            triggeredViaKeyId: null as string | null,
            agentId: agents[A]!,
            agentInvokeDepth: null as number | null,
            inboundPeerId: null,
            inboundHostConsumerId: null,
        };
        const person = await rebuildRunContext(run);
        expect((await listProjects(person!)).map((p) => p.id).sort()).toEqual([project.one, project.two].sort());

        const limited = await mint(as('olive'), READS, [project.one!]);
        const byKey = await rebuildRunContext({ ...run, triggeredViaKeyId: limited.id });
        expect((await listProjects(byKey!)).map((p) => p.id)).toEqual([project.one]);
        expect(byKey!.appPermissions.pm_work_items.edit).toBe(false);

        const without = await mint(as('olive'), ['mcp:read']);
        const none = await rebuildRunContext({ ...run, triggeredViaKeyId: without.id });
        await expect(listProjects(none!)).rejects.toMatchObject({ status: 403 });

        // A rule's run holds no module, as its starting context held none.
        const rule = await rebuildRunContext({ ...run, agentInvokeDepth: 1 });
        await expect(listProjects(rule!)).rejects.toMatchObject({ status: 403 });
    });

    it('pages through a list, with nothing an engine’s guard stops a run for', async () => {
        // An engine scans what a tool answers and what the model hands back, and a finding ends the run (#6805).
        const flagged = (sent: unknown, read = JSON.stringify(sent)) => [...scanEgress(sent).ruleIds, ...scanInjection(read, stringEdges(read)).ruleIds];
        type Page = { items: Array<{ id: string }>; pageInfo: { hasNextPage: boolean; nextCursor?: string } };
        const olive = as('olive');
        const typeId = (await listWorkItemTypes(olive))[0]!.id;
        for (const title of ['Sort the receipts', 'Ask for the missing ones']) await createWorkItem(olive, { projectId: project.one!, typeId, title });
        await addComment(olive, item.one!.id, { body: 'Two are still missing' });
        const { plaintext } = await mint(olive, READS);

        const walk = async (tool: string, args: Record<string, unknown>) => {
            const seen: string[] = [];
            for (let next: string | undefined, pages = 0; pages < 10; pages++) {
                const asked = { ...args, limit: 1, ...(next && { cursor: next }) };
                const page = await read<Page>(plaintext, tool, asked);
                expect(flagged(asked)).toEqual([]);
                expect(flagged(page)).toEqual([]);
                seen.push(...page.items.map((i) => i.id));
                next = page.pageInfo.nextCursor;
                if (!next) break;
            }
            return seen;
        };
        const all = async (tool: string, args: Record<string, unknown>) => (await read<Page>(plaintext, tool, args)).items.map((i) => i.id);
        for (const [tool, args, count] of [
            ['pm_list_work_items', { projectId: project.one }, 3],
            ['pm_list_work_item_comments', { workItem: item.one!.id }, 2],
        ] as const) {
            const whole = await all(tool, args);
            expect(whole).toHaveLength(count);
            expect(await walk(tool, args)).toEqual(whole);
        }

        for (const forged of ['abcd', 'not a cursor']) await expect(read(plaintext, 'pm_list_work_items', { cursor: forged })).rejects.toThrow();
    });
});
