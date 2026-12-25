/**
 * The PM module's status reports and their definitions (Islestone module 7.4b).
 * Every query filters by `tenantId` (row-level security scopes it too).
 *
 * - A definition is archived and restored, never deleted (`app_user` holds no
 *   DELETE on it). A report is deleted only as a draft, and changed only as one:
 *   the trigger `status_report_frozen` refuses both past its filing.
 * - Every write of a report first takes a row's lock: the definition's
 *   ({@link StatusReportRepository.lockDefinition}) before a report is made, the
 *   report's ({@link StatusReportRepository.lockReport}) before it changes. The
 *   unique key on definition, period and revision holds the same rule beneath.
 * - A list never reads `contentJson` or `factsJson`: they are encrypted, and only
 *   one report's page shows them.
 */
import type { Prisma } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { STATUS_REPORT_DEFINITIONS_MAX, type StatusReportFrequencyName } from '@/lib/pm/status/report-types';

type Ctx = Pick<RequestContext, 'tenantId'>;

const definitionSelect = {
    id: true,
    projectId: true,
    name: true,
    frequency: true,
    sections: true,
    ownerUserId: true,
    version: true,
    archivedAt: true,
    createdAt: true,
    updatedAt: true,
} satisfies Prisma.StatusReportDefinitionSelect;

export type StatusReportDefinitionRow = Prisma.StatusReportDefinitionGetPayload<{ select: typeof definitionSelect }>;

/** A report without what it says. */
const headerSelect = {
    id: true,
    projectId: true,
    definitionId: true,
    name: true,
    periodFrom: true,
    periodTo: true,
    revision: true,
    factsReadAt: true,
    version: true,
    createdByUserId: true,
    createdAt: true,
    filedAt: true,
    filedByUserId: true,
} satisfies Prisma.StatusReportSelect;

export type StatusReportHeaderRow = Prisma.StatusReportGetPayload<{ select: typeof headerSelect }>;

const reportSelect = { ...headerSelect, contentJson: true, factsJson: true, contentHash: true } satisfies Prisma.StatusReportSelect;

export type StatusReportRow = Prisma.StatusReportGetPayload<{ select: typeof reportSelect }>;

/** What names one report among the others of its definition. */
export type StatusReportPlace = Pick<StatusReportHeaderRow, 'definitionId' | 'periodFrom' | 'periodTo' | 'revision'>;

export interface StatusReportCursor {
    createdAt: Date;
    id: string;
}

export interface DefinitionData {
    name: string;
    frequency: StatusReportFrequencyName;
    sections: string[];
    ownerUserId: string | null;
}

export interface NewStatusReport {
    projectId: string;
    definitionId: string;
    name: string;
    periodFrom: Date;
    periodTo: Date;
    revision: number;
    contentJson: string;
    factsJson: string;
    factsReadAt: Date;
    createdByUserId: string;
}

export class StatusReportRepository {
    // ─── Definitions ──────────────────────────────────────────────────────

    /** A project's definitions, archived ones included, by name. */
    static async definitionsOf(db: PrismaTx, ctx: Ctx, projectId: string): Promise<StatusReportDefinitionRow[]> {
        return db.statusReportDefinition.findMany({
            where: { tenantId: ctx.tenantId, projectId },
            orderBy: [{ name: 'asc' }, { id: 'asc' }],
            take: STATUS_REPORT_DEFINITIONS_MAX,
            select: definitionSelect,
        });
    }

    static async definition(db: PrismaTx, ctx: Ctx, projectId: string, id: string): Promise<StatusReportDefinitionRow | null> {
        return db.statusReportDefinition.findFirst({ where: { id, projectId, tenantId: ctx.tenantId }, select: definitionSelect });
    }

    /** Lock a definition's row for this transaction: before it changes, and before a report of it is made. */
    static async lockDefinition(db: PrismaTx, ctx: Ctx, id: string): Promise<void> {
        await db.$queryRaw`
            SELECT "id" FROM "pm"."StatusReportDefinition" WHERE "id" = ${id} AND "tenantId" = ${ctx.tenantId} FOR UPDATE`;
    }

    static async countDefinitions(db: PrismaTx, ctx: Ctx, projectId: string): Promise<number> {
        return db.statusReportDefinition.count({ where: { tenantId: ctx.tenantId, projectId } });
    }

    static async nameTaken(db: PrismaTx, ctx: Ctx, projectId: string, name: string, exceptId?: string): Promise<boolean> {
        const hit = await db.statusReportDefinition.findFirst({ where: { tenantId: ctx.tenantId, projectId, name, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { id: true } });
        return hit !== null;
    }

    static async createDefinition(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId' | 'userId'>, projectId: string, data: DefinitionData): Promise<StatusReportDefinitionRow> {
        return db.statusReportDefinition.create({ data: { tenantId: ctx.tenantId, projectId, createdByUserId: ctx.userId, ...data }, select: definitionSelect });
    }

    /** Write over one definition whose row the caller holds, its version increased. */
    static async updateDefinition(db: PrismaTx, ctx: Ctx, id: string, data: Partial<DefinitionData> & { archivedAt?: Date | null; archivedByUserId?: string | null }): Promise<void> {
        const { count } = await db.statusReportDefinition.updateMany({ where: { id, tenantId: ctx.tenantId }, data: { ...data, version: { increment: 1 } } });
        if (count !== 1) throw new Error('status report definition update matched no row');
    }

    /** Take a person's name off the definitions they write (their removal), each version increased; the definitions it was on. */
    static async clearOwner(db: PrismaTx, ctx: Ctx, userId: string): Promise<Array<{ id: string; projectId: string }>> {
        return db.statusReportDefinition.updateManyAndReturn({
            where: { tenantId: ctx.tenantId, ownerUserId: userId },
            data: { ownerUserId: null, version: { increment: 1 } },
            select: { id: true, projectId: true },
        });
    }

    // ─── Reports ──────────────────────────────────────────────────────────

    /** The last day any report of each definition covers. */
    static async lastDays(db: PrismaTx, ctx: Ctx, projectId: string): Promise<Map<string, Date>> {
        const rows = await db.statusReport.groupBy({ by: ['definitionId'], where: { tenantId: ctx.tenantId, projectId }, _max: { periodTo: true } });
        return new Map(rows.flatMap((r) => (r._max.periodTo ? [[r.definitionId, r._max.periodTo] as const] : [])));
    }

    /** One page of a project's reports, the last drafted first. */
    static async page(db: PrismaTx, ctx: Ctx, projectId: string, after: StatusReportCursor | undefined, take: number): Promise<StatusReportHeaderRow[]> {
        return db.statusReport.findMany({
            where: {
                tenantId: ctx.tenantId,
                projectId,
                ...(after ? { OR: [{ createdAt: { lt: after.createdAt } }, { createdAt: after.createdAt, id: { lt: after.id } }] } : {}),
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take,
            select: headerSelect,
        });
    }

    static async report(db: PrismaTx, ctx: Ctx, id: string): Promise<StatusReportRow | null> {
        return db.statusReport.findFirst({ where: { id, tenantId: ctx.tenantId }, select: reportSelect });
    }

    /** Lock a report's row for this transaction: the first statement of every change of one. */
    static async lockReport(db: PrismaTx, ctx: Ctx, id: string): Promise<void> {
        await db.$queryRaw`
            SELECT "id" FROM "pm"."StatusReport" WHERE "id" = ${id} AND "tenantId" = ${ctx.tenantId} FOR UPDATE`;
    }

    /** Of these places, the reports that exist: the neighbours of one report, or what followed each on a page. */
    static async at(db: PrismaTx, ctx: Ctx, places: readonly StatusReportPlace[]): Promise<StatusReportHeaderRow[]> {
        if (places.length === 0) return [];
        const or = places.map(({ definitionId, periodFrom, periodTo, revision }) => ({ definitionId, periodFrom, periodTo, revision }));
        return db.statusReport.findMany({ where: { tenantId: ctx.tenantId, OR: or }, take: or.length, select: headerSelect });
    }

    /** The newest revision of a definition's report on exactly this period. */
    static async newestOn(db: PrismaTx, ctx: Ctx, definitionId: string, periodFrom: Date, periodTo: Date): Promise<StatusReportHeaderRow | null> {
        return db.statusReport.findFirst({ where: { tenantId: ctx.tenantId, definitionId, periodFrom, periodTo }, orderBy: { revision: 'desc' }, select: headerSelect });
    }

    static async createReport(db: PrismaTx, ctx: Ctx, data: NewStatusReport): Promise<{ id: string }> {
        return db.statusReport.create({ data: { tenantId: ctx.tenantId, ...data }, select: { id: true } });
    }

    /** Write over one draft whose row the caller holds, its version increased. */
    static async updateDraft(
        db: PrismaTx,
        ctx: Ctx,
        id: string,
        data: { contentJson?: string; factsJson?: string; factsReadAt?: Date } | { filedAt: Date; filedByUserId: string; contentHash: string },
    ): Promise<void> {
        const { count } = await db.statusReport.updateMany({ where: { id, tenantId: ctx.tenantId, filedAt: null }, data: { ...data, version: { increment: 1 } } });
        if (count !== 1) throw new Error('status report update matched no draft');
    }

    static async deleteDraft(db: PrismaTx, ctx: Ctx, id: string): Promise<void> {
        const { count } = await db.statusReport.deleteMany({ where: { id, tenantId: ctx.tenantId, filedAt: null } });
        if (count !== 1) throw new Error('status report delete matched no draft');
    }
}
