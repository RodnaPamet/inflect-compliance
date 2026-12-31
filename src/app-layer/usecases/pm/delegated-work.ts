/**
 * A work item's delegate, from the agent's side (Islestone module 6.3a;
 * Islestone's ADR 0003, sections 4 to 7): what it was handed, one session with
 * the item, and what it reports. Its tools are the module's agent tools
 * (`src/lib/modules/pm/agent-tools.ts`); a person's side is `./delegate.ts`.
 *
 *   - Only an agent calls these, and it reaches its own sessions alone. It sees
 *     the item as its key does (`visibleProjects`), so a session on an item its
 *     key may not see is counted and never shown.
 *   - A session whose agent runs here (6.3c) is not a key's: these tools neither
 *     list it nor take it. Its runs are `./delegate-runs.ts`.
 *   - Its own record is all it writes: the entries of its session, and with them
 *     the session's state. Everything else an agent wants is a proposal
 *     (`./agent-proposals.ts`), so no key that writes is needed or asked.
 *   - Whoever handed the item over is read again when the agent picks it up: a
 *     person who left, or may no longer hand work to agents, ends the session.
 *   - While the module may only be read (8.1b), an agent reads what it holds and
 *     its reports are refused. Its session goes on when the plan is paid again,
 *     unless the agent has fallen silent by then.
 *   - What it writes is untrusted: plain text, capped, refused when it carries a
 *     secret (everybody who sees the item reads it), encrypted, and never in an
 *     audit entry, a notification or a log.
 *
 * `sweepDelegateSessions` is the job's part, for both kinds: it ends what an
 * agent let fall silent and what a stopped agent still holds, starts the runs
 * that waited and stops those whose session has ended.
 */
import { scanEgress } from '@/app-layer/ai/guard/egress-scanner';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanReadWorkItems } from '@/app-layer/policies/pm/work-item';
import { DelegateRepository, type DelegateEnding, type DelegateSessionRow } from '@/app-layer/repositories/pm/DelegateRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import { isProposalOfAgent, readModuleAgents } from '@/app-layer/usecases/module-agents';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { DELEGATE_LIMITS, DELEGATE_SILENCE, isLiveDelegateStatus, type AgentEntryKind } from '@/lib/pm/delegate/types';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { getAgentWorkItem } from './agent-reads';
import { ringDelegateQuestion } from './bells';
import { stopEndedRuns, tendDelegateRuns } from './delegate-runs';
import { followAgentEnd, starterContext } from './delegate-shared';
import { assertPmTakesWrites, mayOnlyReadPm } from './policy';
import { dateOnly, keyOf, loadVisibleItem } from './work-item-shared';

const MINUTE = 60_000;

/** The agent acting, or a refusal: a person's session and an integration's key hold no session. */
function actingAgent(ctx: RequestContext): string {
    if (!ctx.agentId) throw forbidden('Only a registered agent has agent sessions.', { reason: 'AGENT_ONLY' });
    return ctx.agentId;
}

const unknownSession = () => notFound('Agent session not found');

/** Said to an agent whose session is over, with why, so that it stops. */
const endedSession = (s: Pick<DelegateSessionRow, 'status' | 'endReason'>) =>
    new ConflictError('This agent session has ended. Stop working on it.', { reason: 'DELEGATE_SESSION_ENDED', status: s.status, endReason: s.endReason });

/** What the agent holds now, the longest held first. */
export async function listDelegatedWork(ctx: RequestContext) {
    const agentId = actingAgent(ctx);
    await assertCanReadWorkItems(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const sessions = await DelegateRepository.liveOfAgent(db, ctx, agentId, DELEGATE_LIMITS.heldShown);
        const items = new Map((await WorkItemRepository.findVisibleByIds(db, ctx, await visibleProjects(ctx, db), sessions.map((s) => s.workItemId))).map((i) => [i.id, i]));
        const shown = sessions.filter((s) => items.has(s.workItemId));
        return {
            items: shown.map((s) => {
                const item = items.get(s.workItemId)!;
                return {
                    sessionId: s.id,
                    status: s.status,
                    handedOverAt: s.createdAt,
                    workItem: { id: item.id, key: keyOf(item), title: item.title, dueDate: dateOnly(item.dueDate) },
                };
            }),
            /** Sessions on items this key may not see: their owner limits the key, or takes the agent off. */
            hidden: sessions.length - shown.length,
        };
    });
}

/**
 * One session, with the item and every entry shown: what was asked, what was
 * answered. Reading it picks the work up, and is a sign of life, so an agent
 * that waits for an answer reads it again. An ended session is answered as
 * ended, with why, and nothing of the item. While the module may only be read
 * (8.1b) it is read and nothing else: not picked up, and not ended either, since
 * nobody may hand work over then.
 */
export async function getDelegatedWork(ctx: RequestContext, sessionId: string) {
    const agentId = actingAgent(ctx);
    await assertCanReadWorkItems(ctx);
    const seen = await runInPmReadContext(ctx, async (db) => {
        const session = await DelegateRepository.ofAgent(db, ctx, agentId, sessionId);
        if (!session) throw unknownSession();
        // An ended session is told even when its item is gone: that is how the agent learns to stop.
        if (isLiveDelegateStatus(session.status)) await loadVisibleItem(db, ctx, await visibleProjects(ctx, db), session.workItemId);
        return session;
    });
    const over = (s: Pick<DelegateSessionRow, 'id' | 'status' | 'endReason' | 'endedAt'>) => ({ sessionId: s.id, status: s.status, endReason: s.endReason, endedAt: s.endedAt });
    if (!isLiveDelegateStatus(seen.status)) return over(seen);

    const readsOnly = mayOnlyReadPm(ctx);
    const stands = readsOnly || seen.status !== 'PENDING' || (await starterContext(ctx.tenantId, seen.startedByUserId)) !== null;
    const session = await runInPmContext(ctx, async (db) => {
        const now = new Date();
        if (!stands) {
            const ending: DelegateEnding = { status: 'ERROR', endReason: 'STARTER_NOT_AUTHORISED' };
            if (await DelegateRepository.end(db, ctx, seen, ending, now)) await followAgentEnd(db, ctx, seen, ending);
        } else if (!readsOnly) await DelegateRepository.sign(db, ctx, seen, now);
        const current = await DelegateRepository.ofAgent(db, ctx, agentId, sessionId);
        if (!current) throw unknownSession();
        const entries = (await DelegateRepository.entriesOf(db, ctx, [current], DELEGATE_LIMITS.entriesShown)).get(current.id) ?? [];
        return { current, entries };
    });
    if (!isLiveDelegateStatus(session.current.status)) return over(session.current);
    return {
        sessionId,
        status: session.current.status,
        handedOverAt: session.current.createdAt,
        entries: session.entries.map((e) => ({ seq: e.seq, kind: e.kind, from: e.authorUserId ? { userId: e.authorUserId } : 'agent', text: e.entryText, proposalId: e.proposalId, createdAt: e.createdAt })),
        earlierEntries: Math.max(0, session.current.lastSeq - session.entries.length),
        workItem: await getAgentWorkItem(ctx, seen.workItemId),
    };
}

/** An agent's words as they are kept, or why they are refused. */
function cleanReport(text: string): string {
    const clean = sanitizePlainText(text).trim();
    if (clean === '') throw badRequest('An entry needs some text.', { reason: 'DELEGATE_TEXT_EMPTY' });
    if (clean.length > DELEGATE_LIMITS.entryText) {
        throw badRequest(`An entry holds at most ${DELEGATE_LIMITS.entryText} characters.`, { reason: 'DELEGATE_TEXT_TOO_LONG', max: DELEGATE_LIMITS.entryText });
    }
    const scan = scanEgress(clean);
    if (scan.verdict !== 'clean') {
        // The rules by name, never the text.
        throw badRequest('An entry cannot carry a secret or a credential: everybody who sees the item reads it.', { reason: 'DELEGATE_ENTRY_SECRET', ruleIds: scan.ruleIds });
    }
    return clean;
}

/** How an entry of the agent's leaves its session. */
const ENDS: Partial<Record<AgentEntryKind, DelegateEnding>> = {
    RESPONSE: { status: 'COMPLETE', endReason: 'FINISHED' },
    ERROR: { status: 'ERROR', endReason: 'AGENT_FAILED' },
};

/**
 * Add the agent's entry to its session. A QUESTION makes the session wait for a
 * person; a RESPONSE finishes it and an ERROR ends it as failed. A thought or
 * an action written while a question is open leaves the question open. Telling
 * of the same proposal again, in the same words, adds nothing.
 */
export async function reportDelegatedWork(ctx: RequestContext, input: { sessionId: string; kind: AgentEntryKind; text: string; proposalId?: string }) {
    const agentId = actingAgent(ctx);
    await assertCanReadWorkItems(ctx);
    assertPmTakesWrites(ctx);
    const text = cleanReport(input.text);
    if (input.proposalId && input.kind !== 'ACTION') throw badRequest('Only an action names a proposal.', { reason: 'DELEGATE_PROPOSAL_KIND' });
    return runInPmContext(ctx, async (db) => {
        const session = await DelegateRepository.ofAgent(db, ctx, agentId, input.sessionId);
        if (!session) throw unknownSession();
        if (!isLiveDelegateStatus(session.status)) throw endedSession(session);
        await loadVisibleItem(db, ctx, await visibleProjects(ctx, db), session.workItemId);
        // Read first: picking the work up asks again whether its starter may still hand it over.
        if (session.status === 'PENDING') throw new ConflictError('Read this agent session before you report on it.', { reason: 'DELEGATE_SESSION_NOT_READ' });
        const ending = ENDS[input.kind];
        if (!ending && session.lastSeq >= DELEGATE_LIMITS.entries) {
            throw new ConflictError('This agent session holds as many entries as it may. Finish it with a response.', { reason: 'DELEGATE_SESSION_FULL' });
        }
        if (input.proposalId && !(await isProposalOfAgent(db, ctx, input.proposalId, agentId))) throw notFound('Proposal not found');

        await DelegateRepository.holdItem(db, ctx, session.id);
        const now = new Date();
        const lost = async () => endedSession((await DelegateRepository.ofAgent(db, ctx, agentId, session.id)) ?? session);
        if (!(await DelegateRepository.sign(db, ctx, session, now))) throw await lost();
        // The proposal has its entry since it was queued (`./delegate-entry.ts`), or the agent told of it before. Its words are
        // kept beside that entry, which stays the one that names it, and are kept once: the sign above holds the session's row.
        const named = input.proposalId ? (await DelegateRepository.namedIn(db, ctx, session.id, [input.proposalId])).get(input.proposalId) : undefined;
        const said = named === undefined ? null : await DelegateRepository.actionSaying(db, ctx, session.id, text, named);
        const proposalId = named === undefined ? input.proposalId : undefined;
        const entry = said ?? (await DelegateRepository.addEntry(db, ctx, session, { kind: input.kind, text, proposalId }, input.kind === 'QUESTION' ? 'AWAITING_INPUT' : undefined));
        if (!entry) throw await lost();
        // One that waits already has been told of: an agent rings again only after somebody wrote to it.
        if (input.kind === 'QUESTION' && session.status !== 'AWAITING_INPUT') ringDelegateQuestion(db, ctx, session, entry.seq);
        if (ending) {
            await DelegateRepository.end(db, ctx, session, ending, now);
            await followAgentEnd(db, ctx, session, ending);
        }
        const current = await DelegateRepository.ofAgent(db, ctx, agentId, session.id);
        return { sessionId: session.id, status: current?.status ?? session.status, seq: entry.seq };
    });
}

/** Sessions one page of the sweep reads. */
const SWEEP_PAGE = 200;

/** Why a live session should end now, or null. A run here has the engine's own bounds, so silence ends only a session worked on from elsewhere. */
function dueEnding(s: DelegateSessionRow, standing: 'READY' | 'STOPPED' | 'NOT_ACTIVE' | undefined, starterMay: boolean, now: Date): DelegateEnding | null {
    if (standing === undefined || standing === 'NOT_ACTIVE') return { status: 'ERROR', endReason: 'AGENT_NOT_ACTIVE' };
    if (standing === 'STOPPED') return { status: 'ERROR', endReason: 'KILLED' };
    if (!starterMay) return { status: 'ERROR', endReason: 'STARTER_NOT_AUTHORISED' };
    if (s.runsHere) return null;
    if (s.status === 'PENDING' && s.createdAt.getTime() < now.getTime() - DELEGATE_SILENCE.pickUpMinutes * MINUTE) return { status: 'STALE', endReason: 'NOT_PICKED_UP' };
    if (s.status === 'ACTIVE' && (s.lastSignAt ?? s.createdAt).getTime() < now.getTime() - DELEGATE_SILENCE.silentMinutes * MINUTE) return { status: 'STALE', endReason: 'SILENT' };
    return null;
}

/**
 * End one workspace's sessions whose agent fell silent, is stopped or no longer
 * active, or whose starter may no longer hand work over. It walks every live
 * session, a page at a time, each page in a transaction of its own. A question
 * waits for a person as long as it takes.
 *
 * Of the sessions whose agent runs here it starts what waits to be started, and
 * last it stops the runs of those that have ended, this turn's among them.
 */
export async function sweepDelegateSessions(ctx: RequestContext, now: Date = new Date()): Promise<{ checked: number; ended: number }> {
    let afterId: string | null = null;
    let checked = 0;
    let ended = 0;
    const starters = new Map<string, boolean>();
    for (;;) {
        const { page, agents } = await runInPmReadContext(ctx, async (db) => {
            const page = await DelegateRepository.livePage(db, ctx, { afterId, take: SWEEP_PAGE });
            return { page, agents: await readModuleAgents(db, ctx, page.map((s) => s.agentId)) };
        });
        if (page.length === 0) break;
        for (const { startedByUserId } of page) {
            if (!starters.has(startedByUserId)) starters.set(startedByUserId, (await starterContext(ctx.tenantId, startedByUserId)) !== null);
        }
        const due = page.flatMap((s) => {
            const ending = dueEnding(s, agents.get(s.agentId)?.standing, starters.get(s.startedByUserId) === true, now);
            return ending ? [{ session: s, ending }] : [];
        });
        if (due.length > 0) {
            ended += await runInPmContext(ctx, async (db) => {
                let count = 0;
                for (const { session, ending } of due) {
                    // A sign of life since the page was read keeps a silent session alive.
                    const only = ending.status === 'STALE' ? { status: session.status, lastSignAt: session.lastSignAt } : {};
                    if (!(await DelegateRepository.end(db, ctx, session, ending, now, only))) continue;
                    await followAgentEnd(db, ctx, session, ending);
                    count += 1;
                }
                return count;
            });
        }
        ended += await tendDelegateRuns(ctx, page.filter((s) => s.runsHere && !due.some((d) => d.session.id === s.id)), now);
        checked += page.length;
        afterId = page[page.length - 1].id;
        if (page.length < SWEEP_PAGE) break;
    }
    await stopEndedRuns(ctx);
    return { checked, ended };
}
