/**
 * What the ERP bank work screens may offer (Inflect Business P20.3), decided
 * here on the server the way the matching usecases decide it, so a page never
 * shows a button the API would refuse. A match is proposed by a person with
 * bank access who keeps the books: an API key, an agent or a job is offered
 * nothing. Deciding a match is on the match itself (`can`), because it
 * depends on who proposed it. Pure: reads only the context.
 *
 * @module usecases/erp/bank-match-screens
 */
import type { RequestContext } from '@/app-layer/types';
import { holdsErpKey, isErpPerson } from './policy';

/** Whether the reader may open the bank's transactions and matches. */
export function mayReadErpBank(ctx: RequestContext): boolean {
    return holdsErpKey(ctx, 'view') && ctx.appPermissions?.erp?.bank_view === true;
}

/** Whether the reader may propose what a bank transaction paid. */
export function mayProposeErpBankMatch(ctx: RequestContext): boolean {
    return mayReadErpBank(ctx) && isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage');
}

/** Whether the reader may say one transaction repeats another, or take that back. */
export function mayCorrectErpBankTransaction(ctx: RequestContext): boolean {
    return mayReadErpBank(ctx) && isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_approve');
}
