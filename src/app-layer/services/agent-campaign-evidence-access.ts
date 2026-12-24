/**
 * Who may read the evidence file of an AGENT recertification campaign.
 *
 * The file lists the campaign's subjects, which are register data: agents,
 * their owners, their grants. It is therefore read by the campaign's reviewer
 * and by holders of `admin.agent_registry` (`mayReadAgentSubjects`), and by
 * nobody else, whichever path asks for the bytes: the campaign's own route, the
 * evidence register's download, an audit pack bundle or the knowledge index.
 *
 * The rule follows the FILE. The `Evidence` record that holds it stays listed
 * for everybody who reads evidence, because its title and dates name no agent,
 * and a file somebody later puts in its place is an ordinary evidence file.
 *
 * @module app-layer/services/agent-campaign-evidence-access
 */
import { mayReadAgentSubjects } from '@/lib/access-review/scope';
import type { PrismaTx } from '@/lib/db-context';
import { forbidden } from '@/lib/errors/types';
import type { RequestContext } from '../types';

const REFUSAL = 'An agent campaign’s evidence is readable by its reviewer and by holders of admin.agent_registry';

function mayRead(ctx: RequestContext, reviewerUserId: string): boolean {
    return mayReadAgentSubjects({
        userId: ctx.userId,
        reviewerUserId,
        holdsAgentRegistry: ctx.appPermissions?.admin?.agent_registry === true,
    });
}

/** Refuses the evidence of an AGENT campaign to a caller who may not read it; any other scope passes. */
export function assertMayReadCampaignEvidence(
    ctx: RequestContext,
    review: { readonly scope: string; readonly reviewerUserId: string },
): void {
    if (review.scope === 'AGENT' && !mayRead(ctx, review.reviewerUserId)) throw forbidden(REFUSAL);
}

/** The AGENT campaigns holding any of these files, in the caller's transaction. */
function campaignsHolding(db: PrismaTx, tenantId: string, fileIds: readonly string[]) {
    // Bounded by the file set: a campaign files its evidence once. No `take`,
    // because a row cut off here would be a file served without its rule.
    return db.accessReview.findMany({ // guardrail-allow: unbounded
        where: { tenantId, scope: 'AGENT', evidenceFileRecordId: { in: [...fileIds] } },
        select: { evidenceFileRecordId: true, reviewerUserId: true },
    });
}

/** Of these files, the ones that are an AGENT campaign's evidence, whoever asks. */
export async function agentCampaignFileIds(
    db: PrismaTx,
    tenantId: string,
    fileIds: readonly string[],
): Promise<ReadonlySet<string>> {
    if (fileIds.length === 0) return new Set();
    const held = await campaignsHolding(db, tenantId, fileIds);
    return new Set(held.flatMap((r) => (r.evidenceFileRecordId ? [r.evidenceFileRecordId] : [])));
}

/** Of these files, the ones this caller may not read. */
export async function agentCampaignFilesWithheldFrom(
    db: PrismaTx,
    ctx: RequestContext,
    fileIds: readonly string[],
): Promise<ReadonlySet<string>> {
    if (fileIds.length === 0) return new Set();
    const held = await campaignsHolding(db, ctx.tenantId, fileIds);
    return new Set(
        held.flatMap((r) =>
            r.evidenceFileRecordId && !mayRead(ctx, r.reviewerUserId) ? [r.evidenceFileRecordId] : [],
        ),
    );
}

/** Refuses a file that is an AGENT campaign's evidence to a caller who may not read it. */
export async function assertMayReadAgentCampaignFile(
    db: PrismaTx,
    ctx: RequestContext,
    fileId: string,
): Promise<void> {
    if ((await agentCampaignFilesWithheldFrom(db, ctx, [fileId])).size > 0) throw forbidden(REFUSAL);
}
