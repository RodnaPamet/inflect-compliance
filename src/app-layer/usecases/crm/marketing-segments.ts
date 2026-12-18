/**
 * CRM marketing segments (Inflect Business P09.1): a saved narrowing of one
 * list, by account status, language and when people were added
 * (`CrmSegmentRules`). Rules are read strictly on the way in and again on the
 * way out (`parseSegmentRules`): a stored rule that no longer reads is never
 * applied as "everybody". A segment's list never changes; every change names
 * the version read; ARCHIVED is final and refused while a draft campaign
 * uses it.
 */
import type { CrmMarketingRecordStatus, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { parseSegmentRules, type CrmSegmentRules } from '@/lib/crm/marketing-audience';
import { assertCrmMarketer, isRecordId } from './policy';
import { staleVersion } from './records';
import { lockListInTx, marketingLabelOf } from './marketing-lists';

export const CRM_SEGMENT_PAGE_MAX = 100;

export interface CrmSegmentView {
    id: string;
    listId: string;
    label: string;
    /** Null when the stored rules no longer read: such a segment is refused by every audience. */
    rules: CrmSegmentRules | null;
    status: CrmMarketingRecordStatus;
    version: number;
    createdAt: string;
    updatedAt: string;
}

const segmentSelect = {
    id: true,
    listId: true,
    segmentLabel: true,
    rulesJson: true,
    status: true,
    version: true,
    createdAt: true,
    updatedAt: true,
} satisfies Prisma.CrmSegmentSelect;

type SegmentRow = Prisma.CrmSegmentGetPayload<{ select: typeof segmentSelect }>;

function viewOf(row: SegmentRow): CrmSegmentView {
    return {
        id: row.id,
        listId: row.listId,
        label: row.segmentLabel,
        rules: parseSegmentRules(row.rulesJson),
        status: row.status,
        version: row.version,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
    };
}

function rulesOf(value: unknown): CrmSegmentRules {
    const rules = parseSegmentRules(value);
    if (!rules) {
        throw badRequest('These segment rules cannot be read.', { reason: 'CRM_SEGMENT_RULES_INVALID', field: 'rules' });
    }
    return rules;
}

function segmentNotFound(): Error {
    return notFound('Segment not found.', { reason: 'CRM_SEGMENT_NOT_FOUND' });
}

async function readSegmentInTx(db: PrismaTx, ctx: RequestContext, segmentId: string): Promise<SegmentRow | null> {
    if (!isRecordId(segmentId)) return null;
    return db.crmSegment.findFirst({ where: { tenantId: ctx.tenantId, id: segmentId }, select: segmentSelect });
}

/** A marketer saves a segment of a list. */
export async function createCrmSegment(
    ctx: RequestContext,
    listId: string,
    input: { label: string; rules: unknown },
): Promise<CrmSegmentView> {
    await assertCrmMarketer(ctx, 'CrmMarketingList', isRecordId(listId) ? listId : '-');
    const label = marketingLabelOf(input.label, 'label');
    const rules = rulesOf(input.rules);
    return runInTenantContext(ctx, async (db) => {
        const list = await lockListInTx(db, ctx, listId);
        if (!list) throw notFound('List not found.', { reason: 'CRM_MARKETING_LIST_NOT_FOUND' });
        if (list.status === 'ARCHIVED') {
            throw new ConflictError('An archived list takes no new segment.', { reason: 'CRM_MARKETING_LIST_ARCHIVED' });
        }
        const row = await db.crmSegment.create({
            data: {
                tenantId: ctx.tenantId,
                listId: list.id,
                segmentLabel: label,
                rulesJson: rules as unknown as Prisma.InputJsonValue,
                createdByUserId: ctx.userId as string,
            },
            select: segmentSelect,
        });
        await logEvent(db, ctx, {
            action: 'CRM_SEGMENT_CREATED',
            entityType: 'CrmSegment',
            entityId: row.id,
            details: 'Marketing segment created',
            detailsJson: { category: 'custom', event: 'crm_segment_created', listId: list.id, ruleKeys: Object.keys(rules).sort() },
        });
        return viewOf(row);
    });
}

/** A marketer changes a segment's name or rules, or archives it, naming the version read. */
export async function updateCrmSegment(
    ctx: RequestContext,
    segmentId: string,
    input: { expectedVersion: number; label?: string; rules?: unknown; archive?: true },
): Promise<CrmSegmentView> {
    await assertCrmMarketer(ctx, 'CrmSegment', isRecordId(segmentId) ? segmentId : '-');
    const data: Prisma.CrmSegmentUpdateManyMutationInput = {};
    const label = input.label === undefined ? undefined : marketingLabelOf(input.label, 'label');
    const rules = input.rules === undefined ? undefined : rulesOf(input.rules);
    return runInTenantContext(ctx, async (db) => {
        if (isRecordId(segmentId)) {
            await db.$queryRawUnsafe('SELECT "id" FROM "CrmSegment" WHERE "tenantId" = $1 AND "id" = $2 FOR UPDATE', ctx.tenantId, segmentId);
        }
        const before = await readSegmentInTx(db, ctx, segmentId);
        if (!before) throw segmentNotFound();
        if (before.status === 'ARCHIVED') {
            throw new ConflictError('An archived segment cannot be changed.', { reason: 'CRM_SEGMENT_ARCHIVED' });
        }
        if (before.version !== input.expectedVersion) throw staleVersion('CrmSegment', before.version);
        const changed: string[] = [];
        if (label !== undefined && label !== before.segmentLabel) {
            data.segmentLabel = label;
            changed.push('label');
        }
        if (rules !== undefined && JSON.stringify(rules) !== JSON.stringify(before.rulesJson)) {
            data.rulesJson = rules as unknown as Prisma.InputJsonValue;
            changed.push('rules');
        }
        if (input.archive === true) {
            const inUse = await db.crmCampaign.count({ where: { tenantId: ctx.tenantId, segmentId: before.id, status: { not: 'ARCHIVED' } } });
            if (inUse > 0) {
                throw new ConflictError('A campaign still uses this segment. Change or archive the campaign first.', {
                    reason: 'CRM_SEGMENT_IN_USE',
                });
            }
            data.status = 'ARCHIVED';
            changed.push('status');
        }
        if (changed.length === 0) return viewOf(before);
        const moved = await db.crmSegment.updateMany({
            where: { id: before.id, tenantId: ctx.tenantId, version: before.version },
            data: { ...data, version: { increment: 1 } },
        });
        if (moved.count !== 1) throw staleVersion('CrmSegment', before.version);
        const after = (await readSegmentInTx(db, ctx, before.id))!;
        await logEvent(db, ctx, {
            action: 'CRM_SEGMENT_UPDATED',
            entityType: 'CrmSegment',
            entityId: after.id,
            details: 'Marketing segment changed',
            detailsJson: { category: 'custom', event: 'crm_segment_updated', changedFields: changed, toStatus: after.status },
        });
        return viewOf(after);
    });
}

/** A list's segments, by name; archived ones only when asked. */
export async function listCrmSegments(
    ctx: RequestContext,
    listId: string,
    query: { status?: CrmMarketingRecordStatus } = {},
): Promise<{ items: CrmSegmentView[] }> {
    await assertCrmMarketer(ctx, 'CrmMarketingList', isRecordId(listId) ? listId : '-');
    if (query.status !== undefined && query.status !== 'ACTIVE' && query.status !== 'ARCHIVED') {
        throw badRequest('Choose a status.', { reason: 'CRM_FIELD_INVALID', field: 'status' });
    }
    if (!isRecordId(listId)) throw notFound('List not found.', { reason: 'CRM_MARKETING_LIST_NOT_FOUND' });
    return runInTenantContext(ctx, async (db) => {
        const list = await db.crmMarketingList.findFirst({ where: { tenantId: ctx.tenantId, id: listId }, select: { id: true } });
        if (!list) throw notFound('List not found.', { reason: 'CRM_MARKETING_LIST_NOT_FOUND' });
        const rows = await db.crmSegment.findMany({
            where: { tenantId: ctx.tenantId, listId: list.id, status: query.status ?? 'ACTIVE' },
            orderBy: [{ segmentLabel: 'asc' }, { id: 'asc' }],
            take: CRM_SEGMENT_PAGE_MAX,
            select: segmentSelect,
        });
        return { items: rows.map(viewOf) };
    });
}

/** One segment. */
export async function getCrmSegment(ctx: RequestContext, segmentId: string): Promise<CrmSegmentView> {
    await assertCrmMarketer(ctx, 'CrmSegment', isRecordId(segmentId) ? segmentId : '-');
    return runInTenantContext(ctx, async (db) => {
        const row = await readSegmentInTx(db, ctx, segmentId);
        if (!row) throw segmentNotFound();
        return viewOf(row);
    });
}
