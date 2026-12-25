/**
 * What the ERP payment and cash screens may offer (Inflect Business P21),
 * decided here on the server the way the usecases decide it, so a page never
 * shows a button the API would refuse. `erp.treasury_view` is held by a
 * person and by no role, and it comes beside the accounting keys. What may
 * be done to one payee, amount, batch, voucher or count depends on who
 * prepared it, so that is on the record itself (`can`). Pure: reads only the
 * context and the book it is given.
 *
 * @module usecases/erp/treasury-screens
 */
import type { RequestContext } from '@/app-layer/types';
import { holdsErpKey, isErpPerson, mayReadPayrollPayments } from './policy';

/** Whether the reader may open payments and cash: `assertErpTreasury(ctx, 'view')` without its denial row. */
export function mayReadErpTreasury(ctx: RequestContext): boolean {
    return holdsErpKey(ctx, 'view') && ctx.appPermissions?.erp?.treasury_view === true;
}

export interface ErpTreasuryAffordances {
    /** Add a payee, an amount to pay, a limit, a payment batch, a cash box, a voucher or a count. */
    prepare: boolean;
    /** Name salary payees and amounts, and read who a salary batch pays. */
    payroll: boolean;
}

/** What the reader may start in a book. A person's acts only, in a book that is open. */
export function erpTreasuryAffordances(ctx: RequestContext, book: { status: string } | null): ErpTreasuryAffordances {
    return {
        prepare: book?.status === 'OPEN' && isErpPerson(ctx) && mayReadErpTreasury(ctx) && holdsErpKey(ctx, 'accounting_manage'),
        payroll: mayReadPayrollPayments(ctx),
    };
}
