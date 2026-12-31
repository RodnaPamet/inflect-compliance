/**
 * The PM module's intake (Islestone module A8), against a real database:
 *
 *   - what migration `20261219270000_pm_intake` declares that Prisma cannot
 *     (the status CHECKs, the caps, the policies, the grants with no DELETE
 *     on a project's intake or a form), read from the catalogue;
 *   - the isolation the four tables carry: another workspace's rows, and a
 *     transaction whose context does not hold PM, see nothing;
 *   - the settings: turning intake on seeds the notify list with the person,
 *     the list names active members only, the keys;
 *   - forms: a name unique in the project, the definition validated and
 *     sanitised, a mapped custom field of the right type, versioned edits,
 *     publish and archive, a public form refused while the deployment keeps
 *     them closed (A9b; the public surface itself is
 *     `pm-intake-public.test.ts`), the open forms;
 *   - requests: sent through an open form only, answers checked by the form's
 *     schema, the views; triage: accept (the item through the create path,
 *     answers filling fields or the description, the requester watching),
 *     decline, merge (followers re-pointed), snooze, move, edit and reopen,
 *     each claimed once on its version;
 *   - the two jobs: the wake and the purge.
 *
 * Islestone's `tests/integration/intake.test.ts` and `intake-api.test.ts`,
 * same licensor, on the module's tables, keys and contexts.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { duringUncommitted } from '../helpers/during-uncommitted';
import { makeRequestContext } from '../helpers/make-context';
import { markFromOutside } from '../helpers/pm-from-outside-backfill';
import { dueOf, withKnowledgeOpen } from '../helpers/pm-knowledge-open';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { DB_AVAILABLE } from './db-helper';
import { runInTenantContext } from '@/lib/db-context';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { addDays, dayKey } from '@/app-layer/domain/pm/cycle';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createProject } from '@/app-layer/usecases/pm/project';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { createCustomField } from '@/app-layer/usecases/pm/custom-field';
import { createWorkItem, getWorkItem } from '@/app-layer/usecases/pm/work-item';
import { listWatchers } from '@/app-layer/usecases/pm/work-item-collab';
import { cycleToday } from '@/app-layer/usecases/pm/cycle';
import { createIntakeForm, getOpenIntakeForm, listIntakeForms, listOpenIntakeForms, updateIntakeForm } from '@/app-layer/usecases/pm/intake-form';
import { listProjectIntakeSettings, setProjectIntake } from '@/app-layer/usecases/pm/intake-settings';
import {
    acceptIntakeRequest,
    countPendingIntake,
    declineIntakeRequest,
    editIntakeRequest,
    getIntakeRequest,
    listIntakeRequests,
    mergeIntakeRequest,
    moveIntakeRequest,
    reopenIntakeRequest,
    sendIntakeRequest,
    snoozeIntakeRequest,
} from '@/app-layer/usecases/pm/intake-request';
import { purgeDecidedRequests, wakeSnoozedRequests } from '@/app-layer/usecases/pm/intake-jobs';
import { itemTextPlainText } from '@/lib/pm/item-text';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-int-a-${SUITE}`;
const B = `pm-int-b-${SUITE}`;
const ORG = `pm-int-org-${SUITE}`;
const users: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;
const TABLES = [
    'ProjectIntake',
    'IntakeNotifyMember',
    'IntakeForm',
    'IntakeRequest',
    // A9c: intake by email and blocked senders.
    'IntakeFollowUp',
    'IntakeBlockedSender',
    'IntakeInboundEmail',
] as const;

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

describeFn('the PM intake', () => {
    let teamId = '';
    let typeId = '';
    let projectId = '';
    let otherProjectId = '';
    let areaFieldId = '';
    let formId = '';
    const owner = () => as('owner', 'OWNER');
    const member = () => as('member', 'MEMBER', A, 'EDITOR');
    const viewer = () => as('viewer', 'VIEWER', A, 'READER');
    const DEFINITION = (customFieldId: string | null) => ({
        intro: 'Tell us <b>what</b> happened.',
        confirmation: 'Thanks.',
        fields: [
            { id: 'f1', kind: 'SHORT_TEXT', label: 'Area', required: true, customFieldId },
            { id: 'f2', kind: 'SELECT', label: 'Urgency', required: false, options: ['Low', 'High'] },
        ],
    });
    const send = (title: string, answers: Record<string, unknown> = { f1: 'Checkout' }, ctx = member()) => sendIntakeRequest(ctx, formId, { title, body: 'It broke', answers });

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const key of ['owner', 'viewer', 'member', 'other', 'ownerB']) {
            const email = `pm-int-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
        }
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.owner, role: 'OWNER' } });
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.viewer, role: 'READER' } });
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.member, role: 'EDITOR' } });
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.other, role: 'EDITOR' } });
        await prisma.tenantMembership.create({ data: { tenantId: B, userId: users.ownerB, role: 'OWNER' } });
        teamId = (await createTeam(owner(), { name: 'Core' })).id;
        typeId = (await listWorkItemTypes(owner()))[0]!.id;
        projectId = (await createProject(owner(), { teamId, name: 'Website', keyPrefix: 'INT' })).id;
        otherProjectId = (await createProject(owner(), { teamId, name: 'Mobile', keyPrefix: 'INM' })).id;
        areaFieldId = (await createCustomField(owner(), projectId, { name: 'Area', type: 'TEXT' })).id;
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A, B]);
        await prisma.tenant.updateMany({ where: { id: { in: [A, B] } }, data: { deletedAt: new Date() } });
        await prisma.workItem.updateMany({ where: { tenantId: { in: [A, B] } }, data: { assigneeId: null } });
        await prisma.customFieldValue.deleteMany({ where: { tenantId: { in: [A, B] } } });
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
        it.each(TABLES)('%s is in `pm`, forced, with the canonical policies and the RESTRICTIVE module policy', async (table) => {
            const rows = await prisma.$queryRaw<Array<{ policyname: string; permissive: string }>>`
                SELECT policyname, permissive FROM pg_policies WHERE schemaname = 'pm' AND tablename = ${table}`;
            expect(rows.map((r) => r.policyname).sort()).toEqual(['module_visibility', 'superuser_bypass', 'tenant_isolation', 'tenant_isolation_insert']);
            expect(rows.find((r) => r.policyname === 'module_visibility')?.permissive).toBe('RESTRICTIVE');
            const forced = await prisma.$queryRaw<Array<{ relname: string }>>`
                SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = 'pm' AND c.relrowsecurity AND c.relforcerowsecurity AND c.relname = ${table}`;
            expect(forced).toEqual([{ relname: table }]);
        });

        it('app_user may not delete a project intake or a form, only requests and notify rows', async () => {
            const grants = await prisma.$queryRaw<Array<{ table_name: string; privilege_type: string }>>`
                SELECT table_name, privilege_type FROM information_schema.role_table_grants
                 WHERE table_schema = 'pm' AND grantee = 'app_user' AND table_name IN ('ProjectIntake', 'IntakeNotifyMember', 'IntakeForm', 'IntakeRequest', 'IntakeFollowUp', 'IntakeBlockedSender', 'IntakeInboundEmail')`;
            const by = (t: string) => grants.filter((g) => g.table_name === t).map((g) => g.privilege_type).sort();
            expect(by('ProjectIntake')).toEqual(['INSERT', 'SELECT', 'UPDATE']);
            expect(by('IntakeForm')).toEqual(['INSERT', 'SELECT', 'UPDATE']);
            expect(by('IntakeRequest')).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
            expect(by('IntakeNotifyMember')).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
        });

        it('the CHECKs keep a request\'s status and its columns in step', async () => {
            const checks = await prisma.$queryRaw<Array<{ conname: string }>>`
                SELECT conname FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
                 WHERE n.nspname = 'pm' AND contype = 'c' AND conname LIKE 'Intake%'`;
            expect(checks.map((c) => c.conname).sort()).toEqual([
                'IntakeFollowUp_attachments_dropped_nonnegative',
                'IntakeFollowUp_body_present',
                'IntakeForm_daily_cap_range',
                'IntakeForm_name_length',
                'IntakeInboundEmail_dropped_has_outcome',
                'IntakeInboundEmail_pending_has_no_outcome',
                'IntakeRequest_accepted_has_item',
                'IntakeRequest_address_with_hash',
                'IntakeRequest_attachments_dropped_nonnegative',
                'IntakeRequest_confirmed_was_requested',
                'IntakeRequest_decided_when_decided',
                'IntakeRequest_declined_has_reason',
                'IntakeRequest_email_tokens',
                'IntakeRequest_email_updates_need_verified',
                'IntakeRequest_internal_has_requester',
                'IntakeRequest_merged_has_one_target',
                'IntakeRequest_not_merged_into_itself',
                'IntakeRequest_outside_names_no_member',
                'IntakeRequest_public_has_form',
                'IntakeRequest_public_tokens',
                'IntakeRequest_requester_from_outside',
                'IntakeRequest_sender_check_with_email',
                'IntakeRequest_snoozed_has_date',
                'IntakeRequest_title_length',
                'IntakeRequest_updates_need_address',
            ]);
            const base = { tenantId: A, projectId, channel: 'INTERNAL_FORM' as const, title: 'X', requesterUserId: users.member };
            for (const [data, name] of [
                [{ ...base, requesterUserId: null }, 'internal_has_requester'],
                [{ ...base, status: 'ACCEPTED', workItemId: 'w-1' }, 'decided_when_decided'],
                [{ ...base, status: 'SNOOZED' }, 'snoozed_has_date'],
                [{ ...base, status: 'DECLINED', decidedAt: new Date() }, 'declined_has_reason'],
                [{ ...base, status: 'MERGED', decidedAt: new Date() }, 'merged_has_one_target'],
                [{ ...base, title: '' }, 'title_length'],
                // A9b: a request from outside.
                [{ ...base, channel: 'PUBLIC_FORM', requesterUserId: null }, 'public_has_form'],
                [{ ...base, channel: 'EMAIL' }, 'outside_names_no_member'],
                [{ ...base, requesterDisplayName: 'Ada' }, 'requester_from_outside'],
                [{ ...base, channel: 'EMAIL', requesterUserId: null, requesterAddress: 'a@example.com' }, 'address_with_hash'],
                [{ ...base, updatesRequested: true }, 'updates_need_address'],
                [{ ...base, updatesConfirmedAt: new Date() }, 'confirmed_was_requested'],
                [{ ...base, formTokenNonce: 'n'.repeat(22) }, 'public_tokens'],
                [{ ...base, confirmTokenHash: 'h'.repeat(64) }, 'public_tokens'],
                // A9c: a request by email.
                [{ ...base, senderCheck: 'VERIFIED' }, 'sender_check_with_email'],
                [{ ...base, channel: 'EMAIL', requesterUserId: null }, 'sender_check_with_email'],
                [{ ...base, channel: 'EMAIL', senderCheck: 'FAILED' }, 'outside_names_no_member'],
                [{ ...base, replyToken: 'r'.repeat(16) }, 'email_tokens'],
                [{ ...base, sourceDedupeHash: 'd'.repeat(64) }, 'email_tokens'],
                [{ ...base, attachmentsDropped: -1 }, 'attachments_dropped_nonnegative'],
                [
                    { ...base, channel: 'EMAIL', requesterUserId: null, senderCheck: 'NONE', requesterAddress: 'a@example.com', requesterAddressHash: 'h'.repeat(64), updatesRequested: true },
                    'email_updates_need_verified',
                ],
            ] as Array<[Record<string, unknown>, string]>) {
                expect(await refusal(prisma.intakeRequest.create({ data: data as never }))).toContain(name);
            }
        });

        it('A9c: an address needs a token, a follow-up a text, a dropped delivery a reason; one block per address and scope', async () => {
            const intakeKey = { projectId_tenantId: { projectId: otherProjectId, tenantId: A } };
            await prisma.projectIntake.upsert({ where: intakeKey, create: { tenantId: A, projectId: otherProjectId, enabled: false }, update: {} });
            expect(await refusal(prisma.projectIntake.update({ where: intakeKey, data: { emailEnabled: true } }))).toContain('ProjectIntake_email_needs_token');

            const emailed = { tenantId: A, projectId: otherProjectId, channel: 'EMAIL' as const, title: 'Mail', senderCheck: 'NONE' as const, sourceDedupeHash: `${SUITE}-msg` };
            const request = await prisma.intakeRequest.create({ data: emailed });
            await expect(prisma.intakeRequest.create({ data: emailed })).rejects.toMatchObject({ code: 'P2002' });
            const follow = { tenantId: A, requestId: request.id, followUpBody: 'x', sourceDedupeHash: `${SUITE}-f` };
            expect(await refusal(prisma.intakeFollowUp.create({ data: { ...follow, followUpBody: '' } }))).toContain('IntakeFollowUp_body_present');
            expect(await refusal(prisma.intakeFollowUp.create({ data: { ...follow, attachmentsDropped: -1 } }))).toContain('IntakeFollowUp_attachments_dropped_nonnegative');

            const inbound = (n: number, data: Record<string, unknown>) =>
                refusal(prisma.intakeInboundEmail.create({ data: { tenantId: A, projectId: otherProjectId, svixId: `${SUITE}-s${n}`, emailId: `${SUITE}-e${n}`, ...data } as never }));
            expect(await inbound(1, { status: 'DROPPED' })).toContain('IntakeInboundEmail_dropped_has_outcome');
            expect(await inbound(2, { status: 'FAILED' })).toContain('IntakeInboundEmail_dropped_has_outcome');
            expect(await inbound(3, { outcome: 'BLOCKED' })).toContain('IntakeInboundEmail_pending_has_no_outcome');
            expect(await inbound(4, { status: 'DROPPED', outcome: 'BLOCKED' })).toBe('written');

            // A NULL project is not distinct here: a partial unique index keeps one workspace-wide block per address.
            const block = (blockedProjectId: string | null) => prisma.intakeBlockedSender.create({ data: { tenantId: A, projectId: blockedProjectId, addressHash: `${SUITE}-h`, createdByUserId: users.owner! } });
            await block(null);
            await expect(block(null)).rejects.toMatchObject({ code: 'P2002' });
            await block(otherProjectId);
            await expect(block(otherProjectId)).rejects.toMatchObject({ code: 'P2002' });

            await prisma.intakeBlockedSender.deleteMany({ where: { tenantId: A } });
            await prisma.intakeInboundEmail.deleteMany({ where: { tenantId: A } });
            await prisma.intakeRequest.delete({ where: { id: request.id } });
        });
    });

    describe('isolation', () => {
        beforeAll(async () => {
            const ownerB = as('ownerB', 'OWNER', B);
            const teamB = await createTeam(ownerB, { name: 'B team' });
            const projectB = await createProject(ownerB, { teamId: teamB.id, name: 'B', keyPrefix: 'BIN' });
            await setProjectIntake(ownerB, projectB.id, { enabled: true });
            const form = await createIntakeForm(ownerB, { projectId: projectB.id, name: 'B form', definition: { fields: [] } });
            await sendIntakeRequest(ownerB, form.id, { title: 'B request', answers: {} });
            // A9c, by the row: the follow-up hangs off the request.
            const request = (await prisma.intakeRequest.findFirst({ where: { tenantId: B } }))!;
            await prisma.intakeFollowUp.create({ data: { tenantId: B, requestId: request.id, followUpBody: 'More', sourceDedupeHash: `${SUITE}-b` } });
            await prisma.intakeBlockedSender.create({ data: { tenantId: B, projectId: null, addressHash: `${SUITE}-b`, createdByUserId: users.ownerB! } });
            await prisma.intakeInboundEmail.create({ data: { tenantId: B, projectId: projectB.id, svixId: `${SUITE}-b`, emailId: `${SUITE}-b` } });
        });

        async function count(table: string, tenantId: string, heldModules: GrantedModuleId[]) {
            return runInTenantContext(as('owner', 'OWNER', tenantId, 'OWNER', heldModules), async (db) => {
                const rows = await db.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "pm"."${table}" WHERE "tenantId" = $1`, B);
                return Number(rows[0]!.n);
            });
        }

        it.each(TABLES)("another workspace sees none of B's %s rows, and a context without PM none of its own", async (table) => {
            expect(await count(table, A, ['PM'])).toBe(0);
            expect(await count(table, B, [])).toBe(0);
            expect(await count(table, B, ['PM'])).toBe(1);
        });
    });

    describe('settings', () => {
        it('turning intake on seeds the notify list with the person; the list names active members only; the keys', async () => {
            expect(await reason(setProjectIntake(member(), projectId, { enabled: true }))).toBe('PM_INTAKE_MANAGE_REQUIRED');
            const on = await setProjectIntake(owner(), projectId, { enabled: true });
            expect(on).toMatchObject({ enabled: true, notifyUserIds: [users.owner], pendingCount: 0 });
            expect(await refusal(setProjectIntake(owner(), projectId, { enabled: true, notifyUserIds: ['nobody'] }))).toMatch(/active members/);
            expect((await setProjectIntake(owner(), projectId, { enabled: true, notifyUserIds: [users.owner, users.member] })).notifyUserIds.sort()).toEqual([users.owner, users.member].sort());
            const rows = await listProjectIntakeSettings(owner());
            expect(rows.find((r) => r.projectId === otherProjectId)).toMatchObject({ enabled: false, notifyUserIds: [] });
            const entries = await prisma.auditLog.count({ where: { tenantId: A, entityId: projectId, action: 'PROJECT_INTAKE_UPDATED' } });
            expect(entries).toBe(2);
        });
    });

    describe('forms', () => {
        it('create: a name unique in the project, the definition sanitised, a mapped field of the right type; public refused while closed', async () => {
            expect(await reason(createIntakeForm(member(), { projectId, name: 'Bugs', definition: DEFINITION(null) }))).toBe('PM_INTAKE_MANAGE_REQUIRED');
            const savedSwitch = process.env.PM_INTAKE_PUBLIC_FORMS;
            process.env.PM_INTAKE_PUBLIC_FORMS = '0';
            try {
                expect(await reason(createIntakeForm(owner(), { projectId, name: 'Public', definition: DEFINITION(null), access: 'PUBLIC' }))).toBe('PUBLIC_FORMS_CLOSED');
            } finally {
                if (savedSwitch === undefined) delete process.env.PM_INTAKE_PUBLIC_FORMS;
                else process.env.PM_INTAKE_PUBLIC_FORMS = savedSwitch;
            }
            const form = await createIntakeForm(owner(), { projectId, name: '  Bug   reports ', definition: DEFINITION(areaFieldId) });
            formId = form.id;
            expect(form).toMatchObject({ name: 'Bug reports', access: 'MEMBERS', published: true, archived: false, publicId: null, definitionVersion: 1, version: 1 });
            expect(form.definition.intro).not.toContain('<b>');
            expect(await reason(createIntakeForm(owner(), { projectId, name: 'bug REPORTS', definition: DEFINITION(null) }))).toBe('FORM_NAME_TAKEN');
            const select = await createCustomField(owner(), projectId, { name: 'Kind', type: 'SELECT', options: [{ name: 'A' }] });
            expect(await refusal(createIntakeForm(owner(), { projectId, name: 'Wrong', definition: DEFINITION(select.id) }))).toMatch(/types differ/);
            expect(await refusal(createIntakeForm(owner(), { projectId, name: 'Bad', definition: { fields: [{ id: 'f1', kind: 'SELECT', label: 'X', required: false }] } }))).toMatch(/at least one option/);
            expect((await listIntakeForms(member(), { projectId })).map((f) => f.id)).toEqual([form.id]);
            expect(await reason(listIntakeForms(viewer()))).toBe('PM_INTAKE_VIEW_REQUIRED');
        });

        it('a name is taken only by the same name: a percent sign, an underscore and a backslash stand for themselves', async () => {
            for (const name of ['Order 1000', 'Site axb', 'Lift C:x']) await createIntakeForm(owner(), { projectId: otherProjectId, name, definition: DEFINITION(null) });
            for (const name of ['Order 100%', 'Site a_b', 'Lift C:\\x', 'Lift \\']) {
                expect((await createIntakeForm(owner(), { projectId: otherProjectId, name, definition: DEFINITION(null) })).name).toBe(name);
                expect(await reason(createIntakeForm(owner(), { projectId: otherProjectId, name: name.toUpperCase(), definition: DEFINITION(null) }))).toBe('FORM_NAME_TAKEN');
            }
        });

        it('edits are versioned; publishing and archiving are audited by their own actions; the open forms follow', async () => {
            expect(await reason(updateIntakeForm(owner(), formId, { name: 'Renamed' }))).toMatch(/428/);
            expect(await reason(updateIntakeForm(owner(), formId, { name: 'Renamed' }, 99))).toBe('VERSION_CONFLICT');
            const renamed = await updateIntakeForm(owner(), formId, { name: 'Renamed' }, 1);
            expect(renamed).toMatchObject({ name: 'Renamed', version: 2, definitionVersion: 1 });
            const unpublished = await updateIntakeForm(owner(), formId, { published: false });
            expect((await listOpenIntakeForms(viewer())).map((f) => f.id)).not.toContain(formId);
            expect(await reason(getOpenIntakeForm(viewer(), formId))).toMatch(/404/);
            await updateIntakeForm(owner(), formId, { published: true }, unpublished.version);
            expect((await listOpenIntakeForms(viewer())).map((f) => f.id)).toContain(formId);
            const actions = (await prisma.auditLog.findMany({ where: { tenantId: A, entityId: formId, action: { startsWith: 'INTAKE_FORM_' } }, orderBy: { createdAt: 'asc' } })).map((e) => e.action);
            expect(actions).toEqual(['INTAKE_FORM_CREATED', 'INTAKE_FORM_UPDATED', 'INTAKE_FORM_UNPUBLISHED', 'INTAKE_FORM_PUBLISHED']);
        });
    });

    describe('requests and triage', () => {
        it('sends through an open form only, checks the answers by the form, and lists by view', async () => {
            expect(await refusal(send('No area', {}))).toMatch(/Required|expected/i);
            expect(await refusal(send('Bad urgency', { f1: 'X', f2: 'Medium' }))).toMatch(/one of the options/);
            const sent = await send('Checkout fails', { f1: 'Checkout', f2: 'High' });
            expect(sent).toMatchObject({ status: 'PENDING', channel: 'INTERNAL_FORM', requesterUserId: users.member, formName: 'Renamed' });
            const detail = await getIntakeRequest(member(), sent.id);
            expect(detail).toMatchObject({ body: 'It broke', answers: [{ fieldId: 'f1', value: 'Checkout' }, { fieldId: 'f2', value: 'High' }] });
            expect(await reason(getIntakeRequest(viewer(), sent.id))).toBe('PM_INTAKE_VIEW_REQUIRED');
            expect((await listIntakeRequests(member(), { view: 'new', projectId })).items.map((r) => r.id)).toContain(sent.id);
            expect((await countPendingIntake(member())).byProject[projectId]).toBeGreaterThanOrEqual(1);
            const stored = await prisma.intakeRequest.findUniqueOrThrow({ where: { id: sent.id }, select: { requestBody: true, answersJson: true } });
            expect(stored.requestBody).toMatch(/^v[12]:/);
            expect(stored.answersJson).toMatch(/^v[12]:/);
            const entry = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: A, entityId: sent.id, action: 'INTAKE_REQUEST_RECEIVED' } });
            expect(JSON.stringify(entry)).not.toContain('Checkout');
        });

        it('f5: counts the new requests of each project, or of one, through an index of those alone', async () => {
            const [index] = await prisma.$queryRaw<Array<{ def: string }>>`SELECT indexdef::text AS def FROM pg_indexes WHERE schemaname = 'pm' AND indexname = 'IntakeRequest_waiting'`;
            expect(index!.def).toMatch(/\("tenantId", "projectId"\) WHERE \(status = 'PENDING'::pm\."IntakeRequestStatus"\)$/);
            const waiting = await prisma.intakeRequest.count({ where: { tenantId: A, projectId, status: 'PENDING' } });
            expect(waiting).toBeGreaterThan(0);
            expect(await countPendingIntake(member(), { projectId })).toEqual({ total: waiting, byProject: { [projectId]: waiting } });
            expect(await countPendingIntake(member(), { projectId: otherProjectId })).toEqual({ total: 0, byProject: {} });
            // Another workspace's project, and a person who reads no requests.
            expect(await countPendingIntake(as('ownerB', 'OWNER', B), { projectId })).toEqual({ total: 0, byProject: {} });
            expect(await countPendingIntake(viewer(), { projectId })).toEqual({ total: 0, byProject: {} });
            // A decided one is no longer counted; a deleted project's are not either.
            const one = await send('Counted once');
            expect((await countPendingIntake(member(), { projectId })).total).toBe(waiting + 1);
            await prisma.project.update({ where: { id: projectId }, data: { deletedAt: new Date() } });
            expect(await countPendingIntake(member())).toEqual({ total: 0, byProject: {} });
            await prisma.project.update({ where: { id: projectId }, data: { deletedAt: null } });
            await declineIntakeRequest(member(), one.id, { reason: 'NOT_PLANNED' }, one.version);
            expect((await countPendingIntake(member(), { projectId })).total).toBe(waiting);
        });

        it('accept: the item through the create path, an answer filling its field and another the description, the requester watching, once', async () => {
            const r = await send('Accept me', { f1: 'Checkout', f2: 'High' });
            expect(await reason(acceptIntakeRequest(member(), r.id, { typeId }))).toMatch(/428/);
            expect(await reason(acceptIntakeRequest(member(), r.id, { typeId }, 99))).toBe('VERSION_CONFLICT');
            const accepted = await withKnowledgeOpen(() => acceptIntakeRequest(owner(), r.id, { typeId }, r.version));
            expect(accepted).toMatchObject({ status: 'ACCEPTED', decidedByUserId: users.owner });
            expect(accepted.workItemKey).toMatch(/^INT-\d+$/);
            // The item is due in the knowledge index; the request itself is no source (6.5b2).
            expect(await dueOf(prisma, accepted.workItemId!)).toEqual([accepted.workItemId]);
            const item = await getWorkItem(owner(), accepted.workItemId!);
            expect(item.title).toBe('Accept me');
            expect(item.customFields?.[areaFieldId]).toBe('Checkout');
            const text = item.description ? itemTextPlainText(item.description as never) : '';
            expect(text).toContain('It broke');
            expect(text).toContain('Urgency: High');
            expect((await listWatchers(owner(), item.id)).map((w: { userId: string }) => w.userId)).toContain(users.member);
            // For good, though the request is deleted after 90 days (6.3e2).
            const mark = () => prisma.workItem.findMany({ where: { id: { in: [item.id, ours.id] } }, orderBy: { number: 'asc' }, select: { title: true, fromOutside: true } });
            const ours = await createWorkItem(owner(), { projectId: item.projectId, typeId, title: 'Our own' });
            const marks = [{ title: 'Accept me', fromOutside: true }, { title: 'Our own', fromOutside: false }];
            expect(await mark()).toEqual(marks);
            // One that was there before the mark is given it by the migration.
            await prisma.workItem.update({ where: { id: item.id }, data: { fromOutside: false } });
            await markFromOutside(prisma);
            expect(await mark()).toEqual(marks);
            expect(await reason(acceptIntakeRequest(owner(), r.id, { typeId }, accepted.version))).toBe('ALREADY_DECIDED');
            expect(await reason(reopenIntakeRequest(owner(), r.id, accepted.version))).toBe('NOT_REOPENABLE');
        });

        it('decline keeps no explanation for spam; merge re-points the requests merged into the one it merges; snooze, move, edit and reopen', async () => {
            const spam = await send('Spam');
            const declined = await declineIntakeRequest(member(), spam.id, { reason: 'SPAM', explanation: 'no', remark: 'bots' }, spam.version);
            expect(declined).toMatchObject({ status: 'DECLINED', declineReason: 'SPAM', declineExplanation: null, internalRemark: 'bots' });
            expect((await listIntakeRequests(member(), { view: 'spam' })).items.map((x) => x.id)).toContain(spam.id);

            const a = await send('First');
            const b = await send('Second');
            const c = await send('Third');
            await mergeIntakeRequest(member(), a.id, { requestId: b.id }, a.version);
            expect(await reason(mergeIntakeRequest(member(), c.id, { requestId: a.id }, c.version))).toBe('MERGE_TARGET_NOT_OPEN');
            const target = await createWorkItem(owner(), { projectId, typeId, title: 'Target' });
            const bNow = await getIntakeRequest(member(), b.id);
            expect(bNow.mergedRequestCount).toBe(1);
            await mergeIntakeRequest(member(), b.id, { workItemId: target.id }, bNow.version);
            expect(await getIntakeRequest(member(), a.id)).toMatchObject({ status: 'MERGED', mergedIntoWorkItemId: target.id, mergedIntoRequestId: null, mergedIntoWorkItemKey: target.key });

            const today = cycleToday();
            expect(await refusal(snoozeIntakeRequest(member(), c.id, { until: dayKey(today) }, c.version))).toMatch(/after today/);
            const snoozed = await snoozeIntakeRequest(member(), c.id, { until: dayKey(addDays(today, 2)) }, c.version);
            expect(snoozed).toMatchObject({ status: 'SNOOZED', snoozedByUserId: users.member });
            expect(await reason(moveIntakeRequest(member(), c.id, { projectId: otherProjectId }, snoozed.version))).toBe('INTAKE_OFF');
            await setProjectIntake(owner(), otherProjectId, { enabled: true });
            const moved = await moveIntakeRequest(member(), c.id, { projectId: otherProjectId }, snoozed.version);
            expect(moved.projectId).toBe(otherProjectId);
            const edited = await editIntakeRequest(member(), c.id, { title: '  Third, again  ', body: null }, moved.version);
            expect(edited).toMatchObject({ title: 'Third, again', body: null });
            const reopened = await reopenIntakeRequest(member(), c.id, edited.version);
            expect(reopened).toMatchObject({ status: 'PENDING', snoozedUntil: null });
            expect(await reason(reopenIntakeRequest(member(), c.id, reopened.version))).toBe('NOT_OPEN');
        });
    });

    describe('the jobs', () => {
        it('wake a snoozed request on its day and purge decided ones past the window', async () => {
            const sys = await buildTenantSystemJobContext({ tenantId: A, job: 'pm-intake-snooze-wake' });
            const r = await send('Wake me');
            const later = dayKey(addDays(cycleToday(), 3));
            await snoozeIntakeRequest(member(), r.id, { until: later }, r.version);
            expect(await wakeSnoozedRequests(sys, new Date(`${dayKey(addDays(cycleToday(), 1))}T12:00:00Z`))).toEqual({ woken: 0 });
            const woke = await wakeSnoozedRequests(sys, new Date(`${dayKey(addDays(cycleToday(), 4))}T12:00:00Z`));
            expect(woke.woken).toBeGreaterThanOrEqual(1);
            expect((await getIntakeRequest(member(), r.id)).status).toBe('PENDING');

            const decided = await prisma.intakeRequest.count({ where: { tenantId: A, status: { in: ['ACCEPTED', 'DECLINED', 'MERGED'] } } });
            expect(decided).toBeGreaterThan(0);
            expect(await purgeDecidedRequests(sys)).toEqual({ purged: 0 });
            const later91 = new Date(Date.now() + 91 * 86_400_000);
            // One of them is being reopened as the purge reads it: it is kept.
            const reopened = await send('Reopened in time');
            await prisma.intakeRequest.update({ where: { id: reopened.id }, data: { status: 'DECLINED', decidedAt: new Date(), declineReason: 'NOT_PLANNED' } });
            const purged = await duringUncommitted(
                prisma,
                (tx) => tx.intakeRequest.update({ where: { id: reopened.id }, data: { status: 'PENDING', decidedAt: null, declineReason: null } }),
                () => purgeDecidedRequests(sys, later91),
            );
            expect(purged.purged).toBe(decided);
            expect(await prisma.intakeRequest.count({ where: { tenantId: A, status: { in: ['ACCEPTED', 'DECLINED', 'MERGED'] } } })).toBe(0);
            expect((await getIntakeRequest(member(), reopened.id)).status).toBe('PENDING');
        });
    });
});
