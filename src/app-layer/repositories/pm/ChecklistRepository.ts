/**
 * The PM module's checklists and their versions (Islestone module A33a;
 * Islestone's `ChecklistRepository.ts`, sub-phase 4.5a, same licensor; its owner
 * decision 468). Every query filters by `tenantId` (row-level security also
 * scopes it). A checklist is archived and restored, never deleted; a version is
 * written whole in one transaction and never changed (`app_user` holds no DELETE
 * on any of the four tables, and the trigger `checklist_version_frozen` refuses
 * every UPDATE of a version row but the key rotations' re-wrap).
 */
import type { Prisma } from '@prisma/client';

import type { PrismaTx } from '@/lib/db-context';
import { recordNotice } from '@/lib/pm/live/collector';
import { CHECKLIST_CHECKS_MAX, CHECKLIST_SECTIONS_MAX } from '@/lib/pm/checklists/types';
import type { PlannedVersion } from '@/app-layer/domain/pm/checklist-version';
import type { RequestContext } from '@/app-layer/types';

type Ctx = Pick<RequestContext, 'tenantId' | 'userId'>;

/** One read of checklists: far beyond a real workspace's. */
export const CHECKLISTS_TAKE = 500;
/** One checklist's versions in the versions list, newest first. */
export const CHECKLIST_VERSIONS_TAKE = 200;

export const checklistSelect = {
    id: true,
    projectId: true,
    name: true,
    currentVersionNumber: true,
    recipientListId: true,
    archivedAt: true,
    createdByUserId: true,
    createdAt: true,
    updatedAt: true,
} satisfies Prisma.ChecklistSelect;

export type ChecklistRow = Prisma.ChecklistGetPayload<{ select: typeof checklistSelect }>;

const versionSelect = {
    id: true,
    number: true,
    name: true,
    description: true,
    contentHash: true,
    createdByUserId: true,
    createdAt: true,
} satisfies Prisma.ChecklistVersionSelect;

export type ChecklistVersionRow = Prisma.ChecklistVersionGetPayload<{ select: typeof versionSelect }>;

const sectionSelect = {
    id: true,
    sectionKey: true,
    position: true,
    title: true,
    signOffRequired: true,
    defaultSignerUserId: true,
    contentHash: true,
} satisfies Prisma.ChecklistSectionSelect;

const checkSelect = {
    sectionId: true,
    checkKey: true,
    position: true,
    title: true,
    guidanceText: true,
    evidenceRequired: true,
    failNeedsWorkItem: true,
    notApplicableAllowed: true,
    workItemTypeId: true,
} satisfies Prisma.ChecklistCheckSelect;

export type ChecklistSectionRow = Prisma.ChecklistSectionGetPayload<{ select: typeof sectionSelect }>;
export type ChecklistCheckRow = Prisma.ChecklistCheckGetPayload<{ select: typeof checkSelect }>;

export interface ChecklistVersionContentRows {
    version: ChecklistVersionRow;
    sections: ChecklistSectionRow[];
    checks: ChecklistCheckRow[];
}

/** Which checklists a list read returns. */
export type ChecklistScope =
    /** The workspace's own. */
    | { kind: 'workspace' }
    /** One project's own. */
    | { kind: 'project'; projectId: string }
    /** The workspace's and these (visible) projects'. */
    | { kind: 'readable'; projectIds: readonly string[] };

function scopeWhere(scope: ChecklistScope): Prisma.ChecklistWhereInput {
    switch (scope.kind) {
        case 'workspace':
            return { projectId: null };
        case 'project':
            return { projectId: scope.projectId };
        case 'readable':
            return { OR: [{ projectId: null }, { projectId: { in: [...scope.projectIds] } }] };
    }
}

/** The content-free notice of a changed checklist (A28). */
function checklistNotice(row: { id: string; projectId: string | null }) {
    return { kind: 'checklist' as const, op: 'upsert' as const, id: row.id, ...(row.projectId ? { projectId: row.projectId } : {}) };
}

export class ChecklistRepository {
    static async list(db: PrismaTx, ctx: Ctx, scope: ChecklistScope, opts: { includeArchived?: boolean } = {}): Promise<ChecklistRow[]> {
        return db.checklist.findMany({
            where: { tenantId: ctx.tenantId, ...scopeWhere(scope), ...(opts.includeArchived ? {} : { archivedAt: null }) },
            orderBy: [{ projectId: { sort: 'asc', nulls: 'first' } }, { name: 'asc' }, { id: 'asc' }],
            take: CHECKLISTS_TAKE,
            select: checklistSelect,
        });
    }

    static async getById(db: PrismaTx, ctx: Ctx, id: string): Promise<ChecklistRow | null> {
        return db.checklist.findFirst({ where: { id, tenantId: ctx.tenantId }, select: checklistSelect });
    }

    /** The checklist's row, locked for this transaction (a save's `If-Match` and archive race on it). */
    static async lockById(db: PrismaTx, ctx: Ctx, id: string): Promise<boolean> {
        const rows = await db.$queryRaw<Array<{ id: string }>>`
            SELECT "id" FROM "pm"."Checklist" WHERE "id" = ${id} AND "tenantId" = ${ctx.tenantId} FOR UPDATE`;
        return rows.length === 1;
    }

    /**
     * Serialise the writes that name a checklist in one scope (a name is
     * unique in it): one advisory lock per workspace or project.
     */
    static async lockScope(db: PrismaTx, ctx: Ctx, projectId: string | null): Promise<void> {
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pm-checklists:${ctx.tenantId}:${projectId ?? '-'}`}))`;
    }

    static async nameTaken(db: PrismaTx, ctx: Ctx, projectId: string | null, name: string, exceptId?: string): Promise<boolean> {
        const hit = await db.checklist.findFirst({
            where: { tenantId: ctx.tenantId, projectId, name, ...(exceptId ? { id: { not: exceptId } } : {}) },
            select: { id: true },
        });
        return hit !== null;
    }

    static async create(db: PrismaTx, ctx: Ctx, data: { projectId: string | null; name: string; recipientListId: string | null }): Promise<ChecklistRow> {
        const row = await db.checklist.create({
            data: { tenantId: ctx.tenantId, projectId: data.projectId, name: data.name, recipientListId: data.recipientListId, createdByUserId: ctx.userId },
            select: checklistSelect,
        });
        recordNotice(db, ctx.tenantId, checklistNotice(row));
        return row;
    }

    static async update(
        db: PrismaTx,
        ctx: Ctx,
        id: string,
        data: { name?: string; currentVersionNumber?: number; recipientListId?: string | null; archivedAt?: Date | null; archivedByUserId?: string | null },
    ): Promise<ChecklistRow> {
        const { count } = await db.checklist.updateMany({ where: { id, tenantId: ctx.tenantId }, data });
        if (count !== 1) throw new Error('checklist update matched no row');
        const row = (await ChecklistRepository.getById(db, ctx, id))!;
        // A save, a rename, an archive or a restore: every list of checklists reads again.
        recordNotice(db, ctx.tenantId, checklistNotice(row));
        return row;
    }

    /** Write one version whole: the version, its sections, then its checks. */
    static async insertVersion(db: PrismaTx, ctx: Ctx, checklistId: string, number: number, plan: PlannedVersion): Promise<ChecklistVersionRow> {
        const version = await db.checklistVersion.create({
            data: {
                tenantId: ctx.tenantId,
                checklistId,
                number,
                name: plan.name,
                description: plan.description,
                contentHash: plan.contentHash,
                createdByUserId: ctx.userId,
            },
            select: versionSelect,
        });
        const sections = await db.checklistSection.createManyAndReturn({
            data: plan.sections.map((s) => ({
                tenantId: ctx.tenantId,
                versionId: version.id,
                sectionKey: s.sectionKey,
                position: s.position,
                title: s.title,
                signOffRequired: s.signOffRequired,
                defaultSignerUserId: s.defaultSignerUserId,
                contentHash: s.contentHash,
            })),
            select: { id: true, sectionKey: true },
        });
        const idOf = new Map(sections.map((s) => [s.sectionKey, s.id]));
        await db.checklistCheck.createMany({
            data: plan.sections.flatMap((s) =>
                s.checks.map((c) => ({
                    tenantId: ctx.tenantId,
                    versionId: version.id,
                    sectionId: idOf.get(s.sectionKey)!,
                    checkKey: c.checkKey,
                    position: c.position,
                    title: c.title,
                    guidanceText: c.guidance,
                    evidenceRequired: c.evidenceRequired,
                    failNeedsWorkItem: c.failNeedsWorkItem,
                    notApplicableAllowed: c.notApplicableAllowed,
                    workItemTypeId: c.workItemTypeId,
                })),
            ),
        });
        return version;
    }

    /** One version of a checklist with its sections and checks, in order (three statements, each bounded). */
    static async getVersionContent(db: PrismaTx, ctx: Ctx, checklistId: string, number: number): Promise<ChecklistVersionContentRows | null> {
        const version = await db.checklistVersion.findFirst({ where: { tenantId: ctx.tenantId, checklistId, number }, select: versionSelect });
        if (!version) return null;
        const sections = await db.checklistSection.findMany({
            where: { tenantId: ctx.tenantId, versionId: version.id },
            orderBy: { position: 'asc' },
            take: CHECKLIST_SECTIONS_MAX,
            select: sectionSelect,
        });
        const checks = await db.checklistCheck.findMany({
            where: { tenantId: ctx.tenantId, versionId: version.id },
            orderBy: { position: 'asc' },
            take: CHECKLIST_CHECKS_MAX,
            select: checkSelect,
        });
        return { version, sections, checks };
    }

    /** A checklist's versions, newest first, with their sizes. */
    static async listVersions(db: PrismaTx, ctx: Ctx, checklistId: string) {
        const versions = await db.checklistVersion.findMany({
            where: { tenantId: ctx.tenantId, checklistId },
            orderBy: { number: 'desc' },
            take: CHECKLIST_VERSIONS_TAKE,
            select: { id: true, number: true, name: true, contentHash: true, createdByUserId: true, createdAt: true },
        });
        if (versions.length === 0) return [];
        const ids = versions.map((v) => v.id);
        const [sections, checks] = await Promise.all([
            db.checklistSection.groupBy({ by: ['versionId'], where: { tenantId: ctx.tenantId, versionId: { in: ids } }, _count: { _all: true } }),
            db.checklistCheck.groupBy({ by: ['versionId'], where: { tenantId: ctx.tenantId, versionId: { in: ids } }, _count: { _all: true } }),
        ]);
        const sectionCount = new Map(sections.map((s) => [s.versionId, s._count._all]));
        const checkCount = new Map(checks.map((c) => [c.versionId, c._count._all]));
        return versions.map((v) => ({ ...v, sectionCount: sectionCount.get(v.id) ?? 0, checkCount: checkCount.get(v.id) ?? 0 }));
    }
}
