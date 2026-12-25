/**
 * Paid leave as the ledger and the contracts give it (Inflect Business
 * P22.3), for the balance a person reads and the check a request meets.
 *
 * A leave counts in the year of its last day, which is the day its entries
 * carry, so January's leave approved in December takes nothing from this
 * year's figure. A request is checked at the end of its own year and of every
 * later year something is already promised in: leave taken late in one year
 * never overdraws what was agreed for the next.
 */
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import { earnedLeaveDays, leaveBalance, leaveCheckDay, type LeaveMovement } from '@/lib/erp/hr/leave';
import type { LeaveBalanceView } from '@/lib/erp/hr/wire';
import { todayIn } from './records';
import type { TimeEmployment } from './time-employments';

interface LeaveLedger {
    readonly entries: ReadonlyArray<LeaveMovement & { readonly entryOn: string }>;
    /** Paid leave still waiting for a decision. */
    readonly requested: ReadonlyArray<{ readonly days: number; readonly endsOn: string }>;
    /** The day the opening balance was counted on. */
    readonly openedOn: string | null;
}

export async function readLeaveLedgerInTx(db: PrismaTx, tenantId: string, employmentId: string): Promise<LeaveLedger> {
    const entries = await db.erpLeaveEntry.findMany({
        where: { tenantId, employmentId },
        select: { entryKind: true, days: true, entryOn: true },
        take: 10_000,
    });
    const requested = await db.erpAbsence.findMany({
        where: { tenantId, employmentId, absenceKind: 'PAID_LEAVE', absenceStatus: 'REQUESTED' },
        select: { workingDays: true, endsOn: true },
        take: 1_000,
    });
    const opening = entries.find((e) => e.entryKind === 'OPENING');
    return {
        entries: entries.map((e) => ({ entryKind: e.entryKind, days: e.days, entryOn: dateAsDay(e.entryOn) })),
        requested: requested.map((r) => ({ days: r.workingDays, endsOn: dateAsDay(r.endsOn) })),
        openedOn: opening ? dateAsDay(opening.entryOn) : null,
    };
}

/** The first day of work, recorded or registered; null before the hire is registered. */
export function employedFrom(e: TimeEmployment): string | null {
    return e.actualStartOn ?? e.registeredStartOn;
}

function balanceAt(e: TimeEmployment, ledger: LeaveLedger, through: string) {
    const start = employedFrom(e);
    // The opening balance holds everything earned before its day.
    const from = start !== null && ledger.openedOn !== null && ledger.openedOn > start ? ledger.openedOn : start;
    const earned = from === null ? 0 : earnedLeaveDays(e.versions, from, e.endedOn, through);
    return leaveBalance(ledger.entries.filter((m) => m.entryKind === 'OPENING' || m.entryOn <= through), earned, through);
}

/** The balance through the end of this year; `available` is already less what waits for a decision. */
export function leaveBalanceView(e: TimeEmployment, ledger: LeaveLedger, now: Date): LeaveBalanceView {
    const b = balanceAt(e, ledger, leaveCheckDay(todayIn(e.timeZone, now)));
    const requested = ledger.requested.filter((r) => r.endsOn <= b.through).reduce((n, r) => n + r.days, 0);
    return { employmentId: e.id, ...b, requested, available: b.available - requested, openingRecorded: ledger.openedOn !== null };
}

/**
 * Refuse paid leave the balance does not cover. A new request also leaves
 * room for the ones waiting; an approval does not, or two that no longer fit
 * together would block each other.
 */
export function refuseUncoveredLeave(
    e: TimeEmployment,
    ledger: LeaveLedger,
    leave: { readonly days: number; readonly startsOn: string; readonly endsOn: string },
    waiting: 'KEEP_ROOM' | 'IGNORE',
): void {
    if (ledger.openedOn !== null && leave.startsOn < ledger.openedOn) {
        throw new ConflictError('Leave before the opening balance is already counted in it.', { reason: 'ERP_HR_LEAVE_BEFORE_OPENING' });
    }
    const requested = waiting === 'KEEP_ROOM' ? ledger.requested : [];
    const promised = [...ledger.entries.map((m) => m.entryOn), ...requested.map((r) => r.endsOn), leave.endsOn];
    const years = new Set(promised.filter((d) => d >= leave.endsOn).map(leaveCheckDay));
    for (const through of years) {
        const held = requested.filter((r) => r.endsOn <= through).reduce((n, r) => n + r.days, 0);
        if (balanceAt(e, ledger, through).available - held < leave.days) {
            throw new ConflictError('There is not enough paid leave left for these days.', { reason: 'ERP_HR_LEAVE_INSUFFICIENT' });
        }
    }
}
