/**
 * Who may work with payroll, and what a refusal of the database means here.
 *
 * A wage is seen by nobody by default (U20): every act asks a preparing or an
 * approving key, which a role gives, AND the payroll key a person is given by
 * name, and asks both of a person, never of a key, an agent or a job.
 */
import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { ConflictError } from '@/lib/errors/types';
import { asHrRefusal } from '../records';
import { assertErpHr, assertPayrollView } from '../policy';

/** Prepares, submits and corrects; keeps the inputs. */
export async function assertPayrollPrepare(ctx: RequestContext, entity = 'ErpPayRun', entityId = '-'): Promise<void> {
    await assertErpHr(ctx, 'payroll_prepare', entity, entityId);
    await assertPayrollView(ctx, entity, entityId);
}

/** Decides what somebody else prepared. */
export async function assertPayrollApprove(ctx: RequestContext, entity = 'ErpPayRun', entityId = '-'): Promise<void> {
    await assertErpHr(ctx, 'payroll_approve', entity, entityId);
    await assertPayrollView(ctx, entity, entityId);
}

/** Reads payroll: the employment records and the wages in them. */
export async function assertPayrollRead(ctx: RequestContext, entity = 'ErpPayRun', entityId = '-'): Promise<void> {
    await assertErpHr(ctx, 'view', entity, entityId);
    await assertPayrollView(ctx, entity, entityId);
}

/** Take turns on one employer's payroll, after its time months and before any row. */
export async function lockPayrollInTx(db: PrismaTx, tenantId: string, bookId: string): Promise<void> {
    const key = `erp-payroll:${tenantId}:${bookId}`;
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
}

const PAYROLL_REFUSAL = /ERP_PAYROLL_[A-Z_]+(?=:)/;

/** Turn a payroll guard's refusal into a 409 naming it, and leave every other error alone. */
export async function asPayrollRefusal<T>(write: () => Promise<T>): Promise<T> {
    try {
        return await asHrRefusal(write);
    } catch (err) {
        const reason = err instanceof Error && !(err instanceof ConflictError) ? PAYROLL_REFUSAL.exec(err.message)?.[0] : undefined;
        if (reason === undefined) throw err;
        throw new ConflictError('The payroll changed meanwhile. Read it again and repeat the change.', { reason });
    }
}
