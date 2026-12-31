/**
 * P08.3b — CRM: BOOKINGS (Inflect Business), against the real database with
 * row-level security live, through the synthetic calendar.
 *
 * The rules this part carries: a schedule offers the starts its local hours
 * allow, less the host's busy times and bookings, only while its calendar is
 * fresh; two requests for one time make one booking, whichever arrives first,
 * across a Sofia clock change too; a hold lapses by the database clock, so a
 * confirmation in flight when it lapses is refused and the time is free
 * again; each customer link is single-use, a repeated act replays, and a
 * cancelled or moved booking's time is offered again and can never come back
 * as booked; a confirmation the calendar now contradicts cancels the hold
 * instead; a move the database refuses keeps the old booking; a private
 * person is booked only by their owner, as host; the database refuses an
 * overlap, a changed time, a move off the status graph, a spent link and a
 * delete; and another workspace, one without CRM, or one that opted out sees
 * and changes nothing.
 */
import { randomUUID } from 'crypto';
import { PrismaClient, Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { nextSofiaClockChange } from '../helpers/sofia-clock-change';
import { withSeatsFor } from '../helpers/module-seats';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';
import type { ChannelCalendarEvent } from '@/lib/crm/channels/contract';
import {
    createCrmChannelConnection,
    revokeCrmChannelConnection,
    updateCrmChannelConnection,
} from '@/app-layer/usecases/crm/channel-connections';
import { syncCrmCalendar } from '@/app-layer/usecases/crm/calendar-sync';
import { createCrmPerson } from '@/app-layer/usecases/crm/people';
import {
    createCrmBookingSchedule,
    getCrmBookingSchedule,
    listCrmBookingSchedules,
    listCrmBookingSlots,
    updateCrmBookingSchedule,
    type CrmBookingScheduleCreateInput,
} from '@/app-layer/usecases/crm/booking-schedules';
import {
    cancelCrmBooking,
    getCrmBooking,
    holdCrmBooking,
    issueCrmBookingLinks,
    listCrmBookings,
    recordCrmBookingOutcome,
} from '@/app-layer/usecases/crm/bookings';
import { actOnCrmBookingLink, readCrmBookingLink, readCrmBookingLinkPage } from '@/app-layer/usecases/crm/booking-public';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

/** Digits only, so no fixture name can spell a word another suite matches on. */
const SUITE = randomUUID().replace(/[^0-9]/g, '').slice(0, 8).padEnd(8, '0');
const ORG_A = `cqbk-a-${SUITE}`;
const ORG_B = `cqbk-b-${SUITE}`;
const ORG_C = `cqbk-c-${SUITE}`;
/** CRM alone (EXPLICIT policy, CRM granted). */
const T1 = `cqbk-t1-${SUITE}`;
/** Flagged, but its organization holds no grant: CRM is off. */
const T2 = `cqbk-t2-${SUITE}`;
/** Another organization's workspace holding CRM. */
const T3 = `cqbk-t3-${SUITE}`;
const TENANTS = [T1, T2, T3];

const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
const orgId: Record<string, string> = {};
const user: Record<'owner' | 'manager' | 'seller' | 'seller2' | 'owner2' | 'owner3', string> = {
    owner: '',
    manager: '',
    seller: '',
    seller2: '',
    owner2: '',
    owner3: '',
};
const hosts: string[] = [];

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

const command = () => `cmd-${randomUUID()}`;
const HOUR = 3_600_000;
const MINUTE = 60_000;

/** Midnight UTC, `days` from today. */
function dayUtc(days: number): number {
    const d = new Date();
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) + days * 86_400_000;
}

/** An instant `hours` (may be fractional) past midnight UTC, `days` from today. */
function on(days: number, hours: number): Date {
    return new Date(dayUtc(days) + hours * HOUR);
}

const sofiaDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia', year: 'numeric', month: '2-digit', day: '2-digit' });
/** The Sofia calendar day of an instant, YYYY-MM-DD. */
const sofiaClock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Sofia', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** Minutes past midnight in Sofia at `instant`. */
function sofiaMinuteOfDay(instant: Date): number {
    const [h, m] = sofiaClock.format(instant).split(':').map(Number);
    return h * 60 + m;
}

function localDate(instant: Date): string {
    return sofiaDate.format(instant);
}

/** Run with the application clock at `instant`; the database keeps its own. */
async function at<T>(instant: Date, fn: () => Promise<T>): Promise<T> {
    jest.useFakeTimers({
        now: instant,
        doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'queueMicrotask', 'hrtime', 'performance'],
    });
    try {
        return await fn();
    } finally {
        jest.useRealTimers();
    }
}

async function sleepUntil(instant: number): Promise<void> {
    const wait = instant - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
}

async function reasonOf(p: Promise<unknown>): Promise<{ status: number; reason: string | undefined }> {
    try {
        await p;
    } catch (err) {
        const e = err as { status?: number; details?: { reason?: string } };
        return { status: e.status ?? 0, reason: e.details?.reason };
    }
    throw new Error('expected a refusal');
}

let seq = 0;
const places = new Map<string, number>();

interface Setup {
    hostUserId: string;
    calendarId: string;
    scheduleId: string;
}

/** A host (a new EDITOR, unless named) named on a new synced calendar, and a schedule for them. */
async function setup(options: { host?: string; rules?: Partial<CrmBookingScheduleCreateInput> } = {}): Promise<Setup> {
    let hostUserId = options.host;
    if (!hostUserId) {
        const email = `cqbk-host${++seq}-${SUITE}@example.test`;
        hostUserId = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CQBK host ${seq}` } })).id;
        hosts.push(hostUserId);
        await prisma.tenantMembership.create({ data: { tenantId: T1, userId: hostUserId, role: Role.EDITOR } });
    }
    const manager = await ctxOf(T1, user.manager);
    const created = await createCrmChannelConnection(manager, {
        kind: 'CALENDAR',
        provider: 'SYNTHETIC',
        connectionLabel: `Календар ${SUITE} ${++seq}`,
        channelAddress: `host${seq}@sales-${SUITE}.example.test`,
    });
    const version = (await prisma.crmChannelConnection.findUniqueOrThrow({ where: { id: created.id } })).version;
    await updateCrmChannelConnection(manager, created.id, { expectedVersion: version, assigneeUserIds: [hostUserId] });
    expect(await syncCrmCalendar(manager, created.id)).toMatchObject({ outcome: 'SYNCED' });
    const schedule = await createCrmBookingSchedule(manager, {
        scheduleLabel: `Среща ${seq}`,
        hostUserId,
        connectionId: created.id,
        timeZone: 'Europe/Sofia',
        durationMinutes: 60,
        slotStepMinutes: 30,
        horizonDays: 30,
        holdMinutes: 60,
        weeklyHours: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, startMinute: 0, endMinute: 1440 })),
        ...options.rules,
    });
    return { hostUserId, calendarId: created.id, scheduleId: schedule.id };
}

type Change = Partial<ChannelCalendarEvent> & { id: string; version?: number };

/** Put changes in the synthetic calendar, in order, and read them. */
async function busyFor(s: Setup, changes: Change[]): Promise<void> {
    for (const c of changes) {
        const place = (places.get(s.calendarId) ?? 0) + 1;
        places.set(s.calendarId, place);
        await prisma.crmChannelFixtureEvent.create({
            data: {
                tenantId: T1,
                connectionId: s.calendarId,
                seq: place,
                providerEventId: c.id,
                providerVersion: c.version ?? 1,
                status: c.status ?? 'BUSY',
                startsAt: c.startsAt!,
                endsAt: c.endsAt!,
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
    expect(await syncCrmCalendar(await ctxOf(T1, user.manager), s.calendarId)).toMatchObject({ outcome: 'SYNCED' });
}

async function person(as: 'seller' | 'seller2' = 'seller', visibility: 'TEAM' | 'PRIVATE' = 'TEAM') {
    const n = ++seq;
    return createCrmPerson(await ctxOf(T1, user[as]), {
        fullName: `Клиент Тестов ${n}`,
        email: `client${n}-${SUITE}@buyer.example.test`,
        visibility,
    });
}

async function startsOffered(s: Setup, day: Date, days = 1): Promise<string[]> {
    const listing = await listCrmBookingSlots(await ctxOf(T1, user.seller), s.scheduleId, { fromDate: localDate(day), days });
    expect(listing.state).toBe('OPEN');
    return listing.slots.map((x) => x.startsAt);
}

async function hold(s: Setup, personId: string, startsAt: Date, as: 'seller' | 'seller2' = 'seller', commandId = command()) {
    return holdCrmBooking(await ctxOf(T1, user[as]), { scheduleId: s.scheduleId, personId, startsAt: startsAt.toISOString(), commandId });
}

async function bookingRow(id: string) {
    return prisma.crmBooking.findUniqueOrThrow({ where: { id } });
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
    jest.useRealTimers();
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
        const email = `cqbk-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CQBK ${k}` } })).id;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: T1, userId: user.owner, role: Role.OWNER },
            { tenantId: T1, userId: user.manager, role: Role.ADMIN },
            { tenantId: T1, userId: user.seller, role: Role.EDITOR },
            { tenantId: T1, userId: user.seller2, role: Role.EDITOR },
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
    await prisma.crmBookingLink.deleteMany(inTenants);
    // A moved booking names the one it replaced: the newer first.
    await prisma.crmBooking.deleteMany({ where: { tenantId: { in: TENANTS }, rescheduledFromId: { not: null } } });
    await prisma.crmBooking.deleteMany(inTenants);
    await prisma.crmBookingSchedule.deleteMany(inTenants);
    await prisma.crmCalendarEvent.deleteMany(inTenants);
    await prisma.crmChannelFixtureEvent.deleteMany(inTenants);
    await prisma.crmChannelConnection.deleteMany(inTenants);
    await prisma.crmConsentEvent.deleteMany(inTenants);
    await prisma.crmTimelineEvent.deleteMany(inTenants);
    await prisma.crmAccountPerson.deleteMany(inTenants);
    await prisma.crmPerson.deleteMany(inTenants);
    await prisma.tenantModuleOptOut.deleteMany(inTenants);
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.user.deleteMany({ where: { id: { in: TENANTS.map((t) => `sys_${t}`) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    const userIds = [...Object.values(user), ...hosts];
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});

describe('holding a time', () => {
    it('gives one of two sellers racing for the same start the hold, and offers no start it blocks', async () => {
        const s = await setup();
        const ana = await person('seller');
        const boris = await person('seller2');
        const start = on(3, 10);

        const offered = await startsOffered(s, start);
        expect(offered).toEqual(expect.arrayContaining([start.toISOString(), new Date(start.getTime() - 30 * MINUTE).toISOString()]));

        const race = await Promise.allSettled([hold(s, ana.id, start, 'seller'), hold(s, boris.id, start, 'seller2')]);
        const won = race.filter((r) => r.status === 'fulfilled');
        const lost = race.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
        expect(won).toHaveLength(1);
        expect(lost).toHaveLength(1);
        expect(lost[0].reason).toMatchObject({ status: 409, details: { reason: 'CRM_BOOKING_SLOT_TAKEN' } });
        expect(await prisma.crmBooking.count({ where: { tenantId: T1, scheduleId: s.scheduleId } })).toBe(1);

        // Half an hour later overlaps the held hour, and is refused by the database too.
        expect(await reasonOf(hold(s, ana.id, new Date(start.getTime() + 30 * MINUTE)))).toEqual({ status: 409, reason: 'CRM_BOOKING_SLOT_TAKEN' });

        // The held hour, and the starts whose hour would overlap it, are no longer offered.
        const after = await startsOffered(s, start);
        for (const t of [-30, 0, 30]) expect(after).not.toContain(new Date(start.getTime() + t * MINUTE).toISOString());
        for (const t of [-60, 60]) expect(after).toContain(new Date(start.getTime() + t * MINUTE).toISOString());
    });

    it('replays a hold for the same command and refuses the command for anything else', async () => {
        const s = await setup();
        const ana = await person();
        const key = command();
        const start = on(3, 11);
        const first = await hold(s, ana.id, start, 'seller', key);
        expect(first).toMatchObject({ replayed: false, booking: { status: 'HELD', hostUserId: s.hostUserId, personId: ana.id } });
        expect(first.confirmLink?.token).toMatch(/^cbk_/);

        const again = await hold(s, ana.id, start, 'seller', key);
        expect(again).toMatchObject({ replayed: true, confirmLink: null, booking: { id: first.booking.id } });
        expect(await reasonOf(hold(s, ana.id, on(3, 13), 'seller', key))).toEqual({ status: 409, reason: 'CRM_BOOKING_COMMAND_REUSED' });
        expect(await reasonOf(hold(s, ana.id, start, 'seller2', key))).toEqual({ status: 409, reason: 'CRM_BOOKING_COMMAND_REUSED' });

        // A time the schedule does not offer: off the grid, or past the horizon.
        expect(await reasonOf(hold(s, ana.id, on(3, 12.25)))).toEqual({ status: 409, reason: 'CRM_BOOKING_SLOT_NOT_OFFERED' });
        expect(await reasonOf(hold(s, ana.id, on(40, 12)))).toEqual({ status: 409, reason: 'CRM_BOOKING_SLOT_NOT_OFFERED' });
    });

    it('refuses every loser of a crowded race by name, never as a deadlock', async () => {
        // Ten holds at once over five overlapping hour-long starts, three times. Before the host
        // lock (#6569), losers waiting on each other’s row in the exclusion constraint were aborted
        // as a deadlock and answered 500.
        const s = await setup();
        const people = await Promise.all(Array.from({ length: 10 }, (_, i) => person(i % 2 === 0 ? 'seller' : 'seller2')));
        for (const day of [5, 6, 7]) {
            const base = on(day, 8).getTime();
            const starts = people.map((_, i) => new Date(base + (i % 5) * 30 * MINUTE));
            const race = await Promise.allSettled(people.map((p, i) => hold(s, p.id, starts[i], i % 2 === 0 ? 'seller' : 'seller2')));
            const refusals = race.flatMap((r) => (r.status === 'rejected' ? [r.reason as { status?: number; details?: { reason?: string } }] : []));
            expect(refusals.map((e) => [e.status, e.details?.reason])).toEqual(refusals.map(() => [409, 'CRM_BOOKING_SLOT_TAKEN']));
            const won = race
                .flatMap((r, i) => (r.status === 'fulfilled' ? [starts[i].getTime()] : []))
                .sort((a, b) => a - b);
            expect(won.length).toBeGreaterThan(0);
            for (let i = 1; i < won.length; i++) expect(won[i] - won[i - 1]).toBeGreaterThanOrEqual(HOUR);
        }
        expect(await prisma.crmBooking.count({ where: { tenantId: T1, scheduleId: s.scheduleId, status: 'HELD' } })).toBeGreaterThanOrEqual(3);
    });
});

describe('the customer’s link', () => {
    it('confirms a hold once, and shows the customer nothing of CRM', async () => {
        const s = await setup();
        const ana = await person();
        const held = await hold(s, ana.id, on(4, 9));
        const token = held.confirmLink!.token;

        const view = await readCrmBookingLink(token);
        expect(view).toMatchObject({
            purpose: 'CONFIRM',
            linkUsed: false,
            booking: { status: 'HELD', startsAt: on(4, 9).toISOString(), timeZone: 'Europe/Sofia', durationMinutes: 60 },
            can: { confirm: true, reschedule: false, cancel: false },
            slots: null,
        });
        const shown = JSON.stringify(view);
        for (const secret of [ana.fullName, `client`, s.hostUserId, ana.id, s.calendarId, user.seller]) expect(shown).not.toContain(secret);

        const done = await actOnCrmBookingLink(token, {});
        expect(done).toMatchObject({ replayed: false, view: { linkUsed: true, booking: { status: 'CONFIRMED' } } });
        expect(done.links.map((l) => l.purpose)).toEqual(['RESCHEDULE', 'CANCEL']);
        expect(await bookingRow(held.booking.id)).toMatchObject({ status: 'CONFIRMED', version: 2 });

        const again = await actOnCrmBookingLink(token, {});
        expect(again).toMatchObject({ replayed: true, links: [], view: { booking: { status: 'CONFIRMED' } } });
        expect(await reasonOf(actOnCrmBookingLink(token, { startsAt: on(4, 12).toISOString() }))).toEqual({ status: 400, reason: 'CRM_BOOKING_START_NOT_TAKEN' });
        expect(await reasonOf(readCrmBookingLink(`cbk_${'x'.repeat(43)}`))).toEqual({ status: 404, reason: 'CRM_BOOKING_LINK_NOT_FOUND' });
    });

    it('opens its page as the API opens the link, in the workspace’s language', async () => {
        const s = await setup();
        const ana = await person();
        const held = await hold(s, ana.id, on(4, 10));
        const token = held.confirmLink!.token;

        expect(await readCrmBookingLinkPage(token)).toEqual({ opens: true, locale: 'en' });
        await prisma.tenant.update({ where: { id: T1 }, data: { defaultLocale: 'bg' } });
        try {
            expect(await readCrmBookingLinkPage(token)).toEqual({ opens: true, locale: 'bg' });
            expect(await readCrmBookingLinkPage(`cbk_${'x'.repeat(43)}`)).toEqual({ opens: false, locale: 'en' });
            expect(await readCrmBookingLinkPage('not-a-token')).toEqual({ opens: false, locale: 'en' });

            // A workspace that switches CRM off opens nothing, and says nothing of its language.
            await prisma.tenantModuleOptOut.create({ data: { tenantId: T1, module: 'CRM' } });
            try {
                expect(await readCrmBookingLinkPage(token)).toEqual({ opens: false, locale: 'en' });
            } finally {
                await prisma.tenantModuleOptOut.deleteMany({ where: { tenantId: T1, module: 'CRM' } });
            }
            expect(await readCrmBookingLinkPage(token)).toEqual({ opens: true, locale: 'bg' });

            // A cancelled hold revokes its link.
            const seller = await ctxOf(T1, user.seller);
            await cancelCrmBooking(seller, held.booking.id, { expectedVersion: held.booking.version });
            expect(await readCrmBookingLinkPage(token)).toEqual({ opens: false, locale: 'en' });
        } finally {
            await prisma.tenant.update({ where: { id: T1 }, data: { defaultLocale: 'en' } });
        }
    });

    it('still cancels a confirmed meeting once its host has left, cannot move it, and shows the team who is without a host (#7022)', async () => {
        const seller = await ctxOf(T1, user.seller);
        const s = await setup();
        const other = await setup();
        const ana = await person();
        const held = await hold(s, ana.id, on(5, 9));
        const waiting = await hold(s, ana.id, on(5, 14));
        const staying = await hold(other, ana.id, on(5, 9));
        const { links } = await actOnCrmBookingLink(held.confirmLink!.token, {});
        const move = links.find((l) => l.purpose === 'RESCHEDULE')!.token;
        const cancel = links.find((l) => l.purpose === 'CANCEL')!.token;
        expect((await readCrmBookingLink(move)).can.reschedule).toBe(true);
        expect((await getCrmBooking(seller, held.booking.id)).hostAway).toBe(false);

        // First they lose the right to read CRM, then they leave altogether.
        await prisma.tenantMembership.update({ where: { tenantId_userId: { tenantId: T1, userId: s.hostUserId } }, data: { role: Role.AUDITOR } });
        expect((await readCrmBookingLink(move)).can).toEqual({ confirm: false, reschedule: false, cancel: false });
        await prisma.tenantMembership.delete({ where: { tenantId_userId: { tenantId: T1, userId: s.hostUserId } } });

        // The link to move says that the meeting stands and offers no time; posting to it changes nothing.
        expect(await readCrmBookingLinkPage(move)).toEqual({ opens: true, locale: 'en' });
        expect(await readCrmBookingLink(move)).toMatchObject({ upcoming: true, linkUsed: false, slots: null, can: { reschedule: false } });
        expect(await reasonOf(actOnCrmBookingLink(move, { startsAt: on(5, 12).toISOString() }))).toEqual({ status: 409, reason: 'CRM_BOOKING_LINK_CLOSED' });
        expect(await bookingRow(held.booking.id)).toMatchObject({ status: 'CONFIRMED' });
        // Nobody confirms a time of a host who is gone.
        expect(await reasonOf(actOnCrmBookingLink(waiting.confirmLink!.token, {}))).toEqual({ status: 404, reason: 'CRM_BOOKING_LINK_NOT_FOUND' });

        // The team sees which coming bookings have no host, in the list, in its view and on the booking.
        const mine = [held.booking.id, waiting.booking.id, staying.booking.id];
        const listed = (await listCrmBookings(seller, { personId: ana.id })).items;
        expect(listed.map((b) => [b.id, b.hostAway]).sort()).toEqual([[mine[0], true], [mine[1], true], [mine[2], false]].sort());
        const needing = await listCrmBookings(seller, { personId: ana.id, conflictsOnly: true });
        expect(needing.items.map((b) => b.id).sort()).toEqual([mine[0], mine[1]].sort());
        expect((await getCrmBooking(seller, held.booking.id)).hostAway).toBe(true);

        // The customer cancels it themselves, and it says so.
        const view = await readCrmBookingLink(cancel);
        expect(view).toMatchObject({ purpose: 'CANCEL', upcoming: true, can: { cancel: true } });
        for (const secret of [ana.fullName, s.hostUserId, s.calendarId, user.seller]) expect(JSON.stringify(view)).not.toContain(secret);
        expect((await actOnCrmBookingLink(cancel, {})).view).toMatchObject({ upcoming: false, booking: { status: 'CANCELLED' } });
        expect(await bookingRow(held.booking.id)).toMatchObject({ status: 'CANCELLED', cancelledBy: 'CUSTOMER', cancelReason: 'CUSTOMER_REQUEST' });
        // A booking that no longer stands needs nobody.
        expect((await getCrmBooking(seller, held.booking.id)).hostAway).toBeNull();
    });

    it('moves a confirmed booking only to a time on offer, keeps it when the move is refused, and frees the old time', async () => {
        const s = await setup();
        const ana = await person();
        const boris = await person();
        const start = on(5, 9);
        const held = await hold(s, ana.id, start);
        const confirmed = await actOnCrmBookingLink(held.confirmLink!.token, {});
        const move = confirmed.links.find((l) => l.purpose === 'RESCHEDULE')!.token;
        const oldCancel = confirmed.links.find((l) => l.purpose === 'CANCEL')!.token;

        const listing = await readCrmBookingLink(move);
        expect(listing.can.reschedule).toBe(true);
        expect(listing.slots?.state).toBe('OPEN');
        expect(listing.slots?.items.map((x) => x.startsAt)).not.toContain(start.toISOString());

        // Another seller takes 12:00; moving there is refused and changes nothing.
        await hold(s, boris.id, on(5, 12));
        expect(await reasonOf(actOnCrmBookingLink(move, { startsAt: on(5, 12).toISOString() }))).toEqual({ status: 409, reason: 'CRM_BOOKING_SLOT_TAKEN' });
        expect(await reasonOf(actOnCrmBookingLink(move, { startsAt: on(5, 9.1).toISOString() }))).toEqual({ status: 409, reason: 'CRM_BOOKING_SLOT_NOT_OFFERED' });
        expect(await bookingRow(held.booking.id)).toMatchObject({ status: 'CONFIRMED' });
        expect((await readCrmBookingLink(move)).linkUsed).toBe(false);

        const moved = await actOnCrmBookingLink(move, { startsAt: on(5, 14).toISOString() });
        expect(moved).toMatchObject({ replayed: false, view: { booking: { status: 'RESCHEDULED' }, movedTo: { startsAt: on(5, 14).toISOString() } } });
        const next = await prisma.crmBooking.findFirstOrThrow({ where: { tenantId: T1, rescheduledFromId: held.booking.id } });
        expect(next).toMatchObject({ status: 'CONFIRMED', startsAt: on(5, 14), personId: ana.id, createdByUserId: user.seller });

        // The old booking's other link is revoked; the new one cancels once.
        expect(await reasonOf(readCrmBookingLink(oldCancel))).toEqual({ status: 404, reason: 'CRM_BOOKING_LINK_NOT_FOUND' });
        const cancel = moved.links.find((l) => l.purpose === 'CANCEL')!.token;
        expect((await actOnCrmBookingLink(cancel, {})).view.booking.status).toBe('CANCELLED');
        expect((await actOnCrmBookingLink(cancel, {})).replayed).toBe(true);
        expect(await bookingRow(next.id)).toMatchObject({ status: 'CANCELLED', cancelledBy: 'CUSTOMER', cancelReason: 'CUSTOMER_REQUEST' });

        // Both the first time and the moved one are offered again.
        const free = await startsOffered(s, start);
        expect(free).toEqual(expect.arrayContaining([start.toISOString(), on(5, 14).toISOString()]));
    });

    it('never lets a cancelled hold come back as booked', async () => {
        const s = await setup();
        const ana = await person();
        const start = on(6, 9);
        const held = await hold(s, ana.id, start);
        const seller = await ctxOf(T1, user.seller);
        const cancelled = await cancelCrmBooking(seller, held.booking.id, { expectedVersion: held.booking.version });
        expect(cancelled).toMatchObject({ replayed: false, booking: { status: 'CANCELLED', cancelledBy: 'SELLER', cancelReason: 'SELLER_REQUEST' } });
        expect((await cancelCrmBooking(seller, held.booking.id, { expectedVersion: 1 })).replayed).toBe(true);

        expect(await reasonOf(readCrmBookingLink(held.confirmLink!.token))).toEqual({ status: 404, reason: 'CRM_BOOKING_LINK_NOT_FOUND' });
        expect(await reasonOf(actOnCrmBookingLink(held.confirmLink!.token, {}))).toEqual({ status: 404, reason: 'CRM_BOOKING_LINK_NOT_FOUND' });
        expect(await reasonOf(issueCrmBookingLinks(seller, held.booking.id, { commandId: command() }))).toEqual({ status: 409, reason: 'CRM_BOOKING_NO_LINKS' });
        await expect(
            prisma.crmBooking.update({ where: { id: held.booking.id }, data: { status: 'CONFIRMED', confirmedAt: new Date(), version: { increment: 1 } } }),
        ).rejects.toThrow(/CRM_BOOKING_STATUS/);
        expect(await startsOffered(s, start)).toContain(start.toISOString());
    });

    it('refuses a confirmation in flight when the hold lapses, and frees the time', async () => {
        const s = await setup({ rules: { holdMinutes: 15 } });
        const ana = await person();
        const boris = await person();
        const start = on(7, 9);
        // Held "fifteen minutes ago" by the application clock, so it lapses seconds from now by the database's.
        const lapse = Date.now() + 5_000;
        const held = await at(new Date(lapse - 15 * MINUTE), () => hold(s, ana.id, start));
        expect(new Date(held.booking.holdExpiresAt!).getTime()).toBe(lapse);
        await sleepUntil(lapse + 500);

        // The application still believes the hold stands; the database does not.
        expect(await reasonOf(at(new Date(lapse - 14 * MINUTE), () => actOnCrmBookingLink(held.confirmLink!.token, {})))).toEqual({
            status: 409,
            reason: 'CRM_BOOKING_HOLD_EXPIRED',
        });
        expect(await bookingRow(held.booking.id)).toMatchObject({ status: 'HELD', confirmedAt: null });
        expect(await prisma.crmBookingLink.findFirstOrThrow({ where: { bookingId: held.booking.id } })).toMatchObject({ usedAt: null });

        // Read now, the hold is lapsed, the link says so, and the time is free for the next hold.
        expect(await readCrmBookingLink(held.confirmLink!.token)).toMatchObject({ booking: { status: 'EXPIRED' }, can: { confirm: false } });
        expect(await reasonOf(actOnCrmBookingLink(held.confirmLink!.token, {}))).toEqual({ status: 409, reason: 'CRM_BOOKING_HOLD_EXPIRED' });
        await sleepUntil(lapse + 5_500);
        const next = await hold(s, boris.id, start, 'seller2');
        expect(next.booking.status).toBe('HELD');
        expect(await bookingRow(held.booking.id)).toMatchObject({ status: 'EXPIRED', version: 2 });
        expect((await getCrmBooking(await ctxOf(T1, user.seller), held.booking.id)).status).toBe('EXPIRED');
    });
});

describe('the host’s calendar', () => {
    it('offers no time a busy event takes, keeps a cancelled occurrence free, and refuses to hold on a paused calendar', async () => {
        const s = await setup();
        const ana = await person();
        await busyFor(s, [
            { id: 'lunch', startsAt: on(8, 10), endsAt: on(8, 11) },
            {
                id: 'weekly',
                startsAt: on(8, 14),
                endsAt: on(8, 15),
                recurrence: { frequency: 'WEEKLY', interval: 1, count: 3, until: null },
                timeZone: 'UTC',
            },
            { id: 'weekly-2', status: 'CANCELLED', startsAt: on(15, 14), endsAt: on(15, 15), seriesEventId: 'weekly', originalStartsAt: on(15, 14) },
        ]);
        const day8 = await startsOffered(s, on(8, 12));
        for (const h of [9.5, 10, 10.5, 13.5, 14, 14.5]) expect(day8).not.toContain(on(8, h).toISOString());
        for (const h of [9, 11, 13, 15]) expect(day8).toContain(on(8, h).toISOString());
        expect(await reasonOf(hold(s, ana.id, on(8, 10)))).toEqual({ status: 409, reason: 'CRM_BOOKING_SLOT_TAKEN' });

        // The cancelled occurrence frees its week's hour; the series keeps the others.
        expect(await startsOffered(s, on(15, 12))).toContain(on(15, 14).toISOString());
        expect(await startsOffered(s, on(22, 12))).not.toContain(on(22, 14).toISOString());
        expect((await hold(s, ana.id, on(15, 14))).booking.status).toBe('HELD');

        // Paused, the calendar cannot be trusted: no time is offered or held.
        const manager = await ctxOf(T1, user.manager);
        const version = (await prisma.crmChannelConnection.findUniqueOrThrow({ where: { id: s.calendarId } })).version;
        await updateCrmChannelConnection(manager, s.calendarId, { expectedVersion: version, syncPaused: true });
        const paused = await listCrmBookingSlots(await ctxOf(T1, user.seller), s.scheduleId, { fromDate: localDate(on(9, 12)), days: 1 });
        expect(paused).toMatchObject({ state: 'CALENDAR_NOT_FRESH', freshness: { state: 'UNAVAILABLE', reason: 'PAUSED' }, slots: [] });
        expect(await reasonOf(hold(s, ana.id, on(9, 9)))).toEqual({ status: 409, reason: 'CRM_BOOKING_CALENDAR_NOT_FRESH' });
    });

    it('cancels a hold the calendar has since taken instead of confirming it', async () => {
        const s = await setup();
        const ana = await person();
        const held = await hold(s, ana.id, on(9, 12));
        const seller = await ctxOf(T1, user.seller);
        expect((await listCrmBookings(seller, { scheduleId: s.scheduleId, conflictsOnly: true })).items).toEqual([]);

        await busyFor(s, [{ id: 'clash', startsAt: on(9, 12.5), endsAt: on(9, 13.5) }]);
        const conflicted = await listCrmBookings(seller, { scheduleId: s.scheduleId, conflictsOnly: true });
        expect(conflicted.items.map((b) => [b.id, b.calendarConflict])).toEqual([[held.booking.id, true]]);
        expect((await getCrmBooking(seller, held.booking.id)).calendarConflict).toBe(true);

        expect(await reasonOf(actOnCrmBookingLink(held.confirmLink!.token, {}))).toEqual({ status: 409, reason: 'CRM_BOOKING_CALENDAR_CONFLICT' });
        expect(await bookingRow(held.booking.id)).toMatchObject({ status: 'CANCELLED', cancelledBy: 'SYSTEM', cancelReason: 'CALENDAR_CONFLICT' });
        const replay = await actOnCrmBookingLink(held.confirmLink!.token, {});
        expect(replay).toMatchObject({ replayed: true, view: { booking: { status: 'CANCELLED' } } });
    });

    it('stops offering and holding once the host is off the calendar or the calendar is revoked', async () => {
        const s = await setup();
        const ana = await person();
        const held = await hold(s, ana.id, on(10, 9));
        const confirmed = await actOnCrmBookingLink(held.confirmLink!.token, {});
        const manager = await ctxOf(T1, user.manager);
        const seller = await ctxOf(T1, user.seller);

        const version = (await prisma.crmChannelConnection.findUniqueOrThrow({ where: { id: s.calendarId } })).version;
        await updateCrmChannelConnection(manager, s.calendarId, { expectedVersion: version, assigneeUserIds: [] });
        expect((await listCrmBookingSlots(seller, s.scheduleId, { fromDate: localDate(on(10, 12)) })).state).toBe('HOST_UNAVAILABLE');
        expect(await reasonOf(hold(s, ana.id, on(10, 14)))).toEqual({ status: 409, reason: 'CRM_BOOKING_HOST_UNAVAILABLE' });
        const move = confirmed.links.find((l) => l.purpose === 'RESCHEDULE')!.token;
        expect(await reasonOf(actOnCrmBookingLink(move, { startsAt: on(10, 14).toISOString() }))).toEqual({ status: 409, reason: 'CRM_BOOKING_LINK_CLOSED' });

        const v2 = (await prisma.crmChannelConnection.findUniqueOrThrow({ where: { id: s.calendarId } })).version;
        await revokeCrmChannelConnection(manager, s.calendarId, { expectedVersion: v2 });
        expect((await listCrmBookingSlots(seller, s.scheduleId, { fromDate: localDate(on(10, 12)) })).state).toBe('HOST_UNAVAILABLE');
        // The customer can still cancel what was booked.
        const cancel = confirmed.links.find((l) => l.purpose === 'CANCEL')!.token;
        expect((await actOnCrmBookingLink(cancel, {})).view.booking.status).toBe('CANCELLED');
    });
});

describe('a Sofia clock change', () => {
    it('never offers the spring gap, and gives one of two overlapping holds across it', async () => {
        const day = nextSofiaClockChange('spring');
        await at(new Date(`${day(-2)}T10:00:00Z`), async () => {
            const s = await setup();
            const ana = await person();
            const boris = await person('seller2');
            const listing = await listCrmBookingSlots(await ctxOf(T1, user.seller), s.scheduleId, { fromDate: day(0), days: 1 });
            const night = listing.slots.filter((x) => x.startsAt < `${day(0)}T02:00:00.000Z`).map((x) => [x.localTime, x.startsAt]);
            expect(night).toEqual([
                ['00:00', `${day(-1)}T22:00:00.000Z`],
                ['00:30', `${day(-1)}T22:30:00.000Z`],
                ['01:00', `${day(-1)}T23:00:00.000Z`],
                ['01:30', `${day(-1)}T23:30:00.000Z`],
                ['02:00', `${day(0)}T00:00:00.000Z`],
                ['02:30', `${day(0)}T00:30:00.000Z`],
                ['04:00', `${day(0)}T01:00:00.000Z`],
                ['04:30', `${day(0)}T01:30:00.000Z`],
            ]);
            // 02:30 runs to 04:30 on the wall clock (01:30 UTC), so it overlaps 04:00 (01:00 UTC).
            const race = await Promise.allSettled([
                hold(s, ana.id, new Date(`${day(0)}T00:30:00Z`), 'seller'),
                hold(s, boris.id, new Date(`${day(0)}T01:00:00Z`), 'seller2'),
            ]);
            expect(race.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
            expect(race.find((r): r is PromiseRejectedResult => r.status === 'rejected')?.reason).toMatchObject({
                status: 409,
                details: { reason: 'CRM_BOOKING_SLOT_TAKEN' },
            });
        });
    });

    it('offers a repeated autumn time once, and gives one of two overlapping holds across it', async () => {
        const day = nextSofiaClockChange('autumn');
        await at(new Date(`${day(-2)}T10:00:00Z`), async () => {
            const s = await setup();
            const ana = await person();
            const boris = await person('seller2');
            const listing = await listCrmBookingSlots(await ctxOf(T1, user.seller), s.scheduleId, { fromDate: day(0), days: 1 });
            const night = listing.slots
                .filter((x) => x.startsAt >= `${day(-1)}T23:00:00.000Z` && x.startsAt < `${day(0)}T02:30:00.000Z`)
                .map((x) => [x.localTime, x.startsAt]);
            expect(night).toEqual([
                ['02:00', `${day(-1)}T23:00:00.000Z`],
                ['02:30', `${day(-1)}T23:30:00.000Z`],
                ['03:00', `${day(0)}T00:00:00.000Z`],
                ['03:30', `${day(0)}T00:30:00.000Z`],
                ['04:00', `${day(0)}T02:00:00.000Z`],
            ]);
            // The second 03:00 (01:00 UTC) is never a start.
            expect(await reasonOf(hold(s, ana.id, new Date(`${day(0)}T01:00:00Z`)))).toEqual({ status: 409, reason: 'CRM_BOOKING_SLOT_NOT_OFFERED' });
            const race = await Promise.allSettled([
                hold(s, ana.id, new Date(`${day(0)}T00:00:00Z`), 'seller'),
                hold(s, boris.id, new Date(`${day(0)}T00:30:00Z`), 'seller2'),
            ]);
            expect(race.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
            expect(await prisma.crmBooking.count({ where: { tenantId: T1, scheduleId: s.scheduleId } })).toBe(1);
        });
    });
});

describe('after the meeting', () => {
    it('records whether it happened once it has started, once', async () => {
        const s = await setup();
        const ana = await person();
        const seller = await ctxOf(T1, user.seller);
        const held = await hold(s, ana.id, on(11, 9));
        const confirmed = await actOnCrmBookingLink(held.confirmLink!.token, {});
        expect(await reasonOf(recordCrmBookingOutcome(seller, held.booking.id, { expectedVersion: 2, outcome: 'ATTENDED' }))).toEqual({
            status: 409,
            reason: 'CRM_BOOKING_OUTCOME_TOO_EARLY',
        });

        // Moved, some hours ago by the application clock, to a time that has since begun.
        // The schedule's day ends at 24:00 Sofia and a meeting lasts an hour, so a start
        // after 23:00 local is never offered: step further back until the target is one
        // that is (with three hours alone, the test failed every night 23:00-24:00 Sofia).
        const targetFrom = (then: number) => new Date(Math.ceil((then + 30 * MINUTE) / (30 * MINUTE)) * 30 * MINUTE);
        let then = Date.now() - 3 * HOUR;
        while (sofiaMinuteOfDay(targetFrom(then)) > 23 * 60) then -= HOUR;
        const target = targetFrom(then);
        const move = confirmed.links.find((l) => l.purpose === 'RESCHEDULE')!.token;
        await at(new Date(then), () => actOnCrmBookingLink(move, { startsAt: target.toISOString() }));
        const past = await prisma.crmBooking.findFirstOrThrow({ where: { tenantId: T1, rescheduledFromId: held.booking.id } });
        expect(past).toMatchObject({ status: 'CONFIRMED', startsAt: target });

        const view = await getCrmBooking(seller, past.id);
        expect(view.can).toEqual({ cancel: false, recordOutcome: true, issueLinks: false });
        expect(await reasonOf(cancelCrmBooking(seller, past.id, { expectedVersion: past.version }))).toEqual({ status: 409, reason: 'CRM_BOOKING_NOT_CANCELLABLE' });
        const recorded = await recordCrmBookingOutcome(seller, past.id, { expectedVersion: past.version, outcome: 'ATTENDED' });
        expect(recorded).toMatchObject({ replayed: false, booking: { status: 'ATTENDED' } });
        expect((await recordCrmBookingOutcome(seller, past.id, { expectedVersion: past.version, outcome: 'ATTENDED' })).replayed).toBe(true);
        expect(await reasonOf(recordCrmBookingOutcome(seller, past.id, { expectedVersion: past.version + 1, outcome: 'NO_SHOW' }))).toEqual({
            status: 409,
            reason: 'CRM_BOOKING_OUTCOME_RECORDED',
        });
        // Another seller who neither made nor hosts it needs the team key.
        expect(await reasonOf(recordCrmBookingOutcome(await ctxOf(T1, user.seller2), past.id, { expectedVersion: 3, outcome: 'NO_SHOW' }))).toMatchObject({ status: 403 });
    });
});

describe('who may book whom', () => {
    it('books a private person only by their owner, as host', async () => {
        const own = await setup({ host: user.seller });
        const other = await setup();
        const secret = await person('seller', 'PRIVATE');
        expect(await reasonOf(hold(other, secret.id, on(12, 9)))).toEqual({ status: 409, reason: 'CRM_BOOKING_PERSON_PRIVATE' });
        expect(await reasonOf(hold(other, secret.id, on(12, 9), 'seller2'))).toEqual({ status: 404, reason: 'CRM_PERSON_NOT_FOUND' });

        const held = await hold(own, secret.id, on(12, 9));
        expect(held.booking.status).toBe('HELD');
        const seller2 = await ctxOf(T1, user.seller2);
        expect((await listCrmBookings(seller2, { scheduleId: own.scheduleId })).items).toEqual([]);
        expect(await reasonOf(getCrmBooking(seller2, held.booking.id))).toEqual({ status: 404, reason: 'CRM_BOOKING_NOT_FOUND' });
        expect(await reasonOf(cancelCrmBooking(seller2, held.booking.id, { expectedVersion: 1 }))).toEqual({ status: 404, reason: 'CRM_BOOKING_NOT_FOUND' });
        expect((await listCrmBookings(await ctxOf(T1, user.seller), { scheduleId: own.scheduleId })).items.map((b) => b.id)).toEqual([held.booking.id]);
    });

    it('lets a manager set a schedule, refuses a stale or out-of-range change, and keeps a retired one retired', async () => {
        const s = await setup();
        const ana = await person();
        const manager = await ctxOf(T1, user.manager);
        const seller = await ctxOf(T1, user.seller);
        const base = { scheduleLabel: 'Демо', hostUserId: s.hostUserId, connectionId: s.calendarId, timeZone: 'Europe/Sofia', durationMinutes: 30, slotStepMinutes: 30, horizonDays: 14, holdMinutes: 60, weeklyHours: [{ weekday: 1, startMinute: 540, endMinute: 1020 }] };

        expect(await reasonOf(createCrmBookingSchedule(seller, base))).toMatchObject({ status: 403 });
        expect(await reasonOf(createCrmBookingSchedule(manager, { ...base, timeZone: 'Mars/Olympus' }))).toEqual({ status: 400, reason: 'CRM_BOOKING_SCHEDULE_ZONE_INVALID' });
        expect(await reasonOf(createCrmBookingSchedule(manager, { ...base, durationMinutes: 7 }))).toEqual({ status: 400, reason: 'CRM_BOOKING_SCHEDULE_NUMBER_INVALID' });
        expect(await reasonOf(createCrmBookingSchedule(manager, { ...base, holdMinutes: 5 }))).toEqual({ status: 400, reason: 'CRM_BOOKING_SCHEDULE_NUMBER_INVALID' });
        expect(await reasonOf(createCrmBookingSchedule(manager, { ...base, weeklyHours: [{ weekday: 1, startMinute: 540, endMinute: 541 }] }))).toEqual({
            status: 400,
            reason: 'CRM_BOOKING_SCHEDULE_HOURS_INVALID',
        });
        expect(await reasonOf(createCrmBookingSchedule(manager, { ...base, hostUserId: user.seller2 }))).toEqual({ status: 400, reason: 'CRM_BOOKING_HOST_NOT_ELIGIBLE' });
        // A host needs a seat, where CRM is bought by the seat (#6939).
        expect(await withSeatsFor(prisma, manager.tenantId, 'CRM', [user.manager], () => reasonOf(createCrmBookingSchedule(manager, base))))
            .toEqual({ status: 400, reason: 'CRM_PERSON_WITHOUT_SEAT' });

        const v1 = await getCrmBookingSchedule(manager, s.scheduleId);
        const paused = await updateCrmBookingSchedule(manager, s.scheduleId, { expectedVersion: v1.version, status: 'PAUSED' });
        expect(paused).toMatchObject({ status: 'PAUSED', version: v1.version + 1 });
        expect(await reasonOf(updateCrmBookingSchedule(manager, s.scheduleId, { expectedVersion: v1.version, scheduleLabel: 'Друго' }))).toEqual({
            status: 409,
            reason: 'CRM_STALE_VERSION',
        });
        expect((await listCrmBookingSlots(manager, s.scheduleId, { fromDate: localDate(on(13, 12)) })).state).toBe('SCHEDULE_PAUSED');
        // It is not opened again for a host whose seat went, and says so.
        expect(await withSeatsFor(prisma, manager.tenantId, 'CRM', [user.manager], () =>
            reasonOf(updateCrmBookingSchedule(manager, s.scheduleId, { expectedVersion: paused.version, status: 'ACTIVE' })))).toEqual({ status: 400, reason: 'CRM_PERSON_WITHOUT_SEAT' });
        expect(await reasonOf(listCrmBookingSlots(seller, s.scheduleId, {}))).toEqual({ status: 404, reason: 'CRM_BOOKING_SCHEDULE_NOT_FOUND' });
        expect(await reasonOf(hold(s, ana.id, on(13, 9)))).toEqual({ status: 409, reason: 'CRM_BOOKING_SCHEDULE_CLOSED' });
        expect((await listCrmBookingSchedules(seller)).items.map((x) => x.id)).not.toContain(s.scheduleId);
        expect((await listCrmBookingSchedules(manager, { includeInactive: true })).items.map((x) => x.id)).toContain(s.scheduleId);

        const retired = await updateCrmBookingSchedule(manager, s.scheduleId, { expectedVersion: paused.version, status: 'RETIRED' });
        expect(retired.can.manage).toBe(false);
        expect(await reasonOf(updateCrmBookingSchedule(manager, s.scheduleId, { expectedVersion: retired.version, status: 'ACTIVE' }))).toEqual({
            status: 409,
            reason: 'CRM_BOOKING_SCHEDULE_RETIRED',
        });
        await expect(prisma.crmBookingSchedule.update({ where: { id: s.scheduleId }, data: { status: 'ACTIVE', version: { increment: 1 } } })).rejects.toThrow(
            /CRM_BOOKING_SCHEDULE_RETIRED/,
        );
    });
});

describe('isolation', () => {
    it('shows another workspace, one without CRM, and a workspace that opted out nothing', async () => {
        const s = await setup();
        const ana = await person();
        const held = await hold(s, ana.id, on(14, 9));

        const other = await ctxOf(T3, user.owner3);
        expect((await listCrmBookings(other)).items).toEqual([]);
        expect((await listCrmBookingSchedules(other, { includeInactive: true })).items).toEqual([]);
        expect(await reasonOf(getCrmBooking(other, held.booking.id))).toEqual({ status: 404, reason: 'CRM_BOOKING_NOT_FOUND' });
        expect(await reasonOf(listCrmBookingSlots(other, s.scheduleId, {}))).toEqual({ status: 404, reason: 'CRM_BOOKING_SCHEDULE_NOT_FOUND' });
        expect(
            await reasonOf(holdCrmBooking(other, { scheduleId: s.scheduleId, personId: ana.id, startsAt: on(14, 12).toISOString(), commandId: command() })),
        ).toEqual({ status: 404, reason: 'CRM_BOOKING_SCHEDULE_NOT_FOUND' });
        const seen = await asAppUser(T3, async (tx) => ({
            bookings: await tx.crmBooking.count(),
            links: await tx.crmBookingLink.count(),
            schedules: await tx.crmBookingSchedule.count(),
        }));
        expect(seen).toEqual({ bookings: 0, links: 0, schedules: 0 });

        expect(await reasonOf(listCrmBookings(await ctxOf(T2, user.owner2)))).toMatchObject({ status: 404 });

        await prisma.tenantModuleOptOut.create({ data: { tenantId: T1, module: 'CRM' } });
        try {
            expect(await reasonOf(readCrmBookingLink(held.confirmLink!.token))).toEqual({ status: 404, reason: 'CRM_BOOKING_LINK_NOT_FOUND' });
            expect(await reasonOf(actOnCrmBookingLink(held.confirmLink!.token, {}))).toEqual({ status: 404, reason: 'CRM_BOOKING_LINK_NOT_FOUND' });
            expect(await reasonOf(listCrmBookingSlots(await ctxOf(T1, user.seller), s.scheduleId, {}))).toMatchObject({ status: 404 });
        } finally {
            await prisma.tenantModuleOptOut.deleteMany({ where: { tenantId: T1, module: 'CRM' } });
        }
        expect((await readCrmBookingLink(held.confirmLink!.token)).can.confirm).toBe(true);
    });
});

describe('the database', () => {
    it('refuses an overlap, a changed time, a spent link and a delete, whoever writes', async () => {
        const s = await setup();
        const ana = await person();
        const held = await hold(s, ana.id, on(16, 9));
        const row = await bookingRow(held.booking.id);
        await expect(
            prisma.crmBooking.create({
                data: {
                    tenantId: T1,
                    scheduleId: s.scheduleId,
                    hostUserId: s.hostUserId,
                    personId: ana.id,
                    startsAt: on(16, 9.5),
                    endsAt: on(16, 10.5),
                    blockedFrom: on(16, 9.5),
                    blockedUntil: on(16, 10.5),
                    timeZone: 'Europe/Sofia',
                    status: 'HELD',
                    holdExpiresAt: on(16, 9),
                    commandId: command(),
                    createdByUserId: user.seller,
                },
            }),
        ).rejects.toThrow(/CrmBooking_host_no_overlap|23P01|exclusion/);
        await expect(prisma.crmBooking.update({ where: { id: row.id }, data: { startsAt: on(16, 8), version: { increment: 1 } } })).rejects.toThrow(/CRM_BOOKING_FROZEN/);
        await expect(prisma.crmBooking.update({ where: { id: row.id }, data: { status: 'EXPIRED', version: { increment: 1 } } })).rejects.toThrow(/CRM_BOOKING_HOLD_STANDS/);
        await expect(prisma.crmBooking.update({ where: { id: row.id }, data: { status: 'ATTENDED', version: { increment: 1 } } })).rejects.toThrow(/CRM_BOOKING_STATUS/);

        await actOnCrmBookingLink(held.confirmLink!.token, {});
        const link = await prisma.crmBookingLink.findFirstOrThrow({ where: { bookingId: row.id, linkPurpose: 'CONFIRM' } });
        await expect(prisma.crmBookingLink.update({ where: { id: link.id }, data: { revokedAt: new Date() } })).rejects.toThrow(/CRM_BOOKING_LINK_SPENT/);
        await expect(prisma.crmBooking.update({ where: { id: row.id }, data: { status: 'ATTENDED', outcomeAt: new Date(), outcomeByUserId: user.seller, version: { increment: 1 } } })).rejects.toThrow(
            /CRM_BOOKING_NOT_STARTED/,
        );

        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`DELETE FROM "CrmBooking" WHERE "id" = $1`, row.id))).rejects.toThrow(/permission denied/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`DELETE FROM "CrmBookingLink" WHERE "id" = $1`, link.id))).rejects.toThrow(/permission denied/);
        expect(await asAppUser(T1, (tx) => tx.crmBooking.count({ where: { id: row.id } }))).toBe(1);
    });
});
