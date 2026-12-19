/**
 * The PM module's project templates (Islestone module A7c2; Islestone's
 * `TemplateRepository.ts` project-template half, same licensor). Every query
 * filters by `tenantId` (row-level security also scopes it).
 * `ProjectTemplate.contentJson` is encrypted and decrypted by the encryption
 * extension (manifest); this layer sees plaintext. No live view shows
 * templates, so their writes record no change notice.
 */
import type { Prisma } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { PROJECT_TEMPLATE_CONTENT_VERSION } from '@/lib/pm/work-items/templates';

type Ctx = Pick<RequestContext, 'tenantId'>;

/** A workspace's project templates on one read: far beyond a real workspace's. */
export const PROJECT_TEMPLATES_TAKE = 200;

const listSelect = { id: true, name: true, archivedAt: true, createdAt: true } satisfies Prisma.ProjectTemplateSelect;

export type ProjectTemplateListRow = Prisma.ProjectTemplateGetPayload<{ select: typeof listSelect }>;

export class ProjectTemplateRepository {
    static async list(db: PrismaTx, ctx: Ctx, opts: { includeArchived?: boolean } = {}): Promise<ProjectTemplateListRow[]> {
        return db.projectTemplate.findMany({
            where: { tenantId: ctx.tenantId, ...(opts.includeArchived ? {} : { archivedAt: null }) },
            orderBy: [{ sortKey: 'asc' }, { id: 'asc' }],
            take: PROJECT_TEMPLATES_TAKE,
            select: listSelect,
        });
    }

    /** The same list with each template's content (a manager's list counts what each holds). */
    static async listWithContent(db: PrismaTx, ctx: Ctx, opts: { includeArchived?: boolean } = {}) {
        return db.projectTemplate.findMany({
            where: { tenantId: ctx.tenantId, ...(opts.includeArchived ? {} : { archivedAt: null }) },
            orderBy: [{ sortKey: 'asc' }, { id: 'asc' }],
            take: PROJECT_TEMPLATES_TAKE,
            select: { ...listSelect, contentJson: true },
        });
    }

    static async getById(db: PrismaTx, ctx: Ctx, id: string) {
        return db.projectTemplate.findFirst({ where: { id, tenantId: ctx.tenantId }, select: { ...listSelect, contentJson: true } });
    }

    static async nameTaken(db: PrismaTx, ctx: Ctx, name: string, exceptId?: string): Promise<boolean> {
        const hit = await db.projectTemplate.findFirst({ where: { tenantId: ctx.tenantId, name, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { id: true } });
        return hit !== null;
    }

    static async lastSortKey(db: PrismaTx, ctx: Ctx): Promise<string | null> {
        const last = await db.projectTemplate.findFirst({ where: { tenantId: ctx.tenantId }, orderBy: { sortKey: 'desc' }, select: { sortKey: true } });
        return last?.sortKey ?? null;
    }

    /** Serialise the workspace's template saves and renames (the name and the order). */
    static async lockSaves(db: PrismaTx, ctx: Ctx): Promise<void> {
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pm-project-templates:${ctx.tenantId}`}))`;
    }

    static async create(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId' | 'userId'>, data: { name: string; contentJson: string; sortKey: string }): Promise<ProjectTemplateListRow> {
        return db.projectTemplate.create({
            data: { tenantId: ctx.tenantId, createdByUserId: ctx.userId, contentVersion: PROJECT_TEMPLATE_CONTENT_VERSION, ...data },
            select: listSelect,
        });
    }

    static async update(db: PrismaTx, ctx: Ctx, id: string, data: { name?: string; archivedAt?: Date | null }): Promise<number> {
        return (await db.projectTemplate.updateMany({ where: { id, tenantId: ctx.tenantId }, data })).count;
    }

    static async delete(db: PrismaTx, ctx: Ctx, id: string): Promise<number> {
        return (await db.projectTemplate.deleteMany({ where: { id, tenantId: ctx.tenantId } })).count;
    }
}
