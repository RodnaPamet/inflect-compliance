/**
 * What approving an agent's plan made in a project (Islestone module 7.1a): one
 * row for the proposal and one for each work item and milestone it made, written
 * in the transaction that makes them. Every query names the workspace on top of
 * row-level security, and nothing changes a row once written.
 */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';

export interface PlanMade {
    readonly projectId: string;
    readonly workItemIds: readonly string[];
    readonly milestoneIds: readonly string[];
    readonly linkCount: number;
}

export class PmPlanResultRepository {
    /** The project the proposal's plan was made in, or null while it has made nothing. */
    static async projectOf(db: PrismaTx, ctx: RequestContext, proposalId: string): Promise<string | null> {
        const row = await db.pmPlanResult.findUnique({ where: { tenantId_proposalId: { tenantId: ctx.tenantId, proposalId } }, select: { projectId: true } });
        return row?.projectId ?? null;
    }

    /** Of these proposals, those whose plan was made. */
    static async madeAmong(db: PrismaTx, ctx: RequestContext, proposalIds: readonly string[]): Promise<ReadonlySet<string>> {
        if (proposalIds.length === 0) return new Set();
        const rows = await db.pmPlanResult.findMany({ where: { tenantId: ctx.tenantId, proposalId: { in: [...proposalIds] } }, select: { proposalId: true }, take: proposalIds.length });
        return new Set(rows.map((r) => r.proposalId));
    }

    /** A second row for the same proposal is refused by the database, and with it whatever the transaction made. */
    static async record(db: PrismaTx, ctx: RequestContext, proposalId: string, made: PlanMade): Promise<void> {
        const { tenantId } = ctx;
        const { id: planResultId } = await db.pmPlanResult.create({
            data: { tenantId, proposalId, projectId: made.projectId, itemCount: made.workItemIds.length, milestoneCount: made.milestoneIds.length, linkCount: made.linkCount },
            select: { id: true },
        });
        await db.pmPlanResultRecord.createMany({
            data: [
                ...made.milestoneIds.map((milestoneId) => ({ tenantId, planResultId, milestoneId })),
                ...made.workItemIds.map((workItemId) => ({ tenantId, planResultId, workItemId })),
            ],
        });
    }
}
