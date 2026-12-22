/**
 * Who of the caller's people is away, and what leave waits for the caller
 * (Inflect Business P22.3; P22.H "a manager sees medical details").
 *
 * The team is whoever the HR directory names the caller as manager of, asked
 * on every read, so a former manager sees nobody and none of the past. A date
 * away carries no reason and no reference, and days that touch are one span:
 * leave followed by sickness reads as one stretch away. Leave still asked for
 * says paid or unpaid, because the caller decides it.
 *
 * @module usecases/erp/hr/availability
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db-context';
import { badRequest, ConflictError } from '@/lib/errors/types';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import type { TeamAvailability, TeamLeaveRequest } from '@/lib/erp/hr/wire';
import { addCalendarDays } from '@/lib/working-days';
import { readHrCallerInTx } from './absence-views';
import { assertErpHr, openEmploymentWhere } from './policy';
import { requireDay } from './records';

const MAX_DAYS = 92;
const TEAM_MAX = 500;
const ABSENCES_MAX = 5_000;

type Span = { startsOn: string; endsOn: string };

/** Spans in order of their start, cut to the window and joined where they touch. */
function joinSpans(spans: readonly Span[], from: string, to: string): Span[] {
    const joined: Span[] = [];
    for (const s of spans) {
        const startsOn = s.startsOn < from ? from : s.startsOn;
        const endsOn = s.endsOn > to ? to : s.endsOn;
        const last = joined.at(-1);
        if (last && startsOn <= addCalendarDays(last.endsOn, 1)) last.endsOn = endsOn > last.endsOn ? endsOn : last.endsOn;
        else joined.push({ startsOn, endsOn });
    }
    return joined;
}

/** Refused rather than cut short: a person left out would read as at work. */
function assertWhole(read: number, max: number): void {
    if (read > max) {
        throw new ConflictError('This team is too large to read at once. Choose a shorter period.', { reason: 'ERP_HR_TEAM_TOO_LARGE' });
    }
}

export async function readTeamAvailability(ctx: RequestContext, input: { readonly from: string; readonly to: string }, now: Date = new Date()): Promise<TeamAvailability> {
    await assertErpHr(ctx, 'team_view', 'ErpAbsence');
    const from = requireDay(input.from, 'from');
    const to = requireDay(input.to, 'to');
    if (to < from || to >= addCalendarDays(from, MAX_DAYS)) {
        throw badRequest('Choose a period of 1 to 92 days.', { reason: 'ERP_FIELD_INVALID', field: 'to', max: MAX_DAYS });
    }
    return runInTenantContext(ctx, async (db) => {
        const caller = await readHrCallerInTx(db, ctx, now);
        if (caller.managerEmployeeId === null) return { from, to, members: [], requests: [] };
        const people = await db.employee.findMany({
            where: { tenantId: ctx.tenantId, managerEmployeeId: caller.managerEmployeeId, id: { notIn: [...caller.employeeIds] } },
            select: { id: true, fullName: true },
            orderBy: [{ fullName: 'asc' }, { id: 'asc' }],
            take: TEAM_MAX + 1,
        });
        assertWhole(people.length, TEAM_MAX);
        const team = await db.erpEmployment.findMany({
            where: {
                tenantId: ctx.tenantId, employeeId: { in: people.map((p) => p.id) }, status: { in: ['READY_TO_START', 'ACTIVE'] },
                ...openEmploymentWhere(ctx),
            },
            select: { id: true, employeeId: true },
            take: TEAM_MAX + 1,
        });
        assertWhole(team.length, TEAM_MAX);
        const teamIds = team.map((e) => e.id);
        // Neither the kind nor the id is read, so neither can be returned.
        const away = await db.erpAbsence.findMany({
            where: {
                tenantId: ctx.tenantId, employmentId: { in: teamIds }, absenceStatus: 'APPROVED',
                startsOn: { lte: dayAsDate(to) }, endsOn: { gte: dayAsDate(from) },
            },
            select: { employmentId: true, startsOn: true, endsOn: true },
            orderBy: { startsOn: 'asc' },
            take: ABSENCES_MAX + 1,
        });
        assertWhole(away.length, ABSENCES_MAX);
        // Every request that waits, whatever its dates: one outside the period would otherwise wait unseen.
        const waiting = await db.erpAbsence.findMany({
            where: {
                tenantId: ctx.tenantId, employmentId: { in: teamIds }, absenceStatus: 'REQUESTED',
                absenceKind: { in: ['PAID_LEAVE', 'UNPAID_LEAVE'] }, requestedByUserId: { not: caller.userId },
            },
            select: { id: true, employmentId: true, absenceKind: true, startsOn: true, endsOn: true, workingDays: true, version: true },
            orderBy: [{ startsOn: 'asc' }, { id: 'asc' }],
            take: ABSENCES_MAX + 1,
        });
        assertWhole(waiting.length, ABSENCES_MAX);

        const nameOf = new Map(people.map((p) => [p.id, p.fullName]));
        const personOf = new Map(team.map((e) => [e.id, nameOf.get(e.employeeId) ?? null]));
        const spansOf = new Map<string, Span[]>(teamIds.map((id) => [id, []]));
        for (const a of away) spansOf.get(a.employmentId)?.push({ startsOn: dateAsDay(a.startsOn), endsOn: dateAsDay(a.endsOn) });
        const order = new Map(people.map((p, i) => [p.id, i]));
        return {
            from,
            to,
            members: [...team]
                .sort((a, b) => (order.get(a.employeeId) ?? 0) - (order.get(b.employeeId) ?? 0))
                .map((e) => ({ employmentId: e.id, employeeName: personOf.get(e.id) ?? null, away: joinSpans(spansOf.get(e.id) ?? [], from, to) })),
            requests: waiting.map((r) => ({
                absenceId: r.id, employmentId: r.employmentId, employeeName: personOf.get(r.employmentId) ?? null,
                // The where admits only the two kinds a manager decides.
                absenceKind: r.absenceKind as TeamLeaveRequest['absenceKind'],
                startsOn: dateAsDay(r.startsOn), endsOn: dateAsDay(r.endsOn), workingDays: r.workingDays, version: r.version,
            })),
        };
    });
}
