/**
 * Setting an agent's own monthly token budget and a project's (Islestone module
 * 6.3f), through their routes, on real rows with row-level security live:
 *
 *   - WHO: an agent's by whoever sets the workspace's (`admin.agent_registry`:
 *     OWNER, ADMIN, AI_ADMIN), a project's by whoever may edit the project
 *     (`pm_projects.edit`); anyone else is refused at the route with one
 *     `AUTHZ_DENIED` row, and nothing is written;
 *   - WHAT: 0, none, and from one run's ceiling up, as the workspace's; a
 *     smaller one is refused with a sentence, in the reader's language;
 *   - WHERE: another workspace's agent or project is not found; a retired agent
 *     and an archived project take none;
 *   - every change leaves one audit row with both values, and saving what is
 *     there leaves none.
 *
 * What a budget then does to a start is `agent-run-budgets.test.ts`, which sets
 * every one of its budgets through these use cases. Only `getTenantCtx` is
 * mocked, the one thing in the path that needs a browser session.
 */
const getTenantCtxMock = jest.fn();
jest.mock('@/app-layer/context', () => ({
    getTenantCtx: (params: unknown, req: unknown) => getTenantCtxMock(params, req),
}));

import { PrismaClient, type AgentStatus, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';

import { PATCH as PATCH_AGENT } from '@/app/api/t/[tenantSlug]/admin/agents/[agentId]/budget/route';
import { GET as GET_PROJECT, PUT as PUT_PROJECT } from '@/app/api/t/[tenantSlug]/pm/projects/[projectId]/token-budget/route';
import type { RequestContext } from '@/app-layer/types';
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { getProjectTokenBudget } from '@/app-layer/usecases/pm/project-token-budget';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { BUDGET_RUN_TOKEN_CEILING, MAX_MONTHLY_TOKEN_BUDGET } from '@/lib/agentic/monthly-budget';
import { LOCALE_COOKIE } from '@/lib/locale-constants';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `apb-a-${SUITE}`;
const B = `apb-b-${SUITE}`;
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

/** The Platform's role, the module's (`null`: none) and the workspace. */
const PEOPLE = {
    owner: ['OWNER', 'OWNER', A],
    admin: ['ADMIN', 'ADMIN', A],
    aiAdmin: ['AI_ADMIN', null, A],
    editor: ['EDITOR', 'MEMBER', A],
    reader: ['READER', 'VIEWER', A],
    auditor: ['AUDITOR', null, A],
    stranger: ['OWNER', 'OWNER', B],
} as const satisfies Record<string, readonly [string, string | null, string]>;
type Person = keyof typeof PEOPLE;
const users = {} as Record<Person, string>;
const agents = {} as Record<'mine' | 'retired' | 'theirs', string>;
const projects = {} as Record<'site' | 'closed' | 'theirs', string>;
let orgId = '';

function as(who: Person): RequestContext {
    const [role, pmRole, tenantId] = PEOPLE[who];
    const moduleRoles = pmRole ? { PM: pmRole } : {};
    return makeRequestContext(role as Role, {
        tenantId, tenantSlug: tenantId, userId: users[who], heldModules: ['PM'], moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(role as Role), moduleRoles as never),
    });
}

const request = (method: string, body?: unknown, locale = 'en') =>
    new NextRequest('http://localhost/api/t/x/budget', {
        method,
        headers: new Headers({ 'content-type': 'application/json', cookie: `${LOCALE_COOKIE}=${locale}` }),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

/** `PATCH …/admin/agents/:id/budget` as this person. */
async function setAgent(who: Person, agentId: string, budget: unknown, locale?: string) {
    getTenantCtxMock.mockResolvedValue(as(who));
    return PATCH_AGENT(request('PATCH', { budget }, locale), { params: Promise.resolve({ tenantSlug: PEOPLE[who][2], agentId }) });
}
/** `PUT …/pm/projects/:id/token-budget` as this person. */
async function setProject(who: Person, projectId: string, budget: unknown, locale?: string) {
    getTenantCtxMock.mockResolvedValue(as(who));
    return PUT_PROJECT(request('PUT', { budget }, locale), { params: Promise.resolve({ tenantSlug: PEOPLE[who][2], projectId }) });
}
async function readProject(who: Person, projectId: string) {
    getTenantCtxMock.mockResolvedValue(as(who));
    return GET_PROJECT(request('GET'), { params: Promise.resolve({ tenantSlug: PEOPLE[who][2], projectId }) });
}

const agentRow = (id: string) => prisma.registeredAgent.findUniqueOrThrow({ where: { id }, select: { monthlyTokenBudget: true } }).then((r) => r.monthlyTokenBudget);
const projectRow = (id: string) => prisma.project.findUniqueOrThrow({ where: { id }, select: { agentMonthlyTokenBudget: true, version: true } });
const audited = (action: string, entityId: string) => prisma.auditLog.findMany({ where: { tenantId: A, action, entityId }, orderBy: { createdAt: 'asc' }, take: 50 });
/** The project's budget changes: `PROJECT_UPDATED` naming the field. */
const projectChanges = async () =>
    (await audited('PROJECT_UPDATED', projects.site)).filter((r) => JSON.stringify(r.detailsJson).includes('agentMonthlyTokenBudget'));
const denials = () => prisma.auditLog.count({ where: { tenantId: A, action: 'AUTHZ_DENIED' } });

/** The two setters, asked the same questions. */
const SETTERS = {
    "an agent's": { set: setAgent, mine: () => agents.mine, theirs: () => agents.theirs, stored: () => agentRow(agents.mine) },
    "a project's": { set: setProject, mine: () => projects.site, theirs: () => projects.theirs, stored: async () => (await projectRow(projects.site)).agentMonthlyTokenBudget },
} as const;

async function registerAgent(tenantId: string, name: string, ownerUserId: string, status: AgentStatus): Promise<string> {
    const aiSystem = await prisma.aiSystem.create({ data: { tenantId, name: `Host ${name}`, ownerUserId } });
    const { id } = await prisma.registeredAgent.create({
        data: { tenantId, aiSystemId: aiSystem.id, name, autonomyLevel: 1, dataAccessScope: 'READ_TENANT_DATA', reversibility: 'REVERSIBLE', provenance: 'FIRST_PARTY', ownerUserId, status },
    });
    return id;
}

describeFn('setting the monthly budget of an agent and of a project', () => {
    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        orgId = (await prisma.organization.create({ data: { name: A, slug: A } })).id;
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const id of [A, B]) await prisma.tenant.create({ data: { id, name: id, slug: id, organizationId: orgId } });
        for (const [who, [role, pmRole, tenantId]] of Object.entries(PEOPLE) as Array<[Person, readonly [string, string | null, string]]>) {
            const email = `apb-${who.toLowerCase()}-${SUITE}@example.com`;
            users[who] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: who } })).id;
            await prisma.tenantMembership.create({ data: { tenantId, userId: users[who], role: role as Role } });
            if (pmRole) await prisma.tenantModuleRole.create({ data: { tenantId, userId: users[who], module: 'PM', role: pmRole as never } });
        }
        agents.mine = await registerAgent(A, 'mine', users.owner, 'ACTIVE');
        agents.retired = await registerAgent(A, 'retired', users.owner, 'RETIRED');
        agents.theirs = await registerAgent(B, 'theirs', users.stranger, 'ACTIVE');
        const teamId = (await createTeam(as('owner'), { name: 'Core' })).id;
        projects.site = (await createProject(as('owner'), { teamId, name: 'Site', keyPrefix: 'APS' })).id;
        projects.closed = (await createProject(as('owner'), { teamId, name: 'Closed', keyPrefix: 'APC' })).id;
        await setProjectArchived(as('owner'), projects.closed, true);
        projects.theirs = (await createProject(as('stranger'), { teamId: (await createTeam(as('stranger'), { name: 'Theirs' })).id, name: 'Theirs', keyPrefix: 'APT' })).id;
    });

    beforeEach(async () => {
        const mine = { tenantId: { in: [A, B] } };
        await prisma.registeredAgent.updateMany({ where: mine, data: { monthlyTokenBudget: null } });
        await prisma.project.updateMany({ where: mine, data: { agentMonthlyTokenBudget: null } });
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        const both = [A, B];
        const mine = { where: { tenantId: { in: both } } };
        await prisma.registeredAgent.deleteMany(mine);
        await prisma.aiSystem.deleteMany(mine);
        await deleteAuditRowsForTenants(prisma, both);
        await prisma.tenant.updateMany({ where: { id: { in: both } }, data: { deletedAt: new Date() } });
        await prisma.tenantModuleRole.deleteMany(mine);
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = ANY($1::text[])`, both);
        });
        await prisma.tenant.deleteMany({ where: { id: { in: both } } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    describe('who', () => {
        it.each([
            ["an agent's", 'owner'], ["an agent's", 'admin'], ["an agent's", 'aiAdmin'],
            ["a project's", 'owner'], ["a project's", 'admin'], ["a project's", 'editor'],
        ] as const)('%s is set by: %s', async (whose, who) => {
            const { set, mine, stored } = SETTERS[whose];
            const res = await set(who, mine(), 1_000_000);
            expect([res.status, await res.json()]).toEqual([200, { budget: 1_000_000 }]);
            expect(await stored()).toBe(1_000_000);
        });

        it.each([
            ["an agent's", 'editor'], ["an agent's", 'reader'], ["an agent's", 'auditor'],
            ["a project's", 'aiAdmin'], ["a project's", 'reader'], ["a project's", 'auditor'],
        ] as const)('%s is refused to: %s, with one AUTHZ_DENIED row', async (whose, who) => {
            const { set, mine, stored } = SETTERS[whose];
            const before = await denials();
            expect((await set(who, mine(), 1_000_000)).status).toBe(403);
            expect((await denials()) - before).toBe(1);
            expect(await stored()).toBeNull();
        });

        it("reads a project's: whoever may set it, and nobody else", async () => {
            await setProject('editor', projects.site, 1_000_000);
            const res = await readProject('editor', projects.site);
            expect([res.status, await res.json()]).toEqual([200, { budget: 1_000_000, used: 0, held: 0 }]);
            expect((await readProject('reader', projects.site)).status).toBe(403);
            await expect(getProjectTokenBudget(as('reader'), projects.site)).rejects.toMatchObject({ status: 403 });
        });
    });

    describe.each(["an agent's", "a project's"] as const)('%s budget', (whose) => {
        const { set, mine, theirs, stored } = SETTERS[whose];

        it.each([0, BUDGET_RUN_TOKEN_CEILING, MAX_MONTHLY_TOKEN_BUDGET])('may be %i, and none again', async (budget) => {
            expect((await set('owner', mine(), budget)).status).toBe(200);
            expect(await stored()).toBe(budget);
            expect((await set('owner', mine(), null)).status).toBe(200);
            expect(await stored()).toBeNull();
        });

        it.each([1, BUDGET_RUN_TOKEN_CEILING - 1, -1, MAX_MONTHLY_TOKEN_BUDGET + 1, 250_000.5, '1000000', undefined])('is never %p', async (budget) => {
            await set('owner', mine(), 400_000);
            expect((await set('owner', mine(), budget)).status).toBe(400);
            expect(await stored()).toBe(400_000);
        });

        it('below one run is refused with why, in both languages', async () => {
            const said = async (locale: string) => ((await (await set('owner', mine(), 100_000, locale)).json()) as { error: { message: string } }).error.message;
            expect(await said('en')).toBe('A monthly token budget is 0, for no runs, or a whole number from 200000 to 2000000000. One below what a single run may use would refuse every run.');
            expect(await said('bg')).toMatch(/^Месечният бюджет от токени е 0, .* от 200000 до 2000000000\./);
        });

        it("of another workspace's is not found, from either side", async () => {
            expect((await set('owner', theirs(), 1_000_000)).status).toBe(404);
            expect((await set('stranger', mine(), 1_000_000)).status).toBe(404);
            expect([await agentRow(agents.theirs), (await projectRow(projects.theirs)).agentMonthlyTokenBudget, await stored()]).toEqual([null, null, null]);
        });
    });

    it('a retired agent and an archived project take none, and say why', async () => {
        const agent = await setAgent('owner', agents.retired, 1_000_000);
        expect([agent.status, await agent.json()]).toEqual([409, { error: expect.objectContaining({ message: 'This agent is retired, so it starts no more runs and its budget no longer changes.' }) }]);
        const project = await setProject('owner', projects.closed, 1_000_000);
        expect([project.status, await project.json()]).toEqual([409, { error: expect.objectContaining({ message: 'The project is archived.' }) }]);
        expect([await agentRow(agents.retired), (await projectRow(projects.closed)).agentMonthlyTokenBudget]).toEqual([null, null]);
        // Its figures are still read.
        expect((await readProject('owner', projects.closed)).status).toBe(200);
    });

    it('every change leaves one audit row with both values; saving what is there leaves none, nor a new version', async () => {
        const [agentRows, projectRows] = [(await audited('AGENT_TOKEN_BUDGET_SET', agents.mine)).length, (await projectChanges()).length];
        for (const budget of [1_000_000, 1_000_000, 0, null]) {
            await setAgent('admin', agents.mine, budget);
            await setProject('editor', projects.site, budget);
        }
        const mine = (await audited('AGENT_TOKEN_BUDGET_SET', agents.mine)).slice(agentRows);
        expect(mine.map((r) => r.userId)).toEqual([users.admin, users.admin, users.admin]);
        expect(mine.map((r) => { const d = r.detailsJson as { before: unknown; after: unknown }; return [d.before, d.after]; })).toEqual([
            [{ monthlyTokenBudget: null }, { monthlyTokenBudget: 1_000_000 }],
            [{ monthlyTokenBudget: 1_000_000 }, { monthlyTokenBudget: 0 }],
            [{ monthlyTokenBudget: 0 }, { monthlyTokenBudget: null }],
        ]);
        const project = (await projectChanges()).slice(projectRows);
        expect(project.map((r) => r.userId)).toEqual([users.editor, users.editor, users.editor]);
        expect(project.map((r) => r.metadataJson)).toEqual([
            { previousBudget: null, budget: 1_000_000 },
            { previousBudget: 1_000_000, budget: 0 },
            { previousBudget: 0, budget: null },
        ]);

        const { version } = await projectRow(projects.site);
        await setProject('editor', projects.site, null);
        expect((await projectRow(projects.site)).version).toBe(version);
        await setProject('editor', projects.site, 0);
        expect((await projectRow(projects.site)).version).toBe(version + 1);
    });
});
