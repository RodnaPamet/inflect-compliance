/**
 * Two workspaces that hold the PM module, for the checklists' suites (Islestone
 * module A33): A with an Owner, two Members, a Viewer and a person with no role in
 * the module; B with an Owner. Each suite passes its own tag, so suites never meet.
 */
import type { PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import type { RequestContext } from '@/app-layer/types';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import type { ChecklistContentInput, ChecklistData } from '@/lib/pm/checklists/types';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from './audit-cleanup';
import { makeRequestContext } from './make-context';

export interface ChecklistWorld {
    a: string;
    b: string;
    users: Record<string, string>;
    teamId: string;
    projectId: string;
    otherProjectId: string;
    typeId: string;
    /** A context for a member of A (or of `tenantId`), by their module role. */
    as(key: string, pmRole?: string, inflectRole?: Role, tenantId?: string): RequestContext;
    owner(): RequestContext;
    member(): RequestContext;
    viewer(): RequestContext;
    outsider(): RequestContext;
    addUser(key: string, role: Role, tenantId?: string): Promise<string>;
    audits(entityId: string, action: string): Promise<number>;
    end(): Promise<void>;
}

export async function makeChecklistWorld(prisma: PrismaClient, tag: string): Promise<ChecklistWorld> {
    const suite = randomUUID().slice(0, 8);
    const [a, b, org] = [`pm-${tag}-a-${suite}`, `pm-${tag}-b-${suite}`, `pm-${tag}-org-${suite}`];
    const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;
    process.env.MODULE_PREVIEW_PM_TENANTS = `${a},${b}`;
    const users: Record<string, string> = {};
    const orgId = (await prisma.organization.create({ data: { name: org, slug: org } })).id;
    for (const id of [a, b]) await prisma.tenant.create({ data: { id, name: id, slug: id, organizationId: orgId } });
    await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });

    const as: ChecklistWorld['as'] = (key, pmRole = 'MEMBER', inflectRole = 'EDITOR', tenantId = a) => {
        const moduleRoles = { PM: pmRole };
        return makeRequestContext(inflectRole, {
            tenantId,
            tenantSlug: tenantId,
            userId: users[key],
            heldModules: ['PM'],
            moduleRoles,
            appPermissions: withModuleRoles(getPermissionsForRole(inflectRole), moduleRoles as never),
        });
    };
    const addUser: ChecklistWorld['addUser'] = async (key, role, tenantId = a) => {
        const email = `pm-${tag}-${key}-${suite}@example.com`;
        users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } })).id;
        await prisma.tenantMembership.create({ data: { tenantId, userId: users[key]!, role } });
        return users[key]!;
    };
    const owner = () => as('owner', 'OWNER', 'OWNER');
    for (const [key, role] of [['owner', 'OWNER'], ['max', 'EDITOR'], ['mia', 'EDITOR'], ['vic', 'READER'], ['noone', 'AI_ADMIN']] as const) await addUser(key, role);
    await addUser('bea', 'OWNER', b);
    const teamId = (await createTeam(owner(), { name: 'Site' })).id;
    const projectId = (await createProject(owner(), { teamId, name: 'Depot', keyPrefix: 'DEP' })).id;
    const otherProjectId = (await createProject(owner(), { teamId, name: 'Yard', keyPrefix: 'YRD' })).id;
    const typeId = (await listWorkItemTypes(owner()))[0]!.id;

    return {
        a,
        b,
        users,
        teamId,
        projectId,
        otherProjectId,
        typeId,
        as,
        owner,
        member: () => as('max'),
        viewer: () => as('vic', 'VIEWER', 'READER'),
        outsider: () => as('bea', 'OWNER', 'OWNER', b),
        addUser,
        audits: (entityId, action) => prisma.auditLog.count({ where: { tenantId: a, entityId, action } }),
        async end() {
            if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
            else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
            const both = { in: [a, b] };
            await deleteAuditRowsForTenants(prisma, [a, b]);
            await prisma.tenant.updateMany({ where: { id: both }, data: { deletedAt: new Date() } });
            await prisma.notification.deleteMany({ where: { tenantId: both } });
            await prisma.notificationOutbox.deleteMany({ where: { tenantId: both } });
            await prisma.tenantMembership.deleteMany({ where: { tenantId: both } });
            await prisma.tenant.deleteMany({ where: { id: both } });
            await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
            await prisma.organization.deleteMany({ where: { id: orgId } });
            const people = Object.values(users);
            await deleteAuditRowsForUsers(prisma, people);
            await prisma.user.deleteMany({ where: { id: { in: people } } });
        },
    };
}

/** A two-section checklist: an open section of two checks, then a signed one that needs evidence. */
export function checklistContent(name: string, extra: Partial<ChecklistContentInput> = {}): ChecklistContentInput {
    return {
        name,
        description: 'Before the doors open',
        sections: [
            { title: 'Outside', checks: [{ title: 'Gate locked' }, { title: 'Lights on', guidance: 'All four floodlights' }] },
            { title: 'Inside', signOffRequired: true, checks: [{ title: 'Alarm set', evidenceRequired: true }] },
        ],
        ...extra,
    };
}

/** A checklist's current version as the editor sends it back: every key kept. */
export function asChecklistInput(c: ChecklistData): ChecklistContentInput {
    return { name: c.current.name, description: c.current.description, recipientListId: c.recipientListId, sections: c.current.sections.map((s) => ({ ...s })) };
}
