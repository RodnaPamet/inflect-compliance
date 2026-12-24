/**
 * The PM module's working calendars (Islestone module A14), against a real
 * database:
 *
 *   - what migration `20261223100000_pm_working_calendars` declares that
 *     Prisma cannot (the policies, the grants, one workspace calendar, one
 *     per team, the weekday set, the lengths), read from the catalogue or
 *     proved by behaviour, whatever wrote the row;
 *   - the workspace's calendar reads as the default (Monday to Friday, no
 *     holidays, `NOTIFICATIONS_TZ`) until saved; saving, a team's own
 *     calendar, holidays added (a date already there skipped) and removed,
 *     each audited with dates and settings, never a holiday's name re-listed;
 *   - refusals: an unknown time zone, no working weekday, a team holiday
 *     before the team has a calendar, too many holidays;
 *   - `resolveWorkingCalendars`: the team's calendar, else the workspace's,
 *     else the default, ready for the engine's arithmetic, holidays included;
 *   - who may: every module role reads, an Owner or Admin of the module
 *     writes, every refusal audited;
 *   - the isolation the tables carry: another workspace's rows, and a
 *     transaction whose context does not hold PM, see nothing, change
 *     nothing and create nothing.
 *
 * Islestone's `tests/integration/working-calendars.test.ts`, same licensor,
 * on the module's tables, keys and contexts. Its review steps and 08:00
 * reminders on calendars arrive with the module's reviews (A13).
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { DB_AVAILABLE } from './db-helper';
import { env } from '@/env';
import { fromEpochDay, toEpochDay, workingDaysAfter } from '@/app-layer/domain/pm/schedule/calendar';
import { createTeam, deleteTeam } from '@/app-layer/usecases/pm/team';
import {
    addTeamHolidays,
    addWorkspaceHolidays,
    getTeamWorkingCalendar,
    getWorkingCalendars,
    removeTeamHoliday,
    removeTeamWorkingCalendar,
    removeWorkspaceHoliday,
    resolveWorkingCalendars,
    setTeamWorkingCalendar,
    setWorkspaceWorkingCalendar,
} from '@/app-layer/usecases/pm/working-calendar';
import { runInTenantContext } from '@/lib/db-context';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { hashForLookup } from '@/lib/security/encryption';
import type { GrantedModuleId } from '@/lib/modules/gate';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-wcal-a-${SUITE}`;
const B = `pm-wcal-b-${SUITE}`;
/** A workspace that was never granted the module. */
const C = `pm-wcal-c-${SUITE}`;
const ORG = `pm-wcal-org-${SUITE}`;
const MON_FRI = [1, 2, 3, 4, 5];
const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];
/** The deployment's reminder zone; unset where env validation is skipped. */
const DEFAULT_TZ = (env.NOTIFICATIONS_TZ as string | undefined) || 'UTC';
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
        () => 'done',
        (e: { details?: { reason?: string }; status?: number; message: string }) => e.details?.reason ?? `${e.status}: ${e.message}`,
    );

describeFn('the PM working calendars', () => {
    let sofiaId = '';
    let islandId = '';
    const audits = (action: string) => prisma.auditLog.findMany({ where: { tenantId: A, action }, orderBy: { createdAt: 'asc' } });

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.tenant.create({ data: { id: C, name: C, slug: C } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const key of ['owner', 'viewer', 'ownerB']) {
            const email = `pm-wcal-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
        }
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.owner, role: 'OWNER' } });
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.viewer, role: 'READER' } });
        await prisma.tenantMembership.create({ data: { tenantId: B, userId: users.ownerB, role: 'OWNER' } });
        await prisma.tenantMembership.create({ data: { tenantId: C, userId: users.owner, role: 'OWNER' } });
        const owner = as('owner', 'OWNER');
        sofiaId = (await createTeam(owner, { name: 'Sofia' })).id;
        islandId = (await createTeam(owner, { name: 'Kiritimati' })).id;
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A, B, C]);
        await prisma.tenant.updateMany({ where: { id: { in: [A, B, C] } }, data: { deletedAt: new Date() } });
        // The bells the writes above rang (A12b).
        await prisma.notification.deleteMany({ where: { tenantId: { in: [A, B, C] } } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: { in: [A, B, C] } } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: [A, B, C] } } });
        await prisma.tenant.deleteMany({ where: { id: { in: [A, B, C] } } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    describe('before any calendar is saved', () => {
        it('reads the default, Monday to Friday in NOTIFICATIONS_TZ, and stores nothing', async () => {
            const read = await getWorkingCalendars(as('viewer', 'VIEWER'));
            expect(read.workspace).toEqual({
                id: null,
                teamId: null,
                name: 'Workspace',
                timeZone: DEFAULT_TZ,
                workingWeekdays: MON_FRI,
                holidays: [],
                version: 0,
                isDefault: true,
            });
            expect(read.teams).toEqual([
                { teamId: islandId, teamName: 'Kiritimati', calendarId: null },
                { teamId: sofiaId, teamName: 'Sofia', calendarId: null },
            ]);
            const owner = as('owner', 'OWNER');
            const set = await runInPmReadContext(owner, (db) => resolveWorkingCalendars(db, owner));
            expect(set.workspace).toMatchObject({ id: 'workspace-default', saved: false, timeZone: DEFAULT_TZ });
            expect(set.forTeam(sofiaId)).toBe(set.workspace);
            // Friday 1 January 2027, one working day on: Monday the 4th.
            expect(fromEpochDay(workingDaysAfter(set.workspace.compiled, toEpochDay('2027-01-01'), 1))).toBe('2027-01-04');
            expect(await prisma.workingCalendar.count({ where: { tenantId: A } })).toBe(0);
        });
    });

    describe("the workspace's calendar", () => {
        it('saves sorted weekdays and a zone, audited with the settings; no change writes nothing', async () => {
            const admin = as('owner', 'ADMIN');
            const saved = await setWorkspaceWorkingCalendar(admin, { timeZone: 'Europe/Sofia', workingWeekdays: [5, 1, 2, 3, 4, 1] });
            expect(saved).toMatchObject({ isDefault: false, teamId: null, name: 'Workspace', timeZone: 'Europe/Sofia', workingWeekdays: MON_FRI, version: 1 });
            const [entry] = await audits('WORKING_CALENDAR_SET');
            expect(entry).toMatchObject({ entity: 'WorkingCalendar', entityId: saved.id });
            expect(entry!.detailsJson).toMatchObject({ category: 'entity_lifecycle', entityName: 'WorkingCalendar', operation: 'created' });
            expect(entry!.metadataJson).toMatchObject({ scope: 'workspace', timeZone: 'Europe/Sofia', workingWeekdays: MON_FRI });
            const owner = as('owner', 'OWNER');
            const renamed = await setWorkspaceWorkingCalendar(owner, { name: '  Bulgaria ', timeZone: 'Europe/Sofia', workingWeekdays: MON_FRI });
            expect(renamed).toMatchObject({ name: 'Bulgaria', version: 2 });
            const same = await setWorkspaceWorkingCalendar(owner, { timeZone: 'Europe/Sofia', workingWeekdays: MON_FRI });
            expect(same).toMatchObject({ name: 'Bulgaria', version: 2 });
            expect(await audits('WORKING_CALENDAR_SET')).toHaveLength(2);
        });

        it('refuses an unknown zone and an empty week', async () => {
            const owner = as('owner', 'OWNER');
            expect(await reason(setWorkspaceWorkingCalendar(owner, { timeZone: 'Mars/Olympus', workingWeekdays: MON_FRI }))).toBe('TIME_ZONE_UNKNOWN');
            expect(await reason(setWorkspaceWorkingCalendar(owner, { timeZone: 'UTC', workingWeekdays: [] }))).toBe('WEEKDAYS_INVALID');
            expect(await reason(setWorkspaceWorkingCalendar(owner, { name: '<b></b>', timeZone: 'UTC', workingWeekdays: MON_FRI }))).toBe('NAME_INVALID');
        });

        it('adds holidays (skipping a date already there) and removes one, auditing dates only', async () => {
            const admin = as('owner', 'ADMIN');
            const owner = as('owner', 'OWNER');
            const first = await addWorkspaceHolidays(admin, {
                holidays: [
                    { day: '2027-03-03', name: 'Liberation Day' },
                    { day: '2027-01-01', name: 'New Year' },
                ],
            });
            expect(first.added).toEqual(['2027-01-01', '2027-03-03']);
            expect(first.calendar.version).toBe(3);
            const again = await addWorkspaceHolidays(admin, {
                holidays: [
                    { day: '2027-03-03', name: 'Liberation Day' },
                    { day: '2027-05-06', name: "St George's Day" },
                ],
            });
            expect(again).toMatchObject({ added: ['2027-05-06'], skipped: ['2027-03-03'] });
            expect(again.calendar.holidays.map((h) => h.day)).toEqual(['2027-01-01', '2027-03-03', '2027-05-06']);
            const nothing = await addWorkspaceHolidays(admin, { holidays: [{ day: '2027-05-06', name: 'Again' }] });
            expect(nothing).toMatchObject({ added: [], skipped: ['2027-05-06'], calendar: { version: again.calendar.version } });
            const gone = again.calendar.holidays.find((h) => h.day === '2027-05-06')!;
            const after = await removeWorkspaceHoliday(owner, gone.id);
            expect(after.holidays.map((h) => h.day)).toEqual(['2027-01-01', '2027-03-03']);
            expect(after.version).toBe(again.calendar.version + 1);
            const entries = await audits('WORKING_CALENDAR_HOLIDAYS_CHANGED');
            expect(entries.map((e) => e.metadataJson)).toEqual([
                expect.objectContaining({ added: ['2027-01-01', '2027-03-03'], removed: [] }),
                expect.objectContaining({ added: ['2027-05-06'], removed: [] }),
                expect.objectContaining({ added: [], removed: ['2027-05-06'] }),
            ]);
            expect(JSON.stringify(entries)).not.toContain('Liberation');
            expect(await reason(removeWorkspaceHoliday(owner, gone.id))).toBe('404: Holiday not found');
            expect(await reason(addWorkspaceHolidays(owner, { holidays: [{ day: '1999-12-31', name: 'Too early' }] }))).toBe('HOLIDAY_DATE_INVALID');
            expect(await reason(addWorkspaceHolidays(owner, { holidays: [{ day: '2027-02-30', name: 'No day' }] }))).toBe('HOLIDAY_DATE_INVALID');
        });

        it('refuses more holidays than a calendar holds', async () => {
            const ws = (await prisma.workingCalendar.findFirst({ where: { tenantId: A, teamId: null } }))!;
            await prisma.workingCalendarHoliday.createMany({
                data: Array.from({ length: 450 }, (_, i) => ({ tenantId: A, calendarId: ws.id, day: new Date(Date.UTC(2100, 0, 1) + i * 86_400_000), name: `Filler ${i}` })),
            });
            const many = Array.from({ length: 100 }, (_, i) => ({ day: fromEpochDay(toEpochDay('2050-01-01') + i * 2), name: `Day ${i}` }));
            expect(await reason(addWorkspaceHolidays(as('owner', 'OWNER'), { holidays: many }))).toBe('TOO_MANY_HOLIDAYS');
            await prisma.workingCalendarHoliday.deleteMany({ where: { calendarId: ws.id, name: { startsWith: 'Filler' } } });
        });

        it('a first holiday saves the default calendar with it', async () => {
            const ownerB = as('ownerB', 'OWNER', B);
            const added = await addWorkspaceHolidays(ownerB, { holidays: [{ day: '2027-12-25', name: 'Christmas' }] });
            expect(added.calendar).toMatchObject({ isDefault: false, name: 'Workspace', timeZone: DEFAULT_TZ, workingWeekdays: MON_FRI });
            expect(added.calendar.holidays.map((h) => h.day)).toEqual(['2027-12-25']);
            expect(await prisma.auditLog.count({ where: { tenantId: B, action: 'WORKING_CALENDAR_SET' } })).toBe(1);
        });
    });

    describe('team calendars', () => {
        it('a team uses the workspace calendar until it has its own; then its own; then the workspace again', async () => {
            const owner = as('owner', 'OWNER');
            expect(await getTeamWorkingCalendar(as('viewer', 'VIEWER'), islandId)).toEqual({ teamId: islandId, teamName: 'Kiritimati', calendar: null });
            expect(await reason(addTeamHolidays(owner, islandId, { holidays: [{ day: '2027-07-04', name: 'X' }] }))).toBe('NO_TEAM_CALENDAR');
            const own = await setTeamWorkingCalendar(as('owner', 'ADMIN'), islandId, { timeZone: 'Pacific/Kiritimati', workingWeekdays: EVERY_DAY });
            expect(own.calendar).toMatchObject({ teamId: islandId, name: 'Kiritimati', timeZone: 'Pacific/Kiritimati', workingWeekdays: EVERY_DAY });
            expect((await getWorkingCalendars(owner)).teams.find((t) => t.teamId === islandId)?.calendarId).toBe(own.calendar!.id);
            const added = await addTeamHolidays(owner, islandId, { holidays: [{ day: '2027-07-04', name: 'Island day' }] });

            // The arithmetic reads the team's calendar for the team, the workspace's for the other and for no team.
            const set = await runInPmReadContext(owner, (db) => resolveWorkingCalendars(db, owner, [islandId, sofiaId, islandId]));
            expect(set.forTeam(islandId)).toMatchObject({ id: own.calendar!.id, saved: true, timeZone: 'Pacific/Kiritimati' });
            expect(set.forTeam(sofiaId)).toBe(set.workspace);
            expect(set.forTeam(null)).toBe(set.workspace);
            expect(set.all()).toHaveLength(2);
            // Saturday 3 July 2027: its Sunday is the island's holiday, so the next is Monday; every day works there otherwise.
            expect(fromEpochDay(workingDaysAfter(set.forTeam(islandId).compiled, toEpochDay('2027-07-03'), 1))).toBe('2027-07-05');
            // The workspace's, Monday to Friday with 3 March 2027 off: from Tuesday the 2nd, Thursday the 4th.
            expect(fromEpochDay(workingDaysAfter(set.workspace.compiled, toEpochDay('2027-03-02'), 1))).toBe('2027-03-04');
            // Only the named teams are read; every team's when none are named.
            const named = await runInPmReadContext(owner, (db) => resolveWorkingCalendars(db, owner, [sofiaId]));
            expect(named.all()).toHaveLength(1);
            const every = await runInPmReadContext(owner, (db) => resolveWorkingCalendars(db, owner));
            expect(every.all()).toHaveLength(2);

            await removeTeamHoliday(owner, islandId, added.calendar.holidays[0]!.id);
            expect((await removeTeamWorkingCalendar(owner, islandId)).calendar).toBeNull();
            const [removed] = await audits('WORKING_CALENDAR_REMOVED');
            expect(removed!.metadataJson).toMatchObject({ scope: 'team', teamId: islandId });
            expect(await reason(removeTeamWorkingCalendar(owner, islandId))).toBe('404: The team has no working calendar of its own.');
            expect(await reason(getTeamWorkingCalendar(owner, 'no-such-team'))).toBe('404: Team not found');
        });

        it("a team's deletion removes its calendar and its holidays", async () => {
            const owner = as('owner', 'OWNER');
            const temp = await createTeam(owner, { name: 'Temporary' });
            await setTeamWorkingCalendar(owner, temp.id, { timeZone: 'UTC', workingWeekdays: MON_FRI });
            const { calendar } = await addTeamHolidays(owner, temp.id, { holidays: [{ day: '2027-07-04', name: 'X' }] });
            await deleteTeam(owner, temp.id);
            expect(await prisma.workingCalendar.count({ where: { teamId: temp.id } })).toBe(0);
            expect(await prisma.workingCalendarHoliday.count({ where: { calendarId: calendar.id! } })).toBe(0);
        });
    });

    describe('who may (decision 193)', () => {
        it("every role of the module reads; its Owner and Admin write; anyone else is refused, audited", async () => {
            const owner = as('owner', 'OWNER');
            const attempts = (pmRole: string | null) => {
                const ctx = as('viewer', pmRole);
                const week = { timeZone: 'UTC', workingWeekdays: MON_FRI };
                const day = { holidays: [{ day: '2028-01-01', name: 'New Year' }] };
                return {
                    read: [() => getWorkingCalendars(ctx), () => getTeamWorkingCalendar(ctx, sofiaId)],
                    write: [
                        () => setWorkspaceWorkingCalendar(ctx, week),
                        () => setTeamWorkingCalendar(ctx, sofiaId, week),
                        () => addWorkspaceHolidays(ctx, day),
                        () => addTeamHolidays(ctx, sofiaId, day),
                        () => removeWorkspaceHoliday(ctx, 'none'),
                        () => removeTeamHoliday(ctx, sofiaId, 'none'),
                        () => removeTeamWorkingCalendar(ctx, sofiaId),
                    ],
                };
            };
            const run = async (fns: Array<() => Promise<unknown>>) => {
                const out: string[] = [];
                for (const f of fns) out.push(await reason(f()));
                return out;
            };
            for (const role of ['MEMBER', 'VIEWER']) {
                const { read, write } = attempts(role);
                expect(await run(read)).toEqual(['done', 'done']);
                expect(new Set(await run(write))).toEqual(new Set(['PM_ADMIN_MANAGE_REQUIRED']));
            }
            // No role in the module: not even the read.
            expect(new Set(await run(attempts(null).read))).toEqual(new Set(['PM_PROJECTS_VIEW_REQUIRED']));
            expect(await prisma.auditLog.count({ where: { tenantId: A, userId: users.viewer, action: 'AUTHZ_DENIED' } })).toBe(16);
            for (const role of ['OWNER', 'ADMIN']) {
                expect(await run(attempts(role).write)).toEqual(['done', 'done', 'done', 'done', '404: Holiday not found', '404: Holiday not found', 'done']);
            }
            // The workspace's calendar as the later tests read it.
            await setWorkspaceWorkingCalendar(owner, { timeZone: 'Europe/Sofia', workingWeekdays: MON_FRI });
        });

        it('a workspace that does not hold PM is a 404', async () => {
            const refused = { status: 404, details: { reason: 'MODULE_NOT_GRANTED' } };
            await expect(getWorkingCalendars(as('owner', 'OWNER', C))).rejects.toMatchObject(refused);
            await expect(setWorkspaceWorkingCalendar(as('owner', 'OWNER', C), { timeZone: 'UTC', workingWeekdays: MON_FRI })).rejects.toMatchObject(refused);
        });
    });

    describe('what the migration declares', () => {
        it('both tables are in `pm`, forced, with the canonical policies and the RESTRICTIVE module policy; app_user holds every grant', async () => {
            for (const table of ['WorkingCalendar', 'WorkingCalendarHoliday']) {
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
            }
        });

        it('one workspace calendar, one per team, a weekday set and the lengths, whatever wrote the row', async () => {
            const ws = (await prisma.workingCalendar.findFirst({ where: { tenantId: A, teamId: null } }))!;
            const base = { tenantId: A, name: 'X', timeZone: 'UTC' };
            await expect(prisma.workingCalendar.create({ data: { ...base, teamId: null, workingWeekdays: MON_FRI } })).rejects.toThrow(/tenantId/);
            const own = await prisma.workingCalendar.create({ data: { ...base, teamId: sofiaId, workingWeekdays: MON_FRI } });
            await expect(prisma.workingCalendar.create({ data: { ...base, teamId: sofiaId, workingWeekdays: MON_FRI } })).rejects.toThrow(/teamId/);
            await prisma.workingCalendar.delete({ where: { id: own.id } });
            for (const bad of [[], [0], [8], [2, 1], [1, 1]]) {
                await expect(prisma.workingCalendar.update({ where: { id: ws.id }, data: { workingWeekdays: bad } })).rejects.toThrow(/WorkingCalendar_working_weekdays/);
            }
            await expect(prisma.workingCalendar.update({ where: { id: ws.id }, data: { name: 'x'.repeat(81) } })).rejects.toThrow(/WorkingCalendar_name_length/);
            await expect(prisma.workingCalendar.update({ where: { id: ws.id }, data: { timeZone: '' } })).rejects.toThrow(/WorkingCalendar_time_zone_length/);
            await expect(prisma.workingCalendar.update({ where: { id: ws.id }, data: { version: 0 } })).rejects.toThrow(/WorkingCalendar_version_positive/);
            await expect(prisma.workingCalendarHoliday.create({ data: { tenantId: A, calendarId: ws.id, day: new Date('2027-01-01T00:00:00Z'), name: 'Dup' } })).rejects.toThrow(/Unique constraint/);
            await expect(prisma.workingCalendarHoliday.create({ data: { tenantId: A, calendarId: ws.id, day: new Date('2040-01-01T00:00:00Z'), name: '' } })).rejects.toThrow(/WorkingCalendarHoliday_name_length/);
            // A holiday or a calendar cannot name another workspace's parent.
            await expect(prisma.workingCalendarHoliday.create({ data: { tenantId: B, calendarId: ws.id, day: new Date('2040-01-01T00:00:00Z'), name: 'X' } })).rejects.toThrow(/Foreign key/);
            await expect(prisma.workingCalendar.create({ data: { ...base, tenantId: B, teamId: sofiaId, workingWeekdays: MON_FRI } })).rejects.toThrow(/Foreign key/);
        });
    });

    describe('isolation', () => {
        const snapshotA = async () => ({
            calendars: await prisma.workingCalendar.findMany({ where: { tenantId: A }, orderBy: { id: 'asc' } }),
            holidays: await prisma.workingCalendarHoliday.findMany({ where: { tenantId: A }, orderBy: { id: 'asc' } }),
        });

        it("another workspace reads none of A's rows, and a context without PM none of its own", async () => {
            expect((await snapshotA()).holidays.length).toBeGreaterThan(0);
            const count = (table: string, key: string, tenantId: string, held: GrantedModuleId[]) =>
                runInTenantContext(as(key, 'OWNER', tenantId, 'OWNER', held), async (db) => {
                    const rows = await db.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "pm"."${table}" WHERE "tenantId" = $1`, A);
                    return Number(rows[0]!.n);
                });
            for (const table of ['WorkingCalendar', 'WorkingCalendarHoliday']) {
                expect(await count(table, 'ownerB', B, ['PM'])).toBe(0);
                expect(await count(table, 'owner', A, [])).toBe(0);
                expect(await count(table, 'owner', A, ['PM'])).toBeGreaterThan(0);
            }
            const ownerB = as('ownerB', 'OWNER', B);
            expect((await getWorkingCalendars(ownerB)).teams).toEqual([]);
            expect(await reason(getTeamWorkingCalendar(ownerB, sofiaId))).toBe('404: Team not found');
        });

        it("another workspace changes or removes none of A's rows and creates none in A", async () => {
            const ownerB = as('ownerB', 'OWNER', B);
            const before = await snapshotA();
            const [ws] = before.calendars;
            expect((await runInTenantContext(ownerB, (db) => db.workingCalendar.updateMany({ where: { tenantId: A }, data: { name: 'Hijacked' } }))).count).toBe(0);
            expect((await runInTenantContext(ownerB, (db) => db.workingCalendarHoliday.deleteMany({ where: { tenantId: A } }))).count).toBe(0);
            expect((await runInTenantContext(ownerB, (db) => db.workingCalendar.deleteMany({ where: { tenantId: A } }))).count).toBe(0);
            await expect(
                runInTenantContext(ownerB, (db) => db.workingCalendar.create({ data: { tenantId: A, teamId: sofiaId, name: 'Planted', timeZone: 'UTC', workingWeekdays: MON_FRI } })),
            ).rejects.toThrow(/row-level security/);
            await expect(
                runInTenantContext(ownerB, (db) => db.workingCalendarHoliday.create({ data: { tenantId: A, calendarId: ws!.id, day: new Date('2030-01-01T00:00:00Z'), name: 'Planted' } })),
            ).rejects.toThrow(/row-level security/);
            expect(await reason(removeWorkspaceHoliday(ownerB, before.holidays[0]!.id))).toBe('404: Holiday not found');
            expect(await snapshotA()).toEqual(before);
        });
    });
});
