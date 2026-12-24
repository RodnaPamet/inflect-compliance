/**
 * How each person is insured, from a month on (Inflect Business P23): the kind
 * of worker, the labour category and the pension cohort.
 *
 * Terms are written once. A mistake is corrected by recording the terms again
 * from the same month, and the latest number for a month decides. Nobody
 * records their own.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext, runInTenantReadContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import type { LabourCategory, PayrollWorkerKind, PensionCohort } from '@/lib/erp/payroll/types';
import { erpStaleVersion } from '../../policy';
import { HR_CHILD_TAKE, readEmploymentInTx, type EmploymentRecord } from '../employment-views';
import { assertNotOwnRecord } from '../own';
import { actorId, lockEmploymentInTx, memberNamesInTx } from '../records';
import { asPayrollRefusal, assertPayrollPrepare, assertPayrollRead } from './gate';
import { mayChangePayInTx, readPayableEmploymentInTx, requireMonth, requireOneOf, requireReference } from './setup';

const WORKER_KINDS = ['STANDARD', 'PENSIONER', 'SPECIALIST'] as const satisfies readonly PayrollWorkerKind[];
const CATEGORIES = ['I', 'II', 'III'] as const satisfies readonly LabourCategory[];
const COHORTS = ['BORN_BEFORE_1960', 'BORN_FROM_1960'] as const satisfies readonly PensionCohort[];

const termsSelect = {
    id: true, employmentId: true, effectiveFrom: true, termsNumber: true, workerKind: true, labourCategory: true,
    pensionCohort: true, sourceReference: true, recordedByUserId: true, recordedAt: true,
} satisfies Prisma.ErpPayTermsSelect;
export type PayTermsRow = Prisma.ErpPayTermsGetPayload<{ select: typeof termsSelect }>;

export interface PayTermsContent {
    /** `YYYY-MM`. */
    readonly effectiveFrom: string;
    /** Anything but STANDARD is worked out by a specialist, outside the run. */
    readonly workerKind: PayrollWorkerKind;
    readonly labourCategory: LabourCategory;
    readonly pensionCohort: PensionCohort;
    readonly sourceReference: string;
}

export interface PayTermsItem extends PayTermsContent {
    readonly id: string;
    readonly termsNumber: number;
    /** A later number for the same month replaced it. */
    readonly replaced: boolean;
    readonly recordedByName: string | null;
    readonly recordedAt: string;
}

export interface PayTermsView {
    readonly employmentId: string;
    readonly employmentNumber: string;
    /** 0 before any. The next change names it. */
    readonly latestNumber: number;
    /** Newest first. */
    readonly terms: PayTermsItem[];
    readonly can: { readonly record: boolean };
}

async function viewInTx(db: PrismaTx, ctx: RequestContext, e: EmploymentRecord): Promise<PayTermsView> {
    const rows = await db.erpPayTerms.findMany({
        where: { tenantId: ctx.tenantId, employmentId: e.id }, orderBy: { termsNumber: 'desc' }, select: termsSelect, take: HR_CHILD_TAKE,
    });
    const names = await memberNamesInTx(db, ctx.tenantId, rows.map((r) => r.recordedByUserId));
    return {
        employmentId: e.id, employmentNumber: e.employmentNumber, latestNumber: rows[0]?.termsNumber ?? 0,
        terms: rows.map((r, i) => ({
            id: r.id, termsNumber: r.termsNumber, effectiveFrom: r.effectiveFrom, workerKind: r.workerKind, labourCategory: r.labourCategory,
            pensionCohort: r.pensionCohort, sourceReference: r.sourceReference,
            replaced: rows.slice(0, i).some((later) => later.effectiveFrom === r.effectiveFrom),
            recordedByName: names.get(r.recordedByUserId) ?? null, recordedAt: r.recordedAt.toISOString(),
        })),
        can: { record: await mayChangePayInTx(db, ctx, e) },
    };
}

/** Everything recorded about how somebody is insured. */
export async function listErpPayTerms(ctx: RequestContext, employmentId: string): Promise<PayTermsView> {
    await assertPayrollRead(ctx, 'ErpEmployment', employmentId);
    return runInTenantReadContext(ctx, async (db) => viewInTx(db, ctx, await readEmploymentInTx(db, ctx, employmentId)));
}

export interface PayTermsInput extends PayTermsContent {
    /** The latest number on screen; 0 before the first. */
    readonly expectedNumber: number;
}

const CONTENT = ['effectiveFrom', 'workerKind', 'labourCategory', 'pensionCohort', 'sourceReference'] as const;

/** Record how somebody is insured from a month on. Recording the latest terms again changes nothing. */
export async function recordErpPayTerms(ctx: RequestContext, employmentId: string, input: PayTermsInput): Promise<PayTermsView & { replayed: boolean }> {
    await assertPayrollPrepare(ctx, 'ErpEmployment', employmentId);
    await assertNotOwnRecord(ctx, 'employment', employmentId);
    const terms: PayTermsContent = {
        effectiveFrom: requireMonth(input.effectiveFrom, 'effectiveFrom'),
        workerKind: requireOneOf(input.workerKind, WORKER_KINDS, 'workerKind'),
        labourCategory: requireOneOf(input.labourCategory, CATEGORIES, 'labourCategory'),
        pensionCohort: requireOneOf(input.pensionCohort, COHORTS, 'pensionCohort'),
        sourceReference: requireReference(input.sourceReference, 'sourceReference'),
    };
    return runInTenantContext(ctx, (db) =>
        asPayrollRefusal(async () => {
            await lockEmploymentInTx(db, ctx.tenantId, employmentId);
            const e = await readPayableEmploymentInTx(db, ctx, employmentId);
            const last = await db.erpPayTerms.findFirst({
                where: { tenantId: ctx.tenantId, employmentId: e.id }, orderBy: { termsNumber: 'desc' }, select: termsSelect,
            });
            if (last && CONTENT.every((k) => last[k] === terms[k])) return { ...(await viewInTx(db, ctx, e)), replayed: true };
            if ((last?.termsNumber ?? 0) !== input.expectedNumber) throw erpStaleVersion('pay terms record', await viewInTx(db, ctx, e));
            const termsNumber = input.expectedNumber + 1;
            const made = await db.erpPayTerms.create({
                data: { tenantId: ctx.tenantId, employmentId: e.id, termsNumber, ...terms, recordedByUserId: actorId(ctx) },
                select: { id: true },
            });
            await logEvent(db, ctx, {
                action: 'ERP_PAY_TERMS_RECORDED', entityType: 'ErpEmployment', entityId: e.id,
                detailsJson: { category: 'custom', event: 'erp_pay_terms_recorded', termsId: made.id, termsNumber, effectiveFrom: terms.effectiveFrom },
            });
            return { ...(await viewInTx(db, ctx, e)), replayed: false };
        }),
    );
}

/** Each employment's terms in a service month: those that start latest by then, the last recorded of a month. */
export async function payTermsInForceInTx(
    db: PrismaTx, tenantId: string, employmentIds: readonly string[], periodCode: string,
): Promise<Map<string, PayTermsRow>> {
    const rows = await db.erpPayTerms.findMany({
        where: { tenantId, employmentId: { in: [...employmentIds] }, effectiveFrom: { lte: periodCode } },
        distinct: ['employmentId'],
        orderBy: [{ employmentId: 'asc' }, { effectiveFrom: 'desc' }, { termsNumber: 'desc' }],
        select: termsSelect,
        take: Math.max(1, employmentIds.length),
    });
    return new Map(rows.map((r) => [r.employmentId, r]));
}
