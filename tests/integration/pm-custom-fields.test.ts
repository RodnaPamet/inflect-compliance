/**
 * The PM module's custom fields and saved views (Islestone module A5a),
 * against a real database:
 *
 *   - what migration `20261219200000_pm_custom_fields_and_views` declares
 *     that Prisma cannot (COLLATE "C", the CHECKs, the partial uniques, the
 *     policies and the grants), read from the catalogue and proved by
 *     behaviour;
 *   - the isolation every table carries: another workspace's rows, and a
 *     transaction whose context does not hold PM, see and write nothing;
 *   - the usecases the routes call: definitions, options, an item's values,
 *     a move clearing them, a member's removal clearing person values, and
 *     who may save, change and delete a view.
 *
 * Islestone's `tests/integration/custom-fields-and-views.test.ts`, same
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
import { removeTenantMember } from '@/app-layer/usecases/tenant-admin';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createProject } from '@/app-layer/usecases/pm/project';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { createWorkItem, getWorkItem } from '@/app-layer/usecases/pm/work-item';
import { moveWorkItemToProject } from '@/app-layer/usecases/pm/work-item-moves';
import {
    addCustomFieldOption,
    createCustomField,
    deleteCustomFieldOption,
    listCustomFields,
    setWorkItemCustomFieldValue,
    updateCustomField,
    updateCustomFieldOption,
} from '@/app-layer/usecases/pm/custom-field';
import { getPmWorkItemViewConfig, workItemAffordances } from '@/app-layer/usecases/pm/work-item-views';
import { createSavedView, deleteSavedView, getSavedView, listSavedViews, updateSavedView } from '@/app-layer/usecases/pm/saved-view';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-cf-a-${SUITE}`;
const B = `pm-cf-b-${SUITE}`;
const ORG = `pm-cf-org-${SUITE}`;
const users: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

const TABLES = ['CustomField', 'CustomFieldOption', 'CustomFieldValue', 'SavedView'];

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

describeFn('the PM custom fields and saved views', () => {
    let teamId = '';
    let typeId = '';
    let projectId = '';
    let otherProjectId = '';

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const key of ['owner', 'member', 'viewer', 'leaver', 'ownerB']) {
            const email = `pm-cf-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
        }
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.owner, role: 'OWNER' } });
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.member, role: 'EDITOR' } });
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.viewer, role: 'READER' } });
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.leaver, role: 'EDITOR' } });
        await prisma.tenantMembership.create({ data: { tenantId: B, userId: users.ownerB, role: 'OWNER' } });
        const owner = as('owner', 'OWNER');
        const team = await createTeam(owner, { name: 'Core' });
        teamId = team.id;
        typeId = (await listWorkItemTypes(owner))[0]!.id;
        projectId = (await createProject(owner, { teamId, name: 'Website', keyPrefix: 'WEB' })).id;
        otherProjectId = (await createProject(owner, { teamId, name: 'Mobile', keyPrefix: 'MOB' })).id;
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A, B]);
        await prisma.tenant.updateMany({ where: { id: { in: [A, B] } }, data: { deletedAt: new Date() } });
        // The person values' and the assignee's keys refuse a membership's delete: clear them first, as the removal hook does.
        await prisma.customFieldValue.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.workItem.updateMany({ where: { tenantId: { in: [A, B] } }, data: { assigneeId: null } });
        await prisma.savedView.deleteMany({ where: { tenantId: { in: [A, B] } } });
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
        it('every table is in `pm`, forced, with the three canonical policies and the RESTRICTIVE module policy', async () => {
            const rows = await prisma.$queryRaw<Array<{ tablename: string; policyname: string; permissive: string }>>`
                SELECT tablename, policyname, permissive FROM pg_policies WHERE schemaname = 'pm' AND tablename = ANY(${TABLES})`;
            for (const t of TABLES) {
                const names = rows.filter((r) => r.tablename === t).map((r) => r.policyname).sort();
                expect({ t, names }).toEqual({ t, names: ['module_visibility', 'superuser_bypass', 'tenant_isolation', 'tenant_isolation_insert'] });
                expect({ t, kind: rows.find((r) => r.tablename === t && r.policyname === 'module_visibility')?.permissive }).toEqual({ t, kind: 'RESTRICTIVE' });
            }
            const forced = await prisma.$queryRaw<Array<{ relname: string }>>`
                SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = 'pm' AND c.relrowsecurity AND c.relforcerowsecurity AND c.relname = ANY(${TABLES})`;
            expect(forced.map((r) => r.relname).sort()).toEqual([...TABLES].sort());
            const deletable = await prisma.$queryRaw<Array<{ table_name: string }>>`
                SELECT table_name FROM information_schema.role_table_grants
                 WHERE table_schema = 'pm' AND grantee = 'app_user' AND privilege_type = 'DELETE' AND table_name = ANY(${TABLES})`;
            expect(deletable.map((r) => r.table_name).sort()).toEqual([...TABLES].sort());
        });

        it('both sortKeys are COLLATE "C"', async () => {
            const rows = await prisma.$queryRaw<Array<{ table_name: string; collation_name: string | null }>>`
                SELECT table_name, collation_name FROM information_schema.columns
                 WHERE table_schema = 'pm' AND column_name = 'sortKey' AND table_name = ANY(${TABLES})`;
            expect(rows.map((r) => `${r.table_name}:${r.collation_name}`).sort()).toEqual(['CustomField:C', 'CustomFieldOption:C']);
        });

        it('a value sets exactly its type\'s column, a checkbox only true, text at most 500, one value per item and field', async () => {
            const owner = as('owner', 'OWNER');
            const item = await createWorkItem(owner, { projectId, typeId, title: 'Catalogue' });
            const text = await createCustomField(owner, projectId, { name: 'Catalogue text', type: 'TEXT' });
            const box = await createCustomField(owner, projectId, { name: 'Catalogue box', type: 'CHECKBOX' });
            const base = { tenantId: A, projectId, workItemId: item.id };
            expect(await refusal(prisma.customFieldValue.create({ data: { ...base, fieldId: text.id, fieldType: 'TEXT', numberValue: '1' } }))).toMatch(/CustomFieldValue_one_column/);
            expect(await refusal(prisma.customFieldValue.create({ data: { ...base, fieldId: box.id, fieldType: 'CHECKBOX', boolValue: false } }))).toMatch(/CustomFieldValue_checkbox_true/);
            expect(await refusal(prisma.customFieldValue.create({ data: { ...base, fieldId: text.id, fieldType: 'TEXT', textValue: 'x'.repeat(501) } }))).toMatch(/CustomFieldValue_text_cap/);
            await prisma.customFieldValue.create({ data: { ...base, fieldId: text.id, fieldType: 'TEXT', textValue: 'one' } });
            expect(await refusal(prisma.customFieldValue.create({ data: { ...base, fieldId: text.id, fieldType: 'TEXT', textValue: 'two' } }))).toMatch(/CustomFieldValue_one_per_item_field|Unique constraint/);
            // A value carries its field's type and project, through the composite key.
            expect(await refusal(prisma.customFieldValue.create({ data: { ...base, fieldId: box.id, fieldType: 'TEXT', textValue: 'wrong type' } }))).toMatch(/foreign key/i);
            await prisma.customFieldValue.deleteMany({ where: { workItemId: item.id } });
        });
    });

    describe('isolation', () => {
        let fieldB = '';
        beforeAll(async () => {
            const ownerB = as('ownerB', 'OWNER', B);
            const teamB = await createTeam(ownerB, { name: 'B team' });
            const projectB = await createProject(ownerB, { teamId: teamB.id, name: 'B', keyPrefix: 'BBB' });
            fieldB = (await createCustomField(ownerB, projectB.id, { name: 'Size', type: 'SELECT', options: [{ name: 'S' }] })).id;
            await createSavedView(ownerB, { name: 'B view', visibility: 'SHARED', layout: 'LIST', config: { filters: {}, sort: 'manual', laneBy: 'none' } });
        });

        async function counts(tenantId: string, heldModules: GrantedModuleId[]) {
            return runInTenantContext(as('owner', 'OWNER', tenantId, 'OWNER', heldModules), async (db) => {
                const out: Record<string, number> = {};
                for (const t of TABLES) {
                    // guardrail-allow: n+1 — one count per table of a fixed list, in a test.
                    const rows = await db.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "pm"."${t}" WHERE "tenantId" = $1`, B);
                    out[t] = Number(rows[0]!.n);
                }
                return out;
            });
        }

        it("another workspace sees none of B's rows, and a context without PM none of its own", async () => {
            expect(await counts(A, ['PM'])).toEqual({ CustomField: 0, CustomFieldOption: 0, CustomFieldValue: 0, SavedView: 0 });
            const own = await counts(B, ['PM']);
            expect(own.CustomField).toBe(1);
            expect(own.CustomFieldOption).toBe(1);
            expect(own.SavedView).toBe(1);
            expect(await counts(B, ['CRM'])).toEqual({ CustomField: 0, CustomFieldOption: 0, CustomFieldValue: 0, SavedView: 0 });
        });

        it('a write into another workspace, or without PM, is refused', async () => {
            expect(await refusal(runInTenantContext(as('owner', 'OWNER'), (db) => db.customFieldOption.create({ data: { tenantId: B, fieldId: fieldB, name: 'Leak', sortKey: 'b0' } })))).toMatch(
                /row-level security|violates/i,
            );
            expect(
                await refusal(runInTenantContext(as('ownerB', 'OWNER', B, 'OWNER', []), (db) => db.customFieldOption.create({ data: { tenantId: B, fieldId: fieldB, name: 'NoModule', sortKey: 'b0' } }))),
            ).toMatch(/row-level security|violates/i);
        });

        it("a workspace's usecases do not reach another's field", async () => {
            expect(await reason(listCustomFields(as('owner', 'OWNER'), 'no-such-project'))).toMatch(/^404/);
            expect(await reason(addCustomFieldOption(as('owner', 'OWNER'), projectId, fieldB, { name: 'Leak' }))).toMatch(/^404/);
        });
    });

    describe('definitions', () => {
        it('a member defines fields; a viewer is refused; names are unique in the project; options only where the type has them', async () => {
            const member = as('member', 'MEMBER', A, 'EDITOR');
            const field = await createCustomField(member, projectId, { name: 'Team size', type: 'NUMBER' });
            expect(field).toMatchObject({ name: 'Team size', type: 'NUMBER', archived: false, options: [] });
            expect(await reason(createCustomField(member, projectId, { name: 'Team size', type: 'TEXT' }))).toBe('FIELD_NAME_TAKEN');
            expect(await reason(createCustomField(member, projectId, { name: 'X', type: 'TEXT', options: [{ name: 'a' }] }))).toMatch(/^400/);
            expect(await reason(createCustomField(member, projectId, { name: 'Y', type: 'SELECT' }))).toMatch(/^400/);
            expect(await reason(createCustomField(as('viewer', 'VIEWER', A, 'READER'), projectId, { name: 'No', type: 'TEXT' }))).toBe('PM_PROJECTS_EDIT_REQUIRED');
            const denied = await prisma.auditLog.count({ where: { tenantId: A, action: 'AUTHZ_DENIED', userId: users.viewer } });
            expect(denied).toBeGreaterThan(0);
        });

        it('a field is renamed, reordered, archived and restored, and lists in order', async () => {
            const owner = as('owner', 'OWNER');
            const first = await createCustomField(owner, otherProjectId, { name: 'First', type: 'TEXT' });
            const second = await createCustomField(owner, otherProjectId, { name: 'Second', type: 'DATE' });
            await updateCustomField(owner, otherProjectId, second.id, { position: { beforeId: first.id } });
            expect((await listCustomFields(owner, otherProjectId)).map((f) => f.name)).toEqual(['Second', 'First']);
            await updateCustomField(owner, otherProjectId, first.id, { archived: true, name: 'First (old)' });
            expect((await listCustomFields(owner, otherProjectId)).map((f) => f.name)).toEqual(['Second']);
            expect((await listCustomFields(owner, otherProjectId, { includeArchived: true })).map((f) => f.name)).toEqual(['Second', 'First (old)']);
            const restored = await updateCustomField(owner, otherProjectId, first.id, { archived: false });
            expect(restored.archived).toBe(false);
        });

        it("a project's page carries its live fields in the view configuration; another page carries none (A5c)", async () => {
            const owner = as('owner', 'OWNER');
            const page = await getPmWorkItemViewConfig(owner, { projectKeyPrefix: 'mob' });
            expect(page.customFields.length).toBeGreaterThan(0);
            expect(page.customFields.every((f) => f.projectId === otherProjectId)).toBe(true);
            expect((await getPmWorkItemViewConfig(owner)).customFields).toEqual([]);
            expect((await getPmWorkItemViewConfig(owner, { projectKeyPrefix: 'NOPE' })).customFields).toEqual([]);
            expect(workItemAffordances(owner).manageCustomFields).toBe(true);
            expect(workItemAffordances(as('viewer', 'VIEWER', A, 'READER')).manageCustomFields).toBe(false);
        });
    });

    describe("an item's values", () => {
        it('each type is parsed, stored and read back; every write increases the version', async () => {
            const member = as('member', 'MEMBER', A, 'EDITOR');
            const item = await createWorkItem(member, { projectId, typeId, title: 'Values' });
            const text = await createCustomField(member, projectId, { name: 'Note text', type: 'TEXT' });
            const num = await createCustomField(member, projectId, { name: 'Points', type: 'NUMBER' });
            const date = await createCustomField(member, projectId, { name: 'Launch', type: 'DATE' });
            const box = await createCustomField(member, projectId, { name: 'Signed', type: 'CHECKBOX' });
            const url = await createCustomField(member, projectId, { name: 'Spec', type: 'URL' });
            const sel = await createCustomField(member, projectId, { name: 'Size', type: 'SELECT', options: [{ name: 'S' }, { name: 'M' }] });
            const multi = await createCustomField(member, projectId, { name: 'Platforms', type: 'MULTI_SELECT', options: [{ name: 'iOS' }, { name: 'Web' }] });
            const person = await createCustomField(member, projectId, { name: 'Reviewer', type: 'PERSON' });

            let read = await setWorkItemCustomFieldValue(member, item.id, text.id, '  hello\nworld  ');
            expect(read.customFields[text.id]).toBe('hello world');
            expect(read.version).toBe(item.version + 1);
            read = await setWorkItemCustomFieldValue(member, item.id, num.id, '12.5', read.version);
            read = await setWorkItemCustomFieldValue(member, item.id, date.id, '2026-12-31');
            read = await setWorkItemCustomFieldValue(member, item.id, box.id, true);
            read = await setWorkItemCustomFieldValue(member, item.id, url.id, 'https://example.com/spec');
            read = await setWorkItemCustomFieldValue(member, item.id, sel.id, sel.options[1]!.id);
            read = await setWorkItemCustomFieldValue(member, item.id, multi.id, [multi.options[0]!.id, multi.options[1]!.id, multi.options[0]!.id]);
            read = await setWorkItemCustomFieldValue(member, item.id, person.id, users.viewer);
            expect(read.customFields).toEqual({
                [text.id]: 'hello world',
                [num.id]: 12.5,
                [date.id]: '2026-12-31',
                [box.id]: true,
                [url.id]: 'https://example.com/spec',
                [sel.id]: sel.options[1]!.id,
                [multi.id]: [multi.options[0]!.id, multi.options[1]!.id].sort(),
                [person.id]: users.viewer,
            });
            expect(read.version).toBe(item.version + 8);
            // Unchecking and null clear.
            read = await setWorkItemCustomFieldValue(member, item.id, box.id, false);
            read = await setWorkItemCustomFieldValue(member, item.id, text.id, null);
            expect(read.customFields[box.id]).toBeUndefined();
            expect(read.customFields[text.id]).toBeUndefined();
            // The audit entry names the field, never the value.
            const entry = await prisma.auditLog.findFirst({ where: { tenantId: A, entityId: item.id, action: 'WORK_ITEM_CUSTOM_FIELD_SET' }, orderBy: { createdAt: 'asc' } });
            expect(JSON.stringify(entry)).not.toContain('hello world');
        });

        it('refuses a stale version, a value of the wrong shape, an archived field, an archived option newly picked and a non-member', async () => {
            const member = as('member', 'MEMBER', A, 'EDITOR');
            const item = await createWorkItem(member, { projectId, typeId, title: 'Refusals' });
            const num = await createCustomField(member, projectId, { name: 'Refusal number', type: 'NUMBER' });
            const sel = await createCustomField(member, projectId, { name: 'Refusal select', type: 'SELECT', options: [{ name: 'Kept' }, { name: 'Gone' }] });
            const person = await createCustomField(member, projectId, { name: 'Refusal person', type: 'PERSON' });
            expect(await reason(setWorkItemCustomFieldValue(member, item.id, num.id, 1, item.version + 5))).toBe('VERSION_CONFLICT');
            expect(await reason(setWorkItemCustomFieldValue(member, item.id, num.id, 'twelve'))).toMatch(/^400/);
            const held = await setWorkItemCustomFieldValue(member, item.id, sel.id, sel.options[1]!.id);
            await updateCustomFieldOption(member, projectId, sel.id, sel.options[1]!.id, { archived: true });
            // The item keeps the archived option it holds, and it may be written again.
            await setWorkItemCustomFieldValue(member, item.id, sel.id, sel.options[1]!.id, held.version);
            const other = await createWorkItem(member, { projectId, typeId, title: 'Picks anew' });
            expect(await reason(setWorkItemCustomFieldValue(member, other.id, sel.id, sel.options[1]!.id))).toMatch(/^400.*archived/);
            expect(await reason(setWorkItemCustomFieldValue(member, item.id, person.id, users.ownerB))).toBe('NOT_A_MEMBER');
            await updateCustomField(member, projectId, num.id, { archived: true });
            expect(await reason(setWorkItemCustomFieldValue(member, item.id, num.id, 3))).toBe('FIELD_ARCHIVED');
            // Another project's field is not this item's.
            const foreign = await createCustomField(member, otherProjectId, { name: 'Foreign', type: 'TEXT' });
            expect(await reason(setWorkItemCustomFieldValue(member, item.id, foreign.id, 'x'))).toMatch(/^404/);
            // A viewer writes no value.
            expect(await reason(setWorkItemCustomFieldValue(as('viewer', 'VIEWER', A, 'READER'), item.id, sel.id, null))).toBe('PM_WORK_ITEMS_EDIT_REQUIRED');
        });

        it('an option in use is not deleted; an unused one is', async () => {
            const owner = as('owner', 'OWNER');
            const item = await createWorkItem(owner, { projectId, typeId, title: 'Options' });
            const sel = await createCustomField(owner, projectId, { name: 'Option use', type: 'SELECT', options: [{ name: 'Used' }, { name: 'Free' }] });
            await setWorkItemCustomFieldValue(owner, item.id, sel.id, sel.options[0]!.id);
            expect(await reason(deleteCustomFieldOption(owner, projectId, sel.id, sel.options[0]!.id))).toBe('OPTION_IN_USE');
            expect(await deleteCustomFieldOption(owner, projectId, sel.id, sel.options[1]!.id)).toEqual({ deleted: true });
            const added = await addCustomFieldOption(owner, projectId, sel.id, { name: 'Later' });
            expect(added.options.map((o) => o.name)).toEqual(['Used', 'Later']);
            expect(await reason(addCustomFieldOption(owner, projectId, sel.id, { name: 'Used' }))).toBe('OPTION_NAME_TAKEN');
        });

        it("a move to another project clears the moved items' values, fields being a project's own", async () => {
            const owner = as('owner', 'OWNER');
            const item = await createWorkItem(owner, { projectId, typeId, title: 'Moves' });
            const field = await createCustomField(owner, projectId, { name: 'Move field', type: 'TEXT' });
            await setWorkItemCustomFieldValue(owner, item.id, field.id, 'before the move');
            const moved = await moveWorkItemToProject(owner, item.id, { projectId: otherProjectId });
            expect(moved.item.customFields).toEqual({});
            expect(await prisma.customFieldValue.count({ where: { workItemId: item.id } })).toBe(0);
        });

        it("a member's removal clears the person values naming them, each item's version increased", async () => {
            const owner = as('owner', 'OWNER');
            const item = await createWorkItem(owner, { projectId, typeId, title: 'Leaver' });
            const field = await createCustomField(owner, projectId, { name: 'Contact', type: 'PERSON' });
            const set = await setWorkItemCustomFieldValue(owner, item.id, field.id, users.leaver);
            const membership = await prisma.tenantMembership.findFirstOrThrow({ where: { tenantId: A, userId: users.leaver } });
            await removeTenantMember(owner, { membershipId: membership.id });
            const after = await getWorkItem(owner, item.id);
            expect(after.customFields[field.id]).toBeUndefined();
            expect(after.version).toBe(set.version + 1);
            expect(await prisma.tenantMembership.count({ where: { id: membership.id } })).toBe(0);
            expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'WORK_ITEM_PERSON_VALUES_CLEARED_ON_MEMBER_REMOVAL', entityId: membership.id } })).toBe(1);
        });
    });

    describe('saved views', () => {
        const config = { filters: { priority: ['HIGH'] }, sort: 'manual' as const, laneBy: 'none' as const };

        it("a personal view is its creator's alone; a shared one every reader's", async () => {
            const member = as('member', 'MEMBER', A, 'EDITOR');
            const viewer = as('viewer', 'VIEWER', A, 'READER');
            const personal = await createSavedView(member, { name: 'Mine', visibility: 'PERSONAL', layout: 'LIST', config });
            const shared = await createSavedView(member, { name: 'Ours', visibility: 'SHARED', projectId, layout: 'BOARD', config: { ...config, q: '  <b>bold</b> search  ' } });
            expect(shared.config.q).toBe('bold search');
            expect(shared.project).toEqual({ keyPrefix: 'WEB', name: 'Website' });
            const seen = (await listSavedViews(viewer, undefined)).views.map((v) => v.id);
            expect(seen).toContain(shared.id);
            expect(seen).not.toContain(personal.id);
            expect(await reason(getSavedView(viewer, personal.id))).toMatch(/^404/);
            expect((await listSavedViews(member, null)).views.map((v) => v.id)).toEqual([personal.id]);
            expect((await listSavedViews(member, projectId)).views.map((v) => v.id)).toEqual([shared.id]);
        });

        it('a viewer saves a personal view but never shares one; only the creator changes a view', async () => {
            const member = as('member', 'MEMBER', A, 'EDITOR');
            const viewer = as('viewer', 'VIEWER', A, 'READER');
            const mine = await createSavedView(viewer, { name: 'Viewer view', visibility: 'PERSONAL', layout: 'LIST', config });
            expect(await reason(createSavedView(viewer, { name: 'Shared', visibility: 'SHARED', layout: 'LIST', config }))).toBe('SAVED_VIEW_SHARE_NOT_PERMITTED');
            expect(await reason(updateSavedView(viewer, mine.id, { visibility: 'SHARED' }))).toBe('SAVED_VIEW_CHANGE_NOT_PERMITTED');
            const renamed = await updateSavedView(viewer, mine.id, { name: 'Renamed' });
            expect(renamed.name).toBe('Renamed');
            const theirs = await createSavedView(member, { name: 'Member shared', visibility: 'SHARED', layout: 'LIST', config });
            expect(await reason(updateSavedView(viewer, theirs.id, { name: 'Taken' }))).toBe('SAVED_VIEW_CHANGE_CREATOR_ONLY');
            expect(await reason(deleteSavedView(viewer, theirs.id))).toBe('SAVED_VIEW_DELETE_CREATOR_OR_ADMIN');
            expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'AUTHZ_DENIED', entityId: theirs.id } })).toBeGreaterThanOrEqual(2);
        });

        it("a module Admin deletes another person's shared view as moderation, audited", async () => {
            const member = as('member', 'MEMBER', A, 'EDITOR');
            const view = await createSavedView(member, { name: 'To moderate', visibility: 'SHARED', layout: 'LIST', config });
            expect(await deleteSavedView(as('owner', 'ADMIN'), view.id)).toEqual({ deleted: true, moderated: true });
            expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'SAVED_VIEW_MODERATED', entityId: view.id } })).toBe(1);
        });

        it('a stored configuration that no longer parses reads as the defaults', async () => {
            const member = as('member', 'MEMBER', A, 'EDITOR');
            const view = await createSavedView(member, { name: 'Old shape', visibility: 'PERSONAL', layout: 'LIST', config });
            await prisma.savedView.update({ where: { id: view.id }, data: { configJson: { sort: 'some-later-sort' } } });
            expect((await getSavedView(member, view.id)).config).toEqual({ filters: {}, sort: 'manual', laneBy: 'none' });
        });

        it("a view of another workspace's project, or an unknown one, is refused", async () => {
            expect(await reason(createSavedView(as('member', 'MEMBER', A, 'EDITOR'), { name: 'Nowhere', visibility: 'PERSONAL', projectId: 'nope', layout: 'LIST', config }))).toMatch(/^404/);
        });
    });
});
