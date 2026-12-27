/**
 * HOW MUCH AI A MONTH A MODULE'S SEATS INCLUDE, in tokens (Islestone module
 * 8.1c; owner decision 853 (c)), and today: no limit, for every module, on
 * every server.
 *
 * This is the one place that says it. The decision is that a seat includes a
 * monthly amount of AI, that people are told near it, and that new AI work
 * waits for the next month past it. The amount itself is the owner's open
 * question, so no module has a number here, and `tests/unit/billing/
 * module-ai-allowance.test.ts` holds that. While there is none nothing is
 * counted at a door either: `usecases/module-ai-use.ts` asks `isAiMeasured`
 * before it reads a row, so the way a run starts today has not one query more.
 *
 * A number written here is not enough for a limit. It holds an organization that
 * buys the module by the seat on the hosted service, and nobody else:
 *
 *   - a server its operator runs himself pays its own model, so there is no limit;
 *   - an organization whose seats nobody counts (the module is not sold, it held
 *     the module before the sale, its plan or its trial names no number of them)
 *     has no amount to run out of.
 *
 * It is not a budget. A workspace, an agent and a project may each have one, which
 * the customer's own people set and which holds a run at its worst case before it
 * starts (`lib/agentic/monthly-budget.ts`, `run-budgets.ts`). This is what the plan
 * includes, compared with what WAS used, so a month may end a little above it: by
 * the runs that were at work when it was reached, which are never cut.
 *
 * Pure and client-safe.
 */
import type { GrantedModuleId } from '@/lib/modules/gate';
import type { BillingMode } from './billing-mode';

/** Tokens a month for each seat, `null` for no limit. Not a price, and nothing here is one. */
export const AI_TOKENS_A_SEAT: Readonly<Record<GrantedModuleId, number | null>> = { CRM: null, ERP: null, PM: null };

/** The share of the month's amount at which the people who look after the module are told. */
const NEAR_SHARE = 0.8;

/** Whether any organization on this server could reach a limit, before anything is read. */
export function isAiMeasured(moduleId: GrantedModuleId, mode: BillingMode): boolean {
    return mode === 'SAAS' && AI_TOKENS_A_SEAT[moduleId] !== null;
}

/** What an organization with this many seats may use in a month, or `null` for no limit. `seats` null: nobody counts them. */
export function monthlyAiAllowance(moduleId: GrantedModuleId, seats: number | null, mode: BillingMode): number | null {
    const each = AI_TOKENS_A_SEAT[moduleId];
    return mode === 'SELFHOSTED' || each === null || seats === null ? null : each * seats;
}

/** Where a month stands: below the share, from it on, or at the amount and past it. */
export type AiStanding = 'FREE' | 'NEAR' | 'USED_UP';

export function aiStandingOf(used: number, allowance: number): AiStanding {
    if (used >= allowance) return 'USED_UP';
    return used >= allowance * NEAR_SHARE ? 'NEAR' : 'FREE';
}
