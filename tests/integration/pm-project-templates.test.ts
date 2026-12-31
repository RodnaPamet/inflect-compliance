/**
 * The PM module's project templates (Islestone module A7c2), against a real
 * database:
 *
 *   - what migration `20261219250000_pm_project_templates` declares that
 *     Prisma cannot (the C collation of the order, the content version, the
 *     policies, the grants), read from the catalogue;
 *   - the isolation the table carries: another workspace's rows, and a
 *     transaction whose context does not hold PM, see nothing;
 *   - "Save as template": the live fields and options, the milestones as
 *     offsets, the item templates and (when asked) the open items with their
 *     open sub-items, encrypted at rest, a name unique in the workspace; the
 *     list, rename, archive, restore and delete; who may do what;
 *   - a project made from a template: the fields, milestones dated from
 *     today, item templates and starter items with their sub-items, types and
 *     labels matched by name and what matches nothing reported, an archived
 *     template refused.
 *
 * Islestone's `tests/integration/templates.test.ts` project-template half,
 * same licensor, on the module's tables, keys and contexts.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { DB_AVAILABLE } from './db-helper';
import { runInTenantContext } from '@/lib/db-context';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { addDays, dayKey } from '@/app-layer/domain/pm/cycle';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createWorkItemType, listWorkItemTypes, updateWorkItemType } from '@/app-layer/usecases/pm/work-item-type';
import { listWorkflowStates } from '@/app-layer/usecases/pm/workflow-state';
import { createLabel } from '@/app-layer/usecases/pm/label';
import { addCustomFieldOption, createCustomField, listCustomFields, updateCustomFieldOption } from '@/app-layer/usecases/pm/custom-field';
import { createWorkItem, listSubItems, listWorkItems, setWorkItemState } from '@/app-layer/usecases/pm/work-item';
import { cycleToday } from '@/app-layer/usecases/pm/cycle';
import { createMilestone, listMilestones } from '@/app-layer/usecases/pm/milestone';
import { createWorkItemTemplate, listWorkItemTemplates } from '@/app-layer/usecases/pm/work-item-template';
import { deleteProjectTemplate, listProjectTemplates, saveProjectAsTemplate, updateProjectTemplate } from '@/app-layer/usecases/pm/project-template';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-ptpl-a-${SUITE}`;
const B = `pm-ptpl-b-${SUITE}`;
const ORG = `pm-ptpl-org-${SUITE}`;
const users: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

/** A context of `key` in `tenantId`, holding `pmRole`'s keys. */
function as(key: string, pmRole: string | null, tenantId = A, inflectRole: Role = 'OWNER', heldModules: GrantedModuleId[] = ['PM']) {
    const moduleRoles = pmRole ? { PM: pmRole } : {};
    return makeRequestContext(inflectRole, {
        tenantId,
        tenantSlug: tenantId,
        userId: users[key],
        heldModules,
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(inflectRole), moduleRoles as never),
    });
}

const reason = (p: Promise<unknown>) =>
    p.then(
        () => 'written',
        (e: { details?: { reason?: string }; status?: number; message: string }) => e.details?.reason ?? `${e.status}: ${e.message}`,
    );
const day = (n: number) => dayKey(addDays(cycleToday(), n));

describeFn('the PM project templates', () => {
    let teamId = '';
    let otherTeamId = '';
    let typeId = '';
    let sourceId = '';
    let labelId = '';
    let doneId = '';

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const key of ['owner', 'member', 'viewer', 'ownerB']) {
            const email = `pm-ptpl-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
        }
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.owner, role: 'OWNER' } });
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.member, role: 'EDITOR' } });
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.viewer, role: 'READER' } });
        await prisma.tenantMembership.create({ data: { tenantId: B, userId: users.ownerB, role: 'OWNER' } });
        const owner = as('owner', 'OWNER');
        teamId = (await createTeam(owner, { name: 'Core' })).id;
        otherTeamId = (await createTeam(owner, { name: 'Other' })).id;
        typeId = (await listWorkItemTypes(owner))[0]!.id;
        sourceId = (await createProject(owner, { teamId, name: 'Source', keyPrefix: 'SRC' })).id;
        labelId = (await createLabel(owner, { name: `Shared ${SUITE}` })).id;
        doneId = (await listWorkflowStates(owner, teamId)).find((s) => s.category === 'DONE')!.id;

        // What the source project holds: a field with a live and an archived option, two milestones, an item template, items.
        const field = await createCustomField(owner, sourceId, { name: 'Stage', type: 'SELECT', options: [{ name: 'Live' }] });
        const gone = await addCustomFieldOption(owner, sourceId, field.id, { name: 'Gone' });
        await updateCustomFieldOption(owner, sourceId, field.id, gone.options.find((o) => o.name === 'Gone')!.id, { archived: true });
        const beta = await createMilestone(owner, sourceId, { name: 'Beta', dueDate: day(14) });
        await createMilestone(owner, sourceId, { name: 'Launch' });
        await createWorkItemTemplate(owner, sourceId, { name: 'Bug', title: 'A bug', typeId, labelIds: [labelId], assigneeId: users.member, dueInDays: 2, subItems: [{ title: 'Reproduce' }] });
        const open = await createWorkItem(owner, { projectId: sourceId, typeId, title: 'Plan the launch', description: 'Steps', labelIds: [labelId], dueDate: day(10), milestoneId: beta.id, assigneeId: users.member });
        await createWorkItem(owner, { projectId: sourceId, typeId, title: 'Book the venue', parentId: open.id });
        const closedSub = await createWorkItem(owner, { projectId: sourceId, typeId, title: 'Done already', parentId: open.id });
        await setWorkItemState(owner, closedSub.id, { stateId: doneId });
        const closed = await createWorkItem(owner, { projectId: sourceId, typeId, title: 'Closed item' });
        await setWorkItemState(owner, closed.id, { stateId: doneId });
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A, B]);
        await prisma.tenant.updateMany({ where: { id: { in: [A, B] } }, data: { deletedAt: new Date() } });
        await prisma.workItem.updateMany({ where: { tenantId: { in: [A, B] } }, data: { assigneeId: null, milestoneId: null } });
        await prisma.workItemTemplate.updateMany({ where: { tenantId: { in: [A, B] } }, data: { assigneeId: null } });
        // The bells the writes above rang (A12b).
        await prisma.notification.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    describe('what the migration declares', () => {
        it('the table is in `pm`, forced, with the canonical policies and the RESTRICTIVE module policy; app_user reads and writes it', async () => {
            const rows = await prisma.$queryRaw<Array<{ policyname: string; permissive: string }>>`
                SELECT policyname, permissive FROM pg_policies WHERE schemaname = 'pm' AND tablename = 'ProjectTemplate'`;
            expect(rows.map((r) => r.policyname).sort()).toEqual(['module_visibility', 'superuser_bypass', 'tenant_isolation', 'tenant_isolation_insert']);
            expect(rows.find((r) => r.policyname === 'module_visibility')?.permissive).toBe('RESTRICTIVE');
            const forced = await prisma.$queryRaw<Array<{ relname: string }>>`
                SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = 'pm' AND c.relrowsecurity AND c.relforcerowsecurity AND c.relname = 'ProjectTemplate'`;
            expect(forced).toEqual([{ relname: 'ProjectTemplate' }]);
            const grants = await prisma.$queryRaw<Array<{ privilege_type: string }>>`
                SELECT privilege_type FROM information_schema.role_table_grants
                 WHERE table_schema = 'pm' AND grantee = 'app_user' AND table_name = 'ProjectTemplate'`;
            expect(grants.map((g) => g.privilege_type).sort()).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
        });

        it('the order compares in the C collation, and the content version is the one the application writes', async () => {
            const collation = await prisma.$queryRaw<Array<{ collation_name: string | null }>>`
                SELECT collation_name FROM information_schema.columns
                 WHERE table_schema = 'pm' AND table_name = 'ProjectTemplate' AND column_name = 'sortKey'`;
            expect(collation).toEqual([{ collation_name: 'C' }]);
            const t = await saveProjectAsTemplate(as('owner', 'OWNER'), { fromProjectId: sourceId, name: `Version ${SUITE}` });
            await expect(prisma.projectTemplate.update({ where: { id: t.id }, data: { contentVersion: 2 } })).rejects.toThrow(/ProjectTemplate_content_version/);
            await deleteProjectTemplate(as('owner', 'OWNER'), t.id);
        });
    });

    describe('isolation', () => {
        it("another workspace sees none of B's templates, and a context without PM none of its own", async () => {
            const ownerB = as('ownerB', 'OWNER', B);
            const teamB = await createTeam(ownerB, { name: 'B team' });
            const projectB = await createProject(ownerB, { teamId: teamB.id, name: 'B', keyPrefix: 'BPT' });
            await saveProjectAsTemplate(ownerB, { fromProjectId: projectB.id, name: 'B template' });
            const count = (tenantId: string, held: GrantedModuleId[]) =>
                runInTenantContext(as('owner', 'OWNER', tenantId, 'OWNER', held), async (db) => {
                    const rows = await db.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "pm"."ProjectTemplate" WHERE "tenantId" = $1`, B);
                    return Number(rows[0]!.n);
                });
            expect(await count(A, ['PM'])).toBe(0);
            expect(await count(B, [])).toBe(0);
            expect(await count(B, ['PM'])).toBe(1);
        });
    });

    describe('save as template', () => {
        it('captures the live fields and options, milestones as offsets, item templates and the open items with their open sub-items, encrypted', async () => {
            const owner = as('owner', 'OWNER');
            const t = await saveProjectAsTemplate(owner, { fromProjectId: sourceId, name: '  Launch kit  ', includeItems: true });
            expect(t).toMatchObject({ name: 'Launch kit', archived: false, counts: { customFields: 1, milestones: 2, itemTemplates: 1, items: 1 } });
            const stored = await prisma.$queryRaw<Array<{ contentJson: string }>>`SELECT "contentJson" FROM "pm"."ProjectTemplate" WHERE "id" = ${t.id}`;
            expect(stored[0]!.contentJson).toMatch(/^v[12]:/);
            const row = await runInTenantContext(owner, (db) => db.projectTemplate.findFirstOrThrow({ where: { id: t.id } }));
            const content = JSON.parse(row.contentJson);
            expect(content.customFields).toEqual([{ name: 'Stage', type: 'SELECT', options: [{ name: 'Live', color: null }] }]);
            expect(content.milestones).toEqual([{ name: 'Beta', dueInDays: 14 }, { name: 'Launch', dueInDays: null }]);
            expect(content.itemTemplates[0]).toMatchObject({ name: 'Bug', title: 'A bug', labelNames: [`Shared ${SUITE}`], dueInDays: 2, subItems: [{ title: 'Reproduce' }] });
            // No person is carried.
            expect(JSON.stringify(content)).not.toContain(users.member);
            expect(content.items).toHaveLength(1);
            expect(content.items[0]).toMatchObject({ title: 'Plan the launch', dueInDays: 10, milestoneIndex: 0, labelNames: [`Shared ${SUITE}`], subItems: [{ title: 'Book the venue' }] });
            const entry = await prisma.auditLog.findFirst({ where: { tenantId: A, action: 'PROJECT_TEMPLATE_CREATED', entityId: t.id } });
            expect(entry!.metadataJson).toMatchObject({ fromProjectId: sourceId, includeItems: true, items: 1 });
            expect(await reason(saveProjectAsTemplate(owner, { fromProjectId: sourceId, name: 'Launch kit' }))).toBe('TEMPLATE_NAME_TAKEN');
            // Without items, none are carried.
            const bare = await saveProjectAsTemplate(owner, { fromProjectId: sourceId, name: `Bare ${SUITE}` });
            expect(bare.counts?.items).toBe(0);
            await deleteProjectTemplate(owner, bare.id);
            await deleteProjectTemplate(owner, t.id);
        });

        it('list, rename, archive, restore and delete; who may: Members list names and use, only admins save and change', async () => {
            const owner = as('owner', 'OWNER');
            const t = await saveProjectAsTemplate(owner, { fromProjectId: sourceId, name: `Kit ${SUITE}` });
            const member = as('member', 'MEMBER', A, 'EDITOR');
            const asMember = await listProjectTemplates(member);
            expect(asMember.find((x) => x.id === t.id)).toEqual({ id: t.id, name: `Kit ${SUITE}`, archived: false, createdAt: t.createdAt });
            expect(await reason(saveProjectAsTemplate(member, { fromProjectId: sourceId, name: 'Mine' }))).toBe('PM_ADMIN_MANAGE_REQUIRED');
            expect(await reason(updateProjectTemplate(member, t.id, { name: 'Mine' }))).toBe('PM_ADMIN_MANAGE_REQUIRED');
            expect(await reason(deleteProjectTemplate(member, t.id))).toBe('PM_ADMIN_MANAGE_REQUIRED');
            expect(await reason(listProjectTemplates(as('viewer', 'VIEWER', A, 'READER')))).toBe('PM_PROJECTS_CREATE_REQUIRED');

            expect((await updateProjectTemplate(owner, t.id, { name: `Kit two ${SUITE}` })).name).toBe(`Kit two ${SUITE}`);
            await updateProjectTemplate(owner, t.id, { archived: true });
            expect((await listProjectTemplates(owner)).map((x) => x.id)).not.toContain(t.id);
            expect((await listProjectTemplates(owner, { includeArchived: true })).find((x) => x.id === t.id)?.archived).toBe(true);
            await updateProjectTemplate(owner, t.id, { archived: false });
            const actions = await prisma.auditLog.findMany({ where: { tenantId: A, entityId: t.id, action: { startsWith: 'PROJECT_TEMPLATE_' } }, orderBy: { createdAt: 'asc' } });
            expect(actions.map((a) => a.action)).toEqual(['PROJECT_TEMPLATE_CREATED', 'PROJECT_TEMPLATE_UPDATED', 'PROJECT_TEMPLATE_ARCHIVED', 'PROJECT_TEMPLATE_RESTORED']);
            await deleteProjectTemplate(owner, t.id);
            expect(await prisma.projectTemplate.count({ where: { id: t.id } })).toBe(0);
        });
    });

    describe('a project from a template', () => {
        it('makes the fields, milestones dated from today, item templates and starter items with their sub-items', async () => {
            const owner = as('owner', 'OWNER');
            const t = await saveProjectAsTemplate(owner, { fromProjectId: sourceId, name: `Use ${SUITE}`, includeItems: true });
            const made = await createProject(owner, { teamId, name: 'From kit', keyPrefix: 'KIT', templateId: t.id });
            expect(made).toMatchObject({ fromTemplate: { counts: { customFields: 1, milestones: 2, itemTemplates: 1, items: 2 }, skipped: [] } });
            const fields = await listCustomFields(owner, made.id);
            expect(fields.map((f) => [f.name, f.options.map((o) => o.name)])).toEqual([['Stage', ['Live']]]);
            const milestones = await listMilestones(owner, made.id);
            expect(milestones.map((m) => [m.name, m.dueDate])).toEqual([['Beta', day(14)], ['Launch', null]]);
            const templates = await listWorkItemTemplates(owner, made.id);
            expect(templates[0]).toMatchObject({ name: 'Bug', typeId, labelIds: [labelId], assigneeId: null, dueInDays: 2, subItems: [{ title: 'Reproduce' }] });
            const items = (await listWorkItems(owner, { projectId: made.id })).items;
            const top = items.find((i) => i.title === 'Plan the launch')!;
            expect(top).toMatchObject({ dueDate: day(10), milestoneId: milestones[0]!.id, assigneeId: null });
            expect((await listSubItems(owner, top.id)).items.map((s) => s.title)).toEqual(['Book the venue']);
            const entry = await prisma.auditLog.findFirst({ where: { tenantId: A, action: 'PROJECT_CREATED', entityId: made.id } });
            expect(entry!.metadataJson).toMatchObject({ projectTemplateId: t.id, items: 2, templateSkipped: [] });
            const starter = await prisma.auditLog.findFirst({ where: { tenantId: A, action: 'WORK_ITEM_CREATED', entityId: top.id } });
            expect(starter!.metadataJson).toMatchObject({ projectTemplateId: t.id });
        });

        it('what came from outside stays so in a project made of it (6.3e2)', async () => {
            const owner = as('owner', 'OWNER');
            const src = await createProject(owner, { teamId, name: 'Asked', keyPrefix: 'ASK' });
            for (const [title, asked] of [['A request', true], ['Our own', false]] as const) {
                const { id: parentId } = await createWorkItem(owner, { projectId: src.id, typeId, title });
                await createWorkItem(owner, { projectId: src.id, typeId, title: `${title}: first`, parentId });
                await prisma.workItem.update({ where: { id: parentId }, data: { fromOutside: asked } });
            }
            await prisma.workItem.updateMany({ where: { projectId: src.id, title: 'Our own: first' }, data: { fromOutside: true } });
            const t = await saveProjectAsTemplate(owner, { fromProjectId: src.id, name: `Asked ${SUITE}`, includeItems: true });
            const made = await createProject(owner, { teamId, name: 'Asked again', keyPrefix: 'ASA', templateId: t.id });
            const marks = await prisma.workItem.findMany({ where: { projectId: made.id }, select: { title: true, fromOutside: true } });
            expect(Object.fromEntries(marks.map((m) => [m.title, m.fromOutside]))).toEqual({ 'A request': true, 'A request: first': false, 'Our own': false, 'Our own: first': true });
            // One saved before the question was asked cannot tell, so all of it counts as from outside.
            await runInTenantContext(owner, async (db) => {
                const { contentJson } = await db.projectTemplate.findUniqueOrThrow({ where: { id: t.id }, select: { contentJson: true } });
                const old = contentJson.replace(/,"fromOutside":(true|false)/g, '');
                expect([contentJson.includes('"fromOutside":'), old.includes('"fromOutside":')]).toEqual([true, false]);
                await db.projectTemplate.update({ where: { id: t.id }, data: { contentJson: old } });
            });
            const later = await createProject(owner, { teamId, name: 'Asked long ago', keyPrefix: 'ASL', templateId: t.id });
            expect(await prisma.workItem.count({ where: { projectId: later.id, fromOutside: true } })).toBe(4);
            await deleteProjectTemplate(owner, t.id);
        });

        it("matches types and labels by name, a team's own label first, and names what matches nothing", async () => {
            const owner = as('owner', 'OWNER');
            const kind = `Kind ${SUITE}`;
            const ownType = (await createWorkItemType(owner, { name: kind })).id;
            const sharedName = `Tag ${SUITE}`;
            await createLabel(owner, { name: sharedName });
            const teamLabel = await createLabel(owner, { name: sharedName, teamId: otherTeamId });
            const src = await createProject(owner, { teamId, name: 'Named', keyPrefix: 'NAM' });
            await createWorkItemTemplate(owner, src.id, { name: 'Typed', title: 'Typed', typeId: ownType });
            const shared = (await listWorkItemTemplates(owner, src.id))[0]!;
            expect(shared.typeId).toBe(ownType);
            const t = await saveProjectAsTemplate(owner, { fromProjectId: src.id, name: `Named ${SUITE}` });
            // The type is renamed, so the template's name matches nothing; the label is recreated per team.
            await updateWorkItemType(owner, ownType, { name: `${kind} renamed` });
            const made = await createProject(owner, { teamId: otherTeamId, name: 'Named copy', keyPrefix: 'NMC', templateId: t.id });
            expect(made.fromTemplate?.skipped).toEqual([`type:${kind}`]);
            expect((await listWorkItemTemplates(owner, made.id))[0]!.typeId).not.toBe(ownType);
            // A label by name on the other team resolves to that team's own one.
            const withLabel = await createProject(owner, { teamId, name: 'Labelled', keyPrefix: 'LBL' });
            await createWorkItemTemplate(owner, withLabel.id, { name: 'Tagged', title: 'Tagged', labelIds: [(await prisma.label.findFirstOrThrow({ where: { tenantId: A, name: sharedName, teamId: null } })).id] });
            const lt = await saveProjectAsTemplate(owner, { fromProjectId: withLabel.id, name: `Tagged ${SUITE}` });
            const onOther = await createProject(owner, { teamId: otherTeamId, name: 'Tagged copy', keyPrefix: 'TGC', templateId: lt.id });
            expect((await listWorkItemTemplates(owner, onOther.id))[0]!.labelIds).toEqual([teamLabel.id]);
        });

        it('refuses an archived or missing template, and leaves no project behind', async () => {
            const owner = as('owner', 'OWNER');
            const t = await saveProjectAsTemplate(owner, { fromProjectId: sourceId, name: `Archived ${SUITE}` });
            await updateProjectTemplate(owner, t.id, { archived: true });
            expect(await reason(createProject(owner, { teamId, name: 'No', keyPrefix: 'NOA', templateId: t.id }))).toBe('TEMPLATE_ARCHIVED');
            expect(await reason(createProject(owner, { teamId, name: 'No', keyPrefix: 'NOB', templateId: 'missing' }))).toMatch(/Template not found/);
            expect(await prisma.project.count({ where: { tenantId: A, keyPrefix: { in: ['NOA', 'NOB'] } } })).toBe(0);
        });
    });
});
