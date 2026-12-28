/**
 * The calendar read-back in the PM module (Islestone module A18b), against a
 * real database as `app_user`, with Google and Microsoft faked at the fetch
 * (`tests/helpers/pm-calendar-fake-provider.ts`; `safeFetch`, which follows
 * Graph's page links, routed to the same fake) and the job queue captured:
 *
 *   - a moved day applied as the member while Islestone's date is unchanged:
 *     the versioned edit, `WORK_ITEM_UPDATED` naming `dueDate` with
 *     `via: 'calendar'` and the provider, the event rewritten in Islestone's
 *     shape, Islestone's own write never read back;
 *   - date-only edges: a timed event late in the evening in UTC-10 (Google)
 *     and early in the morning in UTC+14 (Graph, a Windows zone name);
 *   - every refusal put back and told once per event and day, in the bell
 *     alone: stale (Islestone moved first), a hidden field, start after due, a
 *     closed item, an archived project, a milestone; other edits (a title) not read;
 *   - a Viewer's feed: nothing read back, no bell, the event put back;
 *   - deleted events: the item untouched, not pushed again until its due date
 *     changes or "Resync"; Graph's absent event looked up by id; the whole
 *     calendar "Inflect" deleted, its rows dropped, made again;
 *   - Google's expired sync token (410) resets to a full listing; Graph's
 *     pages followed through safeFetch, and a page link on another origin
 *     refused before any request.
 *
 * Islestone's `tests/integration/calendar-read-back.test.ts` (sub-phase 3.3c;
 * its ADR 0011 and owner decisions 225, 227, 230, 231, 232 and 235), same licensor.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';

const mockSession = jest.fn();
jest.mock('@/lib/auth', () => ({ __esModule: true, ...jest.requireActual('@/lib/auth'), getSessionOrThrow: (...a: unknown[]) => mockSession(...a) }));
const mockQueued: Array<{ name: string; data: Record<string, string> }> = [];
jest.mock('@/app-layer/jobs/queue', () => ({
    enqueue: async (name: string, data: Record<string, string>) => {
        mockQueued.push({ name, data });
        return { id: `job-${mockQueued.length}` };
    },
}));
// Graph's page links go through safeFetch (the DNS answer pinned): here to the same fake as every other call.
const mockSafeFetch = jest.fn((url: string, init?: RequestInit) => global.fetch(url, init));
jest.mock('@/app-layer/automation/webhook-safety', () => ({
    ...jest.requireActual('@/app-layer/automation/webhook-safety'),
    safeFetch: (url: string, init?: RequestInit) => mockSafeFetch(url, init),
}));

import { calendarClientEventId } from '@/app-layer/domain/pm/calendar-sync';
import type { RequestContext } from '@/app-layer/types';
import { connectCalendar } from '@/app-layer/usecases/calendar-connection-session';
import { actOnCalendarConnection, getMyCalendarSync, pmCalendarFeed } from '@/app-layer/usecases/pm/calendar-connection';
import { readBackRefusalOf } from '@/app-layer/usecases/pm/calendar-read-back';
import { runCalendarSync } from '@/app-layer/usecases/pm/calendar-sync-run';
import { setCalendarSyncEnabled } from '@/app-layer/usecases/pm/calendar-sync-settings';
import { setTypeField } from '@/app-layer/usecases/pm/field-set';
import { createMilestone } from '@/app-layer/usecases/pm/milestone';
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem, setWorkItemState, updateWorkItem } from '@/app-layer/usecases/pm/work-item';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { recordAdminConsent } from '@/app-layer/usecases/tenant-calendar-consent';
import { verifyAuditChain } from '@/lib/audit';
import { forbidden } from '@/lib/errors/types';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { FakeCalendarProvider } from '../helpers/pm-calendar-fake-provider';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const T = `pm-calrb-${SUITE}`;
const APP = 'http://localhost:3000';
const DIRECTORY = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const DAY = 86_400_000;
const day = (offset: number) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);
const nextDayOf = (d: string) => new Date(new Date(`${d}T00:00:00Z`).getTime() + DAY).toISOString().slice(0, 10);

const ENV = ['MODULE_PREVIEW_PM_TENANTS', 'PM_CALENDAR_SYNC', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'MICROSOFT_CLIENT_ID', 'MICROSOFT_CLIENT_SECRET', 'NEXTAUTH_URL', 'AUTH_URL', 'APP_URL', 'RATE_LIMIT_ENABLED'] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

type Who = 'OWNER' | 'MEG' | 'VIC' | 'OTTO';
const PEOPLE: Readonly<Record<Who, { pm: string; role: Role }>> = {
    OWNER: { pm: 'OWNER', role: 'OWNER' },
    MEG: { pm: 'MEMBER', role: 'EDITOR' },
    VIC: { pm: 'VIEWER', role: 'READER' },
    OTTO: { pm: 'MEMBER', role: 'EDITOR' },
};

describeFn("the PM module's calendar read-back, end to end against a fake provider", () => {
    const fake = new FakeCalendarProvider();
    const users: Record<string, string> = {};
    const ids: Record<string, string> = {};

    const ctxOf = (who: Who): RequestContext => {
        const moduleRoles = { PM: PEOPLE[who].pm };
        return makeRequestContext(PEOPLE[who].role, {
            tenantId: T,
            tenantSlug: T,
            userId: users[who],
            heldModules: ['PM'],
            moduleRoles,
            appPermissions: withModuleRoles(getPermissionsForRole(PEOPLE[who].role), moduleRoles as never),
            requestId: `${SUITE}-${randomUUID()}`,
        });
    };

    const item = async (title: string, who: Who, extra: Record<string, unknown>, project = 'project') =>
        (await createWorkItem(ctxOf('OWNER'), { projectId: ids[project]!, typeId: ids.type!, title, assigneeId: users[who], ...extra } as never)).id;
    const eventOf = (connectionId: string, sourceId: string, kind: 'WORK_ITEM' | 'MILESTONE' = 'WORK_ITEM') =>
        fake.eventByClientId(calendarClientEventId({ tenantId: T, connectionId, kind, sourceId }))!;
    const itemOf = (id: string) => prisma.workItem.findUniqueOrThrow({ where: { id }, include: { project: true } });
    const dueOf = async (id: string) => (await itemOf(id)).dueDate?.toISOString().slice(0, 10) ?? null;
    const rowOf = (connectionId: string, workItemId: string) => prisma.calendarSyncedEvent.findFirstOrThrow({ where: { connectionId, workItemId } });
    const run = (connectionId: string) => runCalendarSync({ tenantId: T, connectionId });
    const bells = (who: Who) => prisma.notification.findMany({ where: { tenantId: T, userId: users[who], type: 'PM_CALENDAR_CHANGE_NOT_APPLIED' }, orderBy: { createdAt: 'asc' } });
    const edits = (id: string) => prisma.auditLog.findMany({ where: { tenantId: T, entityId: id, action: 'WORK_ITEM_UPDATED' }, orderBy: { createdAt: 'desc' } });
    /** A person drags an all-day event to `to`. */
    const moveTo = (connectionId: string, sourceId: string, to: string, kind: 'WORK_ITEM' | 'MILESTONE' = 'WORK_ITEM') =>
        fake.personMove(eventOf(connectionId, sourceId, kind).id, { allDayEnd: nextDayOf(to) });

    async function connect(who: Who, provider: 'GOOGLE' | 'MICROSOFT') {
        const token = { accessToken: `at-${who}`, refreshToken: `rt-${who}`, expiresAt: Math.floor(Date.now() / 1000) + 3600 };
        const platform = provider === 'GOOGLE' ? ('google-calendar' as const) : ('outlook-calendar' as const);
        const { connectionId } = await connectCalendar(ctxOf(who), { provider: platform, token, scopesGranted: [], feed: 'module' });
        await pmCalendarFeed.turnOn(ctxOf(who), platform, connectionId);
        const connection = await prisma.calendarConnection.findUniqueOrThrow({ where: { tenantId_userId_provider: { tenantId: T, userId: users[who]!, provider } } });
        expect((await run(connection.id)).outcome).toBe('pushed');
        return connection.id;
    }

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = T;
        process.env.PM_CALENDAR_SYNC = '1';
        process.env.GOOGLE_CLIENT_ID = 'test-google-client';
        process.env.GOOGLE_CLIENT_SECRET = 'test-google-secret'; // pragma: allowlist secret
        process.env.MICROSOFT_CLIENT_ID = 'test-microsoft-client';
        process.env.MICROSOFT_CLIENT_SECRET = 'test-microsoft-secret'; // pragma: allowlist secret
        for (const k of ['NEXTAUTH_URL', 'AUTH_URL', 'APP_URL'] as const) process.env[k] = APP;
        process.env.RATE_LIMIT_ENABLED = '0';
        fake.install();

        const org = await prisma.organization.create({ data: { name: T, slug: T, modulePolicy: 'EXPLICIT' } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: org.id, module: 'PM' } });
        await prisma.tenant.create({ data: { id: T, name: T, slug: T, organizationId: org.id } });
        for (const who of Object.keys(PEOPLE) as Who[]) {
            const email = `pm-calrb-${who.toLowerCase()}-${SUITE}@example.com`;
            users[who] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: who } })).id;
            await prisma.tenantMembership.create({ data: { tenantId: T, userId: users[who]!, role: PEOPLE[who].role } });
            await prisma.tenantModuleRole.create({ data: { tenantId: T, userId: users[who]!, module: 'PM', role: PEOPLE[who].pm as never } });
        }
        const owner = ctxOf('OWNER');
        const team = await createTeam(owner, { name: 'Read back' });
        ids.done = (await prisma.workflowState.findFirstOrThrow({ where: { teamId: team.id, category: 'DONE' } })).id;
        ids.project = (await createProject(owner, { teamId: team.id, name: 'Read back', keyPrefix: 'RB' })).id;
        ids.other = (await createProject(owner, { teamId: team.id, name: 'To archive', keyPrefix: 'RBA' })).id;
        const types = await listWorkItemTypes(owner);
        ids.type = types[0]!.id;
        ids.hiddenType = types[1]!.id;
        await setCalendarSyncEnabled(owner, { syncEnabled: true });
        await recordAdminConsent(owner, { provider: 'outlook-calendar', externalTenantId: DIRECTORY });

        // Meg's items (Google).
        ids.applied = await item('Applied', 'MEG', { dueDate: day(5) });
        ids.timed = await item('Timed', 'MEG', { dueDate: day(10) });
        ids.stale = await item('Stale', 'MEG', { dueDate: day(15) });
        ids.hidden = await item('Hidden', 'MEG', { dueDate: day(20), typeId: ids.hiddenType });
        ids.startAfter = await item('Start after', 'MEG', { startDate: day(21), dueDate: day(22) });
        ids.closed = await item('Closed', 'MEG', { dueDate: day(23) });
        ids.archived = await item('Archived', 'MEG', { dueDate: day(24) }, 'other');
        ids.deleted = await item('Deleted', 'MEG', { dueDate: day(25) });
        ids.retitled = await item('Retitled', 'MEG', { dueDate: day(26) });
        ids.milestone = (await createMilestone(owner, ids.project, { name: 'Launch', dueDate: day(12) })).id;
        // Vic's (a Viewer: a read-only feed), and Otto's (Microsoft).
        ids.vic = await item("Vic's", 'VIC', { dueDate: day(6) });
        ids.otto1 = await item('Otto one', 'OTTO', { dueDate: day(9) });
        ids.otto2 = await item('Otto two', 'OTTO', { dueDate: day(13) });
        ids.otto3 = await item('Otto three', 'OTTO', { dueDate: day(14) });

        ids.meg = await connect('MEG', 'GOOGLE');
        ids.vicConnection = await connect('VIC', 'GOOGLE');
        ids.otto = await connect('OTTO', 'MICROSOFT');
        // The rule comes after the item was made with its date (existing items are never rewritten).
        await setTypeField(owner, ids.hiddenType, { field: 'dueDate', requirement: 'HIDDEN' });
    });

    afterAll(async () => {
        fake.uninstall();
        for (const k of ENV) {
            if (saved[k] === undefined) delete process.env[k];
            else process.env[k] = saved[k];
        }
        await deleteAuditRowsForTenants(prisma, [T]);
        await prisma.tenant.updateMany({ where: { id: T }, data: { deletedAt: new Date() } });
        await prisma.tenantModuleRole.deleteMany({ where: { tenantId: T } });
        await prisma.notification.deleteMany({ where: { tenantId: T } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: T } });
        await prisma.tenantCalendarConsent.deleteMany({ where: { tenantId: T } });
        await prisma.workItem.deleteMany({ where: { tenantId: T } });
        await prisma.userCalendarConnection.deleteMany({ where: { tenantId: T } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: T } });
        await prisma.tenant.deleteMany({ where: { id: T } });
        await prisma.organization.deleteMany({ where: { slug: T } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    describe('Google', () => {
        it('a moved day is applied as the member, audited with via and the provider, and the event rewritten; its own write is never read back', async () => {
            const { version } = await itemOf(ids.applied!);
            moveTo(ids.meg!, ids.applied!, day(7));
            const r = await run(ids.meg!);
            expect(r.readBack).toMatchObject({ outcome: 'read', counts: { applied: 1, refused: 0, stale: 0 } });
            expect(await dueOf(ids.applied!)).toBe(day(7));
            expect((await itemOf(ids.applied!)).version).toBe(version + 1);
            const [audit] = await edits(ids.applied!);
            expect(audit!.userId).toBe(users.MEG);
            expect(audit!.detailsJson).toMatchObject({ category: 'entity_lifecycle', changedFields: ['dueDate'], via: 'calendar', provider: 'GOOGLE' });
            // The push rewrote the event in Islestone's shape on the new day.
            const ev = eventOf(ids.meg!, ids.applied!);
            expect(ev.body).toMatchObject({ start: { date: day(7) }, end: { date: day(8) } });
            expect((await rowOf(ids.meg!, ids.applied!)).pushedDueDate.toISOString().slice(0, 10)).toBe(day(7));
            expect(await bells('MEG')).toHaveLength(0);

            // The next run: Islestone's own write (the stored version) is not a change; nothing is written.
            const mark = fake.requests.length;
            const again = await run(ids.meg!);
            expect(again.outcome).toBe('nothing');
            expect(fake.requests.slice(mark).every((x) => x.method === 'GET')).toBe(true);
            expect((await itemOf(ids.applied!)).version).toBe(version + 1);
        });

        it("a timed event late in the evening in UTC−10 means that evening's day, in the event's own zone", async () => {
            const target = day(12);
            fake.personMove(eventOf(ids.meg!, ids.timed!).id, { endUtc: `${nextDayOf(target)}T08:30:00Z`, endLocal: `${target}T22:30:00-10:00`, zone: 'Pacific/Honolulu' });
            await run(ids.meg!);
            expect(await dueOf(ids.timed!)).toBe(target);
        });

        it('stale: Islestone moved first, so its date wins; reverted, notified once per event and day', async () => {
            await updateWorkItem(ctxOf('OWNER'), ids.stale!, { dueDate: day(16) });
            moveTo(ids.meg!, ids.stale!, day(17));
            const r = await run(ids.meg!);
            expect(r.readBack).toMatchObject({ counts: { stale: 1, applied: 0 } });
            expect(await dueOf(ids.stale!)).toBe(day(16));
            expect(eventOf(ids.meg!, ids.stale!).body).toMatchObject({ start: { date: day(16) } });
            const { number } = await itemOf(ids.stale!);
            let n = await bells('MEG');
            expect(n).toHaveLength(1);
            expect(n[0]!.message).toBe(`Your calendar change to RB-${number} was not applied: the due date changed in Islestone.`);
            expect(n[0]).toMatchObject({ title: 'Calendar change not applied', linkUrl: `/t/${T}/pm/work-items/RB-${number}`, sourceModule: 'PM' });
            // Moved to the same day again: refused again, but no second notification.
            moveTo(ids.meg!, ids.stale!, day(17));
            await run(ids.meg!);
            n = await bells('MEG');
            expect(n).toHaveLength(1);
        });

        it('refused, reverted and notified: a hidden field, start after due, a closed item, an archived project', async () => {
            await setWorkItemState(ctxOf('OWNER'), ids.closed!, { stateId: ids.done! });
            await setProjectArchived(ctxOf('OWNER'), ids.other!, true);
            const before = (await bells('MEG')).length;
            moveTo(ids.meg!, ids.hidden!, day(19));
            moveTo(ids.meg!, ids.startAfter!, day(20));
            const closedEvent = eventOf(ids.meg!, ids.closed!);
            const archivedEvent = eventOf(ids.meg!, ids.archived!);
            moveTo(ids.meg!, ids.closed!, day(27));
            moveTo(ids.meg!, ids.archived!, day(28));
            const r = await run(ids.meg!);
            expect(r.readBack).toMatchObject({ counts: { refused: 4, applied: 0 } });
            expect(await dueOf(ids.hidden!)).toBe(day(20));
            expect(await dueOf(ids.startAfter!)).toBe(day(22));
            expect(await dueOf(ids.closed!)).toBe(day(23));
            expect(await dueOf(ids.archived!)).toBe(day(24));
            const bodies = (await bells('MEG')).slice(before).map((x) => x.message.replace(/RBA?-\d+/, 'KEY'));
            expect(bodies.sort()).toEqual(
                [
                    "Your calendar change to KEY was not applied: this item's type does not show a due date.",
                    'Your calendar change to KEY was not applied: the new due date is before its start date.',
                    'Your calendar change to KEY was not applied: the item is closed.',
                    'Your calendar change to KEY was not applied: its project is archived.',
                ].sort(),
            );
            // Reverted: the hidden and start-after events are back on Islestone's day; the closed
            // and archived items left the calendar (the push deletes what is no longer wanted).
            expect(eventOf(ids.meg!, ids.hidden!).body).toMatchObject({ start: { date: day(20) } });
            expect(eventOf(ids.meg!, ids.startAfter!).body).toMatchObject({ start: { date: day(22) } });
            expect(fake.events.get(closedEvent.id)?.cancelled).toBe(true);
            expect(fake.events.get(archivedEvent.id)?.cancelled).toBe(true);
            // Nobody but Islestone's own refusals wrote the items.
            expect(await prisma.auditLog.count({ where: { tenantId: T, action: 'WORK_ITEM_UPDATED', entityId: { in: [ids.hidden!, ids.startAfter!, ids.closed!, ids.archived!] }, userId: users.MEG } })).toBe(0);
        });

        it('a moved milestone event is reverted and notified, the milestone untouched (decision 227)', async () => {
            moveTo(ids.meg!, ids.milestone!, day(14), 'MILESTONE');
            const r = await run(ids.meg!);
            expect(r.readBack).toMatchObject({ counts: { milestoneReverted: 1 } });
            const m = await prisma.milestone.findUniqueOrThrow({ where: { id: ids.milestone! } });
            expect(m.dueDate?.toISOString().slice(0, 10)).toBe(day(12));
            expect(eventOf(ids.meg!, ids.milestone!, 'MILESTONE').body).toMatchObject({ start: { date: day(12) } });
            const last = (await bells('MEG')).at(-1)!;
            expect(last.message).toBe('Milestones cannot be moved from your calendar: Launch.');
            expect(last.linkUrl).toBe(`/t/${T}/pm/projects/RB/milestones/${ids.milestone}`);
        });

        it('a milestone of a project that was closed to the member meanwhile leaves the calendar, and no bell says what it is called now (8.4b)', async () => {
            const closed = (await createProject(ctxOf('OWNER'), { teamId: (await prisma.project.findUniqueOrThrow({ where: { id: ids.project! } })).teamId!, name: 'Tender', keyPrefix: 'RBT' })).id;
            const its = (await createMilestone(ctxOf('OWNER'), closed, { name: 'Handover', dueDate: day(16) })).id;
            await createWorkItem(ctxOf('OWNER'), { projectId: closed, typeId: ids.type!, title: 'Crane', assigneeId: users.MEG } as never);
            await run(ids.meg!);
            const [event, before] = [eventOf(ids.meg!, its, 'MILESTONE'), (await bells('MEG')).length];
            await prisma.project.update({ where: { id: closed }, data: { isPrivate: true } });
            await prisma.milestone.update({ where: { id: its }, data: { name: 'Outbid them' } });
            moveTo(ids.meg!, its, day(18), 'MILESTONE');
            await run(ids.meg!);
            expect((await bells('MEG')).slice(before).map((b) => b.message)).toEqual([]);
            expect(fake.events.get(event.id)?.cancelled).toBe(true);
        });

        it('another edit (a title) is not read: the item is untouched and nobody is notified', async () => {
            const before = (await bells('MEG')).length;
            fake.personRetitle(eventOf(ids.meg!, ids.retitled!).id, 'Renamed in my phone');
            const r = await run(ids.meg!);
            expect(r.readBack).toMatchObject({ counts: { applied: 0, refused: 0, stale: 0 } });
            expect((await itemOf(ids.retitled!)).title).toBe('Retitled');
            expect(await bells('MEG')).toHaveLength(before);
        });

        it('a deleted event: the item untouched and not pushed again until its due date changes; then "Resync" puts it back', async () => {
            const first = eventOf(ids.meg!, ids.deleted!);
            fake.personDelete(first.id);
            await run(ids.meg!);
            expect(await dueOf(ids.deleted!)).toBe(day(25));
            expect((await rowOf(ids.meg!, ids.deleted!)).state).toBe('REMOVED_IN_CALENDAR');
            await run(ids.meg!);
            expect(fake.events.get(first.id)!.cancelled).toBe(true);

            // Its due date changes in Islestone: it comes back (Google's reserved id restored, never doubled).
            await updateWorkItem(ctxOf('OWNER'), ids.deleted!, { dueDate: day(29) });
            await run(ids.meg!);
            expect(fake.events.get(first.id)).toMatchObject({ cancelled: false });
            expect([...fake.events.values()].filter((e) => e.clientId === first.clientId)).toHaveLength(1);

            // Deleted again, then "Resync my calendar" through its route.
            fake.personDelete(first.id);
            await run(ids.meg!);
            mockSession.mockResolvedValue({ userId: users.MEG, tenantId: T, email: '', role: 'READER', membershipTenantIds: [T], mfaPendingTenantIds: [] });
            const { POST } = await import('@/app/api/t/[tenantSlug]/pm/calendar-sync/connections/route');
            const res = await POST(
                new NextRequest(`${APP}/api/t/${T}/pm/calendar-sync/connections?provider=google`, { method: 'POST', body: JSON.stringify({ action: 'resync' }), headers: { 'content-type': 'application/json' } }),
                { params: Promise.resolve({ tenantSlug: T }) },
            );
            expect(res.status).toBe(200);
            expect(await res.json()).toMatchObject({ state: 'CONNECTED', resynced: 1 });
            expect(await prisma.auditLog.count({ where: { tenantId: T, action: 'CALENDAR_RESYNCED', userId: users.MEG } })).toBe(1);
            expect(mockQueued.some((j) => j.name === 'pm-calendar-sync-connection' && j.data.connectionId === ids.meg)).toBe(true);
            await run(ids.meg!);
            expect(fake.events.get(first.id)).toMatchObject({ cancelled: false });
            // A resync of a calendar that is not deleted asks nothing to recreate.
            await expect(actOnCalendarConnection(ctxOf('MEG'), 'GOOGLE', 'recreate')).rejects.toMatchObject({ status: 409, details: { reason: 'CALENDAR_CONNECTION_STATE' } });
        });

        it("Google's expired sync token (410) resets to a full listing, and a change is still read", async () => {
            const stored = (await prisma.calendarConnection.findUniqueOrThrow({ where: { id: ids.meg! } })).syncCursor;
            expect(stored).toMatch(/^st-\d+$/);
            fake.syncTokensValidFrom = 1_000_000;
            moveTo(ids.meg!, ids.timed!, day(11));
            const mark = fake.requests.length;
            await run(ids.meg!);
            const lists = fake.requests.slice(mark).filter((x) => x.method === 'GET' && x.url.includes('/events?'));
            expect(lists.some((x) => x.url.includes('syncToken='))).toBe(true);
            expect(lists.some((x) => !x.url.includes('syncToken=') && !x.url.includes('privateExtendedProperty'))).toBe(true);
            expect(await dueOf(ids.timed!)).toBe(day(11));
            fake.syncTokensValidFrom = 0;
        });

        it("a Viewer's read-only feed: nothing read back, nobody notified, the event put back (decision 235)", async () => {
            moveTo(ids.vicConnection!, ids.vic!, day(8));
            const r = await run(ids.vicConnection!);
            expect(r.readBack).toMatchObject({ outcome: 'read', counts: { applied: 0, refused: 0, reverted: 1 } });
            expect(await dueOf(ids.vic!)).toBe(day(6));
            expect(await bells('VIC')).toHaveLength(0);
            expect(await prisma.auditLog.count({ where: { tenantId: T, action: 'WORK_ITEM_UPDATED', userId: users.VIC } })).toBe(0);
            expect(eventOf(ids.vicConnection!, ids.vic!).body).toMatchObject({ start: { date: day(6) } });
        });

        it('the whole calendar "Inflect" deleted: said so, its rows dropped, nothing pushed; "Recreate" makes a new one', async () => {
            const account = () => prisma.userCalendarConnection.findUniqueOrThrow({ where: { tenantId_userId_provider: { tenantId: T, userId: users.MEG!, provider: 'google-calendar' } } });
            const before = await account();
            fake.personDeleteCalendar(before.externalCalendarId!);
            expect((await run(ids.meg!)).outcome).toBe('calendar_removed');
            expect((await getMyCalendarSync(ctxOf('MEG'))).connections).toMatchObject([{ state: 'CALENDAR_REMOVED' }]);
            expect(await prisma.calendarConnection.findUniqueOrThrow({ where: { id: ids.meg! } })).toMatchObject({ externalCalendarId: null, syncCursor: null });
            const removed = await account();
            expect(removed).toMatchObject({ externalCalendarId: null, calendarRemovedAt: expect.any(Date), revokedAt: null });
            expect(removed.tokenEncrypted).not.toBe('');
            expect(await prisma.calendarSyncedEvent.count({ where: { connectionId: ids.meg! } })).toBe(0);
            expect(await prisma.auditLog.count({ where: { tenantId: T, action: 'CALENDAR_REMOVED_AT_PROVIDER', userId: `sys_${T}` } })).toBe(1);
            const mark = fake.requests.length;
            expect((await run(ids.meg!)).outcome).toBe('nothing');
            expect(fake.requests.length).toBe(mark);

            await actOnCalendarConnection(ctxOf('MEG'), 'GOOGLE', 'recreate');
            expect(await prisma.auditLog.count({ where: { tenantId: T, action: 'CALENDAR_CONNECTION_CHANGED', userId: users.MEG } })).toBe(1);
            expect((await run(ids.meg!)).outcome).toBe('pushed');
            expect((await getMyCalendarSync(ctxOf('MEG'))).connections).toMatchObject([{ state: 'CONNECTED' }]);
            const back = await account();
            expect(back.externalCalendarId).not.toBe(before.externalCalendarId);
            expect(fake.calendars.get(back.externalCalendarId!)).toEqual({ provider: 'GOOGLE', name: 'Inflect' });
            expect(fake.liveEvents('GOOGLE').filter((e) => e.calendarId === back.externalCalendarId).length).toBeGreaterThan(3);
        });
    });

    describe('Microsoft', () => {
        it('a timed event early in the morning in UTC+14 (a Windows zone name) means that morning\'s day; Graph\'s pages followed through safeFetch', async () => {
            fake.graphPageSize = 2;
            mockSafeFetch.mockClear();
            const target = day(12);
            const prior = new Date(new Date(`${target}T00:00:00Z`).getTime() - DAY).toISOString().slice(0, 10);
            // 11:00 UTC the day before is 01:00 on the target day on Kiritimati.
            fake.personMove(eventOf(ids.otto!, ids.otto1!).id, { endUtc: `${prior}T11:00:00Z`, zone: 'Line Islands Standard Time' });
            const r = await run(ids.otto!);
            expect(r.readBack).toMatchObject({ counts: { applied: 1 } });
            expect(await dueOf(ids.otto1!)).toBe(target);
            const [audit] = await edits(ids.otto1!);
            expect(audit!.detailsJson).toMatchObject({ via: 'calendar', provider: 'MICROSOFT' });
            expect(mockSafeFetch.mock.calls.length).toBeGreaterThan(0);
            expect(mockSafeFetch.mock.calls.every(([url]) => url.startsWith('https://graph.microsoft.com/v1.0/me/calendars/'))).toBe(true);
            // Its own write is never read back.
            const mark = fake.requests.length;
            expect((await run(ids.otto!)).outcome).toBe('nothing');
            expect(fake.requests.slice(mark).every((x) => x.method === 'GET')).toBe(true);
        });

        it('an event deleted in Outlook is absent from the window, looked up by id and removed; an event moved out of the window is found by id', async () => {
            fake.personDelete(eventOf(ids.otto!, ids.otto2!).id);
            const far = day(500);
            fake.personMove(eventOf(ids.otto!, ids.otto3!).id, { allDayEnd: nextDayOf(far) });
            const r = await run(ids.otto!);
            expect(r.readBack).toMatchObject({ counts: { removed: 1, applied: 1 } });
            expect(await dueOf(ids.otto2!)).toBe(day(13));
            expect((await rowOf(ids.otto!, ids.otto2!)).state).toBe('REMOVED_IN_CALENDAR');
            expect(await dueOf(ids.otto3!)).toBe(far);
            expect(fake.requests.some((x) => x.method === 'GET' && /\/me\/events\/m-\d+/.test(x.url))).toBe(true);
        });

        it('a page link on another origin is refused before any request to it; nothing is pushed', async () => {
            fake.graphNextLinkOrigin = 'https://evil.example';
            fake.graphPageSize = 1;
            mockSafeFetch.mockClear();
            moveTo(ids.otto!, ids.otto1!, day(30));
            await expect(run(ids.otto!)).rejects.toThrow(/page link outside its own origin/);
            expect(mockSafeFetch).not.toHaveBeenCalled();
            expect(fake.requests.some((x) => new URL(x.url).origin === 'https://evil.example')).toBe(false);
            fake.graphNextLinkOrigin = 'https://graph.microsoft.com';
            fake.graphPageSize = 2;
        });
    });

    it('an edit refused by a key at write time maps to "you cannot edit this item"; a 404 to the item gone', () => {
        expect(readBackRefusalOf(forbidden('no'))).toBe('NO_EDIT');
        expect(readBackRefusalOf(new Error('boom'))).toBeNull();
    });

    it("the workspace's audit chain verifies", async () => {
        expect((await verifyAuditChain(T)).valid).toBe(true);
    });
});
