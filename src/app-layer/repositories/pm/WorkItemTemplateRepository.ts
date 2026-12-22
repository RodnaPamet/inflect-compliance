/**
 * The PM module's item templates (Islestone module A7c; Islestone's
 * `TemplateRepository.ts` item-template half, same licensor). Every query
 * filters by `tenantId` (row-level security also scopes it).
 * `WorkItemTemplate.description` and `.descriptionJson` are encrypted and
 * decrypted by the encryption extension (manifest); this layer sees plaintext.
 * No live view shows templates, so their writes record no change notice.
 */
import type { Prisma, WorkItemPriority } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';

type Ctx = Pick<RequestContext, 'tenantId'>;

/** A project's item templates on one read: far beyond a real project's. */
export const ITEM_TEMPLATES_PER_PROJECT_TAKE = 200;

export const workItemTemplateSelect = {
    id: true,
    projectId: true,
    name: true,
    title: true,
    description: true,
    descriptionJson: true,
    typeId: true,
    priority: true,
    assigneeId: true,
    dueInDays: true,
    estimatePoints: true,
    estimateMinutes: true,
    customFieldValuesJson: true,
    subItemsJson: true,
    sortKey: true,
    archivedAt: true,
    labels: { select: { labelId: true }, orderBy: { labelId: 'asc' } },
} satisfies Prisma.WorkItemTemplateSelect;

export type WorkItemTemplateRow = Prisma.WorkItemTemplateGetPayload<{ select: typeof workItemTemplateSelect }>;

/** The columns a save writes. */
export interface WorkItemTemplateColumns {
    name: string;
    title: string;
    /** The description's plain-text projection, written with its document. */
    description: string | null;
    /** The description's item-text document, encrypted; written with its projection. */
    descriptionJson: string | null;
    typeId: string | null;
    priority: WorkItemPriority;
    assigneeId: string | null;
    dueInDays: number | null;
    /** The new item's estimate (A19a): at most one set, the column of the project's team's unit at the save. */
    estimatePoints?: number | null;
    estimateMinutes?: number | null;
    customFieldValuesJson: Prisma.InputJsonValue | typeof Prisma.DbNull;
    subItemsJson: Prisma.InputJsonValue | typeof Prisma.DbNull;
}

export class WorkItemTemplateRepository {
    static async list(db: PrismaTx, ctx: Ctx, projectId: string, opts: { includeArchived?: boolean } = {}): Promise<WorkItemTemplateRow[]> {
        return db.workItemTemplate.findMany({
            where: { tenantId: ctx.tenantId, projectId, ...(opts.includeArchived ? {} : { archivedAt: null }) },
            orderBy: [{ sortKey: 'asc' }, { id: 'asc' }],
            take: ITEM_TEMPLATES_PER_PROJECT_TAKE,
            select: workItemTemplateSelect,
        });
    }

    /** Lock one item template's row for a write that may name a person (the row, then the membership). */
    static async lock(db: PrismaTx, ctx: Ctx, id: string): Promise<boolean> {
        const rows = await db.$queryRaw<Array<{ id: string }>>`
            SELECT "id" FROM "pm"."WorkItemTemplate" WHERE "id" = ${id} AND "tenantId" = ${ctx.tenantId} FOR UPDATE`;
        return rows.length === 1;
    }

    static async getById(db: PrismaTx, ctx: Ctx, id: string): Promise<WorkItemTemplateRow | null> {
        return db.workItemTemplate.findFirst({ where: { id, tenantId: ctx.tenantId }, select: workItemTemplateSelect });
    }

    static async nameTaken(db: PrismaTx, ctx: Ctx, projectId: string, name: string, exceptId?: string): Promise<boolean> {
        const hit = await db.workItemTemplate.findFirst({
            where: { tenantId: ctx.tenantId, projectId, name, ...(exceptId ? { id: { not: exceptId } } : {}) },
            select: { id: true },
        });
        return hit !== null;
    }

    static async lastSortKey(db: PrismaTx, ctx: Ctx, projectId: string): Promise<string | null> {
        const last = await db.workItemTemplate.findFirst({ where: { tenantId: ctx.tenantId, projectId }, orderBy: { sortKey: 'desc' }, select: { sortKey: true } });
        return last?.sortKey ?? null;
    }

    /** The template next to `anchor` on `side`, other than `exceptId` (the one being moved). */
    static async neighbour(db: PrismaTx, ctx: Ctx, projectId: string, anchor: { sortKey: string }, side: 'after' | 'before', exceptId: string) {
        return db.workItemTemplate.findFirst({
            where: { tenantId: ctx.tenantId, projectId, id: { not: exceptId }, sortKey: side === 'after' ? { gt: anchor.sortKey } : { lt: anchor.sortKey } },
            orderBy: { sortKey: side === 'after' ? 'asc' : 'desc' },
            select: { id: true, sortKey: true },
        });
    }

    static async create(
        db: PrismaTx,
        ctx: Pick<RequestContext, 'tenantId' | 'userId'>,
        data: WorkItemTemplateColumns & { projectId: string; sortKey: string; labelIds: readonly string[] },
    ): Promise<WorkItemTemplateRow> {
        const { labelIds, ...rest } = data;
        const row = await db.workItemTemplate.create({ data: { tenantId: ctx.tenantId, createdByUserId: ctx.userId, ...rest }, select: { id: true } });
        if (labelIds.length > 0) {
            await db.workItemTemplateLabel.createMany({ data: labelIds.map((labelId) => ({ tenantId: ctx.tenantId, templateId: row.id, labelId })) });
        }
        return (await WorkItemTemplateRepository.getById(db, ctx, row.id))!;
    }

    static async update(
        db: PrismaTx,
        ctx: Ctx,
        id: string,
        data: Partial<WorkItemTemplateColumns> & { sortKey?: string; archivedAt?: Date | null },
        labelIds?: readonly string[],
    ): Promise<number> {
        const r = await db.workItemTemplate.updateMany({ where: { id, tenantId: ctx.tenantId }, data });
        if (labelIds !== undefined) {
            await db.workItemTemplateLabel.deleteMany({ where: { tenantId: ctx.tenantId, templateId: id } });
            if (labelIds.length > 0) {
                await db.workItemTemplateLabel.createMany({ data: labelIds.map((labelId) => ({ tenantId: ctx.tenantId, templateId: id, labelId })) });
            }
        }
        return r.count;
    }

    static async delete(db: PrismaTx, ctx: Ctx, id: string): Promise<number> {
        return (await db.workItemTemplate.deleteMany({ where: { id, tenantId: ctx.tenantId } })).count;
    }
}
