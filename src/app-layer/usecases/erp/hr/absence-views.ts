/**
 * Who is asking about an absence, and what they may see of it (Inflect
 * Business P22.3; P22.H "a manager sees medical details").
 *
 * Three people meet here. HR reads every absence; without `erp.medical_view`
 * sickness reads `RESTRICTED`. The employee reads their own. A line manager
 * is whoever the HR directory names NOW: the reporting line is read on every
 * request and never stored, so a former manager sees nothing from the moment
 * it changes, past dates included.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { ConflictError, notFound } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import type { AbsenceView } from '@/lib/erp/hr/wire';
import { isErpRecordId } from '../policy';
import { ownEmployeeIdsInTx } from './own';
import { holdsHrKey, holdsMedicalView, holdsPayrollView, openEmploymentWhere } from './policy';
import { actorId, todayIn } from './records';

/** Neither medical column: only the medical route selects those. */
export const absenceSelect = {
    id: true, employmentId: true, absenceKind: true, absenceStatus: true, startsOn: true, endsOn: true, workingDays: true,
    requestedByUserId: true, decidedByUserId: true, cancelledByUserId: true, commandId: true, version: true,
    employment: { select: { bookId: true, employeeId: true, employmentNumber: true } },
} satisfies Prisma.ErpAbsenceSelect;

export type AbsenceRow = Prisma.ErpAbsenceGetPayload<{ select: typeof absenceSelect }>;

/** The caller as the employments linked to their account describe them. */
export interface HrCaller {
    readonly userId: string;
    /** Every Employee the caller is or was employed as. */
    readonly employeeIds: ReadonlySet<string>;
    /** Those, and whoever the HR directory lists under the caller's address. Only ever a reason to refuse. */
    readonly selfIds: ReadonlySet<string>;
    /** The Employee the caller manages people as today; null when not at work. */
    readonly managerEmployeeId: string | null;
}

export async function readHrCallerInTx(db: PrismaTx, ctx: RequestContext, now: Date): Promise<HrCaller> {
    const userId = actorId(ctx);
    // Restricted ones too: they still say which records are the caller's own.
    const mine = await db.erpEmployment.findMany({
        where: { tenantId: ctx.tenantId, accountUserId: userId },
        select: { employeeId: true, status: true, endedOn: true, timeZone: true, restrictedAt: true },
        take: 50,
    });
    const atWork = mine.find(
        (e) =>
            e.status === 'ACTIVE' &&
            (e.restrictedAt === null || holdsPayrollView(ctx)) &&
            (e.endedOn === null || dateAsDay(e.endedOn) >= todayIn(e.timeZone, now)),
    );
    return { userId, employeeIds: new Set(mine.map((e) => e.employeeId)), selfIds: await ownEmployeeIdsInTx(db, ctx), managerEmployeeId: atWork?.employeeId ?? null };
}

/** What the HR directory says of an employee now. */
export interface HrSubject {
    readonly name: string;
    readonly managerEmployeeId: string | null;
}

export async function readHrSubjectsInTx(db: PrismaTx, tenantId: string, employeeIds: readonly string[]): Promise<Map<string, HrSubject>> {
    const wanted = [...new Set(employeeIds)];
    if (wanted.length === 0) return new Map();
    const rows = await db.employee.findMany({
        where: { tenantId, id: { in: wanted } },
        select: { id: true, fullName: true, managerEmployeeId: true },
        take: wanted.length,
    });
    return new Map(rows.map((r) => [r.id, { name: r.fullName, managerEmployeeId: r.managerEmployeeId }]));
}

/** What the caller is to one absence. */
export interface AbsenceStanding {
    readonly own: boolean;
    /** Theirs, linked or not: somebody else decides it. */
    readonly self: boolean;
    readonly manager: boolean;
    /** The caller may not know what this absence is. */
    readonly restricted: boolean;
}

export function absenceStanding(ctx: RequestContext, row: AbsenceRow, caller: HrCaller, subject: HrSubject | undefined): AbsenceStanding {
    const own = caller.employeeIds.has(row.employment.employeeId);
    const self = own || caller.selfIds.has(row.employment.employeeId);
    return {
        own,
        self,
        manager: !self && caller.managerEmployeeId !== null && subject?.managerEmployeeId === caller.managerEmployeeId,
        restricted: row.absenceKind === 'SICKNESS' && !own && !holdsMedicalView(ctx),
    };
}

export function absenceView(ctx: RequestContext, row: AbsenceRow, caller: HrCaller, subject: HrSubject | undefined): AbsenceView {
    const { own, self, manager, restricted } = absenceStanding(ctx, row, caller, subject);
    const waiting = row.absenceStatus === 'REQUESTED';
    return {
        id: row.id,
        employmentId: row.employmentId,
        employmentNumber: row.employment.employmentNumber,
        employeeName: subject?.name ?? null,
        absenceKind: restricted ? 'RESTRICTED' : row.absenceKind,
        absenceStatus: row.absenceStatus,
        startsOn: dateAsDay(row.startsOn),
        endsOn: dateAsDay(row.endsOn),
        workingDays: row.workingDays,
        version: row.version,
        can: {
            decide: waiting && !self && row.requestedByUserId !== caller.userId && (manager || holdsHrKey(ctx, 'approve')),
            cancel: own ? waiting : holdsHrKey(ctx, 'manage') && !restricted && (waiting || (row.absenceStatus === 'APPROVED' && !self)),
            changeRecord: !self && holdsHrKey(ctx, 'manage'),
            readMedical: row.absenceKind === 'SICKNESS' && holdsMedicalView(ctx) && holdsHrKey(ctx, 'view'),
        },
    };
}

export async function absenceViewsInTx(db: PrismaTx, ctx: RequestContext, rows: readonly AbsenceRow[], caller: HrCaller): Promise<AbsenceView[]> {
    const subjects = await readHrSubjectsInTx(db, ctx.tenantId, rows.map((r) => r.employment.employeeId));
    return rows.map((r) => absenceView(ctx, r, caller, subjects.get(r.employment.employeeId)));
}

export async function absenceViewInTx(db: PrismaTx, ctx: RequestContext, row: AbsenceRow, caller: HrCaller): Promise<AbsenceView> {
    return (await absenceViewsInTx(db, ctx, [row], caller))[0];
}

export const absenceNotFound = () => notFound('Absence not found.', { reason: 'ERP_HR_NOT_FOUND' });
export const employmentNotFound = () => notFound('Employment not found.', { reason: 'ERP_HR_NOT_FOUND' });

/** One absence of an employment the caller may open; what they are to it is the usecase's question. */
export async function findAbsenceInTx(db: PrismaTx, ctx: RequestContext, absenceId: string): Promise<AbsenceRow> {
    const row = isErpRecordId(absenceId)
        ? await db.erpAbsence.findFirst({
              where: { id: absenceId, tenantId: ctx.tenantId, employment: openEmploymentWhere(ctx) },
              select: absenceSelect,
          })
        : null;
    if (!row) throw absenceNotFound();
    return row;
}

/** Asked before a write, so the person reads which rule stopped them; the guard asks again. */
export async function refuseApprovedMonthInTx(db: PrismaTx, tenantId: string, bookId: string, from: string, to: string): Promise<void> {
    const approved = await db.erpTimeMonthApproval.findFirst({
        where: { tenantId, bookId, approvalStatus: 'APPROVED', periodCode: { gte: from.slice(0, 7), lte: to.slice(0, 7) } },
        select: { id: true },
    });
    if (approved) {
        throw new ConflictError('These days are in a month approved for payroll. Reopen the month first.', { reason: 'ERP_TIME_MONTH_APPROVED' });
    }
}
