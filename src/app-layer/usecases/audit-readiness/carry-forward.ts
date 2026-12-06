/**
 * REVIEWED FINDINGS CARRIED INTO THE NEXT CYCLE (#6036, Step 7b; owner
 * decisions 2026-11-30).
 *
 * A finding the audit team reviewed stays in its cycle as Reviewed, and is
 * copied into the next cycle as Open, so the next audit starts from it. Only
 * Reviewed findings roll; Draft and Prepared ones stay behind, and the new
 * cycle says how many.
 *
 *   • "The next cycle" is a cycle created for the same framework. The copy is
 *     made when it is created (`createAuditCycle`, inside its transaction), from
 *     the newest earlier live cycle of that framework.
 *   • A cycle's findings are those attached to it directly (`auditCycleId`, a
 *     copy) or raised in one of its audits (`audit.auditCycleId`).
 *   • The copy carries the description of what was found — title, description,
 *     type, severity, the control and risk links — and none of the client's
 *     remediation fields. It is Open, on the review track at Draft, attached to
 *     the new cycle with no audit, and names its original
 *     (`carriedForwardFromId`). The original is untouched.
 *   • Each original is copied at most once: findings that already have a copy
 *     are skipped, and the partial unique index on `(tenantId,
 *     carriedForwardFromId)` holds it against a retry.
 *   • The read is bounded and reads one past its cap, so a truncated carry is a
 *     fact the caller holds and reports, never a silent subset.
 */
import type { Prisma } from '@prisma/client';

import type { PrismaTx } from '@/lib/db-context';
import { logEvent } from '../../events/audit';
import type { RequestContext } from '../../types';

/** At most this many findings are carried in one cycle's creation. */
export const CARRY_FORWARD_CAP = 500;

export interface CarryForwardResult {
    /** The earlier cycle findings were carried from; null when there is none. */
    fromCycle: { id: string; name: string } | null;
    /** Copies made now. */
    carried: number;
    /** Reviewed findings past the cap, not carried. */
    truncated: boolean;
    /** Findings of the earlier cycle still Draft or Prepared: they stay behind. */
    leftUnreviewed: number;
}

/** The findings that belong to `cycleId`: attached to it, or raised in one of its audits. */
export function findingsOfCycle(cycleId: string): Prisma.FindingWhereInput {
    return { OR: [{ auditCycleId: cycleId }, { audit: { auditCycleId: cycleId } }] };
}

/** The newest live cycle of the same framework created before `cycle`. */
export async function previousCycleOf(
    tdb: PrismaTx,
    ctx: RequestContext,
    cycle: { id: string; frameworkKey: string; createdAt: Date },
) {
    return tdb.auditCycle.findFirst({
        where: {
            tenantId: ctx.tenantId,
            frameworkKey: cycle.frameworkKey,
            deletedAt: null,
            id: { not: cycle.id },
            createdAt: { lte: cycle.createdAt },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { id: true, name: true },
    });
}

/** How many of `cycleId`'s findings are still Draft or Prepared. */
export function countUnreviewedFindings(tdb: PrismaTx, ctx: RequestContext, cycleId: string) {
    return tdb.finding.count({
        where: {
            tenantId: ctx.tenantId,
            deletedAt: null,
            reviewState: { in: ['DRAFT', 'PREPARED'] },
            ...findingsOfCycle(cycleId),
        },
    });
}

export async function carryReviewedFindingsForwardInTx(
    tdb: PrismaTx,
    ctx: RequestContext,
    cycle: { id: string; name: string; frameworkKey: string; createdAt: Date },
): Promise<CarryForwardResult> {
    const from = await previousCycleOf(tdb, ctx, cycle);
    if (!from) return { fromCycle: null, carried: 0, truncated: false, leftUnreviewed: 0 };

    const reviewed = await tdb.finding.findMany({
        where: {
            tenantId: ctx.tenantId,
            deletedAt: null,
            reviewState: 'REVIEWED',
            ...findingsOfCycle(from.id),
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
            id: true,
            title: true,
            description: true,
            type: true,
            severity: true,
            controlId: true,
            compensatingControlId: true,
            riskLinks: { select: { riskId: true }, take: 100 },
        },
        take: CARRY_FORWARD_CAP + 1,
    });
    const truncated = reviewed.length > CARRY_FORWARD_CAP;
    const batch = reviewed.slice(0, CARRY_FORWARD_CAP);

    // One read for every original that already has a copy.
    const copied = batch.length
        ? await tdb.finding.findMany({
              where: { tenantId: ctx.tenantId, carriedForwardFromId: { in: batch.map((f) => f.id) } },
              select: { carriedForwardFromId: true },
              take: batch.length,
          })
        : [];
    const alreadyCopied = new Set(copied.map((c) => c.carriedForwardFromId));

    let carried = 0;
    for (const original of batch) {
        if (alreadyCopied.has(original.id)) continue;
        const copy = await tdb.finding.create({
            data: {
                tenantId: ctx.tenantId,
                auditCycleId: cycle.id,
                auditId: null,
                title: original.title,
                description: original.description,
                type: original.type,
                severity: original.severity,
                controlId: original.controlId,
                compensatingControlId: original.compensatingControlId,
                status: 'OPEN',
                reviewState: 'DRAFT',
                raisedByUserId: ctx.userId,
                carriedForwardFromId: original.id,
            },
            select: { id: true },
        });
        if (original.riskLinks.length > 0) {
            await tdb.findingRisk.createMany({
                data: original.riskLinks.map((l) => ({ findingId: copy.id, riskId: l.riskId, tenantId: ctx.tenantId })),
            });
        }
        await logEvent(tdb, ctx, {
            action: 'FINDING_CARRIED_FORWARD',
            entityType: 'Finding',
            entityId: copy.id,
            details: `Finding carried forward from cycle ${from.name} into ${cycle.name}`,
            detailsJson: {
                category: 'entity_lifecycle',
                entityName: 'Finding',
                operation: 'created',
                carriedForwardFromId: original.id,
                fromCycleId: from.id,
                toCycleId: cycle.id,
                summary: 'Reviewed finding carried into the next audit cycle',
            },
        });
        carried += 1;
    }

    const leftUnreviewed = await countUnreviewedFindings(tdb, ctx, from.id);
    return { fromCycle: from, carried, truncated, leftUnreviewed };
}
