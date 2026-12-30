/**
 * The PM module's public links and the workspace's switch for them (Islestone module
 * 8.4e). Every query filters by `tenantId` (row-level security also scopes it), but the
 * one that turns an address into a workspace, which is not here: it runs before any
 * workspace is known, in `usecases/pm/public-link-read.ts`.
 *
 * A LINK IS ENDED BY DELETING ITS ROW (`end`), so nothing here or anywhere else asks
 * whether a link was revoked.
 *
 * THE ORDER OF LOCKS, for whatever makes a link: the membership of whoever makes it, the
 * switch, the project, the page. It reads each again under its lock. Whatever closes one
 * of them (a person removed, the switch turned off, a project archived, deleted or made
 * private, a page deleted or moved) changes that row first and ends the links after, so a
 * link that was made a moment before is seen and one that comes a moment later is refused.
 */
import type { Prisma } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { PUBLIC_LINKS_PER_WORKSPACE } from '@/lib/pm/public-links/config';

type Ctx = Pick<RequestContext, 'tenantId'>;

/** What a link shows. */
export type PublicLinkSubject = { readonly projectId: string } | { readonly pageId: string };

const linkSelect = { id: true, projectId: true, pageId: true, lastDay: true, createdByUserId: true, createdAt: true, lastOpenedOn: true } satisfies Prisma.PublicLinkSelect;
export type PublicLinkRow = Prisma.PublicLinkGetPayload<{ select: typeof linkSelect }>;

const listSelect = {
    ...linkSelect,
    project: { select: { name: true, keyPrefix: true } },
    page: { select: { title: true, projectId: true } },
} satisfies Prisma.PublicLinkSelect;
export type ListedPublicLinkRow = Prisma.PublicLinkGetPayload<{ select: typeof listSelect }>;

export interface PublicLinkSettingsRow {
    linksOn: boolean;
    version: number;
}

/** Which links something ends. */
export type EndedLinks =
    /** A project's: its roadmap's and those of its pages. */
    | { readonly projectId: string }
    | { readonly pageIds: readonly string[] }
    | { readonly madeBy: string }
    | { readonly id: string }
    | 'ALL';

function endedWhere(of: EndedLinks): Prisma.PublicLinkWhereInput {
    if (of === 'ALL') return {};
    if ('projectId' in of) return { OR: [{ projectId: of.projectId }, { page: { projectId: of.projectId } }] };
    if ('pageIds' in of) return { pageId: { in: [...of.pageIds] } };
    if ('madeBy' in of) return { createdByUserId: of.madeBy };
    return { id: of.id };
}

/** Whose links, and where; without `makers`, everybody's. */
interface MadeBy {
    readonly tenantIds: string[];
    readonly makers?: { in: string[] } | { notIn: string[] };
}
/** A link opens to the end of its last day in the workspace's own zone, so no zone's is left out. */
const madeWhere = ({ tenantIds, makers }: MadeBy, now: Date) => ({ tenantId: { in: tenantIds }, createdByUserId: makers, lastDay: { gt: new Date(now.getTime() - 36 * 3_600_000) } });

export class PublicLinkRepository {
    // ─── The switch ─────────────────────────────────────────────────────

    static async settings(db: PrismaTx, ctx: Ctx): Promise<PublicLinkSettingsRow | null> {
        return db.tenantPublicLinkSettings.findUnique({ where: { tenantId: ctx.tenantId }, select: { linksOn: true, version: true } });
    }

    /**
     * Whether links may be made, held until the transaction ends. Links of a workspace are
     * made one at a time, so its cap is exact and one subject never gets two; and somebody
     * turning the switch off waits, and then ends the link that was made here.
     */
    static async lockSwitchedOn(db: PrismaTx, ctx: Ctx): Promise<boolean> {
        const [row] = await db.$queryRaw<Array<{ linksOn: boolean }>>`
            SELECT "linksOn" FROM pm."TenantPublicLinkSettings" WHERE "tenantId" = ${ctx.tenantId} FOR UPDATE`;
        return row?.linksOn === true;
    }

    /** Write the switch when it is still the version that was read; no row is version 0. The count is 0 when somebody else was first. */
    static async setSwitch(db: PrismaTx, ctx: Ctx, version: number, linksOn: boolean): Promise<number> {
        if (version === 0) return (await db.tenantPublicLinkSettings.createMany({ data: [{ tenantId: ctx.tenantId, linksOn }], skipDuplicates: true })).count;
        return (await db.tenantPublicLinkSettings.updateMany({ where: { tenantId: ctx.tenantId, version }, data: { linksOn, version: { increment: 1 } } })).count;
    }

    // ─── What a link shows, held while it is made ───────────────────────

    /**
     * The project as it is now, held until the transaction ends against being archived,
     * deleted or made private. `NO KEY`, so that a row that only points at the project (a
     * page moved into it, an item made in it) does not wait.
     */
    static async lockProject(db: PrismaTx, ctx: Ctx, projectId: string): Promise<{ archived: boolean; deleted: boolean } | null> {
        const [row] = await db.$queryRaw<Array<{ archived: boolean; deleted: boolean }>>`
            SELECT "archivedAt" IS NOT NULL AS "archived", "deletedAt" IS NOT NULL AS "deleted"
              FROM pm."Project" WHERE "id" = ${projectId} AND "tenantId" = ${ctx.tenantId}
               FOR NO KEY UPDATE`;
        return row ?? null;
    }

    // ─── Links ──────────────────────────────────────────────────────────

    /** The link of a project's roadmap or of a page, when it opens on `today`. */
    static async openLinkOf(db: PrismaTx, ctx: Ctx, of: PublicLinkSubject, today: Date): Promise<PublicLinkRow | null> {
        return db.publicLink.findFirst({ where: { tenantId: ctx.tenantId, ...of, lastDay: { gte: today } }, select: linkSelect });
    }

    /** One link by its id, for whoever holds an address the workspace just resolved, when it opens on `today`. */
    static async openLink(db: PrismaTx, ctx: Ctx, id: string, today: Date): Promise<PublicLinkRow | null> {
        return db.publicLink.findFirst({ where: { tenantId: ctx.tenantId, id, lastDay: { gte: today } }, select: linkSelect });
    }

    /** Every link that opens on `today`, the soonest to end first. */
    static async listOpen(db: PrismaTx, ctx: Ctx, today: Date): Promise<ListedPublicLinkRow[]> {
        return db.publicLink.findMany({
            where: { tenantId: ctx.tenantId, lastDay: { gte: today } },
            orderBy: [{ lastDay: 'asc' }, { id: 'asc' }],
            take: PUBLIC_LINKS_PER_WORKSPACE,
            select: listSelect,
        });
    }

    /** The first of what these people made in these workspaces, or everybody, that may open still: for the end of their memberships. */
    static async madeBy(db: PrismaTx, of: MadeBy, now: Date, take: number): Promise<Array<Pick<PublicLinkRow, 'id' | 'createdByUserId' | 'createdAt' | 'lastOpenedOn'> & { tenantId: string }>> {
        return db.publicLink.findMany({
            where: madeWhere(of, now),
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take,
            select: { id: true, tenantId: true, createdByUserId: true, createdAt: true, lastOpenedOn: true },
        });
    }

    /** How many each of them has. */
    static async countMadeBy(db: PrismaTx, of: MadeBy, now: Date): Promise<Array<{ tenantId: string; userId: string; count: number }>> {
        const rows = await db.publicLink.groupBy({ by: ['tenantId', 'createdByUserId'], where: madeWhere(of, now), _count: true });
        return rows.map((r) => ({ tenantId: r.tenantId, userId: r.createdByUserId, count: r._count }));
    }

    /** Take away the links whose last day has passed: nobody can open them, and nothing asks about them again. */
    static async removePast(db: PrismaTx, ctx: Ctx, today: Date): Promise<number> {
        return (await db.publicLink.deleteMany({ where: { tenantId: ctx.tenantId, lastDay: { lt: today } } })).count;
    }

    /** How many links there are, or how many of them something would end ({@link end}). */
    static async count(db: PrismaTx, ctx: Ctx, of: EndedLinks = 'ALL'): Promise<number> {
        return db.publicLink.count({ where: { tenantId: ctx.tenantId, ...endedWhere(of) } });
    }

    static async create(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId' | 'userId'>, of: PublicLinkSubject, data: { tokenHash: string; lastDay: Date }): Promise<PublicLinkRow> {
        return db.publicLink.create({ data: { tenantId: ctx.tenantId, createdByUserId: ctx.userId, ...of, ...data }, select: linkSelect });
    }

    /** End links, and say which they were. At most the cap of a workspace, which is every link it can have. */
    static async end(db: PrismaTx, ctx: Ctx, of: EndedLinks): Promise<Array<Pick<PublicLinkRow, 'id' | 'projectId' | 'pageId'>>> {
        const rows = await db.publicLink.findMany({
            where: { tenantId: ctx.tenantId, ...endedWhere(of) },
            orderBy: { id: 'asc' },
            take: PUBLIC_LINKS_PER_WORKSPACE,
            select: { id: true, projectId: true, pageId: true },
        });
        if (rows.length === 0) return [];
        await db.publicLink.deleteMany({ where: { tenantId: ctx.tenantId, id: { in: rows.map((r) => r.id) } } });
        return rows;
    }

    /** Note that a link was opened today, once a day whoever opens it and however often. */
    static async noteOpened(db: PrismaTx, ctx: Ctx, id: string, today: Date): Promise<void> {
        await db.publicLink.updateMany({ where: { tenantId: ctx.tenantId, id, OR: [{ lastOpenedOn: null }, { lastOpenedOn: { lt: today } }] }, data: { lastOpenedOn: today } });
    }
}
