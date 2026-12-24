/**
 * The pure employment rules held as PROPERTIES over many made-up inputs
 * (Inflect Business P22 review). The generator is seeded, so a failure comes
 * back the same way every time. Expected values are worked out here from the
 * calendar, never by calling the function under test a second time.
 */
import { addCalendarDays, bulgarianHolidays, type CalendarDay } from '@/lib/working-days';
import { localInstant, overtimeOf, plannedShift, shiftDay, shiftMinutes, workedMinutes } from '@/lib/erp/hr/attendance';
import { eachDay, isScheduledDay, isoWeekDay, liveVersions, scheduledDaysIn, versionInForce, type ContractTerms } from '@/lib/erp/hr/contracts';
import { deadlineState, nextWorkingDay, registerClockStartsOn, registerDeadline, remediationDeadline } from '@/lib/erp/hr/deadlines';
import { earnedLeaveDays, leaveBalance, type LeaveMovement } from '@/lib/erp/hr/leave';
import { adjustedLines, monthBlockers, monthTimeLines, type MonthAbsence, type MonthEmployment, type MonthLine, type MonthShift } from '@/lib/erp/hr/months';
import { nextSubmission, startBlocker, submissionIsOpen, submissionStepAllowed, type SubmissionStatus } from '@/lib/erp/hr/submissions';

const SOFIA = 'Europe/Sofia';

/** mulberry32: small, seeded, good enough for test inputs. */
function random(seed: number) {
    let a = seed;
    const next = () => {
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const int = (from: number, to: number) => from + Math.floor(next() * (to - from + 1));
    return { int, chance: (p: number) => next() < p, pick: <T>(of: readonly T[]): T => of[int(0, of.length - 1)] };
}
type Random = ReturnType<typeof random>;

const dayAfter = (from: CalendarDay, n: number) => addCalendarDays(from, n);
const terms = (over: Partial<ContractTerms> & { id: string }): ContractTerms => ({
    revision: 1, changeKind: 'INITIAL', correctsVersionId: null, effectiveFrom: '2025-06-02', termEndsOn: null,
    workDays: [1, 2, 3, 4, 5], dailyMinutes: 480, startMinute: 540, breakMinutes: 60, annualLeaveDays: 20, ...over,
});

/** A contract with some amendments and corrections, as the usecases would build it. */
function history(r: Random, start: CalendarDay): ContractTerms[] {
    const all = [terms({ id: 'v1', effectiveFrom: start, annualLeaveDays: r.int(20, 30) })];
    for (let revision = 2; revision <= r.int(1, 6); revision++) {
        const live = liveVersions(all);
        const corrects = r.chance(0.4) ? r.pick(live) : null;
        all.push(terms({
            id: `v${revision}`, revision,
            changeKind: corrects ? 'CORRECTION' : 'AMENDMENT',
            correctsVersionId: corrects?.id ?? null,
            effectiveFrom: corrects ? corrects.effectiveFrom : dayAfter(start, r.int(0, 500)),
            workDays: r.pick([[1, 2, 3, 4, 5], [1, 2, 3, 4], [2, 4, 6], [6, 7]]),
            dailyMinutes: r.pick([240, 360, 480]),
            annualLeaveDays: r.int(20, 30),
        }));
    }
    return all;
}

describe('register deadlines', () => {
    it('is the last calendar day, or the first working day after it, for every day of four years', () => {
        const allowed = { HIRE: 3, AMENDMENT: 3, TERMINATION: 7 } as const;
        const closed = (d: CalendarDay) => isoWeekDay(d) >= 6 || bulgarianHolidays(Number(d.slice(0, 4))).has(d);
        for (const from of eachDay('2025-06-01', '2029-06-01')) {
            for (const kind of ['HIRE', 'AMENDMENT', 'TERMINATION'] as const) {
                const last = dayAfter(from, allowed[kind]);
                const due = registerDeadline(kind, from);
                expect(closed(due)).toBe(false);
                expect(due >= last).toBe(true);
                // Nothing between the last calendar day and the deadline was a working day.
                if (due > last) expect(eachDay(last, dayAfter(due, -1)).every(closed)).toBe(true);
            }
            expect(remediationDeadline(from)).toBe(registerDeadline('HIRE', from));
        }
    });

    it.each([
        // concluded, deadline: weekends, public holidays, a year end and a leap day
        ['HIRE', '2026-12-21', '2026-12-29', 'the 24th to the 26th are holidays, and the 26th, a Saturday, carries to Monday'],
        ['HIRE', '2026-12-29', '2027-01-04', 'New Year, then a weekend'],
        ['AMENDMENT', '2026-04-07', '2026-04-14', 'Good Friday to Easter Monday'],
        ['HIRE', '2026-04-30', '2026-05-04', 'Labour Day is inside the count and does not stop it'],
        ['TERMINATION', '2028-02-22', '2028-02-29', 'a leap day is a day like any other'],
        ['HIRE', '2028-02-26', '2028-02-29', 'and is counted'],
        ['TERMINATION', '2026-02-24', '2026-03-04', 'Liberation Day is the last day'],
    ] as const)('%s from %s is due %s (%s)', (kind, from, due, why) => {
        expect({ why, due: registerDeadline(kind, from) }).toEqual({ why, due });
    });

    it('is due soon the day before, late only after it, and a termination counts from the last day', () => {
        for (const from of eachDay('2026-01-01', '2026-12-31')) {
            const due = registerDeadline('HIRE', from);
            expect([-2, -1, 0, 1].map((n) => deadlineState(due, dayAfter(due, n)))).toEqual(['ON_TIME', 'DUE_SOON', 'DUE_SOON', 'LATE']);
            expect(nextWorkingDay(due)).toBe(due);
        }
        const event = { occurredOn: '2026-06-01', effectiveOn: '2026-07-15' };
        expect(registerClockStartsOn('TERMINATION', event)).toBe('2026-07-15');
        expect(registerClockStartsOn('HIRE', event)).toBe('2026-06-01');
        expect(registerClockStartsOn('AMENDMENT', event)).toBe('2026-06-01');
    });
});

describe('contract versions', () => {
    it('has exactly one answer for a day, never a corrected version and never one from later', () => {
        for (let seed = 1; seed <= 300; seed++) {
            const r = random(seed);
            const all = history(r, '2025-06-02');
            const replaced = new Set(all.map((v) => v.correctsVersionId));
            const day = dayAfter('2025-06-02', r.int(-3, 700));
            const found = versionInForce(all, day);
            const candidates = all.filter((v) => !replaced.has(v.id) && v.effectiveFrom <= day);
            if (candidates.length === 0) {
                expect(found).toBeNull();
                continue;
            }
            const best = candidates.reduce((a, b) => (b.effectiveFrom > a.effectiveFrom || (b.effectiveFrom === a.effectiveFrom && b.revision > a.revision) ? b : a));
            expect(found?.id).toBe(best.id);
            // The order the rows arrive in decides nothing.
            expect(versionInForce([...all].reverse(), day)?.id).toBe(best.id);
        }
    });

    it('counts a span as the sum of its parts', () => {
        for (let seed = 1; seed <= 100; seed++) {
            const r = random(seed);
            const all = history(r, '2025-06-02');
            const from = dayAfter('2025-06-02', r.int(0, 400));
            const mid = dayAfter(from, r.int(0, 20));
            const to = dayAfter(mid, r.int(1, 20));
            expect(scheduledDaysIn(all, from, to)).toBe(scheduledDaysIn(all, from, mid) + scheduledDaysIn(all, dayAfter(mid, 1), to));
        }
    });
});

describe('leave', () => {
    it('earns a whole year whole, never loses a day by waiting, and stops at the last day', () => {
        for (let seed = 1; seed <= 60; seed++) {
            const r = random(seed);
            const all = history(r, '2025-06-02');
            let before = 0;
            for (let n = 0; n <= 900; n += r.int(20, 60)) {
                const now = earnedLeaveDays(all, '2025-06-02', null, dayAfter('2025-06-02', n));
                expect(now).toBeGreaterThanOrEqual(before);
                before = now;
            }
            const last = dayAfter('2025-06-02', r.int(0, 900));
            expect(earnedLeaveDays(all, '2025-06-02', last, '2028-12-31')).toBe(earnedLeaveDays(all, '2025-06-02', null, last));
        }
        // A fixed-term contract earns nothing after the day it ends.
        const fixed = [terms({ id: 'v1', effectiveFrom: '2027-01-01', termEndsOn: '2027-06-30', annualLeaveDays: 20 })];
        expect(earnedLeaveDays(fixed, '2027-01-01', null, '2028-12-31')).toBe(earnedLeaveDays(fixed, '2027-01-01', null, '2027-06-30'));
        for (const year of ['2027', '2028']) {
            const v = [terms({ id: 'v1', effectiveFrom: `${year}-01-01`, annualLeaveDays: 23 })];
            expect(earnedLeaveDays(v, `${year}-01-01`, null, `${year}-12-31`)).toBe(23);
        }
    });

    it('changes the balance by exactly the days a movement carries', () => {
        for (let seed = 1; seed <= 100; seed++) {
            const r = random(seed);
            const movements: LeaveMovement[] = [];
            let expected = 0;
            for (let i = 0; i < r.int(0, 12); i++) {
                const kind = r.pick(['OPENING', 'TAKEN', 'RETURNED'] as const);
                const days = kind === 'TAKEN' ? -r.int(1, 9) : r.int(1, 9);
                movements.push({ entryKind: kind, days });
                expected += days;
            }
            const b = leaveBalance(movements, 11, '2026-12-31');
            expect(b.available).toBe(expected + 11);
            expect(b.opening + b.earned - b.taken).toBe(b.available);
        }
    });
});

describe('worked time', () => {
    it('keeps every minute once, across midnight, holidays and both changes of the clocks', () => {
        const days = ['2026-03-28', '2026-03-29', '2026-10-24', '2026-10-25', '2026-12-31', '2028-02-28', '2028-02-29', '2026-03-02', '2026-03-03', '2026-07-15'];
        for (let seed = 1; seed <= 500; seed++) {
            const r = random(seed);
            const day = r.pick(days);
            const startsAt = localInstant(day, r.int(0, 1439), SOFIA);
            const length = r.int(60, 960);
            const shift = { startsAt, endsAt: new Date(startsAt.getTime() + length * 60_000), breakMinutes: r.int(0, 59) };
            const overtime = overtimeOf(workedMinutes(shift), terms({ id: 'v' }), day);
            const m = shiftMinutes(shift, overtime, SOFIA);
            expect(m.worked).toBe(length - shift.breakMinutes);
            expect(m.regular + m.overtime).toBe(m.worked);
            expect(m.regular).toBeGreaterThanOrEqual(0);
            for (const part of [m.night, m.holiday]) {
                expect(part).toBeGreaterThanOrEqual(0);
                expect(part).toBeLessThanOrEqual(m.worked);
            }
            // Night and holiday, asked of each minute's own local clock.
            const clock = new Intl.DateTimeFormat('en-GB', { timeZone: SOFIA, hour: '2-digit', hourCycle: 'h23' });
            let night = 0;
            let holiday = 0;
            for (let at = startsAt.getTime(); at < shift.endsAt.getTime(); at += 60_000) {
                const hour = Number(clock.format(at));
                if (hour >= 22 || hour < 6) night += 1;
                const local = shiftDay(new Date(at), SOFIA);
                if (bulgarianHolidays(Number(local.slice(0, 4))).has(local)) holiday += 1;
            }
            expect({ seed, day, night: m.night, holiday: m.holiday }).toEqual({ seed, day, night: Math.min(night, m.worked), holiday: Math.min(holiday, m.worked) });
        }
    });

    it('plans the contract hours, and all of them as regular, on any scheduled day', () => {
        for (const day of eachDay('2026-01-01', '2026-12-31')) {
            const v = terms({ id: 'v', dailyMinutes: 360, startMinute: 1320 });
            if (!isScheduledDay(v, day)) continue;
            const planned = plannedShift(v, day, SOFIA);
            expect(workedMinutes(planned)).toBe(360);
            expect(overtimeOf(workedMinutes(planned), v, day)).toBe(0);
            expect(shiftDay(planned.startsAt, SOFIA)).toBe(day);
        }
    });
});

describe('a month', () => {
    const month = { startsOn: '2026-11-01', endsOn: '2026-11-30' };

    /** One employment whose November is made up day by day. */
    function employment(r: Random): MonthEmployment {
        const start = dayAfter('2026-10-20', r.int(0, 25));
        const endedOn = r.chance(0.3) ? dayAfter(start, r.int(1, 40)) : null;
        const versions = [terms({ id: 'v1', effectiveFrom: start, workDays: r.pick([[1, 2, 3, 4, 5], [1, 3, 5, 7]]) })];
        const workedShifts: MonthShift[] = [];
        const absences: MonthAbsence[] = [];
        for (const day of eachDay(month.startsOn, month.endsOn)) {
            if (day < start || (endedOn !== null && day > endedOn)) continue;
            const what = r.int(0, 9);
            if (what <= 5) {
                const startsAt = localInstant(day, 540, SOFIA);
                workedShifts.push({
                    workedOn: day, startsAt, endsAt: new Date(startsAt.getTime() + 540 * 60_000), breakMinutes: 60,
                    overtimeMinutes: overtimeOf(480, versions[0], day), shiftStatus: r.pick(['APPROVED', 'APPROVED', 'APPROVED', 'RECORDED', 'VOIDED'] as const),
                });
            } else if (what <= 7) {
                absences.push({
                    startsOn: day, endsOn: day, absenceKind: r.pick(['PAID_LEAVE', 'UNPAID_LEAVE', 'SICKNESS'] as const),
                    absenceStatus: r.pick(['APPROVED', 'APPROVED', 'REQUESTED', 'CANCELLED', 'REJECTED'] as const),
                });
            }
        }
        return {
            employmentId: 'e1', employmentNumber: 'E-0001', status: endedOn ? 'ENDED' : 'ACTIVE', registeredStartOn: start, actualStartOn: start, endedOn,
            timeZone: SOFIA, versions, workedShifts, absences,
        };
    }

    it('pays each approved minute and each approved day away exactly once', () => {
        for (let seed = 1; seed <= 300; seed++) {
            const e = employment(random(seed));
            const lines = monthTimeLines(month, e);
            const of = (code: string) => lines.find((l) => l.payCode === code) ?? { minutes: 0, days: 0 };
            const approved = e.workedShifts.filter((s) => s.shiftStatus === 'APPROVED');
            expect(of('REGULAR').minutes + of('OVERTIME').minutes).toBe(approved.length * 480);
            for (const kind of ['PAID_LEAVE', 'UNPAID_LEAVE', 'SICKNESS'] as const) {
                const days = e.absences.filter((a) => a.absenceKind === kind && a.absenceStatus === 'APPROVED' && isScheduledDay(e.versions[0], a.startsOn)).length;
                expect(of(kind)).toMatchObject({ days, minutes: days * 480 });
            }
            expect(new Set(lines.map((l) => l.payCode)).size).toBe(lines.length);
        }
    });

    it('has no blocker exactly when every scheduled day is worked and approved, or approved away', () => {
        let clear = 0;
        for (let seed = 1; seed <= 300; seed++) {
            const r = random(seed);
            const made = employment(r);
            // A third of the months are completed, so both answers are seen.
            const first = made.actualStartOn as CalendarDay;
            const filled = new Set<CalendarDay>();
            const shifts = made.workedShifts.map((s) => ({ ...s, shiftStatus: 'APPROVED' as const }));
            for (const s of shifts) filled.add(s.workedOn);
            const away = made.absences.filter((a) => a.absenceStatus === 'APPROVED');
            for (const a of away) filled.add(a.startsOn);
            const missing = eachDay(month.startsOn, month.endsOn).filter(
                (d) => d >= first && (made.endedOn === null || d <= made.endedOn) && isScheduledDay(made.versions[0], d) && !filled.has(d),
            );
            const e: MonthEmployment = seed % 3 === 0
                ? { ...made, workedShifts: shifts, absences: [...away, ...missing.map((d) => ({ startsOn: d, endsOn: d, absenceKind: 'UNPAID_LEAVE' as const, absenceStatus: 'APPROVED' as const }))] }
                : made;
            const codes = monthBlockers(month, [e], '2026-12-05').map((b) => b.code);
            const span = eachDay(month.startsOn, month.endsOn).filter((d) => d >= first && (e.endedOn === null || d <= e.endedOn));
            const settled = span.filter((d) => isScheduledDay(e.versions[0], d)).every((d) =>
                e.workedShifts.some((s) => s.workedOn === d && s.shiftStatus === 'APPROVED') || e.absences.some((a) => a.startsOn === d && a.absenceStatus === 'APPROVED'));
            const waiting = e.workedShifts.some((s) => s.shiftStatus === 'RECORDED') || e.absences.some((a) => a.absenceStatus === 'REQUESTED');
            expect({ seed, blocked: codes.length > 0 }).toEqual({ seed, blocked: !settled || waiting });
            if (codes.length === 0) clear += 1;
        }
        expect(clear).toBeGreaterThan(50);
    });

    it('adds up: what was approved before plus the change is what is approved now', () => {
        const total = (lines: readonly MonthLine[], code: string) => lines.filter((l) => l.payCode === code).reduce((n, l) => n + l.minutes, 0);
        for (let seed = 1; seed <= 200; seed++) {
            const before = monthTimeLines(month, employment(random(seed)));
            const now = monthTimeLines(month, employment(random(seed + 1000)));
            const adjusted = adjustedLines(now, before);
            for (const code of new Set([...before, ...now].map((l) => l.payCode))) {
                const change = adjusted.filter((l) => l.payCode === code).reduce((n, l) => n + l.adjustedMinutes, 0);
                expect(total(before, code) + change).toBe(total(now, code));
            }
            // Approving the same month again changes nothing.
            expect(adjustedLines(now, now).every((l) => l.adjustedMinutes === 0 && l.adjustedDays === 0)).toBe(true);
        }
    });
});

describe('register records', () => {
    const ALL: SubmissionStatus[] = ['DRAFT', 'VALIDATED', 'APPROVED', 'READY', 'DISPATCHING', 'RECEIVED', 'AWAITING_EVIDENCE', 'UNKNOWN', 'ACCEPTED', 'REJECTED', 'CANCELLED'];

    it('never leaves a settled record, and reaches an acceptance only through a receipt', () => {
        const reach = (from: SubmissionStatus, without: SubmissionStatus | null) => {
            const seen = new Set<SubmissionStatus>([from]);
            for (const at of seen) for (const to of ALL) if (to !== without && submissionStepAllowed(at, to)) seen.add(to);
            return seen;
        };
        for (const s of ALL.filter((x) => !submissionIsOpen(x))) expect(ALL.some((to) => submissionStepAllowed(s, to))).toBe(false);
        expect(reach('DRAFT', null).has('ACCEPTED')).toBe(true);
        for (const needed of ['VALIDATED', 'APPROVED', 'READY', 'RECEIVED'] as const) expect(reach('DRAFT', needed).has('ACCEPTED')).toBe(false);
        expect(reach('DRAFT', null).has('DISPATCHING')).toBe(false);
    });

    it('offers another record only when none is open, and clears a start only on an accepted one with its copy', () => {
        for (let seed = 1; seed <= 500; seed++) {
            const r = random(seed);
            const attempts = Array.from({ length: r.int(0, 5) }, (_, i) => {
                const status = r.pick(ALL);
                return { id: `s${i + 1}`, attempt: i + 1, status, employeeCopyOn: r.chance(0.5) ? '2026-11-02' : null };
            });
            const next = nextSubmission('OPEN', attempts);
            const open = attempts.some((a) => !['ACCEPTED', 'REJECTED', 'CANCELLED'].includes(a.status));
            expect(next.kind === 'NONE').toBe(open);
            if (next.kind === 'REMEDIATION') expect(attempts.find((a) => a.id === next.answers)?.status).toBe('REJECTED');
            if (next.kind === 'CORRECTION') expect(attempts.find((a) => a.id === next.answers)?.status).toBe('ACCEPTED');
            expect(startBlocker({ attempts }) === null).toBe(attempts.some((a) => a.status === 'ACCEPTED' && a.employeeCopyOn !== null));
        }
    });
});
