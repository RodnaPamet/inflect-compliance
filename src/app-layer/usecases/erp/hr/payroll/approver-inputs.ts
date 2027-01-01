/**
 * Whether whoever approves a pay run entered some of the pay it uses
 * (Inflect Business P23). It is recorded and shown, never a refusal: another
 * person froze the figures and a third may read who entered what.
 *
 * Entered means recorded: an addition or a deduction, or its end, the pay
 * terms, a statement of tax reliefs, or a contract version. Only what no approved run used before counts,
 * so somebody who wrote a contract years ago is not named every month.
 */
import type { PrismaTx } from '@/lib/db-context';
import { monthOfDay } from '@/lib/erp/payroll/deadlines';
import type { PayrollInput } from '@/lib/erp/payroll/types';
import { addCalendarDays } from '@/lib/working-days';
import { PAY_RUN_PEOPLE_MAX, payMonth } from './inputs';
import type { PayRunRow, StoredSlip } from './run-records';

const ROWS_MAX = PAY_RUN_PEOPLE_MAX * 20;

type Run = Pick<PayRunRow, 'id' | 'bookId' | 'periodCode'>;
/** One thing the approver recorded that this run read. */
interface Entered {
    readonly id: string;
    readonly employmentId: string;
    readonly at: Date;
}

/** The records one person's pay was worked out from. */
const usedIds = (input: PayrollInput): string[] =>
    [
        input.worker.payTermsId, ...input.segments.map((s) => s.contractVersionId), ...input.components.map((c) => c.id), input.reliefs?.statementId ?? '',
    ].filter((id) => id !== '');

async function enteredByInTx(db: PrismaTx, tenantId: string, userId: string, slips: readonly StoredSlip[]): Promise<Entered[]> {
    const employmentId = { in: slips.map((s) => s.employmentId) };
    const recorded = { where: { tenantId, employmentId, recordedByUserId: userId }, select: { id: true, employmentId: true, recordedAt: true }, take: ROWS_MAX };
    const components = await db.erpPayComponent.findMany(recorded);
    const terms = await db.erpPayTerms.findMany(recorded);
    const reliefs = await db.erpReliefStatement.findMany(recorded);
    const versions = await db.erpEmploymentContractVersion.findMany({
        where: { tenantId, employmentId, createdByUserId: userId }, select: { id: true, employmentId: true, createdAt: true }, take: ROWS_MAX,
    });
    const used = new Set(slips.flatMap((s) => (s.input === null ? [] : usedIds(s.input))));
    return [
        ...[...components, ...terms, ...reliefs].map((r) => ({ id: r.id, employmentId: r.employmentId, at: r.recordedAt })),
        ...versions.map((v) => ({ id: v.id, employmentId: v.employmentId, at: v.createdAt })),
    ].filter((e) => used.has(e.id));
}

/** What is left of `entered` once every record another approved run already used is taken out. */
async function notUsedInTx(
    db: PrismaTx, tenantId: string, run: Run, entered: readonly Entered[], months: readonly string[] | null,
): Promise<Entered[]> {
    if (entered.length === 0) return [];
    const first = entered.reduce((min, e) => (e.at < min ? e.at : min), entered[0].at);
    const earlier = await db.erpPayslip.findMany({
        where: {
            tenantId, slipStatus: 'CALCULATED', runId: { not: run.id }, employmentId: { in: [...new Set(entered.map((e) => e.employmentId))] },
            run: { bookId: run.bookId, runStatus: 'APPROVED', preparedAt: { gte: first }, ...(months === null ? {} : { periodCode: { in: [...months] } }) },
        },
        select: { frozenInput: true }, orderBy: { id: 'desc' }, take: ROWS_MAX,
    });
    const used = new Set(earlier.flatMap((s) => (s.frozenInput === null ? [] : usedIds(JSON.parse(s.frozenInput) as PayrollInput))));
    return entered.filter((e) => !used.has(e.id));
}

/** Whether the approver ended something that this run is the first to leave out. */
async function endedFirstInTx(db: PrismaTx, tenantId: string, run: Run, userId: string, slips: readonly StoredSlip[]): Promise<boolean> {
    const ended = await db.erpPayComponent.findMany({
        where: {
            tenantId, employmentId: { in: slips.map((s) => s.employmentId) }, endedByUserId: userId, componentStatus: 'ENDED',
            fromPeriod: { lte: run.periodCode }, toPeriod: { lt: run.periodCode },
        },
        select: { employmentId: true, fromPeriod: true, toPeriod: true, endedAt: true }, take: ROWS_MAX,
    });
    if (ended.length === 0) return false;
    const others = await db.erpPayslip.findMany({
        where: {
            tenantId, slipStatus: 'CALCULATED', runId: { not: run.id }, employmentId: { in: [...new Set(ended.map((c) => c.employmentId))] },
            run: { bookId: run.bookId, runStatus: 'APPROVED' },
        },
        select: { employmentId: true, run: { select: { periodCode: true, preparedAt: true } } }, orderBy: { run: { preparedAt: 'desc' } }, take: ROWS_MAX,
    });
    const runsOf = Map.groupBy(others, (s) => s.employmentId);
    return ended.some((c) => !(runsOf.get(c.employmentId) ?? []).some(({ run: r }) =>
        c.endedAt !== null && r.preparedAt >= c.endedAt && r.periodCode >= c.fromPeriod && (c.toPeriod === null || r.periodCode > c.toPeriod)));
}

/** Whether one member recorded, or ended, pay that this run is the first approved one to use. Somebody left out of it is paid nothing by it. */
export async function enteredPayInTx(db: PrismaTx, tenantId: string, run: Run, userId: string, all: readonly StoredSlip[]): Promise<boolean> {
    const slips = all.filter((s) => s.figures !== null);
    // This month and the last one settle nearly everybody; only what neither used is looked for further back.
    const months = [run.periodCode, monthOfDay(addCalendarDays(payMonth(run.periodCode).startsOn, -1))];
    const recent = await notUsedInTx(db, tenantId, run, await enteredByInTx(db, tenantId, userId, slips), months);
    if ((await notUsedInTx(db, tenantId, run, recent, null)).length > 0) return true;
    return endedFirstInTx(db, tenantId, run, userId, slips);
}
