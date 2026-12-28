/**
 * The proposals of a module's agents, and those the product's assistant queued
 * for a person about the module's records (6.4c), for the module's own pages
 * (Islestone module 6.3e; U25): how each stands, what one that waits would
 * change, and a person's decision on it.
 *
 * THE QUEUE DECIDES. `decideModuleAgentProposal` calls the very use cases the
 * review queue's routes call, so a second approver, a closed window, a
 * quarantine, the content guard's second scan and the keys of whoever decides
 * are asked there and nowhere else. What this adds is the way in: the queue's
 * page is an administrator's, and the person an agent works for is mostly not
 * one. Who may decide on the module's page is the module's to say, and it can
 * only narrow what the queue asks.
 *
 * What a proposal would change is read for the reader. It is withheld where the
 * run behind it read somebody's own data outside the module, unless the reader
 * is the person it ran for or may open the queue, and where it seems to carry a
 * secret: a record's page is read by more people than the queue is. Whether the
 * reader sees the records it NAMES is the module's own rule, so the module asks
 * `isSeen`, and the Platform names no table of a module.
 *
 * Every read runs in the caller's transaction, under the workspace's row-level
 * security, and names the workspace besides.
 */
import type { Prisma } from '@prisma/client';

import { scanEgress } from '@/app-layer/ai/guard/egress-scanner';
import { isPersonContext } from '@/app-layer/request-context-kind';
import { runsWithheldFrom, runsWithPersonalDataBeyond } from '@/app-layer/services/personal-run-text';
import type { RequestContext } from '@/app-layer/types';
import { viewerMayApproveProposal } from '@/lib/agentic/proposal-approve-permission';
import { isProposalExpired } from '@/lib/agentic/proposal-expiry';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, notFound } from '@/lib/errors/types';
import type { ModuleProposalDecision, ModuleProposalReview, ModuleProposalState, ModuleProposalView } from '@/lib/modules/agent-proposal-view';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { mayReadAgentActivity } from '@/lib/permissions';

import { moduleProposalDiff, moduleProposalsShown, readModulePayload } from './agent-proposal-diff';

/** Proposals one read answers for; a page's sessions name fewer. */
export const MODULE_PROPOSALS_MAX = 1000;
/** Waiting proposals one read opens, the oldest first: each may hold a whole description twice. */
export const MODULE_PROPOSALS_REVIEWED = 20;

const rowSelect = {
    id: true,
    agentId: true,
    sourceModule: true,
    moduleAction: true,
    status: true,
    reviewedByUserId: true,
    reviewedAt: true,
    automaticForUserId: true,
    expiresAt: true,
} as const;

/** What a stored status, and the clock, come to for a reader. A window closed is closed, whether the nightly sweep has said so or not. */
function stateOf(row: { status: string; expiresAt: Date | null }, now: Date): ModuleProposalState {
    switch (row.status) {
        case 'ACCEPTED':
        case 'EDITED':
            return 'APPROVED';
        case 'REJECTED':
            return 'REJECTED';
        case 'EXPIRED':
            return 'EXPIRED';
        case 'AUTOMATIC':
            return 'AUTOMATIC';
        case 'PENDING':
            return isProposalExpired(row.expiresAt, now) ? 'EXPIRED' : 'WAITING';
        default:
            // QUARANTINED, and a status a newer build wrote: neither is offered to anybody here.
            return 'HELD_BACK';
    }
}

/** A stored payload as the module's own schema reads it, or null for one this build cannot read. */
function storedOf(row: { sourceModule: string | null; moduleAction: string | null; payloadJson: string }): Record<string, unknown> | null {
    return readModulePayload(row)?.stored ?? null;
}

/** Of these proposals' stored payloads, those whose records the reader may see. The module's own rule, in the caller's transaction. */
export type ProposalsSeen = (stored: ReadonlyArray<{ id: string; action: string; stored: Record<string, unknown> }>) => Promise<ReadonlySet<string>>;

/** The proposals of `module` among these ids, by id. One of another module, or of none, is absent. */
export async function readModuleAgentProposals(
    db: PrismaTx,
    ctx: RequestContext,
    module: GrantedModuleId,
    ids: readonly string[],
    isSeen: ProposalsSeen,
    now: Date = new Date(),
): Promise<Map<string, ModuleProposalView>> {
    const wanted = [...new Set(ids)].slice(0, MODULE_PROPOSALS_MAX);
    if (wanted.length === 0) return new Map();
    const rows = await db.agentProposal.findMany({
        where: { tenantId: ctx.tenantId, id: { in: wanted }, sourceModule: module },
        select: rowSelect,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: wanted.length,
    });
    return new Map((await viewsOf(db, ctx, module, rows, isSeen, now)).map((view) => [view.id, view]));
}

/**
 * How people answered `module`'s proposals in a window, as two counts, for the module's
 * weekly numbers (9.1). One approved with changes is approved; one an agent carried out by
 * itself was asked of nobody, and is neither.
 */
export async function countAnsweredModuleProposals(
    db: PrismaTx,
    ctx: Pick<RequestContext, 'tenantId'>,
    module: GrantedModuleId,
    window: { from: Date; to: Date },
): Promise<{ approved: number; refused: number }> {
    const answered = { tenantId: ctx.tenantId, sourceModule: module, reviewedAt: { gte: window.from, lt: window.to } };
    const approved = await db.agentProposal.count({ where: { ...answered, status: { in: ['ACCEPTED', 'EDITED'] } } });
    const refused = await db.agentProposal.count({ where: { ...answered, status: 'REJECTED' } });
    return { approved, refused };
}

/**
 * How many proposals of `module` still wait that name nothing of the module's own scope,
 * because they were made before a proposal was kept with it. Whoever sees only part of
 * the module is not shown them (Islestone module 8.4c), and the act that first closes a
 * part says how many (8.4d).
 */
export async function countModuleProposalsOfNoScope(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>, module: GrantedModuleId, now: Date): Promise<number> {
    return db.agentProposal.count({ where: { tenantId: ctx.tenantId, sourceModule: module, moduleScopeId: null, status: 'PENDING', OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] } });
}

type ProposalRow = Prisma.AgentProposalGetPayload<{ select: typeof rowSelect }>;

/** These rows as the module's page shows them, in their order. */
async function viewsOf(db: PrismaTx, ctx: RequestContext, module: GrantedModuleId, rows: readonly ProposalRow[], isSeen: ProposalsSeen, now: Date): Promise<ModuleProposalView[]> {
    const waiting = rows.filter((r) => stateOf(r, now) === 'WAITING').slice(0, MODULE_PROPOSALS_REVIEWED);
    const reviews = await reviewsOf(db, ctx, module, waiting.map((r) => r.id), isSeen);
    return rows.map((r) => ({
        id: r.id,
        sourceModule: module,
        moduleAction: r.moduleAction ?? '',
        state: stateOf(r, now),
        decidedByUserId: r.reviewedByUserId,
        decidedAt: r.reviewedAt,
        madeForUserId: r.automaticForUserId,
        review: reviews.get(r.id) ?? null,
    }));
}

/** What the assistant queued for a reader who asked for it, with what only the module's use case is told: `view` alone goes to a browser. */
export interface AskedModuleProposal {
    readonly view: ModuleProposalView;
    /** The payload, for the records it names; null for one this build cannot read. */
    readonly stored: Readonly<Record<string, unknown>> | null;
    /**
     * What approving it wrote, as the module's `apply` named it. Null on an
     * approved one means that the write failed, still runs, or could not be
     * recorded, so nobody may be told that it was made.
     */
    readonly createdEntityId: string | null;
}

/**
 * The proposals of `module` among these ids that the assistant queued for this
 * very person, in their own session (`AgentProposal.askedByUserId`). One of
 * somebody else, of another workspace, or about a record the person does not
 * see is absent, exactly as one that never was, whoever they are: the review
 * queue shows the others to whoever may open that. A row from before the asker
 * was kept names nobody, so it is absent too, and so is everything for a key or
 * an agent that acts for the person.
 */
export async function readAskedModuleProposals(
    db: PrismaTx,
    ctx: RequestContext,
    module: GrantedModuleId,
    ids: readonly string[],
    isSeen: ProposalsSeen,
    now: Date = new Date(),
): Promise<AskedModuleProposal[]> {
    const wanted = [...new Set(ids)].slice(0, MODULE_PROPOSALS_MAX);
    if (wanted.length === 0 || !isPersonContext(ctx)) return [];
    const rows = (
        await db.agentProposal.findMany({
            where: { tenantId: ctx.tenantId, id: { in: wanted }, sourceModule: module, askedByUserId: ctx.userId },
            select: { ...rowSelect, payloadJson: true, createdEntityId: true },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: wanted.length,
        })
    ).map((row) => ({ row, stored: storedOf(row) }));
    // Asked of every one, decided ones too: a record moved out of the person's sight takes its title with it.
    const seen = await isSeen(rows.flatMap(({ row, stored }) => (stored ? [{ id: row.id, action: row.moduleAction ?? '', stored }] : [])));
    const theirs = rows.filter(({ row, stored }) => !stored || seen.has(row.id));
    const views = await viewsOf(db, ctx, module, theirs.map(({ row }) => row), async () => seen, now);
    return theirs.map(({ row, stored }, i) => ({ view: views[i]!, stored, createdEntityId: row.createdEntityId }));
}

async function reviewsOf(db: PrismaTx, ctx: RequestContext, module: GrantedModuleId, ids: readonly string[], isSeen: ProposalsSeen): Promise<Map<string, ModuleProposalReview>> {
    if (ids.length === 0) return new Map();
    const rows = await db.agentProposal.findMany({
        where: { tenantId: ctx.tenantId, id: { in: [...ids] } },
        select: { id: true, kind: true, operation: true, sourceModule: true, moduleAction: true, targetEntityId: true, payloadJson: true, runId: true, guardVerdict: true, requiredApprovals: true, expiresAt: true },
        take: ids.length,
    });
    const signatures = await db.agentProposalApproval.findMany({
        where: { tenantId: ctx.tenantId, proposalId: { in: [...ids] }, outcome: { in: ['ACCEPTED', 'EDITED'] } },
        select: { proposalId: true, approverUserId: true },
        take: ids.length * 32,
    });
    // The queue shows a proposal to whoever may open it, whatever its run read.
    const runIds = mayReadAgentActivity(ctx.appPermissions?.admin) ? [] : [...new Set(rows.flatMap((r) => r.runId ?? []))];
    const elsewhere = runIds.length > 0 ? await runsWithPersonalDataBeyond(db, ctx.tenantId, runIds, module) : new Set<string>();
    const notTheirs = elsewhere.size > 0 ? await runsWithheldFrom(db, ctx, [...elsewhere]) : new Set<string>();
    const read = new Map(rows.flatMap((r) => {
        const stored = storedOf(r);
        return stored ? [[r.id, { id: r.id, action: r.moduleAction ?? '', stored }] as const] : [];
    }));
    const seen = await isSeen([...read.values()]);
    const shown = await moduleProposalsShown(db, ctx, rows.filter((r) => seen.has(r.id)));

    return new Map(
        rows.map((r): [string, ModuleProposalReview] => {
            const diff = moduleProposalDiff(r, shown);
            const signers = signatures.filter((s) => s.proposalId === r.id).map((s) => s.approverUserId);
            // One this build cannot read names nothing it could show: the diff says that, and nobody can approve it.
            const withheld =
                read.has(r.id) && !seen.has(r.id)
                    ? 'NOT_SEEN'
                    : r.runId && notTheirs.has(r.runId)
                      ? 'PERSONAL_DATA'
                      : scanEgress(diff.fields.flatMap((f) => [f.before ?? '', f.after ?? '']).join('\n')).verdict !== 'clean'
                        ? 'SECRET'
                        : null;
            return [
                r.id,
                {
                    diff: withheld ? null : diff,
                    withheld,
                    flagged: r.guardVerdict !== 'CLEAN',
                    approvalsRecorded: signers.length,
                    approvalsRequired: r.requiredApprovals,
                    signedByReader: signers.includes(ctx.userId),
                    mayApprove: isPersonContext(ctx) && viewerMayApproveProposal(ctx, r.kind, r.operation, r),
                    mayReject: isPersonContext(ctx) && ctx.permissions.canWrite,
                    expiresAt: r.expiresAt,
                },
            ];
        }),
    );
}

/**
 * What an agent proposed, of these proposals of one action of `module`: which
 * agent, and the payload as the module's schema reads it, for a page of the
 * module that says where a record came from. It names records, so the module
 * shows a reader only what its own reads answer them. One of another action, or
 * that this build cannot read, is absent.
 */
export async function readProposedByAgents(
    db: PrismaTx,
    ctx: RequestContext,
    of: { readonly module: GrantedModuleId; readonly action: string },
    ids: readonly string[],
): Promise<Map<string, { agentId: string | null; stored: Record<string, unknown> }>> {
    const wanted = [...new Set(ids)].slice(0, MODULE_PROPOSALS_MAX);
    if (wanted.length === 0) return new Map();
    const rows = await db.agentProposal.findMany({
        where: { tenantId: ctx.tenantId, id: { in: wanted }, sourceModule: of.module, moduleAction: of.action },
        select: { id: true, agentId: true, sourceModule: true, moduleAction: true, payloadJson: true },
        take: wanted.length,
    });
    return new Map(
        rows.flatMap((row) => {
            const stored = storedOf(row);
            return stored ? [[row.id, { agentId: row.agentId, stored }] as const] : [];
        }),
    );
}

/**
 * These records of `module` are now in the group `moduleScopeId` (PM: the project they
 * were moved to), and what agents proposed about them goes with them, decided or not:
 * whoever may not see the group sees none of it from here on, and whoever may sees it.
 * In the transaction that moves the records, which holds them.
 */
export async function moveModuleProposals(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>, module: GrantedModuleId, recordIds: readonly string[], moduleScopeId: string): Promise<void> {
    if (recordIds.length === 0) return;
    // Raw, so that the automatic audit entry of a write is not made on every move there is: the move has its own.
    await db.$executeRaw`
        UPDATE "AgentProposal" SET "moduleScopeId" = ${moduleScopeId}
         WHERE "tenantId" = ${ctx.tenantId} AND "moduleRecordId" = ANY(${[...recordIds]}::text[]) AND "sourceModule" = ${module}::"GrantedModule"`;
}

/**
 * Whether anything the Platform keeps of agents still names this group of `module`'s
 * records: a proposal or a run. Such rows outlive the module's own, and who may see
 * them is asked of the group, so a closed one has to stand for as long as they do.
 */
export async function isModuleGroupNamed(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>, module: GrantedModuleId, moduleScopeId: string): Promise<boolean> {
    const of = { tenantId: ctx.tenantId, sourceModule: module, moduleScopeId };
    if (await db.agentProposal.findFirst({ where: of, select: { id: true } })) return true;
    return (await db.workflowRun.findFirst({ where: of, select: { id: true } })) !== null;
}

/** Of these proposals of `module`, those that wait for a person now. */
export async function waitingModuleProposals(db: PrismaTx, ctx: RequestContext, module: GrantedModuleId, ids: readonly string[], now: Date = new Date()): Promise<ReadonlySet<string>> {
    const wanted = [...new Set(ids)].slice(0, MODULE_PROPOSALS_MAX);
    if (wanted.length === 0) return new Set();
    const rows = await db.agentProposal.findMany({
        where: { tenantId: ctx.tenantId, id: { in: wanted }, sourceModule: module, status: 'PENDING', OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
        select: { id: true },
        take: wanted.length,
    });
    return new Set(rows.map((r) => r.id));
}

/** `details.reason`: the proposal was not shown to its reader whole, so it is not theirs to decide here. */
export const MODULE_PROPOSAL_DECIDED_IN_QUEUE = 'MODULE_PROPOSAL_DECIDED_IN_QUEUE';

/**
 * A person's decision on a proposal they were shown (`view`, from the read
 * above, made again for them now), carried out by the queue. One whose content
 * was withheld or marked by the guard is decided in the queue alone: approving
 * is consent to something read.
 */
export async function decideModuleAgentProposal(ctx: RequestContext, view: ModuleProposalView, decision: ModuleProposalDecision): Promise<void> {
    if (view.state === 'HELD_BACK') throw notFound('Proposal not found');
    if (view.state === 'WAITING' && (!view.review?.diff || view.review.flagged)) {
        throw new ConflictError('This proposal is decided in the review queue.', { reason: MODULE_PROPOSAL_DECIDED_IN_QUEUE });
    }
    // Loaded here: the queue's own use case reaches the engine, which this file's readers have no use for.
    const { approveAgentProposal, rejectAgentProposal } = await import('./agent-proposals');
    if (decision === 'approve') await approveAgentProposal(ctx, view.id);
    else await rejectAgentProposal(ctx, view.id);
}
