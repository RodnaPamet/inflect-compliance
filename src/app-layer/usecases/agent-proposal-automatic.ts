/**
 * A module proposal that an agent makes into a record at once, with nobody
 * deciding (Islestone module 6.3e; Islestone's ADR 0003, sections 4, 8 and 9).
 *
 * IT IS A PROPOSAL FIRST. `createAgentProposal` has written the row, guarded
 * and pinned like every other, before this is asked anything, and whatever this
 * refuses leaves that row where it was: waiting for a person. So a refusal here
 * is never an error of the agent's call, and no path of this file loses what the
 * agent asked for.
 *
 * All of these hold, or a person decides:
 *
 *   1. the module lets this action be made so (`ModuleProposalAction.automatic`;
 *      an action without it never gets past the first line, as CRM's do not);
 *   2. an Owner turned it on, for this agent and this tool, on the grant itself
 *      (`agent-tool-automatic.ts`);
 *   3. the content guard found nothing at all;
 *   4. the approval ladder says AUTO_APPROVAL: the strictest of the pinned policy
 *      card, the risk tier and the autonomy level, composed by the one function
 *      that says how many people must sign. The switch loosens none of them;
 *   5. the agent worked through a key of its own, or in a run its module asked for,
 *      and not in a conversation somebody has with it in the assistant. It has read
 *      nothing outside that module that is a person's own (a CRM record, mail), or
 *      what it writes could carry that to whoever reads the module. What a run read
 *      is on record; an agent with a key must have no tool that could read such data;
 *   6. the module says for whom: the person whose work it is, who asked the agent;
 *   7. that person, as they are now, could approve it: an active member who may
 *      write and holds the action's own key;
 *   8. what an approval asks last holds too: the guard's second scan, and the
 *      module's word that the proposal still fits;
 *   9. in one transaction with the grant's row held: the switch is still on, the
 *      agent is active and stopped by nothing, its rules as they are now ask for
 *      nobody either, it has not asked for the same thing before in this work, and
 *      the decision is on record (Art 12).
 *
 * THE WRITE IS THE APPROVAL'S: the same scan, the same claim and the same
 * `apply`, as that person. What differs is what is said of it. The row's status is
 * AUTOMATIC and names whom it was made for, never a reviewer; no signature is
 * written; the decision log reads "no human review"; and `apply` is told, so that
 * the module's own records name the agent.
 *
 * A CLAIM IS HANDED BACK HERE, where an approval never does it. An approval may
 * not, because for most kinds "it threw" does not mean "nothing was made". A
 * module's `apply` is idempotent on the proposal's id, so it is asked twice, and
 * then the proposal waits: a person who approves it finds what was made, if
 * anything was, and makes nothing twice. The nightly expiry sweep does the same
 * for a process that died in between (`jobs/agent-proposal-expiry.ts`).
 *
 * ONCE IN ONE PIECE OF WORK. An engine may repeat a call whose answer it lost, and
 * a model may ask again. The second is a proposal of its own, so it is held
 * against what the agent asked for since the work began, however that went: also a
 * proposal a person rejected is not made by itself the second time.
 */
import { appendAuditEntry } from '@/lib/audit';
import { runInTenantContext, type PrismaTx } from '@/lib/db/rls-middleware';
import { viewerMayApproveProposal } from '@/lib/agentic/proposal-approve-permission';
import { isAppError } from '@/lib/errors/types';
import type { ModuleProposer } from '@/lib/modules/agent-proposal-types';
import type { RegisteredProposalAction } from '@/lib/modules/agent-proposals';
import { logger } from '@/lib/observability/logger';

import { recordProposalDecisionUnreviewed } from '../ai/decision-log';
import { resolveMemberContext } from '../context-system';
import { RegisteredAgentToolRepository } from '../repositories/RegisteredAgentToolRepository';
import { runsWithPersonalDataBeyond, toolsReadPersonalDataBeyond } from '../services/personal-run-text';
import type { RequestContext } from '../types';
import {
    assertGuardAllowedToCommit,
    claimWaitingProposal,
    nameWhatProposalMade,
    readModuleProposal,
    resolveRequirementForRow,
} from './agent-proposals';
import { automaticObstacles } from './agent-tool-automatic';
import { readModuleAgents } from './module-agents';

/**
 * Why a proposal waits for a person. For a log line and a test, never for the
 * agent: its call is answered with what waits and what was made, not with which
 * rule it met.
 *
 *   - NOT_OFFERED: no agent's proposal, or of an action no agent makes by itself.
 *   - SWITCHED_OFF: no Owner turned it on, or it was turned off a moment ago.
 *   - MARKED_BY_GUARD: the guard found something, now or at the last scan.
 *   - LADDER: the card, the tier or the autonomy level asks for a person.
 *   - OTHER_WORK: made in a run that no module asked for, or in the assistant.
 *   - READ_ELSEWHERE: its run read what is a person's own in another module, or in their mail; or it works with a key and has a tool that could.
 *   - NOT_THEIR_WORK: the module names nobody it could be made for.
 *   - PERSON_MAY_NOT: that person has left, or lacks the key the write asks.
 *   - NO_LONGER_FITS: the module's own check refused it.
 *   - AGENT_STOPPED: a kill switch or the breaker holds the agent, or it is not active.
 *   - ASKED_BEFORE: the same thing again in one piece of work, or too much of it to tell.
 *   - UNRECORDED: the decision log has no open row for it.
 *   - TAKEN: somebody decided it, or its window closed, in between.
 *   - NOT_MADE: the write was refused or failed, twice.
 */
export type WaitsBecause =
    | 'NOT_OFFERED'
    | 'SWITCHED_OFF'
    | 'MARKED_BY_GUARD'
    | 'LADDER'
    | 'OTHER_WORK'
    | 'READ_ELSEWHERE'
    | 'NOT_THEIR_WORK'
    | 'PERSON_MAY_NOT'
    | 'NO_LONGER_FITS'
    | 'AGENT_STOPPED'
    | 'ASKED_BEFORE'
    | 'UNRECORDED'
    | 'TAKEN'
    | 'NOT_MADE';

export type AutomaticOutcome = { readonly made: true; readonly entityId: string } | { readonly made: false; readonly because: WaitsBecause };

const waits = (because: WaitsBecause): AutomaticOutcome => ({ made: false, because });

/** What the agent proposed of one kind in one piece of work, read to tell a repeat. One that proposed this many asks a person from then on. */
const EARLIER_READ = 100;

const rowSelect = {
    id: true,
    kind: true,
    status: true,
    agentId: true,
    sourceModule: true,
    moduleAction: true,
    payloadJson: true,
    guardVerdict: true,
    policyCardVersion: true,
    proposedViaKeyId: true,
    runId: true,
    createdAt: true,
} as const;

type Waiting = NonNullable<Awaited<ReturnType<typeof readRow>>>;

function readRow(ctx: RequestContext, id: string) {
    return runInTenantContext(ctx, (db) => db.agentProposal.findFirst({ where: { id, tenantId: ctx.tenantId }, select: rowSelect }));
}

/** The agent and the work it did this in; null for a run no module asked for or one that is over, and for a person's talk with the assistant. */
async function proposerOf(ctx: RequestContext, row: Waiting, agentId: string): Promise<ModuleProposer | null> {
    const { runId, sourceModule } = row;
    if (runId === null) return row.proposedViaKeyId === null ? null : { agentId, runRequestId: null };
    const request = await runInTenantContext(ctx, (db) =>
        db.moduleAgentRun.findFirst({ where: { tenantId: ctx.tenantId, runId, agentId, runEndedAt: null }, select: { id: true, module: true } }),
    );
    return request !== null && request.module === sourceModule ? { agentId, runRequestId: request.id } : null;
}

/**
 * Whether the agent has read what is a person's own outside the module: by its
 * run's ledger. An agent that works through a key of its own leaves none, so
 * there the question is whether any of its tools could.
 */
async function readElsewhere(ctx: RequestContext, agentId: string, { runId, sourceModule }: Waiting): Promise<boolean> {
    if (sourceModule === null) return false;
    return runInTenantContext(ctx, async (db) => {
        if (runId !== null) return (await runsWithPersonalDataBeyond(db, ctx.tenantId, [runId], sourceModule)).has(runId);
        const granted = await RegisteredAgentToolRepository.listForAgent(db, ctx, agentId);
        return toolsReadPersonalDataBeyond(db, ctx.tenantId, granted.map((g) => g.toolName), sourceModule);
    });
}

/** Whether the agent asked for the same thing earlier in this work, whatever became of it. */
async function askedBefore(db: PrismaTx, ctx: RequestContext, row: Waiting, since: Date, read: ReturnType<typeof readModuleProposal>): Promise<boolean> {
    const earlier = await db.agentProposal.findMany({
        where: {
            tenantId: ctx.tenantId,
            agentId: row.agentId,
            sourceModule: row.sourceModule,
            moduleAction: row.moduleAction,
            createdAt: { gte: since },
            id: { not: row.id },
        },
        orderBy: { createdAt: 'desc' },
        select: { id: true, status: true, sourceModule: true, moduleAction: true, payloadJson: true, createdAt: true },
        take: EARLIER_READ,
    });
    if (earlier.length === EARLIER_READ) return true;
    // Of two that wait, the later one is the repeat (by id, in one instant), so that they never both wait for
    // the other. One that is settled counts whenever it was written: its claim held the grant's row before this one.
    const comesFirst = (e: (typeof earlier)[number]) =>
        e.status !== 'PENDING' || e.createdAt < row.createdAt || (e.createdAt.getTime() === row.createdAt.getTime() && e.id < row.id);
    return earlier.some((e) => comesFirst(e) && read.action.automatic!.repeats(read.stored, readModuleProposal(e).stored));
}

/** Let go of a claim that made nothing the caller knows of: the proposal waits for a person, as before it. */
function handBack(ctx: RequestContext, id: string) {
    return runInTenantContext(ctx, (db) =>
        db.agentProposal.updateMany({
            where: { id, tenantId: ctx.tenantId, status: 'AUTOMATIC', createdEntityId: null },
            data: { status: 'PENDING', automaticForUserId: null },
        }),
    );
}

async function attempt(ctx: RequestContext, id: string): Promise<AutomaticOutcome> {
    // 1. The one read every other module's proposal costs.
    const row = await readRow(ctx, id);
    if (!row || row.kind !== 'MODULE' || row.status !== 'PENDING' || row.agentId === null) return waits('NOT_OFFERED');
    const { agentId } = row;
    const read = readModuleProposal(row);
    const { action, stored }: { action: RegisteredProposalAction; stored: Record<string, unknown> } = read;
    if (!action.automatic) return waits('NOT_OFFERED');

    // 2. Off for nearly everybody, so it is asked next, and again where it counts (9).
    const grant = await runInTenantContext(ctx, (db) => RegisteredAgentToolRepository.find(db, ctx, agentId, action.toolName));
    if (!grant?.automaticByUserId) return waits('SWITCHED_OFF');

    // 3 and 4.
    if (row.guardVerdict !== 'CLEAN') return waits('MARKED_BY_GUARD');
    if ((await resolveRequirementForRow(ctx, row)).rung !== 'AUTO_APPROVAL') return waits('LADDER');

    // 5 and 6.
    const by = await proposerOf(ctx, row, agentId);
    if (by === null) return waits('OTHER_WORK');
    if (await readElsewhere(ctx, agentId, row)) return waits('READ_ELSEWHERE');
    const standing = await action.automatic.standing(ctx, stored, by);
    if (standing === null) return waits('NOT_THEIR_WORK');

    // 7. The person as they are now, with nothing of the agent's credential.
    const member = await resolveMemberContext({ tenantId: ctx.tenantId, userId: standing.userId, job: 'agent-proposal-automatic', discriminator: id });
    if (member === null || !viewerMayApproveProposal(member, row.kind, 'CREATE', row)) return waits('PERSON_MAY_NOT');
    const person: RequestContext = { ...member, requestId: ctx.requestId };

    // 8.
    try {
        await assertGuardAllowedToCommit(person, 'MODULE', stored);
    } catch (err) {
        if (isAppError(err)) return waits('MARKED_BY_GUARD');
        throw err;
    }
    try {
        await action.check(person, stored);
    } catch (err) {
        if (isAppError(err)) return waits('NO_LONGER_FITS');
        throw err;
    }

    // 9.
    const claimed = await runInTenantContext(ctx, async (db): Promise<{ allowedByUserId: string } | WaitsBecause> => {
        const on = await RegisteredAgentToolRepository.holdAutomatic(db, ctx, agentId, action.toolName);
        if (on === null) return 'SWITCHED_OFF';
        if ((await readModuleAgents(db, ctx, [agentId])).get(agentId)?.standing !== 'READY') return 'AGENT_STOPPED';
        // The ladder above is that of the card the proposal was written under, which a run keeps to its end. A
        // rule made stricter since then holds for what nobody decides, so the agent's own as they are now count too.
        if ((await automaticObstacles(db, ctx, agentId)).length > 0) return 'LADDER';
        if (await askedBefore(db, ctx, row, standing.since, read)) return 'ASKED_BEFORE';
        // Art 12: nothing is written without a decision on record. Its row came
        // with the proposal, best effort there, since a person was to decide.
        const recorded = await db.aiDecisionLog.findFirst({ where: { tenantId: ctx.tenantId, agentProposalId: id, humanOutcome: 'PENDING' }, select: { id: true } });
        if (!recorded) return 'UNRECORDED';
        return (await claimWaitingProposal(db, ctx, id, { status: 'AUTOMATIC', automaticForUserId: standing.userId })) ? { allowedByUserId: on.byUserId } : 'TAKEN';
    });
    if (typeof claimed === 'string') return waits(claimed);

    const make = () => action.apply(person, stored, { proposalId: id, automatic: by });
    let entityId: string;
    try {
        // Once more after a failure: one that comes after the commit is answered with what was made.
        ({ entityId } = await make().catch(make));
    } catch (err) {
        await handBack(ctx, id);
        logger.warn('an agent’s change could not be made by itself and waits for a person', {
            component: 'agent-proposal-automatic',
            tenantId: ctx.tenantId,
            proposalId: id,
            error: err instanceof Error ? err.message : 'non-Error thrown',
        });
        return waits('NOT_MADE');
    }

    // The record is there. Its name on the row and the stamp go together, and are asked twice as the write
    // is: without them the sweep would hand a person a proposal that has been made.
    const settle = () =>
        runInTenantContext(ctx, async (db) => {
            await nameWhatProposalMade(db, ctx, id, 'AUTOMATIC', entityId);
            await recordProposalDecisionUnreviewed(db, ctx, id);
        });
    await settle().catch(settle);
    await appendAuditEntry({
        tenantId: ctx.tenantId,
        // Whom it was made for. The type says that it was not their act, as on the proposal's own entry.
        userId: standing.userId,
        actorType: ctx.actorType === 'JOB' ? 'JOB' : 'API_KEY',
        entity: 'AgentProposal',
        entityId: id,
        action: 'AGENT_PROPOSAL_AUTOMATIC',
        requestId: ctx.requestId,
        detailsJson: {
            category: 'access',
            kind: row.kind,
            sourceModule: row.sourceModule,
            moduleAction: row.moduleAction,
            createdEntityId: entityId,
            agentId,
            automaticForUserId: standing.userId,
            // The Owner whose switch let it.
            allowedByUserId: claimed.allowedByUserId,
            approvalsRecorded: 0,
        },
        // `via`, as on the entry of the change itself: the Audit log then names the agent beside the person.
        metadataJson: { via: 'agent-automatic', agentId, createdEntityId: entityId, proposedByApiKeyId: row.proposedViaKeyId },
    }).catch(() => undefined);
    return { made: true, entityId };
}

/**
 * Make a proposal that was just written at once, where all of the above holds, and
 * say whether it was made. It never throws: whatever goes wrong, the proposal is
 * there, and a person decides it.
 */
export async function makeProposalAutomatically(ctx: RequestContext, id: string): Promise<AutomaticOutcome> {
    try {
        const outcome = await attempt(ctx, id);
        if (!outcome.made && outcome.because !== 'NOT_OFFERED' && outcome.because !== 'SWITCHED_OFF') {
            logger.info('an agent’s proposal waits for a person', { component: 'agent-proposal-automatic', tenantId: ctx.tenantId, proposalId: id, because: outcome.because });
        }
        return outcome;
    } catch (err) {
        logger.error('whether an agent may make its proposal by itself could not be settled', {
            component: 'agent-proposal-automatic',
            tenantId: ctx.tenantId,
            proposalId: id,
            error: err instanceof Error ? err.message : 'non-Error thrown',
        });
        return waits('NOT_MADE');
    }
}
