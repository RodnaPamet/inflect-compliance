/**
 * The PM module's recipient lists and their people (Islestone module A12g;
 * Islestone's `RecipientListRepository.ts`, sub-phase 2.7e, same licensor).
 * Every query filters by `tenantId` (row-level security also scopes it). A
 * list is never deleted (Islestone's decision 141; `app_user` holds no DELETE
 * on it): it is archived and restored.
 */
import type { Prisma } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { RECIPIENT_LIST_MEMBERS_MAX } from '@/lib/pm/recipient-lists/types';

type Ctx = Pick<RequestContext, 'tenantId' | 'userId'>;

/** One scope's lists on one read: far beyond a real workspace's or project's. */
export const RECIPIENT_LISTS_TAKE = 200;
/** The lists usable across every visible project (the intake settings' pickers). */
export const RECIPIENT_LISTS_USABLE_TAKE = 2_000;

const recipientListSelect = {
    id: true,
    projectId: true,
    name: true,
    description: true,
    archivedAt: true,
    createdAt: true,
    updatedAt: true,
} satisfies Prisma.RecipientListSelect;

export type RecipientListRow = Prisma.RecipientListGetPayload<{ select: typeof recipientListSelect }>;

/** Which lists a read returns: the workspace's own, one project's own, or those usable on the items of these projects. */
export type RecipientListScope = { kind: 'workspace' } | { kind: 'project'; projectId: string } | { kind: 'usable'; projectIds: readonly string[] };

function scopeWhere(scope: RecipientListScope): Prisma.RecipientListWhereInput {
    switch (scope.kind) {
        case 'workspace':
            return { projectId: null };
        case 'project':
            return { projectId: scope.projectId };
        case 'usable':
            return { OR: [{ projectId: null }, { projectId: { in: [...scope.projectIds] } }] };
    }
}

export class RecipientListRepository {
    static async list(db: PrismaTx, ctx: Ctx, scope: RecipientListScope, opts: { includeArchived?: boolean } = {}): Promise<RecipientListRow[]> {
        return db.recipientList.findMany({
            where: { tenantId: ctx.tenantId, ...scopeWhere(scope), ...(opts.includeArchived ? {} : { archivedAt: null }) },
            orderBy: [{ projectId: { sort: 'asc', nulls: 'first' } }, { name: 'asc' }, { id: 'asc' }],
            take: scope.kind === 'usable' ? RECIPIENT_LISTS_USABLE_TAKE : RECIPIENT_LISTS_TAKE,
            select: recipientListSelect,
        });
    }

    static async getById(db: PrismaTx, ctx: Ctx, id: string): Promise<RecipientListRow | null> {
        return db.recipientList.findFirst({ where: { id, tenantId: ctx.tenantId }, select: recipientListSelect });
    }

    /** Serialise the writes that name a list in one scope (a name is unique in it), for the transaction. */
    static async lockScope(db: PrismaTx, ctx: Ctx, projectId: string | null): Promise<void> {
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pm-recipient-lists:${ctx.tenantId}:${projectId ?? '-'}`}))`;
    }

    static async nameTaken(db: PrismaTx, ctx: Ctx, projectId: string | null, name: string, exceptId?: string): Promise<boolean> {
        const hit = await db.recipientList.findFirst({
            where: { tenantId: ctx.tenantId, projectId, name, ...(exceptId ? { id: { not: exceptId } } : {}) },
            select: { id: true },
        });
        return hit !== null;
    }

    static async create(db: PrismaTx, ctx: Ctx, data: { projectId: string | null; name: string; description: string | null }): Promise<RecipientListRow> {
        return db.recipientList.create({ data: { tenantId: ctx.tenantId, createdById: ctx.userId, ...data }, select: recipientListSelect });
    }

    static async update(db: PrismaTx, ctx: Ctx, id: string, data: { name?: string; description?: string | null; archivedAt?: Date | null }): Promise<RecipientListRow> {
        const { count } = await db.recipientList.updateMany({ where: { id, tenantId: ctx.tenantId }, data });
        const row = count === 1 ? await RecipientListRepository.getById(db, ctx, id) : null;
        if (!row) throw new Error('recipient list update matched no row');
        return row;
    }

    /** The people on each of `listIds`, as stored. */
    static async listMembers(db: PrismaTx, ctx: Ctx, listIds: readonly string[]): Promise<Array<{ listId: string; userId: string }>> {
        if (listIds.length === 0) return [];
        return db.recipientListMember.findMany({
            where: { tenantId: ctx.tenantId, listId: { in: [...listIds] } },
            orderBy: [{ listId: 'asc' }, { createdAt: 'asc' }, { userId: 'asc' }],
            take: listIds.length * RECIPIENT_LIST_MEMBERS_MAX,
            select: { listId: true, userId: true },
        });
    }

    /** Of `ids`, the lists that exist, by id (A13e: the lists a review step names, asked in one read). */
    static async byIds(db: PrismaTx, ctx: Ctx, ids: readonly string[]): Promise<Map<string, RecipientListRow>> {
        if (ids.length === 0) return new Map();
        const rows = await db.recipientList.findMany({ where: { tenantId: ctx.tenantId, id: { in: [...ids] } }, take: ids.length, select: recipientListSelect });
        return new Map(rows.map((r) => [r.id, r]));
    }

    /** The people on those of `listIds` that are live and the workspace's (or `projectId`'s, when one is named), first added first. */
    static async listLiveMembers(db: PrismaTx, ctx: Ctx, listIds: readonly string[], projectId: string | null): Promise<Array<{ listId: string; userId: string }>> {
        if (listIds.length === 0) return [];
        return db.recipientListMember.findMany({
            where: { tenantId: ctx.tenantId, listId: { in: [...listIds] }, list: { archivedAt: null, OR: [{ projectId: null }, ...(projectId ? [{ projectId }] : [])] } },
            orderBy: [{ createdAt: 'asc' }, { userId: 'asc' }],
            take: listIds.length * RECIPIENT_LIST_MEMBERS_MAX,
            select: { listId: true, userId: true },
        });
    }

    static async addMembers(db: PrismaTx, ctx: Ctx, listId: string, userIds: readonly string[]): Promise<void> {
        if (userIds.length === 0) return;
        await db.recipientListMember.createMany({ data: userIds.map((userId) => ({ tenantId: ctx.tenantId, listId, userId, addedById: ctx.userId })), skipDuplicates: true });
    }

    static async removeMembers(db: PrismaTx, ctx: Ctx, listId: string, userIds: readonly string[]): Promise<void> {
        if (userIds.length === 0) return;
        await db.recipientListMember.deleteMany({ where: { tenantId: ctx.tenantId, listId, userId: { in: [...userIds] } } });
    }
}
