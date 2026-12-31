/**
 * An agent session whose agent runs here (Islestone module 6.3c): its runs, one
 * at a time. The engine is the Platform's; the module asks it for a run and
 * hears how the run ended through one seam (`usecases/module-agent-runs.ts`),
 * keeps the id it gave its request, and nothing of the engine's.
 *
 *   - Handing the item over asks for the first run and a person's message for
 *     the next. A run is asked for in the transaction that writes what it
 *     answers (`askDelegateRun`) and started after that commit
 *     (`startDelegateRun`), since the engine admits it in transactions of its
 *     own. A process that dies between the two loses nothing: the job starts it
 *     with the same id, which the Platform takes once.
 *   - Every run works under whoever handed the item over, read again at each
 *     start, whoever wrote the message.
 *   - What a person writes while a run works is kept, and starts the next one
 *     when it ends.
 *   - A run's text is a question, which waits for a person, or the result, which
 *     finishes the session (`src/lib/pm/delegate/run-text.ts`). It is an agent's
 *     word, untrusted: plain text, cut to an entry's length, and withheld when it
 *     carries a secret, since everybody who sees the item reads it. In no audit
 *     entry, notification or log, and of an error the log keeps its code: the
 *     message of one the engine or the database threw is not ours to vouch for.
 *   - An ended session keeps its run's request until the run has been told to
 *     stop (`stopEndedRuns`): at once where a person ended it, by the job where
 *     the item or a member's removal did.
 */
import { randomUUID } from 'crypto';

import { scanEgress } from '@/app-layer/ai/guard/egress-scanner';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { DelegateRepository, type DelegateEnding, type DelegateSessionRow } from '@/app-layer/repositories/pm/DelegateRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import { readModuleAgentRuns, startModuleAgentRun, stopModuleAgentRuns } from '@/app-layer/usecases/module-agent-runs';
import type { PrismaTx } from '@/lib/db-context';
import { failureCode } from '@/lib/errors/failure-code';
import type { ModuleRunGroup, ModuleRunOutcome, ModuleRunResult } from '@/lib/modules/agent-run-types';
import { logger } from '@/lib/observability/logger';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { composeRunText, cutText, readRunAnswer } from '@/lib/pm/delegate/run-text';
import { DELEGATE_LIMITS, DELEGATE_SILENCE } from '@/lib/pm/delegate/types';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { tellOfAiUse } from './ai-use';
import { ringDelegateHeld, ringDelegateQuestion } from './bells';
import { followAgentEnd, starterContext } from './delegate-shared';
import { keyOf } from './work-item-shared';


/** How a run that brought no text to show ends its session. */
const RUN_ENDS: Readonly<Record<Exclude<ModuleRunOutcome, 'ANSWERED'>, DelegateEnding>> = {
    WITHHELD: { status: 'ERROR', endReason: 'ANSWER_WITHHELD' },
    NO_ANSWER: { status: 'ERROR', endReason: 'AGENT_FAILED' },
    STOPPED: { status: 'ERROR', endReason: 'RUN_STOPPED' },
    FAILED: { status: 'ERROR', endReason: 'RUN_FAILED' },
};

/** A run asked for and not started yet: the session, and the id of the request. */
export interface AskedRun {
    sessionId: string;
    requestId: string;
}

/**
 * Ask for the session's next run, given its entries up to `givenSeq`, in the
 * caller's transaction. The caller starts it after the commit. Null while a run
 * is under way: what was just written waits for the next one.
 */
export async function askDelegateRun(db: PrismaTx, ctx: RequestContext, session: DelegateSessionRow, givenSeq: number): Promise<AskedRun | null> {
    const requestId = randomUUID();
    return (await DelegateRepository.askRun(db, ctx, session, { requestId, givenSeq })) ? { sessionId: session.id, requestId } : null;
}

/**
 * The text of a run, and the project it is charged to: the one its item is in
 * now, with that project's budget. Null when whoever handed the item over no
 * longer sees it.
 */
async function whatToRun(db: PrismaTx, starter: RequestContext, session: DelegateSessionRow): Promise<{ text: string; group: ModuleRunGroup } | null> {
    const item = await WorkItemRepository.findVisible(db, starter, await visibleProjects(starter, db), session.workItemId);
    if (!item) return null;
    const { message, entries } = await DelegateRepository.writtenForRun(db, starter, session, DELEGATE_LIMITS.entriesShown);
    const text = composeRunText({
        itemKey: keyOf(item),
        message: message?.entryText ?? null,
        earlier: entries.filter((e) => e.id !== message?.id).map((e) => ({ kind: e.kind, text: e.entryText })),
        more: session.runGivenSeq > entries.length,
    });
    return { text, group: { id: item.projectId, monthlyTokenBudget: item.project.agentMonthlyTokenBudget } };
}

/**
 * What became of a start: at work; waiting for a place; the session ended with
 * why; unknown, after an error, so the job asks again; or no longer asked for.
 */
export type RunStartOutcome = 'STARTED' | 'BUSY' | 'ENDED' | 'UNKNOWN' | 'GONE';

async function start(ctx: RequestContext, { sessionId, requestId }: AskedRun): Promise<RunStartOutcome> {
    const session = await runInPmContext(ctx, (db) => DelegateRepository.takeRun(db, ctx, sessionId, requestId));
    if (!session) return 'GONE';
    const endWith = (ending: DelegateEnding): Promise<RunStartOutcome> =>
        runInPmContext(ctx, async (db) => {
            if (!(await DelegateRepository.end(db, ctx, session, ending, new Date(), { runRequestId: requestId }))) return 'GONE';
            await followAgentEnd(db, ctx, session, ending);
            return 'ENDED';
        });

    const starter = await starterContext(ctx.tenantId, session.startedByUserId);
    const run = starter && (await runInPmReadContext(ctx, (db) => whatToRun(db, starter, session)));
    if (run === null) {
        const outcome = await endWith({ status: 'ERROR', endReason: 'STARTER_NOT_AUTHORISED' });
        await stopEndedRuns(ctx, sessionId);
        return outcome;
    }

    const answer = await startModuleAgentRun(ctx, { id: requestId, module: 'PM', subjectId: session.id, agentId: session.agentId, asUserId: session.startedByUserId, ...run });
    if (answer.started) {
        if (await runInPmContext(ctx, (db) => DelegateRepository.runStarted(db, ctx, session, requestId, new Date()))) return 'STARTED';
        // The session ended while its run was starting. One whose run is over already loses nothing by it.
        await stopModuleAgentRuns(ctx, [requestId]);
        return 'GONE';
    }
    if (answer.refusal === 'BUSY') {
        await runInPmContext(ctx, (db) => DelegateRepository.runBusy(db, ctx, session, requestId));
        return 'BUSY';
    }
    return endWith({ status: 'ERROR', endReason: 'NOT_STARTED', startRefusal: answer.refusal });
}

/**
 * Start a run that was asked for, or end its session with why not. After the
 * commit that asked, never inside a transaction. It never throws: the ask is
 * kept, and the job starts what an error left.
 */
export async function startDelegateRun(ctx: RequestContext, asked: AskedRun): Promise<RunStartOutcome> {
    try {
        return await start(ctx, asked);
    } catch (err) {
        const error = failureCode(err);
        logger.error('a work item’s agent run could not be started; the job asks again', { component: 'pm-delegate-runs', delegateSessionId: asked.sessionId, runRequestId: asked.requestId, error });
        return 'UNKNOWN';
    }
}

/** Runs of ended sessions one call stops; the job's next turn stops more. */
const RUNS_TO_STOP = 200;

/**
 * Stop the runs of ended sessions, or of the one named, in the name of whoever
 * asks. It never throws: a session keeps its run's request until this has gone
 * through, so the job tries again.
 */
export async function stopEndedRuns(ctx: RequestContext, sessionId?: string): Promise<void> {
    try {
        const runs = await runInPmReadContext(ctx, (db) => DelegateRepository.runsToStop(db, ctx, { sessionId, take: RUNS_TO_STOP }));
        if (runs.length === 0) return;
        await stopModuleAgentRuns(ctx, runs.map((r) => r.runRequestId));
        await runInPmContext(ctx, (db) => DelegateRepository.letGoOfRuns(db, ctx, runs));
    } catch (err) {
        const error = failureCode(err);
        logger.error('the runs of ended agent sessions could not be stopped; the job tries again', { component: 'pm-delegate-runs', delegateSessionId: sessionId ?? null, error });
    }
}

/**
 * End a session whose run is over and whose result never came: the Platform
 * tells it within minutes, tries for about a day, and tells nothing while the
 * workspace is without the module. Nothing else would end such a session. One
 * whose run was seen at work since is left to its result, and so is one whose
 * result the Platform still means to bring (`untold`): it waited while the
 * module could only be read (8.1b).
 */
async function endUntold(ctx: RequestContext, session: DelegateSessionRow, requestId: string, now: Date): Promise<boolean> {
    if ((session.lastSignAt ?? session.createdAt).getTime() > now.getTime() - DELEGATE_SILENCE.untoldMinutes * 60_000) return false;
    return runInPmContext(ctx, async (db) => {
        if (!(await DelegateRepository.end(db, ctx, session, RUN_ENDS.FAILED, now, { runRequestId: requestId }))) return false;
        await followAgentEnd(db, ctx, session, RUN_ENDS.FAILED);
        return true;
    });
}

/**
 * The job's part for live sessions (`sweepDelegateSessions`): start the runs
 * that waited for a place, and those whose request the Platform never got. It
 * stops asking once the house is full. A run at work is its session's sign of
 * life. Answers how many sessions ended by it.
 */
export async function tendDelegateRuns(ctx: RequestContext, sessions: readonly DelegateSessionRow[], now: Date): Promise<number> {
    const waiting = sessions.flatMap((session) => (session.runRequestId ? [{ session, requestId: session.runRequestId }] : []));
    if (waiting.length === 0) return 0;
    const known = await runInPmReadContext(ctx, (db) => readModuleAgentRuns(db, ctx, waiting.map((w) => w.requestId)));
    let ended = 0;
    let full = false;
    for (const { session, requestId } of waiting) {
        const run = known.get(requestId);
        if (run?.state === 'ENDED') {
            if (!run.untold && (await endUntold(ctx, session, requestId, now))) ended += 1;
            continue;
        }
        if (run) {
            // Also where the process that started it died before it said so: the session is picked up now.
            if (run.state !== 'STARTING') {
                await runInPmContext(ctx, async (db) => {
                    const works = await DelegateRepository.runStarted(db, ctx, session, requestId, now);
                    // Stopped by the content guard since the job last looked, which is when it last signed the session: told once.
                    const news = run.heldAt !== undefined && run.heldAt > (session.lastSignAt ?? session.createdAt);
                    if (works && news) ringDelegateHeld(db, ctx, session, requestId);
                });
            }
            continue;
        }
        if (full) continue;
        const outcome = await startDelegateRun(ctx, { sessionId: session.id, requestId });
        full = outcome === 'BUSY';
        if (outcome === 'ENDED') ended += 1;
    }
    return ended;
}

/** Said of a proposal whose agent gave no reason, or one that may not be shown. */
const PROPOSED = 'Proposed a change that waits for a person’s approval.';
/** The same of one that was made with nobody deciding (6.3e). */
const MADE = 'Made a change by itself, without an approval.';

const carriesSecret = (text: string) => scanEgress(text).verdict !== 'clean';

/** What an action's entry says: the agent's own reason, unless it gave none or one that carries a secret. */
function reasonOf({ rationale, automatic }: ModuleRunResult['proposals'][number]): string {
    const clean = sanitizePlainText(rationale).trim();
    return clean === '' || carriesSecret(clean) ? (automatic ? MADE : PROPOSED) : cutText(clean, DELEGATE_LIMITS.entryText);
}

/** What a run's end comes to: words to keep, or the session's end. */
function answerOf(result: ModuleRunResult): { kind: 'QUESTION' | 'RESPONSE'; text: string } | DelegateEnding {
    if (result.outcome !== 'ANSWERED') return RUN_ENDS[result.outcome];
    const clean = sanitizePlainText(result.text).trim();
    const { kind, text } = readRunAnswer(clean);
    if (text === '') return RUN_ENDS.NO_ANSWER;
    // The whole of it, before it is cut: half a secret is no better.
    if (carriesSecret(clean)) return RUN_ENDS.WITHHELD;
    return { kind, text: cutText(text, DELEGATE_LIMITS.entryText) };
}

/** Keep what the run proposed and said, and move its session on. Answers the next run when one is asked for. */
async function followRun(db: PrismaTx, ctx: RequestContext, session: DelegateSessionRow, result: ModuleRunResult): Promise<AskedRun | null> {
    const now = new Date();
    // A run may end before the process that started it has said that it began. One that never did picks nothing up.
    if (result.outcome !== 'FAILED') await DelegateRepository.sign(db, ctx, session, now);
    const actions = result.proposals.slice(0, Math.max(0, DELEGATE_LIMITS.entries - session.lastSeq)).map((p) => ({ text: reasonOf(p), proposalId: p.id }));
    await DelegateRepository.addActions(db, ctx, session, actions);

    const endWith = async (ending: DelegateEnding) => {
        if (await DelegateRepository.end(db, ctx, session, ending, now)) await followAgentEnd(db, ctx, session, ending);
        return null;
    };
    const answer = answerOf(result);
    if ('endReason' in answer) return endWith(answer);

    const goesOn = await DelegateRepository.personWroteSince(db, ctx, session);
    // A session that holds as many entries as it may takes no answer, so what it asks last is its result.
    const asks = answer.kind === 'QUESTION' && session.lastSeq + actions.length < DELEGATE_LIMITS.entries;
    const entry = await DelegateRepository.addEntry(db, ctx, session, { kind: asks ? 'QUESTION' : 'RESPONSE', text: answer.text }, asks && !goesOn ? 'AWAITING_INPUT' : undefined);
    if (!entry) return null;
    if (goesOn) return askDelegateRun(db, ctx, session, entry.seq);
    if (!asks) return endWith({ status: 'COMPLETE', endReason: 'FINISHED' });
    ringDelegateQuestion(db, ctx, session, entry.seq);
    return null;
}

/**
 * What follows the end of a session's run (the module's end of the seam,
 * `src/lib/modules/pm/agent-runs.ts`), in the workspace's own context. A result
 * is acted on once: by the live session that still waits on it, which stops
 * waiting in the same transaction. One that comes again, or late, changes
 * nothing but that an ended session keeps its run's request no longer. What the run
 * used is known now, so those who look after the module are told of a month that is
 * nearly used up (8.1c).
 */
export async function settleDelegateRun(ctx: RequestContext, result: ModuleRunResult): Promise<void> {
    const next = await runInPmContext(ctx, async (db) => {
        await DelegateRepository.holdItem(db, ctx, result.subjectId);
        const session = await DelegateRepository.runEnded(db, ctx, result.subjectId, result.id);
        if (session) return followRun(db, ctx, session, result);
        await DelegateRepository.letGoOfRuns(db, ctx, [{ id: result.subjectId, runRequestId: result.id }]);
        return null;
    });
    if (next) await startDelegateRun(ctx, next);
    await tellOfAiUse(ctx);
}
