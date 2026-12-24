/**
 * What a pay run hands to others (Inflect Business P23): the source of the
 * declarations for a specialist, and approved totals for general reporting,
 * which name nobody and are withheld when so few people are paid that a total
 * says what one of them earns. Nothing is filed.
 */
import { runInTenantReadContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { ConflictError } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import { ERP_PAYROLL_DECLARATIONS_ACTIVE } from '@/lib/erp/payroll/brakes';
import { declarationSource, type DeclarationSource } from '@/lib/erp/payroll/reconcile';
import type { PayrollLiability } from '@/lib/erp/payroll/types';
import { assertErp } from '../../policy';
import { slipAmounts } from './calculation';
import { assertPayrollRead } from './gate';
import { PAY_RUN_SHARED_TOTALS_MIN, readPayRunInTx, readRunContentInTx, readSlipsInTx, recordPayRead } from './run-records';
import { readPayrollBookInTx, requireMonth } from './setup';

const RUNS_A_MONTH = 100;

export interface PayRunDeclarationSource extends DeclarationSource {
    readonly runId: string;
    readonly periodCode: string;
}

/** What declarations 1 and 6 are made from, for one approved run. */
export async function readPayRunDeclarationSource(ctx: RequestContext, runId: string): Promise<PayRunDeclarationSource> {
    await assertPayrollRead(ctx, 'ErpPayRun', runId);
    if (!ERP_PAYROLL_DECLARATIONS_ACTIVE) {
        throw new ConflictError('Preparing declarations is paused. Approved payslips stay readable.', { reason: 'ERP_PAYROLL_DECLARATIONS_PAUSED' });
    }
    return runInTenantReadContext(ctx, async (db) => {
        const run = await readPayRunInTx(db, ctx, runId);
        if (run.runStatus !== 'APPROVED') {
            throw new ConflictError('Declarations are made from an approved pay run.', { reason: 'ERP_PAYROLL_NOT_APPROVED' });
        }
        const amounts = slipAmounts(await readSlipsInTx(db, ctx.tenantId, run.id));
        const { totals } = await readRunContentInTx(db, ctx.tenantId, run.id);
        await recordPayRead(db, ctx, 'ErpPayRun', run.id);
        return {
            runId: run.id, periodCode: run.periodCode,
            ...declarationSource(amounts, totals, { periodCode: run.periodCode, withholdingOn: dateAsDay(run.withholdingOn) }),
        };
    });
}

export interface ApprovedPayrollTotals {
    readonly periodCode: string;
    readonly runs: ReadonlyArray<{
        readonly runId: string;
        readonly runKind: 'REGULAR' | 'DELTA';
        readonly withheld: 'TOO_FEW_PEOPLE' | null;
        /** Null when withheld, never an empty or a zero total. */
        readonly liabilities: ReadonlyArray<{ readonly liability: PayrollLiability; readonly amountMinor: number; readonly dueOn: string | null }> | null;
    }>;
}

/** A month's approved payroll for whoever reads the books: what is owed, by liability. */
export async function readApprovedPayrollTotals(ctx: RequestContext, input: { readonly bookId: string; readonly periodCode: string }): Promise<ApprovedPayrollTotals> {
    await assertErp(ctx, 'view', 'ErpPayRun');
    const periodCode = requireMonth(input.periodCode, 'periodCode');
    return runInTenantReadContext(ctx, async (db) => {
        const book = await readPayrollBookInTx(db, ctx, input.bookId, false);
        const runs = await db.erpPayRun.findMany({
            where: { tenantId: ctx.tenantId, bookId: book.id, periodCode, runStatus: 'APPROVED' },
            orderBy: { sequence: 'asc' }, take: RUNS_A_MONTH,
            select: {
                id: true, runKind: true, peopleCount: true, isolatedCount: true,
                obligations: { select: { liability: true, amountMinor: true, dueOn: true }, orderBy: { liability: 'asc' }, take: 20 },
            },
        });
        return {
            periodCode,
            runs: runs.map((r) => {
                const few = r.peopleCount - r.isolatedCount < PAY_RUN_SHARED_TOTALS_MIN;
                return {
                    runId: r.id, runKind: r.runKind, withheld: few ? 'TOO_FEW_PEOPLE' : null,
                    liabilities: few ? null : r.obligations.map((o) => ({ ...o, dueOn: o.dueOn === null ? null : dateAsDay(o.dueOn) })),
                };
            }),
        };
    });
}
