/**
 * The calendar read-back (Islestone module A18b; Islestone's
 * `calendar-read-back.ts`, sub-phase 3.3c, same licensor; its ADR 0011 §1 and
 * §4 and owner decisions 225, 227, 230, 231, 232 and 235).
 *
 * Run inside one connection's run (`runCalendarSync`), BEFORE the push, so a
 * change Islestone will not take is put back in the same run, and so the push
 * never overwrites a day a member moved before it was read.
 *
 * WHO. The member, re-resolved when the run happens. A member without
 * `pm_work_items.edit` (a Viewer, or a role that took it away) has a read-only
 * feed (decision 235): nothing is read BACK from it. No change is applied and
 * nobody is notified; the calendar is still listed, only so that a moved event
 * returns at the next push (the push rewrites only what it knows changed) and a
 * deleted one is not pushed again (decision 232 concerns the event, not the item).
 *
 * WHAT. Only the calendar Inflect made, only the events this feed recorded
 * (matched by remote id; anything else in the calendar is ignored), and only
 * three facts of each: deleted, its version, its last day (decision 231). A
 * version equal to the one Islestone stored after its own write is never a
 * change. A day still equal to the pushed day means something else changed (a
 * title, the link, attendees): not read (decision 225).
 *
 * A MOVED DAY on an item event is applied as the member, through the item's
 * own versioned edit (`updateWorkItem` with `via: 'calendar'`): every check an
 * edit has, and a closed item refused; audited `WORK_ITEM_UPDATED` naming
 * `dueDate` with `via` and the provider, the due bell and the watchers' as for
 * any edit. ONLY while the item's due date still equals the row's
 * `pushedDueDate` (decision 230): otherwise Islestone's newer date wins.
 *
 * NOT APPLIED (a stale change, a refused edit, every moved milestone event,
 * decision 227): the row is marked to be pushed again, so the push of this very
 * run puts Islestone's date back, and the member gets one bell per event and
 * changed day (decision 230), never an email.
 *
 * DELETED (decision 232): an event deleted in the calendar leaves the item or
 * milestone untouched; its row moves to REMOVED_IN_CALENDAR and is not pushed
 * again until its due date changes or the member asks to resync. The whole
 * calendar deleted: the connection is marked (it is Platform's) and this feed's
 * rows go; the member is offered "Recreate" or to take the work items out.
 */
import type { CalendarProvider, CalendarSyncedEventKind } from '@prisma/client';

import { decideReadBack, type RemoteEvent } from '@/app-layer/domain/pm/calendar-read-back';
import { CalendarGoneError } from '@/app-layer/integrations/providers/calendar/calendar-http';
import type { CalendarReader, ReadBackListing } from '@/app-layer/integrations/providers/pm-calendar/reader';
import { calendarFeedIsReadOnly } from '@/app-layer/policies/pm/calendar-sync';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { CalendarSyncRepository, type SyncedEventRow } from '@/app-layer/repositories/pm/CalendarSyncRepository';
import type { RequestContext } from '@/app-layer/types';
import { AppError } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { recordCalendarSyncInbound } from '@/lib/pm/calendar-sync/metrics';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';

import { ringCalendarChangeNotApplied, type CalendarChangeRefusal } from './bells';
import { noteCalendarRemoved, type FeedRef } from './calendar-sync-state';
import { FIELD_HIDDEN, FIELD_SET_UNMET } from './field-set';
import { getWorkItem, updateWorkItem } from './work-item';

/** The most recorded events a run asks for one by one (Graph's absent events). */
export const READ_BACK_LOOKUP_CAP = 50;

export interface ReadBackCounts {
    applied: number;
    refused: number;
    stale: number;
    milestoneReverted: number;
    removed: number;
    /** A read-only feed's moved events, put back without a word (decision 235). */
    reverted: number;
}

export type ReadBackResult = { outcome: 'skipped'; reason: 'NOTHING_RECORDED' } | { outcome: 'read'; counts: ReadBackCounts } | { outcome: 'calendar_removed' };

const dayOf = (d: Date) => d.toISOString().slice(0, 10);

type Where = { connectionId: string; kind: CalendarSyncedEventKind; sourceId: string };
const whereOf = (connectionId: string, row: SyncedEventRow): Where => ({
    connectionId,
    kind: row.kind,
    sourceId: (row.kind === 'WORK_ITEM' ? row.workItemId : row.milestoneId) ?? '',
});

interface Refusal {
    reason: CalendarChangeRefusal;
    /** The item's key, or the milestone's name. */
    label: string;
    /** Its page inside the workspace. */
    path: string;
}

/** What a refused edit means to the member, or null for a failure that is not a refusal. */
export function readBackRefusalOf(err: unknown): CalendarChangeRefusal | 'VERSION_CONFLICT' | 'GONE' | null {
    if (!(err instanceof AppError)) return null;
    if (err.status === 404) return 'GONE';
    if (err.status === 403) return 'NO_EDIT';
    const reason = (err.details as { reason?: unknown } | undefined)?.reason;
    if (reason === 'VERSION_CONFLICT') return 'VERSION_CONFLICT';
    if (reason === 'PROJECT_ARCHIVED' || reason === 'ITEM_CLOSED' || reason === 'START_AFTER_DUE') return reason;
    // A field set the date cannot satisfy is refused like a field the type hides.
    if (reason === FIELD_HIDDEN || reason === FIELD_SET_UNMET) return 'FIELD_HIDDEN';
    return null;
}

type Applied = { kind: 'applied' } | { kind: 'gone' } | { kind: 'refused'; refusal: Refusal };

/**
 * Apply one moved day on an item event as the member (decision 225), or say
 * why not. A version conflict is read once more: still the pushed day, the
 * edit is tried again; moved meanwhile, it is stale.
 */
async function applyMovedDay(member: RequestContext, workItemId: string, pushedDueDate: string, movedTo: string, provider: CalendarProvider): Promise<Applied> {
    let current: Awaited<ReturnType<typeof getWorkItem>>;
    try {
        current = await getWorkItem(member, workItemId);
    } catch (err) {
        // Gone, or out of the member's sight: the push deletes its event.
        if (readBackRefusalOf(err) !== null) return { kind: 'gone' };
        throw err;
    }
    const refused = (reason: CalendarChangeRefusal): Applied => ({ kind: 'refused', refusal: { reason, label: current.key, path: `/pm/work-items/${current.key}` } });
    for (let attempt = 0; attempt < 2; attempt += 1) {
        // Decision 230: only while Islestone's date is still the one it pushed.
        if (current.dueDate !== pushedDueDate) return refused('STALE');
        try {
            await updateWorkItem(member, workItemId, { dueDate: movedTo }, current.version, { via: 'calendar', provider });
            return { kind: 'applied' };
        } catch (err) {
            const r = readBackRefusalOf(err);
            if (r === 'GONE') return { kind: 'gone' };
            if (r === 'VERSION_CONFLICT') {
                if (attempt === 1) return refused('STALE');
                current = await getWorkItem(member, workItemId);
                continue;
            }
            if (r) return refused(r);
            throw err;
        }
    }
    return refused('STALE');
}

/** Read the member's calendar back, before the push. */
export async function readBackCalendar(input: {
    sys: RequestContext;
    /** The member as they stand now: a day they moved in their calendar is their own edit. */
    member: RequestContext;
    connection: FeedRef & { calendarId: string; syncCursor: string | null };
    reader: CalendarReader;
    window: { from: string; to: string };
}): Promise<ReadBackResult> {
    const { sys, member, connection, reader } = input;
    // Decision 235: from a read-only feed nothing is read back (no change applied, nobody notified).
    const readOnly = calendarFeedIsReadOnly(member);
    const rows = (await runInPmReadContext(sys, (db) => CalendarSyncRepository.syncedEvents(db, sys, connection.id))).filter((r) => r.remoteEventId);
    if (rows.length === 0) return { outcome: 'skipped', reason: 'NOTHING_RECORDED' };

    let listing: ReadBackListing | 'calendar_gone';
    try {
        listing = await reader.read(connection.calendarId, { cursor: connection.syncCursor, window: input.window });
    } catch (err) {
        if (!(err instanceof CalendarGoneError)) throw err;
        listing = 'calendar_gone';
    }
    if (listing === 'calendar_gone') {
        await noteCalendarRemoved(sys, connection, connection.calendarId);
        return { outcome: 'calendar_removed' };
    }

    const byRemote = new Map(rows.map((r) => [r.remoteEventId, r]));
    const seen = new Map<string, RemoteEvent>();
    for (const event of listing.events) if (byRemote.has(event.remoteEventId)) seen.set(event.remoteEventId, event);
    if (listing.absentMeansChanged) {
        // Graph: a recorded event the window does not hold was deleted, or moved out of the window.
        const absent = rows.filter((r) => !seen.has(r.remoteEventId) && r.state !== 'REMOVED_IN_CALENDAR').slice(0, READ_BACK_LOOKUP_CAP);
        for (const row of absent) {
            // guardrail-allow: n+1 — at most READ_BACK_LOOKUP_CAP provider calls, one per event absent from the window.
            const found = await reader.get(connection.calendarId, row.remoteEventId);
            seen.set(row.remoteEventId, found === 'gone' ? { remoteEventId: row.remoteEventId, remoteVersion: null, deleted: true, time: null } : found);
        }
    }

    const counts: ReadBackCounts = { applied: 0, refused: 0, stale: 0, milestoneReverted: 0, removed: 0, reverted: 0 };
    for (const [remoteEventId, event] of seen) {
        const row = byRemote.get(remoteEventId)!;
        const pushedDueDate = dayOf(row.pushedDueDate);
        const decision = decideReadBack({ remoteEventId, remoteVersion: row.remoteVersion, pushedDueDate, state: row.state }, event);
        const where = whereOf(connection.id, row);
        if (decision.kind === 'none') continue;
        if (decision.kind === 'forget') {
            // guardrail-allow: n+1 — one write per recorded event the calendar changed (bounded by the run's rows).
            await runInPmContext(sys, (db) => CalendarSyncRepository.drop(db, sys, where));
            continue;
        }
        if (decision.kind === 'removed') {
            await runInPmContext(sys, (db) => CalendarSyncRepository.markState(db, sys, where, 'REMOVED_IN_CALENDAR', null));
            counts.removed += 1;
            continue;
        }

        // A moved day.
        if (readOnly) {
            // A read-only feed: put back by this run's push, without a word.
            await runInPmContext(sys, (db) => CalendarSyncRepository.markState(db, sys, where, 'FAILED', 'REFUSED'));
            counts.reverted += 1;
            continue;
        }
        let refusal: Refusal | null = null;
        if (row.kind === 'MILESTONE') {
            // Decision 227: milestones are read-only from a calendar. One out of the member's sight by now has no name to give: the push deletes its event.
            const label = await runInPmReadContext(sys, async (db) => CalendarSyncRepository.milestoneLabel(db, sys, await visibleProjects(member, db), where.sourceId));
            if (label) refusal = { reason: 'MILESTONE', label: label.name, path: `/pm/projects/${label.keyPrefix}/milestones/${where.sourceId}` };
            counts.milestoneReverted += 1;
            recordCalendarSyncInbound({ provider: connection.provider, outcome: 'milestone_reverted' });
        } else {
            const outcome = await applyMovedDay(member, where.sourceId, pushedDueDate, decision.movedTo, connection.provider);
            if (outcome.kind === 'applied') {
                await runInPmContext(sys, (db) =>
                    CalendarSyncRepository.recordReadBackApplied(db, sys, where, { pushedDueDate: new Date(`${decision.movedTo}T00:00:00.000Z`), remoteVersion: event.remoteVersion }),
                );
                counts.applied += 1;
                recordCalendarSyncInbound({ provider: connection.provider, outcome: 'applied' });
                continue;
            }
            if (outcome.kind === 'refused') refusal = outcome.refusal;
            const stale = refusal?.reason === 'STALE';
            counts[stale ? 'stale' : 'refused'] += 1;
            recordCalendarSyncInbound({ provider: connection.provider, outcome: stale ? 'stale' : 'refused' });
        }
        // Not applied: pushed again by this very run, so Islestone's date comes back.
        await runInPmContext(sys, async (db) => {
            await CalendarSyncRepository.markState(db, sys, where, 'FAILED', 'REFUSED');
            if (refusal) await ringCalendarChangeNotApplied(db, sys, member.userId, { ...refusal, clientEventId: row.clientEventId, movedTo: decision.movedTo });
        });
    }

    // Google's cursor, when the listing gave one; an unchanged calendar keeps the stored one (no write).
    const { nextCursor } = listing;
    if (nextCursor && (listing.events.length > 0 || !connection.syncCursor)) {
        await runInPmContext(sys, (db) => CalendarSyncRepository.setCursor(db, sys, connection.id, nextCursor));
    }
    if (Object.values(counts).some((n) => n > 0)) {
        logger.info('calendar read back', { component: 'pm-calendar-sync', tenantId: sys.tenantId, provider: connection.provider, ...counts });
    }
    return { outcome: 'read', counts };
}
