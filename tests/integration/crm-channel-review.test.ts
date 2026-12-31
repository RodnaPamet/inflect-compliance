/**
 * P08.H — CRM MAILBOX AND CALENDAR: THE HARDENING REVIEW (Inflect Business),
 * against the real database with row-level security live, through the
 * synthetic provider only. No real mailbox or calendar is contacted.
 *
 * The review's gate, challenge, drills and recovery, end to end, in a
 * workspace holding CRM and nothing else (GRC, Audit and ERP off):
 *
 *   - the gate: three copies of one mail event and of one calendar change,
 *     arriving by three paths (one read, a later read, a read after the
 *     cursor expired) and the same job run three times at once, make one
 *     message and one event at the provider's latest revision; four holds
 *     racing across the Sofia spring change, and two confirmations of one
 *     link, make at most one active booking per time; revocation, before the
 *     job or while it reads, stops the read; cancelling one occurrence of a
 *     weekly series that crosses the clock change frees that week only;
 *   - the challenge: the calendar and the inbox disagree (a customer's mail
 *     never moves a booking, a calendar that later takes a booked time flags
 *     it without cancelling it, a paused or revoked calendar stops new holds
 *     while the inbox keeps reading, and a revoked inbox leaves bookings and
 *     slots alone); a hold lapses while its confirmation is in flight; a
 *     delayed calendar change arrives after a cancellation; the inbox
 *     delegate is taken off the mailbox with a reply queued;
 *   - the drills: a read that fails part way, retried and recovered; private
 *     mail; a suppressed recipient; a send nobody knows the outcome of;
 *   - the recovery rehearsal: synchronisation paused, then both grants
 *     revoked, permitted links kept, cached content removed, manual entry
 *     still available, and a new calendar connected for the same host;
 *   - a person demoted between reading and acting, refused at the next
 *     request, a host included, whose customer links then open nothing;
 *   - the real routes with a workspace key where CRM is held alone, and every
 *     P08 route, usecase, public link and job refused where it is not, a
 *     workspace that switches CRM off included.
 */
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';
import { PrismaClient, Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { nextSofiaClockChange } from '../helpers/sofia-clock-change';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { readModuleJobAdmission } from '@/lib/server/module-grants.server';
import { MODULE_NOT_GRANTED } from '@/lib/modules/gate';
import type { RequestContext } from '@/app-layer/types';
import type { ChannelCalendarEvent } from '@/lib/crm/channels/contract';
import { syntheticChannelAdapter } from '@/lib/crm/channels/synthetic';
import { dispatchModuleOutbox } from '@/app-layer/jobs/module-outbox-dispatch';
import { executorRegistry } from '@/app-layer/jobs/executor-registry';
import type { ModuleEventJobPayload } from '@/app-layer/automation/module-outbox';
import {
    checkCrmChannelConnection,
    createCrmChannelConnection,
    getCrmChannelConnection,
    listCrmChannelConnections,
    revokeCrmChannelConnection,
    updateCrmChannelConnection,
} from '@/app-layer/usecases/crm/channel-connections';
import { requestCrmChannelSync } from '@/app-layer/usecases/crm/channel-sync';
import { syncCrmMailbox } from '@/app-layer/usecases/crm/mail-sync';
import * as calendarSync from '@/app-layer/usecases/crm/calendar-sync';
import {
    assignCrmMailThread,
    closeCrmMailThread,
    getCrmMailThread,
    linkCrmMailThread,
    listCrmInboxMailboxes,
    listCrmMailThreads,
    reopenCrmMailThread,
    shareCrmMailThread,
    unlinkCrmMailThread,
} from '@/app-layer/usecases/crm/mail-threads';
import { cancelCrmMailReply, queueCrmMailReply, resolveCrmMailReply } from '@/app-layer/usecases/crm/mail-replies';
import { recordCrmConsentWithdrawal } from '@/app-layer/usecases/crm/consent';
import { createCrmPerson } from '@/app-layer/usecases/crm/people';
import { createCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { addCrmNote, listCrmTimeline } from '@/app-layer/usecases/crm/timeline';
import { searchCrm } from '@/app-layer/usecases/crm/search';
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
import * as channelsRoute from '@/app/api/t/[tenantSlug]/admin/crm/channels/route';
import * as channelRoute from '@/app/api/t/[tenantSlug]/admin/crm/channels/[connectionId]/route';
import * as channelCheckRoute from '@/app/api/t/[tenantSlug]/admin/crm/channels/[connectionId]/check/route';
import * as channelRevokeRoute from '@/app/api/t/[tenantSlug]/admin/crm/channels/[connectionId]/revoke/route';
import * as channelSyncRoute from '@/app/api/t/[tenantSlug]/admin/crm/channels/[connectionId]/sync/route';
import * as adminSchedulesRoute from '@/app/api/t/[tenantSlug]/admin/crm/booking-schedules/route';
import * as adminScheduleRoute from '@/app/api/t/[tenantSlug]/admin/crm/booking-schedules/[scheduleId]/route';
import * as schedulesRoute from '@/app/api/t/[tenantSlug]/crm/booking-schedules/route';
import * as scheduleRoute from '@/app/api/t/[tenantSlug]/crm/booking-schedules/[scheduleId]/route';
import * as slotsRoute from '@/app/api/t/[tenantSlug]/crm/booking-schedules/[scheduleId]/slots/route';
import * as bookingsRoute from '@/app/api/t/[tenantSlug]/crm/bookings/route';
import * as bookingRoute from '@/app/api/t/[tenantSlug]/crm/bookings/[bookingId]/route';
import * as bookingCancelRoute from '@/app/api/t/[tenantSlug]/crm/bookings/[bookingId]/cancel/route';
import * as bookingLinksRoute from '@/app/api/t/[tenantSlug]/crm/bookings/[bookingId]/links/route';
import * as bookingOutcomeRoute from '@/app/api/t/[tenantSlug]/crm/bookings/[bookingId]/outcome/route';
import * as replyCancelRoute from '@/app/api/t/[tenantSlug]/crm/inbox/replies/[replyId]/cancel/route';
import * as replyResolveRoute from '@/app/api/t/[tenantSlug]/crm/inbox/replies/[replyId]/resolve/route';
import * as threadsRoute from '@/app/api/t/[tenantSlug]/crm/inbox/threads/route';
import * as threadRoute from '@/app/api/t/[tenantSlug]/crm/inbox/threads/[threadId]/route';
import * as threadAssignRoute from '@/app/api/t/[tenantSlug]/crm/inbox/threads/[threadId]/assign/route';
import * as threadCloseRoute from '@/app/api/t/[tenantSlug]/crm/inbox/threads/[threadId]/close/route';
import * as threadLinkRoute from '@/app/api/t/[tenantSlug]/crm/inbox/threads/[threadId]/link/route';
import * as threadReopenRoute from '@/app/api/t/[tenantSlug]/crm/inbox/threads/[threadId]/reopen/route';
import * as threadRepliesRoute from '@/app/api/t/[tenantSlug]/crm/inbox/threads/[threadId]/replies/route';
import * as threadShareRoute from '@/app/api/t/[tenantSlug]/crm/inbox/threads/[threadId]/share/route';
import * as threadUnlinkRoute from '@/app/api/t/[tenantSlug]/crm/inbox/threads/[threadId]/unlink/route';
import * as publicLinkRoute from '@/app/api/crm-booking/[token]/route';
import * as controlsRoute from '@/app/api/t/[tenantSlug]/controls/route';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

/** Digits only, so no fixture name can spell a word another suite matches on. */
const SUITE = randomUUID().replace(/[^0-9]/g, '').slice(0, 8).padEnd(8, '0');
/** EXPLICIT mode, CRM granted, nothing else. */
const ORG_X = `cqchr-x-${SUITE}`;
/** Legacy mode, nothing granted. */
const ORG_L = `cqchr-l-${SUITE}`;
/** CRM and the Platform; GRC, Audit and ERP off (flagged for ERP too, so the refusal is the grant's). */
const ALONE = `cqchr-1-${SUITE}`;
/** A second workspace of that organization, which opts out of CRM part way through and back in. */
const SWITCHED = `cqchr-2-${SUITE}`;
/** A legacy workspace flagged for CRM whose organization holds no grant. */
const LEGACY = `cqchr-3-${SUITE}`;
const TENANTS = [ALONE, SWITCHED, LEGACY];

const saved = { crm: process.env.MODULE_PREVIEW_CRM_TENANTS, erp: process.env.MODULE_PREVIEW_ERP_TENANTS };
const orgId: Record<string, string> = {};
/** ALONE's people: the owner and the managers manage the team; the sellers and the host sell. */
const user = { owner: '', manager: '', lateManager: '', seller: '', seller2: '', host: '' };
type Person = keyof typeof user;
/** Each workspace's owner (ALONE's is `user.owner`) and workspace key. */
const owner: Record<string, string> = {};
const key: Record<string, string> = {};

async function ctxOf(tenantId: string, userId: string = owner[tenantId]): Promise<RequestContext> {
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

/** ALONE's named person, or another workspace's owner, who does everything there. */
const who = (tenantId: string, as: Person) => (tenantId === ALONE ? user[as] : owner[tenantId]);
const as = (tenantId: string, p: Person) => ctxOf(tenantId, who(tenantId, p));

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

/** One request to a real route handler, as an API client sends it. */
async function call(
    handler: unknown,
    method: string,
    path: string,
    params: Record<string, string>,
    opts: { key?: string; body?: unknown } = {},
): Promise<Response> {
    const headers = new Headers();
    if (opts.key) headers.set('authorization', `Bearer ${opts.key}`);
    let body: BodyInit | undefined;
    if (opts.body !== undefined) {
        headers.set('content-type', 'application/json');
        body = JSON.stringify(opts.body);
    }
    const req = new NextRequest(`http://localhost${path}`, { method, headers, body });
    return (handler as Handler)(req, { params: Promise.resolve(params) });
}

const command = () => `cmd-${randomUUID()}`;
const HOUR = 3_600_000;
const MINUTE = 60_000;
let seq = 0;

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
const localDate = (instant: Date) => sofiaDate.format(instant);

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

/** The wall clock, whatever the application clock says. */
const realNow = () => performance.timeOrigin + performance.now();

async function sleepUntil(instant: number): Promise<void> {
    const wait = instant - realNow();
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

interface Channel {
    tenantId: string;
    id: string;
    address: string;
}

const versionOf = async (c: Channel) =>
    (await prisma.crmChannelConnection.findUniqueOrThrow({ where: { id: c.id }, select: { version: true } })).version;

/** A synthetic mailbox or calendar, its members named, a mailbox keeping bodies and sending replies. */
async function connect(
    tenantId: string,
    kind: 'MAILBOX' | 'CALENDAR',
    opts: { address?: string; members?: string[]; content?: boolean; reply?: boolean } = {},
): Promise<Channel> {
    const manager = await as(tenantId, 'manager');
    const address = opts.address ?? `desk${++seq}@sales-${SUITE}.example.test`;
    const created = await createCrmChannelConnection(manager, {
        kind,
        provider: 'SYNTHETIC',
        connectionLabel: `${kind === 'MAILBOX' ? 'Поща' : 'Календар'} ${SUITE} ${++seq}`,
        channelAddress: address,
    });
    const members = opts.members ?? (tenantId === ALONE ? [user.manager, user.seller, user.seller2, user.host] : [owner[tenantId]]);
    await updateCrmChannelConnection(manager, created.id, {
        expectedVersion: created.version,
        assigneeUserIds: members,
        ...(kind === 'MAILBOX' ? { content: opts.content ?? true, reply: opts.reply ?? opts.content ?? true } : {}),
    });
    return { tenantId, id: created.id, address };
}

const places = new Map<string, number>();
const place = (c: Channel) => {
    const next = (places.get(c.id) ?? 0) + 1;
    places.set(c.id, next);
    return next;
};

interface Mail {
    id: string;
    thread: string;
    sender?: string;
    subject?: string;
    body?: string;
}

const customerAddress = (name: string) => `${name}@client-${SUITE}.example.test`;

/** Put inbound messages in the synthetic mailbox, in order. */
async function deliver(c: Channel, messages: Mail[]): Promise<void> {
    for (const m of messages) {
        const at = place(c);
        await prisma.crmChannelFixtureMessage.create({
            data: {
                tenantId: c.tenantId,
                connectionId: c.id,
                seq: at,
                providerMessageId: m.id,
                providerThreadId: m.thread,
                direction: 'INBOUND',
                fixtureSender: m.sender ?? customerAddress('someone'),
                fixtureRecipients: [c.address],
                fixtureSubject: m.subject ?? `Запитване ${m.thread}`,
                fixtureBody: m.body ?? `Body of ${m.id}`,
                fixtureSentAt: new Date(Date.UTC(2026, 11, 1, 9, at % 59)),
            },
        });
    }
}

type Change = Partial<ChannelCalendarEvent> & { id: string; version?: number };

/** Put event changes in the synthetic calendar, in order. */
async function change(c: Channel, changes: Change[]): Promise<void> {
    for (const e of changes) {
        await prisma.crmChannelFixtureEvent.create({
            data: {
                tenantId: c.tenantId,
                connectionId: c.id,
                seq: place(c),
                providerEventId: e.id,
                providerVersion: e.version ?? 1,
                status: e.status ?? 'BUSY',
                startsAt: e.startsAt!,
                endsAt: e.endsAt!,
                timeZone: e.recurrence ? (e.timeZone ?? 'Europe/Sofia') : null,
                recurrenceFrequency: e.recurrence?.frequency ?? null,
                recurrenceInterval: e.recurrence?.interval ?? null,
                recurrenceCount: e.recurrence?.count ?? null,
                recurrenceUntil: e.recurrence?.until ?? null,
                seriesEventId: e.seriesEventId ?? null,
                originalStartsAt: e.originalStartsAt ?? null,
            },
        });
    }
}

/** Every payload the dispatcher published, by outbox event: a later job finds an earlier publication. */
const published = new Map<string, { jobName: string; payload: ModuleEventJobPayload }>();

async function dispatch(tenantId: string): Promise<void> {
    await dispatchModuleOutbox(
        { tenantId },
        {
            isConsumer: async (jobName: string) => executorRegistry.has(jobName),
            publish: async (jobName: string, payload: ModuleEventJobPayload) => {
                published.set(payload.outboxEventId, { jobName, payload });
            },
        },
    );
}

/** The newest published payload of `jobName` for `entityId`. */
function payloadFor(jobName: string, entityId: string): ModuleEventJobPayload {
    const ours = [...published.values()].filter((p) => p.jobName === jobName && p.payload.entityId === entityId);
    expect(ours.length).toBeGreaterThan(0);
    return ours[ours.length - 1].payload;
}

/** A manager asks for a read, the outbox publishes it, and the worker runs it, as in production. */
async function syncByJob(c: Channel) {
    const asked = await requestCrmChannelSync(await as(c.tenantId, 'manager'), c.id);
    expect(asked.requested).toBe(true);
    await dispatch(c.tenantId);
    const payload = payloadFor('crm-channel-sync', c.id);
    const result = await executorRegistry.execute('crm-channel-sync', payload);
    return { result, payload, outcome: (result.details as { outcome?: string } | undefined)?.outcome };
}

/** Publish the outbox and run the send job for one reply, as the worker would. */
async function runReplySend(tenantId: string, replyId: string) {
    await dispatch(tenantId);
    const payload = payloadFor('crm-mail-reply-send', replyId);
    const result = await executorRegistry.execute('crm-mail-reply-send', payload);
    return { result, payload, outcome: (result.details as { outcome?: string } | undefined)?.outcome };
}

/** A schedule for the host on a calendar, open every hour of every day, an hour long, every half hour. */
async function schedule(c: Channel, hostUserId: string, rules: Partial<CrmBookingScheduleCreateInput> = {}) {
    return createCrmBookingSchedule(await as(c.tenantId, 'manager'), {
        scheduleLabel: `Среща ${++seq}`,
        hostUserId,
        connectionId: c.id,
        timeZone: 'Europe/Sofia',
        durationMinutes: 60,
        slotStepMinutes: 30,
        horizonDays: 30,
        holdMinutes: 60,
        weeklyHours: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, startMinute: 0, endMinute: 1440 })),
        ...rules,
    });
}

async function person(tenantId: string, opts: { by?: Person; name?: string; address?: string; visibility?: 'TEAM' | 'PRIVATE' } = {}) {
    const n = ++seq;
    return createCrmPerson(await as(tenantId, opts.by ?? 'seller'), {
        fullName: opts.name ?? `Клиент Тестов ${n}`,
        email: opts.address ?? customerAddress(`client${n}`),
        visibility: opts.visibility ?? 'TEAM',
    });
}

async function hold(tenantId: string, scheduleId: string, personId: string, startsAt: Date, by: Person = 'seller', commandId = command()) {
    return holdCrmBooking(await as(tenantId, by), { scheduleId, personId, startsAt: startsAt.toISOString(), commandId });
}

/** A hold confirmed through the customer's link: the booking and its manage links. */
async function booked(tenantId: string, scheduleId: string, personId: string, startsAt: Date, by: Person = 'seller') {
    const held = await hold(tenantId, scheduleId, personId, startsAt, by);
    const done = await actOnCrmBookingLink(held.confirmLink!.token, {});
    expect(done).toMatchObject({ replayed: false, view: { booking: { status: 'CONFIRMED' } } });
    const link = (purpose: 'RESCHEDULE' | 'CANCEL') => done.links.find((l) => l.purpose === purpose)!.token;
    return { id: held.booking.id, confirm: held.confirmLink!.token, reschedule: link('RESCHEDULE'), cancel: link('CANCEL') };
}

async function startsOffered(tenantId: string, scheduleId: string, day: Date, days = 1): Promise<string[]> {
    const listing = await listCrmBookingSlots(await as(tenantId, 'seller'), scheduleId, { fromDate: localDate(day), days });
    expect(listing.state).toBe('OPEN');
    return listing.slots.map((x) => x.startsAt);
}

const bookingRow = (id: string) => prisma.crmBooking.findUniqueOrThrow({ where: { id } });

/** Pairs of the host's taking bookings whose blocked times overlap: the evidence that at most one is active. */
async function activeOverlaps(tenantId: string, hostUserId: string): Promise<number> {
    const [row] = await prisma.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n
           FROM "CrmBooking" a
           JOIN "CrmBooking" b ON b."tenantId" = a."tenantId" AND b."hostUserId" = a."hostUserId" AND a.id < b.id
          WHERE a."tenantId" = $1 AND a."hostUserId" = $2
            AND a.status::text IN ('HELD', 'CONFIRMED', 'ATTENDED', 'NO_SHOW')
            AND b.status::text IN ('HELD', 'CONFIRMED', 'ATTENDED', 'NO_SHOW')
            AND tsrange(a."blockedFrom", a."blockedUntil", '[)') && tsrange(b."blockedFrom", b."blockedUntil", '[)')`,
        tenantId,
        hostUserId,
    );
    return row.n;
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

async function setRole(tenantId: string, userId: string, role: Role): Promise<void> {
    await prisma.tenantMembership.updateMany({ where: { tenantId, userId }, data: { role } });
}

afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
});

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    process.env.MODULE_PREVIEW_ERP_TENANTS = TENANTS.join(',');
    orgId[ORG_X] = (await prisma.organization.create({ data: { name: ORG_X, slug: ORG_X, modulePolicy: 'EXPLICIT' } })).id;
    orgId[ORG_L] = (await prisma.organization.create({ data: { name: ORG_L, slug: ORG_L } })).id;
    await prisma.organizationModuleGrant.create({ data: { organizationId: orgId[ORG_X], module: 'CRM' } });
    const orgOf: Record<string, string> = { [ALONE]: ORG_X, [SWITCHED]: ORG_X, [LEGACY]: ORG_L };
    for (const k of Object.keys(user) as Person[]) {
        const email = `cqchr-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CQCHR ${k}` } })).id;
    }
    for (const t of TENANTS) {
        await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId[orgOf[t]] } });
        if (t === ALONE) owner[t] = user.owner;
        else {
            const email = `${t}-owner@example.test`;
            owner[t] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `Owner ${t}` } })).id;
        }
        await prisma.tenantMembership.create({ data: { tenantId: t, userId: owner[t], role: Role.OWNER } });
        const { plaintext, keyHash, keyPrefix } = generateApiKey();
        await prisma.tenantApiKey.create({ data: { tenantId: t, name: `cqchr-${SUITE}`, keyPrefix, keyHash, scopes: ['*'], createdById: owner[t] } });
        key[t] = plaintext;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: ALONE, userId: user.manager, role: Role.ADMIN },
            { tenantId: ALONE, userId: user.lateManager, role: Role.ADMIN },
            { tenantId: ALONE, userId: user.seller, role: Role.EDITOR },
            { tenantId: ALONE, userId: user.seller2, role: Role.EDITOR },
            { tenantId: ALONE, userId: user.host, role: Role.EDITOR },
        ],
    });
});

afterAll(async () => {
    for (const [name, value] of [
        ['MODULE_PREVIEW_CRM_TENANTS', saved.crm],
        ['MODULE_PREVIEW_ERP_TENANTS', saved.erp],
    ] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.moduleOutboxEvent.deleteMany(inTenants);
    await prisma.crmMailReply.deleteMany(inTenants);
    await prisma.crmMailMessage.deleteMany(inTenants);
    await prisma.crmMailThread.deleteMany(inTenants);
    await prisma.crmChannelFixtureMessage.deleteMany(inTenants);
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
    await prisma.crmIdentifier.deleteMany(inTenants);
    await prisma.crmPerson.deleteMany(inTenants);
    await prisma.crmAccount.deleteMany(inTenants);
    await prisma.tenantApiKey.deleteMany(inTenants);
    await prisma.tenantModuleOptOut.deleteMany(inTenants);
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.user.deleteMany({ where: { id: { in: TENANTS.map((t) => `sys_${t}`) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    const userIds = [...new Set([...Object.values(user), ...Object.values(owner)])];
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});

describe('the gate', () => {
    it('makes one message of three copies of one mail event, whatever path each arrives by, and of one job run three times at once', async () => {
        const box = await connect(ALONE, 'MAILBOX');
        // GRC, Audit and ERP are off here: the workspace holds CRM alone.
        expect((await as(ALONE, 'manager')).heldModules).toEqual(['CRM']);

        // The first copy, read by a job.
        await deliver(box, [{ id: 'evt-1', thread: 'thr-1' }]);
        const first = await syncByJob(box);
        expect(first.outcome).toBe('SYNCED');
        // The second copy, read by the next job, beside a new message.
        await deliver(box, [{ id: 'evt-1', thread: 'thr-1' }, { id: 'evt-2', thread: 'thr-1' }]);
        expect((await syncByJob(box)).outcome).toBe('SYNCED');
        // The provider forgets its history: the cursor expires, and the third copy is read from the start.
        await prisma.crmChannelFixtureMessage.deleteMany({ where: { tenantId: ALONE, connectionId: box.id } });
        places.set(box.id, 20);
        await deliver(box, [{ id: 'evt-1', thread: 'thr-1' }]);
        expect((await syncByJob(box)).outcome).toBe('SYNCED');
        expect(await syncCrmMailbox(await as(ALONE, 'manager'), box.id)).toMatchObject({ outcome: 'SYNCED', messagesAdded: 0 });

        // The same published job, run three times at once: one run applies it, the others find it applied.
        await deliver(box, [{ id: 'evt-3', thread: 'thr-1' }]);
        await requestCrmChannelSync(await as(ALONE, 'manager'), box.id);
        await dispatch(ALONE);
        const payload = payloadFor('crm-channel-sync', box.id);
        const runs = await Promise.all([1, 2, 3].map(() => executorRegistry.execute('crm-channel-sync', payload)));
        const outcomes = runs.map((r) => (r.details as { outcome: string }).outcome);
        expect(outcomes.filter((o) => o !== 'ALREADY_CONSUMED')).toHaveLength(1);

        // Provider ids against what CRM holds: each id once, in one conversation.
        const messages = await prisma.crmMailMessage.findMany({ where: { tenantId: ALONE, connectionId: box.id }, select: { providerMessageId: true, threadId: true } });
        expect(messages.map((m) => m.providerMessageId).sort()).toEqual(['evt-1', 'evt-2', 'evt-3']);
        expect(new Set(messages.map((m) => m.threadId)).size).toBe(1);
        const thread = await prisma.crmMailThread.findFirstOrThrow({ where: { tenantId: ALONE, connectionId: box.id } });
        expect(thread).toMatchObject({ providerThreadId: 'thr-1', messageCount: 3 });
        expect(await prisma.crmMailThread.count({ where: { tenantId: ALONE, connectionId: box.id } })).toBe(1);
        // No P08 read writes a timeline entry: the conversation is the activity.
        expect(await prisma.crmTimelineEvent.count({ where: { tenantId: ALONE } })).toBe(0);
    });

    it('makes one event at the latest revision of three copies of one calendar change and a delayed older one', async () => {
        const cal = await connect(ALONE, 'CALENDAR', { members: [user.host] });
        const start = on(5, 9);
        const end = on(5, 10);
        await change(cal, [{ id: 'standup', startsAt: start, endsAt: end }]);
        expect((await syncByJob(cal)).outcome).toBe('SYNCED');
        await change(cal, [
            { id: 'standup', startsAt: start, endsAt: end },
            { id: 'standup', version: 2, startsAt: on(5, 11), endsAt: on(5, 12) },
        ]);
        expect((await syncByJob(cal)).outcome).toBe('SYNCED');
        // The provider forgets its history, and the delayed revision 1 arrives after revision 2.
        await prisma.crmChannelFixtureEvent.deleteMany({ where: { tenantId: ALONE, connectionId: cal.id } });
        places.set(cal.id, 20);
        await change(cal, [
            { id: 'standup', version: 2, startsAt: on(5, 11), endsAt: on(5, 12) },
            { id: 'standup', startsAt: start, endsAt: end },
        ]);
        expect((await syncByJob(cal)).outcome).toBe('SYNCED');

        const events = await prisma.crmCalendarEvent.findMany({ where: { tenantId: ALONE, connectionId: cal.id } });
        expect(events.map((e) => [e.providerEventId, e.providerVersion, e.startsAt.toISOString(), e.status])).toEqual([
            ['standup', 2, on(5, 11).toISOString(), 'BUSY'],
        ]);
        // The provider's latest revision of each id, read from the provider's own list.
        const latest = await prisma.crmChannelFixtureEvent.groupBy({ by: ['providerEventId'], where: { connectionId: cal.id }, _max: { providerVersion: true } });
        expect(latest.map((l) => [l.providerEventId, l._max.providerVersion])).toEqual([['standup', 2]]);
    });

    it('gives four holds racing across the Sofia spring change at most one booking per time, and one confirmation per link', async () => {
        const day = nextSofiaClockChange('spring');
        await at(new Date(`${day(-2)}T10:00:00Z`), async () => {
            const cal = await connect(ALONE, 'CALENDAR', { members: [user.host] });
            expect((await syncByJob(cal)).outcome).toBe('SYNCED');
            const s = await schedule(cal, user.host);
            const people = await Promise.all([1, 2, 3, 4].map(() => person(ALONE)));
            // 02:00, 02:30 (twice) and 04:00 local: 02:30 runs to 04:30 on the wall clock, so it overlaps both neighbours.
            const starts = [`${day(0)}T00:00:00Z`, `${day(0)}T00:30:00Z`, `${day(0)}T00:30:00Z`, `${day(0)}T01:00:00Z`];
            const race = await Promise.allSettled(
                starts.map((iso, i) => hold(ALONE, s.id, people[i].id, new Date(iso), i % 2 === 0 ? 'seller' : 'seller2')),
            );
            const won = race.flatMap((r, i) => (r.status === 'fulfilled' ? [starts[i]] : []));
            for (const r of race) {
                if (r.status === 'rejected') expect(r.reason).toMatchObject({ status: 409, details: { reason: 'CRM_BOOKING_SLOT_TAKEN' } });
            }
            expect([[`${day(0)}T00:30:00Z`], [`${day(0)}T00:00:00Z`, `${day(0)}T01:00:00Z`]]).toContainEqual(won.sort());
            expect(await activeOverlaps(ALONE, user.host)).toBe(0);
        });

        // Two confirmations of one link at once: one confirms, the other answers what it did.
        const cal = await connect(ALONE, 'CALENDAR', { members: [user.host] });
        expect((await syncByJob(cal)).outcome).toBe('SYNCED');
        const s = await schedule(cal, user.host);
        const ana = await person(ALONE);
        const held = await hold(ALONE, s.id, ana.id, on(6, 9));
        // The first to claim the link lingers on the calendar read, so the other finds the link unused and waits on its claim.
        const original = calendarSync.readCalendarBusyInTx;
        let reads = 0;
        jest.spyOn(calendarSync, 'readCalendarBusyInTx').mockImplementation(async (...args: Parameters<typeof original>) => {
            if (++reads === 1) await new Promise((r) => setTimeout(r, 400));
            return original(...args);
        });
        const both = await Promise.all([1, 2].map(() => actOnCrmBookingLink(held.confirmLink!.token, {}).catch((e: unknown) => e)));
        expect(reads).toBe(1);
        const fresh = both.filter((b) => (b as { replayed?: boolean }).replayed === false);
        expect(fresh).toHaveLength(1);
        for (const b of both) expect(b).toMatchObject({ view: { booking: { status: 'CONFIRMED' } } });
        expect(await bookingRow(held.booking.id)).toMatchObject({ status: 'CONFIRMED', version: 2 });
        expect(await prisma.crmBookingLink.count({ where: { tenantId: ALONE, bookingId: held.booking.id, linkPurpose: { in: ['RESCHEDULE', 'CANCEL'] } } })).toBe(2);
    });

    it('stops reading once the connection is revoked, before the job runs or while it reads', async () => {
        const manager = await as(ALONE, 'manager');
        // Revoked between the request and the job: the job reads nothing.
        const box = await connect(ALONE, 'MAILBOX');
        await deliver(box, [{ id: 'r-1', thread: 'r' }]);
        expect((await requestCrmChannelSync(manager, box.id)).requested).toBe(true);
        await revokeCrmChannelConnection(manager, box.id, { expectedVersion: await versionOf(box) });
        await dispatch(ALONE);
        const late = await executorRegistry.execute('crm-channel-sync', payloadFor('crm-channel-sync', box.id));
        expect(late.details).toMatchObject({ outcome: 'REVOKED' });
        expect(await prisma.crmMailMessage.count({ where: { tenantId: ALONE, connectionId: box.id } })).toBe(0);
        expect(await reasonOf(requestCrmChannelSync(manager, box.id))).toEqual({ status: 409, reason: 'CRM_CHANNEL_CONNECTION_REVOKED' });
        // A delivery of the same job again reads nothing.
        expect((await executorRegistry.execute('crm-channel-sync', payloadFor('crm-channel-sync', box.id))).details).toMatchObject({ outcome: 'ALREADY_CONSUMED' });

        // Revoked while a calendar is read: the page in hand is not written.
        const cal = await connect(ALONE, 'CALENDAR', { members: [user.host] });
        await change(cal, [{ id: 'busy-1', startsAt: on(7, 9), endsAt: on(7, 10) }]);
        const original = syntheticChannelAdapter.listEvents.bind(syntheticChannelAdapter);
        jest.spyOn(syntheticChannelAdapter, 'listEvents').mockImplementationOnce(async (...args: Parameters<typeof original>) => {
            const page = await original(...args);
            await revokeCrmChannelConnection(manager, cal.id, { expectedVersion: await versionOf(cal) });
            return page;
        });
        expect((await syncByJob(cal)).outcome).toBe('REVOKED');
        expect(await prisma.crmCalendarEvent.count({ where: { tenantId: ALONE, connectionId: cal.id } })).toBe(0);

        // The provider says the grant is gone: the read stops, and nothing is written.
        const gone = await connect(ALONE, 'MAILBOX', { address: `desk${++seq}+revoked@sales-${SUITE}.example.test` });
        await deliver(gone, [{ id: 'g-1', thread: 'g' }]);
        expect((await syncByJob(gone)).outcome).toBe('GRANT_REVOKED');
        expect(await prisma.crmMailMessage.count({ where: { tenantId: ALONE, connectionId: gone.id } })).toBe(0);
    });

    it('frees one cancelled week of a series that crosses the clock change, keeps the others, and lets no older revision undo it', async () => {
        const day = nextSofiaClockChange('spring');
        await at(new Date(`${day(-8)}T10:00:00Z`), async () => {
            const cal = await connect(ALONE, 'CALENDAR', { members: [user.host] });
            const s = await schedule(cal, user.host);
            const ana = await person(ALONE);
            // Every Monday at 10:00 Sofia for four weeks: 08:00Z in winter, 07:00Z from the Monday after the change.
            const weeks = [`${day(-6)}T08:00:00Z`, `${day(1)}T07:00:00Z`, `${day(8)}T07:00:00Z`, `${day(15)}T07:00:00Z`].map((iso) => new Date(iso));
            const hourAfter = (d: Date) => new Date(d.getTime() + HOUR);
            await change(cal, [
                {
                    id: 'weekly',
                    startsAt: weeks[0],
                    endsAt: hourAfter(weeks[0]),
                    recurrence: { frequency: 'WEEKLY', interval: 1, count: 4, until: null },
                    timeZone: 'Europe/Sofia',
                },
                { id: 'weekly-wk2', version: 2, status: 'CANCELLED', startsAt: weeks[1], endsAt: hourAfter(weeks[1]), seriesEventId: 'weekly', originalStartsAt: weeks[1] },
                // The exception's older revision, delivered late.
                { id: 'weekly-wk2', version: 1, startsAt: weeks[1], endsAt: hourAfter(weeks[1]), seriesEventId: 'weekly', originalStartsAt: weeks[1] },
            ]);
            expect((await syncByJob(cal)).outcome).toBe('SYNCED');

            for (const [i, week] of weeks.entries()) {
                const offered = await startsOffered(ALONE, s.id, week);
                if (i === 1) expect(offered).toContain(week.toISOString());
                else expect(offered).not.toContain(week.toISOString());
            }
            expect((await hold(ALONE, s.id, ana.id, weeks[1])).booking.status).toBe('HELD');
            expect(await reasonOf(hold(ALONE, s.id, ana.id, weeks[2]))).toEqual({ status: 409, reason: 'CRM_BOOKING_SLOT_TAKEN' });

            // The whole series cancelled: every week is free but the one CRM booked.
            await change(cal, [{ id: 'weekly', version: 2, status: 'CANCELLED', startsAt: weeks[0], endsAt: hourAfter(weeks[0]), recurrence: { frequency: 'WEEKLY', interval: 1, count: 4, until: null }, timeZone: 'Europe/Sofia' }]);
            expect((await syncByJob(cal)).outcome).toBe('SYNCED');
            for (const [i, week] of weeks.entries()) {
                const offered = await startsOffered(ALONE, s.id, week);
                if (i === 1) expect(offered).not.toContain(week.toISOString());
                else expect(offered).toContain(week.toISOString());
            }
        });
    });
});

describe('the challenge: the calendar and the inbox disagree', () => {
    it('never lets the inbox move a booking, flags a booking the calendar later takes, and keeps each side working when the other stops', async () => {
        const manager = await as(ALONE, 'manager');
        const seller = await as(ALONE, 'seller');
        // One address, two connections: the host's calendar and the host's mailbox.
        const address = `host${++seq}@sales-${SUITE}.example.test`;
        const cal = await connect(ALONE, 'CALENDAR', { address, members: [user.host] });
        const box = await connect(ALONE, 'MAILBOX', { address });
        expect((await syncByJob(cal)).outcome).toBe('SYNCED');
        const s = await schedule(cal, user.host);
        const anaAddress = customerAddress(`ana${seq}`);
        const ana = await person(ALONE, { name: 'Ана Клиентова', address: anaAddress });
        const boris = await person(ALONE, { by: 'seller2' });
        const s1 = on(8, 9);
        const s2 = on(8, 12);
        const meeting = await booked(ALONE, s.id, ana.id, s1);

        // The customer writes that she confirms, wants to move and cancels: the inbox reads it, no booking moves.
        await deliver(box, [
            { id: 'ana-1', thread: 'ana', sender: anaAddress, subject: 'Потвърждавам срещата', body: 'Ще дойда в 11:00.' },
            { id: 'ana-2', thread: 'ana', sender: anaAddress, subject: 'Re: Потвърждавам срещата', body: 'Моля, преместете я за 15:00.' },
            { id: 'ana-3', thread: 'ana', sender: anaAddress, subject: 'Re: Потвърждавам срещата', body: 'Отказвам срещата.' },
        ]);
        expect((await syncByJob(box)).outcome).toBe('SYNCED');
        const thread = await prisma.crmMailThread.findFirstOrThrow({ where: { tenantId: ALONE, connectionId: box.id, providerThreadId: 'ana' } });
        expect(thread).toMatchObject({ personId: ana.id, messageCount: 3 });
        expect(await bookingRow(meeting.id)).toMatchObject({ status: 'CONFIRMED', version: 2, startsAt: s1 });
        expect(await prisma.crmBooking.count({ where: { tenantId: ALONE, scheduleId: s.id } })).toBe(1);
        expect(await startsOffered(ALONE, s.id, s1)).not.toContain(s1.toISOString());

        // The calendar later takes the booked hour: the booking stands, flagged, and the hour stays off offer.
        await change(cal, [{ id: 'clash', startsAt: on(8, 9.5), endsAt: on(8, 10.5) }]);
        expect((await syncByJob(cal)).outcome).toBe('SYNCED');
        expect(await bookingRow(meeting.id)).toMatchObject({ status: 'CONFIRMED', version: 2 });
        expect((await getCrmBooking(seller, meeting.id)).calendarConflict).toBe(true);
        expect((await listCrmBookings(seller, { scheduleId: s.id, conflictsOnly: true })).items.map((b) => b.id)).toEqual([meeting.id]);
        const day = await startsOffered(ALONE, s.id, s1);
        for (const h of [8.5, 9, 9.5, 10]) expect(day).not.toContain(on(8, h).toISOString());

        // An hour CRM booked is off offer though the calendar is free there.
        const borisHold = await hold(ALONE, s.id, boris.id, s2, 'seller2');
        expect(await startsOffered(ALONE, s.id, s2)).not.toContain(s2.toISOString());
        expect(await reasonOf(hold(ALONE, s.id, ana.id, s2))).toEqual({ status: 409, reason: 'CRM_BOOKING_SLOT_TAKEN' });

        // The calendar paused: no time is offered or held, the conflict reads unknown, and the inbox still reads.
        await updateCrmChannelConnection(manager, cal.id, { expectedVersion: await versionOf(cal), syncPaused: true });
        const paused = await listCrmBookingSlots(seller, s.id, { fromDate: localDate(on(9, 12)), days: 1 });
        expect(paused).toMatchObject({ state: 'CALENDAR_NOT_FRESH', slots: [] });
        expect(await reasonOf(hold(ALONE, s.id, ana.id, on(9, 9)))).toEqual({ status: 409, reason: 'CRM_BOOKING_CALENDAR_NOT_FRESH' });
        expect((await getCrmBooking(seller, meeting.id)).calendarConflict).toBeNull();
        // A hold taken from fresh busy times may still be confirmed: the customer is not refused for the calendar's pause.
        expect((await actOnCrmBookingLink(borisHold.confirmLink!.token, {})).view.booking.status).toBe('CONFIRMED');
        await deliver(box, [{ id: 'ana-4', thread: 'ana', sender: anaAddress }]);
        expect((await syncByJob(box)).outcome).toBe('SYNCED');
        expect(await prisma.crmMailMessage.count({ where: { tenantId: ALONE, connectionId: box.id } })).toBe(4);

        // Resumed and read again, the calendar is trusted again.
        await updateCrmChannelConnection(manager, cal.id, { expectedVersion: await versionOf(cal), syncPaused: false });
        expect((await syncByJob(cal)).outcome).toBe('SYNCED');
        expect((await getCrmBooking(seller, meeting.id)).calendarConflict).toBe(true);
        expect(await startsOffered(ALONE, s.id, on(9, 12))).toContain(on(9, 9).toISOString());

        // The inbox revoked: its bodies go, the conversation and its link stay, and no booking or slot changes.
        const events = await prisma.crmCalendarEvent.count({ where: { tenantId: ALONE, connectionId: cal.id } });
        await revokeCrmChannelConnection(manager, box.id, { expectedVersion: await versionOf(box) });
        expect(await prisma.crmMailThread.findUniqueOrThrow({ where: { id: thread.id } })).toMatchObject({ personId: ana.id });
        expect(await prisma.crmMailMessage.count({ where: { tenantId: ALONE, connectionId: box.id, messageBody: { not: null } } })).toBe(0);
        expect(await bookingRow(meeting.id)).toMatchObject({ status: 'CONFIRMED', version: 2 });
        expect(await prisma.crmCalendarEvent.count({ where: { tenantId: ALONE, connectionId: cal.id } })).toBe(events);
        expect(await startsOffered(ALONE, s.id, on(9, 12))).toContain(on(9, 9).toISOString());

        // The calendar revoked: the host is off it, nothing new is offered, and the booking stays booked and cancellable.
        await revokeCrmChannelConnection(manager, cal.id, { expectedVersion: await versionOf(cal) });
        expect((await listCrmBookingSlots(seller, s.id, { fromDate: localDate(on(9, 12)) })).state).toBe('HOST_UNAVAILABLE');
        expect(await bookingRow(meeting.id)).toMatchObject({ status: 'CONFIRMED', version: 2 });
        expect((await actOnCrmBookingLink(meeting.cancel, {})).view.booking.status).toBe('CANCELLED');
        expect(await activeOverlaps(ALONE, user.host)).toBe(0);
    });
});

describe('the challenge: a hold lapses while its confirmation is in flight', () => {
    it('refuses the confirmation by the database’s clock, leaves the link unused, and frees the time', async () => {
        const cal = await connect(ALONE, 'CALENDAR', { members: [user.host] });
        expect((await syncByJob(cal)).outcome).toBe('SYNCED');
        const s = await schedule(cal, user.host, { holdMinutes: 15 });
        const ana = await person(ALONE);
        const boris = await person(ALONE, { by: 'seller2' });
        const start = on(10, 9);

        // Held "fifteen minutes ago" by the application clock, so it lapses three seconds from now by the database's.
        const lapse = Date.now() + 3_000;
        const held = await at(new Date(lapse - 15 * MINUTE), () => hold(ALONE, s.id, ana.id, start));
        expect(new Date(held.booking.holdExpiresAt!).getTime()).toBe(lapse);

        // The confirmation starts before the lapse, claims the link, and is still reading the calendar when the hold lapses.
        const entered: number[] = [];
        const original = calendarSync.readCalendarBusyInTx;
        jest.spyOn(calendarSync, 'readCalendarBusyInTx').mockImplementation(async (...args: Parameters<typeof original>) => {
            entered.push(realNow());
            await sleepUntil(lapse + 300);
            return original(...args);
        });
        // The application believes the hold stands throughout; the database does not.
        expect(await reasonOf(at(new Date(lapse - 14 * MINUTE), () => actOnCrmBookingLink(held.confirmLink!.token, {})))).toEqual({
            status: 409,
            reason: 'CRM_BOOKING_HOLD_EXPIRED',
        });
        expect(entered).toHaveLength(1);
        expect(entered[0]).toBeLessThan(lapse);
        jest.restoreAllMocks();

        expect(await bookingRow(held.booking.id)).toMatchObject({ status: 'HELD', confirmedAt: null, version: 1 });
        expect(await prisma.crmBookingLink.findFirstOrThrow({ where: { bookingId: held.booking.id, linkPurpose: 'CONFIRM' } })).toMatchObject({ usedAt: null });
        expect(await prisma.crmBookingLink.count({ where: { bookingId: held.booking.id, linkPurpose: { in: ['RESCHEDULE', 'CANCEL'] } } })).toBe(0);
        expect(await readCrmBookingLink(held.confirmLink!.token)).toMatchObject({ booking: { status: 'EXPIRED' }, can: { confirm: false } });

        // Past the margin, another seller holds the same time; at most one booking is active.
        await sleepUntil(lapse + 5_500);
        expect((await hold(ALONE, s.id, boris.id, start, 'seller2')).booking.status).toBe('HELD');
        expect(await bookingRow(held.booking.id)).toMatchObject({ status: 'EXPIRED' });
        expect(await activeOverlaps(ALONE, user.host)).toBe(0);
    });
});

describe('the challenge: a delayed calendar change arrives after a cancellation', () => {
    it('ignores the older revision, and the cancelled booking cannot come back as booked', async () => {
        const cal = await connect(ALONE, 'CALENDAR', { members: [user.host] });
        const s = await schedule(cal, user.host);
        const ana = await person(ALONE);
        const boris = await person(ALONE, { by: 'seller2' });
        const start = on(11, 9);
        // The host's meeting at that hour was called off (revision 2), so the hour is free.
        await change(cal, [
            { id: 'call', startsAt: start, endsAt: on(11, 10) },
            { id: 'call', version: 2, status: 'CANCELLED', startsAt: start, endsAt: on(11, 10) },
        ]);
        const firstRead = await syncByJob(cal);
        expect(firstRead.outcome).toBe('SYNCED');
        const meeting = await booked(ALONE, s.id, ana.id, start);
        const cancelled = await actOnCrmBookingLink(meeting.cancel, {});
        expect(cancelled).toMatchObject({ replayed: false, view: { booking: { status: 'CANCELLED' } } });

        // The calendar's delayed revision 1 arrives: it is older than what CRM holds, so it changes nothing.
        await change(cal, [{ id: 'call', startsAt: start, endsAt: on(11, 10) }]);
        expect((await syncByJob(cal)).outcome).toBe('SYNCED');
        expect(await prisma.crmCalendarEvent.findFirstOrThrow({ where: { connectionId: cal.id, providerEventId: 'call' } })).toMatchObject({
            providerVersion: 2,
            status: 'CANCELLED',
        });
        expect(await startsOffered(ALONE, s.id, start)).toContain(start.toISOString());
        // The first read's job, delivered again, does nothing.
        expect((await executorRegistry.execute('crm-channel-sync', firstRead.payload)).details).toMatchObject({ outcome: 'ALREADY_CONSUMED' });

        // Every way back to booked is closed: the links replay what they did, the database refuses the move.
        expect(await actOnCrmBookingLink(meeting.cancel, {})).toMatchObject({ replayed: true, view: { booking: { status: 'CANCELLED' } } });
        expect(await actOnCrmBookingLink(meeting.confirm, {})).toMatchObject({ replayed: true, view: { booking: { status: 'CANCELLED' } } });
        expect(await reasonOf(actOnCrmBookingLink(meeting.reschedule, { startsAt: on(11, 12).toISOString() }))).toMatchObject({ status: 404 });
        await expect(
            asAppUser(ALONE, (tx) =>
                tx.$executeRawUnsafe(`UPDATE "CrmBooking" SET status = 'CONFIRMED', version = version + 1 WHERE id = $1`, meeting.id),
            ),
        ).rejects.toThrow(/CRM_BOOKING_STATUS/);
        expect(await bookingRow(meeting.id)).toMatchObject({ status: 'CANCELLED', version: 3 });

        // The hour is free for the next customer, and at most one booking holds it.
        expect((await hold(ALONE, s.id, boris.id, start, 'seller2')).booking.status).toBe('HELD');
        expect(await activeOverlaps(ALONE, user.host)).toBe(0);
    });
});

describe('the challenge: the inbox delegate is taken off the mailbox', () => {
    it('shows the delegate no conversation, sends nothing they wrote, and hands the conversation on', async () => {
        const manager = await as(ALONE, 'manager');
        const send = jest.spyOn(syntheticChannelAdapter, 'sendMail');
        const box = await connect(ALONE, 'MAILBOX');
        const kim = customerAddress(`kim${seq}`);
        await deliver(box, [{ id: 'k-1', thread: 'kim', sender: kim }]);
        expect((await syncByJob(box)).outcome).toBe('SYNCED');
        const seller = await as(ALONE, 'seller');
        const row = await prisma.crmMailThread.findFirstOrThrow({ where: { tenantId: ALONE, connectionId: box.id } });
        const taken = (await assignCrmMailThread(seller, row.id, { expectedVersion: row.version, assigneeUserId: user.seller })).thread;
        const queued = await queueCrmMailReply(seller, taken.id, { body: 'Ще ви се обадя.', commandId: command() });
        expect((await listCrmInboxMailboxes(seller)).map((m) => m.id)).toContain(box.id);
        expect((await listCrmMailThreads(seller, { view: 'mine' })).items.map((t) => t.id)).toContain(taken.id);

        // The manager takes the delegate off the mailbox.
        await updateCrmChannelConnection(manager, box.id, { expectedVersion: await versionOf(box), assigneeUserIds: [user.manager, user.seller2, user.host] });
        const delegate = await as(ALONE, 'seller');
        for (const view of ['inbox', 'mine', 'unassigned', 'all'] as const) {
            expect((await listCrmMailThreads(delegate, { view })).items.filter((t) => t.connectionId === box.id)).toEqual([]);
        }
        expect((await listCrmInboxMailboxes(delegate)).map((m) => m.id)).not.toContain(box.id);
        const after = await prisma.crmMailThread.findUniqueOrThrow({ where: { id: taken.id } });
        expect(after.assigneeUserId).toBeNull();
        expect(await reasonOf(getCrmMailThread(delegate, taken.id))).toEqual({ status: 404, reason: 'CRM_MAIL_THREAD_NOT_FOUND' });
        expect(await reasonOf(assignCrmMailThread(delegate, taken.id, { expectedVersion: after.version, assigneeUserId: user.seller }))).toMatchObject({ status: 404 });
        expect(await reasonOf(queueCrmMailReply(delegate, taken.id, { body: 'x', commandId: command() }))).toMatchObject({ status: 404 });
        const found = await searchCrm(delegate, 'kim');
        expect(Object.keys(found).sort()).toEqual(['accounts', 'deals', 'leads', 'people', 'query', 'truncated']);

        // The reply they wrote is refused when the worker asks again, and nothing is sent.
        const run = await runReplySend(ALONE, queued.reply.id);
        expect(run.outcome).toBe('REFUSED');
        expect(await prisma.crmMailReply.findUniqueOrThrow({ where: { id: queued.reply.id } })).toMatchObject({ status: 'FAILED', outcomeCode: 'AUTHOR_NOT_ALLOWED' });
        expect(send).not.toHaveBeenCalled();

        // Another member takes it and replies once.
        const seller2 = await as(ALONE, 'seller2');
        const handed = (await assignCrmMailThread(seller2, taken.id, { expectedVersion: after.version, assigneeUserId: user.seller2 })).thread;
        const next = await queueCrmMailReply(seller2, handed.id, { body: 'Обаждам се днес.', commandId: command() });
        expect((await runReplySend(ALONE, next.reply.id)).outcome).toBe('SENT');
        expect(send).toHaveBeenCalledTimes(1);
    });
});

describe('the drills', () => {
    it('compares a read that fails part way, its retry and its recovery: each message once', async () => {
        const box = await connect(ALONE, 'MAILBOX', { content: false });
        await prisma.crmChannelFixtureMessage.createMany({
            data: Array.from({ length: 150 }, (_, i) => ({
                tenantId: ALONE,
                connectionId: box.id,
                seq: i + 1,
                providerMessageId: `bulk-${i}`,
                providerThreadId: `bulk-${i % 5}`,
                direction: 'INBOUND' as const,
                fixtureSender: customerAddress('bulk'),
                fixtureRecipients: [box.address],
                fixtureSubject: 'Bulk',
                fixtureBody: 'Bulk',
                fixtureSentAt: new Date(Date.UTC(2026, 11, 1, 9, i % 59)),
            })),
        });
        places.set(box.id, 150);
        const original = syntheticChannelAdapter.listMail.bind(syntheticChannelAdapter);
        let calls = 0;
        jest.spyOn(syntheticChannelAdapter, 'listMail').mockImplementation(async (...args: Parameters<typeof original>) => {
            calls += 1;
            if (calls === 2) throw new Error('connection reset');
            return original(...args);
        });

        // First attempt: the first page is written, the second read fails.
        const first = await syncByJob(box);
        expect(first.outcome).toBe('PROVIDER_FAILED');
        expect(await prisma.crmMailMessage.count({ where: { tenantId: ALONE, connectionId: box.id } })).toBe(100);
        // The retry of that job finds it applied and writes nothing.
        expect((await executorRegistry.execute('crm-channel-sync', first.payload)).details).toMatchObject({ outcome: 'ALREADY_CONSUMED' });
        expect(await prisma.crmMailMessage.count({ where: { tenantId: ALONE, connectionId: box.id } })).toBe(100);
        // Recovery: the next read continues from the stored cursor.
        const recovered = await syncByJob(box);
        expect(recovered.outcome).toBe('SYNCED');
        const ids = (await prisma.crmMailMessage.findMany({ where: { tenantId: ALONE, connectionId: box.id }, select: { providerMessageId: true } })).map((m) => m.providerMessageId);
        expect(ids).toHaveLength(150);
        expect(new Set(ids).size).toBe(150);
        expect(await prisma.crmChannelConnection.findUniqueOrThrow({ where: { id: box.id } })).toMatchObject({ lastSyncOutcome: 'OK', lastSyncCode: null });
    });

    it('keeps private mail from a seller and a workspace key, and sends nothing to a suppressed recipient', async () => {
        const manager = await as(ALONE, 'manager');
        const send = jest.spyOn(syntheticChannelAdapter, 'sendMail');
        const box = await connect(ALONE, 'MAILBOX');
        const fia = customerAddress(`fia${seq}`);
        // Mail from a person whose record is private to the manager.
        const secret = customerAddress(`secret${seq}`);
        await person(ALONE, { by: 'manager', address: secret, visibility: 'PRIVATE' });
        await deliver(box, [
            { id: 'p-1', thread: 'private', sender: secret, subject: 'Лично: заплата', body: 'Поверително' },
            { id: 'f-1', thread: 'fia', sender: fia },
        ]);
        expect((await syncByJob(box)).outcome).toBe('SYNCED');
        const threads = await prisma.crmMailThread.findMany({ where: { tenantId: ALONE, connectionId: box.id } });
        const privateOnes = threads.filter((t) => t.visibility === 'PRIVATE');
        expect(privateOnes.map((t) => [t.providerThreadId, t.privateReason])).toEqual([['private', 'PRIVATE_RECORD']]);
        expect((await listCrmMailThreads(manager, { view: 'all', connectionId: box.id })).items.map((t) => t.id)).toContain(privateOnes[0].id);
        const seller = await as(ALONE, 'seller');
        const sellerSees = (await listCrmMailThreads(seller, { view: 'all', connectionId: box.id })).items.map((t) => t.id);
        for (const t of privateOnes) {
            expect(sellerSees).not.toContain(t.id);
            expect(await reasonOf(getCrmMailThread(seller, t.id))).toEqual({ status: 404, reason: 'CRM_MAIL_THREAD_NOT_FOUND' });
        }
        const keyed = await call(threadsRoute.GET, 'GET', `/api/t/${ALONE}/crm/inbox/threads?view=all`, { tenantSlug: ALONE }, { key: key[ALONE] });
        const keyedBody = await keyed.json();
        expect(JSON.stringify(keyedBody)).not.toContain(box.id);

        // A recipient who withdrew is not written to.
        const fiaThread = threads.find((t) => t.providerThreadId === 'fia')!;
        const taken = (await assignCrmMailThread(seller, fiaThread.id, { expectedVersion: fiaThread.version, assigneeUserId: user.seller })).thread;
        const toFia = await queueCrmMailReply(seller, taken.id, { body: 'Здравейте', commandId: command() });
        await recordCrmConsentWithdrawal(manager, { channel: 'EMAIL', value: fia, purposeKey: '*', code: 'COMPLAINT' });
        expect((await runReplySend(ALONE, toFia.reply.id)).outcome).toBe('SUPPRESSED');
        expect(await reasonOf(queueCrmMailReply(seller, taken.id, { body: 'Пак', commandId: command() }))).toEqual({ status: 409, reason: 'CRM_MAIL_RECIPIENT_SUPPRESSED' });
        expect(send).not.toHaveBeenCalled();
    });

    it('compares a send nobody knows the outcome of, its retry and its recovery: one attempt at the provider', async () => {
        const manager = await as(ALONE, 'manager');
        const seller = await as(ALONE, 'seller');
        const send = jest.spyOn(syntheticChannelAdapter, 'sendMail');
        const box = await connect(ALONE, 'MAILBOX');
        await deliver(box, [{ id: 't-1', thread: 'timeout', sender: customerAddress(`lee${seq}+timeout`) }]);
        expect((await syncByJob(box)).outcome).toBe('SYNCED');
        const row = await prisma.crmMailThread.findFirstOrThrow({ where: { tenantId: ALONE, connectionId: box.id } });
        const taken = (await assignCrmMailThread(seller, row.id, { expectedVersion: row.version, assigneeUserId: user.seller })).thread;
        const maybe = await queueCrmMailReply(seller, taken.id, { body: 'Може би', commandId: command() });

        const first = await runReplySend(ALONE, maybe.reply.id);
        expect(first.result).toMatchObject({ success: false, noRetry: true, details: { outcome: 'UNKNOWN' } });
        expect(send).toHaveBeenCalledTimes(1);
        const unknown = await prisma.crmMailReply.findUniqueOrThrow({ where: { id: maybe.reply.id } });
        expect(unknown).toMatchObject({ status: 'UNKNOWN', outcomeCode: 'TIMEOUT' });
        // The retry never guesses: it sends nothing.
        expect((await executorRegistry.execute('crm-mail-reply-send', first.payload)).details).toMatchObject({ outcome: 'ALREADY_CONSUMED' });
        expect(send).toHaveBeenCalledTimes(1);
        // Recovery is a person's record of what happened.
        const resolved = await resolveCrmMailReply(manager, maybe.reply.id, { expectedVersion: unknown.version, outcome: 'SENT' });
        expect(resolved.reply).toMatchObject({ status: 'RESOLVED_SENT', outcomeCode: 'TIMEOUT' });
        expect(send).toHaveBeenCalledTimes(1);
    });
});

describe('the recovery rehearsal: synchronisation paused, then both grants revoked', () => {
    it('stops reading, keeps the permitted links, removes cached content, keeps manual entry, and starts again on a new connection', async () => {
        const manager = await as(ALONE, 'manager');
        const seller = await as(ALONE, 'seller');
        const address = `host${++seq}@sales-${SUITE}.example.test`;
        const cal = await connect(ALONE, 'CALENDAR', { address, members: [user.host] });
        const box = await connect(ALONE, 'MAILBOX', { address });
        await change(cal, [{ id: 'busy', startsAt: on(12, 14), endsAt: on(12, 15) }]);
        expect((await syncByJob(cal)).outcome).toBe('SYNCED');
        const s = await schedule(cal, user.host);
        const account = await createCrmAccount(seller, { name: `Пример ${SUITE}` });
        const zoeAddress = customerAddress(`zoe${seq}`);
        const zoe = await person(ALONE, { address: zoeAddress });
        await deliver(box, [{ id: 'z-1', thread: 'zoe', sender: zoeAddress }]);
        expect((await syncByJob(box)).outcome).toBe('SYNCED');
        const thread = await prisma.crmMailThread.findFirstOrThrow({ where: { tenantId: ALONE, connectionId: box.id } });
        const linked = (await linkCrmMailThread(manager, thread.id, { expectedVersion: thread.version, accountId: account.id })).thread;
        const meeting = await booked(ALONE, s.id, zoe.id, on(12, 9));

        // Step 1: synchronisation paused for both. Nothing is read, nothing is held.
        for (const c of [cal, box]) await updateCrmChannelConnection(manager, c.id, { expectedVersion: await versionOf(c), syncPaused: true });
        expect(await reasonOf(requestCrmChannelSync(manager, box.id))).toEqual({ status: 409, reason: 'CRM_CHANNEL_SYNC_PAUSED' });
        expect(await syncCrmMailbox(manager, box.id)).toMatchObject({ outcome: 'PAUSED' });
        expect((await listCrmBookingSlots(seller, s.id, { fromDate: localDate(on(12, 12)), days: 1 })).state).toBe('CALENDAR_NOT_FRESH');

        // Step 2: both grants revoked. Bodies and busy times go; the conversation, its links and the booking stay.
        const revokedBox = await revokeCrmChannelConnection(manager, box.id, { expectedVersion: await versionOf(box) });
        const revokedCal = await revokeCrmChannelConnection(manager, cal.id, { expectedVersion: await versionOf(cal) });
        expect(revokedBox.connection.revoked).toMatchObject({ byUserId: user.manager });
        expect(revokedCal.connection.revoked).toMatchObject({ byUserId: user.manager });
        expect(await prisma.crmMailThread.findUniqueOrThrow({ where: { id: thread.id } })).toMatchObject({ accountId: account.id, personId: zoe.id, version: linked.version });
        expect(await prisma.crmMailMessage.count({ where: { tenantId: ALONE, connectionId: box.id } })).toBe(1);
        expect(await prisma.crmMailMessage.count({ where: { tenantId: ALONE, connectionId: box.id, messageBody: { not: null } } })).toBe(0);
        expect(await prisma.crmCalendarEvent.count({ where: { tenantId: ALONE, connectionId: cal.id } })).toBe(0);
        expect(await bookingRow(meeting.id)).toMatchObject({ status: 'CONFIRMED' });
        expect((await listCrmBookingSlots(seller, s.id, { fromDate: localDate(on(12, 12)) })).state).toBe('HOST_UNAVAILABLE');
        expect(await prisma.crmChannelConnection.findUniqueOrThrow({ where: { id: box.id } })).toMatchObject({ grantToken: null });

        // Manual activity entry stays available.
        const note = await addCrmNote(seller, { personId: zoe.id }, 'Обадих се по телефона: срещата остава.');
        expect((await listCrmTimeline(seller, { personId: zoe.id })).items.map((i) => i.id)).toContain(note.id);

        // A new calendar for the same host: a new schedule offers times again; the old booking still blocks its hour.
        const fresh = await connect(ALONE, 'CALENDAR', { address, members: [user.host] });
        expect((await syncByJob(fresh)).outcome).toBe('SYNCED');
        const again = await schedule(fresh, user.host);
        const offered = await startsOffered(ALONE, again.id, on(12, 12));
        expect(offered).not.toContain(on(12, 9).toISOString());
        expect(offered).toContain(on(12, 14).toISOString());
        expect(await activeOverlaps(ALONE, user.host)).toBe(0);
    });
});

describe('stale permissions', () => {
    it('refuses a seller, a manager and a host demoted between reading and acting, at the next request', async () => {
        const box = await connect(ALONE, 'MAILBOX');
        const cal = await connect(ALONE, 'CALENDAR', { members: [user.host] });
        expect((await syncByJob(cal)).outcome).toBe('SYNCED');
        const s = await schedule(cal, user.host);
        const ana = await person(ALONE);
        await deliver(box, [{ id: 'sp-1', thread: 'sp', sender: customerAddress(`sp${seq}`) }]);
        expect((await syncByJob(box)).outcome).toBe('SYNCED');
        const row = await prisma.crmMailThread.findFirstOrThrow({ where: { tenantId: ALONE, connectionId: box.id } });
        const seller = await as(ALONE, 'seller');
        const taken = (await assignCrmMailThread(seller, row.id, { expectedVersion: row.version, assigneeUserId: user.seller })).thread;
        const queued = await queueCrmMailReply(seller, taken.id, { body: 'Скоро', commandId: command() });
        const held = await hold(ALONE, s.id, ana.id, on(13, 9));

        // The seller loses CRM: every read and write refused, and the reply they queued is refused at send.
        await setRole(ALONE, user.seller, Role.AUDITOR);
        try {
            const stale = await as(ALONE, 'seller');
            expect(stale.appPermissions.crm.view).toBe(false);
            for (const p of [
                listCrmMailThreads(stale, { view: 'all' }),
                getCrmMailThread(stale, taken.id),
                queueCrmMailReply(stale, taken.id, { body: 'x', commandId: command() }),
                listCrmBookings(stale, {}),
                hold(ALONE, s.id, ana.id, on(13, 12)),
            ]) {
                expect((await reasonOf(p)).status).toBe(403);
            }
            expect((await runReplySend(ALONE, queued.reply.id)).outcome).toBe('REFUSED');
            expect(await prisma.crmMailReply.findUniqueOrThrow({ where: { id: queued.reply.id } })).toMatchObject({ outcomeCode: 'AUTHOR_NOT_ALLOWED' });
        } finally {
            await setRole(ALONE, user.seller, Role.EDITOR);
        }

        // A manager loses the team: every channel and schedule command refused.
        await setRole(ALONE, user.lateManager, Role.EDITOR);
        try {
            const stale = await as(ALONE, 'lateManager');
            expect(stale.appPermissions.crm.team_manage).toBe(false);
            const schedule = await prisma.crmBookingSchedule.findUniqueOrThrow({ where: { id: s.id } });
            for (const p of [
                revokeCrmChannelConnection(stale, box.id, { expectedVersion: await versionOf(box) }),
                requestCrmChannelSync(stale, box.id),
                updateCrmChannelConnection(stale, box.id, { expectedVersion: await versionOf(box), syncPaused: true }),
                updateCrmBookingSchedule(stale, s.id, { expectedVersion: schedule.version, status: 'PAUSED' }),
            ]) {
                expect((await reasonOf(p)).status).toBe(403);
            }
            // Off the team and no member of the mailbox, they no longer see the conversation at all.
            expect(await reasonOf(shareCrmMailThread(stale, taken.id, { expectedVersion: taken.version }))).toEqual({ status: 404, reason: 'CRM_MAIL_THREAD_NOT_FOUND' });
            expect(await prisma.crmChannelConnection.findUniqueOrThrow({ where: { id: box.id } })).toMatchObject({ revokedAt: null, syncPausedAt: null });
        } finally {
            await setRole(ALONE, user.lateManager, Role.ADMIN);
        }

        // The host loses CRM: their customer's link opens nothing until they have it back.
        await setRole(ALONE, user.host, Role.AUDITOR);
        try {
            expect(await reasonOf(readCrmBookingLink(held.confirmLink!.token))).toEqual({ status: 404, reason: 'CRM_BOOKING_LINK_NOT_FOUND' });
            expect(await reasonOf(actOnCrmBookingLink(held.confirmLink!.token, {}))).toEqual({ status: 404, reason: 'CRM_BOOKING_LINK_NOT_FOUND' });
            expect(await readCrmBookingLinkPage(held.confirmLink!.token)).toEqual({ opens: false, locale: 'en' });
            expect(await bookingRow(held.booking.id)).toMatchObject({ status: 'HELD' });
        } finally {
            await setRole(ALONE, user.host, Role.EDITOR);
        }
        expect((await actOnCrmBookingLink(held.confirmLink!.token, {})).view.booking.status).toBe('CONFIRMED');
    });
});

interface P08Ids {
    connectionId: string;
    scheduleId: string;
    bookingId: string;
    threadId: string;
    replyId: string;
    personId: string;
}

/** Every P08 tenant route, with ids that exist in the workspace (or a well-formed stranger's). */
function p08Routes(ids: P08Ids) {
    const { connectionId, scheduleId, bookingId, threadId, replyId, personId } = ids;
    const later = on(20, 9).toISOString();
    const weeklyHours = [{ weekday: 1, startMinute: 540, endMinute: 1020 }];
    return [
        [channelsRoute.GET, 'GET', 'admin/crm/channels', {}],
        [channelsRoute.POST, 'POST', 'admin/crm/channels', {}, { kind: 'MAILBOX', provider: 'SYNTHETIC', connectionLabel: 'x', channelAddress: `k${SUITE}@x.example.test` }],
        [channelRoute.GET, 'GET', `admin/crm/channels/${connectionId}`, { connectionId }],
        [channelRoute.PATCH, 'PATCH', `admin/crm/channels/${connectionId}`, { connectionId }, { expectedVersion: 1, syncPaused: true }],
        [channelCheckRoute.POST, 'POST', `admin/crm/channels/${connectionId}/check`, { connectionId }],
        [channelRevokeRoute.POST, 'POST', `admin/crm/channels/${connectionId}/revoke`, { connectionId }, { expectedVersion: 1 }],
        [channelSyncRoute.POST, 'POST', `admin/crm/channels/${connectionId}/sync`, { connectionId }],
        [adminSchedulesRoute.GET, 'GET', 'admin/crm/booking-schedules', {}],
        [
            adminSchedulesRoute.POST,
            'POST',
            'admin/crm/booking-schedules',
            {},
            { hostUserId: user.host, connectionId, scheduleLabel: 'x', timeZone: 'Europe/Sofia', durationMinutes: 30, slotStepMinutes: 30, horizonDays: 7, holdMinutes: 30, weeklyHours },
        ],
        [adminScheduleRoute.GET, 'GET', `admin/crm/booking-schedules/${scheduleId}`, { scheduleId }],
        [adminScheduleRoute.PATCH, 'PATCH', `admin/crm/booking-schedules/${scheduleId}`, { scheduleId }, { expectedVersion: 1, status: 'PAUSED' }],
        [schedulesRoute.GET, 'GET', 'crm/booking-schedules', {}],
        [scheduleRoute.GET, 'GET', `crm/booking-schedules/${scheduleId}`, { scheduleId }],
        [slotsRoute.GET, 'GET', `crm/booking-schedules/${scheduleId}/slots`, { scheduleId }],
        [bookingsRoute.GET, 'GET', 'crm/bookings', {}],
        [bookingsRoute.POST, 'POST', 'crm/bookings', {}, { scheduleId, personId, startsAt: later, commandId: `k-${SUITE}` }],
        [bookingRoute.GET, 'GET', `crm/bookings/${bookingId}`, { bookingId }],
        [bookingCancelRoute.POST, 'POST', `crm/bookings/${bookingId}/cancel`, { bookingId }, { expectedVersion: 99 }],
        [bookingLinksRoute.POST, 'POST', `crm/bookings/${bookingId}/links`, { bookingId }, { commandId: `k-${SUITE}` }],
        [bookingOutcomeRoute.POST, 'POST', `crm/bookings/${bookingId}/outcome`, { bookingId }, { expectedVersion: 99, outcome: 'ATTENDED' }],
        [replyCancelRoute.POST, 'POST', `crm/inbox/replies/${replyId}/cancel`, { replyId }, { expectedVersion: 1 }],
        [replyResolveRoute.POST, 'POST', `crm/inbox/replies/${replyId}/resolve`, { replyId }, { expectedVersion: 1, outcome: 'SENT' }],
        [threadsRoute.GET, 'GET', 'crm/inbox/threads?view=all', {}],
        [threadRoute.GET, 'GET', `crm/inbox/threads/${threadId}`, { threadId }],
        [threadAssignRoute.POST, 'POST', `crm/inbox/threads/${threadId}/assign`, { threadId }, { expectedVersion: 1, assigneeUserId: null }],
        [threadCloseRoute.POST, 'POST', `crm/inbox/threads/${threadId}/close`, { threadId }, { expectedVersion: 1 }],
        [threadLinkRoute.POST, 'POST', `crm/inbox/threads/${threadId}/link`, { threadId }, { expectedVersion: 1, personId }],
        [threadReopenRoute.POST, 'POST', `crm/inbox/threads/${threadId}/reopen`, { threadId }, { expectedVersion: 1 }],
        [threadRepliesRoute.POST, 'POST', `crm/inbox/threads/${threadId}/replies`, { threadId }, { body: 'x', commandId: `k-${SUITE}` }],
        [threadShareRoute.POST, 'POST', `crm/inbox/threads/${threadId}/share`, { threadId }, { expectedVersion: 1 }],
        [threadUnlinkRoute.POST, 'POST', `crm/inbox/threads/${threadId}/unlink`, { threadId }, { expectedVersion: 1 }],
    ] as [unknown, string, string, Record<string, string>, unknown?][];
}

/** A synced mailbox with a taken conversation and a queued reply, and a calendar with a schedule and a confirmed booking, in a workspace holding CRM. */
async function finished(tenantId: string) {
    const box = await connect(tenantId, 'MAILBOX');
    const cal = await connect(tenantId, 'CALENDAR', { members: [who(tenantId, 'host')] });
    const sender = customerAddress(`fin${++seq}`);
    await deliver(box, [{ id: 'fin-1', thread: 'fin', sender }]);
    expect((await syncByJob(box)).outcome).toBe('SYNCED');
    expect((await syncByJob(cal)).outcome).toBe('SYNCED');
    const s = await schedule(cal, who(tenantId, 'host'));
    const ana = await person(tenantId);
    const row = await prisma.crmMailThread.findFirstOrThrow({ where: { tenantId, connectionId: box.id } });
    const seller = await as(tenantId, 'seller');
    const taken = (await assignCrmMailThread(seller, row.id, { expectedVersion: row.version, assigneeUserId: who(tenantId, 'seller') })).thread;
    const reply = await queueCrmMailReply(seller, taken.id, { body: 'Здравейте', commandId: command() });
    const meeting = await booked(tenantId, s.id, ana.id, on(14, 9));
    const ids: P08Ids = { connectionId: box.id, scheduleId: s.id, bookingId: meeting.id, threadId: taken.id, replyId: reply.reply.id, personId: ana.id };
    return { box, cal, schedule: s, ana, taken, reply, meeting, ids };
}

describe('CRM held alone: the real routes', () => {
    it('answers a workspace key as the seller API allows, refuses a person’s channel work, and shows it no conversation; GRC answers 404', async () => {
        const { ids, taken } = await finished(ALONE);
        const routes = p08Routes(ids);
        expect(routes).toHaveLength(31);
        const seen: { path: string; method: string; status: number; reason?: string }[] = [];
        for (const [handler, method, path, params, body] of routes) {
            const res = await call(handler, method, `/api/t/${ALONE}/${path}`, { tenantSlug: ALONE, ...params }, { key: key[ALONE], body });
            const json = (await res.json().catch(() => ({}))) as { reason?: string; details?: { reason?: string }; error?: { details?: { reason?: string } } };
            seen.push({ path, method, status: res.status, reason: json.details?.reason ?? json.error?.details?.reason ?? json.reason });
        }
        const person = [403, 'CRM_CHANNELS_NEED_A_PERSON'] as const;
        const read = [200, undefined] as const;
        const noThread = [404, 'CRM_MAIL_THREAD_NOT_FOUND'] as const;
        const expected: (readonly [number, string | undefined])[] = [
            // The mailbox and calendar connections are a person's work, never a key's.
            ...Array.from({ length: 7 }, () => person),
            // Schedules: a key reads them and changes none.
            read,
            person,
            read,
            person,
            read,
            read,
            read,
            // Bookings are the seller API: the stale and early commands reached the usecase and were refused there.
            read,
            [201, undefined],
            read,
            [409, 'CRM_STALE_VERSION'],
            [201, undefined],
            [409, 'CRM_BOOKING_OUTCOME_TOO_EARLY'],
            // The inbox: a key is no member of any mailbox, so it sees no reply and no conversation.
            [404, 'CRM_MAIL_REPLY_NOT_FOUND'],
            [404, 'CRM_MAIL_REPLY_NOT_FOUND'],
            read,
            ...Array.from({ length: 8 }, () => noThread),
        ];
        expect(seen).toEqual(routes.map(([, method, path], i) => ({ path, method, status: expected[i][0], reason: expected[i][1] })));
        const listed = await call(threadsRoute.GET, 'GET', `/api/t/${ALONE}/crm/inbox/threads?view=all`, { tenantSlug: ALONE }, { key: key[ALONE] });
        expect(((await listed.json()) as { items: unknown[] }).items).toEqual([]);
        expect((await listCrmMailThreads(await as(ALONE, 'manager'), { view: 'all' })).items.map((t) => t.id)).toContain(taken.id);
        expect((await call(controlsRoute.GET, 'GET', `/api/t/${ALONE}/controls`, { tenantSlug: ALONE }, { key: key[ALONE] })).status).toBe(404);
        const found = await searchCrm(await as(ALONE, 'manager'), 'fin');
        expect(Object.keys(found).sort()).toEqual(['accounts', 'deals', 'leads', 'people', 'query', 'truncated']);
        expect(JSON.stringify(found)).not.toContain(taken.id);
    });
});

describe('CRM not held', () => {
    it('a workspace without CRM: every P08 route answers 404, every P08 usecase refuses, a forged context included, and no job runs', async () => {
        const id = 'cmissingmissingmissing00';
        const ids: P08Ids = { connectionId: id, scheduleId: id, bookingId: id, threadId: id, replyId: id, personId: id };
        for (const [handler, method, path, params, body] of p08Routes(ids)) {
            const res = await call(handler, method, `/api/t/${LEGACY}/${path}`, { tenantSlug: LEGACY, ...params }, { key: key[LEGACY], body });
            expect({ path, method, status: res.status }).toEqual({ path, method, status: 404 });
        }
        const ctx = await ctxOf(LEGACY);
        expect(ctx.heldModules).toEqual([]);
        const forged = {
            ...ctx,
            heldModules: ['CRM'],
            appPermissions: { ...ctx.appPermissions, crm: Object.fromEntries(Object.keys(ctx.appPermissions.crm).map((x) => [x, true])) },
        } as unknown as RequestContext;
        for (const c of [ctx, forged]) await refusesEveryP08Usecase(c, ids);
        for (const table of ['crmChannelConnection', 'crmMailThread', 'crmMailReply', 'crmCalendarEvent', 'crmBookingSchedule', 'crmBooking', 'crmBookingLink'] as const) {
            expect(await (prisma[table] as unknown as { count: (a: unknown) => Promise<number> }).count({ where: { tenantId: LEGACY } })).toBe(0);
        }
        expect(await readModuleJobAdmission('CRM', { tenantId: LEGACY })).toEqual({ admitted: false, reason: 'MODULE_NOT_HELD' });
    });

    it('a workspace that switches CRM off refuses every route, usecase, customer link and job at the next request, and finds it all unchanged on its return', async () => {
        const state = await finished(SWITCHED);
        const before = await ctxOf(SWITCHED);
        const ids = state.ids;
        const bookingBefore = await bookingRow(state.meeting.id);
        // One read published and not yet run, one asked for and not yet published.
        await deliver(state.box, [{ id: 'sw-2', thread: 'fin', sender: customerAddress('later') }]);
        await requestCrmChannelSync(before, state.box.id);
        await dispatch(SWITCHED);
        const pending = payloadFor('crm-channel-sync', state.box.id);
        await change(state.cal, [{ id: 'sw-busy', startsAt: on(14, 15), endsAt: on(14, 16) }]);
        const unpublished = await requestCrmChannelSync(before, state.cal.id);
        expect(unpublished.requested).toBe(true);

        await prisma.tenantModuleOptOut.create({ data: { tenantId: SWITCHED, module: 'CRM' } });
        try {
            // The context built while CRM was held is refused too: every usecase reads the workspace again.
            await refusesEveryP08Usecase(before, ids);
            for (const [handler, method, path, params, body] of p08Routes(ids)) {
                const res = await call(handler, method, `/api/t/${SWITCHED}/${path}`, { tenantSlug: SWITCHED, ...params }, { key: key[SWITCHED], body });
                expect({ path, method, status: res.status }).toEqual({ path, method, status: 404 });
            }
            // The customer's links open nothing, by the API or the page.
            for (const token of [state.meeting.cancel, state.meeting.reschedule]) {
                expect(await reasonOf(readCrmBookingLink(token))).toEqual({ status: 404, reason: 'CRM_BOOKING_LINK_NOT_FOUND' });
                expect(await reasonOf(actOnCrmBookingLink(token, {}))).toEqual({ status: 404, reason: 'CRM_BOOKING_LINK_NOT_FOUND' });
                expect(await readCrmBookingLinkPage(token)).toEqual({ opens: false, locale: 'en' });
                expect((await call(publicLinkRoute.GET, 'GET', `/api/crm-booking/${token}`, { token })).status).toBe(404);
                expect((await call(publicLinkRoute.POST, 'POST', `/api/crm-booking/${token}`, { token }, { body: {} })).status).toBe(404);
            }
            // No job runs: the published read is paused, and the dispatcher holds the other back.
            expect(await readModuleJobAdmission('CRM', { tenantId: SWITCHED })).toEqual({ admitted: false, reason: 'MODULE_NOT_HELD' });
            const paused = await executorRegistry.execute('crm-channel-sync', pending);
            expect(paused).toMatchObject({ success: true, pausedFor: { module: 'CRM', reason: 'MODULE_NOT_HELD' } });
            await dispatch(SWITCHED);
            const held = await prisma.moduleOutboxEvent.findFirstOrThrow({ where: { tenantId: SWITCHED, entityId: state.cal.id, consumedAt: null }, orderBy: { createdAt: 'desc' } });
            expect(held).toMatchObject({ publishedAt: null, heldBackCode: 'MODULE_NOT_HELD' });
            expect(await prisma.crmMailMessage.count({ where: { tenantId: SWITCHED, connectionId: state.box.id } })).toBe(1);
            expect(await bookingRow(state.meeting.id)).toEqual(bookingBefore);
        } finally {
            await prisma.tenantModuleOptOut.deleteMany({ where: { tenantId: SWITCHED, module: 'CRM' } });
        }

        // Back: the booking, its links, the conversation and the reply are as they were, and the paused read runs.
        const back = await ctxOf(SWITCHED);
        expect(await bookingRow(state.meeting.id)).toEqual(bookingBefore);
        expect(await readCrmBookingLink(state.meeting.cancel)).toMatchObject({ booking: { status: 'CONFIRMED' }, can: { cancel: true } });
        expect((await getCrmMailThread(back, state.taken.id)).replies.map((r) => [r.id, r.status])).toEqual([[state.reply.reply.id, 'QUEUED']]);
        expect((await executorRegistry.execute('crm-channel-sync', pending)).details).toMatchObject({ outcome: 'SYNCED' });
        expect(await prisma.crmMailMessage.count({ where: { tenantId: SWITCHED, connectionId: state.box.id } })).toBe(2);
        // The held-back read stays held back for good; asking again reads the calendar.
        expect((await syncByJob(state.cal)).outcome).toBe('SYNCED');
        expect(await prisma.crmCalendarEvent.count({ where: { tenantId: SWITCHED, connectionId: state.cal.id } })).toBe(1);
        expect(await readModuleJobAdmission('CRM', { tenantId: SWITCHED })).toMatchObject({ admitted: true });
    });
});

/** Every P08 usecase, refused with the module gate's 404 for this context. */
async function refusesEveryP08Usecase(c: RequestContext, ids: P08Ids) {
    const { connectionId, scheduleId, bookingId, threadId, replyId, personId } = ids;
    const v = { expectedVersion: 1 };
    const refusals: [string, () => Promise<unknown>][] = [
        ['listConnections', () => listCrmChannelConnections(c)],
        ['getConnection', () => getCrmChannelConnection(c, connectionId)],
        ['createConnection', () => createCrmChannelConnection(c, { kind: 'MAILBOX', provider: 'SYNTHETIC', connectionLabel: 'x', channelAddress: 'x@x.example.test' })],
        ['updateConnection', () => updateCrmChannelConnection(c, connectionId, { ...v, syncPaused: true })],
        ['revokeConnection', () => revokeCrmChannelConnection(c, connectionId, v)],
        ['checkConnection', () => checkCrmChannelConnection(c, connectionId)],
        ['requestSync', () => requestCrmChannelSync(c, connectionId)],
        ['listThreads', () => listCrmMailThreads(c, { view: 'all' })],
        ['listMailboxes', () => listCrmInboxMailboxes(c)],
        ['getThread', () => getCrmMailThread(c, threadId)],
        ['assign', () => assignCrmMailThread(c, threadId, { ...v, assigneeUserId: null })],
        ['link', () => linkCrmMailThread(c, threadId, { ...v, personId })],
        ['unlink', () => unlinkCrmMailThread(c, threadId, v)],
        ['close', () => closeCrmMailThread(c, threadId, v)],
        ['reopen', () => reopenCrmMailThread(c, threadId, v)],
        ['share', () => shareCrmMailThread(c, threadId, v)],
        ['queueReply', () => queueCrmMailReply(c, threadId, { body: 'x', commandId: command() })],
        ['cancelReply', () => cancelCrmMailReply(c, replyId, v)],
        ['resolveReply', () => resolveCrmMailReply(c, replyId, { ...v, outcome: 'SENT' })],
        ['listSchedules', () => listCrmBookingSchedules(c, {})],
        ['getSchedule', () => getCrmBookingSchedule(c, scheduleId)],
        [
            'createSchedule',
            () =>
                createCrmBookingSchedule(c, {
                    scheduleLabel: 'x',
                    hostUserId: c.userId as string,
                    connectionId,
                    timeZone: 'Europe/Sofia',
                    durationMinutes: 30,
                    slotStepMinutes: 30,
                    horizonDays: 7,
                    holdMinutes: 30,
                    weeklyHours: [],
                }),
        ],
        ['updateSchedule', () => updateCrmBookingSchedule(c, scheduleId, { ...v, status: 'PAUSED' })],
        ['listSlots', () => listCrmBookingSlots(c, scheduleId, {})],
        ['hold', () => holdCrmBooking(c, { scheduleId, personId, startsAt: on(20, 9).toISOString(), commandId: command() })],
        ['listBookings', () => listCrmBookings(c, {})],
        ['getBooking', () => getCrmBooking(c, bookingId)],
        ['cancelBooking', () => cancelCrmBooking(c, bookingId, v)],
        ['outcome', () => recordCrmBookingOutcome(c, bookingId, { ...v, outcome: 'ATTENDED' })],
        ['issueLinks', () => issueCrmBookingLinks(c, bookingId, { commandId: command() })],
        ['search', () => searchCrm(c, 'Клиент')],
    ];
    for (const [name, run] of refusals) {
        const outcome = await run().then(
            () => ({ name, refused: null }),
            (e: { status?: number; details?: { reason?: string } }) => ({ name, refused: { status: e.status, reason: e.details?.reason } }),
        );
        expect(outcome).toEqual({ name, refused: { status: 404, reason: MODULE_NOT_GRANTED } });
    }
}
