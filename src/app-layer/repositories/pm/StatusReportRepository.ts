/**
 * The PM module's status reports and their definitions (Islestone module 7.4b),
 * and the sendings of the filed ones (7.4c).
 * Every query filters by `tenantId` (row-level security scopes it too).
 *
 * - A definition is archived and restored, never deleted (`app_user` holds no
 *   DELETE on it). A report is deleted only as a draft, and changed only as one:
 *   the trigger `status_report_frozen` refuses both past its filing.
 * - Every write of a report first takes a row's lock: the definition's
 *   ({@link StatusReportRepository.lockDefinition}) before a report is made, the
 *   report's ({@link StatusReportRepository.lockReport}) before it changes. The
 *   unique key on definition, period and revision holds the same rule beneath.
 * - A sending is made with its report's filing and recorded once, under its row's
 *   lock; `app_user` holds no DELETE on it.
 * - A list never reads `contentJson` or `factsJson`: they are encrypted, and only
 *   one report's page shows them.
 */
import type { Prisma } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import type { ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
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
    recipientListId: true,
    recipientList: { select: { id: true, name: true, archivedAt: true } },
    autoDraft: true,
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
    recipientListId: string | null;
    autoDraft: boolean;
}

/** A definition the schedule may start a draft of, with what says when. */
const scheduledSelect = {
    id: true,
    projectId: true,
    frequency: true,
    ownerUserId: true,
    autoDraftedTo: true,
    project: { select: { teamId: true } },
} satisfies Prisma.StatusReportDefinitionSelect;

export type ScheduledDefinitionRow = Prisma.StatusReportDefinitionGetPayload<{ select: typeof scheduledSelect }>;

const sendSelect = {
    recipientListId: true,
    recipientList: { select: { name: true } },
    createdAt: true,
    sentAt: true,
    peopleCount: true,
} satisfies Prisma.StatusReportSendSelect;

export type StatusReportSendRow = Prisma.StatusReportSendGetPayload<{ select: typeof sendSelect }>;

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

    /**
     * One page, by id, of the definitions whose drafts the schedule starts (7.4c):
     * asked to, not archived, with a writer named, in a live project that is not
     * archived. Whether one is due is the caller's to say.
     */
    static async scheduledPage(db: PrismaTx, ctx: Ctx, afterId: string | null, take: number): Promise<ScheduledDefinitionRow[]> {
        return db.statusReportDefinition.findMany({
            where: {
                tenantId: ctx.tenantId,
                autoDraft: true,
                ...(afterId ? { id: { gt: afterId } } : {}),
                archivedAt: null,
                ownerUserId: { not: null },
                project: { deletedAt: null, archivedAt: null },
            },
            orderBy: { id: 'asc' },
            take,
            select: scheduledSelect,
        });
    }

    /** The definition as the schedule asks it again under its lock, or null when the schedule starts nothing of it any more. */
    static async scheduled(db: PrismaTx, ctx: Ctx, id: string): Promise<ScheduledDefinitionRow | null> {
        return db.statusReportDefinition.findFirst({
            where: { id, tenantId: ctx.tenantId, autoDraft: true, archivedAt: null, ownerUserId: { not: null }, project: { deletedAt: null, archivedAt: null } },
            select: scheduledSelect,
        });
    }

    /** Remember how far the schedule has drafted a definition whose row the caller holds. Its version stays: nobody's form shows it. */
    static async setAutoDraftedTo(db: PrismaTx, ctx: Ctx, id: string, autoDraftedTo: Date): Promise<void> {
        const { count } = await db.statusReportDefinition.updateMany({ where: { id, tenantId: ctx.tenantId }, data: { autoDraftedTo } });
        if (count !== 1) throw new Error('status report definition update matched no row');
    }

    /** Take a person's name off the definitions they write (their removal), or several people's off a project's (8.4d), each version increased; the definitions it was on. */
    static async clearOwner(db: PrismaTx, ctx: Ctx, who: string | readonly string[], projectId?: string): Promise<Array<{ id: string; projectId: string }>> {
        return db.statusReportDefinition.updateManyAndReturn({
            where: { tenantId: ctx.tenantId, ownerUserId: typeof who === 'string' ? who : { in: [...who] }, ...(projectId === undefined ? {} : { projectId }) },
            data: { ownerUserId: null, version: { increment: 1 } },
            select: { id: true, projectId: true },
        });
    }

    // ─── Reports ──────────────────────────────────────────────────────────

    /** The last day any report of each of these definitions covers. */
    static async lastDays(db: PrismaTx, ctx: Ctx, definitionIds: readonly string[]): Promise<Map<string, Date>> {
        if (definitionIds.length === 0) return new Map();
        const rows = await db.statusReport.groupBy({ by: ['definitionId'], where: { tenantId: ctx.tenantId, definitionId: { in: [...definitionIds] } }, _max: { periodTo: true } });
        return new Map(rows.flatMap((r) => (r._max.periodTo ? [[r.definitionId, r._max.periodTo] as const] : [])));
    }

    /** Of these definitions, those with a draft that is no correction and is not filed yet: the schedule starts no other beside it (7.4c). */
    static async withOpenDraft(db: PrismaTx, ctx: Ctx, definitionIds: readonly string[]): Promise<Set<string>> {
        if (definitionIds.length === 0) return new Set();
        const rows = await db.statusReport.groupBy({ by: ['definitionId'], where: { tenantId: ctx.tenantId, definitionId: { in: [...definitionIds] }, revision: 1, filedAt: null } });
        return new Set(rows.map((r) => r.definitionId));
    }

    /** One page of a project's reports, or of its filed ones, the last drafted first. */
    static async page(db: PrismaTx, ctx: Ctx, projectId: string, after: StatusReportCursor | undefined, take: number, { filedOnly = false }: { filedOnly?: boolean } = {}): Promise<StatusReportHeaderRow[]> {
        return db.statusReport.findMany({
            where: {
                tenantId: ctx.tenantId,
                projectId,
                ...(filedOnly ? { filedAt: { not: null } } : {}),
                ...(after ? { OR: [{ createdAt: { lt: after.createdAt } }, { createdAt: after.createdAt, id: { lt: after.id } }] } : {}),
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take,
            select: headerSelect,
        });
    }

    /** One report without what it says. */
    static async header(db: PrismaTx, ctx: Ctx, id: string): Promise<StatusReportHeaderRow | null> {
        return db.statusReport.findFirst({ where: { id, tenantId: ctx.tenantId }, select: headerSelect });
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

    // ─── Sendings (7.4c) ──────────────────────────────────────────────────

    /** Owe one filed report's sending to a recipient list: in the transaction that files it. */
    static async oweSend(db: PrismaTx, ctx: Ctx, report: { reportId: string; filedAt: Date }, recipientListId: string): Promise<void> {
        await db.statusReportSend.create({ data: { tenantId: ctx.tenantId, reportId: report.reportId, recipientListId, createdAt: report.filedAt }, select: { id: true } });
    }

    static async sendOf(db: PrismaTx, ctx: Ctx, reportId: string): Promise<StatusReportSendRow | null> {
        return db.statusReportSend.findUnique({ where: { reportId_tenantId: { reportId, tenantId: ctx.tenantId } }, select: sendSelect });
    }

    /** Hold one report's sending for this transaction; null when none is owed. Two workers on one report meet here. */
    static async lockSend(db: PrismaTx, ctx: Ctx, reportId: string): Promise<{ recipientListId: string; sentAt: Date | null } | null> {
        const [row] = await db.$queryRaw<Array<{ recipientListId: string; sentAt: Date | null }>>`
            SELECT "recipientListId", "sentAt" FROM "pm"."StatusReportSend" WHERE "reportId" = ${reportId} AND "tenantId" = ${ctx.tenantId} FOR UPDATE`;
        return row ?? null;
    }

    /** Record that a report was sent: once, on the row the caller holds. */
    static async recordSent(db: PrismaTx, ctx: Ctx, reportId: string, sent: { sentAt: Date; peopleCount: number; emailCount: number }): Promise<void> {
        const { count } = await db.statusReportSend.updateMany({ where: { reportId, tenantId: ctx.tenantId, sentAt: null }, data: sent });
        if (count !== 1) throw new Error('status report sending matched no row');
    }

    /** The reports filed since `since` whose sending is still owed, in live projects, the oldest first. */
    static async sendsOwed(db: PrismaTx, ctx: Ctx, since: Date, take: number): Promise<string[]> {
        const rows = await db.statusReportSend.findMany({
            where: { tenantId: ctx.tenantId, sentAt: null, createdAt: { gte: since }, report: { project: { deletedAt: null } } },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take,
            select: { reportId: true },
        });
        return rows.map((r) => r.reportId);
    }

    /** Of these reports, those whose project the reader sees (what a bell about one is asked again). */
    static async refsByIds(db: PrismaTx, ctx: Ctx, v: ProjectVisibility, ids: readonly string[]): Promise<Array<{ id: string; projectId: string }>> {
        if (ids.length === 0) return [];
        const project = v.kind === 'ALL' ? { deletedAt: null } : { deletedAt: null, id: { in: [...v.projectIds] } };
        return db.statusReport.findMany({ where: { tenantId: ctx.tenantId, id: { in: [...ids] }, project }, select: { id: true, projectId: true }, take: ids.length });
    }
}
