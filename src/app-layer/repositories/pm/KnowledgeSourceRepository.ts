/**
 * The PM module's `KnowledgeSource` rows (Islestone module 6.5b1): which of its
 * texts the knowledge index has as they are now, and which are due. The only
 * module that writes the table.
 *
 * A change to a text marks its source due in the transaction that makes the
 * change (`markDue`, through `knowledge-marks.ts`), so a mark is neither lost
 * with a queue nor made for a change that rolled back. A run takes what is due
 * (`listDue`), indexes it, and says what the index has now (`settle`) or that it
 * failed (`putOff`), each only for the text the run read: `changes` moved
 * meanwhile, and the source stays due.
 *
 * The nightly upkeep walks the texts (`behind`), adds a row for every one that
 * has none (`add`) and marks what an older revision built (`markOutdated`). Whoever writes
 * several rows takes them in the order of the unique key, so none of these waits
 * for another in a circle.
 */
import { Prisma } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { KNOWLEDGE_DUE_AFTER_MS, KNOWLEDGE_REVISION, nextIndexTry } from '@/lib/pm/search/knowledge';

type Ctx = Pick<RequestContext, 'tenantId'>;

/** One source: an item's or a page's own text (`commentId` null), or a comment on it. */
export type KnowledgeSourceRef =
    | { readonly workItemId: string; readonly pageId?: null; readonly commentId: string | null }
    | { readonly workItemId?: null; readonly pageId: string; readonly commentId: string | null };

/** Records with everything the table has on them: their own text's row and their comments'. */
export interface KnowledgeRecords {
    readonly workItemIds?: readonly string[];
    readonly pageIds?: readonly string[];
}

/** What one transaction changed. */
export interface KnowledgeMarks extends KnowledgeRecords {
    /** Texts written, each a source by itself. */
    readonly sources?: readonly KnowledgeSourceRef[];
}

/** A row's three keys. */
export interface KnowledgeSourceKeys {
    workItemId: string | null;
    pageId: string | null;
    commentId: string | null;
}

/** A due source, with the counts its reader has to hand back to {@link KnowledgeSourceRepository.settle} or `putOff`. */
export interface DueKnowledgeSource extends KnowledgeSourceKeys {
    id: string;
    changes: number;
    failures: number;
}

/** What one page of the nightly walk found. */
export interface KnowledgeBehind {
    /** Records or comments without a row. */
    missing: string[];
    /** Rows of texts an older revision built. */
    outdated: string[];
    /** Where the next page starts, or null after the last. */
    next: string | null;
}

/** The kinds of text the table has rows of; their names in the store are the declaration's (`knowledge-records.ts`). */
export const KNOWLEDGE_KINDS = ['item', 'page', 'itemComment', 'pageComment'] as const;
export type KnowledgeKind = (typeof KNOWLEDGE_KINDS)[number];

/** The most sources one read of what is due returns. */
export const DUE_SOURCES_MAX = 500;

/** The order every statement here takes its rows in: the unique key's. */
const KEY_ORDER = Prisma.sql`"workItemId", "pageId", "commentId"`;

export class KnowledgeSourceRepository {
    /**
     * These texts changed: each is due {@link KNOWLEDGE_DUE_AFTER_MS} after
     * the change that made it due. A change while it waits does not push it
     * back, or a page somebody types on all day would never be indexed; one
     * already overdue becomes due now, and so the newest of them. A source that
     * was put off after failures starts again: its text is another one.
     *
     * `workItemIds` and `pageIds` stand for every source the table knows on
     * those records, whose place or life changed and not their text.
     *
     * `addNew` false: a text the table has no row of gets none. For a deployment
     * whose index is closed (`knowledge-marks.ts` says why).
     *
     * One statement however many, in key order, so two transactions that mark
     * the same sources queue instead of deadlocking.
     */
    static async markDue(db: PrismaTx, ctx: Ctx, marks: KnowledgeMarks, { addNew, now = new Date() }: { addNew: boolean; now?: Date }): Promise<void> {
        const { sources = [], workItemIds = [], pageIds = [] } = marks;
        if (sources.length + workItemIds.length + pageIds.length === 0) return;
        const dueAt = new Date(now.getTime() + KNOWLEDGE_DUE_AFTER_MS);
        const known = Prisma.sql`SELECT k."workItemId", k."pageId", k."commentId" FROM pm."KnowledgeSource" k WHERE k."tenantId" = ${ctx.tenantId}`;
        await db.$executeRaw(Prisma.sql`
            INSERT INTO pm."KnowledgeSource" AS kept ("id", "tenantId", "workItemId", "pageId", "commentId", "dueAt")
            SELECT gen_random_uuid()::text, ${ctx.tenantId}, t."workItemId", t."pageId", t."commentId", ${dueAt}
              FROM (SELECT u.* FROM unnest(
                       ${sources.map((s) => s.workItemId ?? null)}::text[],
                       ${sources.map((s) => s.pageId ?? null)}::text[],
                       ${sources.map((s) => s.commentId)}::text[]) AS u("workItemId", "pageId", "commentId")
                     WHERE ${addNew}::boolean
                        OR EXISTS (${known} AND k."workItemId" = u."workItemId" AND k."commentId" IS NOT DISTINCT FROM u."commentId")
                        OR EXISTS (${known} AND k."pageId" = u."pageId" AND k."commentId" IS NOT DISTINCT FROM u."commentId")
                     UNION ${known} AND k."workItemId" = ANY(${[...workItemIds]}::text[])
                     UNION ${known} AND k."pageId" = ANY(${[...pageIds]}::text[])) t
             ORDER BY ${KEY_ORDER}
            ON CONFLICT ("tenantId", "workItemId", "pageId", "commentId")
            DO UPDATE SET "changes" = kept."changes" + 1,
                          "failures" = 0,
                          "dueAt" = CASE WHEN kept."dueAt" IS NULL OR kept."failures" > 0 THEN EXCLUDED."dueAt" ELSE GREATEST(kept."dueAt", ${now}) END`);
    }

    /** What is due now, newest first: what somebody just wrote is what they look for next. At most {@link DUE_SOURCES_MAX}. */
    static async listDue(db: PrismaTx, ctx: Ctx, opts: { take: number; now?: Date }): Promise<DueKnowledgeSource[]> {
        return db.knowledgeSource.findMany({
            where: { tenantId: ctx.tenantId, dueAt: { lte: opts.now ?? new Date() } },
            orderBy: [{ dueAt: 'desc' }, { id: 'asc' }],
            take: Math.min(Math.max(1, Math.trunc(opts.take)), DUE_SOURCES_MAX),
            select: { id: true, workItemId: true, pageId: true, commentId: true, changes: true, failures: true },
        });
    }

    /**
     * The index has these sources as they were when `listDue` read them, built
     * as this code builds them ({@link KNOWLEDGE_REVISION}). One that changed
     * since stays due. Answers how many are no longer due.
     */
    static async settle(db: PrismaTx, ctx: Ctx, read: ReadonlyArray<Pick<DueKnowledgeSource, 'id' | 'changes'>>, now: Date = new Date()): Promise<number> {
        if (read.length === 0) return 0;
        return db.$executeRaw(Prisma.sql`
            WITH held AS (${asRead(ctx, read)})
            UPDATE pm."KnowledgeSource" s
               SET "dueAt" = NULL, "indexedAt" = ${now}, "revision" = ${KNOWLEDGE_REVISION}, "failures" = 0
              FROM held
             WHERE s."tenantId" = ${ctx.tenantId} AND s."id" = held."id"`);
    }

    /**
     * The run could not index these sources as `listDue` read them: each is
     * tried again later, and later still after every further failure
     * (`nextIndexTry`). Newest first, one that always fails would otherwise
     * stand before the others at every run. One that changed since stays due as
     * the change left it. Answers how many were put off.
     */
    static async putOff(db: PrismaTx, ctx: Ctx, read: ReadonlyArray<Pick<DueKnowledgeSource, 'id' | 'changes' | 'failures'>>, now: Date = new Date()): Promise<number> {
        if (read.length === 0) return 0;
        return db.$executeRaw(Prisma.sql`
            WITH held AS (${asRead(ctx, read)})
            UPDATE pm."KnowledgeSource" s
               SET "failures" = s."failures" + 1, "dueAt" = t."dueAt"
              FROM held JOIN unnest(${read.map((r) => r.id)}::text[], ${read.map((r) => nextIndexTry(r.failures, now).toISOString())}::timestamp[]) AS t("id", "dueAt") USING ("id")
             WHERE s."tenantId" = ${ctx.tenantId} AND s."id" = held."id"`);
    }

    /**
     * The sources the table knows on these records. Every stored passage of the
     * module has a row here, so these are what a move takes along and a purge
     * removes; the caller holds the records locked.
     */
    static async knownOn(db: PrismaTx, ctx: Ctx, { workItemIds = [], pageIds = [] }: KnowledgeRecords): Promise<KnowledgeSourceKeys[]> {
        if (workItemIds.length + pageIds.length === 0) return [];
        return db.$queryRaw<KnowledgeSourceKeys[]>(Prisma.sql`
            SELECT k."workItemId", k."pageId", k."commentId" FROM pm."KnowledgeSource" k
             WHERE k."tenantId" = ${ctx.tenantId} AND k."workItemId" = ANY(${[...workItemIds]}::text[])
            UNION ALL
            SELECT k."workItemId", k."pageId", k."commentId" FROM pm."KnowledgeSource" k
             WHERE k."tenantId" = ${ctx.tenantId} AND k."pageId" = ANY(${[...pageIds]}::text[])`);
    }

    /** The sources the table knows on a project's pages: what the project's purge removes with them (its items go before it). */
    static async knownOnPagesOf(db: PrismaTx, ctx: Ctx, projectId: string): Promise<KnowledgeSourceKeys[]> {
        return db.$queryRaw<KnowledgeSourceKeys[]>(Prisma.sql`
            SELECT k."workItemId", k."pageId", k."commentId"
              FROM pm."Page" p JOIN pm."KnowledgeSource" k ON k."tenantId" = p."tenantId" AND k."pageId" = p."id"
             WHERE p."tenantId" = ${ctx.tenantId} AND p."projectId" = ${projectId}`);
    }

    // ── The nightly upkeep ───────────────────────────────────────────────

    /**
     * One page of the workspace's live texts of a kind, by id after `after`: the
     * ones without a row (written before the index was open, or while it was
     * closed) and the rows an older revision settled. Ids only, no text is read.
     * A page reads its own texts and probes each one's row (`LIMIT 1` keeps it a
     * probe, never a join that reads every row of the workspace for each page),
     * so a night's walk grows with the workspace and with nothing else.
     */
    static async behind(db: PrismaTx, ctx: Ctx, kind: KnowledgeKind, after: string, take: number): Promise<KnowledgeBehind> {
        const { table, own, sameSource } = KIND[kind];
        const rows = await db.$queryRaw<Array<{ id: string; sourceId: string | null; outdated: boolean | null }>>(Prisma.sql`
            SELECT page."id", s."id" AS "sourceId", s."outdated"
              FROM (SELECT t."id" FROM ${table} t
                     WHERE t."tenantId" = ${ctx.tenantId} AND t."deletedAt" IS NULL ${own} AND t."id" > ${after}
                     ORDER BY t."id"
                     LIMIT ${take}) page
              LEFT JOIN LATERAL (
                    SELECT k."id", (k."dueAt" IS NULL AND k."revision" <> ${KNOWLEDGE_REVISION}) AS "outdated"
                      FROM pm."KnowledgeSource" k
                     WHERE k."tenantId" = ${ctx.tenantId} AND ${sameSource}
                     LIMIT 1) s ON true
             ORDER BY page."id"`);
        return {
            missing: rows.filter((r) => r.sourceId === null).map((r) => r.id),
            outdated: rows.flatMap((r) => (r.sourceId !== null && r.outdated ? [r.sourceId] : [])),
            next: rows.length < take ? null : rows.at(-1)!.id,
        };
    }

    /**
     * Add rows for these texts, each due since the text last changed: before
     * what has waited longer, and after everything written since. One on a
     * deleted record or in a deleted project gets none until that is restored.
     * A record somebody is changing now is passed over, so nobody waits for
     * this; the change marks it, or the next night finds it. Answers how many
     * were added.
     */
    static async add(db: PrismaTx, ctx: Ctx, kind: KnowledgeKind, ids: readonly string[], now: Date = new Date()): Promise<number> {
        if (ids.length === 0) return 0;
        const { id, from, keys, changedAt, held } = KIND[kind];
        return db.$executeRaw(Prisma.sql`
            INSERT INTO pm."KnowledgeSource" ("id", "tenantId", "workItemId", "pageId", "commentId", "dueAt")
            SELECT gen_random_uuid()::text, ${ctx.tenantId}, t."workItemId", t."pageId", t."commentId", LEAST(t."changedAt", ${now})
              FROM (SELECT ${keys}, ${changedAt} AS "changedAt" FROM ${from}
                     WHERE ${live(ctx, kind)} AND ${id} = ANY(${[...ids]}::text[])
                     ORDER BY 1, 2, 3
                       FOR KEY SHARE OF ${held} SKIP LOCKED) t
            ON CONFLICT ("tenantId", "workItemId", "pageId", "commentId") DO NOTHING`);
    }

    /**
     * Make these sources due where the index still has them as an older revision
     * built them, each since it was indexed, so after everything written since.
     * The passages that come out the same are not embedded again.
     */
    static async markOutdated(db: PrismaTx, ctx: Ctx, ids: readonly string[]): Promise<number> {
        if (ids.length === 0) return 0;
        return db.$executeRaw(Prisma.sql`
            WITH held AS (
                SELECT k."id" FROM pm."KnowledgeSource" k
                 WHERE k."tenantId" = ${ctx.tenantId} AND k."id" = ANY(${[...ids]}::text[]) AND k."dueAt" IS NULL AND k."revision" <> ${KNOWLEDGE_REVISION}
                 ORDER BY k."workItemId", k."pageId", k."commentId"
                   FOR NO KEY UPDATE SKIP LOCKED)
            UPDATE pm."KnowledgeSource" s SET "dueAt" = s."indexedAt"
              FROM held
             WHERE s."tenantId" = ${ctx.tenantId} AND s."id" = held."id"`);
    }

    /** Of these records or comments of one kind, those the table has a row of. */
    static async known(db: PrismaTx, ctx: Ctx, kind: KnowledgeKind, ids: readonly string[]): Promise<ReadonlySet<string>> {
        if (ids.length === 0) return new Set();
        const named = { in: [...ids] };
        const rows = await db.knowledgeSource.findMany({
            where: {
                tenantId: ctx.tenantId,
                ...(kind === 'item' ? { workItemId: named, commentId: null } : kind === 'page' ? { pageId: named, commentId: null } : { commentId: named }),
            },
            take: ids.length,
            select: { workItemId: true, pageId: true, commentId: true },
        });
        return new Set(rows.flatMap((r) => (kind === 'item' ? r.workItemId : kind === 'page' ? r.pageId : r.commentId) ?? []));
    }
}

/** The rows a run read, where nothing changed them since, held in key order. */
function asRead(ctx: Ctx, read: ReadonlyArray<Pick<DueKnowledgeSource, 'id' | 'changes'>>): Prisma.Sql {
    return Prisma.sql`
        SELECT k."id" FROM pm."KnowledgeSource" k
          JOIN unnest(${read.map((r) => r.id)}::text[], ${read.map((r) => r.changes)}::int[]) AS t("id", "changes") ON t."id" = k."id" AND t."changes" = k."changes"
         WHERE k."tenantId" = ${ctx.tenantId}
         ORDER BY k."workItemId", k."pageId", k."commentId"
           FOR NO KEY UPDATE OF k`;
}

interface KindSql {
    /** The records of the kind, named `t` in the nightly walk, and which of the table's rows are of it. */
    table: Prisma.Sql;
    own: Prisma.Sql;
    /** The id the store files the text under. */
    id: Prisma.Sql;
    from: Prisma.Sql;
    /** The row's three keys, in order. */
    keys: Prisma.Sql;
    /** Its row in the table, named `k`, for a `page` of ids: the unique key, whole for a record's own text. */
    sameSource: Prisma.Sql;
    /** When the text last changed. */
    changedAt: Prisma.Sql;
    /** The rows whose keys a new row names. */
    held: Prisma.Sql;
}

const NO_KEY = Prisma.sql`NULL::text`;
const ITEM_OF = Prisma.sql`JOIN pm."Project" pr ON pr."id" = w."projectId" AND pr."tenantId" = w."tenantId" AND pr."deletedAt" IS NULL`;
const PAGE_OF = Prisma.sql`LEFT JOIN pm."Project" pr ON pr."id" = p."projectId" AND pr."tenantId" = p."tenantId"`;
const COMMENT_CHANGED = Prisma.sql`COALESCE(c."editedAt", c."createdAt")`;

const KIND: Record<KnowledgeKind, KindSql> = {
    item: {
        table: Prisma.sql`pm."WorkItem"`,
        own: Prisma.empty,
        id: Prisma.sql`w."id"`,
        from: Prisma.sql`pm."WorkItem" w ${ITEM_OF}`,
        keys: Prisma.sql`w."id" AS "workItemId", ${NO_KEY} AS "pageId", ${NO_KEY} AS "commentId"`,
        sameSource: Prisma.sql`k."workItemId" = page."id" AND k."pageId" IS NULL AND k."commentId" IS NULL`,
        changedAt: Prisma.sql`w."updatedAt"`,
        held: Prisma.sql`w`,
    },
    page: {
        table: Prisma.sql`pm."Page"`,
        own: Prisma.empty,
        id: Prisma.sql`p."id"`,
        from: Prisma.sql`pm."Page" p ${PAGE_OF}`,
        keys: Prisma.sql`${NO_KEY} AS "workItemId", p."id" AS "pageId", ${NO_KEY} AS "commentId"`,
        sameSource: Prisma.sql`k."workItemId" IS NULL AND k."pageId" = page."id" AND k."commentId" IS NULL`,
        changedAt: Prisma.sql`GREATEST(p."updatedAt", p."contentUpdatedAt")`,
        held: Prisma.sql`p`,
    },
    itemComment: {
        table: Prisma.sql`pm."PmComment"`,
        own: Prisma.sql`AND t."workItemId" IS NOT NULL`,
        id: Prisma.sql`c."id"`,
        from: Prisma.sql`pm."PmComment" c JOIN pm."WorkItem" w ON w."id" = c."workItemId" AND w."tenantId" = c."tenantId" ${ITEM_OF}`,
        keys: Prisma.sql`c."workItemId" AS "workItemId", ${NO_KEY} AS "pageId", c."id" AS "commentId"`,
        sameSource: Prisma.sql`k."commentId" = page."id"`,
        changedAt: COMMENT_CHANGED,
        held: Prisma.sql`c, w`,
    },
    pageComment: {
        table: Prisma.sql`pm."PmComment"`,
        own: Prisma.sql`AND t."pageId" IS NOT NULL`,
        id: Prisma.sql`c."id"`,
        from: Prisma.sql`pm."PmComment" c JOIN pm."Page" p ON p."id" = c."pageId" AND p."tenantId" = c."tenantId" ${PAGE_OF}`,
        keys: Prisma.sql`${NO_KEY} AS "workItemId", c."pageId" AS "pageId", c."id" AS "commentId"`,
        sameSource: Prisma.sql`k."commentId" = page."id"`,
        changedAt: COMMENT_CHANGED,
        held: Prisma.sql`c, p`,
    },
};

/** The workspace's live texts of one kind, on live records outside deleted projects. */
function live(ctx: Ctx, kind: KnowledgeKind): Prisma.Sql {
    const item = Prisma.sql`w."tenantId" = ${ctx.tenantId} AND w."deletedAt" IS NULL`;
    const page = Prisma.sql`p."tenantId" = ${ctx.tenantId} AND p."deletedAt" IS NULL AND (p."projectId" IS NULL OR pr."deletedAt" IS NULL)`;
    const comment = Prisma.sql`c."tenantId" = ${ctx.tenantId} AND c."deletedAt" IS NULL`;
    if (kind === 'item') return item;
    if (kind === 'page') return page;
    return Prisma.sql`${comment} AND ${kind === 'itemComment' ? item : page}`;
}
