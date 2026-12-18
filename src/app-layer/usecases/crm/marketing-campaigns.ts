/**
 * CRM campaigns (Inflect Business P09.1): a marketer names a list, and
 * optionally one of its segments, for the list's purpose and channel, which
 * the campaign copies and never changes (trigger `crm_campaign_guard`). In
 * this phase a campaign is a DRAFT whose audience is read
 * (`readCrmCampaignAudience`); its message, approval and sending are P09.2's.
 * Every change names the version read; ARCHIVED is final.
 */
import type { CrmCampaignStatus, CrmContactChannel, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { assertCrmMarketer, isRecordId } from './policy';
import { staleVersion } from './records';
import { lockListInTx, marketingLabelOf } from './marketing-lists';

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
    createdAt: string;
    updatedAt: string;
}

const campaignSelect = {
    id: true,
    campaignLabel: true,
    listId: true,
    segmentId: true,
    purposeKey: true,
    channel: true,
    status: true,
    version: true,
    createdAt: true,
    updatedAt: true,
    list: { select: { listLabel: true } },
    segment: { select: { segmentLabel: true } },
} satisfies Prisma.CrmCampaignSelect;

type CampaignRow = Prisma.CrmCampaignGetPayload<{ select: typeof campaignSelect }>;

function viewOf(row: CampaignRow): CrmCampaignView {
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
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
    };
}

function campaignNotFound(): Error {
    return notFound('Campaign not found.', { reason: 'CRM_CAMPAIGN_NOT_FOUND' });
}

async function readCampaignInTx(db: PrismaTx, ctx: RequestContext, campaignId: string): Promise<CampaignRow | null> {
    if (!isRecordId(campaignId)) return null;
    return db.crmCampaign.findFirst({ where: { tenantId: ctx.tenantId, id: campaignId }, select: campaignSelect });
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
        return viewOf(created);
    });
}

/**
 * A marketer renames a draft, changes or clears its segment, or archives it,
 * naming the version read.
 */
export async function updateCrmCampaign(
    ctx: RequestContext,
    campaignId: string,
    input: { expectedVersion: number; label?: string; segmentId?: string | null; archive?: true },
): Promise<CrmCampaignView> {
    await assertCrmMarketer(ctx, 'CrmCampaign', isRecordId(campaignId) ? campaignId : '-');
    const label = input.label === undefined ? undefined : marketingLabelOf(input.label, 'label');
    return runInTenantContext(ctx, async (db) => {
        if (isRecordId(campaignId)) {
            await db.$queryRawUnsafe('SELECT "id" FROM "CrmCampaign" WHERE "tenantId" = $1 AND "id" = $2 FOR UPDATE', ctx.tenantId, campaignId);
        }
        const before = await readCampaignInTx(db, ctx, campaignId);
        if (!before) throw campaignNotFound();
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
                data.segmentId = segmentId;
                changed.push('segment');
            }
        }
        if (input.archive === true) {
            data.status = 'ARCHIVED';
            changed.push('status');
        }
        if (changed.length === 0) return viewOf(before);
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
        return viewOf(after);
    });
}

/** The workspace's campaigns, newest change first; archived ones only when asked. */
export async function listCrmCampaigns(
    ctx: RequestContext,
    query: { status?: CrmCampaignStatus; listId?: string; cursor?: string; limit?: number } = {},
): Promise<{ items: CrmCampaignView[]; nextCursor: string | null }> {
    await assertCrmMarketer(ctx, 'CrmCampaign');
    if (query.status !== undefined && query.status !== 'DRAFT' && query.status !== 'ARCHIVED') {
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
        const items = page.map(viewOf);
        return { items, nextCursor: rows.length > take ? items[items.length - 1].id : null };
    });
}

/** One campaign. */
export async function getCrmCampaign(ctx: RequestContext, campaignId: string): Promise<CrmCampaignView> {
    await assertCrmMarketer(ctx, 'CrmCampaign', isRecordId(campaignId) ? campaignId : '-');
    return runInTenantContext(ctx, async (db) => {
        const row = await readCampaignInTx(db, ctx, campaignId);
        if (!row) throw campaignNotFound();
        return viewOf(row);
    });
}
