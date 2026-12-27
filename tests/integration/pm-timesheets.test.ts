/**
 * The PM module's timesheets and their approval (Islestone module A20a),
 * against a real database, as `app_user`:
 *
 *   - the catalogue: the CHECKs, the freeze trigger, no DELETE for app_user;
 *   - the settings: off by default, changed by the module's Owners and Admins
 *     only, a workspace recipient list named, audited, two first writes at once
 *     leaving one row;
 *   - submit: approval on, a week begun, no timer counting in it, an empty
 *     week allowed, never twice;
 *   - the freeze: every entry write into a submitted or approved week refused
 *     (409 `TIMESHEET_FROZEN`), by the usecases and for a raw write, the timer
 *     included, and the admitted writes passing (the re-wrap, the purge's item
 *     link);
 *   - take back, approve, return, reopen: the statuses, never one's own week
 *     (an audited 403), a person only, versions, the explanation sanitised,
 *     encrypted and never audited or notified;
 *   - the notifications: approvers on a submit (the list, else every holder),
 *     the person's bell and immediate email on a return, a bell on approval,
 *     each as their preferences say, nobody who left;
 *   - the reads: the status line, the pending and decided weeks with their
 *     sums, a week's detail;
 *   - a submit racing entry writes leaves no entry in a frozen week;
 *   - two-workspace isolation.
 *
 * Islestone's `tests/integration/timesheets.test.ts` (3.4c; its owner decisions
 * 256, 268 to 270, 276 and 278), same licensor, on the module's tables, keys and
 * contexts. The Monday reminder (A20d) is here too: who is reminded, and when.
 */
import { PrismaClient, type NotificationType, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { listPmInbox } from '@/app-layer/usecases/pm/inbox';
import { updateMyPmNotificationPreferences } from '@/app-layer/usecases/pm/notification-preferences';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createRecipientList } from '@/app-layer/usecases/pm/recipient-list';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { addTimeEntry, deleteTimeEntry, getRunningTimer, startTimer, stopTimer, updateTimeEntry } from '@/app-layer/usecases/pm/time-entry';
import {
    approveTimesheet,
    getTimeSettings,
    getTimesheet,
    getTimesheetWeek,
    listTimesheets,
    reopenTimesheet,
    returnTimesheet,
    setTimeSettings,
    submitTimesheet,
    withdrawTimesheet,
} from '@/app-layer/usecases/pm/timesheet';
import { remindWorkspaceToSubmit } from '@/app-layer/usecases/pm/timesheet-reminder';
import { createWorkItem, deleteWorkItem } from '@/app-layer/usecases/pm/work-item';
import { purgeWorkspaceWorkItems, WORK_ITEM_PURGE_DAYS } from '@/app-layer/usecases/pm/work-item-purge';
import { createWorkItemType } from '@/app-layer/usecases/pm/work-item-type';
import { purgeSoftDeletedTenants } from '@/app-layer/usecases/tenant-purge';
import { verifyAuditChain } from '@/lib/audit';
import { runInTenantContext } from '@/lib/db-context';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { getPermissionsForRole, withHeldModules, withModuleRoles } from '@/lib/permissions';
import { weekStartOf } from '@/lib/pm/time/week';
import { hashForLookup } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-sheet-a-${SUITE}`;
const B = `pm-sheet-b-${SUITE}`;
const ORG = `pm-sheet-org-${SUITE}`;
const users: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

function as(key: string, pmRole: string, inflectRole: Role, tenantId = A, heldModules: GrantedModuleId[] = ['PM']) {
    const moduleRoles = { PM: pmRole };
    return makeRequestContext(inflectRole, {
        tenantId,
        tenantSlug: tenantId,
        userId: users[key],
        heldModules,
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(inflectRole), moduleRoles as never),
    });
}

/** The error's `details.reason`, or its status and message. */
async function reasonOf(p: Promise<unknown>): Promise<string> {
    try {
        await p;
    } catch (err) {
        const e = err as { details?: { reason?: string }; status?: number; message?: string };
        return e.details?.reason ?? `${e.status ?? ''} ${e.message ?? ''}`;
    }
    return 'no error';
}

/** The Monday `n` weeks after 2002-01-07 (a Monday): weeks long begun. */
function week(n: number): string {
    return dayOf(n);
}
/** A day of week `n`, `d` days after its Monday. */
function dayOf(n: number, d = 0): string {
    return new Date(Date.UTC(2002, 0, 7) + (n * 7 + d) * 86_400_000).toISOString().slice(0, 10);
}

describeFn('timesheets and their approval', () => {
    let owner: ReturnType<typeof as>;
    let admin: ReturnType<typeof as>;
    let member: ReturnType<typeof as>;
    let other: ReturnType<typeof as>;
    let viewer: ReturnType<typeof as>;
    let ownerB: ReturnType<typeof as>;
    let projectId = '';
    let typeId = '';

    const item = async (title = `item ${randomUUID().slice(0, 6)}`) => (await createWorkItem(owner, { projectId, typeId, title })).id;
    const bells = (userId: string, type: NotificationType) => prisma.notification.findMany({ where: { tenantId: A, userId, type }, orderBy: { createdAt: 'asc' } });

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const [key, role, tenantId, pmRole] of [
            ['owner', 'OWNER', A, 'OWNER'],
            ['admin', 'ADMIN', A, 'ADMIN'],
            ['member', 'EDITOR', A, 'MEMBER'],
            ['other', 'EDITOR', A, 'MEMBER'],
            ['viewer', 'READER', A, 'VIEWER'],
            ['ownerB', 'OWNER', B, 'OWNER'],
        ] as Array<[string, Role, string, string]>) {
            const email = `pm-sheet-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } })).id;
            await prisma.tenantMembership.create({ data: { tenantId, userId: users[key]!, role } });
            await prisma.tenantModuleRole.create({ data: { tenantId, userId: users[key]!, module: 'PM', role: pmRole as never } });
        }
        owner = as('owner', 'OWNER', 'OWNER');
        admin = as('admin', 'ADMIN', 'ADMIN');
        member = as('member', 'MEMBER', 'EDITOR');
        other = as('other', 'MEMBER', 'EDITOR');
        viewer = as('viewer', 'VIEWER', 'READER');
        ownerB = as('ownerB', 'OWNER', 'OWNER', B);
        const teamId = (await createTeam(owner, { name: 'Sheets' })).id;
        projectId = (await createProject(owner, { teamId, name: 'Sheets', keyPrefix: 'TMS' })).id;
        typeId = (await createWorkItemType(owner, { name: 'Task of the timesheet suite' })).id;
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A, B]);
        await prisma.tenant.updateMany({ where: { id: { in: [A, B] } }, data: { deletedAt: new Date() } });
        await prisma.tenantModuleRole.deleteMany({ where: { tenantId: { in: [A, B] } } });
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

    describe('the catalogue', () => {
        it('holds the CHECKs, the freeze trigger and no DELETE for app_user', async () => {
            const checks = await prisma.$queryRaw<Array<{ conname: string }>>`
                SELECT conname::text FROM pg_constraint WHERE conrelid = 'pm."Timesheet"'::regclass AND contype = 'c' ORDER BY conname`;
            expect(checks.map((c) => c.conname)).toEqual([
                'Timesheet_decision_stamped',
                'Timesheet_explanation_iff_returned',
                'Timesheet_not_own_decision',
                'Timesheet_version_positive',
                'Timesheet_week_starts_monday',
            ]);
            const trigger = await prisma.$queryRaw<Array<{ tgname: string }>>`
                SELECT tgname::text FROM pg_trigger WHERE tgrelid = 'pm."TimeEntry"'::regclass AND NOT tgisinternal`;
            expect(trigger.map((t) => t.tgname)).toContain('time_entry_week_frozen');
            const grants = await prisma.$queryRaw<Array<{ table_name: string; privilege_type: string }>>`
                SELECT table_name::text, privilege_type::text FROM information_schema.role_table_grants
                 WHERE grantee = 'app_user' AND table_schema = 'pm' AND table_name IN ('Timesheet', 'TenantTimeSettings') ORDER BY table_name, privilege_type`;
            expect(grants.filter((g) => g.privilege_type === 'DELETE')).toEqual([]);
            expect(grants.map((g) => `${g.table_name}:${g.privilege_type}`)).toEqual(
                expect.arrayContaining(['Timesheet:INSERT', 'Timesheet:SELECT', 'Timesheet:UPDATE', 'TenantTimeSettings:UPDATE']),
            );
        });
    });

    describe('the settings (decisions 268 and 269)', () => {
        it('are off by default; only whoever manages the workspace changes them, audited', async () => {
            expect(await getTimeSettings(member)).toMatchObject({ approvalRequired: false, approvalRecipientListId: null, viewer: { manage: false } });
            expect(await reasonOf(setTimeSettings(member, { approvalRequired: true }))).toBe('PM_ADMIN_MANAGE_REQUIRED');
            expect(await reasonOf(submitTimesheet(member, { week: week(0) }))).toBe('APPROVAL_OFF');
            const set = await setTimeSettings(admin, { approvalRequired: true });
            expect(set).toMatchObject({ approvalRequired: true, version: 1, viewer: { manage: true } });
            expect(await reasonOf(setTimeSettings(admin, { approvalRequired: true }, 0))).toBe('VERSION_CONFLICT');
            expect((await getTimeSettings(viewer)).viewer).toEqual({ manage: false, currency: false });
            const audit = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: A, action: 'TIME_SETTINGS_SET' } });
            expect(audit.detailsJson).toMatchObject({ changedFields: ['approvalRequired'] });
        });

        it('take two first writes at once, leaving one row', async () => {
            const list = await createRecipientList(ownerB, null, { name: 'Approvers', userIds: [ownerB.userId] });
            const both = await Promise.all([setTimeSettings(ownerB, { approvalRequired: true }), setTimeSettings(ownerB, { approvalRecipientListId: list.id })]);
            expect(both.map((r) => r.version).sort()).toEqual([1, 2]);
            expect(await prisma.tenantTimeSettings.findMany({ where: { tenantId: B } })).toMatchObject([{ approvalRequired: true, approvalRecipientListId: list.id, version: 2 }]);
        });

        it('name only a live recipient list of the workspace itself', async () => {
            const projectList = await createRecipientList(owner, projectId, { name: 'Desk', userIds: [admin.userId] });
            expect(await reasonOf(setTimeSettings(owner, { approvalRecipientListId: projectList.id }))).toBe('RECIPIENT_LIST_UNKNOWN');
            expect(await reasonOf(setTimeSettings(owner, { approvalRecipientListId: 'nope' }))).toBe('RECIPIENT_LIST_UNKNOWN');
        });
    });

    describe('submit and the freeze (decisions 256, 268 and 270)', () => {
        it('submits a begun week once, refuses a future one and one with a timer on; an empty week is allowed', async () => {
            const empty = await submitTimesheet(member, { week: dayOf(1, 3) });
            expect(empty).toMatchObject({ weekStart: week(1), frozen: true, sums: { minutes: 0, entries: 0 }, timesheet: { status: 'SUBMITTED', version: 1 } });
            expect(await reasonOf(submitTimesheet(member, { week: week(1) }))).toBe('TIMESHEET_SUBMITTED');
            expect(await reasonOf(submitTimesheet(member, { week: '2999-01-07' }))).toBe('WEEK_IN_FUTURE');
            // A timer counting today: this week cannot be submitted.
            const id = await item('timer week');
            await startTimer(other, { workItemId: id, timeZone: 'UTC' });
            const today = new Date().toISOString().slice(0, 10);
            expect(await reasonOf(submitTimesheet(other, { week: today }))).toBe('TIMER_ON_IN_WEEK');
            const audit = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: A, action: 'TIMESHEET_SUBMITTED', entityId: empty.timesheet!.id } });
            expect(audit.detailsJson).toMatchObject({ category: 'status_change', fromStatus: null, toStatus: 'SUBMITTED' });
            expect(audit.metadataJson).toMatchObject({ weekStart: week(1), minutes: 0, entries: 0 });
        });

        it('refuses every entry write into a submitted week, through the usecases and for a raw write', async () => {
            const id = await item('frozen');
            const entry = await addTimeEntry(member, { workItemId: id, workDate: dayOf(2, 1), minutes: 30, description: 'drafting' });
            const open = await addTimeEntry(member, { workItemId: id, workDate: dayOf(3, 1), minutes: 20 });
            const sheet = await submitTimesheet(member, { week: week(2) });
            expect(sheet.sums).toEqual({ minutes: 30, billableMinutes: 0, entries: 1 });
            expect(await reasonOf(addTimeEntry(member, { workItemId: id, workDate: dayOf(2, 2), minutes: 5 }))).toBe('TIMESHEET_FROZEN');
            expect(await reasonOf(updateTimeEntry(member, entry.id, { minutes: 31 }))).toBe('TIMESHEET_FROZEN');
            expect(await reasonOf(deleteTimeEntry(member, entry.id))).toBe('TIMESHEET_FROZEN');
            // Moving an open week's entry into the frozen week is refused too.
            expect(await reasonOf(updateTimeEntry(member, open.id, { workDate: dayOf(2, 4) }))).toBe('TIMESHEET_FROZEN');
            // A raw write as app_user meets the trigger.
            await expect(runInTenantContext(member, (db) => db.timeEntry.updateMany({ where: { id: entry.id }, data: { minutes: 1 } }))).rejects.toThrow(/TIMESHEET_FROZEN/);
            expect((await prisma.timeEntry.findUniqueOrThrow({ where: { id: entry.id } })).minutes).toBe(30);
            // The status line says so.
            expect((await getTimesheetWeek(member, { week: week(2) })).viewer).toEqual({ submit: false, withdraw: true, edit: false });
        });

        it('starts no timer in a submitted week, and records none into it', async () => {
            const today = new Date().toISOString().slice(0, 10);
            const id = await item('frozen timer');
            const sheet = await submitTimesheet(admin, { week: today });
            expect(sheet.weekStart).toBe(weekStartOf(today));
            expect(await reasonOf(startTimer(admin, { workItemId: id, timeZone: 'UTC' }))).toBe('TIMESHEET_FROZEN');
            expect((await getRunningTimer(admin)).timer).toBeNull();
            await withdrawTimesheet(admin, sheet.timesheet!.id);
            const timer = await startTimer(admin, { workItemId: id, timeZone: 'UTC' });
            await prisma.timeEntry.update({ where: { id: timer.entry.id }, data: { timerStartedAt: new Date(Date.now() - 10 * 60_000) } });
            expect((await stopTimer(admin)).entry?.minutes).toBe(10);
        });

        it("admits the key rotations' re-wrap and the purge's clearing of the item link in a frozen week", async () => {
            const id = await item('admitted');
            const entry = await addTimeEntry(member, { workItemId: id, workDate: dayOf(4, 1), minutes: 15, description: 'kept' });
            await submitTimesheet(member, { week: week(4) });
            const [raw] = await prisma.$queryRaw<Array<{ description: string }>>`SELECT "description" FROM pm."TimeEntry" WHERE id = ${entry.id}`;
            // The sweep's own statement shape: one ciphertext for another, nothing else (here a stand-in
            // ciphertext, then the original back).
            const rewrap = (to: string, from: string) =>
                runInTenantContext(member, (db) => db.$executeRawUnsafe(`UPDATE pm."TimeEntry" SET "description" = $1 WHERE id = $2 AND "description" = $3`, to, entry.id, from));
            const standIn = raw!.description.replace(/^v\d:/, 'v9:');
            expect(await rewrap(standIn, raw!.description)).toBe(1);
            expect(await rewrap(raw!.description, standIn)).toBe(1);
            // Changing anything else beside the description is refused.
            await expect(
                runInTenantContext(member, (db) => db.$executeRawUnsafe(`UPDATE pm."TimeEntry" SET "description" = $1, "minutes" = 1 WHERE id = $2`, standIn, entry.id)),
            ).rejects.toThrow(/TIMESHEET_FROZEN/);
            await deleteWorkItem(owner, id);
            await purgeWorkspaceWorkItems(await buildTenantSystemJobContext({ tenantId: A, job: 'pm-work-item-purge' }), new Date(Date.now() + (WORK_ITEM_PURGE_DAYS + 1) * 86_400_000));
            expect(await prisma.timeEntry.findUniqueOrThrow({ where: { id: entry.id }, select: { workItemId: true, minutes: true } })).toEqual({ workItemId: null, minutes: 15 });
        });

        it('takes a submitted week back, its entries open again; another person\'s is a 404', async () => {
            const id = await item('withdraw');
            const sheet = await submitTimesheet(member, { week: week(5) });
            expect(await reasonOf(withdrawTimesheet(other, sheet.timesheet!.id))).toMatch(/404/);
            expect(await reasonOf(withdrawTimesheet(member, sheet.timesheet!.id, 99))).toBe('VERSION_CONFLICT');
            expect(await withdrawTimesheet(member, sheet.timesheet!.id)).toMatchObject({ status: 'WITHDRAWN', version: 2 });
            expect((await addTimeEntry(member, { workItemId: id, workDate: dayOf(5, 2), minutes: 10 })).minutes).toBe(10);
            expect(await reasonOf(withdrawTimesheet(member, sheet.timesheet!.id))).toBe('TIMESHEET_NOT_SUBMITTED');
            // Resubmitted from WITHDRAWN.
            expect((await submitTimesheet(member, { week: week(5) })).timesheet).toMatchObject({ status: 'SUBMITTED', version: 3 });
        });
    });

    describe('decisions (decisions 269 and 270)', () => {
        it('approves a member\'s week, never one\'s own (an audited 403), and only with time.approve', async () => {
            const own = await submitTimesheet(admin, { week: week(6) });
            expect(await reasonOf(approveTimesheet(admin, own.timesheet!.id))).toBe('OWN_TIMESHEET');
            const denied = await prisma.auditLog.findFirst({ where: { tenantId: A, action: 'AUTHZ_DENIED', entityId: own.timesheet!.id } });
            expect(denied).not.toBeNull();
            const sheet = await submitTimesheet(member, { week: week(6) });
            expect(await reasonOf(approveTimesheet(other, sheet.timesheet!.id))).toBe('PM_TIME_APPROVE_REQUIRED');
            expect(await reasonOf(approveTimesheet({ ...owner, apiKeyId: 'key_1' }, sheet.timesheet!.id))).toBe('NOT_A_PERSON');
            expect(await reasonOf(approveTimesheet(owner, sheet.timesheet!.id, 7))).toBe('VERSION_CONFLICT');
            const approved = await approveTimesheet(owner, sheet.timesheet!.id, 1);
            expect(approved).toMatchObject({ status: 'APPROVED', decidedByUserId: owner.userId, returnExplanation: null, version: 2 });
            expect(await reasonOf(withdrawTimesheet(member, sheet.timesheet!.id))).toBe('TIMESHEET_NOT_SUBMITTED');
            expect(await reasonOf(returnTimesheet(owner, sheet.timesheet!.id, { explanation: 'late' }))).toBe('TIMESHEET_NOT_SUBMITTED');
            // An approved week stays frozen.
            const id = await item('approved week');
            expect(await reasonOf(addTimeEntry(member, { workItemId: id, workDate: dayOf(6, 3), minutes: 5 }))).toBe('TIMESHEET_FROZEN');
            // The person's bell, never an email for an approval.
            expect((await bells(member.userId, 'PM_TIMESHEET_APPROVED')).map((b) => b.message)).toEqual([`owner approved your timesheet for the week of 2002-02-18.`]);
            // It stays in their Inbox while the module may only be read: the week it speaks of can be opened then.
            const readOnly = { ...member, readOnlyModules: ['PM' as const], appPermissions: withHeldModules(member.appPermissions, ['PM'], ['PM']) };
            expect((await listPmInbox(readOnly, { limit: 50 } as never)).items.map((row) => row.type)).toContain('PM_TIMESHEET_APPROVED');
        });

        it('returns a week with an explanation, sanitised, encrypted, never audited or notified; resubmitting clears it', async () => {
            const sheet = await submitTimesheet(member, { week: week(7) });
            expect(await reasonOf(returnTimesheet(admin, sheet.timesheet!.id, { explanation: '   ' }))).toBe('TIMESHEET_EXPLANATION_REQUIRED');
            const returned = await returnTimesheet(admin, sheet.timesheet!.id, { explanation: 'Tuesday <b>is</b> missing' });
            expect(returned).toMatchObject({ status: 'RETURNED', returnExplanation: 'Tuesday is missing', decidedByUserId: admin.userId });
            const [raw] = await prisma.$queryRaw<Array<{ returnExplanation: string }>>`SELECT "returnExplanation" FROM pm."Timesheet" WHERE id = ${sheet.timesheet!.id}`;
            expect(raw!.returnExplanation).toMatch(/^v\d:/);
            const audit = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: A, action: 'TIMESHEET_RETURNED', entityId: sheet.timesheet!.id } });
            expect(JSON.stringify(audit)).not.toContain('Tuesday');
            const bell = await bells(member.userId, 'PM_TIMESHEET_RETURNED');
            expect(bell.map((b) => b.message)).toEqual(['admin returned your timesheet for the week of 2002-02-25. Open it to see why.']);
            expect(bell[0]!.linkUrl).toBe(`/t/${A}/pm/time?week=${week(7)}`);
            // The immediate email (the default), naming the week and who, never the text.
            const mail = await prisma.notificationOutbox.findMany({ where: { tenantId: A, type: 'PM_TIMESHEET_RETURNED' } });
            expect(mail).toHaveLength(1);
            expect(mail[0]!.bodyText).toContain('admin returned your timesheet. Open it to see why.\n\n  Week of Feb 25, 2002');
            expect(mail[0]!.bodyText).not.toContain('Tuesday');
            // Its entries are open again; resubmitting clears the explanation.
            const id = await item('returned week');
            expect((await addTimeEntry(member, { workItemId: id, workDate: dayOf(7, 1), minutes: 45 })).minutes).toBe(45);
            expect((await submitTimesheet(member, { week: week(7) })).timesheet).toMatchObject({ status: 'SUBMITTED', returnExplanation: null, decidedAt: null });
        });

        it('reopens an approved week with an explanation: RETURNED again, audited and notified', async () => {
            const sheet = await submitTimesheet(member, { week: week(8) });
            await approveTimesheet(admin, sheet.timesheet!.id);
            expect(await reasonOf(reopenTimesheet(member, sheet.timesheet!.id, { explanation: 'x' }))).toBe('PM_TIME_APPROVE_REQUIRED');
            const reopened = await reopenTimesheet(owner, sheet.timesheet!.id, { explanation: 'Wrong project on Monday' });
            expect(reopened).toMatchObject({ status: 'RETURNED', returnExplanation: 'Wrong project on Monday', decidedByUserId: owner.userId });
            expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'TIMESHEET_REOPENED', entityId: sheet.timesheet!.id } })).toBe(1);
            expect((await bells(member.userId, 'PM_TIMESHEET_RETURNED')).map((b) => b.title)).toContain('Timesheet reopened');
            expect(await reasonOf(reopenTimesheet(owner, sheet.timesheet!.id, { explanation: 'again' }))).toBe('TIMESHEET_NOT_APPROVED');
        });
    });

    describe('who is told of a submitted week (decision 269)', () => {
        it('every holder of time.approve but the person, with no list; the list\'s approvers when one is set', async () => {
            const a = await submitTimesheet(member, { week: week(9) });
            expect((await bells(owner.userId, 'PM_TIMESHEET_SUBMITTED')).some((b) => b.message === 'member submitted their timesheet for the week of 2002-03-11.')).toBe(true);
            expect((await bells(admin.userId, 'PM_TIMESHEET_SUBMITTED')).length).toBeGreaterThan(0);
            expect(await bells(member.userId, 'PM_TIMESHEET_SUBMITTED')).toEqual([]);
            expect(await bells(other.userId, 'PM_TIMESHEET_SUBMITTED')).toEqual([]);
            expect((await bells(owner.userId, 'PM_TIMESHEET_SUBMITTED'))[0]!.linkUrl).toBe(`/t/${A}/pm/time/timesheets`);
            // A workspace list naming the admin and a member (who does not approve): only the admin.
            const list = await createRecipientList(owner, null, { name: 'Approvers', userIds: [admin.userId, other.userId] });
            await setTimeSettings(owner, { approvalRecipientListId: list.id });
            const before = (await bells(owner.userId, 'PM_TIMESHEET_SUBMITTED')).length;
            const b = await submitTimesheet(member, { week: week(10) });
            expect((await bells(owner.userId, 'PM_TIMESHEET_SUBMITTED')).length).toBe(before);
            expect((await bells(admin.userId, 'PM_TIMESHEET_SUBMITTED')).map((x) => x.dedupeKey)).toContain(`${A}:PM_TIMESHEET_SUBMITTED:${b.timesheet!.id}:1:${admin.userId}`);
            expect(await bells(other.userId, 'PM_TIMESHEET_SUBMITTED')).toEqual([]);
            await setTimeSettings(owner, { approvalRecipientListId: null });
            expect(a.timesheet!.id).not.toBe(b.timesheet!.id);
        });
    });

    describe('what the person chose, and who left', () => {
        it('emails nobody who turned the return email off, and rings nobody who no longer records time', async () => {
            const mails = () => prisma.notificationOutbox.count({ where: { tenantId: A, type: 'PM_TIMESHEET_RETURNED' } });
            const before = await mails();
            await updateMyPmNotificationPreferences(other, [{ type: 'PM_TIMESHEET_RETURNED', inApp: true, email: 'OFF' }]);
            const first = await submitTimesheet(other, { week: week(12) });
            await returnTimesheet(owner, first.timesheet!.id, { explanation: 'Add Friday' });
            expect(await bells(other.userId, 'PM_TIMESHEET_RETURNED')).toHaveLength(1);
            expect(await mails()).toBe(before);
            await prisma.tenantModuleRole.updateMany({ where: { tenantId: A, userId: other.userId }, data: { role: 'VIEWER' } });
            const second = await submitTimesheet(other, { week: week(13) });
            await returnTimesheet(owner, second.timesheet!.id, { explanation: 'Add Friday' });
            expect(await bells(other.userId, 'PM_TIMESHEET_RETURNED')).toHaveLength(1);
            await prisma.tenantModuleRole.updateMany({ where: { tenantId: A, userId: other.userId }, data: { role: 'MEMBER' } });
        });
    });

    describe('reads', () => {
        it('lists the weeks waiting for a decision, oldest first, with their sums, and the decided ones', async () => {
            const id = await item('sums');
            await addTimeEntry(other, { workItemId: id, workDate: dayOf(11, 0), minutes: 60, billable: true });
            await addTimeEntry(other, { workItemId: id, workDate: dayOf(11, 2), minutes: 30 });
            const sheet = await submitTimesheet(other, { week: week(11) });
            const pending = await listTimesheets(owner, { status: 'SUBMITTED' });
            const weeks = pending.rows.map((r) => r.weekStart);
            expect([...weeks].sort()).toEqual(weeks);
            expect(pending.rows.find((r) => r.id === sheet.timesheet!.id)).toMatchObject({ personName: 'other', sums: { minutes: 90, billableMinutes: 60, entries: 2 } });
            expect(await reasonOf(listTimesheets(member, { status: 'SUBMITTED' }))).toBe('PM_TIME_APPROVE_REQUIRED');
            const detail = await getTimesheet(owner, sheet.timesheet!.id);
            expect(detail).toMatchObject({ personName: 'other', sums: { minutes: 90 }, viewer: { approve: true, return: true, reopen: false } });
            expect(detail.entries).toHaveLength(2);
            expect(detail.dayTotals[0]).toEqual({ date: week(11), minutes: 60 });
            await approveTimesheet(owner, sheet.timesheet!.id);
            // Decided weeks reach back 12 weeks from today: 2002 is out of reach.
            expect((await listTimesheets(owner, { status: 'DECIDED' })).rows.find((r) => r.id === sheet.timesheet!.id)).toBeUndefined();
        });

        it("reads one's own week's status, and another member's only with time.approve (audited)", async () => {
            const own = await getTimesheetWeek(other, { week: week(30) });
            expect(own).toMatchObject({ timesheet: null, approvalRequired: true, frozen: false, viewer: { submit: true, withdraw: false, edit: true } });
            expect(await reasonOf(getTimesheetWeek(other, { week: week(11), userId: member.userId }))).toBe('TIME_APPROVE_REQUIRED');
            expect((await getTimesheetWeek(owner, { week: week(11), userId: other.userId })).timesheet).toMatchObject({ status: 'APPROVED', decidedByName: 'owner' });
        });
    });

    describe('the Monday reminder (decision 276)', () => {
        const system = () => buildTenantSystemJobContext({ tenantId: A, job: 'pm-timesheet-reminder' });
        const at = (ymd: string) => new Date(`${ymd}T10:00:00Z`);
        const reminded = () => prisma.notification.findMany({ where: { tenantId: A, type: 'PM_TIMESHEET_REMINDER' } });

        it('tells whoever recorded time last week and has not submitted it, once, on a Monday', async () => {
            const id = await item('reminder');
            // Last week (50): the member has not submitted, the other person has, the owner's week was returned, the admin recorded nothing.
            for (const who of [member, other, owner]) await addTimeEntry(who, { workItemId: id, workDate: dayOf(50, 2), minutes: 30 });
            await submitTimesheet(other, { week: week(50) });
            const sheet = await submitTimesheet(owner, { week: week(50) });
            await returnTimesheet(admin, sheet.timesheet!.id, { explanation: 'Add Friday' });
            await addTimeEntry(admin, { workItemId: id, workDate: dayOf(49, 6), minutes: 30 });

            // Another day than Monday reminds nobody.
            expect(await remindWorkspaceToSubmit(await system(), at(dayOf(51, 1)))).toEqual({ reminded: 0 });
            expect(await remindWorkspaceToSubmit(await system(), at(week(51)))).toEqual({ reminded: 2 });
            const rows = await reminded();
            expect(rows.map((r) => r.userId).sort()).toEqual([member.userId, owner.userId].sort());
            expect(rows[0]).toMatchObject({ title: 'Timesheet to submit', message: `You recorded time in the week of ${week(50)}. Submit your timesheet for it.` });
            expect(rows[0]!.linkUrl).toContain(`/pm/time?week=${week(50)}`);
            // Run again, it writes nothing new.
            expect(await remindWorkspaceToSubmit(await system(), at(week(51)))).toEqual({ reminded: 0 });
        });

        it('tells nobody who switched it off or may no longer record time, nor anybody while weeks need no approval', async () => {
            const id = await item('no reminder');
            for (const who of [member, other]) await addTimeEntry(who, { workItemId: id, workDate: dayOf(52, 1), minutes: 30 });
            await updateMyPmNotificationPreferences(member, [{ type: 'PM_TIMESHEET_REMINDER', inApp: false, email: 'OFF' }]);
            await prisma.tenantModuleRole.updateMany({ where: { tenantId: A, userId: other.userId }, data: { role: 'VIEWER' } });
            expect(await remindWorkspaceToSubmit(await system(), at(week(53)))).toEqual({ reminded: 0 });
            await prisma.tenantModuleRole.updateMany({ where: { tenantId: A, userId: other.userId }, data: { role: 'MEMBER' } });
            await setTimeSettings(owner, { approvalRequired: false });
            expect(await remindWorkspaceToSubmit(await system(), at(week(53)))).toEqual({ reminded: 0 });
            await setTimeSettings(owner, { approvalRequired: true });
            expect(await remindWorkspaceToSubmit(await system(), at(week(53)))).toEqual({ reminded: 1 });
        });
    });

    describe('concurrency', () => {
        it('a submit racing entry writes: the frozen week holds no entry written after the submit committed', async () => {
            const id = await item('race');
            const writes = Array.from({ length: 6 }, (_, i) => addTimeEntry(member, { workItemId: id, workDate: dayOf(25, i), minutes: 10 }));
            const results = await Promise.allSettled([submitTimesheet(member, { week: week(25) }), ...writes]);
            expect(results[0]!.status).toBe('fulfilled');
            const submitted = (results[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof submitTimesheet>>>).value;
            const stored = await prisma.timeEntry.count({ where: { tenantId: A, userId: member.userId, workItemId: id } });
            // What the submit counted is exactly what the week holds: nothing slipped in after it.
            expect(submitted.sums.entries).toBe(stored);
            for (const r of results.slice(1)) {
                if (r.status === 'rejected') expect((r.reason as { details?: { reason?: string } }).details?.reason).toBe('TIMESHEET_FROZEN');
            }
        });
    });

    describe('isolation', () => {
        it("another workspace reads, changes and plants none of A's weeks or settings; without PM nobody reads them", async () => {
            const sheet = await submitTimesheet(member, { week: week(40) });
            const reads = (ctx: ReturnType<typeof as>) => runInTenantContext(ctx, async (db) => [await db.timesheet.count({ where: { tenantId: A } }), await db.tenantTimeSettings.count({ where: { tenantId: A } })]);
            expect(await reads(ownerB)).toEqual([0, 0]);
            expect((await runInTenantContext(ownerB, (db) => db.timesheet.updateMany({ where: { tenantId: A }, data: { status: 'APPROVED' } }))).count).toBe(0);
            expect((await runInTenantContext(ownerB, (db) => db.tenantTimeSettings.updateMany({ where: { tenantId: A }, data: { approvalRequired: false } }))).count).toBe(0);
            await expect(
                runInTenantContext(ownerB, (db) =>
                    db.timesheet.create({ data: { tenantId: A, userId: ownerB.userId, weekStart: new Date(`${week(41)}T00:00:00Z`), status: 'SUBMITTED', submittedAt: new Date() } }),
                ),
            ).rejects.toThrow(/row-level security/);
            await expect(runInTenantContext(ownerB, (db) => db.tenantTimeSettings.create({ data: { tenantId: A, approvalRequired: false } }))).rejects.toThrow();
            expect(await reasonOf(approveTimesheet(ownerB, sheet.timesheet!.id))).toBe('404 Timesheet not found');
            expect(await reasonOf(getTimesheet(ownerB, sheet.timesheet!.id))).toBe('404 Timesheet not found');
            expect(await reads(as('owner', 'OWNER', 'OWNER', A, []))).toEqual([0, 0]);
            expect((await reads(owner))[1]).toBe(1);
            expect((await runInTenantContext(owner, (db) => db.timesheet.findUniqueOrThrow({ where: { id: sheet.timesheet!.id } }))).status).toBe('SUBMITTED');
        });

        it('leaves the audit chain whole', async () => {
            expect((await verifyAuditChain(A)).valid).toBe(true);
        });
    });

    // Last: it empties A. The freeze refuses a direct delete of a submitted week's entry; the purge of a
    // deleted workspace deletes table by table and passes (`purging_deleted_workspace`).
    it('the purge of a deleted workspace takes its submitted and approved weeks with their entries', async () => {
        const where = { where: { tenantId: A } };
        const frozen = await prisma.timesheet.count({ where: { tenantId: A, status: { in: ['SUBMITTED', 'APPROVED'] } } });
        expect(frozen).toBeGreaterThan(0);
        await expect(prisma.timeEntry.deleteMany(where)).rejects.toThrow(/TIMESHEET_FROZEN/);
        await prisma.tenant.update({ where: { id: A }, data: { deletedAt: new Date() } });

        await purgeSoftDeletedTenants({ tenantId: A });

        expect(await prisma.timeEntry.count(where)).toBe(0);
        expect(await prisma.timesheet.count(where)).toBe(0);
        expect(await prisma.workItem.count(where)).toBe(0);
    });
});
