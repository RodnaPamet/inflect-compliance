/**
 * The monthly token budgets beside the workspace's own (Islestone module 6.3f):
 * one per registered agent, whoever starts its runs, and one per GROUP of a
 * module's records, handed over with the module's request. Pure; the reads, the
 * lock and the refusals are in `./run-budgets-policy.ts`.
 *
 * ## The run's own row is the reservation
 *
 * A budget is worth its number only if two starts at once cannot both take what
 * is left for one of them, which the workspace's check at the door does not
 * promise (`assertWithinMonthlyBudget` says by how much it may be passed). These
 * two are asked in the transaction that creates the run, under a lock of the
 * agent's or the group's, over the runs there are: a run that ended counts what
 * it used, one that is still live the most it may use (`WorkflowRun.tokenCap`).
 * So there is no counter to keep, and what a run did not use is free the moment
 * it ends, however it ended.
 *
 * ## What counts, run by run
 *
 *   - It counts wholly in the month (UTC) it STARTED in, as for the workspace.
 *     A new month starts with nothing used, also while an old run still works.
 *   - RUNNING, AWAITING_APPROVAL and PAUSED are live (`LIVE_RUN_STATUSES`). A
 *     run that waits for an approval may go on, so it holds what it may still
 *     use until it is decided, stopped or lapsed, which may take days.
 *   - One the reaper closed counts what it had recorded. What a dead worker
 *     spent and never wrote down counts nowhere, as for the workspace.
 *   - A sub-agent's tokens are its run's own.
 *   - A run may pass its cap by the one model call at work when it reached it:
 *     a call is charged when it returns. That is the most a month can end above
 *     a budget, per run, and the next start sees it.
 */
import { ENGINE_CAPS } from './workflow-types';

/** What a month's runs come to: spent by all of them, and what the live ones may still spend. */
export interface BudgetUse {
    used: number;
    held: number;
}

/** What a live run without a recorded cap counts at: one an older release started. */
export const UNRECORDED_RUN_TOKEN_CAP: number = ENGINE_CAPS.MAX_TOKENS;

/**
 * May the run that `use` ALREADY counts, at the most it may use, go on? Landing
 * exactly on the budget is inside it, as for the workspace's.
 */
export function fitsMonthlyBudget(budgetTokens: number, use: BudgetUse): boolean {
    return use.used + use.held <= budgetTokens;
}
