/**
 * The PM module's item templates (Islestone module A7c1), against a real
 * database:
 *
 *   - what migration `20261219240000_pm_item_templates` declares that Prisma
 *     cannot (the C collation of the order, the "due in N days" range, the
 *     policies, the grants), read from the catalogue;
 *   - the isolation both tables carry: another workspace's rows, and a
 *     transaction whose context does not hold PM, see nothing;
 *   - the usecases the routes call: create (labels, assignee, field values,
 *     sub-items, a name unique in the project), list, change, archive,
 *     restore, reorder and delete, each audited, and who may do what;
 *   - a create from a template: the ONE projection, the request winning for
 *     every field it names, what no longer fits skipped and named, the
 *     sub-items made in the same transaction, an archived template refused;
 *   - a create's own field values, and a member's removal clearing a
 *     template's assignee.
 *
 * Islestone's `tests/integration/templates.test.ts` item-template half, same
 * licensor, on the module's tables, keys and contexts.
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
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { createLabel } from '@/app-layer/usecases/pm/label';
import { createCustomField, updateCustomField } from '@/app-layer/usecases/pm/custom-field';
import { createWorkItem, getWorkItem, listSubItems } from '@/app-layer/usecases/pm/work-item';
import { cycleToday } from '@/app-layer/usecases/pm/cycle';
import { createMilestone } from '@/app-layer/usecases/pm/milestone';
import { removeTenantMember } from '@/app-layer/usecases/tenant-admin';
import {
    createWorkItemTemplate,
    deleteWorkItemTemplate,
    listWorkItemTemplates,
    updateWorkItemTemplate,
} from '@/app-layer/usecases/pm/work-item-template';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-tpl-a-${SUITE}`;
const B = `pm-tpl-b-${SUITE}`;
const ORG = `pm-tpl-org-${SUITE}`;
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
const refusal = (p: Promise<unknown>) => p.then(() => 'written', (e: Error) => e.message);
const day = (n: number) => dayKey(addDays(cycleToday(), n));

describeFn('the PM item templates', () => {
    let teamId = '';
    let typeId = '';
    let otherTypeId = '';
    let projectId = '';
    let otherProjectId = '';
    let labelId = '';
    let textFieldId = '';
    let personFieldId = '';

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const key of ['owner', 'viewer', 'member', 'leaver', 'ownerB']) {
            const email = `pm-tpl-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
        }
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.owner, role: 'OWNER' } });
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.viewer, role: 'READER' } });
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.member, role: 'EDITOR' } });
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.leaver, role: 'EDITOR' } });
        await prisma.tenantMembership.create({ data: { tenantId: B, userId: users.ownerB, role: 'OWNER' } });
        const owner = as('owner', 'OWNER');
        teamId = (await createTeam(owner, { name: 'Core' })).id;
        const types = await listWorkItemTypes(owner);
        typeId = types[0]!.id;
        otherTypeId = types[1]!.id;
        projectId = (await createProject(owner, { teamId, name: 'Website', keyPrefix: 'TPL' })).id;
        otherProjectId = (await createProject(owner, { teamId, name: 'Mobile', keyPrefix: 'TPM' })).id;
        labelId = (await createLabel(owner, { name: `Bug ${SUITE}` })).id;
        textFieldId = (await createCustomField(owner, projectId, { name: 'Area', type: 'TEXT' })).id;
        personFieldId = (await createCustomField(owner, projectId, { name: 'Reviewer', type: 'PERSON' })).id;
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A, B]);
        await prisma.tenant.updateMany({ where: { id: { in: [A, B] } }, data: { deletedAt: new Date() } });
        await prisma.workItem.updateMany({ where: { tenantId: { in: [A, B] } }, data: { assigneeId: null, milestoneId: null } });
        await prisma.customFieldValue.deleteMany({ where: { tenantId: { in: [A, B] } } });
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
        it.each(['WorkItemTemplate', 'WorkItemTemplateLabel'])('%s is in `pm`, forced, with the canonical policies and the RESTRICTIVE module policy', async (table) => {
            const rows = await prisma.$queryRaw<Array<{ policyname: string; permissive: string }>>`
                SELECT policyname, permissive FROM pg_policies WHERE schemaname = 'pm' AND tablename = ${table}`;
            expect(rows.map((r) => r.policyname).sort()).toEqual(['module_visibility', 'superuser_bypass', 'tenant_isolation', 'tenant_isolation_insert']);
            expect(rows.find((r) => r.policyname === 'module_visibility')?.permissive).toBe('RESTRICTIVE');
            const forced = await prisma.$queryRaw<Array<{ relname: string }>>`
                SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = 'pm' AND c.relrowsecurity AND c.relforcerowsecurity AND c.relname = ${table}`;
            expect(forced).toEqual([{ relname: table }]);
            const grants = await prisma.$queryRaw<Array<{ privilege_type: string }>>`
                SELECT privilege_type FROM information_schema.role_table_grants
                 WHERE table_schema = 'pm' AND grantee = 'app_user' AND table_name = ${table}`;
            expect(grants.map((g) => g.privilege_type).sort()).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
        });

        it('the order compares in the C collation, and "due in N days" is held to 0..3650', async () => {
            const collation = await prisma.$queryRaw<Array<{ collation_name: string | null }>>`
                SELECT collation_name FROM information_schema.columns
                 WHERE table_schema = 'pm' AND table_name = 'WorkItemTemplate' AND column_name = 'sortKey'`;
            expect(collation).toEqual([{ collation_name: 'C' }]);
            const t = await createWorkItemTemplate(as('owner', 'OWNER'), projectId, { name: `Range ${SUITE}`, title: 'Range' });
            expect(await refusal(prisma.workItemTemplate.update({ where: { id: t.id }, data: { dueInDays: 3651 } }))).toMatch(/due_in_days_range/);
            expect(await refusal(prisma.workItemTemplate.update({ where: { id: t.id }, data: { dueInDays: -1 } }))).toMatch(/due_in_days_range/);
            await deleteWorkItemTemplate(as('owner', 'OWNER'), projectId, t.id);
        });
    });

    describe('isolation', () => {
        beforeAll(async () => {
            const ownerB = as('ownerB', 'OWNER', B);
            const teamB = await createTeam(ownerB, { name: 'B team' });
            const projectB = await createProject(ownerB, { teamId: teamB.id, name: 'B', keyPrefix: 'BTP' });
            const labelB = await createLabel(ownerB, { name: 'B label' });
            await createWorkItemTemplate(ownerB, projectB.id, { name: 'B template', title: 'B', labelIds: [labelB.id] });
        });

        async function count(table: string, tenantId: string, heldModules: GrantedModuleId[]) {
            return runInTenantContext(as('owner', 'OWNER', tenantId, 'OWNER', heldModules), async (db) => {
                const rows = await db.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "pm"."${table}" WHERE "tenantId" = $1`, B);
                return Number(rows[0]!.n);
            });
        }

        it.each(['WorkItemTemplate', 'WorkItemTemplateLabel'])("another workspace sees none of B's %s rows, and a context without PM none of its own", async (table) => {
            expect(await count(table, A, ['PM'])).toBe(0);
            expect(await count(table, B, [])).toBe(0);
            expect(await count(table, B, ['PM'])).toBe(1);
        });
    });

    describe('templates', () => {
        it('create: a cleaned name unique in the project, its labels, assignee, field values and sub-items, placed last, audited', async () => {
            const owner = as('owner', 'OWNER');
            const t = await createWorkItemTemplate(owner, projectId, {
                name: '  Bug report  ',
                title: 'A bug',
                description: 'Steps:\nOne',
                typeId,
                priority: 'HIGH',
                labelIds: [labelId, labelId],
                assigneeId: users.member,
                dueInDays: 3,
                customFields: { [textFieldId]: 'Checkout', [personFieldId]: users.member },
                subItems: [{ title: 'Reproduce' }, { title: 'Fix' }],
            });
            expect(t).toMatchObject({
                name: 'Bug report',
                title: 'A bug',
                typeId,
                priority: 'HIGH',
                labelIds: [labelId],
                assigneeId: users.member,
                dueInDays: 3,
                customFields: { [textFieldId]: 'Checkout', [personFieldId]: users.member },
                subItems: [{ title: 'Reproduce' }, { title: 'Fix' }],
                archived: false,
            });
            expect(t.description).toMatchObject({ type: 'doc' });
            // The description is ciphertext at rest.
            const stored = await prisma.$queryRaw<Array<{ description: string }>>`SELECT "description" FROM "pm"."WorkItemTemplate" WHERE "id" = ${t.id}`;
            expect(stored[0]!.description).toMatch(/^v[12]:/);
            expect(await reason(createWorkItemTemplate(owner, projectId, { name: 'Bug report', title: 'Again' }))).toBe('TEMPLATE_NAME_TAKEN');
            // The same name in another project is another template.
            const elsewhere = await createWorkItemTemplate(owner, otherProjectId, { name: 'Bug report', title: 'Elsewhere' });
            const second = await createWorkItemTemplate(owner, projectId, { name: 'Second', title: 'Second' });
            expect((await listWorkItemTemplates(owner, projectId)).map((x) => x.name)).toEqual(expect.arrayContaining(['Bug report', 'Second']));
            const names = (await listWorkItemTemplates(owner, projectId)).map((x) => x.name);
            expect(names.indexOf('Second')).toBeGreaterThan(names.indexOf('Bug report'));
            const entries = await prisma.auditLog.findMany({ where: { tenantId: A, action: 'ITEM_TEMPLATE_CREATED', entityId: t.id } });
            expect(entries).toHaveLength(1);
            expect(JSON.stringify(entries[0])).not.toContain('Steps');
            await deleteWorkItemTemplate(owner, otherProjectId, elsewhere.id);
            await deleteWorkItemTemplate(owner, projectId, second.id);
            await deleteWorkItemTemplate(owner, projectId, t.id);
        });

        it("refuses what does not fit the project: another team's label, a non-member, a field of another project", async () => {
            const owner = as('owner', 'OWNER');
            const otherTeam = await createTeam(owner, { name: 'Other' });
            const teamLabel = await createLabel(owner, { name: `Team only ${SUITE}`, teamId: otherTeam.id });
            expect(await reason(createWorkItemTemplate(owner, projectId, { name: 'L', title: 'L', labelIds: [teamLabel.id] }))).toBe('LABEL_OF_ANOTHER_TEAM');
            expect(await reason(createWorkItemTemplate(owner, projectId, { name: 'M', title: 'M', assigneeId: users.ownerB }))).toBe('NOT_A_MEMBER');
            const otherField = await createCustomField(owner, otherProjectId, { name: 'Elsewhere', type: 'TEXT' });
            expect(await reason(createWorkItemTemplate(owner, projectId, { name: 'F', title: 'F', customFields: { [otherField.id]: 'x' } }))).toBe('FIELD_NOT_LIVE');
        });

        it('change, archive, restore and reorder, each audited with its own action, the fields it changed named', async () => {
            const owner = as('owner', 'OWNER');
            const first = await createWorkItemTemplate(owner, projectId, { name: 'First', title: 'First' });
            const second = await createWorkItemTemplate(owner, projectId, { name: 'Next', title: 'Next' });
            const changed = await updateWorkItemTemplate(owner, projectId, second.id, { title: 'Next one', labelIds: [labelId], position: { beforeId: first.id } });
            expect(changed).toMatchObject({ title: 'Next one', labelIds: [labelId] });
            const order = (await listWorkItemTemplates(owner, projectId)).map((x) => x.id);
            expect(order.indexOf(second.id)).toBeLessThan(order.indexOf(first.id));
            await updateWorkItemTemplate(owner, projectId, second.id, { archived: true });
            expect((await listWorkItemTemplates(owner, projectId)).map((x) => x.id)).not.toContain(second.id);
            expect((await listWorkItemTemplates(owner, projectId, { includeArchived: true })).find((x) => x.id === second.id)?.archived).toBe(true);
            await updateWorkItemTemplate(owner, projectId, second.id, { archived: false });
            expect(await reason(updateWorkItemTemplate(owner, projectId, second.id, { name: 'First' }))).toBe('TEMPLATE_NAME_TAKEN');
            const actions = await prisma.auditLog.findMany({ where: { tenantId: A, entityId: second.id, action: { startsWith: 'ITEM_TEMPLATE_' } }, orderBy: { createdAt: 'asc' }, select: { action: true, detailsJson: true } });
            expect(actions.map((a) => a.action)).toEqual(['ITEM_TEMPLATE_CREATED', 'ITEM_TEMPLATE_UPDATED', 'ITEM_TEMPLATE_ARCHIVED', 'ITEM_TEMPLATE_RESTORED']);
            expect((actions[1]!.detailsJson as { changedFields: string[] }).changedFields.sort()).toEqual(['labelIds', 'sortKey', 'title']);
            // A template of another project is a 404 there.
            expect(await refusal(updateWorkItemTemplate(owner, otherProjectId, second.id, { title: 'x' }))).toMatch(/Template not found/);
            await deleteWorkItemTemplate(owner, projectId, first.id);
            await deleteWorkItemTemplate(owner, projectId, second.id);
            expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'ITEM_TEMPLATE_DELETED', entityId: second.id } })).toBe(1);
        });

        it("who may: the module's Viewers list, Members and above change; an archived project's templates are read-only", async () => {
            const owner = as('owner', 'OWNER');
            const t = await createWorkItemTemplate(owner, projectId, { name: 'Who', title: 'Who' });
            const viewer = as('viewer', 'VIEWER', A, 'READER');
            expect((await listWorkItemTemplates(viewer, projectId)).map((x) => x.id)).toContain(t.id);
            expect(await reason(createWorkItemTemplate(viewer, projectId, { name: 'V', title: 'V' }))).toBe('PM_PROJECTS_EDIT_REQUIRED');
            expect(await reason(updateWorkItemTemplate(viewer, projectId, t.id, { title: 'V' }))).toBe('PM_PROJECTS_EDIT_REQUIRED');
            expect(await reason(deleteWorkItemTemplate(viewer, projectId, t.id))).toBe('PM_PROJECTS_EDIT_REQUIRED');
            const member = as('member', 'MEMBER', A, 'EDITOR');
            await updateWorkItemTemplate(member, projectId, t.id, { title: 'By a member' });
            const archived = await createProject(owner, { teamId, name: 'Old', keyPrefix: 'TPO' });
            const kept = await createWorkItemTemplate(owner, archived.id, { name: 'Kept', title: 'Kept' });
            await setProjectArchived(owner, archived.id, true);
            expect(await reason(updateWorkItemTemplate(owner, archived.id, kept.id, { title: 'x' }))).toBe('PROJECT_ARCHIVED');
            expect((await listWorkItemTemplates(owner, archived.id)).map((x) => x.id)).toEqual([kept.id]);
            await deleteWorkItemTemplate(owner, projectId, t.id);
        });
    });

    describe('a create from a template', () => {
        it('projects the template: its fields, due in N days, sub-items in the same transaction; the request wins for what it names', async () => {
            const owner = as('owner', 'OWNER');
            const milestone = await createMilestone(owner, projectId, { name: `M ${SUITE}` });
            const t = await createWorkItemTemplate(owner, projectId, {
                name: 'Projected',
                title: 'From the template',
                description: 'Template text',
                typeId,
                priority: 'URGENT',
                labelIds: [labelId],
                assigneeId: users.member,
                dueInDays: 5,
                customFields: { [textFieldId]: 'Templated' },
                subItems: [{ title: 'Child one' }, { title: 'Child two' }],
            });
            const made = await createWorkItem(owner, { projectId, templateId: t.id, milestoneId: milestone.id });
            expect(made).toMatchObject({
                title: 'From the template',
                typeId,
                priority: 'URGENT',
                assigneeId: users.member,
                dueDate: day(5),
                milestoneId: milestone.id,
                customFields: { [textFieldId]: 'Templated' },
            });
            expect(made.templateSkipped).toBeUndefined();
            const read = await getWorkItem(owner, made.id);
            expect(read.labels.map((l) => l.id)).toEqual([labelId]);
            const subs = await listSubItems(owner, made.id);
            expect(subs.items.map((s) => s.title)).toEqual(['Child one', 'Child two']);
            expect(subs.items.every((s) => s.typeId === typeId && s.milestoneId === milestone.id && s.assigneeId === null)).toBe(true);
            const entry = await prisma.auditLog.findFirst({ where: { tenantId: A, action: 'WORK_ITEM_CREATED', entityId: made.id } });
            expect(entry!.metadataJson).toMatchObject({ templateId: t.id, customFieldIds: [textFieldId] });

            // The request wins for every field it names.
            const overridden = await createWorkItem(owner, {
                projectId,
                templateId: t.id,
                title: 'My own title',
                typeId: otherTypeId,
                priority: 'LOW',
                labelIds: [],
                assigneeId: null,
                dueDate: null,
                customFields: { [textFieldId]: 'Mine' },
            });
            expect(overridden).toMatchObject({ title: 'My own title', typeId: otherTypeId, priority: 'LOW', assigneeId: null, dueDate: null, customFields: { [textFieldId]: 'Mine' } });
            expect((await getWorkItem(owner, overridden.id)).labels).toEqual([]);
            // A sub-item takes the new item's type.
            expect((await listSubItems(owner, overridden.id)).items.every((s) => s.typeId === otherTypeId)).toBe(true);
        });

        it('skips and names what no longer fits: an archived field, a person who left; refuses an archived or missing template', async () => {
            const owner = as('owner', 'OWNER');
            const doomed = await createCustomField(owner, projectId, { name: `Doomed ${SUITE}`, type: 'TEXT' });
            const t = await createWorkItemTemplate(owner, projectId, {
                name: 'Stale',
                title: 'Stale',
                typeId,
                assigneeId: users.leaver,
                customFields: { [doomed.id]: 'Gone soon', [personFieldId]: users.leaver },
            });
            await updateCustomField(owner, projectId, doomed.id, { archived: true });
            await prisma.tenantMembership.updateMany({ where: { tenantId: A, userId: users.leaver }, data: { status: 'DEACTIVATED' } });
            try {
                const made = await createWorkItem(owner, { projectId, templateId: t.id });
                expect(made.assigneeId).toBeNull();
                expect([...(made.templateSkipped ?? [])].sort()).toEqual([`assignee:${users.leaver}`, `field:${doomed.id}`, `field:${personFieldId}`].sort());
                expect(made.customFields ?? {}).toEqual({});
            } finally {
                await prisma.tenantMembership.updateMany({ where: { tenantId: A, userId: users.leaver }, data: { status: 'ACTIVE' } });
            }
            await updateWorkItemTemplate(owner, projectId, t.id, { archived: true });
            expect(await reason(createWorkItem(owner, { projectId, templateId: t.id }))).toBe('TEMPLATE_ARCHIVED');
            expect(await refusal(createWorkItem(owner, { projectId: otherProjectId, templateId: t.id, typeId }))).toMatch(/Template not found/);
            // A template with no type needs one from the request.
            const typeless = await createWorkItemTemplate(owner, projectId, { name: 'Typeless', title: 'Typeless' });
            expect(await reason(createWorkItem(owner, { projectId, templateId: typeless.id }))).toBe('TYPE_REQUIRED');
            expect((await createWorkItem(owner, { projectId, templateId: typeless.id, typeId })).title).toBe('Typeless');
        });

        it("a create's own field values, checked against the project's live fields", async () => {
            const owner = as('owner', 'OWNER');
            const made = await createWorkItem(owner, { projectId, typeId, title: 'Valued', customFields: { [textFieldId]: 'Direct', [personFieldId]: users.member } });
            expect(made.customFields).toEqual({ [textFieldId]: 'Direct', [personFieldId]: users.member });
            expect(made.version).toBe(1);
            const otherField = await createCustomField(owner, otherProjectId, { name: `Other ${SUITE}`, type: 'TEXT' });
            expect(await reason(createWorkItem(owner, { projectId, typeId, title: 'x', customFields: { [otherField.id]: 'x' } }))).toBe('FIELD_NOT_LIVE');
            expect(await refusal(createWorkItem(owner, { projectId, typeId, title: 'x', customFields: { [personFieldId]: users.ownerB } }))).toMatch(/active member/);
        });
    });

    it("a member's removal clears a template's assignee, audited by id", async () => {
        const owner = as('owner', 'OWNER');
        const t = await createWorkItemTemplate(owner, projectId, { name: 'Leaving', title: 'Leaving', assigneeId: users.leaver });
        const membership = await prisma.tenantMembership.findFirstOrThrow({ where: { tenantId: A, userId: users.leaver } });
        await removeTenantMember(owner, { membershipId: membership.id });
        expect((await listWorkItemTemplates(owner, projectId)).find((x) => x.id === t.id)?.assigneeId).toBeNull();
        const entries = await prisma.auditLog.findMany({ where: { tenantId: A, action: 'ITEM_TEMPLATES_CLEARED_ON_MEMBER_REMOVAL', entityId: membership.id } });
        expect(entries).toHaveLength(1);
        expect(JSON.stringify(entries[0]!.metadataJson)).toContain(users.leaver);
    });
});
