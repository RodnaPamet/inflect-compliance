/**
 * What approving an agent's proposal made in the module (Islestone module
 * 6.2b): one row per proposal, written in the transaction that makes the work
 * item or the comment. Every query names the workspace on top of row-level
 * security, and nothing changes a row once written.
 */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';

export class PmProposalResultRepository {
    /** What the proposal made, or null while it has made nothing. */
    static async find(db: PrismaTx, ctx: RequestContext, proposalId: string): Promise<{ workItemId: string; commentId: string | null } | null> {
        return db.pmProposalResult.findUnique({
            where: { tenantId_proposalId: { tenantId: ctx.tenantId, proposalId } },
            select: { workItemId: true, commentId: true },
        });
    }

    /** The work item each of these proposals made or commented on, by proposal; one that has made nothing is absent. */
    static async itemsOf(db: PrismaTx, ctx: RequestContext, proposalIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
        if (proposalIds.length === 0) return new Map();
        const rows = await db.pmProposalResult.findMany({
            where: { tenantId: ctx.tenantId, proposalId: { in: [...proposalIds] } },
            select: { proposalId: true, workItemId: true },
            take: proposalIds.length,
        });
        return new Map(rows.map((r) => [r.proposalId, r.workItemId]));
    }

    /** The agent that wrote each of these comments by itself (6.3e), at most one a comment; one a person wrote or approved is absent. */
    static async automaticComments(db: PrismaTx, ctx: RequestContext, commentIds: readonly string[]): Promise<Array<{ commentId: string; agentId: string }>> {
        if (commentIds.length === 0) return [];
        const rows = await db.pmProposalResult.findMany({
            where: { tenantId: ctx.tenantId, commentId: { in: [...commentIds] }, automaticAgentId: { not: null } },
            select: { commentId: true, automaticAgentId: true },
            take: commentIds.length,
        });
        return rows.flatMap(({ commentId, automaticAgentId }) => (commentId && automaticAgentId ? [{ commentId, agentId: automaticAgentId }] : []));
    }

    /** The agent that made the work item by itself (6.3e), or null: one a person made, or approved, is theirs. */
    static async automaticItem(db: PrismaTx, ctx: RequestContext, workItemId: string): Promise<string | null> {
        const row = await db.pmProposalResult.findFirst({
            where: { tenantId: ctx.tenantId, workItemId, commentId: null, automaticAgentId: { not: null } },
            select: { automaticAgentId: true },
        });
        return row?.automaticAgentId ?? null;
    }

    /** The proposal each of these comments came from, whoever decided it; a comment that came from none is absent. */
    static async proposalsOfComments(db: PrismaTx, ctx: RequestContext, commentIds: readonly string[]): Promise<Array<{ commentId: string; proposalId: string }>> {
        if (commentIds.length === 0) return [];
        const rows = await db.pmProposalResult.findMany({
            where: { tenantId: ctx.tenantId, commentId: { in: [...commentIds] } },
            select: { commentId: true, proposalId: true },
            take: commentIds.length,
        });
        return rows.flatMap(({ commentId, proposalId }) => (commentId ? [{ commentId, proposalId }] : []));
    }

    /** A second row for the same proposal is refused by the database, and with it whatever the transaction made. */
    static async record(db: PrismaTx, ctx: RequestContext, proposalId: string, made: { workItemId: string; commentId?: string; automaticAgentId?: string }): Promise<void> {
        await db.pmProposalResult.create({
            data: { tenantId: ctx.tenantId, proposalId, workItemId: made.workItemId, commentId: made.commentId ?? null, automaticAgentId: made.automaticAgentId ?? null },
            select: { id: true },
        });
    }
}
