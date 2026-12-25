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

/**
 * Why a run did not start, in words a module can put on a page. The engine's
 * own codes are many and change with it; the use case maps them here.
 *
 *   - NOT_ALLOWED: the person whose authority it would run under left, or may not start agent runs.
 *   - NOT_RUNNABLE: the agent is stopped or not active, or no approved version of it may be started this way.
 *   - TEXT_REFUSED: the workspace's guard held the text back.
 *   - BUDGET: the workspace's agent budget for the month is used up.
 *   - BUSY: as many runs as the workspace allows are at work. The one refusal that passes by itself.
 *   - OTHER: anything else, named in the log.
 */
export const MODULE_RUN_REFUSALS = ['NOT_ALLOWED', 'NOT_RUNNABLE', 'TEXT_REFUSED', 'BUDGET', 'BUSY', 'OTHER'] as const;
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
}

export type ModuleRunStart = { started: true; runId: string } | { started: false; refusal: ModuleRunRefusal };

/** Where a request's run stands. */
export type ModuleRunState = 'STARTING' | 'WORKING' | 'WAITING_FOR_APPROVAL' | 'PAUSED' | 'ENDED';

export interface ModuleRunStanding {
    runId: string | null;
    state: ModuleRunState;
}

/**
 * How a run ended.
 *
 *   - ANSWERED: with a text.
 *   - WITHHELD: with a text the egress guard held back; `text` is null.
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
