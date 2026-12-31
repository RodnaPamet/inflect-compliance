/**
 * An agent's run that a module asked for (Islestone module 6.3c; U25).
 *
 * The engine, its runs and its tables are the Platform's: a module touches none
 * of them. It asks for a run about a record of its own through one use case
 * (`src/app-layer/usecases/module-agent-runs.ts`) and hears how the run ended
 * through the handler it registers in `./agent-runs.ts`. The Platform keeps,
 * per request, which record the run is about (`ModuleAgentRun`); the module
 * keeps the request's id and nothing of the engine's.
 *
 * Client-safe and pure: types and closed lists.
 */
import type { RequestContext } from '@/app-layer/types';

/** Characters of the text a run is started with: the engine's own bound for a person's words. */
export const MODULE_RUN_TEXT_MAX = 4000;

/** How many days a closed request is kept: what a module may still ask about, and what an operator reads after an incident. */
export const MODULE_AGENT_RUN_RETENTION_DAYS = 90;

/**
 * Why a run did not start, in words a module can put on a page. The engine's
 * own codes are many and change with it; the use case maps them here.
 *
 *   - NOT_ALLOWED: the person whose authority it would run under left, or may not start agent runs.
 *   - NOT_RUNNABLE: the agent is stopped or not active, or no approved version of it may be started this way,
 *     or the workspace keeps its AI inside the deployment (no engine that runs an agent does), or paused the
 *     skill the agent works by (`src/lib/agentic/module-skill-brake.ts`).
 *   - TEXT_REFUSED: the workspace's guard held the text back.
 *   - BUDGET: the workspace's agent budget for the month is used up.
 *   - AGENT_BUDGET: the agent's own monthly budget has no room for another run.
 *   - GROUP_BUDGET: the budget the module handed over with the request has none.
 *   - MODULE_ALLOWANCE: what the module's plan includes for the month is used up, over all the organization's
 *     workspaces (8.1c). Nobody has such an amount yet, so nothing answers this yet.
 *   - BUSY: as many runs as the workspace allows are at work, or those still open may use what is left of
 *     its budget for the month. The one refusal that passes by itself.
 *   - OTHER: anything else, named in the log.
 */
export const MODULE_RUN_REFUSALS = ['NOT_ALLOWED', 'NOT_RUNNABLE', 'TEXT_REFUSED', 'BUDGET', 'AGENT_BUDGET', 'GROUP_BUDGET', 'MODULE_ALLOWANCE', 'BUSY', 'OTHER'] as const;
export type ModuleRunRefusal = (typeof MODULE_RUN_REFUSALS)[number];

/** What a module asks for. */
export interface ModuleRunRequest {
    /** The module's own id for this request (a cuid it stored first). Asked twice, it is one run. */
    id: string;
    module: 'CRM' | 'ERP' | 'PM';
    /** The module's record the run is about; it means nothing to the Platform. One open run per record. */
    subjectId: string;
    agentId: string;
    /** The person whose authority the run works under, read again now. */
    asUserId: string;
    /** What the agent is asked, at most {@link MODULE_RUN_TEXT_MAX} characters. */
    text: string;
    /** What the run is charged to besides its agent; absent, to nothing. */
    group?: ModuleRunGroup;
}

/**
 * A group of the module's records with a monthly token budget of its own. The
 * Platform knows the id and the number and not what the group is: it adds up
 * the runs it was given for this id and refuses the one there is no room for. A
 * run stays charged to the group it was started for, whatever becomes of the
 * record. The id is handed over without a budget too, so that one set later
 * counts the whole month.
 */
export interface ModuleRunGroup {
    id: string;
    /** Tokens per calendar month (UTC); `null` is no budget, 0 is no runs. */
    monthlyTokenBudget: number | null;
}

/** What a month's runs come to: spent, and what the ones still open may spend on top. */
export interface ModuleRunUse {
    used: number;
    held: number;
}

export type ModuleRunStart =
    | { started: true; runId: string }
    /** `noPlace` stands only beside BUSY, where no other run of the workspace could start now either. */
    | { started: false; refusal: ModuleRunRefusal; noPlace?: true };

/** Where a request's run stands. */
export type ModuleRunState =
    | 'STARTING'
    | 'WORKING'
    | 'WAITING_FOR_APPROVAL'
    /** The content guard stopped it and somebody has to look at it: no step waits for a yes. */
    | 'HELD_BY_GUARD'
    | 'PAUSED'
    | 'ENDED';

export interface ModuleRunStanding {
    runId: string | null;
    state: ModuleRunState;
    /** An ENDED run whose result the Platform still means to bring: it tries, or it waits while the module may only be read. */
    untold?: true;
    /** Of a HELD_BY_GUARD run: when it last changed, which is when the guard stopped it. */
    heldAt?: Date;
}

/**
 * How a run ended.
 *
 *   - ANSWERED: with a text.
 *   - WITHHELD: the content guard stopped it, or held back the text it ended with; `text` is null.
 *   - NO_ANSWER: it completed and said nothing.
 *   - STOPPED: a person stopped it on the runs page, or the engine's switch did.
 *   - FAILED: anything else, a run that never came to start included.
 */
export const MODULE_RUN_OUTCOMES = ['ANSWERED', 'WITHHELD', 'NO_ANSWER', 'STOPPED', 'FAILED'] as const;
export type ModuleRunOutcome = (typeof MODULE_RUN_OUTCOMES)[number];

export interface ModuleRunResult {
    id: string;
    subjectId: string;
    agentId: string;
    asUserId: string;
    runId: string | null;
    outcome: ModuleRunOutcome;
    /** The run's answer, for ANSWERED alone. An agent's words: untrusted. */
    text: string | null;
    /**
     * What the run asked for, in order, with the agent's own reason for each: a
     * person decides it, or, where `automatic`, it was made with nobody deciding.
     */
    proposals: readonly { id: string; rationale: string | null; automatic: boolean }[];
}

/**
 * A module's end of the seam. Called by a job, in a context of the workspace's
 * own (no person), outside any transaction, at least once: a call that threw is
 * made again, so the module acts on a result by its `id` once.
 */
export interface ModuleAgentRunHandler {
    settled(ctx: RequestContext, result: ModuleRunResult): Promise<void>;
}
