/**
 * The PM roadmap's refusal (Islestone module A16e; Islestone's
 * `tests/integration/roadmap-too-large.test.ts`, same licensor): above its
 * project or milestone limit it is a 422 `ROADMAP_TOO_LARGE` carrying the
 * count, never a cut list. The limits are lowered
 * here (500 projects and 2,000 milestones would take minutes to create
 * through the usecases); the code path is the real one.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

jest.mock('@/lib/pm/goals/roadmap', () => ({
    ...jest.requireActual('@/lib/pm/goals/roadmap'),
    ROADMAP_PROJECT_LIMIT: 2,
    ROADMAP_MILESTONE_LIMIT: 1,
}));

import type { RequestContext } from '@/app-layer/types';
import { createInitiative } from '@/app-layer/usecases/pm/initiative';
import { createMilestone } from '@/app-layer/usecases/pm/milestone';
import { createProject } from '@/app-layer/usecases/pm/project';
import { getRoadmap } from '@/app-layer/usecases/pm/roadmap';
import { createTeam } from '@/app-layer/usecases/pm/team';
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
const A = `pm-rdl-${SUITE}`;
const ORG = `pm-rdl-org-${SUITE}`;
const users: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

/** A context of `key` holding `pmRole`'s keys. */
function as(key: string, pmRole: string, inflectRole: Role): RequestContext {
    const moduleRoles = { PM: pmRole };
    return makeRequestContext(inflectRole, {
        tenantId: A,
        tenantSlug: A,
        userId: users[key],
        heldModules: ['PM'],
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(inflectRole), moduleRoles as never),
    });
}

async function openWorkspace(members: ReadonlyArray<readonly [key: string, role: Role]>) {
    process.env.MODULE_PREVIEW_PM_TENANTS = A;
    orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
    await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: orgId } });
    await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
    for (const [key, role] of members) {
        const email = `pm-rdl-${key}-${SUITE}@example.com`;
        users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users[key]!, role } });
    }
}

async function closeWorkspace() {
    if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
    else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
    await deleteAuditRowsForTenants(prisma, [A]);
    await prisma.tenant.updateMany({ where: { id: A }, data: { deletedAt: new Date() } });
    await prisma.notification.deleteMany({ where: { tenantId: A } });
    await prisma.workItem.deleteMany({ where: { tenantId: A } });
    await prisma.goal.deleteMany({ where: { tenantId: A } });
    await prisma.initiative.deleteMany({ where: { tenantId: A } });
    await prisma.tenantMembership.deleteMany({ where: { tenantId: A } });
    await prisma.tenant.deleteMany({ where: { id: A } });
    await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
    await prisma.organization.deleteMany({ where: { id: orgId } });
    await deleteAuditRowsForUsers(prisma, Object.values(users));
    await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
    await prisma.$disconnect();
}

async function detailsOf(p: Promise<unknown>): Promise<unknown> {
    try {
        await p;
    } catch (err) {
        const e = err as { status?: number; details?: unknown };
        return { status: e.status, details: e.details };
    }
    return 'no error';
}

describeFn('the PM roadmap refuses a scope over its limits', () => {
    let owner: RequestContext;
    let teamId = '';

    beforeAll(async () => {
        await openWorkspace([['owner', 'OWNER']]);
        owner = as('owner', 'OWNER', 'OWNER');
        teamId = (await createTeam(owner, { name: 'Core' })).id;
    });
    afterAll(closeWorkspace);

    it('two milestones over a limit of one: 422 with the count', async () => {
        const project = await createProject(owner, { teamId, name: 'Only', keyPrefix: 'RL1' });
        await createMilestone(owner, project.id, { name: 'One', dueDate: '2051-01-31' });
        await createMilestone(owner, project.id, { name: 'Two', dueDate: '2051-02-28' });
        expect(await detailsOf(getRoadmap(owner))).toEqual({ status: 422, details: { reason: 'ROADMAP_TOO_LARGE', count: 2, limit: 1, what: 'milestones' } });
    });

    it('three projects over a limit of two: 422 with the real count; a narrower filter passes', async () => {
        const ini = await createInitiative(owner, { name: 'Narrow' });
        await createProject(owner, { teamId, name: 'Second', keyPrefix: 'RL2' });
        await createProject(owner, { teamId, name: 'Third', keyPrefix: 'RL3' });
        await createProject(owner, { teamId, name: 'Fourth', keyPrefix: 'RL4', initiativeId: ini.id });
        expect(await detailsOf(getRoadmap(owner))).toEqual({ status: 422, details: { reason: 'ROADMAP_TOO_LARGE', count: 4, limit: 2, what: 'projects' } });
        const narrowed = await getRoadmap(owner, { initiativeId: ini.id });
        expect(narrowed.projects.map((p) => p.name)).toEqual(['Fourth']);
    });
});
