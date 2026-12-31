/**
 * The seed's PM workspace (Islestone module HM): an organization of its own
 * (`acme-pm`) that holds the PM module, one workspace of it (`acme-projects`),
 * its owner and a reader, and a small project's worth of records.
 *
 * ═══ WHY A WORKSPACE OF ITS OWN ═══
 *
 * The nightly security scan and the browser suite both run on `prisma/seed.ts`,
 * and a module is granted to an ORGANIZATION. `acme-org` stays without one:
 *
 *   - when this was written PM could not stand beside CRM or ERP (owner
 *     decision 836, changed by 862), and a grant to `acme-org` would have kept
 *     both of them out of the seed;
 *   - the four other scan roles, and every spec that reads `acme-corp`, reach
 *     exactly what they reached before.
 *
 * The organization is in EXPLICIT mode, which is how the module is sold alone:
 * its workspaces reach the Platform's pages and PM, and nothing of GRC. So a
 * scan that starts there spends its minutes on the module.
 *
 * The grant is half of it. The release flag must name the workspace too
 * (`MODULE_PREVIEW_PM_TENANTS`), for the server AND for this seed, whose
 * records go through the module's gate like anybody's. The scan workflows, the
 * E2E job and `.env.e2e.example` name it. Any other run makes the workspace
 * without its records, and a later run that names it adds them.
 *
 * The records exist because a page nobody links to is a page the scan's spider
 * never finds: one of each kind that has a page of its own.
 *
 * Everything goes through the product's own usecases, as `createTenantWithOwner`
 * does for `acme-corp`. Idempotent: a second run finds the project and stops.
 */
import type { PrismaClient } from '@prisma/client';

import { resolveMemberContext } from '@/app-layer/context-system';
import { setOrganizationModuleGrantAsPlatform, setOrganizationModulePolicyAsPlatform } from '@/app-layer/usecases/org-module-grants';
import { createTenantUnderOrg } from '@/app-layer/usecases/org-tenants';
import { createChecklist } from '@/app-layer/usecases/pm/checklist';
import { createCycle } from '@/app-layer/usecases/pm/cycle';
import { createDashboard } from '@/app-layer/usecases/pm/dashboard';
import { createGoal } from '@/app-layer/usecases/pm/goal';
import { createInitiative } from '@/app-layer/usecases/pm/initiative';
import { createMilestone } from '@/app-layer/usecases/pm/milestone';
import { createPage } from '@/app-layer/usecases/pm/page';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem } from '@/app-layer/usecases/pm/work-item';
import { addComment } from '@/app-layer/usecases/pm/work-item-collab';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { listWorkflowStates } from '@/app-layer/usecases/pm/workflow-state';
import type { RequestContext } from '@/app-layer/types';
import { moduleFlagAdmits } from '@/lib/modules/tenant-modules';
import { getOrgPermissions } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';

/** The organization that holds PM, and its one seeded workspace. */
export const PM_SEED_ORG_SLUG = 'acme-pm';
export const PM_SEED_WORKSPACE_SLUG = 'acme-projects';
/** The project every record hangs on; its key is in the addresses. */
export const PM_SEED_PROJECT_KEY = 'SITE';

/** Who can sign in there: the widest and the narrowest of the module's own roles. */
export const PM_SEED_OWNER_EMAIL = 'pm-owner@acme.com';
export const PM_SEED_READER_EMAIL = 'pm-reader@acme.com';

const DAY_MS = 86_400_000;

/** The date `days` from now, as the module's date-only fields take it. */
function day(days: number): string {
    return new Date(Date.now() + days * DAY_MS).toISOString().slice(0, 10);
}

async function seedPerson(prisma: PrismaClient, email: string, name: string, passwordHash: string): Promise<string> {
    const user = await prisma.user.upsert({
        where: { emailHash: hashForLookup(email) },
        update: {},
        create: { email, emailHash: hashForLookup(email), passwordHash, name },
    });
    return user.id;
}

/** The organization, its grant, its workspace and its two people. */
async function seedWorkspace(prisma: PrismaClient, passwordHash: string): Promise<{ tenantId: string; ownerId: string }> {
    const ownerId = await seedPerson(prisma, PM_SEED_OWNER_EMAIL, 'Petra Planner', passwordHash);
    const readerId = await seedPerson(prisma, PM_SEED_READER_EMAIL, 'Rosa Reader', passwordHash);
    const organization = await prisma.organization.upsert({
        where: { slug: PM_SEED_ORG_SLUG },
        update: {},
        create: { name: 'Acme Projects', slug: PM_SEED_ORG_SLUG },
    });
    await prisma.orgMembership.upsert({
        where: { organizationId_userId: { organizationId: organization.id, userId: ownerId } },
        update: {},
        create: { organizationId: organization.id, userId: ownerId, role: 'ORG_OWNER', acceptedAt: new Date() },
    });
    // Before the first workspace: the mode is refused to an organization that has one.
    await setOrganizationModulePolicyAsPlatform({ organizationSlug: PM_SEED_ORG_SLUG, mode: 'EXPLICIT', requestId: 'seed-pm' });
    await setOrganizationModuleGrantAsPlatform({ organizationSlug: PM_SEED_ORG_SLUG, module: 'PM', granted: true, requestId: 'seed-pm' });

    const existing = await prisma.tenant.findUnique({ where: { slug: PM_SEED_WORKSPACE_SLUG }, select: { id: true } });
    const tenantId =
        existing?.id ??
        (
            await createTenantUnderOrg(
                {
                    requestId: 'seed-pm',
                    userId: ownerId,
                    organizationId: organization.id,
                    orgSlug: PM_SEED_ORG_SLUG,
                    orgRole: 'ORG_OWNER',
                    permissions: getOrgPermissions('ORG_OWNER'),
                },
                { name: 'Acme Projects', slug: PM_SEED_WORKSPACE_SLUG },
            )
        ).tenant.id;
    await prisma.tenantMembership.upsert({
        where: { tenantId_userId: { tenantId, userId: readerId } },
        update: {},
        create: { tenantId, userId: readerId, role: 'READER', acceptedAt: new Date() },
    });
    return { tenantId, ownerId };
}

/** One of each record that has a page of its own, in one project. */
async function seedRecords(ctx: RequestContext): Promise<void> {
    const team = await createTeam(ctx, { name: 'Web team' });
    const project = await createProject(ctx, { teamId: team.id, name: 'Website relaunch', keyPrefix: PM_SEED_PROJECT_KEY, dueDate: day(60) });
    const types = await listWorkItemTypes(ctx);
    const states = await listWorkflowStates(ctx, team.id);
    const typeId = (types.find((t) => t.name === 'Feature') ?? types[0]!).id;
    const stateId = (name: string) => (states.find((s) => s.name === name) ?? states[0]!).id;

    const cycle = await createCycle(ctx, { teamId: team.id, name: 'Sprint 1', startsOn: day(-3), endsOn: day(10) });
    const milestone = await createMilestone(ctx, project.id, { name: 'Public beta', dueDate: day(21) });
    const goal = await createGoal(ctx, { title: 'A site customers can finish an order on', dueDate: day(80) });
    await createInitiative(ctx, { name: 'Checkout without an account', goalId: goal.id, dueDate: day(45) });

    const items: ReadonlyArray<{ title: string; state: string; description?: string }> = [
        { title: 'Redesign the home page', state: 'In progress', description: 'One clear outcome for a first visit.\n\nNo change for signed-in customers.' },
        { title: 'Write the redirect map from the old addresses', state: 'Todo' },
        { title: 'Search results show archived products', state: 'Todo' },
        { title: 'Load test the checkout', state: 'Backlog' },
        { title: 'Set up the staging domain', state: 'Done' },
    ];
    for (const [i, item] of items.entries()) {
        // One after the other: a project's keys are allocated in order.
        const made = await createWorkItem(ctx, {
            projectId: project.id,
            typeId,
            title: item.title,
            description: item.description,
            stateId: stateId(item.state),
            priority: i === 0 ? 'HIGH' : 'MEDIUM',
            assigneeId: i % 2 === 0 ? ctx.userId : null,
            cycleId: i < 2 ? cycle.id : null,
            milestoneId: i < 3 ? milestone.id : null,
            goalId: i === 0 ? goal.id : null,
            startDate: day(i),
            dueDate: day(i + 5),
        });
        if (i === 0) await addComment(ctx, made.id, { body: 'The new photos arrive on Thursday.' });
    }

    await createPage(ctx, { projectId: null, title: 'Team handbook' });
    await createPage(ctx, { projectId: project.id, title: 'Relaunch brief' });
    await createPage(ctx, { projectId: project.id, title: 'Page flow', kind: 'CANVAS' });
    await createChecklist(ctx, project.id, { name: 'Before a release', sections: [{ title: 'Checks', checks: [{ title: 'The redirects answer' }, { title: 'The backup ran' }] }] });
    await createDashboard(ctx, {
        name: 'Relaunch',
        visibility: 'SHARED',
        widgets: [{ type: 'COUNTS', title: 'Open work', config: { scope: { filters: {} }, window: { kind: 'weeks', weeks: 12 } }, position: { x: 0, y: 0 }, size: { w: 12, h: 3 } }],
    });
}

/**
 * What became of the project's records: made now, made by an earlier run, or
 * not made because the release flag does not name the workspace here.
 */
export type PmSeedRecords = 'made' | 'kept' | 'flag-off';

export async function seedPmWorkspace(prisma: PrismaClient, passwordHash: string): Promise<{ readonly tenantId: string; readonly records: PmSeedRecords }> {
    const { tenantId, ownerId } = await seedWorkspace(prisma, passwordHash);
    if (!moduleFlagAdmits('PM', PM_SEED_WORKSPACE_SLUG)) return { tenantId, records: 'flag-off' };
    const project = await prisma.project.findFirst({ where: { tenantId, keyPrefix: PM_SEED_PROJECT_KEY }, select: { id: true } });
    if (project) return { tenantId, records: 'kept' };
    const ctx = await resolveMemberContext({ tenantId, userId: ownerId, job: 'seed-pm' });
    if (!ctx) throw new Error(`seed: ${PM_SEED_OWNER_EMAIL} is not an active member of ${PM_SEED_WORKSPACE_SLUG}`);
    await seedRecords(ctx);
    return { tenantId, records: 'made' };
}
