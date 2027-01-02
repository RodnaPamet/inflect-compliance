/**
 * Paid leave as the ledger and the contracts give it (Inflect Business
 * P22.3), for the balance a person reads and the check a request meets.
 *
 * A leave counts in the year of its last day, which is the day its entries
 * carry, so January's leave approved in December takes nothing from this
 * year's figure. A request is checked at the end of its own year and of every
 * later year something is already promised in: leave taken late in one year
 * never overdraws what was agreed for the next.
 *
 * Leave lapses two years after the end of its year (P32.3; КТ чл. 176а). The
 * ledger's entries stay as they were written; which days lapsed is worked out
 * from them each time, the oldest days being used first.
 */
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import { earnedLeaveByYear, leaveBalance, leaveCheckDay, type LeaveMovement } from '@/lib/erp/hr/leave';
import { leaveNotices, leaveYears, SERVICE_MONTHS_FOR_LEAVE, serviceReachedOn, type LeaveTaken, type LeaveYears } from '@/lib/erp/hr/leave-years';
import type { LeaveBalanceView } from '@/lib/erp/hr/wire';
import { labourRecordsInTx, type LabourRecord } from './labour-records';
import { todayIn } from './records';
import type { TimeEmployment } from './time-employments';

const ENTRIES_MAX = 50_000;

export interface LeaveLedger {
    readonly entries: ReadonlyArray<LeaveMovement & { readonly entryOn: string; readonly startsOn: string }>;
    /** Paid leave still waiting for a decision. */
    readonly requested: readonly LeaveTaken[];
    /** The day the opening balance was counted on. */
    readonly openedOn: string | null;
    readonly service: LabourRecord<'SERVICE_BEFORE'> | null;
    readonly openingYears: LabourRecord<'OPENING_YEARS'> | null;
    /** By the year the leave is for. */
    readonly postponed: ReadonlyMap<string, LabourRecord<'LEAVE_POSTPONED'>>;
}

/** The ledgers of several people, in as many reads as one person's takes. */
export async function readLeaveLedgersInTx(db: PrismaTx, tenantId: string, employmentIds: readonly string[]): Promise<Map<string, LeaveLedger>> {
    const ids = [...new Set(employmentIds)];
    const where = { tenantId, employmentId: { in: ids } };
    const entries = await db.erpLeaveEntry.findMany({
        where, select: { employmentId: true, entryKind: true, days: true, entryOn: true, absence: { select: { startsOn: true } } }, take: ENTRIES_MAX + 1,
    });
    const requested = await db.erpAbsence.findMany({
        where: { ...where, absenceKind: 'PAID_LEAVE', absenceStatus: 'REQUESTED' },
        select: { employmentId: true, workingDays: true, startsOn: true, endsOn: true }, take: ENTRIES_MAX + 1,
    });
    if (entries.length > ENTRIES_MAX || requested.length > ENTRIES_MAX) {
        throw new ConflictError('There is more leave on record than one reading covers.', { reason: 'ERP_HR_LEAVE_TOO_MUCH' });
    }
    const service = await labourRecordsInTx(db, tenantId, 'SERVICE_BEFORE', ids);
    const openingYears = await labourRecordsInTx(db, tenantId, 'OPENING_YEARS', ids);
    const postponed = await labourRecordsInTx(db, tenantId, 'LEAVE_POSTPONED', ids);
    const entriesOf = Map.groupBy(entries, (e) => e.employmentId);
    const requestedOf = Map.groupBy(requested, (r) => r.employmentId);
    return new Map(ids.map((id): [string, LeaveLedger] => {
        const own = (entriesOf.get(id) ?? []).map((e) => {
            const entryOn = dateAsDay(e.entryOn);
            return { entryKind: e.entryKind, days: e.days, entryOn, startsOn: e.absence ? dateAsDay(e.absence.startsOn) : entryOn };
        });
        return [id, {
            entries: own,
            requested: (requestedOf.get(id) ?? []).map((r) => ({ days: r.workingDays, startsOn: dateAsDay(r.startsOn), endsOn: dateAsDay(r.endsOn) })),
            openedOn: own.find((e) => e.entryKind === 'OPENING')?.entryOn ?? null,
            service: service.get(id)?.get('-') ?? null, openingYears: openingYears.get(id)?.get('-') ?? null, postponed: postponed.get(id) ?? new Map(),
        }];
    }));
}

export async function readLeaveLedgerInTx(db: PrismaTx, tenantId: string, employmentId: string): Promise<LeaveLedger> {
    const ledger = (await readLeaveLedgersInTx(db, tenantId, [employmentId])).get(employmentId);
    if (!ledger) throw new RangeError('one ledger was asked for');
    return ledger;
}

/** The first day of work, recorded or registered; null before the hire is registered. */
export function employedFrom(e: Pick<TimeEmployment, 'actualStartOn' | 'registeredStartOn'>): string | null {
    return e.actualStartOn ?? e.registeredStartOn;
}

type Employed = Pick<TimeEmployment, 'actualStartOn' | 'registeredStartOn' | 'endedOn' | 'versions'>;

/** Each year's leave through a day, `more` leave beside the ledger's taken as well. */
export function leaveStanding(e: Employed, ledger: LeaveLedger, through: string, more: readonly LeaveTaken[] = []): { readonly years: LeaveYears; readonly earned: number } {
    const start = employedFrom(e);
    // The opening balance holds everything earned before its day.
    const from = start !== null && ledger.openedOn !== null && ledger.openedOn > start ? ledger.openedOn : start;
    const earned = from === null ? [] : earnedLeaveByYear(e.versions, from, e.endedOn, through);
    const opening = ledger.openedOn === null ? null : {
        asOf: ledger.openedOn, days: ledger.entries.filter((m) => m.entryKind === 'OPENING').reduce((n, m) => n + m.days, 0), years: ledger.openingYears?.facts.years ?? null,
    };
    return {
        earned: earned.reduce((n, y) => n + y.days, 0),
        years: leaveYears({
            earned, opening, through,
            taken: [...ledger.entries.filter((m) => m.entryKind !== 'OPENING').map((m) => ({ days: 0 - m.days, startsOn: m.startsOn, endsOn: m.entryOn })), ...more],
            postponed: [...ledger.postponed].map(([year, p]) => ({ year: Number(year), days: p.facts.days, reasonEndedIn: p.facts.reasonEndedIn })),
        }),
    };
}

/** The balance through the end of this year; `available` is already less what waits for a decision. */
export function leaveBalanceView(e: TimeEmployment, ledger: LeaveLedger, now: Date): LeaveBalanceView {
    const today = todayIn(e.timeZone, now);
    const through = leaveCheckDay(today);
    const { years, earned } = leaveStanding(e, ledger, through);
    const b = leaveBalance(ledger.entries.filter((m) => m.entryKind === 'OPENING' || m.entryOn <= through), earned, through);
    const requested = ledger.requested.filter((r) => r.endsOn <= through).reduce((n, r) => n + r.days, 0);
    const start = employedFrom(e);
    const known = ledger.openedOn ?? start ?? today;
    return {
        employmentId: e.id, ...b, requested, lapsed: years.lapsed, available: years.available - requested, openingRecorded: ledger.openedOn !== null,
        years: years.years,
        // Nothing is left to use once the employment ended: what was not used is paid (КТ чл. 224).
        notices: start === null || e.endedOn !== null ? [] : leaveNotices(
            years, today, Number(known.slice(0, 4)) + (ledger.openedOn === null || known.endsWith('-01-01') ? 0 : 1),
            { stated: ledger.service !== null, startOn: start },
        ),
    };
}

/**
 * Refuse paid leave the balance does not cover. A new request also leaves
 * room for the ones waiting; an approval does not, or two that no longer fit
 * together would block each other. In a first job leave waits for four months
 * of service (КТ чл. 155, ал. 2): refused once somebody stated the service
 * before, and a notice on the balance until then, never a guess.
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
    const start = employedFrom(e);
    if (start !== null && ledger.service !== null && ledger.service.facts.months < SERVICE_MONTHS_FOR_LEAVE) {
        const from = serviceReachedOn(start, ledger.service.facts.months);
        if (leave.startsOn < from) {
            throw new ConflictError('In a first job paid leave begins after four months of service.', { reason: 'ERP_HR_LEAVE_BEFORE_SERVICE', from });
        }
    }
    const requested = waiting === 'KEEP_ROOM' ? ledger.requested : [];
    const promised = [...ledger.entries.map((m) => m.entryOn), ...requested.map((r) => r.endsOn), leave.endsOn];
    const years = new Set(promised.filter((d) => d >= leave.endsOn).map(leaveCheckDay));
    for (const through of years) {
        if (leaveStanding(e, ledger, through, [...requested, leave]).years.available < 0) {
            throw new ConflictError('There is not enough paid leave left for these days.', { reason: 'ERP_HR_LEAVE_INSUFFICIENT' });
        }
    }
}
