/**
 * CRM bookings, the seller's side (Inflect Business P08.3b).
 *
 * A seller HOLDS an offered slot for a person and receives a CONFIRM link
 * (`cbk_…`, shown once) to hand to the customer; nothing is sent. A hold
 * waits `holdMinutes` (never past the meeting's start) for the customer to
 * confirm through the link (booking-public.ts), which gives the customer a
 * RESCHEDULE and a CANCEL link. Every link is single-use and kept as its
 * SHA-256 only.
 *
 * At most one booking takes a host's time at once: the database refuses an
 * overlap of two bookings' blocked ranges (the meeting with its buffers)
 * while either is held, confirmed or happened, so two holds of one slot,
 * from two sellers or two requests, leave exactly one. A hold is taken only
 * from FRESH busy times of the schedule's calendar (P08.3a), and only of a
 * slot the schedule offers now. A lapsed hold is stamped EXPIRED by the
 * next hold that needs its time, and reads as EXPIRED until then.
 *
 * Holding, cancelling, recording whether the meeting happened and issuing
 * new links take `crm.accounts_manage`, like a CRM task; reading takes
 * `crm.view`. A booking is seen where its person is seen. Its creator, its
 * host or a `crm.team_manage` holder works it. A person private to somebody
 * is booked only by their owner, with themselves as host.
 *
 * A confirmed booking whose time the calendar has since taken is a CONFLICT,
 * shown on the booking (`calendarConflict`) for a person to resolve; CRM
 * never moves or cancels a confirmed booking on its own.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { CrmBookingLinkPurpose, CrmBookingStatus, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { offeredStart, overlapsTaken } from '@/lib/crm/booking-slots';
import { readCalendarBusyInTx, type CrmCalendarFreshness } from './calendar-sync';
import { bookingRulesOf, hostMayHostInTx, hostsAwayInTx, readBookingScheduleInTx } from './booking-schedules';
import { assertCrm, holdsCrmKey, isRecordId, visiblePersonWhere } from './policy';
import { staleVersion } from './records';

const TOKEN_PREFIX = 'cbk_';
/** `cbk_` and 32 random bytes as base64url. */
export const CRM_BOOKING_LINK_TOKEN = /^cbk_[A-Za-z0-9_-]{43}$/;
/** A caller's command id: 8 to 100 of letters, digits, `:`, `_` and `-`. */
export const CRM_BOOKING_COMMAND_ID = /^[A-Za-z0-9:_-]{8,100}$/;
/** A hold shorter than this is not worth offering. */
export const CRM_BOOKING_HOLD_MIN_MS = 60_000;
/**
 * A lapsed hold is stamped EXPIRED only this long after it lapsed on CRM's
 * clock, so a database clock a moment behind never refuses the stamp.
 */
export const CRM_BOOKING_EXPIRY_MARGIN_MS = 5_000;
/** The most bookings one list returns. */
export const CRM_BOOKING_LIST_MAX = 200;

export const CRM_BOOKING_CANCEL_REASONS = ['CUSTOMER_REQUEST', 'SELLER_REQUEST', 'HOST_UNAVAILABLE', 'CALENDAR_CONFLICT', 'OTHER'] as const;
export type CrmBookingCancelReason = (typeof CRM_BOOKING_CANCEL_REASONS)[number];
export const CRM_BOOKING_OUTCOMES = ['ATTENDED', 'NO_SHOW'] as const;
export type CrmBookingOutcome = (typeof CRM_BOOKING_OUTCOMES)[number];

export function sha256Hex(data: string): string {
    return createHash('sha256').update(data).digest('hex');
}

export function newBookingToken(): string {
    return `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
}

export const bookingSelect = {
    id: true,
    scheduleId: true,
    hostUserId: true,
    personId: true,
    startsAt: true,
    endsAt: true,
    blockedFrom: true,
    blockedUntil: true,
    timeZone: true,
    status: true,
    holdExpiresAt: true,
    confirmedAt: true,
    cancelledAt: true,
    cancelledBy: true,
    cancelReason: true,
    rescheduledAt: true,
    outcomeAt: true,
    rescheduledFromId: true,
    commandId: true,
    version: true,
    createdByUserId: true,
    createdAt: true,
    schedule: { select: { scheduleLabel: true, connectionId: true } },
    person: { select: { fullName: true } },
    rescheduledTo: { select: { id: true } },
} satisfies Prisma.CrmBookingSelect;

export type CrmBookingRow = Prisma.CrmBookingGetPayload<{ select: typeof bookingSelect }>;

/** HELD with a lapsed hold reads EXPIRED before anything stamps it. */
export function effectiveBookingStatus(row: { status: CrmBookingStatus; holdExpiresAt: Date }, now: Date): CrmBookingStatus {
    return row.status === 'HELD' && row.holdExpiresAt.getTime() <= now.getTime() ? 'EXPIRED' : row.status;
}

export interface CrmBookingView {
    id: string;
    scheduleId: string;
    scheduleLabel: string;
    hostUserId: string;
    personId: string;
    /** The person's name: a booking is seen only where its person is. */
    personName: string;
    startsAt: string;
    endsAt: string;
    timeZone: string;
    status: CrmBookingStatus;
    holdExpiresAt: string | null;
    confirmedAt: string | null;
    cancelledAt: string | null;
    cancelledBy: string | null;
    cancelReason: string | null;
    rescheduledAt: string | null;
    rescheduledFromId: string | null;
    rescheduledToId: string | null;
    outcomeAt: string | null;
    version: number;
    createdByUserId: string;
    createdAt: string;
    /**
     * Whether the calendar now takes this booking's time: true or false from
     * fresh busy times, null when they cannot be read. Only for a hold or a
     * confirmed booking that has not started.
     */
    calendarConflict: boolean | null;
    /**
     * Whether the host can no longer open CRM (they left the workspace, or
     * lost their role or seat), so somebody else has to see to the meeting.
     * Null where it was not asked: only for a hold or a confirmed booking
     * that has not started.
     */
    hostAway: boolean | null;
    can: { cancel: boolean; recordOutcome: boolean; issueLinks: boolean };
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

function mayWorkBooking(ctx: RequestContext, row: { createdByUserId: string; hostUserId: string }): boolean {
    if (!holdsCrmKey(ctx, 'accounts_manage')) return false;
    return row.createdByUserId === ctx.userId || row.hostUserId === ctx.userId || holdsCrmKey(ctx, 'team_manage');
}

function viewOf(ctx: RequestContext, row: CrmBookingRow, now: Date, calendarConflict: boolean | null, hostAway: boolean | null = null): CrmBookingView {
    const status = effectiveBookingStatus(row, now);
    const works = mayWorkBooking(ctx, row);
    const notStarted = row.startsAt.getTime() > now.getTime();
    return {
        id: row.id,
        scheduleId: row.scheduleId,
        scheduleLabel: row.schedule.scheduleLabel,
        hostUserId: row.hostUserId,
        personId: row.personId,
        personName: row.person.fullName,
        startsAt: row.startsAt.toISOString(),
        endsAt: row.endsAt.toISOString(),
        timeZone: row.timeZone,
        status,
        holdExpiresAt: row.status === 'HELD' ? row.holdExpiresAt.toISOString() : null,
        confirmedAt: iso(row.confirmedAt),
        cancelledAt: iso(row.cancelledAt),
        cancelledBy: row.cancelledBy,
        cancelReason: row.cancelReason,
        rescheduledAt: iso(row.rescheduledAt),
        rescheduledFromId: row.rescheduledFromId,
        rescheduledToId: row.rescheduledTo?.id ?? null,
        outcomeAt: iso(row.outcomeAt),
        version: row.version,
        createdByUserId: row.createdByUserId,
        createdAt: row.createdAt.toISOString(),
        calendarConflict,
        hostAway,
        can: {
            cancel: works && (status === 'HELD' || (status === 'CONFIRMED' && notStarted)),
            recordOutcome: works && status === 'CONFIRMED' && !notStarted,
            issueLinks: works && (status === 'HELD' || (status === 'CONFIRMED' && notStarted)),
        },
    };
}

function bookingNotFound() {
    return notFound('This booking does not exist.', { reason: 'CRM_BOOKING_NOT_FOUND' });
}

/** A booking the caller may see: its person is seen. */
export function visibleBookingWhere(ctx: RequestContext): Prisma.CrmBookingWhereInput {
    return { person: visiblePersonWhere(ctx) };
}

async function readVisibleBooking(db: PrismaTx, ctx: RequestContext, bookingId: string): Promise<CrmBookingRow | null> {
    if (!isRecordId(bookingId)) return null;
    return db.crmBooking.findFirst({
        where: { id: bookingId, tenantId: ctx.tenantId, ...visibleBookingWhere(ctx) },
        select: bookingSelect,
    });
}

/**
 * Serialise the writes that insert a booking of one host (#6567). Two
 * concurrent inserts into an exclusion constraint can deadlock (each finds
 * the other's row in progress and waits for it), so without this a race of
 * overlapping holds ends in a deadlock, not `CrmBooking_host_no_overlap`'s
 * refusal. Taken before the lapsed-hold expiry and the insert; the
 * constraint stays the authority.
 */
export async function lockHostBookingsInTx(db: PrismaTx, tenantId: string, hostUserId: string): Promise<void> {
    await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `crm-booking-host:${tenantId}:${hostUserId}`);
}

/** Whether an error is the database refusing two bookings of one host at once. */
export function isBookingOverlapRefusal(err: unknown): boolean {
    return dbErrorText(err).includes('CrmBooking_host_no_overlap') || dbErrorCode(err) === '23P01';
}

/** Whether an error is a booking trigger's refusal with this code. */
export function isBookingTriggerRefusal(err: unknown, code: string): boolean {
    return dbErrorText(err).includes(`${code}:`);
}

function dbErrorCode(err: unknown): string | null {
    const e = err as { code?: unknown; meta?: { driverAdapterError?: { cause?: { originalCode?: unknown; code?: unknown } } } } | null;
    const cause = e?.meta?.driverAdapterError?.cause;
    const code = cause?.originalCode ?? cause?.code ?? e?.code;
    return typeof code === 'string' ? code : null;
}

function dbErrorText(err: unknown): string {
    const e = err as { message?: unknown; meta?: { driverAdapterError?: { cause?: { message?: unknown; originalMessage?: unknown } } } } | null;
    const cause = e?.meta?.driverAdapterError?.cause;
    return [e?.message, cause?.message, cause?.originalMessage].filter((v) => typeof v === 'string').join('\n');
}

function isUniqueViolation(err: unknown): boolean {
    return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'P2002';
}

export function slotTaken() {
    return new ConflictError('This time has just been taken. Choose another.', { reason: 'CRM_BOOKING_SLOT_TAKEN' });
}

export function slotNotOffered() {
    return new ConflictError('This time is not offered.', { reason: 'CRM_BOOKING_SLOT_NOT_OFFERED' });
}

export function calendarNotFresh(freshness: CrmCalendarFreshness | null, refreshRequested: boolean) {
    return new ConflictError('The host’s calendar is being read. Try again in a moment.', {
        reason: 'CRM_BOOKING_CALENDAR_NOT_FRESH',
        freshness,
        refreshRequested,
    });
}

/** Issue one link for a booking, returning its token once. */
export async function issueBookingLinkInTx(
    db: PrismaTx,
    ctx: RequestContext,
    input: { bookingId: string; purpose: CrmBookingLinkPurpose; expiresAt: Date; createdByUserId: string | null; commandId: string | null },
): Promise<{ id: string; token: string; purpose: CrmBookingLinkPurpose; expiresAt: string }> {
    const token = newBookingToken();
    const link = await db.crmBookingLink.create({
        data: {
            tenantId: ctx.tenantId,
            bookingId: input.bookingId,
            linkPurpose: input.purpose,
            tokenHash: sha256Hex(token),
            expiresAt: input.expiresAt,
            createdByUserId: input.createdByUserId,
            commandId: input.commandId,
        },
        select: { id: true, expiresAt: true },
    });
    return { id: link.id, token, purpose: input.purpose, expiresAt: link.expiresAt.toISOString() };
}

/** Revoke a booking's unused links (of the purposes named, or all). */
export async function revokeUnusedBookingLinksInTx(
    db: PrismaTx,
    ctx: RequestContext,
    bookingId: string,
    revokedByUserId: string | null,
    purposes?: CrmBookingLinkPurpose[],
): Promise<number> {
    const moved = await db.crmBookingLink.updateMany({
        where: {
            tenantId: ctx.tenantId,
            bookingId,
            usedAt: null,
            revokedAt: null,
            ...(purposes ? { linkPurpose: { in: purposes } } : {}),
        },
        data: { revokedAt: new Date(), revokedByUserId },
    });
    return moved.count;
}

/** Whether the calendar now takes a booking's time; null when it cannot be read fresh. */
async function calendarConflictInTx(db: PrismaTx, ctx: RequestContext, row: CrmBookingRow, now: Date): Promise<boolean | null> {
    if (!isAhead(row, now)) return null;
    const busy = await readCalendarBusyInTx(db, ctx, row.schedule.connectionId, { from: row.blockedFrom, to: row.blockedUntil }, { refreshIfStale: false });
    if (!busy || busy.freshness.state !== 'FRESH') return null;
    return overlapsTaken(busy.intervals.map((b) => ({ from: b.startsAt, to: b.endsAt })), row);
}

// ─── Hold ────────────────────────────────────────────────────────────────

export interface CrmBookingHoldInput {
    scheduleId: string;
    personId: string;
    startsAt: string;
    commandId: string;
}

export interface CrmBookingHoldResult {
    booking: CrmBookingView;
    /** The customer's confirm link, shown once; null on a replay. */
    confirmLink: { token: string; expiresAt: string } | null;
    replayed: boolean;
}

function commandIdField(value: unknown): string {
    if (typeof value !== 'string' || !CRM_BOOKING_COMMAND_ID.test(value)) {
        throw badRequest('Send a command id of 8 to 100 letters, digits, colons, underscores or hyphens.', {
            reason: 'CRM_BOOKING_COMMAND_ID_INVALID',
            field: 'commandId',
        });
    }
    return value;
}

function instantField(value: unknown, field: string): Date {
    const d = typeof value === 'string' ? new Date(value) : null;
    if (!d || Number.isNaN(d.getTime()) || !/^\d{4}-\d{2}-\d{2}T/.test(value as string)) {
        throw badRequest('Send the start as an ISO date and time.', { reason: 'CRM_BOOKING_START_INVALID', field });
    }
    return d;
}

type HoldOutcome =
    | { kind: 'HELD'; booking: CrmBookingRow; link: { token: string; expiresAt: string } }
    | { kind: 'NOT_FRESH'; freshness: CrmCalendarFreshness | null; refreshRequested: boolean }
    | { kind: 'BUSY' };

/**
 * A seller holds an offered slot of an active schedule for a person, as
 * described above. The same command id with the same input replays the
 * first hold (without its link); with any other input it is 409
 * `CRM_BOOKING_COMMAND_REUSED`.
 */
export async function holdCrmBooking(ctx: RequestContext, input: CrmBookingHoldInput): Promise<CrmBookingHoldResult> {
    await assertCrm(ctx, 'accounts_manage', 'CrmBooking');
    const commandId = commandIdField(input.commandId);
    const startsAt = instantField(input.startsAt, 'startsAt');
    if (!isRecordId(input.scheduleId)) throw notFound('This booking schedule does not exist.', { reason: 'CRM_BOOKING_SCHEDULE_NOT_FOUND' });
    if (!isRecordId(input.personId)) throw notFound('Person not found.', { reason: 'CRM_PERSON_NOT_FOUND' });

    const replay = await replayHold(ctx, commandId, input, startsAt);
    if (replay) return replay;

    let outcome: HoldOutcome;
    try {
        outcome = await runInTenantContext(ctx, async (db): Promise<HoldOutcome> => {
            const schedule = await readBookingScheduleInTx(db, ctx, input.scheduleId);
            if (!schedule) throw notFound('This booking schedule does not exist.', { reason: 'CRM_BOOKING_SCHEDULE_NOT_FOUND' });
            if (schedule.status !== 'ACTIVE') {
                throw new ConflictError('This schedule is not taking bookings.', { reason: 'CRM_BOOKING_SCHEDULE_CLOSED', status: schedule.status });
            }
            if (!(await hostMayHostInTx(db, ctx, schedule.hostUserId, schedule.connectionId))) {
                throw new ConflictError('The host can no longer host on this calendar.', { reason: 'CRM_BOOKING_HOST_UNAVAILABLE' });
            }
            const person = await db.crmPerson.findFirst({
                where: { id: input.personId, tenantId: ctx.tenantId, ...visiblePersonWhere(ctx) },
                select: { id: true, visibility: true, ownerUserId: true },
            });
            if (!person) throw notFound('Person not found.', { reason: 'CRM_PERSON_NOT_FOUND' });
            if (person.visibility === 'PRIVATE' && !(person.ownerUserId === ctx.userId && schedule.hostUserId === ctx.userId)) {
                throw new ConflictError('A private person is booked only by their owner, as host.', { reason: 'CRM_BOOKING_PERSON_PRIVATE' });
            }
            const now = new Date();
            const rules = bookingRulesOf(schedule);
            const slot = offeredStart(rules, startsAt, now);
            if (!slot) throw slotNotOffered();
            const holdExpiresAt = new Date(Math.min(now.getTime() + schedule.holdMinutes * 60_000, slot.startsAt.getTime()));
            if (holdExpiresAt.getTime() - now.getTime() < CRM_BOOKING_HOLD_MIN_MS) throw slotNotOffered();

            const busy = await readCalendarBusyInTx(db, ctx, schedule.connectionId, { from: slot.blockedFrom, to: slot.blockedUntil }, { refreshIfStale: true });
            if (!busy || busy.freshness.state !== 'FRESH') {
                return { kind: 'NOT_FRESH', freshness: busy?.freshness ?? null, refreshRequested: busy?.refreshRequested ?? false };
            }
            if (overlapsTaken(busy.intervals.map((b) => ({ from: b.startsAt, to: b.endsAt })), slot)) return { kind: 'BUSY' };

            await lockHostBookingsInTx(db, ctx.tenantId, schedule.hostUserId);
            // A lapsed hold of this host in the way no longer takes its time.
            await db.crmBooking.updateMany({
                where: {
                    tenantId: ctx.tenantId,
                    hostUserId: schedule.hostUserId,
                    status: 'HELD',
                    holdExpiresAt: { lte: new Date(now.getTime() - CRM_BOOKING_EXPIRY_MARGIN_MS) },
                    blockedFrom: { lt: slot.blockedUntil },
                    blockedUntil: { gt: slot.blockedFrom },
                },
                data: { status: 'EXPIRED', version: { increment: 1 } },
            });
            const created = await db.crmBooking.create({
                data: {
                    tenantId: ctx.tenantId,
                    scheduleId: schedule.id,
                    hostUserId: schedule.hostUserId,
                    personId: person.id,
                    startsAt: slot.startsAt,
                    endsAt: slot.endsAt,
                    blockedFrom: slot.blockedFrom,
                    blockedUntil: slot.blockedUntil,
                    timeZone: schedule.timeZone,
                    status: 'HELD',
                    holdExpiresAt,
                    commandId,
                    createdByUserId: ctx.userId,
                },
                select: bookingSelect,
            });
            const link = await issueBookingLinkInTx(db, ctx, {
                bookingId: created.id,
                purpose: 'CONFIRM',
                expiresAt: holdExpiresAt,
                createdByUserId: ctx.userId,
                // The hold's command id is the booking's; a link's names a reissue.
                commandId: null,
            });
            await logEvent(db, ctx, {
                action: 'CRM_BOOKING_HELD',
                entityType: 'CrmBooking',
                entityId: created.id,
                details: 'Booking slot held',
                detailsJson: {
                    category: 'custom',
                    event: 'crm_booking_held',
                    scheduleId: schedule.id,
                    personId: person.id,
                    targetUserId: schedule.hostUserId,
                    startsAt: created.startsAt.toISOString(),
                    holdExpiresAt: holdExpiresAt.toISOString(),
                },
            });
            return { kind: 'HELD', booking: created, link: { token: link.token, expiresAt: link.expiresAt } };
        });
    } catch (err) {
        if (isBookingOverlapRefusal(err)) throw slotTaken();
        if (isUniqueViolation(err)) {
            const again = await replayHold(ctx, commandId, input, startsAt);
            if (again) return again;
        }
        throw err;
    }
    if (outcome.kind === 'NOT_FRESH') throw calendarNotFresh(outcome.freshness, outcome.refreshRequested);
    if (outcome.kind === 'BUSY') throw slotTaken();
    return { booking: viewOf(ctx, outcome.booking, new Date(), false), confirmLink: outcome.link, replayed: false };
}

async function replayHold(
    ctx: RequestContext,
    commandId: string,
    input: CrmBookingHoldInput,
    startsAt: Date,
): Promise<CrmBookingHoldResult | null> {
    const existing = await runInTenantContext(ctx, (db) =>
        db.crmBooking.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: bookingSelect }),
    );
    if (!existing) return null;
    const same = existing.createdByUserId === ctx.userId
        && existing.scheduleId === input.scheduleId
        && existing.personId === input.personId
        && existing.startsAt.getTime() === startsAt.getTime();
    if (!same) {
        throw new ConflictError('This command id was already used for another booking.', { reason: 'CRM_BOOKING_COMMAND_REUSED' });
    }
    return { booking: viewOf(ctx, existing, new Date(), null), confirmLink: null, replayed: true };
}

// ─── Reads ───────────────────────────────────────────────────────────────

export interface CrmBookingListQuery {
    scheduleId?: string;
    personId?: string;
    hostUserId?: string;
    status?: CrmBookingStatus;
    from?: string;
    to?: string;
    conflictsOnly?: boolean;
}

/**
 * The bookings the caller may see, by start, from `from` (default: the
 * start of yesterday) to `to`, at most 200; `truncated` says more exist.
 * Each upcoming hold or confirmed booking says whether the calendar now
 * takes its time, read once per calendar, and whether its host can still
 * open CRM. `conflictsOnly` keeps those that need somebody for either reason.
 */
export async function listCrmBookings(
    ctx: RequestContext,
    query: CrmBookingListQuery = {},
): Promise<{ items: CrmBookingView[]; truncated: boolean }> {
    await assertCrm(ctx, 'view', 'CrmBooking');
    const now = new Date();
    const from = query.from !== undefined ? instantField(query.from, 'from') : new Date(now.getTime() - 86_400_000);
    const to = query.to !== undefined ? instantField(query.to, 'to') : null;
    const where: Prisma.CrmBookingWhereInput = {
        tenantId: ctx.tenantId,
        ...visibleBookingWhere(ctx),
        startsAt: { gte: from, ...(to ? { lt: to } : {}) },
        ...(query.scheduleId !== undefined ? { scheduleId: isRecordId(query.scheduleId) ? query.scheduleId : '-' } : {}),
        ...(query.personId !== undefined ? { personId: isRecordId(query.personId) ? query.personId : '-' } : {}),
        ...(query.hostUserId !== undefined ? { hostUserId: isRecordId(query.hostUserId) ? query.hostUserId : '-' } : {}),
        ...(query.status !== undefined ? { status: query.status } : {}),
    };
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.crmBooking.findMany({
            where,
            orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
            select: bookingSelect,
            take: CRM_BOOKING_LIST_MAX + 1,
        });
        const truncated = rows.length > CRM_BOOKING_LIST_MAX;
        const page = rows.slice(0, CRM_BOOKING_LIST_MAX);
        const conflicts = await conflictsInTx(db, ctx, page, now);
        const ahead = page.filter((r) => isAhead(r, now));
        const away = await hostsAwayInTx(db, ctx.tenantId, ahead.map((r) => r.hostUserId));
        const items = page.map((r) => viewOf(ctx, r, now, conflicts.get(r.id) ?? null, isAhead(r, now) ? away.has(r.hostUserId) : null));
        return { items: query.conflictsOnly ? items.filter((i) => i.calendarConflict === true || i.hostAway === true) : items, truncated };
    });
}

/** A hold that stands or a confirmed booking, not started yet. */
function isAhead(row: CrmBookingRow, now: Date): boolean {
    const status = effectiveBookingStatus(row, now);
    return (status === 'HELD' || status === 'CONFIRMED') && row.startsAt.getTime() > now.getTime();
}

/** Per booking, whether the calendar now takes its time: one busy read per calendar over the bookings' span. */
async function conflictsInTx(db: PrismaTx, ctx: RequestContext, rows: CrmBookingRow[], now: Date): Promise<Map<string, boolean | null>> {
    const out = new Map<string, boolean | null>();
    const byCalendar = new Map<string, CrmBookingRow[]>();
    for (const r of rows) {
        if (!isAhead(r, now)) continue;
        const list = byCalendar.get(r.schedule.connectionId) ?? [];
        list.push(r);
        byCalendar.set(r.schedule.connectionId, list);
    }
    for (const [connectionId, list] of byCalendar) {
        const from = new Date(Math.min(...list.map((r) => r.blockedFrom.getTime())));
        const to = new Date(Math.max(...list.map((r) => r.blockedUntil.getTime())));
        if (to.getTime() - from.getTime() > 90 * 86_400_000) continue;
        const busy = await readCalendarBusyInTx(db, ctx, connectionId, { from, to }, { refreshIfStale: false });
        if (!busy || busy.freshness.state !== 'FRESH') continue;
        const taken = busy.intervals.map((b) => ({ from: b.startsAt, to: b.endsAt }));
        for (const r of list) out.set(r.id, overlapsTaken(taken, r));
    }
    return out;
}

export async function getCrmBooking(ctx: RequestContext, bookingId: string): Promise<CrmBookingView> {
    await assertCrm(ctx, 'view', 'CrmBooking', isRecordId(bookingId) ? bookingId : '-');
    return runInTenantContext(ctx, async (db) => {
        const row = await readVisibleBooking(db, ctx, bookingId);
        if (!row) throw bookingNotFound();
        const now = new Date();
        const conflict = await calendarConflictInTx(db, ctx, row, now);
        const away = isAhead(row, now) ? (await hostsAwayInTx(db, ctx.tenantId, [row.hostUserId])).has(row.hostUserId) : null;
        return viewOf(ctx, row, now, conflict, away);
    });
}

// ─── Seller acts ─────────────────────────────────────────────────────────

async function assertMayWorkBooking(ctx: RequestContext, row: CrmBookingRow): Promise<void> {
    if (row.createdByUserId === ctx.userId || row.hostUserId === ctx.userId) return;
    await assertCrm(ctx, 'team_manage', 'CrmBooking', row.id);
}

/**
 * Cancel a hold or a confirmed booking that has not started, naming the
 * version read. Cancelling a cancelled booking replays it. Its unused links
 * are revoked.
 */
export async function cancelCrmBooking(
    ctx: RequestContext,
    bookingId: string,
    input: { expectedVersion: number; reason?: CrmBookingCancelReason },
): Promise<{ booking: CrmBookingView; replayed: boolean }> {
    await assertCrm(ctx, 'accounts_manage', 'CrmBooking', isRecordId(bookingId) ? bookingId : '-');
    const reason = input.reason ?? 'SELLER_REQUEST';
    if (!(CRM_BOOKING_CANCEL_REASONS as readonly string[]).includes(reason)) {
        throw badRequest('Choose a reason from the list.', { reason: 'CRM_BOOKING_CANCEL_REASON_INVALID', field: 'reason' });
    }
    return runInTenantContext(ctx, async (db) => {
        const row = await readVisibleBooking(db, ctx, bookingId);
        if (!row) throw bookingNotFound();
        await assertMayWorkBooking(ctx, row);
        const now = new Date();
        if (row.status === 'CANCELLED') return { booking: viewOf(ctx, row, now, null), replayed: true };
        const status = effectiveBookingStatus(row, now);
        if (!(status === 'HELD' || (status === 'CONFIRMED' && row.startsAt.getTime() > now.getTime()))) {
            throw new ConflictError('This booking can no longer be cancelled.', { reason: 'CRM_BOOKING_NOT_CANCELLABLE', status });
        }
        if (row.version !== input.expectedVersion) throw staleVersion('CrmBooking', row.version);
        const moved = await db.crmBooking.updateMany({
            where: { id: row.id, tenantId: ctx.tenantId, version: row.version, status: row.status },
            data: {
                status: 'CANCELLED',
                cancelledAt: now,
                cancelledBy: 'SELLER',
                cancelledByUserId: ctx.userId,
                cancelReason: reason,
                version: { increment: 1 },
            },
        });
        if (moved.count !== 1) {
            const latest = await readVisibleBooking(db, ctx, bookingId);
            throw staleVersion('CrmBooking', latest?.version ?? row.version);
        }
        await revokeUnusedBookingLinksInTx(db, ctx, row.id, ctx.userId);
        await logEvent(db, ctx, {
            action: 'CRM_BOOKING_CANCELLED',
            entityType: 'CrmBooking',
            entityId: row.id,
            details: 'Booking cancelled',
            detailsJson: { category: 'custom', event: 'crm_booking_cancelled', by: 'SELLER', cancelReason: reason, fromStatus: row.status },
        });
        const after = (await readVisibleBooking(db, ctx, bookingId))!;
        return { booking: viewOf(ctx, after, now, null), replayed: false };
    });
}

/**
 * Record whether a confirmed meeting happened, once it has started, naming
 * the version read. The same outcome again replays it; the other is 409.
 */
export async function recordCrmBookingOutcome(
    ctx: RequestContext,
    bookingId: string,
    input: { expectedVersion: number; outcome: CrmBookingOutcome },
): Promise<{ booking: CrmBookingView; replayed: boolean }> {
    await assertCrm(ctx, 'accounts_manage', 'CrmBooking', isRecordId(bookingId) ? bookingId : '-');
    if (!(CRM_BOOKING_OUTCOMES as readonly string[]).includes(input.outcome)) {
        throw badRequest('Choose a reason from the list.', { reason: 'CRM_BOOKING_OUTCOME_INVALID', field: 'outcome' });
    }
    return runInTenantContext(ctx, async (db) => {
        const row = await readVisibleBooking(db, ctx, bookingId);
        if (!row) throw bookingNotFound();
        await assertMayWorkBooking(ctx, row);
        const now = new Date();
        if (row.status === input.outcome) return { booking: viewOf(ctx, row, now, null), replayed: true };
        if (row.status === 'ATTENDED' || row.status === 'NO_SHOW') {
            throw new ConflictError('Whether this meeting happened is already recorded.', { reason: 'CRM_BOOKING_OUTCOME_RECORDED' });
        }
        if (row.status !== 'CONFIRMED' || row.startsAt.getTime() > now.getTime()) {
            throw new ConflictError('Record this once a confirmed meeting has started.', { reason: 'CRM_BOOKING_OUTCOME_TOO_EARLY', status: effectiveBookingStatus(row, now) });
        }
        if (row.version !== input.expectedVersion) throw staleVersion('CrmBooking', row.version);
        const moved = await db.crmBooking.updateMany({
            where: { id: row.id, tenantId: ctx.tenantId, version: row.version, status: 'CONFIRMED' },
            data: { status: input.outcome, outcomeAt: now, outcomeByUserId: ctx.userId, version: { increment: 1 } },
        });
        if (moved.count !== 1) {
            const latest = await readVisibleBooking(db, ctx, bookingId);
            throw staleVersion('CrmBooking', latest?.version ?? row.version);
        }
        await logEvent(db, ctx, {
            action: 'CRM_BOOKING_OUTCOME_RECORDED',
            entityType: 'CrmBooking',
            entityId: row.id,
            details: 'Booking outcome recorded',
            detailsJson: { category: 'custom', event: 'crm_booking_outcome_recorded', outcome: input.outcome },
        });
        const after = (await readVisibleBooking(db, ctx, bookingId))!;
        return { booking: viewOf(ctx, after, now, null), replayed: false };
    });
}

/**
 * New links for a booking whose customer lost theirs: a CONFIRM link for a
 * standing hold, a RESCHEDULE and a CANCEL link for a confirmed booking that
 * has not started. The unused links of the same purposes are revoked. Each
 * token is shown once; the same command id replays without them.
 */
export async function issueCrmBookingLinks(
    ctx: RequestContext,
    bookingId: string,
    input: { commandId: string },
): Promise<{ booking: CrmBookingView; links: Array<{ purpose: CrmBookingLinkPurpose; token: string; expiresAt: string }>; replayed: boolean }> {
    await assertCrm(ctx, 'accounts_manage', 'CrmBooking', isRecordId(bookingId) ? bookingId : '-');
    const commandId = commandIdField(input.commandId);
    try {
        return await runInTenantContext(ctx, async (db) => {
            const row = await readVisibleBooking(db, ctx, bookingId);
            if (!row) throw bookingNotFound();
            await assertMayWorkBooking(ctx, row);
            const now = new Date();
            const replay = await replayLinks(db, ctx, row, commandId, now);
            if (replay) return replay;
            const status = effectiveBookingStatus(row, now);
            const purposes: CrmBookingLinkPurpose[] = status === 'HELD'
                ? ['CONFIRM']
                : status === 'CONFIRMED' && row.startsAt.getTime() > now.getTime()
                    ? ['RESCHEDULE', 'CANCEL']
                    : [];
            if (purposes.length === 0) {
                throw new ConflictError('This booking takes no new links.', { reason: 'CRM_BOOKING_NO_LINKS', status });
            }
            await revokeUnusedBookingLinksInTx(db, ctx, row.id, ctx.userId, purposes);
            const expiresAt = status === 'HELD' ? row.holdExpiresAt : row.startsAt;
            const links = [];
            for (const purpose of purposes) {
                links.push(
                    await issueBookingLinkInTx(db, ctx, {
                        bookingId: row.id,
                        purpose,
                        expiresAt,
                        createdByUserId: ctx.userId,
                        commandId: purpose === 'CONFIRM' ? commandId : `${commandId}:${purpose === 'RESCHEDULE' ? 'R' : 'C'}`,
                    }),
                );
            }
            await logEvent(db, ctx, {
                action: 'CRM_BOOKING_LINK_ISSUED',
                entityType: 'CrmBooking',
                entityId: row.id,
                details: 'Booking links issued',
                detailsJson: { category: 'custom', event: 'crm_booking_link_issued', purposes },
            });
            return {
                booking: viewOf(ctx, row, now, null),
                links: links.map((l) => ({ purpose: l.purpose, token: l.token, expiresAt: l.expiresAt })),
                replayed: false,
            };
        });
    } catch (err) {
        if (isUniqueViolation(err)) {
            const again = await runInTenantContext(ctx, async (db) => {
                const row = await readVisibleBooking(db, ctx, bookingId);
                return row ? replayLinks(db, ctx, row, commandId, new Date()) : null;
            });
            if (again) return again;
        }
        throw err;
    }
}

async function replayLinks(db: PrismaTx, ctx: RequestContext, row: CrmBookingRow, commandId: string, now: Date) {
    const used = await db.crmBookingLink.findFirst({
        where: { tenantId: ctx.tenantId, commandId: { in: [commandId, `${commandId}:R`, `${commandId}:C`] } },
        select: { bookingId: true, createdByUserId: true },
    });
    if (!used) return null;
    if (used.bookingId !== row.id || used.createdByUserId !== ctx.userId) {
        throw new ConflictError('This command id was already used for another booking.', { reason: 'CRM_BOOKING_COMMAND_REUSED' });
    }
    return { booking: viewOf(ctx, row, now, null), links: [], replayed: true };
}
