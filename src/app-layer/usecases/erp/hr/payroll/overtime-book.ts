/**
 * The book of overtime of an employer's year, and the report on it (Inflect
 * Business P32.3; КТ чл. 149, НРВПО чл. 18).
 *
 * It is read from what was approved: the shifts of months whose time is
 * approved, the case and order recorded for each, and what the payslip in
 * effect paid. A month still open is named and left out. Names and pay are in
 * it, so it asks for the payroll key and every reading goes on record. Nothing
 * is sent to the inspectorate: a person files the report.
 */
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError } from '@/lib/errors/types';
import { toCsv } from '@/lib/csv/format-csv';
import { markedRows } from '@/lib/erp/cutover/test-mark';
import { overtimeMinutes, overtimeSpan } from '@/lib/erp/hr/attendance';
import { dayAsDate } from '@/lib/erp/books';
import { versionInForce } from '@/lib/erp/hr/contracts';
import { bookSheet, dayKindOf, overtimePaid, overtimeYearReport, type BookEntry, type BookLocale } from '@/lib/erp/hr/overtime-book';
import type { OvertimeBookView } from '@/lib/erp/hr/labour-wire';
import { monthOfDay } from '@/lib/erp/payroll/deadlines';
import { renderOvertimeBook } from '@/lib/erp/hr/overtime-book-pdf';
import { isErpRehearsalInTx } from '../../cutover/authority';
import { labourRecordsInTx } from '../labour-records';
import { overtimeShiftsInTx, type OvertimeShiftRow } from '../overtime';
import { yearOvertimeHoursInTx } from './overtime-agreements';
import { assertPayrollRead } from './gate';
import { effectiveFiguresInTx, figuresKey } from './inputs';
import { PAY_RUN_TX } from './runs';
import { readPayrollBookInTx } from './setup';
import { readTimeEmploymentsInTx } from '../time-employments';

/** More than one employer has in a year. Past it the book is refused, never cut. */
const PEOPLE_MAX = 10_000;
const FIRST_YEAR = 2020;
const LAST_YEAR = 2100;

function requireYear(value: unknown): number {
    const year = typeof value === 'number' ? value : Number(value);
    if (!Number.isInteger(year) || year < FIRST_YEAR || year > LAST_YEAR) throw badRequest('A year is written with four digits.', { reason: 'ERP_FIELD_INVALID', field: 'year' });
    return year;
}

/** The months of a year whose time is approved as it stands now. */
async function approvedMonthsInTx(db: PrismaTx, tenantId: string, bookId: string, year: number): Promise<Set<string>> {
    const rows = await db.erpTimeMonthApproval.findMany({
        where: { tenantId, bookId, periodCode: { gte: `${year}-01`, lte: `${year}-12` } },
        orderBy: [{ periodCode: 'asc' }, { revision: 'desc' }], distinct: ['periodCode'], select: { periodCode: true, approvalStatus: true }, take: 12,
    });
    return new Set(rows.filter((r) => r.approvalStatus === 'APPROVED').map((r) => r.periodCode));
}

async function readBookInTx(db: PrismaTx, ctx: RequestContext, bookId: string, year: number): Promise<OvertimeBookView> {
    const { tenantId } = ctx;
    const book = await readPayrollBookInTx(db, ctx, bookId, false);
    const approved = await approvedMonthsInTx(db, tenantId, book.id, year);
    const withOvertime = await readTimeEmploymentsInTx(db, tenantId, {
        bookId: book.id,
        shifts: { some: { shiftKind: 'WORKED', overtimeMinutes: { gt: 0 }, workedOn: { gte: dayAsDate(`${year}-01-01`), lte: dayAsDate(`${year}-12-31`) } } },
    }, PEOPLE_MAX + 1);
    if (withOvertime.length > PEOPLE_MAX) throw new ConflictError('This year holds more people than one book can cover.', { reason: 'ERP_HR_MONTH_TOO_LARGE' });
    const employments = new Map(withOvertime.map((e) => [e.id, e]));
    const all = await overtimeShiftsInTx(db, tenantId, [...employments.keys()], `${year}-01-01`, `${year}-12-31`);
    const inBook = (s: OvertimeShiftRow) => s.shiftStatus === 'APPROVED' && approved.has(monthOfDay(s.workedOn));
    const shifts = all.filter(inBook);
    const ids = [...new Set(shifts.map((s) => s.employmentId))];
    const people = [...new Set(ids.flatMap((id) => employments.get(id)?.employeeId ?? []))];
    const names = new Map((await db.erpEmployeeStatutoryRecord.findMany({
        where: { tenantId, employeeId: { in: people } }, select: { employeeId: true, statutoryName: true }, take: PEOPLE_MAX,
    })).map((r) => [r.employeeId, r.statutoryName]));
    const cases = await labourRecordsInTx(db, tenantId, 'OVERTIME_CASE', ids, shifts.map((s) => s.id));
    const figures = ids.length === 0 ? new Map() : await effectiveFiguresInTx(db, tenantId, book.id, ids, [...approved]);

    const minutesOf = new Map(shifts.map((s) => {
        const e = employments.get(s.employmentId);
        return [s.id, overtimeMinutes(s, s.overtimeMinutes, e?.timeZone ?? 'Europe/Sofia', (e && versionInForce(e.versions, s.workedOn)?.workDays) ?? [])] as const;
    }));
    const paidFor = new Map<string, number | null>();
    for (const [key, of] of Map.groupBy(shifts, (s) => figuresKey(s.employmentId, monthOfDay(s.workedOn)))) {
        const slip = figures.get(key);
        const paid = slip ? overtimePaid(slip, of.flatMap((s) => minutesOf.get(s.id) ?? [])) : [];
        of.forEach((s, i) => paidFor.set(s.id, paid[i] ?? null));
    }
    const entries = shifts.flatMap((s): BookEntry[] => {
        const e = employments.get(s.employmentId);
        const minutes = minutesOf.get(s.id);
        if (!e || !minutes) return [];
        const stated = cases.get(s.employmentId)?.get(s.id)?.facts ?? null;
        const span = overtimeSpan(s, s.overtimeMinutes);
        return [{
            ...minutes, employmentId: e.id, employeeId: e.employeeId,
            row: {
                shiftId: s.id, employmentNumber: e.employmentNumber, statutoryName: names.get(e.employeeId) ?? null,
                orderNumber: stated?.orderNumber ?? null, orderedOn: stated?.orderedOn ?? null, overtimeCase: stated?.overtimeCase ?? null,
                startsAt: span.from.toISOString(), endsAt: span.to.toISOString(), timeZone: e.timeZone, minutes: s.overtimeMinutes, nightMinutes: minutes.night,
                dayKind: dayKindOf(minutes), amountMinor: paidFor.get(s.id) ?? null, restDayOn: stated?.restDayOn ?? null,
            },
        }];
    });
    const limit = await yearOvertimeHoursInTx(db, tenantId, book.id, year);
    const openMonths = [...new Set(all.filter((s) => !inBook(s)).map((s) => monthOfDay(s.workedOn)))].sort();
    return {
        bookId: book.id, employerName: book.name, year, rows: entries.map((e) => e.row),
        report: overtimeYearReport(year, entries, { yearHours: limit.hours, agreementReference: limit.sourceReference, openMonths }),
    };
}

type Form = 'SCREEN' | 'BOOK_CSV' | 'BOOK_PDF' | 'REPORT_PDF';

async function read<T>(ctx: RequestContext, bookId: string, year: unknown, form: Form, answer: (view: OvertimeBookView, rehearsal: boolean) => T): Promise<T> {
    await assertPayrollRead(ctx, 'ErpBook', bookId);
    const of = requireYear(year);
    return runInTenantContext(ctx, async (db) => {
        const view = await readBookInTx(db, ctx, bookId, of);
        const rehearsal = await isErpRehearsalInTx(db, ctx.tenantId);
        await logEvent(db, ctx, {
            action: 'ERP_OVERTIME_BOOK_READ', entityType: 'ErpBook', entityId: view.bookId,
            detailsJson: { category: 'access', event: 'erp_overtime_book_read', year: of, form, rows: view.rows.length },
        });
        return answer(view, rehearsal);
    }, PAY_RUN_TX);
}

/** The book and the report of a year. */
export function readErpOvertimeBook(ctx: RequestContext, bookId: string, year: unknown): Promise<OvertimeBookView> {
    return read(ctx, bookId, year, 'SCREEN', (view) => view);
}

export interface OvertimeFile {
    readonly body: string | Buffer;
    readonly mimeType: string;
    readonly fileName: string;
}

/** The book as a CSV or to print, or the report to print. */
export async function exportErpOvertimeBook(
    ctx: RequestContext, bookId: string, query: { readonly year: unknown; readonly form: 'BOOK_CSV' | 'BOOK_PDF' | 'REPORT_PDF' }, locale: BookLocale, now = new Date(),
): Promise<OvertimeFile> {
    const { view, rehearsal } = await read(ctx, bookId, query.year, query.form, (v, r) => ({ view: v, rehearsal: r }));
    if (query.form === 'BOOK_CSV') {
        return { body: toCsv(markedRows(bookSheet(view, locale), rehearsal)), mimeType: 'text/csv; charset=utf-8', fileName: `overtime-book-${view.year}.csv` };
    }
    const what = query.form === 'BOOK_PDF' ? 'BOOK' : 'REPORT';
    return {
        body: await renderOvertimeBook(view, what, locale, { at: now, rehearsal }), mimeType: 'application/pdf',
        fileName: `overtime-${what === 'BOOK' ? 'book' : 'report'}-${view.year}.pdf`,
    };
}
