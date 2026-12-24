/**
 * The PM module's billable rates and Time totals (Islestone module A20b),
 * against a real database, as `app_user`:
 *
 *   - the catalogue: the rate's CHECKs and its one row per level, scope and
 *     date (NULLS NOT DISTINCT), the currency's CHECK, the frozen rates'
 *     CHECKs, and Time totals' index;
 *   - the currency: required before the first rate, an ISO code, a rates
 *     holder's (beside `pm_admin.manage`), never changed while rates exist;
 *   - rates: the three levels, a date's row replaced, a future one removed, a
 *     past one never, a member who is not ACTIVE refused, `pm_time.rates` only;
 *   - the billable default: a new entry and a timer start take the project's,
 *     the person's own choice wins, a rates holder sets it, audited;
 *   - the cascade: project, then member, then workspace; a NULL row falls
 *     through; no rate is "No rate";
 *   - the freeze: an approval stamps each billable entry's rate, later rate
 *     changes never reach it, a reopening clears it, the trigger admits only
 *     the stamp; an approved week with no rate stays "No rate";
 *   - Time totals: each grouping, amounts for a rates holder only, "No rate"
 *     minutes, the window's bound, the groups' bound, a deleted project, a
 *     deleted item's group and a person who left;
 *   - two-workspace isolation.
 *
 * Islestone's `tests/integration/billable-rates.test.ts` (3.4d; its owner
 * decisions 271 to 274), same licensor, on the module's tables, keys and
 * contexts. Its export comes with part A20d.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import JSZip from 'jszip';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { getBillableRates, removeBillableRate, setMemberRate, setProjectBillableDefault, setProjectRate, setWorkspaceRate } from '@/app-layer/usecases/pm/billable-rate';
import { createProject, deleteProject } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { addTimeEntry, startTimer, stopTimer } from '@/app-layer/usecases/pm/time-entry';
import { exportTimeEntries, getTimeTotals } from '@/app-layer/usecases/pm/time-totals';
import { approveTimesheet, reopenTimesheet, setTimeSettings, submitTimesheet } from '@/app-layer/usecases/pm/timesheet';
import { createWorkItem, deleteWorkItem } from '@/app-layer/usecases/pm/work-item';
import { purgeWorkspaceWorkItems, WORK_ITEM_PURGE_DAYS } from '@/app-layer/usecases/pm/work-item-purge';
import { createWorkItemType } from '@/app-layer/usecases/pm/work-item-type';
import { removeTenantMember } from '@/app-layer/usecases/tenant-admin';
import { verifyAuditChain } from '@/lib/audit';
import { runInTenantContext } from '@/lib/db-context';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-rate-a-${SUITE}`;
const B = `pm-rate-b-${SUITE}`;
const ORG = `pm-rate-org-${SUITE}`;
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

/** A day of the week starting 2004-01-05 (a Monday), `n` days in: long past. */
function day(n: number): string {
    return new Date(Date.UTC(2004, 0, 5) + n * 86_400_000).toISOString().slice(0, 10);
}

/** No audit row carries a rate: an Auditor reads the log and may see none. A field's name may stand in it, never its value. */
async function expectNoAmountAudited() {
    const rows = await prisma.auditLog.findMany({ where: { tenantId: A } });
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(JSON.stringify([row.details, row.detailsJson, row.metadataJson, row.diffJson])).not.toMatch(/RateMinor\\?":|amount/i);
}

describeFn('billable rates and Time totals', () => {
    let owner: ReturnType<typeof as>;
    let admin: ReturnType<typeof as>;
    let member: ReturnType<typeof as>;
    let viewer: ReturnType<typeof as>;
    let ownerB: ReturnType<typeof as>;
    let leaver: ReturnType<typeof as>;
    let teamId = '';
    let projectA = '';
    let projectB = '';
    let typeId = '';

    const item = async (projectId: string, title = `item ${randomUUID().slice(0, 6)}`) => (await createWorkItem(owner, { projectId, typeId, title })).id;

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const [key, role, tenantId, pmRole] of [
            ['owner', 'OWNER', A, 'OWNER'],
            ['admin', 'ADMIN', A, 'ADMIN'],
            ['member', 'EDITOR', A, 'MEMBER'],
            ['leaver', 'EDITOR', A, 'MEMBER'],
            ['viewer', 'READER', A, 'VIEWER'],
            ['ownerB', 'OWNER', B, 'OWNER'],
        ] as Array<[string, Role, string, string]>) {
            const email = `pm-rate-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } })).id;
            await prisma.tenantMembership.create({ data: { tenantId, userId: users[key]!, role } });
            await prisma.tenantModuleRole.create({ data: { tenantId, userId: users[key]!, module: 'PM', role: pmRole as never } });
        }
        owner = as('owner', 'OWNER', 'OWNER');
        admin = as('admin', 'ADMIN', 'ADMIN');
        member = as('member', 'MEMBER', 'EDITOR');
        leaver = as('leaver', 'MEMBER', 'EDITOR');
        viewer = as('viewer', 'VIEWER', 'READER');
        ownerB = as('ownerB', 'OWNER', 'OWNER', B);
        teamId = (await createTeam(owner, { name: 'Billing' })).id;
        projectA = (await createProject(owner, { teamId, name: 'Client A', keyPrefix: 'BLA' })).id;
        projectB = (await createProject(owner, { teamId, name: 'Internal', keyPrefix: 'BLB' })).id;
        typeId = (await createWorkItemType(owner, { name: 'Task of the rates suite' })).id;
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
        it('holds the CHECKs, the unique row per scope and date, and the frozen rates', async () => {
            const checks = await prisma.$queryRaw<Array<{ conname: string }>>`
                SELECT conname::text FROM pg_constraint WHERE conrelid = 'pm."BillableRate"'::regclass AND contype = 'c' ORDER BY conname`;
            expect(checks.map((c) => c.conname)).toEqual(['BillableRate_rate_range', 'BillableRate_scope_of_level']);
            const unique = await prisma.$queryRaw<Array<{ def: string }>>`
                SELECT pg_get_indexdef(indexrelid)::text AS def FROM pg_index WHERE indexrelid = 'pm."BillableRate_tenantId_level_projectId_userId_effectiveFrom_key"'::regclass`;
            expect(unique[0]?.def).toMatch(/NULLS NOT DISTINCT/);
            const entryChecks = await prisma.$queryRaw<Array<{ conname: string }>>`
                SELECT conname::text FROM pg_constraint WHERE conrelid = 'pm."TimeEntry"'::regclass AND conname LIKE 'TimeEntry_frozen%' ORDER BY conname`;
            expect(entryChecks.map((c) => c.conname)).toEqual(['TimeEntry_frozen_rate_billable', 'TimeEntry_frozen_rate_whole']);
            const currency = await prisma.$queryRaw<Array<{ def: string }>>`
                SELECT pg_get_constraintdef(oid)::text AS def FROM pg_constraint WHERE conname = 'TenantTimeSettings_currency_iso'`;
            expect(currency[0]?.def).toMatch(/\^\[A-Z\]\{3\}\$/);
            // A workspace row names no scope: two on one date collide.
            await prisma.billableRate.create({ data: { tenantId: A, level: 'WORKSPACE', hourlyRateMinor: 1, effectiveFrom: new Date('1990-01-01'), createdByUserId: owner.userId } });
            await expect(prisma.billableRate.create({ data: { tenantId: A, level: 'WORKSPACE', hourlyRateMinor: 2, effectiveFrom: new Date('1990-01-01'), createdByUserId: owner.userId } })).rejects.toThrow();
            // A level names its own scope only.
            await expect(prisma.billableRate.create({ data: { tenantId: A, level: 'PROJECT', hourlyRateMinor: 1, effectiveFrom: new Date('1990-01-02'), createdByUserId: owner.userId } })).rejects.toThrow(/BillableRate_scope_of_level/);
            await prisma.billableRate.deleteMany({ where: { tenantId: A } });
        });

        it("holds Time totals' index, every column a total reads in it", async () => {
            const [row] = await prisma.$queryRaw<Array<{ def: string }>>`
                SELECT indexdef::text AS def FROM pg_indexes WHERE schemaname = 'pm' AND indexname = 'TimeEntry_window_totals_idx'`;
            expect(row?.def).toMatch(/\("tenantId", "workDate", "projectId", "userId", "workItemId", minutes, billable\)$/);
        });
    });

    describe('the currency (decision 273)', () => {
        it('is required before the first rate, an ISO code, a rates holder\'s, and fixed once rates exist', async () => {
            expect(await reasonOf(setWorkspaceRate(owner, { effectiveFrom: day(0), hourlyRateMinor: 10_000 }))).toBe('CURRENCY_REQUIRED');
            expect(await reasonOf(setTimeSettings(owner, { currency: 'ZZZ' }))).toBe('CURRENCY_UNKNOWN');
            const noMoney = as('admin', 'ADMIN', 'ADMIN');
            noMoney.appPermissions = { ...noMoney.appPermissions, pm_time: { ...noMoney.appPermissions.pm_time, rates: false } };
            expect(await reasonOf(setTimeSettings(noMoney, { currency: 'EUR' }))).toBe('PM_TIME_RATES_REQUIRED');
            expect(await reasonOf(setTimeSettings(member, { currency: 'EUR' }))).toBe('PM_ADMIN_MANAGE_REQUIRED');
            const set = await setTimeSettings(owner, { currency: 'EUR' });
            expect(set.currency).toBe('EUR');
            await setWorkspaceRate(owner, { effectiveFrom: day(0), hourlyRateMinor: 10_000 });
            expect(await reasonOf(setTimeSettings(owner, { currency: 'USD' }))).toBe('CURRENCY_IN_USE');
            const audit = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: A, action: 'TIME_SETTINGS_SET' }, orderBy: { createdAt: 'desc' } });
            expect(audit.metadataJson).toMatchObject({ currency: 'EUR' });
        });
    });

    describe('rates (decisions 272 to 274)', () => {
        it('are set at three levels, a date replaced, a future one removed and a past one kept, for a rates holder only', async () => {
            await setProjectRate(owner, projectA, { effectiveFrom: day(0), hourlyRateMinor: 15_000 });
            await setMemberRate(owner, member.userId, { effectiveFrom: day(0), hourlyRateMinor: 8_000 });
            // The same date again replaces its row.
            const replaced = await setMemberRate(owner, member.userId, { effectiveFrom: day(0), hourlyRateMinor: 9_000 });
            expect(await prisma.billableRate.count({ where: { tenantId: A, level: 'MEMBER', userId: member.userId } })).toBe(1);
            expect(replaced.hourlyRateMinor).toBe(9_000);
            const future = await setWorkspaceRate(owner, { effectiveFrom: '2099-01-01', hourlyRateMinor: 12_000 });
            expect(future.removable).toBe(true);
            const all = await getBillableRates(admin);
            expect(all.currency).toBe('EUR');
            expect(all.rates.map((r) => `${r.level}:${r.hourlyRateMinor}`).sort()).toEqual(['MEMBER:9000', 'PROJECT:15000', 'WORKSPACE:10000', 'WORKSPACE:12000']);
            await removeBillableRate(owner, future.id);
            const past = all.rates.find((r) => r.level === 'WORKSPACE' && r.effectiveFrom === day(0))!;
            expect(await reasonOf(removeBillableRate(owner, past.id))).toBe('RATE_IN_FORCE');
            // Money is the rate holders' (decision 274): a member reads and sets none.
            expect(await reasonOf(getBillableRates(member))).toBe('PM_TIME_RATES_REQUIRED');
            expect(await reasonOf(setProjectRate(member, projectA, { effectiveFrom: day(0), hourlyRateMinor: 1 }))).toBe('PM_TIME_RATES_REQUIRED');
            // A member who is not one, and a project that is not one, are 404s.
            expect(await reasonOf(setMemberRate(owner, 'nobody', { effectiveFrom: day(0), hourlyRateMinor: 1 }))).toMatch(/404/);
            expect(await reasonOf(setProjectRate(owner, 'nothing', { effectiveFrom: day(0), hourlyRateMinor: 1 }))).toMatch(/404/);
            const audit = await prisma.auditLog.findMany({ where: { tenantId: A, action: { in: ['BILLABLE_RATE_SET', 'BILLABLE_RATE_REMOVED'] } } });
            expect(audit.filter((a) => a.action === 'BILLABLE_RATE_REMOVED')).toHaveLength(1);
            expect(audit.filter((a) => (a.metadataJson as { level?: string }).level === 'MEMBER')).toHaveLength(2);
            await expectNoAmountAudited();
        });
    });

    describe('the billable default (decision 271)', () => {
        it("is the project's for a new entry and a timer, the person's choice wins, and only a rates holder sets it", async () => {
            const project = await prisma.project.findUniqueOrThrow({ where: { id: projectA } });
            expect(await reasonOf(setProjectBillableDefault(member, projectA, { billableByDefault: true }))).toBe('PM_TIME_RATES_REQUIRED');
            const out = await setProjectBillableDefault(owner, projectA, { billableByDefault: true }, project.version);
            expect(out).toMatchObject({ timeBillableByDefault: true, version: project.version + 1 });
            const wi = await item(projectA);
            const plain = await addTimeEntry(member, { workItemId: wi, workDate: day(1), minutes: 30 });
            expect(plain.billable).toBe(true);
            const chosen = await addTimeEntry(member, { workItemId: wi, workDate: day(1), minutes: 30, billable: false });
            expect(chosen.billable).toBe(false);
            // Off on the other project: unticked, as before 3.4d.
            const inB = await addTimeEntry(member, { workItemId: await item(projectB), workDate: day(1), minutes: 30 });
            expect(inB.billable).toBe(false);
            await startTimer(member, { workItemId: wi, timeZone: 'UTC' });
            const timer = await prisma.timeEntry.findFirstOrThrow({ where: { tenantId: A, userId: member.userId, minutes: null } });
            expect(timer.billable).toBe(true);
            await stopTimer(member);
            const audit = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: A, action: 'PROJECT_UPDATED', entityId: projectA }, orderBy: { createdAt: 'desc' } });
            expect(audit.detailsJson).toMatchObject({ changedFields: ['timeBillableByDefault'] });
            // A stale version is refused.
            expect(await reasonOf(setProjectBillableDefault(owner, projectA, { billableByDefault: false }, project.version))).toBe('VERSION_CONFLICT');
            await prisma.timeEntry.deleteMany({ where: { tenantId: A } });
        });
    });

    describe('the cascade and the freeze (decisions 272 and 273)', () => {
        it('prices project, then member, then workspace, and an approval freezes each rate until a reopening', async () => {
            // Week of day(7): project A has 150.00, the member 90.00, the workspace 100.00 (all from day 0).
            const a = await item(projectA, 'Priced on A');
            const b = await item(projectB, 'Priced on B');
            await addTimeEntry(member, { workItemId: a, workDate: day(7), minutes: 60, billable: true });
            await addTimeEntry(member, { workItemId: b, workDate: day(8), minutes: 30, billable: true });
            await addTimeEntry(admin, { workItemId: b, workDate: day(8), minutes: 45, billable: true });
            await addTimeEntry(admin, { workItemId: b, workDate: day(8), minutes: 20, billable: false });
            const filter = { from: day(7), to: day(13) };
            const byPerson = await getTimeTotals(owner, { filter, groupBy: 'person' });
            const of = (userId: string) => byPerson.groups.find((g) => g.key === userId)!;
            // The member: 60 min × 150.00 + 30 min × 90.00 (their own rate on B) = 150.00 + 45.00.
            expect(of(member.userId).amountMinor).toBe(15_000 + 4_500);
            // The admin: 45 min × 100.00 (the workspace's) = 75.00; their non-billable 20 minutes have no amount.
            expect(of(admin.userId)).toMatchObject({ minutes: 65, billableMinutes: 45, amountMinor: 7_500, noRateMinutes: 0 });
            expect(byPerson.currency).toBe('EUR');

            // A NULL member row from day 8 falls through to the workspace for The member on B.
            await setMemberRate(owner, member.userId, { effectiveFrom: day(8), hourlyRateMinor: null });
            expect((await getTimeTotals(owner, { filter, groupBy: 'person' })).groups.find((g) => g.key === member.userId)!.amountMinor).toBe(15_000 + 5_000);

            // Approve the member's week: its rates are stamped.
            await setTimeSettings(owner, { approvalRequired: true });
            const sheet = await submitTimesheet(member, { week: day(7) });
            await approveTimesheet(owner, sheet.timesheet!.id);
            const stamped = await prisma.timeEntry.findMany({ where: { tenantId: A, userId: member.userId, workDate: { gte: new Date(day(7)), lte: new Date(day(13)) } }, orderBy: { minutes: 'desc' }, select: { frozenRateMinor: true, frozenRateLevel: true } });
            expect(stamped).toEqual([
                { frozenRateMinor: 15_000, frozenRateLevel: 'PROJECT' },
                { frozenRateMinor: 10_000, frozenRateLevel: 'WORKSPACE' },
            ]);
            const approvedAudit = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: A, action: 'TIMESHEET_APPROVED' }, orderBy: { createdAt: 'desc' } });
            expect(approvedAudit.metadataJson).toMatchObject({ frozenRates: 2 });
            await expectNoAmountAudited();

            // A later rate change on a past date never reaches the approved week, and does reach the admin's open one.
            await setProjectRate(owner, projectA, { effectiveFrom: day(7), hourlyRateMinor: 99_000 });
            await setWorkspaceRate(owner, { effectiveFrom: day(7), hourlyRateMinor: 20_000 });
            const after = await getTimeTotals(owner, { filter, groupBy: 'person' });
            expect(after.groups.find((g) => g.key === member.userId)!.amountMinor).toBe(15_000 + 5_000);
            expect(after.groups.find((g) => g.key === admin.userId)!.amountMinor).toBe(15_000);

            // The trigger admits the stamp alone: a frozen entry's other columns still refuse.
            const frozen = await prisma.timeEntry.findFirstOrThrow({ where: { tenantId: A, userId: member.userId, minutes: 60 } });
            await expect(prisma.timeEntry.update({ where: { id: frozen.id }, data: { frozenRateMinor: 1, minutes: 61 } })).rejects.toThrow(/TIMESHEET_FROZEN/);
            await expect(prisma.timeEntry.update({ where: { id: frozen.id }, data: { frozenRateMinor: 1 } })).resolves.toBeTruthy();
            await prisma.timeEntry.update({ where: { id: frozen.id }, data: { frozenRateMinor: 15_000 } });
            // A frozen rate only on a billable entry, and both columns or neither (the CHECKs).
            await expect(prisma.timeEntry.update({ where: { id: frozen.id }, data: { frozenRateLevel: null } })).rejects.toThrow(/TimeEntry_frozen_rate_whole/);

            // Reopen: the stamps go, and the history prices the week again.
            await reopenTimesheet(owner, sheet.timesheet!.id, { explanation: 'Fix the client' });
            expect(await prisma.timeEntry.count({ where: { tenantId: A, userId: member.userId, frozenRateMinor: { not: null } } })).toBe(0);
            const reopened = await getTimeTotals(owner, { filter, groupBy: 'person' });
            expect(reopened.groups.find((g) => g.key === member.userId)!.amountMinor).toBe(99_000 + 10_000);
            await setTimeSettings(owner, { approvalRequired: false });
        });

        it('keeps "No rate" frozen for an approved week whose billable time had none', async () => {
            const team = await createTeam(owner, { name: 'Norate' });
            const project = (await createProject(owner, { teamId: team.id, name: 'Norate', keyPrefix: 'BLN' })).id;
            // A workspace NULL row from day 21: no rate anywhere for the viewer-free project (The admin has no member rate).
            await setWorkspaceRate(owner, { effectiveFrom: day(21), hourlyRateMinor: null });
            await addTimeEntry(admin, { workItemId: await item(project), workDate: day(21), minutes: 90, billable: true });
            await setTimeSettings(owner, { approvalRequired: true });
            const sheet = await submitTimesheet(admin, { week: day(21) });
            await approveTimesheet(owner, sheet.timesheet!.id);
            await setWorkspaceRate(owner, { effectiveFrom: day(21), hourlyRateMinor: 50_000 });
            const totals = await getTimeTotals(owner, { filter: { from: day(21), to: day(27), projectId: project }, groupBy: 'project' });
            expect(totals.groups[0]).toMatchObject({ amountMinor: 0, noRateMinutes: 90 });
            await setTimeSettings(owner, { approvalRequired: false });
        });
    });

    describe('Time totals (decisions 266 and 274)', () => {
        it('groups by project, item and week, hides money from a member, and bounds the window', async () => {
            const filter = { from: day(7), to: day(13) };
            const byProject = await getTimeTotals(member, { filter, groupBy: 'project' });
            expect(byProject.viewer.rates).toBe(false);
            expect(byProject.currency).toBeNull();
            for (const g of byProject.groups) expect(g).toMatchObject({ amountMinor: null, noRateMinutes: null });
            expect(byProject.groups.map((g) => g.subject.kind === 'project' && g.subject.keyPrefix).sort()).toEqual(['BLA', 'BLB']);
            expect(byProject.total).toMatchObject({ minutes: 60 + 30 + 45 + 20, amountMinor: null });
            const byItem = await getTimeTotals(viewer, { filter, groupBy: 'item' });
            expect(byItem.groups.map((g) => (g.subject.kind === 'item' && g.subject.item.kind === 'visible' ? g.subject.item.title : '?')).sort()).toEqual(['Priced on A', 'Priced on B']);
            const byWeek = await getTimeTotals(owner, { filter: { from: day(0), to: day(27) }, groupBy: 'week' });
            expect(byWeek.groups.map((g) => g.key)).toEqual([day(7), day(21)]);
            expect(await reasonOf(getTimeTotals(owner, { filter: { from: '2004-01-01', to: '2005-01-02' }, groupBy: 'project' }))).toBe('TIME_RANGE');
            expect(await reasonOf(getTimeTotals(owner, { filter: { from: day(5), to: day(1) }, groupBy: 'project' }))).toBe('TIME_RANGE');
            // The filter narrows: a person, billable only.
            const mila = await getTimeTotals(owner, { filter: { ...filter, userId: member.userId, billable: true }, groupBy: 'project' });
            expect(mila.total).toMatchObject({ minutes: 90, billableMinutes: 90, entries: 2 });
        });

        it("names a purged project (its tombstone, with no team), a deleted item's group and a person who left", async () => {
            const project = (await createProject(owner, { teamId, name: 'Old client', keyPrefix: 'BLT' })).id;
            await addTimeEntry(member, { workItemId: await item(project, 'Deleted with it'), workDate: day(35), minutes: 15 });
            const purged = await item(projectB, 'Purged alone');
            await addTimeEntry(leaver, { workItemId: purged, workDate: day(35), minutes: 25 });
            await deleteProject(owner, project);
            await deleteWorkItem(owner, purged);
            await purgeWorkspaceWorkItems(await buildTenantSystemJobContext({ tenantId: A, job: 'pm-work-item-purge' }), new Date(Date.now() + (WORK_ITEM_PURGE_DAYS + 1) * 86_400_000));
            await removeTenantMember(owner, { membershipId: (await prisma.tenantMembership.findFirstOrThrow({ where: { tenantId: A, userId: leaver.userId } })).id });
            const filter = { from: day(35), to: day(35) };
            const byProject = await getTimeTotals(member, { filter, groupBy: 'project' });
            expect(byProject.groups.find((g) => g.key === project)).toMatchObject({ minutes: 15, subject: { kind: 'project', projectId: project, name: 'Old client', keyPrefix: 'BLT', teamId: null, deleted: true } });
            const byItem = await getTimeTotals(member, { filter, groupBy: 'item' });
            // One group for every deleted item: the one purged alone and the purged project's.
            expect(byItem.groups.find((g) => g.key === 'deleted')).toMatchObject({ minutes: 25 + 15, subject: { kind: 'item', item: { kind: 'deleted' } } });
            const byPerson = await getTimeTotals(member, { filter, groupBy: 'person' });
            expect(byPerson.groups.find((g) => g.key === leaver.userId)).toMatchObject({ minutes: 25, subject: { kind: 'person', name: 'leaver' } });
        });

        it('refuses more than 2,000 groups with their count, never cut', async () => {
            const wi = await item(projectB, 'Bulk');
            // Inserted directly: 2,001 people is too many, so 2,001 items' entries.
            await prisma.$executeRawUnsafe(
                `INSERT INTO pm."WorkItem" ("id", "tenantId", "projectId", "teamId", "typeId", "stateId", "stateCategory", "number", "title", "sortKey", "createdByUserId", "updatedAt")
                 SELECT 'bulk-${SUITE}-' || g, w."tenantId", w."projectId", w."teamId", w."typeId", w."stateId", w."stateCategory", 100000 + g, 'Bulk ' || g, 'z' || g, w."createdByUserId", now() FROM pm."WorkItem" w, generate_series(1, 2001) g WHERE w."id" = $1`,
                wi,
            );
            await prisma.$executeRawUnsafe(
                `INSERT INTO pm."TimeEntry" ("id", "tenantId", "userId", "workItemId", "projectId", "workDate", "minutes", "source", "billable", "createdByUserId", "updatedAt")
                 SELECT 'bulk-${SUITE}-' || g, $1, $2, 'bulk-${SUITE}-' || g, $3, DATE '2004-06-07' + (g % 7), 1, 'MANUAL', false, $2, now() FROM generate_series(1, 2001) g`,
                A,
                admin.userId,
                projectB,
            );
            await expect(getTimeTotals(owner, { filter: { from: '2004-06-07', to: '2004-06-13' }, groupBy: 'item' })).rejects.toMatchObject({ status: 422, details: { reason: 'TIME_TOTALS_TOO_LARGE', count: 2_001 } });
            expect((await getTimeTotals(owner, { filter: { from: '2004-06-07', to: '2004-06-13' }, groupBy: 'project' })).total.entries).toBe(2_001);
        });
    });

    describe('the export (decision 275)', () => {
        // The week of day(42): one entry of the member's on project A, one of the admin's on B.
        const window = { from: day(42), to: day(48) };
        const lines = async (ctx: ReturnType<typeof as>, filter: Parameters<typeof exportTimeEntries>[1]['filter'] = window, locale = 'en') => String((await exportTimeEntries(ctx, { filter, format: 'csv', locale })).body).split('\n');

        it('writes one row an entry: money for a rates holder, a description for its person and an approver, every cell safe in a spreadsheet', async () => {
            // Priced as the history stands: project A 990.00 from day 7.
            const a = await item(projectA, '=HYPERLINK("http://x","y")');
            await addTimeEntry(member, { workItemId: a, workDate: day(42), minutes: 90, billable: true, description: '+cmd, said "hi"' });
            await addTimeEntry(admin, { workItemId: await item(projectB, 'Plain'), workDate: day(43), minutes: 20, billable: false, description: 'Admin only' });
            const { number } = await prisma.workItem.findUniqueOrThrow({ where: { id: a }, select: { number: true } });

            const forOwner = await lines(owner);
            expect(forOwner[0]).toBe('"Date","Person","Project","Work item","Title","Hours","Minutes","Billable","Rate (EUR per hour)","Amount (EUR)","Description"');
            expect(forOwner[1]).toBe(`"${day(42)}","member","BLA","BLA-${number}","'=HYPERLINK(""http://x"",""y"")","1.50","90","Yes","990.00","1485.00","'+cmd, said ""hi"""`);
            expect(forOwner[2]).toMatch(/"20","No","","","Admin only"$/);
            expect(forOwner).toHaveLength(3);

            // A member sees no money column at all, and their own words only.
            const forMember = await lines(member);
            expect(forMember[0]).toBe('"Date","Person","Project","Work item","Title","Hours","Minutes","Billable","Description"');
            expect(forMember[1]).toContain('said');
            expect(forMember[2]).toMatch(/"20","No",""$/);
            // A viewer reads the totals and so exports them, with nobody's words.
            expect((await lines(viewer)).slice(1).every((l) => l.endsWith(',""'))).toBe(true);
            // The filter narrows it, and the file is in the exporter's language.
            expect(await lines(owner, { ...window, billable: false })).toHaveLength(2);
            const bg = await lines(owner, window, 'bg');
            expect(bg[0]).toMatch(/^\uFEFF"Дата","Човек","Проект"/);
            expect(bg[1]).toContain('"Да"');
        });

        it('writes the same entries as a workbook, no money or words the reader may not read, and says so in the audit', async () => {
            const cells = async (ctx: ReturnType<typeof as>, locale = 'en') => {
                const file = await exportTimeEntries(ctx, { filter: window, format: 'xlsx', locale });
                expect({ filename: file.filename, contentType: file.contentType, rows: file.rows }).toEqual({
                    filename: `time-entries-${day(42)}-to-${day(48)}.xlsx`,
                    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                    rows: 2,
                });
                const zip = await JSZip.loadAsync(file.body);
                return (await Promise.all(['xl/workbook.xml', 'xl/sharedStrings.xml', 'xl/worksheets/sheet1.xml'].map((name) => zip.file(name)!.async('string')))).join('\n');
            };
            const forOwner = await cells(owner);
            expect(forOwner).toContain('Amount (EUR)');
            expect(forOwner).toContain('<v>1485</v>');
            expect(forOwner).toContain("'=HYPERLINK(");
            expect(forOwner).toContain('Admin only');
            const forMember = await cells(member);
            expect(forMember).not.toMatch(/EUR|<v>1485<|Admin only/);
            expect(await cells(owner, 'bg')).toContain('name="Записи за време"');
            const audit = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: A, action: 'TIME_EXPORTED' }, orderBy: { createdAt: 'desc' } });
            expect(audit.details).toMatch(/^Exported 2 time entries as XLSX\n/);
            expect(audit.metadataJson).toMatchObject({ format: 'xlsx', rows: 2, rates: true });
            await expectNoAmountAudited();
        });

        it('is audited with its filter and count, never what an entry says', async () => {
            const { filename, rows } = await exportTimeEntries(member, { filter: { ...window, userId: member.userId }, format: 'csv', locale: 'en' });
            expect({ filename, rows }).toEqual({ filename: `time-entries-${day(42)}-to-${day(48)}.csv`, rows: 1 });
            const audit = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: A, action: 'TIME_EXPORTED' }, orderBy: { createdAt: 'desc' } });
            expect(audit.userId).toBe(member.userId);
            expect(audit.metadataJson).toMatchObject({ format: 'csv', from: day(42), to: day(48), projectId: null, userId: member.userId, billable: null, rows: 1, rates: false });
            expect(JSON.stringify([audit.details, audit.detailsJson, audit.metadataJson])).not.toMatch(/HYPERLINK|said/);
            await expectNoAmountAudited();
        });

        it('names a deleted item and a person who left, refuses a window past a year, and holds nothing of another workspace or without PM', async () => {
            const purged = await lines(owner, { from: day(35), to: day(35) });
            expect(purged.length).toBeGreaterThan(2);
            expect(purged.slice(1).every((l) => l.includes('"Deleted item"'))).toBe(true);
            expect(purged.some((l) => l.includes('"leaver"'))).toBe(true);
            expect(await reasonOf(exportTimeEntries(owner, { filter: { from: '2004-01-01', to: '2005-01-02' }, format: 'csv', locale: 'en' }))).toBe('TIME_RANGE');
            expect(await lines(ownerB)).toHaveLength(1);
            // Without PM the rows are hidden in the database itself.
            expect(await lines(as('owner', 'OWNER', 'OWNER', A, []))).toHaveLength(1);
        });

        it('refuses more than 50,000 entries, never cut', async () => {
            const { id } = await prisma.workItem.findFirstOrThrow({ where: { tenantId: A, title: 'Plain' }, select: { id: true } });
            await prisma.$executeRawUnsafe(
                `INSERT INTO pm."TimeEntry" ("id", "tenantId", "userId", "workItemId", "projectId", "workDate", "minutes", "source", "billable", "createdByUserId", "updatedAt")
                 SELECT 'many-${SUITE}-' || g, $1, $2, $3, $4, DATE '2005-01-03' + (g % 300), 1, 'MANUAL', false, $2, now() FROM generate_series(1, 50001) g`,
                A,
                admin.userId,
                id,
                projectB,
            );
            const filter = { from: '2005-01-03', to: '2005-12-31' };
            await expect(exportTimeEntries(owner, { filter, format: 'csv', locale: 'en' })).rejects.toMatchObject({ status: 422, details: { reason: 'TIME_EXPORT_TOO_LARGE', limit: 50_000 } });
            await prisma.timeEntry.delete({ where: { id: `many-${SUITE}-1` } });
            const whole = await exportTimeEntries(owner, { filter, format: 'csv', locale: 'en' });
            expect(whole.rows).toBe(50_000);
            expect(String(whole.body).split('\n')).toHaveLength(50_001);
        });
    });

    describe('isolation', () => {
        it("another workspace reads, changes and plants none of A's rates; without PM nobody reads them", async () => {
            const count = (ctx: ReturnType<typeof as>) => runInTenantContext(ctx, (db) => db.billableRate.count({ where: { tenantId: A } }));
            expect(await count(owner)).toBeGreaterThan(0);
            expect(await count(ownerB)).toBe(0);
            expect(await count(as('owner', 'OWNER', 'OWNER', A, []))).toBe(0);
            expect((await runInTenantContext(ownerB, (db) => db.billableRate.updateMany({ where: { tenantId: A }, data: { hourlyRateMinor: 1 } }))).count).toBe(0);
            expect((await runInTenantContext(ownerB, (db) => db.billableRate.deleteMany({ where: { tenantId: A } }))).count).toBe(0);
            await expect(
                runInTenantContext(ownerB, (db) => db.billableRate.create({ data: { tenantId: A, level: 'WORKSPACE', hourlyRateMinor: 1, effectiveFrom: new Date('1991-01-01'), createdByUserId: ownerB.userId } })),
            ).rejects.toThrow(/row-level security/);
            const rate = await prisma.billableRate.findFirstOrThrow({ where: { tenantId: A } });
            expect(await reasonOf(removeBillableRate(ownerB, rate.id))).toBe('404 Rate not found');
            expect(await reasonOf(setProjectBillableDefault(ownerB, projectA, { billableByDefault: true }))).toBe('404 Project not found');
            expect((await getTimeTotals(ownerB, { filter: { from: day(0), to: day(60) }, groupBy: 'project' })).groups).toEqual([]);
            expect((await getBillableRates(ownerB)).rates).toEqual([]);
        });

        it('leaves the audit chain whole', async () => {
            expect((await verifyAuditChain(A)).valid).toBe(true);
        });
    });
});
