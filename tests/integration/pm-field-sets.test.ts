/**
 * The PM module's field sets (Islestone module A10b), against a real
 * database, as `app_user`:
 *
 *   - what migration `20261222110100_pm_field_sets` adds beyond Prisma: the
 *     CHECKs and the two partial uniques by their bite, row-level security
 *     with `module_visibility`, the grant;
 *   - who sets a rule (built-in under `pm_admin.manage`, custom under
 *     `pm_projects.edit`), the answer never required, audited;
 *   - every write path, for every configurable field: a create that leaves a
 *     required one empty is refused naming it (a closed item never is), a
 *     hidden one a request names is refused and one a template brings is
 *     skipped and named, a write that empties a required one is refused, a
 *     type change is checked against the new type's whole set;
 *   - bulk writes all or nothing, a template's sub-items, an intake accept
 *     (an answer mapped to a hidden field skipped), a repeat (held
 *     FIELD_SET_UNMET), a project template's starter items and the rules it
 *     carries;
 *   - an existing item that breaks a new rule is not rewritten, and other
 *     writes to it pass.
 *
 * Islestone's `tests/integration/field-sets.test.ts` and the built-in-field
 * table of its `field-set-routes.test.ts`, same licensor, on the module's
 * tables, keys and contexts.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { DB_AVAILABLE } from './db-helper';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { addDays, dayKey } from '@/app-layer/domain/pm/cycle';
import { createCustomField, setWorkItemCustomFieldValue, updateCustomField } from '@/app-layer/usecases/pm/custom-field';
import { createCycle, cycleToday, setWorkItemCycle } from '@/app-layer/usecases/pm/cycle';
import { listProjectTypeFields, listTypeFields, setProjectTypeField, setTypeField } from '@/app-layer/usecases/pm/field-set';
import { createIntakeForm } from '@/app-layer/usecases/pm/intake-form';
import { acceptIntakeRequest, sendIntakeRequest } from '@/app-layer/usecases/pm/intake-request';
import { setProjectIntake } from '@/app-layer/usecases/pm/intake-settings';
import { createLabel } from '@/app-layer/usecases/pm/label';
import { createGoal } from '@/app-layer/usecases/pm/goal';
import { createMilestone, setWorkItemMilestone } from '@/app-layer/usecases/pm/milestone';
import { setWorkItemGoal } from '@/app-layer/usecases/pm/work-item-goal';
import { createProject } from '@/app-layer/usecases/pm/project';
import { saveProjectAsTemplate } from '@/app-layer/usecases/pm/project-template';
import { setWorkItemRecurrence } from '@/app-layer/usecases/pm/recurrence';
import { runWorkspaceRecurrences } from '@/app-layer/usecases/pm/recurrence-run';
import { createTeam, updateTeam } from '@/app-layer/usecases/pm/team';
import { assignWorkItem, createWorkItem, getWorkItem, setWorkItemWaitingOn, updateWorkItem, type CreateWorkItemInput } from '@/app-layer/usecases/pm/work-item';
import { bulkAssignWorkItems, bulkSetWorkItemDueDate } from '@/app-layer/usecases/pm/work-item-bulk';
import { setWorkItemEstimate } from '@/app-layer/usecases/pm/work-item-estimate';
import { addWorkItemLabels, removeWorkItemLabel, setWorkItemLabels } from '@/app-layer/usecases/pm/work-item-labels';
import { createWorkItemTemplate } from '@/app-layer/usecases/pm/work-item-template';
import { createWorkItemType } from '@/app-layer/usecases/pm/work-item-type';
import { getPmWorkItemViewConfig } from '@/app-layer/usecases/pm/work-item-views';
import { listWorkflowStates } from '@/app-layer/usecases/pm/workflow-state';
import { runInTenantContext } from '@/lib/db-context';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { CONFIGURABLE_BUILT_IN_FIELDS, type BuiltInField } from '@/lib/pm/work-items/field-sets';
import { hashForLookup } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-fset-a-${SUITE}`;
const ORG = `pm-fset-org-${SUITE}`;
const users: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

function as(key: string, pmRole: string | null, inflectRole: Role = 'OWNER', heldModules: GrantedModuleId[] = ['PM']) {
    const moduleRoles = pmRole ? { PM: pmRole } : {};
    return makeRequestContext(inflectRole, {
        tenantId: A,
        tenantSlug: A,
        userId: users[key],
        heldModules,
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(inflectRole), moduleRoles as never),
    });
}

const unmet = (fields: string[]) => ({ status: 400, details: { reason: 'FIELD_SET_UNMET', fields } });
const hidden = (fields: string[]) => ({ status: 400, details: { reason: 'FIELD_HIDDEN', fields } });

describeFn('field sets', () => {
    let today: Date;
    const k = (n: number) => dayKey(addDays(today, n));
    const owner = () => as('owner', 'OWNER');
    const member = () => as('member', 'MEMBER');
    const viewer = () => as('viewer', 'VIEWER');
    let teamId = '';
    let projectId = '';
    let doneStateId = '';
    let labelId = '';
    let cycleId = '';
    let milestoneId = '';
    let goalId = '';
    let n = 0;
    const newType = async (name: string) => (await createWorkItemType(owner(), { name: `${name} ${++n}` })).id;
    const requireField = (typeId: string, field: BuiltInField) => setTypeField(owner(), typeId, { field, requirement: 'REQUIRED' });
    const hideField = (typeId: string, field: BuiltInField) => setTypeField(owner(), typeId, { field, requirement: 'HIDDEN' });

    /** Per configurable field but the answer (A10c): a create's member filling it, and a write filling or emptying it. */
    const FIELDS: Record<Exclude<BuiltInField, 'answer'>, { filled: () => Partial<CreateWorkItemInput>; write: (id: string, filled: boolean) => Promise<unknown> }> = {
        description: { filled: () => ({ description: 'Some text' }), write: async (id, f) => updateWorkItem(member(), id, { description: f ? 'Some text' : null }, (await getWorkItem(member(), id)).version) },
        assignee: { filled: () => ({ assigneeId: users.member! }), write: (id, f) => assignWorkItem(member(), id, { assigneeId: f ? users.member! : null }) },
        waitingOn: { filled: () => ({ waitingOnUserId: users.owner! }), write: (id, f) => setWorkItemWaitingOn(member(), id, { userId: f ? users.owner! : null }) },
        priority: { filled: () => ({ priority: 'HIGH' }), write: (id, f) => updateWorkItem(member(), id, { priority: f ? 'HIGH' : 'NONE' }) },
        labels: { filled: () => ({ labelIds: [labelId] }), write: (id, f) => setWorkItemLabels(member(), id, f ? [labelId] : []) },
        startDate: { filled: () => ({ startDate: k(0) }), write: (id, f) => updateWorkItem(member(), id, { startDate: f ? k(0) : null }) },
        dueDate: { filled: () => ({ dueDate: k(3) }), write: (id, f) => updateWorkItem(member(), id, { dueDate: f ? k(3) : null }) },
        cycle: { filled: () => ({ cycleId }), write: (id, f) => setWorkItemCycle(member(), id, { cycleId: f ? cycleId : null }) },
        milestone: { filled: () => ({ milestoneId }), write: (id, f) => setWorkItemMilestone(member(), id, { milestoneId: f ? milestoneId : null }) },
        goal: { filled: () => ({ goalId }), write: (id, f) => setWorkItemGoal(member(), id, { goalId: f ? goalId : null }) },
        estimate: { filled: () => ({ estimatePoints: 3 }), write: (id, f) => setWorkItemEstimate(member(), id, { value: f ? 3 : null }) },
    };

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = A;
        today = cycleToday();
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const [key, role] of [['owner', 'OWNER'], ['member', 'EDITOR'], ['viewer', 'READER']] as Array<[string, Role]>) {
            const email = `pm-fset-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
            await prisma.tenantMembership.create({ data: { tenantId: A, userId: users[key]!, role } });
        }
        teamId = (await createTeam(owner(), { name: 'Core' })).id;
        // The team estimates, so the estimate's rules count (a team that does not ignores them: `pm-estimates.test.ts`).
        await updateTeam(owner(), teamId, { estimateUnit: 'POINTS' });
        projectId = (await createProject(owner(), { teamId, name: 'Fields', keyPrefix: 'FLD' })).id;
        doneStateId = (await listWorkflowStates(owner(), teamId)).find((s) => s.category === 'DONE')!.id;
        labelId = (await createLabel(owner(), { name: 'Tag' })).id;
        cycleId = (await createCycle(owner(), { teamId, startsOn: k(0), endsOn: k(13) })).id;
        milestoneId = (await createMilestone(owner(), projectId, { name: 'Launch' })).id;
        goalId = (await createGoal(owner(), { title: 'Serve' })).id;
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A]);
        await prisma.tenant.updateMany({ where: { id: A }, data: { deletedAt: new Date() } });
        await prisma.workItem.updateMany({ where: { tenantId: A }, data: { assigneeId: null, waitingOnUserId: null } });
        // The bells the writes above rang (A12b).
        await prisma.notification.deleteMany({ where: { tenantId: A } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: A } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: A } });
        await prisma.tenant.deleteMany({ where: { id: A } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    describe('what the migration adds', () => {
        it('refuses a row naming two fields or none, a built-in rule with a project, an unknown field, a required answer and a second rule', async () => {
            const typeId = await newType('Catalogue');
            const base = { tenantId: A, typeId, requirement: 'REQUIRED' as const };
            await expect(prisma.workItemTypeField.create({ data: { ...base } })).rejects.toThrow(/WorkItemTypeField_one_field/);
            await expect(prisma.workItemTypeField.create({ data: { ...base, builtInField: 'dueDate', projectId } })).rejects.toThrow(/WorkItemTypeField_scope/);
            await expect(prisma.workItemTypeField.create({ data: { ...base, builtInField: 'colour' } })).rejects.toThrow(/WorkItemTypeField_built_in_known/);
            await expect(prisma.workItemTypeField.create({ data: { ...base, builtInField: 'answer' } })).rejects.toThrow(/WorkItemTypeField_answer_never_required/);
            await prisma.workItemTypeField.create({ data: { ...base, builtInField: 'dueDate' } });
            await expect(prisma.workItemTypeField.create({ data: { ...base, builtInField: 'dueDate', requirement: 'HIDDEN' } })).rejects.toThrow(/WorkItemTypeField_one_built_in_rule|Unique constraint/);
            const field = await createCustomField(owner(), projectId, { name: 'Unique once', type: 'TEXT' });
            const other = (await createProject(owner(), { teamId, name: 'Elsewhere', keyPrefix: 'ELS' })).id;
            await expect(prisma.workItemTypeField.create({ data: { ...base, customFieldId: field.id, projectId: other } })).rejects.toThrow(/Foreign key|customFieldId/);
            await prisma.workItemTypeField.create({ data: { ...base, customFieldId: field.id, projectId } });
            await expect(prisma.workItemTypeField.create({ data: { ...base, customFieldId: field.id, projectId } })).rejects.toThrow(/WorkItemTypeField_one_custom_rule|Unique constraint/);
        });

        it('knows the fields the code configures, no more and no fewer', async () => {
            const [row] = await prisma.$queryRaw<Array<{ def: string }>>`
                SELECT pg_get_constraintdef(c.oid)::text AS def FROM pg_constraint c JOIN pg_namespace ns ON ns.oid = c.connamespace
                 WHERE ns.nspname = 'pm' AND c.conname = 'WorkItemTypeField_built_in_known'`;
            const known = [...row!.def.matchAll(/'([A-Za-z]+)'::text/g)].map((m) => m[1]!);
            expect(known.sort()).toEqual([...CONFIGURABLE_BUILT_IN_FIELDS].sort());
        });

        it('row-level security is forced, with the module policy, and app_user may write', async () => {
            const [table] = await prisma.$queryRaw<Array<{ rls: boolean; forced: boolean }>>`
                SELECT c.relrowsecurity AS rls, c.relforcerowsecurity AS forced FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
                 WHERE ns.nspname = 'pm' AND c.relname = 'WorkItemTypeField'`;
            expect(table).toEqual({ rls: true, forced: true });
            const policies = await prisma.$queryRaw<Array<{ policyname: string; permissive: string }>>`
                SELECT policyname::text, permissive::text FROM pg_policies WHERE schemaname = 'pm' AND tablename = 'WorkItemTypeField' ORDER BY policyname`;
            expect(policies).toEqual([
                { policyname: 'module_visibility', permissive: 'RESTRICTIVE' },
                { policyname: 'superuser_bypass', permissive: 'PERMISSIVE' },
                { policyname: 'tenant_isolation', permissive: 'PERMISSIVE' },
                { policyname: 'tenant_isolation_insert', permissive: 'PERMISSIVE' },
            ]);
            const grants = await prisma.$queryRaw<Array<{ privilege_type: string }>>`
                SELECT privilege_type::text FROM information_schema.role_table_grants
                 WHERE table_schema = 'pm' AND grantee = 'app_user' AND table_name = 'WorkItemTypeField' ORDER BY privilege_type`;
            expect(grants.map((g) => g.privilege_type)).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
        });

        it("another workspace neither reads nor writes these rows, and a context without PM reads none", async () => {
            const typeId = await newType('Isolated');
            await requireField(typeId, 'dueDate');
            const ctxOf = (tenantId: string, held: GrantedModuleId[]) => ({ ...as('owner', 'OWNER', 'OWNER', held), tenantId, tenantSlug: tenantId });
            const count = (tenantId: string, held: GrantedModuleId[]) =>
                runInTenantContext(ctxOf(tenantId, held), (db) => db.workItemTypeField.count({ where: { typeId } }));
            expect(await count(A, ['PM'])).toBe(1);
            expect(await count(A, [])).toBe(0);
            expect(await count(`other-${SUITE}`, ['PM'])).toBe(0);
            await expect(
                runInTenantContext(ctxOf(`other-${SUITE}`, ['PM']), (db) =>
                    db.workItemTypeField.create({ data: { tenantId: A, typeId, builtInField: 'priority', requirement: 'HIDDEN' } }),
                ),
            ).rejects.toThrow(/row-level security/);
        });
    });

    describe('setting rules', () => {
        it('a built-in rule takes pm_admin.manage; the default removes the row; the answer is never required; each change is audited', async () => {
            const typeId = await newType('Settings');
            await expect(setTypeField(member(), typeId, { field: 'dueDate', requirement: 'REQUIRED' })).rejects.toMatchObject({ status: 403 });
            await expect(setTypeField(owner(), typeId, { field: 'answer', requirement: 'REQUIRED' })).rejects.toMatchObject({ status: 400, details: { reason: 'FIELD_REQUIREMENT_NOT_ALLOWED' } });
            await expect(setTypeField(owner(), typeId, { field: 'colour', requirement: 'REQUIRED' })).rejects.toMatchObject({ status: 400 });
            await expect(setTypeField(owner(), 'no-such-type', { field: 'dueDate', requirement: 'REQUIRED' })).rejects.toMatchObject({ status: 404 });
            const set = await setTypeField(owner(), typeId, { field: 'dueDate', requirement: 'REQUIRED' });
            expect(set.fields.find((f) => f.field === 'dueDate')?.requirement).toBe('REQUIRED');
            expect((await listTypeFields(viewer(), typeId)).fields.find((f) => f.field === 'answer')).toMatchObject({ requirement: 'HIDDEN', allowed: ['OPTIONAL', 'HIDDEN'] });
            await setTypeField(owner(), typeId, { field: 'dueDate', requirement: 'OPTIONAL' });
            expect(await prisma.workItemTypeField.count({ where: { tenantId: A, typeId } })).toBe(0);
            expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'WORK_ITEM_TYPE_FIELD_SET', entityId: typeId } })).toBe(2);
        });

        it("a custom field's rule takes pm_projects.edit and names the project's own live field", async () => {
            const typeId = await newType('Custom');
            const field = await createCustomField(owner(), projectId, { name: 'Area', type: 'TEXT' });
            await expect(setProjectTypeField(viewer(), projectId, { typeId, customFieldId: field.id, requirement: 'REQUIRED' })).rejects.toMatchObject({ status: 403 });
            const other = (await createProject(owner(), { teamId, name: 'Other', keyPrefix: 'OTH' })).id;
            await expect(setProjectTypeField(owner(), other, { typeId, customFieldId: field.id, requirement: 'REQUIRED' })).rejects.toMatchObject({ status: 404 });
            const rows = await setProjectTypeField(member(), projectId, { typeId, customFieldId: field.id, requirement: 'REQUIRED' });
            expect(rows).toContainEqual({ typeId, projectId, builtInField: null, customFieldId: field.id, requirement: 'REQUIRED' });
            expect(await listProjectTypeFields(viewer(), projectId)).toHaveLength(rows.length);
            // An archived field is never required, and takes no new rule.
            await updateCustomField(owner(), projectId, field.id, { archived: true });
            await expect(createWorkItem(member(), { projectId, typeId, title: 'the field is archived' })).resolves.toMatchObject({ typeId });
            await expect(setProjectTypeField(member(), projectId, { typeId, customFieldId: field.id, requirement: 'HIDDEN' })).rejects.toMatchObject({ status: 400 });
        });

        it("the views' configuration carries every type's built-in rules, and a project page that project's custom rules", async () => {
            const typeId = await newType('Views');
            const field = await createCustomField(owner(), projectId, { name: 'Shown on its page', type: 'TEXT' });
            await requireField(typeId, 'dueDate');
            await setProjectTypeField(owner(), projectId, { typeId, customFieldId: field.id, requirement: 'HIDDEN' });
            const ofType = (rules: Array<{ typeId: string; builtInField: string | null; customFieldId: string | null }>) => rules.filter((r) => r.typeId === typeId).map((r) => r.builtInField ?? r.customFieldId);
            expect(ofType((await getPmWorkItemViewConfig(viewer())).fieldSetEntries)).toEqual(['dueDate']);
            expect(ofType((await getPmWorkItemViewConfig(viewer(), { projectKeyPrefix: 'FLD' })).fieldSetEntries).sort()).toEqual(['dueDate', field.id].sort());
        });
    });

    describe('every configurable field, on every path that writes it', () => {
        it('the table names each of them (the answer is A10c\'s)', () => {
            expect([...Object.keys(FIELDS), 'answer'].sort()).toEqual([...CONFIGURABLE_BUILT_IN_FIELDS].sort());
        });

        it.each(Object.keys(FIELDS) as Array<keyof typeof FIELDS>)('%s required: a create without it and a write that empties it are refused, naming it', async (field) => {
            const typeId = await newType(`Needs ${field}`);
            await requireField(typeId, field);
            const count = await prisma.workItem.count({ where: { tenantId: A, projectId } });
            await expect(createWorkItem(member(), { projectId, typeId, title: 'lacks it' })).rejects.toMatchObject(unmet([field]));
            expect(await prisma.workItem.count({ where: { tenantId: A, projectId } })).toBe(count);
            const made = await createWorkItem(member(), { projectId, typeId, title: 'has it', ...FIELDS[field].filled() });
            const version = (await getWorkItem(member(), made.id)).version;
            await expect(FIELDS[field].write(made.id, false)).rejects.toMatchObject(unmet([field]));
            expect((await getWorkItem(member(), made.id)).version).toBe(version);
            // A closed item is never refused for it.
            await expect(createWorkItem(member(), { projectId, typeId, title: 'closed at birth', stateId: doneStateId })).resolves.toMatchObject({ stateId: doneStateId });
        });

        it.each(Object.keys(FIELDS) as Array<keyof typeof FIELDS>)('%s hidden: a create and a write that set it are refused, naming it', async (field) => {
            const typeId = await newType(`Hides ${field}`);
            const before = await createWorkItem(member(), { projectId, typeId, title: 'held it before', ...FIELDS[field].filled() });
            await hideField(typeId, field);
            await expect(createWorkItem(member(), { projectId, typeId, title: 'sets it', ...FIELDS[field].filled() })).rejects.toMatchObject(hidden([field]));
            const made = await createWorkItem(member(), { projectId, typeId, title: 'leaves it' });
            await expect(FIELDS[field].write(made.id, true)).rejects.toMatchObject(hidden([field]));
            // A value held from before the rule may still be cleared.
            await FIELDS[field].write(before.id, false);
        });
    });

    describe('creating from a template', () => {
        it('a hidden value the template brings is skipped and named; one the request names is refused', async () => {
            const typeId = await newType('Hidden');
            const template = await createWorkItemTemplate(member(), projectId, { name: 'Loud', title: 'From a template', typeId, priority: 'URGENT', description: 'Say it' });
            await hideField(typeId, 'priority');
            await hideField(typeId, 'description');
            const made = await createWorkItem(member(), { projectId, templateId: template.id });
            expect(made.priority).toBe('NONE');
            expect(made.templateSkipped).toEqual(expect.arrayContaining(['hidden:priority', 'hidden:description']));
            expect((await getWorkItem(member(), made.id)).description).toBeNull();
            const audit = await prisma.auditLog.findFirst({ where: { tenantId: A, action: 'WORK_ITEM_CREATED', entityId: made.id } });
            expect(JSON.stringify(audit?.metadataJson)).toContain('hidden:priority');
            await expect(createWorkItem(member(), { projectId, templateId: template.id, priority: 'LOW' })).rejects.toMatchObject(hidden(['priority']));
        });

        it("a template's sub-items are checked like any create, naming the sub-item", async () => {
            const typeId = await newType('Planned');
            await requireField(typeId, 'dueDate');
            const template = await createWorkItemTemplate(member(), projectId, { name: 'Planned', title: 'Plan', typeId, subItems: [{ title: 'Step one' }] });
            await expect(createWorkItem(member(), { projectId, templateId: template.id, dueDate: k(2) })).rejects.toMatchObject({
                status: 400,
                details: { reason: 'FIELD_SET_UNMET', fields: ['dueDate'], item: 'Step one' },
            });
        });
    });

    it('a required custom field is asked of a create and kept; a hidden one takes no value', async () => {
        const typeId = await newType('Zoned');
        const field = await createCustomField(owner(), projectId, { name: 'Zone', type: 'TEXT' });
        await setProjectTypeField(member(), projectId, { typeId, customFieldId: field.id, requirement: 'REQUIRED' });
        await expect(createWorkItem(member(), { projectId, typeId, title: 'no zone' })).rejects.toMatchObject({ ...unmet([`cf:${field.id}`]), message: expect.stringContaining('Zone') });
        const made = await createWorkItem(member(), { projectId, typeId, title: 'zoned', customFields: { [field.id]: 'North' } });
        await expect(setWorkItemCustomFieldValue(member(), made.id, field.id, null)).rejects.toMatchObject(unmet([`cf:${field.id}`]));
        await setProjectTypeField(member(), projectId, { typeId, customFieldId: field.id, requirement: 'HIDDEN' });
        await expect(setWorkItemCustomFieldValue(member(), made.id, field.id, 'South')).rejects.toMatchObject(hidden([`cf:${field.id}`]));
    });

    describe('changing an item', () => {
        it('an existing item is not rewritten; a write that leaves the field alone passes', async () => {
            const typeId = await newType('Later');
            const old = await createWorkItem(member(), { projectId, typeId, title: 'before the rule' });
            await requireField(typeId, 'dueDate');
            await requireField(typeId, 'assignee');
            expect((await getWorkItem(member(), old.id)).dueDate).toBeNull();
            expect((await updateWorkItem(member(), old.id, { title: 'renamed' }, old.version)).title).toBe('renamed');
        });

        it("a type change is checked against the new type's whole set", async () => {
            const loose = await newType('Loose');
            const strict = await newType('Strict');
            await requireField(strict, 'startDate');
            const item = await createWorkItem(member(), { projectId, typeId: loose, title: 'changing' });
            await expect(updateWorkItem(member(), item.id, { typeId: strict })).rejects.toMatchObject({ status: 400, details: { reason: 'FIELD_SET_UNMET', fields: ['startDate'], newType: true } });
            const changed = await updateWorkItem(member(), item.id, { typeId: strict, startDate: k(1) });
            expect(changed.typeId).toBe(strict);
        });

        it('the last label of an open item whose type requires labels stays, and a hidden label is not added', async () => {
            const typeId = await newType('Tagged');
            await requireField(typeId, 'labels');
            const item = await createWorkItem(member(), { projectId, typeId, title: 'tagged', labelIds: [labelId] });
            await expect(removeWorkItemLabel(member(), item.id, labelId)).rejects.toMatchObject(unmet(['labels']));
            expect((await getWorkItem(member(), item.id)).labelIds).toEqual([labelId]);
            const bare = await newType('Bare');
            await hideField(bare, 'labels');
            const plain = await createWorkItem(member(), { projectId, typeId: bare, title: 'plain' });
            await expect(addWorkItemLabels(member(), plain.id, [labelId])).rejects.toMatchObject(hidden(['labels']));
        });

        it("a bulk write is refused as a whole, naming the item, by each item's own type", async () => {
            const loose = await newType('Loose');
            const strict = await newType('Strict');
            await requireField(strict, 'dueDate');
            await requireField(strict, 'assignee');
            const a = await createWorkItem(member(), { projectId, typeId: loose, title: 'any', dueDate: k(1), assigneeId: users.member! });
            const b = await createWorkItem(member(), { projectId, typeId: strict, title: 'strict', dueDate: k(1), assigneeId: users.member! });
            await expect(bulkSetWorkItemDueDate(member(), { workItemIds: [a.id, b.id], dueDate: null })).rejects.toMatchObject({ status: 400, details: { reason: 'FIELD_SET_UNMET', fields: ['dueDate'], item: b.key } });
            await expect(bulkAssignWorkItems(member(), { workItemIds: [a.id, b.id], assigneeId: null })).rejects.toMatchObject({ status: 400, details: { reason: 'FIELD_SET_UNMET', fields: ['assignee'], item: b.key } });
            expect((await getWorkItem(member(), a.id)).dueDate).toBe(k(1));
            expect((await bulkSetWorkItemDueDate(member(), { workItemIds: [a.id, b.id], dueDate: k(2) })).count).toBe(2);
        });
    });

    it('an intake accept is checked, takes the fields a type requires, and skips an answer to a hidden field', async () => {
        const typeId = await newType('Ticketed');
        const field = await createCustomField(owner(), projectId, { name: 'Reported by', type: 'TEXT' });
        await requireField(typeId, 'dueDate');
        await setProjectTypeField(owner(), projectId, { typeId, customFieldId: field.id, requirement: 'HIDDEN' });
        await setProjectIntake(owner(), projectId, { enabled: true, notifyUserIds: [] });
        const form = await createIntakeForm(owner(), {
            projectId,
            name: 'Report',
            definition: { fields: [{ id: 'f1', kind: 'SHORT_TEXT', label: 'Reported by', required: false, customFieldId: field.id }] },
        } as Parameters<typeof createIntakeForm>[1]);
        const sent = await sendIntakeRequest(member(), form.id, { title: 'Please look', answers: { f1: 'Ana' } });
        const request = await prisma.intakeRequest.findUniqueOrThrow({ where: { id: sent.id }, select: { version: true } });
        await expect(acceptIntakeRequest(owner(), sent.id, { typeId }, request.version)).rejects.toMatchObject(unmet(['dueDate']));
        const accepted = await acceptIntakeRequest(owner(), sent.id, { typeId, dueDate: k(4) }, request.version);
        expect(accepted.status).toBe('ACCEPTED');
        const item = await getWorkItem(owner(), accepted.workItemId!);
        expect(item).toMatchObject({ dueDate: k(4), customFields: {} });
        const audit = await prisma.auditLog.findFirst({ where: { tenantId: A, action: 'WORK_ITEM_CREATED', entityId: item.id } });
        expect(JSON.stringify(audit?.metadataJson)).toContain(`hidden:cf:${field.id}`);
    });

    it('a repeat whose copy would break its type goes on hold with FIELD_SET_UNMET, and makes it once it fits', async () => {
        const typeId = await newType('Weekly');
        const source = await createWorkItem(member(), { projectId, typeId, title: 'Water the plants', dueDate: k(0), priority: 'HIGH' });
        const rule = await setWorkItemRecurrence(member(), source.id, { frequency: 'DAILY', interval: 1, weekdays: [], leadDays: 0 });
        await requireField(typeId, 'description');
        const sys = await buildTenantSystemJobContext({ tenantId: A, tenantSlug: A, job: 'pm-work-item-recurrence', discriminator: 'pm-field-sets-test' } as never);
        expect(await runWorkspaceRecurrences(sys, addDays(today, 1))).toMatchObject({ created: 0, held: 1, failed: 0 });
        expect(await prisma.workItemRecurrence.findUnique({ where: { id: rule.id }, select: { heldReason: true } })).toEqual({ heldReason: 'FIELD_SET_UNMET' });
        // The source gains the text and hides its priority: resumed, the copy is made without the hidden value.
        await updateWorkItem(member(), source.id, { description: 'Twice a week' }, (await getWorkItem(member(), source.id)).version);
        await hideField(typeId, 'priority');
        const resumed = await setWorkItemRecurrence(member(), source.id, { frequency: 'DAILY', interval: 1, weekdays: [], leadDays: 0 });
        expect(resumed.heldReason).toBeNull();
        expect(await runWorkspaceRecurrences(sys, new Date(`${resumed.nextOccurrenceOn!}T00:00:00Z`))).toMatchObject({ created: 1, held: 0, failed: 0 });
        const copy = await prisma.workItem.findFirstOrThrow({ where: { tenantId: A, recurrenceId: rule.id } });
        expect(copy.priority).toBe('NONE');
    });

    it("a project template carries the project's custom-field rules, and its starter items are checked", async () => {
        const typeId = await newType('Starter');
        const source = (await createProject(owner(), { teamId, name: 'Source', keyPrefix: 'SRC' })).id;
        const field = await createCustomField(owner(), source, { name: 'Owner team', type: 'TEXT' });
        await setProjectTypeField(owner(), source, { typeId, customFieldId: field.id, requirement: 'HIDDEN' });
        await createWorkItem(owner(), { projectId: source, typeId, title: 'a starter', dueDate: k(1), priority: 'HIGH' });
        const template = await saveProjectAsTemplate(owner(), { fromProjectId: source, name: 'Starter', includeItems: true });
        const made = await createProject(owner(), { teamId, name: 'From the template', keyPrefix: 'NEW', templateId: template.id });
        const rules = await listProjectTypeFields(owner(), made.id);
        expect(rules).toEqual([expect.objectContaining({ typeId, requirement: 'HIDDEN', projectId: made.id })]);
        expect(rules[0]!.customFieldId).not.toBe(field.id);
        // A hidden value a starter item holds is skipped and named.
        await hideField(typeId, 'priority');
        const plain = await createProject(owner(), { teamId, name: 'Without priority', keyPrefix: 'PLN', templateId: template.id });
        expect((plain as { fromTemplate?: { skipped: string[] } }).fromTemplate?.skipped).toContain('hidden:priority');
        // Now the type requires an assignee: starter items carry none, so a project from it is refused whole.
        await requireField(typeId, 'assignee');
        await expect(createProject(owner(), { teamId, name: 'Refused', keyPrefix: 'REF', templateId: template.id })).rejects.toMatchObject({ status: 400, details: { reason: 'FIELD_SET_UNMET', item: 'a starter' } });
        expect(await prisma.project.count({ where: { tenantId: A, keyPrefix: 'REF' } })).toBe(0);
    });
});
