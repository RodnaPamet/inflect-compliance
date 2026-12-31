/**
 * The per-tenant cap on CONCURRENT agentic runs — the pure half (#3484).
 *
 * ## Why this is a second axis and not a second spelling of the budget
 *
 * `agentMonthlyTokenBudget` bounds SPEND OVER A MONTH. Nothing bounded
 * SIMULTANEITY, so a tenant well inside its budget could start runs until the
 * BullMQ worker pool was the limit — and the pool is shared across tenants,
 * which makes one tenant's burst everybody else's queue depth. A monthly
 * budget cannot express that: ten runs at once and ten runs over ten hours
 * cost the same tokens.
 *
 * ## A workspace that set no number is held by the deployment's
 *
 * The column is NULL until an administrator sets it, and until launch gate H7
 * that meant no limit. Now `DEFAULT_CONCURRENT_RUNS` holds there (or what
 * `AGENT_DEFAULT_CONCURRENT_RUNS` says), and a workspace's own number wins,
 * also a higher one. The two count differently (`countedStatuses`).
 *
 * ## No database here, deliberately
 *
 * The same split `monthly-budget.ts` / `monthly-budget-policy.ts` carries, and
 * for the same reason: the decision is worth testing without a database. The
 * server half is `run-concurrency-policy.ts`.
 *
 * ## Zero is a value, not an absence
 *
 * A stored `null` means that nobody set a number, the state every tenant is
 * in until somebody does. A stored `0` means NO AGENTIC RUN MAY START,
 * which is a readable way to stop a tenant's agents without engaging a kill
 * switch. Collapsing the two with `cap || null` is the bug this file is written
 * to make impossible, and `normaliseCap` keeps them apart.
 */

/**
 * The statuses a run can still PROGRESS from.
 *
 * ONE definition, and it has two readers that must not disagree: this cap
 * counts them, and the replay tail (#3472) keeps an SSE connection open on
 * exactly the same question — can this run still produce steps? Two lists
 * would drift invisibly, and the drift would show up as a tenant refused for
 * a run nobody was watching progress, or a stream held open for a run that
 * had finished.
 *
 * The terminal statuses are deliberately absent: a cap that counted them would
 * refuse a tenant for work that was already over. As of #3869 they are
 * `COMPLETED`, `ABORTED`, `FAILED` and `EMPTY_CATALOGUE` — but do not read a
 * count off this comment, because that is exactly what rotted. It used to say
 * "those three plus these three are the WHOLE of `WorkflowRunStatus`", which a
 * single added value falsified.
 *
 * What holds instead is the SHAPE: this is an allowlist of the LIVE statuses,
 * so a status added to the enum and not taught here is excluded, and `a cap
 * that counted it` cannot happen. That is the safe direction, and it is not
 * universal — `a2a-synchronous-wait.ts` allowlisted the TERMINAL side until
 * #3869 and had the opposite failure, reporting a finished run as unsettled.
 * Two tests hold both directions: this list is a subset of the generated enum,
 * and its complement is exactly the terminal set, so a new value fails there
 * and gets classified on purpose. There is still no `PENDING` and no `HALTED`,
 * however much either sounds like one.
 */
export const LIVE_RUN_STATUSES = [
    'RUNNING',
    'AWAITING_APPROVAL',
    'PAUSED',
] as const;

export type LiveRunStatus = (typeof LIVE_RUN_STATUSES)[number];

const LIVE_SET: ReadonlySet<string> = new Set<string>(LIVE_RUN_STATUSES);

/** Can this run still produce steps? Fails CLOSED on an unknown status. */
export function isLiveRunStatus(status: string): boolean {
    return LIVE_SET.has(status);
}

/** What a workspace is held to, and whose number it is. */
export interface ConcurrencyLimit {
    cap: number;
    setBy: 'WORKSPACE' | 'DEPLOYMENT';
}

export interface ConcurrencyVerdict extends ConcurrencyLimit {
    allowed: boolean;
    /** How many of this tenant's runs count against it (`countedStatuses`). */
    inFlight: number;
    /** `cap - inFlight`, floored at 0. */
    headroom: number;
}

/** What holds a workspace, as the page that sets it says it. */
export interface ConcurrencyStanding {
    /** The workspace's own number; `null` while nobody set one, and `defaultCap` holds. */
    cap: number | null;
    /** What this deployment holds a workspace without a number to. */
    defaultCap: number;
    /** The runs that count against the one that holds (`countedStatuses`). */
    inFlight: number;
}

/**
 * Runs at once in a workspace whose administrator set no number. Two, because
 * the worker's places are shared by every workspace of the deployment
 * (`jobs/agent-run-places.ts`).
 */
export const DEFAULT_CONCURRENT_RUNS = 2;

/** The number that holds: the workspace's own, else the deployment's. */
export function limitInForce(stored: number | null | undefined, deploymentDefault: number): ConcurrencyLimit {
    const own = normaliseCap(stored);
    return own === null ? { cap: deploymentDefault, setBy: 'DEPLOYMENT' } : { cap: own, setBy: 'WORKSPACE' };
}

/**
 * Which runs count against the limit. A number that an administrator set counts
 * every run that can still progress, as it always has. The deployment's counts
 * only those at work: a run that waits for a person may wait for weeks, holds no
 * worker and spends nothing, and two forgotten approvals must not stop every
 * agent of a workspace that never chose a limit.
 */
export function countedStatuses(limit: ConcurrencyLimit): readonly LiveRunStatus[] {
    return limit.setBy === 'WORKSPACE' ? LIVE_RUN_STATUSES : ['RUNNING'];
}

/**
 * Whether the limit is about this run at all. An administrator's number is about
 * every run. The deployment's is there for the worker's places and for what models
 * cost, and a run that asks no model (`isReasoningEngine`) takes neither for long:
 * the packs of an access review are such runs, one after another, and a refusal of
 * one in the middle would throw away what the others prepared.
 */
export function limitHolds(limit: ConcurrencyLimit, asksAModel: boolean): boolean {
    return limit.setBy === 'WORKSPACE' || asksAModel;
}

/**
 * A stored cap, made safe to compare against.
 *
 * A negative value is refused by a CHECK constraint at the database, so this
 * should never see one. It floors rather than throwing anyway, in the SAFE
 * direction: a cap of -1 read as 0 refuses runs loudly, where reading it as
 * "unlimited" would turn a typo into a bypass. The same argument the budget
 * column's migration makes about its own constraint.
 */
export function normaliseCap(cap: number | null | undefined): number | null {
    if (cap === null || cap === undefined) return null;
    if (!Number.isFinite(cap)) return null;
    return Math.max(0, Math.floor(cap));
}

/**
 * The largest cap that may be stored.
 *
 * A sanity rail rather than a policy: a cap of ten thousand is
 * indistinguishable from no cap at all, and a typo that large is worth
 * refusing at the door. Here, in the pure half, so the register's form refuses
 * the same number with the same limit before it sends it (#4471) — the route
 * used to hold it as a bare `max(1000)` whose refusal reached the operator as
 * "Invalid request payload", and nothing on the page said what the limit was.
 */
export const MAX_CONCURRENCY_CAP = 1000;

/**
 * Whether a cap may be stored: `null` (the deployment's holds), or a whole number from 0 to
 * `MAX_CONCURRENCY_CAP`. A fractional cap is refused rather than floored: an
 * operator who typed 2.5 should be told, not rounded.
 */
export function isSettableConcurrencyCap(cap: number | null): boolean {
    if (cap === null) return true;
    return Number.isInteger(cap) && cap >= 0 && cap <= MAX_CONCURRENCY_CAP;
}

/** What the setter refuses with: the rule, stated with its limit. */
export const CONCURRENCY_CAP_SETTING_MESSAGE =
    `The number of agent runs at once must be a whole number from 0 to ${MAX_CONCURRENCY_CAP}, ` +
    `or empty for the default of this installation.`;

/**
 * Does the limit admit ONE MORE run?
 *
 * `inFlight` is the count of runs that count against it (`countedStatuses`),
 * deliberately not "runs started", because a cap that counted terminal runs
 * would refuse a tenant for work that finished. Strictly `<`: a tenant with a
 * cap of 3 and 3 runs in flight is AT the cap, and admitting a fourth is what
 * the cap exists to prevent.
 */
export function evaluateConcurrency(limit: ConcurrencyLimit, counted: number): ConcurrencyVerdict {
    const inFlight = Math.max(0, Math.floor(counted));
    return { ...limit, allowed: inFlight < limit.cap, inFlight, headroom: Math.max(0, limit.cap - inFlight) };
}

/**
 * The refusal's code, beside its sentence: a caller that acts on it (a module
 * waiting for a free place, `usecases/module-agent-runs.ts`) must not parse
 * prose. A cap of 0 is its own code, because waiting does not end it.
 */
export function concurrencyRefusalReason(verdict: ConcurrencyVerdict): 'AGENT_RUNS_CAPPED_AT_ZERO' | 'AGENT_RUN_CAP_REACHED' {
    return verdict.cap === 0 ? 'AGENT_RUNS_CAPPED_AT_ZERO' : 'AGENT_RUN_CAP_REACHED';
}
