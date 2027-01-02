/**
 * What a reader of ERP's employments receives (Inflect Business P22.1): the
 * list row, the detail and its contract versions. Nothing here selects a
 * salary, an identifier or an account; `readPay` and `readStatutory` are the
 * only reads that do.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { notFound } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import { liveVersions, versionInForce, type ContractTerms } from '@/lib/erp/hr/contracts';
import { deadlineState } from '@/lib/erp/hr/deadlines';
import type { HoursBasis } from '@/lib/erp/hr/register-codes';
import { startBlocker, type StartBlocker } from '@/lib/erp/hr/submissions';
import type { ContractBasis, ContractVersionView, EmploymentDetail, EmploymentRow, EmploymentStatus, RegisterTerms } from '@/lib/erp/hr/wire';
import { eventDeadline, readEventViewsInTx } from './event-views';
import { ownEmployeeIdsInTx } from './own';
import { holdsBankView, holdsHrKey, holdsPayrollView, openEmploymentWhere } from './policy';
import { employeeNamesInTx, memberNamesInTx, todayIn } from './records';
import { contractTermsOf, contractTermsSelect } from './time-employments';

/** More contract versions or events than one employment ever has. */
export const HR_CHILD_TAKE = 200;

/** A contract version without its pay. */
export const versionSelect = {
    ...contractTermsSelect, signedOn: true, positionTitle: true, occupationCode: true, contractBasis: true, registerBasis: true, activityCode: true,
    workplaceCode: true, hoursBasis: true, createdAt: true,
} satisfies Prisma.ErpEmploymentContractVersionSelect;
export type VersionRow = Prisma.ErpEmploymentContractVersionGetPayload<{ select: typeof versionSelect }>;

/** A stored version with its days as days, for the pure rules and the screens. */
export interface VersionTerms extends ContractTerms, RegisterTerms {
    readonly signedOn: string;
    readonly positionTitle: string;
    readonly occupationCode: string;
    readonly contractBasis: ContractBasis;
    readonly createdAt: Date;
}

export function versionTermsOf(v: VersionRow): VersionTerms {
    return {
        ...contractTermsOf(v), signedOn: dateAsDay(v.signedOn), positionTitle: v.positionTitle,
        occupationCode: v.occupationCode, contractBasis: v.contractBasis, registerBasis: v.registerBasis, activityCode: v.activityCode,
        workplaceCode: v.workplaceCode, hoursBasis: v.hoursBasis as HoursBasis | null, createdAt: v.createdAt,
    };
}

export const employmentSelect = {
    id: true, bookId: true, employeeId: true, employmentNumber: true, status: true, scheduledStartOn: true,
    registeredStartOn: true, actualStartOn: true, endedOn: true, timeZone: true, accountUserId: true,
    restrictedAt: true, restrictionBasis: true, version: true,
} satisfies Prisma.ErpEmploymentSelect;
export type EmploymentRecord = Prisma.ErpEmploymentGetPayload<{ select: typeof employmentSelect }>;

const day = (d: Date | null): string | null => (d ? dateAsDay(d) : null);
const FINISHED: readonly EmploymentStatus[] = ['ENDED', 'CANCELLED'];

export const isFinished = (status: EmploymentStatus): boolean => FINISHED.includes(status);

/** The one employment the caller may open, or a 404 that says nothing more. */
export async function readEmploymentInTx(db: PrismaTx, ctx: RequestContext, employmentId: string): Promise<EmploymentRecord> {
    const e = await db.erpEmployment.findFirst({
        where: { id: employmentId, tenantId: ctx.tenantId, ...openEmploymentWhere(ctx) },
        select: employmentSelect,
    });
    if (!e) throw notFound('Employment not found.', { reason: 'ERP_HR_NOT_FOUND' });
    return e;
}

/** Every version of an employment's contract, oldest first, without pay. */
export async function readVersionsInTx(db: PrismaTx, tenantId: string, employmentId: string): Promise<VersionTerms[]> {
    const rows = await db.erpEmploymentContractVersion.findMany({
        where: { tenantId, employmentId },
        select: versionSelect,
        orderBy: { revision: 'asc' },
        take: HR_CHILD_TAKE,
    });
    return rows.map(versionTermsOf);
}

/** The title in force on a day; before the first day of work, the first contract's. */
function positionOn(versions: ReadonlyArray<ContractTerms & { positionTitle: string }>, on: string): string | null {
    return (versionInForce(versions, on) ?? liveVersions(versions)[0])?.positionTitle ?? null;
}

function contractViewsOf(versions: readonly VersionTerms[], today: string): ContractVersionView[] {
    const revisions = new Map(versions.map((v) => [v.id, v.revision]));
    const live = new Set(liveVersions(versions).map((v) => v.id));
    const current = versionInForce(versions, today)?.id;
    return versions.map((v) => ({
        id: v.id, revision: v.revision, changeKind: v.changeKind,
        correctsRevision: v.correctsVersionId ? (revisions.get(v.correctsVersionId) ?? null) : null,
        corrected: !live.has(v.id), inForce: v.id === current, signedOn: v.signedOn, effectiveFrom: v.effectiveFrom,
        positionTitle: v.positionTitle, occupationCode: v.occupationCode, contractBasis: v.contractBasis,
        termEndsOn: v.termEndsOn, workDays: [...v.workDays], dailyMinutes: v.dailyMinutes, startMinute: v.startMinute,
        breakMinutes: v.breakMinutes, annualLeaveDays: v.annualLeaveDays, registerBasis: v.registerBasis,
        activityCode: v.activityCode, workplaceCode: v.workplaceCode, hoursBasis: v.hoursBasis, createdAt: v.createdAt.toISOString(),
    }));
}

/** What still stops the person from starting, from the hire's own records. */
export async function startBlockerInTx(db: PrismaTx, tenantId: string, employmentId: string): Promise<StartBlocker | null> {
    const hire = await db.erpEmploymentEvent.findFirst({
        where: { tenantId, employmentId, eventKind: 'HIRE', status: { not: 'CANCELLED' } },
        select: { submissions: { select: { attempt: true, status: true, employeeCopyOn: true } } },
    });
    return startBlocker(hire && { attempts: hire.submissions.map((s) => ({ ...s, employeeCopyOn: day(s.employeeCopyOn) })) });
}

/** Register records that reached the register or still may: they hold a cancellation. */
export async function standingRecordsInTx(db: PrismaTx, tenantId: string, employmentId: string): Promise<number> {
    return db.erpEmploymentSubmission.count({
        where: { tenantId, employmentId, status: { notIn: ['REJECTED', 'CANCELLED'] } },
    });
}

/** The rows of a list page, with their names, positions and nearest deadlines. */
export async function employmentRowsInTx(db: PrismaTx, tenantId: string, employments: readonly EmploymentRecord[], now: Date): Promise<EmploymentRow[]> {
    if (employments.length === 0) return [];
    const ids = employments.map((e) => e.id);
    const versions = await db.erpEmploymentContractVersion.findMany({
        where: { tenantId, employmentId: { in: ids } },
        select: { ...contractTermsSelect, employmentId: true, positionTitle: true },
        take: ids.length * HR_CHILD_TAKE,
    });
    const events = await db.erpEmploymentEvent.findMany({
        where: { tenantId, employmentId: { in: ids }, status: { not: 'CANCELLED' } },
        select: {
            id: true, employmentId: true, eventKind: true, status: true, submitBy: true, correctBy: true, escalationReference: true,
            submissions: { select: { id: true, attempt: true, status: true, remediateBy: true } },
        },
        take: ids.length * HR_CHILD_TAKE,
    });
    const names = await employeeNamesInTx(db, tenantId, employments.map((e) => e.employeeId));
    const versionsOf = new Map<string, typeof versions>(ids.map((id) => [id, []]));
    for (const v of versions) versionsOf.get(v.employmentId)?.push(v);
    // What is still owed to the register, the nearest day first.
    const owed = events
        .flatMap((ev) => {
            const dueOn = eventDeadline({ ...ev, submitBy: dateAsDay(ev.submitBy) });
            return dueOn === null ? [] : [{ employmentId: ev.employmentId, eventId: ev.id, kind: ev.eventKind, dueOn }];
        })
        .sort((a, b) => a.dueOn.localeCompare(b.dueOn));
    return employments.map((e) => {
        const today = todayIn(e.timeZone, now);
        const next = owed.find((o) => o.employmentId === e.id);
        const terms = (versionsOf.get(e.id) ?? []).map((v) => ({ ...contractTermsOf(v), positionTitle: v.positionTitle }));
        return {
            id: e.id, employmentNumber: e.employmentNumber, employeeId: e.employeeId, employeeName: names.get(e.employeeId) ?? null,
            positionTitle: positionOn(terms, today), status: e.status,
            scheduledStartOn: dateAsDay(e.scheduledStartOn), actualStartOn: day(e.actualStartOn), endedOn: day(e.endedOn),
            restricted: e.restrictedAt !== null,
            nextDeadline: next ? { eventId: next.eventId, kind: next.kind, dueOn: next.dueOn, state: deadlineState(next.dueOn, today) } : null,
        };
    });
}

/** One employment as its page reads it, with what the caller may do now. */
export async function employmentDetailInTx(db: PrismaTx, ctx: RequestContext, employmentId: string, now: Date): Promise<EmploymentDetail> {
    const e = await readEmploymentInTx(db, ctx, employmentId);
    const today = todayIn(e.timeZone, now);
    const versions = await readVersionsInTx(db, ctx.tenantId, e.id);
    const names = await employeeNamesInTx(db, ctx.tenantId, [e.employeeId]);
    const members = await memberNamesInTx(db, ctx.tenantId, [e.accountUserId]);
    const events = await readEventViewsInTx(db, ctx, { employmentId: e.id }, HR_CHILD_TAKE);
    const hasStatutory = await db.erpEmployeeStatutoryRecord.count({ where: { tenantId: ctx.tenantId, employeeId: e.employeeId } });
    const preparing = e.status === 'PREPARING';
    const blocker = preparing ? await startBlockerInTx(db, ctx.tenantId, e.id) : null;
    const standing = preparing ? await standingRecordsInTx(db, ctx.tenantId, e.id) : 0;
    const own = (await ownEmployeeIdsInTx(db, ctx)).has(e.employeeId);
    const manage = !own && holdsHrKey(ctx, 'manage');
    const endedOn = day(e.endedOn);
    const registeredStartOn = day(e.registeredStartOn);
    // Once the register holds the hire, the employment ends by a termination, started or not.
    const registered = !isFinished(e.status) && (!preparing || registeredStartOn !== null);
    return {
        id: e.id, employmentNumber: e.employmentNumber, employeeId: e.employeeId, employeeName: names.get(e.employeeId) ?? null,
        positionTitle: positionOn(versions, today), status: e.status, scheduledStartOn: dateAsDay(e.scheduledStartOn),
        registeredStartOn, actualStartOn: day(e.actualStartOn), endedOn, timeZone: e.timeZone,
        accountUserId: e.accountUserId, accountName: e.accountUserId ? (members.get(e.accountUserId) ?? null) : null,
        restricted: e.restrictedAt !== null, restrictedAt: e.restrictedAt?.toISOString() ?? null, restrictionBasis: e.restrictionBasis,
        version: e.version, own, contracts: contractViewsOf(versions, today), events, startBlocker: blocker,
        hasStatutoryRecord: hasStatutory > 0,
        can: {
            amend: manage && !isFinished(e.status) && (endedOn === null || endedOn >= today),
            correct: manage && e.status !== 'CANCELLED',
            start: manage && e.status === 'READY_TO_START' && registeredStartOn !== null && registeredStartOn <= today,
            terminate: manage && registered && endedOn === null,
            end: manage && registered && endedOn !== null && endedOn <= today,
            cancel: manage && preparing && standing === 0,
            restrict: manage && e.restrictedAt === null,
            linkAccount: manage && e.restrictedAt === null && !isFinished(e.status),
            readPay: holdsPayrollView(ctx),
            readBank: holdsPayrollView(ctx) && holdsBankView(ctx),
        },
    };
}
