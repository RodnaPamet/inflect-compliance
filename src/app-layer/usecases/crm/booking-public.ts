/**
 * CRM booking links, the customer's side (Inflect Business P08.3b): the
 * customer opens `/api/crm-booking/<token>` to see a booking and, while the
 * link stands, confirm a hold, move a confirmed booking to another offered
 * time, or cancel it.
 *
 * THE WORKSPACE IS THIS MODULE'S OUTPUT. The caller is nobody: no session,
 * no key, no workspace. The token's SHA-256 is the only thing that names the
 * link, read by its unique key with the global client. Everything afterwards
 * runs inside the link's workspace, as the system principal
 * `system:crm-booking`:
 *
 *   - the link must not be revoked, and must be read within a week of the
 *     later of its expiry and the meeting's end;
 *   - the workspace must not be deleted and must hold CRM now;
 *   - to CONFIRM a hold, the booking's HOST must still be an ACTIVE member who
 *     may read CRM: nobody is left with a meeting its host does not know of.
 *
 * Every one of those refusals is the same 404, so a token tells its holder
 * nothing about why. A host who left, or lost CRM, does not take a confirmed
 * meeting's links along (#7022): its customer may still cancel it, and is told
 * that it can no longer be moved online. A link that resolves shows the booking's time, zone,
 * the schedule's label and its state, and nothing else of CRM: no person,
 * no host, no calendar, no event.
 *
 * Each link is SINGLE-USE. Using it is a conditional update the database
 * refuses on a used, revoked or expired link, in the same transaction as
 * the act, so a failed act leaves the link unused. Posting to a used link
 * again, or at the same moment as the post that uses it, shows what it did
 * (`replayed: true`) and does nothing more, so a repeated cancellation or a
 * double click is safe.
 *
 *   - CONFIRM: a standing hold becomes CONFIRMED, unless the host's calendar,
 *     read fresh, now takes its time: then the hold is cancelled (SYSTEM,
 *     CALENDAR_CONFLICT) and the customer asked for another time. A calendar
 *     that cannot be read fresh does not stop a confirmation: the hold was
 *     taken from fresh busy times. Confirming gives a RESCHEDULE and a
 *     CANCEL link, shown once.
 *   - RESCHEDULE: a confirmed booking that has not started moves to another
 *     time its schedule offers now from fresh busy times, as a new CONFIRMED
 *     booking naming the one it replaced, in one transaction. A move the
 *     database refuses leaves the old booking as it was. Only while its host
 *     may read CRM.
 *   - CANCEL: a confirmed booking that has not started is CANCELLED by the
 *     customer, whether its host is still there or not.
 *
 * Nothing here sends a message or writes the host's calendar.
 */
import type { CrmBookingLinkPurpose, CrmBookingStatus } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import type { RequestContext } from '@/app-layer/types';
import { buildSystemContext, resolveMemberContext } from '@/app-layer/context-system';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound, NotFoundError } from '@/lib/errors/types';
import { readHeldModules } from '@/lib/server/module-grants.server';
import { DEFAULT_LOCALE, resolveLocale, type Locale } from '@/lib/locale-constants';
import { logger } from '@/lib/observability/logger';
import { offeredStart, overlapsTaken } from '@/lib/crm/booking-slots';
import { readCalendarBusyInTx, type CrmCalendarFreshness } from './calendar-sync';
import {
    bookingRulesOf,
    bookingScheduleSelect,
    hostMayHostInTx,
    scheduleSlotsInTx,
    slotJson,
    slotRangeField,
    type CrmBookingScheduleRow,
    type CrmBookingSlotJson,
    type CrmBookingSlotState,
} from './booking-schedules';
import {
    CRM_BOOKING_EXPIRY_MARGIN_MS,
    CRM_BOOKING_LINK_TOKEN,
    calendarNotFresh,
    effectiveBookingStatus,
    isBookingOverlapRefusal,
    lockHostBookingsInTx,
    isBookingTriggerRefusal,
    issueBookingLinkInTx,
    revokeUnusedBookingLinksInTx,
    sha256Hex,
    slotNotOffered,
    slotTaken,
} from './bookings';
import { holdsCrmKey } from './policy';

export const CRM_BOOKING_PRINCIPAL = 'system:crm-booking';
/** How long after the later of its expiry and the meeting's end a link still shows its booking. */
export const CRM_BOOKING_LINK_READ_GRACE_MS = 7 * 86_400_000;
/** The days of slots a reschedule link shows at once. */
export const CRM_BOOKING_PUBLIC_SLOT_DAYS = 7;

export interface PublicBookingView {
    purpose: CrmBookingLinkPurpose;
    linkUsed: boolean;
    booking: {
        status: CrmBookingStatus;
        startsAt: string;
        endsAt: string;
        timeZone: string;
        scheduleLabel: string;
        durationMinutes: number;
        holdExpiresAt: string | null;
    };
    /** Confirmed and not started yet: the meeting stands, whatever this link can still do. */
    upcoming: boolean;
    /** Where a rescheduled booking moved to. */
    movedTo: { startsAt: string; endsAt: string; timeZone: string } | null;
    can: { confirm: boolean; reschedule: boolean; cancel: boolean };
    /** The times a reschedule link may move to, from the day asked; only while it can reschedule. */
    slots: { state: CrmBookingSlotState; freshness: CrmCalendarFreshness | null; fromDate: string; days: number; items: CrmBookingSlotJson[] } | null;
}

export interface PublicBookingActResult {
    view: PublicBookingView;
    /** The new links this act gave, each shown once. */
    links: Array<{ purpose: CrmBookingLinkPurpose; token: string; expiresAt: string }>;
    replayed: boolean;
}

function linkNotFound() {
    return notFound('This booking link does not open anything.', { reason: 'CRM_BOOKING_LINK_NOT_FOUND' });
}

function holdExpired() {
    return new ConflictError('This hold has expired. Ask for a new time.', { reason: 'CRM_BOOKING_HOLD_EXPIRED' });
}

function linkClosed() {
    return new ConflictError('This booking can no longer be changed with this link.', { reason: 'CRM_BOOKING_LINK_CLOSED' });
}

const linkSelect = {
    id: true,
    tenantId: true,
    bookingId: true,
    linkPurpose: true,
    expiresAt: true,
    usedAt: true,
    revokedAt: true,
} as const;

const publicBookingSelect = {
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
    version: true,
    createdByUserId: true,
    schedule: { select: bookingScheduleSelect },
    rescheduledTo: { select: { startsAt: true, endsAt: true, timeZone: true } },
} as const;

interface Resolved {
    system: RequestContext;
    link: {
        id: string;
        tenantId: string;
        bookingId: string;
        purpose: CrmBookingLinkPurpose;
        expiresAt: Date;
        usedAt: Date | null;
        /** Whether the booking's host is still an ACTIVE member who may read CRM. */
        hostReads: boolean;
    };
    /** The workspace's language, the one the link's page is shown in. */
    locale: Locale;
}

/** The link a token names and the context to act in, or the one 404. */
async function resolveLink(token: string): Promise<Resolved> {
    if (typeof token !== 'string' || !CRM_BOOKING_LINK_TOKEN.test(token)) throw linkNotFound();
    const link = await prisma.crmBookingLink.findUnique({
        where: { tokenHash: sha256Hex(token) },
        select: {
            ...linkSelect,
            booking: { select: { hostUserId: true, endsAt: true } },
            tenant: { select: { id: true, slug: true, organizationId: true, deletedAt: true, defaultLocale: true } },
        },
    });
    const now = Date.now();
    if (!link || link.revokedAt || link.tenant.deletedAt) throw linkNotFound();
    if (Math.max(link.expiresAt.getTime(), link.booking.endsAt.getTime()) + CRM_BOOKING_LINK_READ_GRACE_MS <= now) throw linkNotFound();
    const heldModules = await readHeldModules(link.tenant);
    if (!heldModules.includes('CRM')) throw linkNotFound();
    const host = await resolveMemberContext({ tenantId: link.tenantId, userId: link.booking.hostUserId, job: 'crm-booking' });
    const hostReads = host !== null && holdsCrmKey(host, 'view');
    if (!hostReads && link.linkPurpose === 'CONFIRM') throw linkNotFound();
    const system: RequestContext = {
        ...buildSystemContext({
            tenantId: link.tenantId,
            tenantSlug: link.tenant.slug,
            job: 'crm-booking',
            principal: CRM_BOOKING_PRINCIPAL,
            heldModules,
            permissions: { canRead: true, canWrite: true, canAdmin: false, canAudit: false, canExport: false },
        }),
        actorType: 'SYSTEM',
    };
    return {
        system,
        link: { id: link.id, tenantId: link.tenantId, bookingId: link.bookingId, purpose: link.linkPurpose, expiresAt: link.expiresAt, usedAt: link.usedAt, hostReads },
        locale: resolveLocale(link.tenant.defaultLocale),
    };
}

type PublicBookingRow = NonNullable<Awaited<ReturnType<typeof readBooking>>>;

function readBooking(db: PrismaTx, ctx: RequestContext, bookingId: string) {
    return db.crmBooking.findFirst({ where: { id: bookingId, tenantId: ctx.tenantId }, select: publicBookingSelect });
}

function isUpcoming(row: PublicBookingRow, now: Date): boolean {
    return row.status === 'CONFIRMED' && row.startsAt.getTime() > now.getTime();
}

function capabilities(link: Resolved['link'] & { usedAt: Date | null }, row: PublicBookingRow, now: Date) {
    const open = link.usedAt === null && link.expiresAt.getTime() > now.getTime();
    const status = effectiveBookingStatus(row, now);
    const upcoming = isUpcoming(row, now);
    return {
        confirm: open && link.purpose === 'CONFIRM' && status === 'HELD',
        reschedule: open && link.purpose === 'RESCHEDULE' && upcoming && link.hostReads && row.schedule.status === 'ACTIVE',
        cancel: open && link.purpose === 'CANCEL' && upcoming,
    };
}

function viewOf(link: Resolved['link'], row: PublicBookingRow, now: Date, slots: PublicBookingView['slots']): PublicBookingView {
    const status = effectiveBookingStatus(row, now);
    return {
        purpose: link.purpose,
        linkUsed: link.usedAt !== null,
        booking: {
            status,
            startsAt: row.startsAt.toISOString(),
            endsAt: row.endsAt.toISOString(),
            timeZone: row.timeZone,
            scheduleLabel: row.schedule.scheduleLabel,
            durationMinutes: Math.round((row.endsAt.getTime() - row.startsAt.getTime()) / 60_000),
            holdExpiresAt: status === 'HELD' ? row.holdExpiresAt.toISOString() : null,
        },
        upcoming: isUpcoming(row, now),
        movedTo: row.rescheduledTo
            ? { startsAt: row.rescheduledTo.startsAt.toISOString(), endsAt: row.rescheduledTo.endsAt.toISOString(), timeZone: row.rescheduledTo.timeZone }
            : null,
        can: capabilities(link, row, now),
        slots,
    };
}

async function currentLink(db: PrismaTx, resolved: Resolved): Promise<Resolved['link']> {
    const fresh = await db.crmBookingLink.findFirst({ where: { id: resolved.link.id, tenantId: resolved.link.tenantId }, select: linkSelect });
    return fresh ? { ...resolved.link, usedAt: fresh.usedAt } : resolved.link;
}

/** Open a booking link: the booking as it stands and, for a reschedule link that can still move it, the times it may move to. */
export async function readCrmBookingLink(token: string, query: { fromDate?: string } = {}): Promise<PublicBookingView> {
    const resolved = await resolveLink(token);
    const { system } = resolved;
    return runInTenantContext(system, async (db) => {
        const row = await readBooking(db, system, resolved.link.bookingId);
        if (!row) throw linkNotFound();
        const now = new Date();
        let slots: PublicBookingView['slots'] = null;
        if (capabilities(resolved.link, row, now).reschedule) {
            const range = slotRangeField({ fromDate: query.fromDate, days: CRM_BOOKING_PUBLIC_SLOT_DAYS }, row.schedule, now);
            const listing = await scheduleSlotsInTx(db, system, row.schedule, range, now, { excludeBookingId: row.id, refreshIfStale: true });
            slots = {
                state: listing.state,
                freshness: listing.freshness,
                fromDate: listing.fromDate,
                days: listing.days,
                items: listing.slots.filter((s) => s.startsAt.getTime() !== row.startsAt.getTime()).map(slotJson),
            };
        }
        return viewOf(resolved.link, row, now, slots);
    });
}

/**
 * Whether a booking link opens its page, and the language to show it in
 * (P08.3d). The page asks exactly what the API asks (`resolveLink`): a link
 * that names nothing live, whose workspace no longer holds CRM, or that would
 * confirm a time of a host who may no longer read it opens nothing, shown in the default language, and the
 * page then reads nothing. An open link is shown in its workspace's default
 * language: the customer is outside the workspace, so the product knows no
 * language of theirs. A check that fails for any other reason lets the page
 * render and ask the API, which answers for itself.
 */
export async function readCrmBookingLinkPage(token: string): Promise<{ opens: boolean; locale: Locale }> {
    try {
        const resolved = await resolveLink(token);
        return { opens: true, locale: resolved.locale };
    } catch (err) {
        if (err instanceof NotFoundError) return { opens: false, locale: DEFAULT_LOCALE };
        logger.warn('crm_booking_link.page_check_failed', {
            component: 'crm-booking',
            error: err instanceof Error ? err.message : String(err),
        });
        return { opens: true, locale: DEFAULT_LOCALE };
    }
}

type ActOutcome =
    | { kind: 'DONE'; result: PublicBookingActResult }
    | { kind: 'NOT_FRESH'; freshness: CrmCalendarFreshness | null; refreshRequested: boolean }
    | { kind: 'CONFLICT_CANCELLED' };

/**
 * Claim a link for its one use. `REFUSED` when it is used, revoked or
 * expired. Two posts of one link at once (a double click) both find it
 * unused, and the second waits on the first's claim: when that one commits,
 * the second's claim misses, and it answers the first's act as a replay,
 * exactly as a later post of the used link would be answered (P08.H). It
 * never answers "expired" for a hold the first post just confirmed.
 *
 * A database refusal of an expired link aborts the transaction, so nothing
 * is read after one: only a claim that matched no row looks again.
 */
async function claimOrReplay(db: PrismaTx, ctx: RequestContext, link: Resolved['link'], now: Date): Promise<'CLAIMED' | 'REFUSED' | ActOutcome> {
    try {
        const moved = await db.crmBookingLink.updateMany({
            where: { id: link.id, tenantId: ctx.tenantId, usedAt: null, revokedAt: null, expiresAt: { gt: now } },
            data: { usedAt: now },
        });
        if (moved.count === 1) return 'CLAIMED';
    } catch (err) {
        if (isBookingTriggerRefusal(err, 'CRM_BOOKING_LINK_EXPIRED')) return 'REFUSED';
        throw err;
    }
    const used = await db.crmBookingLink.findFirst({ where: { id: link.id, tenantId: ctx.tenantId }, select: { usedAt: true } });
    if (!used?.usedAt) return 'REFUSED';
    const after = await readBooking(db, ctx, link.bookingId);
    if (!after) return 'REFUSED';
    return { kind: 'DONE', result: { view: viewOf({ ...link, usedAt: used.usedAt }, after, now, null), links: [], replayed: true } };
}

/**
 * Use a booking link for what it is for, as described above. A reschedule
 * names the new start (`startsAt`, an ISO instant); the others take nothing.
 */
export async function actOnCrmBookingLink(token: string, body: { startsAt?: string }): Promise<PublicBookingActResult> {
    const resolved = await resolveLink(token);
    const { system } = resolved;
    if (resolved.link.purpose !== 'RESCHEDULE' && body.startsAt !== undefined) {
        throw badRequest('Only a reschedule link takes a new time.', { reason: 'CRM_BOOKING_START_NOT_TAKEN', field: 'startsAt' });
    }
    let newStart: Date | null = null;
    if (resolved.link.purpose === 'RESCHEDULE') {
        const d = typeof body.startsAt === 'string' ? new Date(body.startsAt) : null;
        if (!d || Number.isNaN(d.getTime()) || !/^\d{4}-\d{2}-\d{2}T/.test(body.startsAt as string)) {
            throw badRequest('Send the start as an ISO date and time.', { reason: 'CRM_BOOKING_START_INVALID', field: 'startsAt' });
        }
        newStart = d;
    }

    let outcome: ActOutcome;
    try {
        outcome = await runInTenantContext(system, async (db): Promise<ActOutcome> => {
            const row = await readBooking(db, system, resolved.link.bookingId);
            if (!row) throw linkNotFound();
            const now = new Date();
            const link = await currentLink(db, resolved);
            if (link.usedAt !== null) {
                return { kind: 'DONE', result: { view: viewOf(link, row, now, null), links: [], replayed: true } };
            }
            const can = capabilities(link, row, now);
            if (link.purpose === 'CONFIRM') {
                if (!can.confirm) {
                    if (row.status === 'HELD') throw holdExpired();
                    throw linkClosed();
                }
                return confirmInTx(db, system, link, row, now);
            }
            if (link.purpose === 'CANCEL') {
                if (!can.cancel) throw linkClosed();
                return cancelInTx(db, system, link, row, now);
            }
            if (!can.reschedule) throw linkClosed();
            return rescheduleInTx(db, system, link, row, newStart!, now);
        });
    } catch (err) {
        if (isBookingOverlapRefusal(err)) throw slotTaken();
        if (isBookingTriggerRefusal(err, 'CRM_BOOKING_HOLD_EXPIRED') || isBookingTriggerRefusal(err, 'CRM_BOOKING_LINK_EXPIRED')) throw holdExpired();
        throw err;
    }
    if (outcome.kind === 'NOT_FRESH') throw calendarNotFresh(outcome.freshness, outcome.refreshRequested);
    if (outcome.kind === 'CONFLICT_CANCELLED') {
        throw new ConflictError('The host is no longer free at this time. Ask for a new time.', { reason: 'CRM_BOOKING_CALENDAR_CONFLICT' });
    }
    return outcome.result;
}

async function confirmInTx(db: PrismaTx, ctx: RequestContext, link: Resolved['link'], row: PublicBookingRow, now: Date): Promise<ActOutcome> {
    const claim = await claimOrReplay(db, ctx, link, now);
    if (claim === 'REFUSED') throw holdExpired();
    if (claim !== 'CLAIMED') return claim;
    const busy = await readCalendarBusyInTx(db, ctx, row.schedule.connectionId, { from: row.blockedFrom, to: row.blockedUntil }, { refreshIfStale: true });
    if (busy && busy.freshness.state === 'FRESH' && overlapsTaken(busy.intervals.map((b) => ({ from: b.startsAt, to: b.endsAt })), row)) {
        // The calendar took the time after the hold: release it rather than confirm a double booking.
        const moved = await db.crmBooking.updateMany({
            where: { id: row.id, tenantId: ctx.tenantId, status: 'HELD', version: row.version },
            data: { status: 'CANCELLED', cancelledAt: now, cancelledBy: 'SYSTEM', cancelReason: 'CALENDAR_CONFLICT', version: { increment: 1 } },
        });
        if (moved.count !== 1) throw linkClosed();
        await revokeUnusedBookingLinksInTx(db, ctx, row.id, null);
        await logEvent(db, ctx, {
            action: 'CRM_BOOKING_CANCELLED',
            entityType: 'CrmBooking',
            entityId: row.id,
            details: 'Booking cancelled',
            detailsJson: { category: 'custom', event: 'crm_booking_cancelled', by: 'SYSTEM', cancelReason: 'CALENDAR_CONFLICT', fromStatus: 'HELD' },
        });
        return { kind: 'CONFLICT_CANCELLED' };
    }
    const moved = await db.crmBooking.updateMany({
        where: { id: row.id, tenantId: ctx.tenantId, status: 'HELD', version: row.version, holdExpiresAt: { gt: now } },
        data: { status: 'CONFIRMED', confirmedAt: now, version: { increment: 1 } },
    });
    if (moved.count !== 1) throw holdExpired();
    await revokeUnusedBookingLinksInTx(db, ctx, row.id, null, ['CONFIRM']);
    const links = await issueManageLinks(db, ctx, row.id, row.startsAt);
    await logEvent(db, ctx, {
        action: 'CRM_BOOKING_CONFIRMED',
        entityType: 'CrmBooking',
        entityId: row.id,
        details: 'Booking confirmed by the customer',
        detailsJson: { category: 'custom', event: 'crm_booking_confirmed', startsAt: row.startsAt.toISOString() },
    });
    const after = (await readBooking(db, ctx, row.id))!;
    return { kind: 'DONE', result: { view: viewOf({ ...link, usedAt: now }, after, now, null), links, replayed: false } };
}

async function cancelInTx(db: PrismaTx, ctx: RequestContext, link: Resolved['link'], row: PublicBookingRow, now: Date): Promise<ActOutcome> {
    const claim = await claimOrReplay(db, ctx, link, now);
    if (claim === 'REFUSED') throw linkClosed();
    if (claim !== 'CLAIMED') return claim;
    const moved = await db.crmBooking.updateMany({
        where: { id: row.id, tenantId: ctx.tenantId, status: 'CONFIRMED', version: row.version, startsAt: { gt: now } },
        data: { status: 'CANCELLED', cancelledAt: now, cancelledBy: 'CUSTOMER', cancelReason: 'CUSTOMER_REQUEST', version: { increment: 1 } },
    });
    if (moved.count !== 1) throw linkClosed();
    await revokeUnusedBookingLinksInTx(db, ctx, row.id, null);
    await logEvent(db, ctx, {
        action: 'CRM_BOOKING_CANCELLED',
        entityType: 'CrmBooking',
        entityId: row.id,
        details: 'Booking cancelled',
        detailsJson: { category: 'custom', event: 'crm_booking_cancelled', by: 'CUSTOMER', cancelReason: 'CUSTOMER_REQUEST', fromStatus: 'CONFIRMED' },
    });
    const after = (await readBooking(db, ctx, row.id))!;
    return { kind: 'DONE', result: { view: viewOf({ ...link, usedAt: now }, after, now, null), links: [], replayed: false } };
}

async function rescheduleInTx(
    db: PrismaTx,
    ctx: RequestContext,
    link: Resolved['link'],
    row: PublicBookingRow,
    newStart: Date,
    now: Date,
): Promise<ActOutcome> {
    const schedule: CrmBookingScheduleRow = row.schedule;
    if (!(await hostMayHostInTx(db, ctx, schedule.hostUserId, schedule.connectionId))) throw linkClosed();
    const slot = offeredStart(bookingRulesOf(schedule), newStart, now);
    if (!slot || slot.startsAt.getTime() === row.startsAt.getTime()) throw slotNotOffered();
    const busy = await readCalendarBusyInTx(db, ctx, schedule.connectionId, { from: slot.blockedFrom, to: slot.blockedUntil }, { refreshIfStale: true });
    if (!busy || busy.freshness.state !== 'FRESH') {
        return { kind: 'NOT_FRESH', freshness: busy?.freshness ?? null, refreshRequested: busy?.refreshRequested ?? false };
    }
    if (overlapsTaken(busy.intervals.map((b) => ({ from: b.startsAt, to: b.endsAt })), slot)) throw slotTaken();
    // The host's booking writes wait their turn before the link's claim (#6567).
    await lockHostBookingsInTx(db, ctx.tenantId, schedule.hostUserId);
    const claim = await claimOrReplay(db, ctx, link, now);
    if (claim === 'REFUSED') throw linkClosed();
    if (claim !== 'CLAIMED') return claim;

    const replaced = await db.crmBooking.updateMany({
        where: { id: row.id, tenantId: ctx.tenantId, status: 'CONFIRMED', version: row.version, startsAt: { gt: now } },
        data: { status: 'RESCHEDULED', rescheduledAt: now, version: { increment: 1 } },
    });
    if (replaced.count !== 1) throw linkClosed();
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
            personId: row.personId,
            startsAt: slot.startsAt,
            endsAt: slot.endsAt,
            blockedFrom: slot.blockedFrom,
            blockedUntil: slot.blockedUntil,
            timeZone: schedule.timeZone,
            status: 'CONFIRMED',
            holdExpiresAt: now,
            confirmedAt: now,
            rescheduledFromId: row.id,
            commandId: `link:${link.id}`,
            createdByUserId: row.createdByUserId,
        },
        select: { id: true },
    });
    await revokeUnusedBookingLinksInTx(db, ctx, row.id, null);
    const links = await issueManageLinks(db, ctx, created.id, slot.startsAt);
    await logEvent(db, ctx, {
        action: 'CRM_BOOKING_RESCHEDULED',
        entityType: 'CrmBooking',
        entityId: row.id,
        details: 'Booking moved by the customer',
        detailsJson: {
            category: 'custom',
            event: 'crm_booking_rescheduled',
            newBookingId: created.id,
            fromStartsAt: row.startsAt.toISOString(),
            toStartsAt: slot.startsAt.toISOString(),
        },
    });
    const after = (await readBooking(db, ctx, row.id))!;
    return { kind: 'DONE', result: { view: viewOf({ ...link, usedAt: now }, after, now, null), links, replayed: false } };
}

async function issueManageLinks(db: PrismaTx, ctx: RequestContext, bookingId: string, startsAt: Date) {
    const out = [];
    for (const purpose of ['RESCHEDULE', 'CANCEL'] as const) {
        const l = await issueBookingLinkInTx(db, ctx, { bookingId, purpose, expiresAt: startsAt, createdByUserId: null, commandId: null });
        out.push({ purpose: l.purpose, token: l.token, expiresAt: l.expiresAt });
    }
    return out;
}
