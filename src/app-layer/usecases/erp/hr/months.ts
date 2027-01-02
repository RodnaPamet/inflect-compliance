/**
 * Closing a month of time for payroll (Inflect Business P22.3).
 *
 * The preview is what approving now would write; the approval names its hash,
 * so nobody approves figures they did not see. Lines are written once. A
 * reopened month keeps its earlier approvals readable, and the next one
 * carries on each line what changed since the last.
 *
 * Who is away with sickness is `erp.medical_view`'s alone: for anybody else
 * paid leave, unpaid leave and sickness are ONE line per person, and nothing
 * here, the audit trail included, says how many lines were written.
 */
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, internal, notFound } from '@/lib/errors/types';
import { canonicalJson } from '@/lib/canonical-json';
import { keyedChangeDigest } from '@/lib/security/encryption';
import { dateAsDay, dayAsDate, ERP_DEFAULT_TIME_ZONE, isPeriodCode, periodBounds, periodOfDay, type PeriodBounds } from '@/lib/erp/books';
import { ERP_TIME_APPROVAL_ACTIVE } from '@/lib/erp/hr/brakes';
import {
    adjustedLines, ERP_PAY_CODES, monthBlockers, monthTimeLines,
    type AdjustedMonthLine, type ErpPayCodeName, type MonthBlocker, type MonthEmployment, type MonthWarning,
} from '@/lib/erp/hr/months';
import type { MonthBlockerView, MonthLineView, MonthView, ReopenCause } from '@/lib/erp/hr/wire';
import { erpPageSize, erpStaleVersion } from '../policy';
import { assertErpHr, assertPayrollView, holdsHrKey, holdsMedicalView, holdsPayrollView, openEmploymentWhere } from './policy';
import { actorId, asHrRefusal, employeeNamesInTx, lockTimeMonthsInTx, memberNamesInTx, todayIn } from './records';
import { answersForOvertime, overtimeOfMonthInTx } from './overtime';
import { readTimeEmploymentsInTx, type TimeEmployment } from './time-employments';

/** What one approval covers; a month past either is refused, never cut short. */
const MONTH_EMPLOYMENTS_MAX = 2000;
const MONTH_ROWS_MAX = 100_000;
const MONTH_LINES_MAX = MONTH_EMPLOYMENTS_MAX * ERP_PAY_CODES.length * 2;
const MONTHS_LISTED = 12;

const ABSENCE_CODES: readonly ErpPayCodeName[] = ['PAID_LEAVE', 'UNPAID_LEAVE', 'SICKNESS'];

const approvalSelect = {
    id: true, bookId: true, periodCode: true, revision: true, approvalStatus: true, contentHash: true, approvedByUserId: true,
    approvedAt: true, reopenCause: true, reopenedAt: true, version: true,
} satisfies Prisma.ErpTimeMonthApprovalSelect;
type ApprovalRow = Prisma.ErpTimeMonthApprovalGetPayload<{ select: typeof approvalSelect }>;

/** A month in the list: its state without the lines, blockers, warnings or preview. */
export type MonthSummary = Omit<MonthView, 'blockers' | 'warnings' | 'lines'>;

/** One line with what its employment needs to be shown, or kept from view. */
interface NamedLine extends AdjustedMonthLine {
    readonly employmentNumber: string;
    readonly employeeId: string;
    readonly restricted: boolean;
}

interface Preview {
    readonly lines: NamedLine[];
    readonly blockers: MonthBlocker[];
    readonly restrictedIds: ReadonlySet<string>;
    readonly contentHash: string;
}

/**
 * The hash of an approval's lines. Keyed, because the figures of one person's
 * month are few enough to guess, and the hash is shown to people who may not
 * know that somebody was ill.
 */
export function timeMonthContentHash(
    content: { bookId: string; periodCode: string; revision: number },
    lines: readonly AdjustedMonthLine[],
): string {
    const rows = lines
        .map((l) => [l.employmentId, l.payCode, l.minutes, l.days, l.adjustedMinutes, l.adjustedDays] as const)
        .sort((a, b) => (`${a[0]}:${a[1]}` < `${b[0]}:${b[1]}` ? -1 : 1));
    return keyedChangeDigest('erp-time-month/1', canonicalJson({
        bookId: content.bookId, periodCode: content.periodCode, revision: content.revision, lines: rows,
    }));
}

function requirePeriod(value: unknown): PeriodBounds {
    if (!isPeriodCode(value)) throw badRequest('A period is YYYY-MM.', { reason: 'ERP_FIELD_INVALID', field: 'period' });
    return periodBounds(value);
}

/** The employer named, else the one the workspace's employments are on. */
async function bookInTx(db: PrismaTx, ctx: RequestContext, bookId: string | undefined): Promise<string | null> {
    const tenantId = ctx.tenantId;
    if (bookId !== undefined) return (await db.erpBook.findFirst({ where: { id: bookId, tenantId }, select: { id: true } }))?.id ?? null;
    const first = await db.erpEmployment.findFirst({
        where: { tenantId, ...openEmploymentWhere(ctx) }, select: { bookId: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return first?.bookId ?? null;
}

async function requireBookInTx(db: PrismaTx, ctx: RequestContext, bookId: string | undefined): Promise<string> {
    const found = await bookInTx(db, ctx, bookId);
    if (found === null) throw notFound('Month not found.', { reason: 'ERP_HR_NOT_FOUND' });
    return found;
}

async function lastApprovalInTx(db: PrismaTx, tenantId: string, bookId: string, periodCode: string): Promise<ApprovalRow | null> {
    return db.erpTimeMonthApproval.findFirst({
        where: { tenantId, bookId, periodCode }, orderBy: { revision: 'desc' }, select: approvalSelect,
    });
}

/** The lines of one approval as they were written, in the order payroll reads them. */
async function storedLinesInTx(db: PrismaTx, tenantId: string, approvalId: string): Promise<NamedLine[]> {
    const rows = await db.erpTimeMonthLine.findMany({
        where: { tenantId, approvalId },
        select: {
            employmentId: true, payCode: true, minutes: true, days: true, adjustedMinutes: true, adjustedDays: true,
            employment: { select: { employmentNumber: true, employeeId: true, restrictedAt: true } },
        },
        take: MONTH_LINES_MAX,
    });
    return inOrder(rows.map(({ employment: e, ...l }) => ({
        ...l, employmentNumber: e.employmentNumber, employeeId: e.employeeId, restricted: e.restrictedAt !== null,
    })));
}

function inOrder(lines: NamedLine[]): NamedLine[] {
    return lines.sort((a, b) =>
        a.employmentNumber === b.employmentNumber
            ? ERP_PAY_CODES.indexOf(a.payCode) - ERP_PAY_CODES.indexOf(b.payCode)
            : a.employmentNumber < b.employmentNumber ? -1 : 1);
}

function refuseTooLarge(): never {
    throw new ConflictError('This month holds more records than one approval can cover.', { reason: 'ERP_HR_MONTH_TOO_LARGE' });
}

/** What approving the month now would write, over every employment, restricted ones included. */
async function previewInTx(db: PrismaTx, tenantId: string, bookId: string, month: PeriodBounds, last: ApprovalRow | null): Promise<Preview> {
    const starts = dayAsDate(month.startsOn);
    const ends = dayAsDate(month.endsOn);
    const inMonth = { shiftKind: 'WORKED' as const, shiftStatus: { not: 'VOIDED' as const }, workedOn: { gte: starts, lte: ends } };
    const employments = await readTimeEmploymentsInTx(db, tenantId, {
        bookId,
        status: { in: ['READY_TO_START', 'ACTIVE', 'ENDED'] },
        registeredStartOn: { lte: ends },
        // Whoever has left is still here for a month they worked in, or one that already counted them.
        OR: [
            { endedOn: null }, { endedOn: { gte: starts } }, { shifts: { some: inMonth } },
            ...(last ? [{ timeLines: { some: { approvalId: last.id } } }] : []),
        ],
    }, MONTH_EMPLOYMENTS_MAX + 1);
    if (employments.length > MONTH_EMPLOYMENTS_MAX) refuseTooLarge();
    const ids = employments.map((e) => e.id);
    const shifts = await db.erpShift.findMany({
        where: { tenantId, employmentId: { in: ids }, ...inMonth },
        select: { employmentId: true, workedOn: true, startsAt: true, endsAt: true, breakMinutes: true, overtimeMinutes: true, shiftStatus: true },
        orderBy: { startsAt: 'asc' },
        take: MONTH_ROWS_MAX + 1,
    });
    const absences = await db.erpAbsence.findMany({
        where: {
            tenantId, employmentId: { in: ids }, absenceStatus: { in: ['REQUESTED', 'APPROVED'] },
            startsOn: { lte: ends }, endsOn: { gte: starts },
        },
        select: { employmentId: true, absenceKind: true, absenceStatus: true, startsOn: true, endsOn: true },
        orderBy: { startsOn: 'asc' },
        take: MONTH_ROWS_MAX + 1,
    });
    if (shifts.length > MONTH_ROWS_MAX || absences.length > MONTH_ROWS_MAX) refuseTooLarge();
    const shiftsOf = Map.groupBy(shifts, (s) => s.employmentId);
    const absencesOf = Map.groupBy(absences, (a) => a.employmentId);
    const judged = employments.map((e): MonthEmployment => ({
        employmentId: e.id, employmentNumber: e.employmentNumber, status: e.status, registeredStartOn: e.registeredStartOn,
        actualStartOn: e.actualStartOn, endedOn: e.endedOn, timeZone: e.timeZone, versions: e.versions,
        workedShifts: (shiftsOf.get(e.id) ?? []).map((s) => ({ ...s, workedOn: dateAsDay(s.workedOn) })),
        absences: (absencesOf.get(e.id) ?? []).map((a) => ({ ...a, startsOn: dateAsDay(a.startsOn), endsOn: dateAsDay(a.endsOn) })),
    }));
    const previous = last ? await storedLinesInTx(db, tenantId, last.id) : null;
    const known = new Map<string, Pick<NamedLine, 'employmentNumber' | 'employeeId' | 'restricted'>>([
        ...(previous ?? []).map((l) => [l.employmentId, l] as const),
        ...employments.map((e) => [e.id, e] as const),
    ]);
    const written = adjustedLines(
        judged.flatMap((e) => monthTimeLines(month, e)),
        previous?.map(({ employmentId, payCode, minutes, days }) => ({ employmentId, payCode, minutes, days })) ?? null,
    );
    const lines = inOrder(written.map((l) => {
        const e = known.get(l.employmentId);
        if (!e) throw internal('A month line names an employment that was not read.');
        return { ...l, employmentNumber: e.employmentNumber, employeeId: e.employeeId, restricted: e.restricted };
    }));
    return {
        lines,
        blockers: [
            ...monthBlockers(month, judged, todayIn(ERP_DEFAULT_TIME_ZONE, new Date())),
            ...(answersForOvertime(month.periodCode) ? await unansweredOvertimeInTx(db, tenantId, bookId, month, employments) : []),
        ],
        restrictedIds: new Set(employments.filter((e) => e.restricted).map((e) => e.id)),
        contentHash: timeMonthContentHash({ bookId, periodCode: month.periodCode, revision: (last?.revision ?? 0) + 1 }, lines),
    };
}

/** Whose overtime nobody has answered for yet: one line a person, on the day of the first finding. The hours stay and are paid. */
async function unansweredOvertimeInTx(
    db: PrismaTx, tenantId: string, bookId: string, month: PeriodBounds, employments: readonly TimeEmployment[],
): Promise<MonthBlocker[]> {
    const people = await overtimeOfMonthInTx(db, tenantId, bookId, month, employments);
    return [...people.values()].filter((o) => !o.settled).map((o) => ({
        code: 'OVERTIME_NOT_ACKNOWLEDGED', employmentId: o.employment.id, employmentNumber: o.employment.employmentNumber, day: o.standing.findings[0].day,
    }));
}

/** The lines a reader may see: no restricted employment, and absence as one line unless they hold the medical key. */
async function lineViewsInTx(db: PrismaTx, ctx: RequestContext, lines: readonly NamedLine[]): Promise<MonthLineView[]> {
    const seen = holdsPayrollView(ctx) ? lines : lines.filter((l) => !l.restricted);
    const names = await employeeNamesInTx(db, ctx.tenantId, seen.map((l) => l.employeeId));
    const medical = holdsMedicalView(ctx);
    const views: MonthLineView[] = [];
    const awayAt = new Map<string, number>();
    for (const l of seen) {
        const merged = !medical && ABSENCE_CODES.includes(l.payCode);
        const view: MonthLineView = {
            employmentId: l.employmentId, employmentNumber: l.employmentNumber, employeeName: names.get(l.employeeId) ?? null,
            payCode: merged ? 'ABSENCE' : l.payCode, minutes: l.minutes, days: l.days,
            adjustedMinutes: l.adjustedMinutes, adjustedDays: l.adjustedDays,
        };
        const at = merged ? awayAt.get(l.employmentId) : undefined;
        if (at === undefined) {
            if (merged) awayAt.set(l.employmentId, views.length);
            views.push(view);
            continue;
        }
        const sum = views[at];
        views[at] = {
            ...sum, minutes: sum.minutes + view.minutes, days: sum.days + view.days,
            adjustedMinutes: sum.adjustedMinutes + view.adjustedMinutes, adjustedDays: sum.adjustedDays + view.adjustedDays,
        };
    }
    return views;
}

/** The blockers as a reader may see them; a restricted employment is named to payroll only, but still holds the month. */
function blockerViews(ctx: RequestContext, preview: Preview): MonthBlockerView[] {
    if (holdsPayrollView(ctx)) return preview.blockers;
    const isHidden = (b: MonthBlocker) => b.employmentId !== null && preview.restrictedIds.has(b.employmentId);
    const hidden = new Set(preview.blockers.filter(isHidden).map((b) => b.code));
    return [
        ...preview.blockers.filter((b) => !isHidden(b)),
        ...[...hidden].map((code) => ({ code, employmentId: null, employmentNumber: null, day: null })),
    ];
}

/**
 * Whose start has passed by the month's end and who cannot be in it yet. The
 * month's time and its hash know nothing of them, so a restricted one, who
 * holds nothing either, is not mentioned to anybody but payroll.
 */
async function warningsInTx(db: PrismaTx, ctx: RequestContext, bookId: string, month: PeriodBounds): Promise<MonthWarning[]> {
    const today = todayIn(ERP_DEFAULT_TIME_ZONE, new Date());
    const passed = { lte: dayAsDate(month.endsOn), lt: dayAsDate(today) };
    const waiting = await db.erpEmployment.findMany({
        where: {
            tenantId: ctx.tenantId, bookId, status: 'PREPARING', ...(holdsPayrollView(ctx) ? {} : { restrictedAt: null }),
            OR: [{ registeredStartOn: passed }, { registeredStartOn: null, scheduledStartOn: passed }],
        },
        select: { id: true, employmentNumber: true, scheduledStartOn: true, registeredStartOn: true, endedOn: true },
        orderBy: { employmentNumber: 'asc' }, take: MONTH_EMPLOYMENTS_MAX + 1,
    });
    if (waiting.length > MONTH_EMPLOYMENTS_MAX) refuseTooLarge();
    return waiting.flatMap((e) => {
        const start = e.registeredStartOn ?? e.scheduledStartOn;
        // Ended before it began: they were never to be in it.
        if (e.endedOn !== null && e.endedOn < start) return [];
        return [{
            code: e.registeredStartOn === null ? 'HIRE_NOT_REGISTERED' as const : 'HIRE_COPY_NOT_GIVEN' as const,
            employmentId: e.id, employmentNumber: e.employmentNumber, day: dateAsDay(start),
        }];
    });
}

function summaryOf(ctx: RequestContext, bookId: string, month: PeriodBounds, last: ApprovalRow | null, names: Map<string, string>): MonthSummary {
    const live = last?.approvalStatus === 'APPROVED';
    return {
        bookId, periodCode: month.periodCode, state: last === null ? 'OPEN' : last.approvalStatus,
        revision: last?.revision ?? 0, version: last?.version ?? null, contentHash: live ? last.contentHash : null,
        approvedAt: last?.approvedAt.toISOString() ?? null, approvedByName: last ? names.get(last.approvedByUserId) ?? null : null,
        reopenCause: last?.reopenCause ?? null, reopenedAt: last?.reopenedAt?.toISOString() ?? null,
        can: {
            approve: !live && ERP_TIME_APPROVAL_ACTIVE && holdsHrKey(ctx, 'approve')
                && todayIn(ERP_DEFAULT_TIME_ZONE, new Date()) > month.endsOn,
            reopen: live && holdsHrKey(ctx, 'approve'),
        },
    };
}

/** Nobody approves lines they may not see. */
const seesAll = (ctx: RequestContext, preview: Preview) => holdsPayrollView(ctx) || preview.restrictedIds.size === 0;

async function monthViewInTx(db: PrismaTx, ctx: RequestContext, bookId: string, month: PeriodBounds): Promise<MonthView> {
    const last = await lastApprovalInTx(db, ctx.tenantId, bookId, month.periodCode);
    const summary = summaryOf(ctx, bookId, month, last, await memberNamesInTx(db, ctx.tenantId, [last?.approvedByUserId ?? null]));
    const warnings = await warningsInTx(db, ctx, bookId, month);
    if (last?.approvalStatus === 'APPROVED') {
        return { ...summary, blockers: [], warnings, lines: await lineViewsInTx(db, ctx, await storedLinesInTx(db, ctx.tenantId, last.id)) };
    }
    const preview = await previewInTx(db, ctx.tenantId, bookId, month, last);
    return {
        ...summary,
        contentHash: preview.lines.length > 0 ? preview.contentHash : null,
        blockers: blockerViews(ctx, preview),
        warnings,
        lines: await lineViewsInTx(db, ctx, preview.lines),
        can: { ...summary.can, approve: summary.can.approve && preview.blockers.length === 0 && preview.lines.length > 0 && seesAll(ctx, preview) },
    };
}

/**
 * The months since the first registered start, the latest first. `can.approve`
 * says the month is over and open; what still blocks it is the month's own read.
 */
export async function listTimeMonths(ctx: RequestContext, query: { bookId?: string; limit?: number } = {}): Promise<{ items: MonthSummary[] }> {
    await assertErpHr(ctx, 'view', 'ErpTimeMonth');
    const take = query.limit === undefined ? MONTHS_LISTED : erpPageSize(query.limit);
    return runInTenantContext(ctx, async (db) => {
        const bookId = query.bookId === undefined ? await bookInTx(db, ctx, undefined) : await requireBookInTx(db, ctx, query.bookId);
        if (bookId === null) return { items: [] };
        const first = await db.erpEmployment.findFirst({
            where: { tenantId: ctx.tenantId, bookId, registeredStartOn: { not: null }, ...openEmploymentWhere(ctx) },
            select: { registeredStartOn: true }, orderBy: { registeredStartOn: 'asc' },
        });
        if (!first?.registeredStartOn) return { items: [] };
        const firstPeriod = periodOfDay(dateAsDay(first.registeredStartOn));
        const periods: PeriodBounds[] = [];
        let code = periodOfDay(todayIn(ERP_DEFAULT_TIME_ZONE, new Date()));
        while (code >= firstPeriod && periods.length < take) {
            const month = periodBounds(code);
            periods.push(month);
            code = periodOfDay(dateAsDay(new Date(dayAsDate(month.startsOn).getTime() - 86_400_000)));
        }
        const approvals = await db.erpTimeMonthApproval.findMany({
            where: { tenantId: ctx.tenantId, bookId, periodCode: { in: periods.map((p) => p.periodCode) } },
            distinct: ['periodCode'], orderBy: [{ periodCode: 'desc' }, { revision: 'desc' }], select: approvalSelect, take,
        });
        const lastOf = new Map(approvals.map((a) => [a.periodCode, a]));
        const names = await memberNamesInTx(db, ctx.tenantId, approvals.map((a) => a.approvedByUserId));
        return { items: periods.map((p) => summaryOf(ctx, bookId, p, lastOf.get(p.periodCode) ?? null, names)) };
    });
}

/** One month: what is approved, or what stops it and what approving now would write. `revision` reads an earlier approval as it was. */
export async function getTimeMonth(ctx: RequestContext, period: string, query: { bookId?: string; revision?: number } = {}): Promise<MonthView> {
    await assertErpHr(ctx, 'view', 'ErpTimeMonth');
    const month = requirePeriod(period);
    return runInTenantContext(ctx, async (db) => {
        const bookId = await requireBookInTx(db, ctx, query.bookId);
        if (query.revision === undefined) return monthViewInTx(db, ctx, bookId, month);
        const written = await db.erpTimeMonthApproval.findFirst({
            where: { tenantId: ctx.tenantId, bookId, periodCode: month.periodCode, revision: query.revision }, select: approvalSelect,
        });
        if (!written) throw notFound('Month not found.', { reason: 'ERP_HR_NOT_FOUND' });
        const names = await memberNamesInTx(db, ctx.tenantId, [written.approvedByUserId]);
        const summary = summaryOf(ctx, bookId, month, written, names);
        return {
            ...summary, contentHash: written.contentHash, blockers: [], warnings: [],
            lines: await lineViewsInTx(db, ctx, await storedLinesInTx(db, ctx.tenantId, written.id)),
            // An earlier approval is a record; the month's own read decides what can be done now.
            can: { ...summary.can, approve: false },
        };
    });
}

/** Approve the month for payroll, exactly as previewed. */
export async function approveTimeMonth(
    ctx: RequestContext, period: string, input: { bookId?: string; expectedRevision: number; contentHash: string },
): Promise<MonthView> {
    await assertErpHr(ctx, 'approve', 'ErpTimeMonth');
    const month = requirePeriod(period);
    if (!ERP_TIME_APPROVAL_ACTIVE) {
        throw new ConflictError('Approving months is paused. Approved months stay readable.', { reason: 'ERP_HR_MONTH_APPROVAL_PAUSED' });
    }
    return asHrRefusal(() => runInTenantContext(ctx, async (db) => {
        const bookId = await requireBookInTx(db, ctx, input.bookId);
        await lockTimeMonthsInTx(db, ctx.tenantId, bookId);
        const last = await lastApprovalInTx(db, ctx.tenantId, bookId, month.periodCode);
        if (last?.approvalStatus === 'APPROVED') {
            throw new ConflictError('This month is already approved.', { reason: 'ERP_HR_MONTH_ALREADY_APPROVED', revision: last.revision });
        }
        const preview = await previewInTx(db, ctx.tenantId, bookId, month, last);
        if (preview.blockers.length > 0) {
            throw new ConflictError('Something in this month still waits. Settle it, then approve the month.', {
                reason: 'ERP_HR_MONTH_BLOCKED', blockers: blockerViews(ctx, preview),
            });
        }
        if (preview.lines.length === 0) {
            throw new ConflictError('This month holds no time to approve.', { reason: 'ERP_HR_MONTH_EMPTY' });
        }
        if (!seesAll(ctx, preview)) {
            throw new ConflictError('Some of this month is only open to payroll. Somebody with payroll access approves it.', { reason: 'ERP_HR_MONTH_NEEDS_PAYROLL_VIEW' });
        }
        if (input.expectedRevision !== (last?.revision ?? 0) || input.contentHash !== preview.contentHash) {
            throw new ConflictError('The month changed since it was previewed. Read it again before you approve it.', { reason: 'ERP_HR_MONTH_PREVIEW_CHANGED' });
        }
        const approval = await db.erpTimeMonthApproval.create({
            data: {
                tenantId: ctx.tenantId, bookId, periodCode: month.periodCode, revision: (last?.revision ?? 0) + 1,
                contentHash: preview.contentHash, approvedByUserId: actorId(ctx),
            },
            select: { id: true, revision: true },
        });
        await writeLinesInTx(db, ctx.tenantId, approval.id, preview.lines);
        await logEvent(db, ctx, {
            action: 'ERP_TIME_MONTH_APPROVED', entityType: 'ErpTimeMonth', entityId: approval.id,
            detailsJson: {
                category: 'custom', event: 'erp_time_month_approved', bookId, periodCode: month.periodCode, revision: approval.revision,
                contentHash: preview.contentHash, employments: new Set(preview.lines.map((l) => l.employmentId)).size,
            },
        });
        return monthViewInTx(db, ctx, bookId, month);
    }));
}

/**
 * The approval's lines, by SQL: a delegate write would put their number in
 * the audit trail, and beside the merged lines that tells who had two kinds
 * of absence.
 */
async function writeLinesInTx(db: PrismaTx, tenantId: string, approvalId: string, lines: readonly AdjustedMonthLine[]): Promise<void> {
    const rows = JSON.stringify(lines.map((l) => ({
        id: randomUUID(), employmentId: l.employmentId, payCode: l.payCode, minutes: l.minutes, days: l.days,
        adjustedMinutes: l.adjustedMinutes, adjustedDays: l.adjustedDays,
    })));
    await db.$executeRaw(Prisma.sql`
        INSERT INTO "ErpTimeMonthLine" ("id", "tenantId", "approvalId", "employmentId", "payCode", "minutes", "days", "adjustedMinutes", "adjustedDays")
        SELECT r."id", ${tenantId}, ${approvalId}, r."employmentId", r."payCode"::"ErpPayCode", r."minutes", r."days", r."adjustedMinutes", r."adjustedDays"
          FROM jsonb_to_recordset(${rows}::jsonb)
            AS r("id" text, "employmentId" text, "payCode" text, "minutes" int, "days" int, "adjustedMinutes" int, "adjustedDays" int)`);
}

/** Reopen an approved month for a named cause. Its approval stays as it was written. */
export async function reopenTimeMonth(
    ctx: RequestContext, period: string, input: { bookId?: string; expectedVersion: number; reopenCause: ReopenCause },
): Promise<MonthView> {
    await assertErpHr(ctx, 'approve', 'ErpTimeMonth');
    const month = requirePeriod(period);
    return asHrRefusal(() => runInTenantContext(ctx, async (db) => {
        const bookId = await requireBookInTx(db, ctx, input.bookId);
        await lockTimeMonthsInTx(db, ctx.tenantId, bookId);
        const last = await lastApprovalInTx(db, ctx.tenantId, bookId, month.periodCode);
        if (last?.approvalStatus !== 'APPROVED') {
            throw new ConflictError('This month is not approved, so there is nothing to reopen.', { reason: 'ERP_HR_MONTH_NOT_APPROVED' });
        }
        if (last.version !== input.expectedVersion) {
            throw erpStaleVersion('month', { revision: last.revision, version: last.version });
        }
        await db.erpTimeMonthApproval.update({
            where: { id: last.id, tenantId: ctx.tenantId },
            data: {
                approvalStatus: 'REOPENED', reopenCause: input.reopenCause, reopenedByUserId: actorId(ctx), reopenedAt: new Date(),
                version: { increment: 1 },
            },
        });
        await logEvent(db, ctx, {
            action: 'ERP_TIME_MONTH_REOPENED', entityType: 'ErpTimeMonth', entityId: last.id,
            detailsJson: {
                category: 'custom', event: 'erp_time_month_reopened', bookId, periodCode: month.periodCode, revision: last.revision,
                reopenCause: input.reopenCause,
            },
        });
        return monthViewInTx(db, ctx, bookId, month);
    }));
}

/** What payroll takes from a month: codes and units, and which approval they are from. */
export interface ApprovedTimeForPayroll {
    readonly bookId: string;
    readonly periodCode: string;
    readonly revision: number;
    readonly contentHash: string;
    readonly lines: ReadonlyArray<Pick<AdjustedMonthLine, 'employmentId' | 'payCode' | 'minutes' | 'days' | 'adjustedMinutes' | 'adjustedDays'>>;
}

/**
 * The month as payroll calculates from it (P23): the live approval's lines,
 * each once, and nothing about shifts, absences or people. A month without a
 * live approval is refused, never answered empty.
 */
export async function readApprovedTimeForPayroll(
    ctx: RequestContext, input: { bookId: string; periodCode: string },
): Promise<ApprovedTimeForPayroll> {
    await assertErpHr(ctx, 'view', 'ErpTimeMonth');
    await assertPayrollView(ctx, 'ErpTimeMonth');
    const { periodCode } = requirePeriod(input.periodCode);
    return runInTenantContext(ctx, async (db) => {
        const bookId = await requireBookInTx(db, ctx, input.bookId);
        const last = await lastApprovalInTx(db, ctx.tenantId, bookId, periodCode);
        if (last?.approvalStatus !== 'APPROVED') {
            throw new ConflictError('The time of this month is not approved for payroll.', { reason: 'ERP_HR_MONTH_NOT_APPROVED' });
        }
        const lines = (await storedLinesInTx(db, ctx.tenantId, last.id)).map((l) => ({
            employmentId: l.employmentId, payCode: l.payCode, minutes: l.minutes, days: l.days,
            adjustedMinutes: l.adjustedMinutes, adjustedDays: l.adjustedDays,
        }));
        if (timeMonthContentHash({ bookId, periodCode, revision: last.revision }, lines) !== last.contentHash) {
            throw new ConflictError('The approved time of this month no longer matches what was approved.', { reason: 'ERP_HR_MONTH_ALTERED' });
        }
        return { bookId, periodCode, revision: last.revision, contentHash: last.contentHash, lines };
    });
}
