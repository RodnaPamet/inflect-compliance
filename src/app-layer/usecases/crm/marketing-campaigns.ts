/**
 * CRM campaigns (Inflect Business P09.1, P09.2): a marketer names a list, and
 * optionally one of its segments, for the list's purpose and channel, which
 * the campaign copies and never changes (trigger `crm_campaign_guard`). The
 * segment changes only while the campaign is a DRAFT. A campaign moves only
 * by a recorded decision (`campaign-decisions.ts`); its message is a
 * revision (`campaign-revisions.ts`). Every change names the version read;
 * ARCHIVED is final, and archiving is itself a decision.
 */
import type { CrmCampaignStatus, CrmContactChannel, Prisma } from '@prisma/client';
import { campaignStepTo, CRM_CAMPAIGN_STATUSES } from '@/lib/crm/campaign-lifecycle';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { assertCrmCampaignReader, assertCrmMarketer, isRecordId } from './policy';
import { staleVersion } from './records';
import { lockListInTx, marketingLabelOf } from './marketing-lists';
import { campaignHashOf } from './marketing-sink';

export const CRM_CAMPAIGN_PAGE_MAX = 100;

export interface CrmCampaignView {
    id: string;
    label: string;
    listId: string;
    listLabel: string;
    segmentId: string | null;
    segmentLabel: string | null;
    purposeKey: string;
    channel: CrmContactChannel;
    status: CrmCampaignStatus;
    version: number;
    /** The message's newest revision and the one approved (P09.2). */
    currentRevisionId: string | null;
    approvedRevisionId: string | null;
    /** The audience's freeze, once made (P09.2). */
    frozenAt: string | null;
    recipientCount: number | null;
    eligibleCount: number | null;
    outsideSegmentCount: number | null;
    createdAt: string;
    updatedAt: string;
}

export const campaignSelect = {
    id: true,
    campaignLabel: true,
    listId: true,
    segmentId: true,
    purposeKey: true,
    channel: true,
    status: true,
    version: true,
    createdByUserId: true,
    currentRevisionId: true,
    approvedRevisionId: true,
    audienceFrozenAt: true,
    frozenByUserId: true,
    audienceHash: true,
    recipientCount: true,
    eligibleCount: true,
    outsideSegmentCount: true,
    createdAt: true,
    updatedAt: true,
    list: { select: { listLabel: true } },
    segment: { select: { segmentLabel: true } },
} satisfies Prisma.CrmCampaignSelect;

export type CampaignRow = Prisma.CrmCampaignGetPayload<{ select: typeof campaignSelect }>;

export function campaignViewOf(row: CampaignRow): CrmCampaignView {
    return {
        id: row.id,
        label: row.campaignLabel,
        listId: row.listId,
        listLabel: row.list.listLabel,
        segmentId: row.segmentId,
        segmentLabel: row.segment?.segmentLabel ?? null,
        purposeKey: row.purposeKey,
        channel: row.channel,
        status: row.status,
        version: row.version,
        currentRevisionId: row.currentRevisionId,
        approvedRevisionId: row.approvedRevisionId,
        frozenAt: row.audienceFrozenAt?.toISOString() ?? null,
        recipientCount: row.recipientCount,
        eligibleCount: row.eligibleCount,
        outsideSegmentCount: row.outsideSegmentCount,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
    };
}

export function campaignNotFound(): Error {
    return notFound('Campaign not found.', { reason: 'CRM_CAMPAIGN_NOT_FOUND' });
}

export async function readCampaignInTx(db: PrismaTx, ctx: RequestContext, campaignId: string): Promise<CampaignRow | null> {
    if (!isRecordId(campaignId)) return null;
    return db.crmCampaign.findFirst({ where: { tenantId: ctx.tenantId, id: campaignId }, select: campaignSelect });
}

/** Lock a campaign's row for the rest of the transaction and read it, or 404. */
export async function lockCampaignInTx(db: PrismaTx, ctx: RequestContext, campaignId: string): Promise<CampaignRow> {
    if (!isRecordId(campaignId)) throw campaignNotFound();
    await db.$queryRawUnsafe('SELECT "id" FROM "CrmCampaign" WHERE "tenantId" = $1 AND "id" = $2 FOR UPDATE', ctx.tenantId, campaignId);
    const row = await readCampaignInTx(db, ctx, campaignId);
    if (!row) throw campaignNotFound();
    return row;
}

/** The number the campaign's next decision takes: one after its last. */
export async function nextDecisionNumberInTx(db: PrismaTx, ctx: RequestContext, campaignId: string): Promise<number> {
    const last = await db.crmCampaignDecision.findFirst({
        where: { tenantId: ctx.tenantId, campaignId },
        orderBy: { decisionNumber: 'desc' },
        select: { decisionNumber: true },
    });
    return (last?.decisionNumber ?? 0) + 1;
}

/** A step the campaign's status does not allow. */
export function campaignStepRefused(status: CrmCampaignStatus): ConflictError {
    return new ConflictError('The campaign cannot take that step now.', { reason: 'CRM_CAMPAIGN_STEP_NOT_ALLOWED', status });
}

/** An active segment of the list, or a refusal naming which it is not. */
async function segmentOfList(db: PrismaTx, ctx: RequestContext, listId: string, segmentId: string): Promise<string> {
    const segment = isRecordId(segmentId)
        ? await db.crmSegment.findFirst({ where: { tenantId: ctx.tenantId, id: segmentId }, select: { id: true, listId: true, status: true } })
        : null;
    if (!segment || segment.listId !== listId) {
        throw badRequest('Choose a segment of the campaign’s list.', { reason: 'CRM_CAMPAIGN_SEGMENT', field: 'segmentId' });
    }
    if (segment.status !== 'ACTIVE') {
        throw new ConflictError('That segment was archived.', { reason: 'CRM_SEGMENT_ARCHIVED' });
    }
    return segment.id;
}

/** A marketer opens a draft campaign for a list. */
export async function createCrmCampaign(
    ctx: RequestContext,
    input: { label: string; listId: string; segmentId?: string | null },
): Promise<CrmCampaignView> {
    await assertCrmMarketer(ctx, 'CrmCampaign');
    const label = marketingLabelOf(input.label, 'label');
    return runInTenantContext(ctx, async (db) => {
        const list = await lockListInTx(db, ctx, input.listId);
        if (!list) throw badRequest('Choose a list.', { reason: 'CRM_MARKETING_LIST_NOT_FOUND', field: 'listId' });
        if (list.status === 'ARCHIVED') {
            throw new ConflictError('That list was archived.', { reason: 'CRM_MARKETING_LIST_ARCHIVED' });
        }
        const segmentId = input.segmentId ? await segmentOfList(db, ctx, list.id, input.segmentId) : null;
        const created = await db.crmCampaign.create({
            data: {
                tenantId: ctx.tenantId,
                campaignLabel: label,
                listId: list.id,
                segmentId,
                purposeKey: list.purposeKey,
                channel: list.channel,
                createdByUserId: ctx.userId as string,
            },
            select: campaignSelect,
        });
        await logEvent(db, ctx, {
            action: 'CRM_CAMPAIGN_CREATED',
            entityType: 'CrmCampaign',
            entityId: created.id,
            details: 'Campaign drafted',
            detailsJson: {
                category: 'custom',
                event: 'crm_campaign_created',
                listId: list.id,
                segmentId,
                purposeKey: list.purposeKey,
            },
        });
        return campaignViewOf(created);
    });
}

/**
 * A marketer renames a campaign, changes or clears a draft's segment, or
 * archives it, naming the version read. Archiving is an ARCHIVE decision,
 * allowed from DRAFT, READY, SENT and CANCELLED; it is recorded under the
 * command id `crm-campaign-archive:<campaignId>`, since a campaign is archived
 * once.
 */
export async function updateCrmCampaign(
    ctx: RequestContext,
    campaignId: string,
    input: { expectedVersion: number; label?: string; segmentId?: string | null; archive?: true },
): Promise<CrmCampaignView> {
    await assertCrmMarketer(ctx, 'CrmCampaign', isRecordId(campaignId) ? campaignId : '-');
    const label = input.label === undefined ? undefined : marketingLabelOf(input.label, 'label');
    return runInTenantContext(ctx, async (db) => {
        const before = await lockCampaignInTx(db, ctx, campaignId);
        if (before.status === 'ARCHIVED') {
            throw new ConflictError('An archived campaign cannot be changed.', { reason: 'CRM_CAMPAIGN_ARCHIVED' });
        }
        if (before.version !== input.expectedVersion) throw staleVersion('CrmCampaign', before.version);
        const data: Prisma.CrmCampaignUncheckedUpdateManyInput = {};
        const changed: string[] = [];
        if (label !== undefined && label !== before.campaignLabel) {
            data.campaignLabel = label;
            changed.push('label');
        }
        if (input.segmentId !== undefined) {
            const segmentId = input.segmentId === null ? null : await segmentOfList(db, ctx, before.listId, input.segmentId);
            if (segmentId !== before.segmentId) {
                if (before.status !== 'DRAFT') {
                    throw new ConflictError('A campaign’s segment changes only before its audience is frozen.', {
                        reason: 'CRM_CAMPAIGN_AUDIENCE_FROZEN',
                    });
                }
                data.segmentId = segmentId;
                changed.push('segment');
            }
        }
        if (input.archive === true) {
            const to = campaignStepTo('ARCHIVE', before.status);
            if (to === null) throw campaignStepRefused(before.status);
            await db.crmCampaignDecision.create({
                data: {
                    tenantId: ctx.tenantId,
                    campaignId: before.id,
                    decisionNumber: await nextDecisionNumberInTx(db, ctx, before.id),
                    kind: 'ARCHIVE',
                    fromStatus: before.status,
                    toStatus: to,
                    revisionId: before.currentRevisionId,
                    audienceHash: before.audienceHash,
                    decidedByUserId: ctx.userId as string,
                    commandId: `crm-campaign-archive:${before.id}`,
                    commandFingerprint: campaignArchiveFingerprint(before.id, ctx.userId as string),
                },
                select: { id: true },
            });
            data.status = to;
            changed.push('status');
        }
        if (changed.length === 0) return campaignViewOf(before);
        const moved = await db.crmCampaign.updateMany({
            where: { id: before.id, tenantId: ctx.tenantId, version: before.version },
            data: { ...data, version: { increment: 1 } },
        });
        if (moved.count !== 1) throw staleVersion('CrmCampaign', before.version);
        const after = (await readCampaignInTx(db, ctx, before.id))!;
        await logEvent(db, ctx, {
            action: 'CRM_CAMPAIGN_UPDATED',
            entityType: 'CrmCampaign',
            entityId: after.id,
            details: 'Campaign changed',
            detailsJson: { category: 'custom', event: 'crm_campaign_updated', changedFields: changed, toStatus: after.status },
        });
        return campaignViewOf(after);
    });
}

/** An archive's command fingerprint: who archived which campaign. */
function campaignArchiveFingerprint(campaignId: string, userId: string): string {
    return campaignHashOf({ scope: 'crm-campaign-archive/1', campaignId, userId });
}

/**
 * The workspace's campaigns, newest change first; archived ones only when
 * asked. A marketer or an approver reads them.
 */
export async function listCrmCampaigns(
    ctx: RequestContext,
    query: { status?: CrmCampaignStatus; listId?: string; cursor?: string; limit?: number } = {},
): Promise<{ items: CrmCampaignView[]; nextCursor: string | null }> {
    await assertCrmCampaignReader(ctx);
    if (query.status !== undefined && !(CRM_CAMPAIGN_STATUSES as readonly string[]).includes(query.status)) {
        throw badRequest('Choose a status.', { reason: 'CRM_FIELD_INVALID', field: 'status' });
    }
    const take = Math.max(1, Math.min(CRM_CAMPAIGN_PAGE_MAX, Math.trunc(query.limit ?? 50)));
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.crmCampaign.findMany({
            where: {
                tenantId: ctx.tenantId,
                status: query.status ?? { not: 'ARCHIVED' },
                ...(query.listId !== undefined ? { listId: isRecordId(query.listId) ? query.listId : '-' } : {}),
            },
            orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
            take: take + 1,
            ...(query.cursor && isRecordId(query.cursor) ? { cursor: { id: query.cursor }, skip: 1 } : {}),
            select: campaignSelect,
        });
        const page = rows.slice(0, take);
        const items = page.map(campaignViewOf);
        return { items, nextCursor: rows.length > take ? items[items.length - 1].id : null };
    });
}

/** One campaign, for a marketer or an approver. */
export async function getCrmCampaign(ctx: RequestContext, campaignId: string): Promise<CrmCampaignView> {
    await assertCrmCampaignReader(ctx, isRecordId(campaignId) ? campaignId : '-');
    return runInTenantContext(ctx, async (db) => {
        const row = await readCampaignInTx(db, ctx, campaignId);
        if (!row) throw campaignNotFound();
        return campaignViewOf(row);
    });
}
