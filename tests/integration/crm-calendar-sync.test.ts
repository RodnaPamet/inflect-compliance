/**
 * P08.3a — CRM: A TEAM CALENDAR'S BUSY TIMES (Inflect Business), against the
 * real database with row-level security live, through the synthetic calendar.
 *
 * The rules this part carries: an event is kept once per calendar and
 * provider id at the provider's latest revision, so three copies of one
 * change are one event and a delayed copy of an older revision never brings
 * back what a later one cancelled; cancelling one occurrence keeps the
 * series; an expired cursor reads the calendar again from the start and,
 * once that read has every page, marks removed what the provider no longer
 * has; a revocation stops a synchronisation before it writes and removes the
 * busy times CRM kept; a calendar offers busy times only while FRESH, and
 * reading a stale one asks for a synchronisation once, until it has failed
 * five times in a row; a manager's request is applied once by the CRM job;
 * the database refuses an event that is not a calendar's, written removed,
 * moved back to an older revision or deleted while its calendar is live; and
 * another workspace, or one without CRM, sees and changes nothing.
 */
import { randomUUID } from 'crypto';
import { PrismaClient, Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import { runInTenantContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { syntheticChannelAdapter } from '@/lib/crm/channels/synthetic';
import type { ChannelCalendarEvent } from '@/lib/crm/channels/contract';
import {
    createCrmChannelConnection,
    revokeCrmChannelConnection,
    updateCrmChannelConnection,
} from '@/app-layer/usecases/crm/channel-connections';
import { CRM_CHANNEL_SYNC_RETRY_LIMIT, requestCrmChannelSync } from '@/app-layer/usecases/crm/channel-sync';
import { applyCrmChannelSync } from '@/app-layer/usecases/crm/channel-sync-job';
import {
    CRM_CALENDAR_FRESH_MS,
    calendarFreshness,
    readCalendarBusyInTx,
    readableCalendarEvent,
    syncCrmCalendar,
} from '@/app-layer/usecases/crm/calendar-sync';
import { dispatchModuleOutbox } from '@/app-layer/jobs/module-outbox-dispatch';
import { executorRegistry } from '@/app-layer/jobs/executor-registry';
import type { ModuleEventJobPayload } from '@/app-layer/automation/module-outbox';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

/** Digits only, so no fixture name can spell a word another suite matches on. */
const SUITE = randomUUID().replace(/[^0-9]/g, '').slice(0, 8).padEnd(8, '0');
const ORG_A = `cqcal-a-${SUITE}`;
const ORG_B = `cqcal-b-${SUITE}`;
const ORG_C = `cqcal-c-${SUITE}`;
/** CRM alone (EXPLICIT policy, CRM granted). */
const T1 = `cqcal-t1-${SUITE}`;
/** Flagged, but its organization holds no grant: CRM is off. */
const T2 = `cqcal-t2-${SUITE}`;
/** Another organization's workspace holding CRM. */
const T3 = `cqcal-t3-${SUITE}`;
const TENANTS = [T1, T2, T3];

const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
const orgId: Record<string, string> = {};
const user: Record<'owner' | 'manager' | 'seller' | 'owner2' | 'owner3', string> = {
    owner: '',
    manager: '',
    seller: '',
    owner2: '',
    owner3: '',
};

async function ctxOf(tenantId: string, userId: string): Promise<RequestContext> {
    const t = await resolveTenantContext({ tenantId }, userId);
    return makeRequestContext(t.role, {
        requestId: randomUUID(),
        userId,
        tenantId: t.tenant.id,
        tenantSlug: t.tenant.slug,
        role: t.role,
        membershipRole: t.membership.role,
        permissions: t.permissions,
        appPermissions: t.appPermissions,
        heldModules: t.heldModules,
    });
}

let seq = 0;

interface Calendar {
    id: string;
}

async function connectCalendar(): Promise<Calendar> {
    const manager = await ctxOf(T1, user.manager);
    const created = await createCrmChannelConnection(manager, {
        kind: 'CALENDAR',
        provider: 'SYNTHETIC',
        connectionLabel: `Календар ${SUITE} ${++seq}`,
        channelAddress: `team${seq}@sales-${SUITE}.example.test`,
    });
    return { id: created.id };
}

const places = new Map<string, number>();

type Change = Partial<ChannelCalendarEvent> & { id: string; version?: number };

/** Put changes in the synthetic calendar, in order. */
async function change(cal: Calendar, changes: Change[]): Promise<void> {
    for (const c of changes) {
        const place = (places.get(cal.id) ?? 0) + 1;
        places.set(cal.id, place);
        await prisma.crmChannelFixtureEvent.create({
            data: {
                tenantId: T1,
                connectionId: cal.id,
                seq: place,
                providerEventId: c.id,
                providerVersion: c.version ?? 1,
                status: c.status ?? 'BUSY',
                startsAt: c.startsAt ?? new Date('2027-02-01T08:00:00Z'),
                endsAt: c.endsAt ?? new Date('2027-02-01T09:00:00Z'),
                timeZone: c.recurrence ? (c.timeZone ?? 'Europe/Sofia') : null,
                recurrenceFrequency: c.recurrence?.frequency ?? null,
                recurrenceInterval: c.recurrence?.interval ?? null,
                recurrenceCount: c.recurrence?.count ?? null,
                recurrenceUntil: c.recurrence?.until ?? null,
                seriesEventId: c.seriesEventId ?? null,
                originalStartsAt: c.originalStartsAt ?? null,
            },
        });
    }
}

async function sync(cal: Calendar) {
    return syncCrmCalendar(await ctxOf(T1, user.manager), cal.id);
}

const FEBRUARY = { from: new Date('2027-02-01T00:00:00Z'), to: new Date('2027-03-01T00:00:00Z') };

async function busy(cal: Calendar, options: { refreshIfStale: boolean } = { refreshIfStale: false }, ctx?: RequestContext) {
    const as = ctx ?? (await ctxOf(T1, user.seller));
    return runInTenantContext(as, (db) => readCalendarBusyInTx(db, as, cal.id, FEBRUARY, options));
}

async function eventOf(cal: Calendar, providerEventId: string) {
    return prisma.crmCalendarEvent.findFirstOrThrow({ where: { tenantId: T1, connectionId: cal.id, providerEventId } });
}

async function waitingRequests(cal: Calendar): Promise<number> {
    return prisma.moduleOutboxEvent.count({ where: { tenantId: T1, entityId: cal.id, jobName: 'crm-channel-sync', consumedAt: null } });
}

/** Run raw SQL as the application role, inside one tenant, so the triggers and RLS both apply. */
async function asAppUser<T>(tenantId: string, fn: (tx: Parameters<Parameters<PrismaClient['$transaction']>[0]>[0]) => Promise<T>): Promise<T> {
    return prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL ROLE app_user`);
        await tx.$executeRawUnsafe(`SELECT set_config('app.tenant_id', $1, true)`, tenantId);
        await tx.$executeRawUnsafe(`SELECT set_config('app.held_modules', 'CRM', true)`);
        return fn(tx);
    });
}

afterEach(() => {
    jest.restoreAllMocks();
});

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    orgId[ORG_A] = (await prisma.organization.create({ data: { name: ORG_A, slug: ORG_A, modulePolicy: 'EXPLICIT' } })).id;
    orgId[ORG_B] = (await prisma.organization.create({ data: { name: ORG_B, slug: ORG_B } })).id;
    orgId[ORG_C] = (await prisma.organization.create({ data: { name: ORG_C, slug: ORG_C } })).id;
    await prisma.organizationModuleGrant.createMany({
        data: [
            { organizationId: orgId[ORG_A], module: 'CRM' },
            { organizationId: orgId[ORG_C], module: 'CRM' },
        ],
    });
    await prisma.tenant.create({ data: { id: T1, name: T1, slug: T1, organizationId: orgId[ORG_A] } });
    await prisma.tenant.create({ data: { id: T2, name: T2, slug: T2, organizationId: orgId[ORG_B] } });
    await prisma.tenant.create({ data: { id: T3, name: T3, slug: T3, organizationId: orgId[ORG_C] } });
    for (const k of Object.keys(user) as (keyof typeof user)[]) {
        const email = `cqcal-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CQCAL ${k}` } })).id;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: T1, userId: user.owner, role: Role.OWNER },
            { tenantId: T1, userId: user.manager, role: Role.ADMIN },
            { tenantId: T1, userId: user.seller, role: Role.EDITOR },
            { tenantId: T2, userId: user.owner2, role: Role.OWNER },
            { tenantId: T3, userId: user.owner3, role: Role.OWNER },
        ],
    });
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.moduleOutboxEvent.deleteMany(inTenants);
    await prisma.crmCalendarEvent.deleteMany(inTenants);
    await prisma.crmChannelFixtureEvent.deleteMany(inTenants);
    await prisma.crmChannelConnection.deleteMany(inTenants);
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.user.deleteMany({ where: { id: { in: TENANTS.map((t) => `sys_${t}`) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    const userIds = Object.values(user);
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});

describe('reading a calendar', () => {
    it('makes one event of three copies of one change, and never lets an older revision undo a later one', async () => {
        const cal = await connectCalendar();
        await change(cal, [{ id: 'evt-1' }, { id: 'evt-1' }, { id: 'evt-1' }]);
        expect(await sync(cal)).toMatchObject({ outcome: 'SYNCED', eventsRead: 3, eventsAdded: 1, eventsIgnored: 2 });
        expect(await prisma.crmCalendarEvent.count({ where: { tenantId: T1, connectionId: cal.id } })).toBe(1);
        expect((await busy(cal))?.intervals.map((i) => i.providerEventId)).toEqual(['evt-1']);

        // Cancelled at revision 2, then a delayed copy of revision 1 arrives.
        await change(cal, [{ id: 'evt-1', version: 2, status: 'CANCELLED' }, { id: 'evt-1', version: 1 }]);
        expect(await sync(cal)).toMatchObject({ outcome: 'SYNCED', eventsUpdated: 1, eventsIgnored: 1 });
        expect(await eventOf(cal, 'evt-1')).toMatchObject({ providerVersion: 2, status: 'CANCELLED', removedAt: null });
        expect((await busy(cal))?.intervals).toEqual([]);

        // A later revision books it again; reading the same pages again changes nothing.
        await change(cal, [{ id: 'evt-1', version: 3, startsAt: new Date('2027-02-02T08:00:00Z'), endsAt: new Date('2027-02-02T10:00:00Z') }]);
        expect(await sync(cal)).toMatchObject({ outcome: 'SYNCED', eventsUpdated: 1 });
        expect(await sync(cal)).toMatchObject({ outcome: 'SYNCED', eventsRead: 0, eventsUpdated: 0 });
        expect((await busy(cal))?.intervals.map((i) => i.startsAt.toISOString())).toEqual(['2027-02-02T08:00:00.000Z']);
    });

    it('cancels one occurrence of a series and keeps the rest', async () => {
        const cal = await connectCalendar();
        await change(cal, [
            {
                id: 'weekly',
                startsAt: new Date('2027-02-01T08:00:00Z'),
                endsAt: new Date('2027-02-01T09:00:00Z'),
                recurrence: { frequency: 'WEEKLY', interval: 1, count: 4, until: null },
                timeZone: 'Europe/Sofia',
            },
            {
                id: 'weekly-2',
                status: 'CANCELLED',
                startsAt: new Date('2027-02-08T08:00:00Z'),
                endsAt: new Date('2027-02-08T09:00:00Z'),
                seriesEventId: 'weekly',
                originalStartsAt: new Date('2027-02-08T08:00:00Z'),
            },
        ]);
        expect(await sync(cal)).toMatchObject({ outcome: 'SYNCED', eventsAdded: 2 });
        expect((await busy(cal))?.intervals.map((i) => i.startsAt.toISOString())).toEqual([
            '2027-02-01T08:00:00.000Z',
            '2027-02-15T08:00:00.000Z',
            '2027-02-22T08:00:00.000Z',
        ]);
        expect(await eventOf(cal, 'weekly')).toMatchObject({ status: 'BUSY', recurrenceCount: 4, removedAt: null });
    });

    it('reads again from the start when its cursor expired, and marks removed what the provider no longer has', async () => {
        const cal = await connectCalendar();
        await change(cal, [{ id: 'a' }, { id: 'b' }]);
        expect(await sync(cal)).toMatchObject({ outcome: 'SYNCED', eventsAdded: 2 });
        // The provider forgets its history; `a` has gone, `b` stays, `c` is new.
        await prisma.crmChannelFixtureEvent.deleteMany({ where: { tenantId: T1, connectionId: cal.id } });
        places.set(cal.id, 4);
        await change(cal, [{ id: 'b' }, { id: 'c', startsAt: new Date('2027-02-03T08:00:00Z'), endsAt: new Date('2027-02-03T09:00:00Z') }]);
        expect(await sync(cal)).toMatchObject({ outcome: 'SYNCED', restarted: true, eventsAdded: 1, eventsIgnored: 1, eventsRemoved: 1 });
        expect(await eventOf(cal, 'a')).toMatchObject({ status: 'CANCELLED' });
        expect((await eventOf(cal, 'a')).removedAt).not.toBeNull();
        expect(await eventOf(cal, 'b')).toMatchObject({ status: 'BUSY', removedAt: null });
        const after = await prisma.crmChannelConnection.findUniqueOrThrow({ where: { id: cal.id } });
        expect(after).toMatchObject({ syncCursor: 'syn-cal.6', syncFullReadSince: null, lastSyncOutcome: 'OK', lastSyncCode: null });
        expect((await busy(cal))?.intervals.map((i) => i.providerEventId)).toEqual(['b', 'c']);
    });

    it('reads a long calendar in pages and offers no time until it has every page', async () => {
        const cal = await connectCalendar();
        await prisma.crmChannelFixtureEvent.createMany({
            data: Array.from({ length: 1001 }, (_, i) => ({
                tenantId: T1,
                connectionId: cal.id,
                seq: i + 1,
                providerEventId: `long-${i}`,
                providerVersion: 1,
                status: 'BUSY' as const,
                startsAt: new Date(Date.UTC(2027, 1, 1 + (i % 27), 6 + (i % 10))),
                endsAt: new Date(Date.UTC(2027, 1, 1 + (i % 27), 7 + (i % 10))),
            })),
        });
        places.set(cal.id, 1001);
        expect(await sync(cal)).toMatchObject({ outcome: 'MORE_TO_READ', pages: 10, eventsAdded: 1000 });
        const reading = await busy(cal);
        expect(reading).toMatchObject({ freshness: { state: 'STALE', reason: 'READING' }, intervals: [] });
        expect(await sync(cal)).toMatchObject({ outcome: 'SYNCED', eventsAdded: 1, eventsRemoved: 0 });
        const read = await busy(cal);
        expect(read?.freshness).toEqual({ state: 'FRESH' });
        expect(read?.intervals).toHaveLength(1001);
    });

    it('stops before it writes when the grant is revoked during a read, and the revocation removes its busy times', async () => {
        const cal = await connectCalendar();
        await change(cal, [{ id: 'kept' }]);
        await sync(cal);
        await change(cal, [{ id: 'during' }]);
        const manager = await ctxOf(T1, user.manager);
        const original = syntheticChannelAdapter.listEvents.bind(syntheticChannelAdapter);
        jest.spyOn(syntheticChannelAdapter, 'listEvents').mockImplementation(async (token, request, calendar) => {
            const row = await prisma.crmChannelConnection.findUniqueOrThrow({ where: { id: cal.id }, select: { version: true } });
            await revokeCrmChannelConnection(manager, cal.id, { expectedVersion: row.version });
            return original(token, request, calendar);
        });
        expect(await sync(cal)).toMatchObject({ outcome: 'REVOKED', eventsAdded: 0 });
        jest.restoreAllMocks();
        expect(await prisma.crmCalendarEvent.count({ where: { tenantId: T1, connectionId: cal.id } })).toBe(0);
        const audit = await prisma.auditLog.findFirstOrThrow({
            where: { tenantId: T1, entityId: cal.id, action: 'CRM_CHANNEL_CONNECTION_REVOKED' },
        });
        expect(audit.detailsJson).toMatchObject({ eventsRemoved: 1 });
        // A revoked calendar is never read again, and offers nothing.
        expect(await sync(cal)).toMatchObject({ outcome: 'REVOKED', pages: 0 });
        expect(await busy(cal, { refreshIfStale: true })).toEqual({
            freshness: { state: 'UNAVAILABLE', reason: 'REVOKED' },
            intervals: [],
            refreshRequested: false,
        });
        await expect(requestCrmChannelSync(manager, cal.id)).rejects.toMatchObject({ status: 409 });
    });

    it('reads nothing while paused, and refuses a manager’s request', async () => {
        const cal = await connectCalendar();
        await change(cal, [{ id: 'paused-1' }]);
        await sync(cal);
        const manager = await ctxOf(T1, user.manager);
        const row = await prisma.crmChannelConnection.findUniqueOrThrow({ where: { id: cal.id }, select: { version: true } });
        await updateCrmChannelConnection(manager, cal.id, { expectedVersion: row.version, syncPaused: true });
        expect(await sync(cal)).toMatchObject({ outcome: 'PAUSED', pages: 0 });
        await expect(requestCrmChannelSync(manager, cal.id)).rejects.toMatchObject({
            status: 409,
            message: 'Synchronisation of this calendar is paused.',
        });
        expect((await busy(cal, { refreshIfStale: true }))?.freshness).toEqual({ state: 'UNAVAILABLE', reason: 'PAUSED' });
        expect(await waitingRequests(cal)).toBe(0);
    });
});

describe('fresh busy times', () => {
    it('are offered only while fresh; a stale calendar asks once to be read, until it failed five times in a row', async () => {
        const cal = await connectCalendar();
        await change(cal, [{ id: 'f-1' }]);
        expect(await busy(cal)).toMatchObject({ freshness: { state: 'STALE', reason: 'NEVER_SYNCED' }, intervals: [] });

        await sync(cal);
        expect((await busy(cal))?.freshness).toEqual({ state: 'FRESH' });
        // Older than the freshness window: stale, and asked for once.
        await prisma.crmChannelConnection.update({
            where: { id: cal.id },
            data: { lastSyncAt: new Date(Date.now() - CRM_CALENDAR_FRESH_MS - 60_000) },
        });
        expect(await busy(cal, { refreshIfStale: true })).toMatchObject({
            freshness: { state: 'STALE', reason: 'OUT_OF_DATE' },
            intervals: [],
            refreshRequested: true,
        });
        expect(await busy(cal, { refreshIfStale: true })).toMatchObject({ refreshRequested: false });
        expect(await waitingRequests(cal)).toBe(1);
        await prisma.moduleOutboxEvent.updateMany({ where: { tenantId: T1, entityId: cal.id }, data: { publishedAt: new Date(), consumedAt: new Date() } });

        // The provider fails: stale while under the limit, then no longer asked for.
        jest.spyOn(syntheticChannelAdapter, 'listEvents').mockResolvedValue({ ok: false, failure: 'UNAVAILABLE' });
        for (let i = 1; i <= CRM_CHANNEL_SYNC_RETRY_LIMIT; i += 1) {
            expect(await sync(cal)).toMatchObject({ outcome: 'PROVIDER_FAILED', failure: 'UNAVAILABLE' });
            if (i === 1) expect((await busy(cal))?.freshness).toEqual({ state: 'STALE', reason: 'LAST_SYNC_FAILED' });
        }
        jest.restoreAllMocks();
        expect(await busy(cal, { refreshIfStale: true })).toEqual({
            freshness: { state: 'UNAVAILABLE', reason: 'RETRY_LIMIT' },
            intervals: [],
            refreshRequested: false,
        });
        expect(await waitingRequests(cal)).toBe(0);

        // A manager still asks, and a synchronisation that succeeds makes it fresh again.
        expect(await requestCrmChannelSync(await ctxOf(T1, user.manager), cal.id)).toMatchObject({ requested: true });
        expect(await sync(cal)).toMatchObject({ outcome: 'SYNCED' });
        expect(await prisma.crmChannelConnection.findUniqueOrThrow({ where: { id: cal.id } })).toMatchObject({ syncFailureCount: 0 });
        expect((await busy(cal))?.intervals.map((i) => i.providerEventId)).toEqual(['f-1']);
    });

    it('refuses a range over 92 days, and reads only a calendar', async () => {
        const cal = await connectCalendar();
        const seller = await ctxOf(T1, user.seller);
        await expect(
            runInTenantContext(seller, (db) =>
                readCalendarBusyInTx(db, seller, cal.id, { from: new Date('2027-01-01T00:00:00Z'), to: new Date('2027-05-01T00:00:00Z') }, { refreshIfStale: false }),
            ),
        ).rejects.toMatchObject({ status: 400 });
        const manager = await ctxOf(T1, user.manager);
        const box = await createCrmChannelConnection(manager, {
            kind: 'MAILBOX',
            provider: 'SYNTHETIC',
            connectionLabel: `Поща ${SUITE} ${++seq}`,
            channelAddress: `desk${seq}@sales-${SUITE}.example.test`,
        });
        expect(await busy({ id: box.id })).toBeNull();
        expect(await syncCrmCalendar(manager, box.id)).toMatchObject({ outcome: 'NOT_A_CALENDAR' });
    });

    it('judges freshness and the shape of an event as documented', () => {
        const now = new Date('2027-02-01T12:00:00Z');
        const ok = {
            revokedAt: null,
            syncPausedAt: null,
            syncFailureCount: 0,
            lastSyncAt: new Date('2027-02-01T11:55:00Z'),
            lastSyncOutcome: 'OK',
            lastSyncCode: null,
            syncFullReadSince: null,
        };
        expect(calendarFreshness(ok, now)).toEqual({ state: 'FRESH' });
        expect(calendarFreshness({ ...ok, syncFullReadSince: now }, now)).toEqual({ state: 'STALE', reason: 'READING' });
        expect(calendarFreshness({ ...ok, syncFailureCount: CRM_CHANNEL_SYNC_RETRY_LIMIT - 1, lastSyncOutcome: 'FAILED' }, now))
            .toEqual({ state: 'STALE', reason: 'LAST_SYNC_FAILED' });

        const event: ChannelCalendarEvent = {
            providerEventId: 'x',
            providerVersion: 1,
            status: 'BUSY',
            startsAt: new Date('2027-02-01T08:00:00Z'),
            endsAt: new Date('2027-02-01T09:00:00Z'),
            recurrence: null,
            timeZone: null,
            seriesEventId: null,
            originalStartsAt: null,
        };
        expect(readableCalendarEvent(event)).toBe(true);
        expect(readableCalendarEvent({ ...event, endsAt: event.startsAt })).toBe(false);
        expect(readableCalendarEvent({ ...event, providerVersion: 0 })).toBe(false);
        expect(readableCalendarEvent({ ...event, timeZone: 'Europe/Sofia' })).toBe(false);
        expect(readableCalendarEvent({ ...event, recurrence: { frequency: 'DAILY', interval: 1, count: null, until: null }, timeZone: 'Mars/Base' })).toBe(false);
        expect(readableCalendarEvent({ ...event, seriesEventId: 'x', originalStartsAt: event.startsAt })).toBe(false);
    });
});

describe("CRM's outbox: a requested read is applied once", () => {
    it('joins a second request to the first, runs the job for a calendar, and does nothing when it is delivered again', async () => {
        const manager = await ctxOf(T1, user.manager);
        const cal = await connectCalendar();
        await change(cal, [{ id: 'job-1' }]);
        const first = await requestCrmChannelSync(manager, cal.id);
        const second = await requestCrmChannelSync(manager, cal.id);
        expect(first.requested).toBe(true);
        expect(second.requested).toBe(false);
        expect(await prisma.auditLog.count({ where: { tenantId: T1, entityId: cal.id, action: 'CRM_CALENDAR_SYNC_REQUESTED' } })).toBe(1);
        await expect(requestCrmChannelSync(await ctxOf(T1, user.seller), cal.id)).rejects.toMatchObject({ status: 403 });

        const queued: Array<{ jobName: string; payload: ModuleEventJobPayload }> = [];
        const deps = {
            isConsumer: async (jobName: string) => executorRegistry.has(jobName),
            publish: async (jobName: string, payload: ModuleEventJobPayload) => {
                queued.push({ jobName, payload });
            },
        };
        await dispatchModuleOutbox({ tenantId: T1 }, deps);
        const ours = queued.filter((q) => q.payload.entityId === cal.id);
        expect(ours.map((q) => q.jobName)).toEqual(['crm-channel-sync']);
        const result = await executorRegistry.execute('crm-channel-sync', ours[0].payload);
        expect(result.success).toBe(true);
        expect(result.details).toMatchObject({ outcome: 'SYNCED' });
        expect(await prisma.crmCalendarEvent.count({ where: { tenantId: T1, connectionId: cal.id } })).toBe(1);

        expect(await applyCrmChannelSync(ours[0].payload)).toBe('ALREADY_CONSUMED');
        expect(await prisma.crmCalendarEvent.count({ where: { tenantId: T1, connectionId: cal.id } })).toBe(1);
    });
});

describe('the database', () => {
    it('refuses an event that is not a calendar’s, written removed, moved back, or deleted while its calendar is live', async () => {
        const cal = await connectCalendar();
        await change(cal, [{ id: 'db-1', version: 2 }]);
        await sync(cal);
        const row = await eventOf(cal, 'db-1');
        const manager = await ctxOf(T1, user.manager);
        const box = await createCrmChannelConnection(manager, {
            kind: 'MAILBOX',
            provider: 'SYNTHETIC',
            connectionLabel: `Поща ${SUITE} ${++seq}`,
            channelAddress: `desk${seq}@sales-${SUITE}.example.test`,
        });
        const base = {
            tenantId: T1,
            providerVersion: 1,
            status: 'BUSY' as const,
            startsAt: new Date('2027-02-01T08:00:00Z'),
            endsAt: new Date('2027-02-01T09:00:00Z'),
            lastSeenAt: new Date(),
        };
        await expect(
            prisma.crmCalendarEvent.create({ data: { ...base, connectionId: box.id, providerEventId: 'planted' } }),
        ).rejects.toThrow(/CRM_CALENDAR_EVENT_CONNECTION/);
        await expect(
            prisma.crmCalendarEvent.create({
                data: { ...base, connectionId: cal.id, providerEventId: 'planted', status: 'CANCELLED', removedAt: new Date() },
            }),
        ).rejects.toThrow(/CRM_CALENDAR_EVENT_FRESH/);
        await expect(prisma.crmCalendarEvent.update({ where: { id: row.id }, data: { providerVersion: 1 } })).rejects.toThrow(
            /CRM_CALENDAR_EVENT_REVISION/,
        );
        await expect(prisma.crmCalendarEvent.update({ where: { id: row.id }, data: { endsAt: new Date('2027-02-01T10:00:00Z') } }))
            .rejects.toThrow(/CRM_CALENDAR_EVENT_REVISION/);
        await expect(prisma.crmCalendarEvent.update({ where: { id: row.id }, data: { providerEventId: 'moved' } })).rejects.toThrow(
            /CRM_CALENDAR_EVENT_FROZEN/,
        );
        await expect(
            prisma.crmCalendarEvent.update({ where: { id: row.id }, data: { providerVersion: 3, removedAt: new Date(), status: 'CANCELLED' } }),
        ).rejects.toThrow(/CRM_CALENDAR_EVENT_FRESH/);
        // A series must name its zone.
        await expect(
            prisma.crmCalendarEvent.update({ where: { id: row.id }, data: { providerVersion: 3, recurrenceFrequency: 'DAILY', recurrenceInterval: 1 } }),
        ).rejects.toThrow();

        // The application role deletes no event while its calendar is live, and changes or deletes no test calendar change.
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`DELETE FROM "CrmCalendarEvent" WHERE id = $1`, row.id))).rejects.toThrow(
            /CRM_CALENDAR_EVENT_KEPT/,
        );
        await expect(
            asAppUser(T1, (tx) => tx.$executeRawUnsafe(`UPDATE "CrmChannelFixtureEvent" SET "providerVersion" = 9 WHERE "connectionId" = $1`, cal.id)),
        ).rejects.toThrow();
        await expect(
            asAppUser(T1, (tx) => tx.$executeRawUnsafe(`DELETE FROM "CrmChannelFixtureEvent" WHERE "connectionId" = $1`, cal.id)),
        ).rejects.toThrow();
        expect(await eventOf(cal, 'db-1')).toMatchObject({ providerVersion: 2, removedAt: null });
    });
});

describe('another workspace, and one without CRM', () => {
    it('sees and changes none of it', async () => {
        const cal = await connectCalendar();
        await change(cal, [{ id: 'iso-1' }]);
        await sync(cal);
        const owner3 = await ctxOf(T3, user.owner3);
        expect(await busy(cal, { refreshIfStale: true }, owner3)).toBeNull();
        await expect(requestCrmChannelSync(owner3, cal.id)).rejects.toMatchObject({ status: 404 });
        // A synchronisation run in another workspace's context reads nothing of A's.
        expect(await syncCrmCalendar(owner3, cal.id)).toMatchObject({ outcome: 'NOT_FOUND' });
        expect(await asAppUser(T3, (tx) => tx.crmCalendarEvent.count({ where: { connectionId: cal.id } }))).toBe(0);
        expect(await asAppUser(T3, (tx) => tx.crmChannelFixtureEvent.count({ where: { connectionId: cal.id } }))).toBe(0);

        const owner2 = await ctxOf(T2, user.owner2);
        await expect(requestCrmChannelSync(owner2, cal.id)).rejects.toMatchObject({ status: 404 });
        expect(await waitingRequests(cal)).toBe(0);
        expect(await eventOf(cal, 'iso-1')).toMatchObject({ providerVersion: 1, removedAt: null });
    });
});
