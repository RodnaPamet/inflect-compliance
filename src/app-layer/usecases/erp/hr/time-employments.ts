/**
 * One reading of an employment for everything that judges its time (Inflect
 * Business P22.3): shifts, absences, leave and the month. Dates as days, and
 * the contract versions as the pure rules take them, without pay.
 */
import type { ErpEmploymentStatus, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { notFound } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import type { ContractTerms } from '@/lib/erp/hr/contracts';
import { openEmploymentWhere } from './policy';

/** No salary: a reader of time has no business with it. */
export const contractTermsSelect = {
    id: true, revision: true, changeKind: true, correctsVersionId: true, effectiveFrom: true, termEndsOn: true,
    workDays: true, dailyMinutes: true, startMinute: true, breakMinutes: true, annualLeaveDays: true,
} satisfies Prisma.ErpEmploymentContractVersionSelect;

type TermsRow = Prisma.ErpEmploymentContractVersionGetPayload<{ select: typeof contractTermsSelect }>;

export function contractTermsOf(v: TermsRow): ContractTerms {
    return { ...v, effectiveFrom: dateAsDay(v.effectiveFrom), termEndsOn: v.termEndsOn ? dateAsDay(v.termEndsOn) : null };
}

const timeEmploymentSelect = {
    id: true, bookId: true, employeeId: true, employmentNumber: true, status: true, scheduledStartOn: true,
    registeredStartOn: true, actualStartOn: true, endedOn: true, timeZone: true, accountUserId: true, restrictedAt: true,
    contractVersions: { select: contractTermsSelect, orderBy: { revision: 'asc' as const } },
} satisfies Prisma.ErpEmploymentSelect;

type TimeEmploymentRow = Prisma.ErpEmploymentGetPayload<{ select: typeof timeEmploymentSelect }>;

export interface TimeEmployment {
    readonly id: string;
    readonly bookId: string;
    readonly employeeId: string;
    readonly employmentNumber: string;
    readonly status: ErpEmploymentStatus;
    readonly registeredStartOn: string | null;
    readonly actualStartOn: string | null;
    readonly endedOn: string | null;
    readonly timeZone: string;
    readonly accountUserId: string | null;
    readonly restricted: boolean;
    readonly versions: ContractTerms[];
}

function timeEmploymentOf(e: TimeEmploymentRow): TimeEmployment {
    const day = (d: Date | null) => (d ? dateAsDay(d) : null);
    return {
        id: e.id, bookId: e.bookId, employeeId: e.employeeId, employmentNumber: e.employmentNumber, status: e.status,
        registeredStartOn: day(e.registeredStartOn), actualStartOn: day(e.actualStartOn), endedOn: day(e.endedOn),
        timeZone: e.timeZone, accountUserId: e.accountUserId, restricted: e.restrictedAt !== null,
        versions: e.contractVersions.map(contractTermsOf),
    };
}

/** The employments of a where, at most `take`; the caller adds its own visibility. */
export async function readTimeEmploymentsInTx(
    db: PrismaTx,
    tenantId: string,
    where: Prisma.ErpEmploymentWhereInput,
    take: number,
): Promise<TimeEmployment[]> {
    const rows = await db.erpEmployment.findMany({
        where: { AND: [{ tenantId }, where] },
        select: timeEmploymentSelect,
        orderBy: { employmentNumber: 'asc' },
        take,
    });
    return rows.map(timeEmploymentOf);
}

/** The employer named, else the one the workspace's employments are on. */
export async function bookInTx(db: PrismaTx, ctx: RequestContext, bookId: string | undefined): Promise<string | null> {
    const tenantId = ctx.tenantId;
    if (bookId !== undefined) return (await db.erpBook.findFirst({ where: { id: bookId, tenantId }, select: { id: true } }))?.id ?? null;
    const first = await db.erpEmployment.findFirst({
        where: { tenantId, ...openEmploymentWhere(ctx) }, select: { bookId: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return first?.bookId ?? null;
}

/** The same, or the 404 of a month nobody can read. */
export async function requireBookInTx(db: PrismaTx, ctx: RequestContext, bookId: string | undefined): Promise<string> {
    const found = await bookInTx(db, ctx, bookId);
    if (found === null) throw notFound('Month not found.', { reason: 'ERP_HR_NOT_FOUND' });
    return found;
}
