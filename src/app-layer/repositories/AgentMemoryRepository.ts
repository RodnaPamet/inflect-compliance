/**
 * Agent memory — repository (agent memory, Step 1; `docs/agent-memory-design.md`).
 *
 * The ONLY writer of `AgentMemory` (`tests/guards/agent-memory-single-write-seam.test.ts`).
 * Every call but the last three runs inside `runInTenantContext` at the usecase
 * layer, so `db` is the tenant-bound client and RLS holds the tenant; the last
 * three are the sweep's and the erasure's (Step 8), on the global client; every query ALSO names
 * `tenantId` and `agentId`, because inside a tenant a memory is its agent's
 * alone and that half is a WHERE, not a policy.
 *
 * Three rules every method keeps:
 *
 *   - A LIVE read is `supersededAt IS NULL AND expiresAt > now`. There is one
 *     helper for it (`liveWhere`), so no reader can forget the expiry.
 *   - `memoryText` and `memoryEmbedding` never appear in a `where` or an
 *     `orderBy`: they are ciphertext at rest, so a comparison would compare
 *     ciphertext. Dedupe is by `textDigest`.
 *   - Every `findMany` is bounded, and a capped read takes ONE MORE row than it
 *     returns, so "exactly the cap" and "more than the cap" are told apart.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '../types';

/** The most live memories one agent may hold. A recall decrypts at most this many. */
export const AGENT_MEMORY_MAX_LIVE = 500;

/**
 * The most rows the operator list returns: every live memory an agent may hold,
 * so a person can read and delete each one recall can return.
 */
export const AGENT_MEMORY_LIST_MAX = AGENT_MEMORY_MAX_LIVE;

/** The most agents the Memory page's index lists (Step 9). */
export const AGENT_MEMORY_AGENTS_MAX = 500;

/** The columns an operator read returns: never the vector. */
const LIST_SELECT = {
    id: true,
    agentId: true,
    policyCardVersion: true,
    profileVersion: true,
    sourceRunId: true,
    addedByUserId: true,
    memoryText: true,
    category: true,
    provenance: true,
    subjectUserId: true,
    supersedesId: true,
    supersededAt: true,
    expiresAt: true,
    createdAt: true,
} as const satisfies Prisma.AgentMemorySelect;

export type AgentMemoryListRow = Prisma.AgentMemoryGetPayload<{ select: typeof LIST_SELECT }>;

/** The columns recall reads: the vector and its space, and the text to return. */
const RECALL_SELECT = {
    id: true,
    memoryText: true,
    memoryEmbedding: true,
    embeddingRevision: true,
    embeddingDims: true,
    category: true,
    provenance: true,
    policyCardVersion: true,
    sourceRunId: true,
    createdAt: true,
    expiresAt: true,
} as const satisfies Prisma.AgentMemorySelect;

export type AgentMemoryRecallRow = Prisma.AgentMemoryGetPayload<{ select: typeof RECALL_SELECT }>;

/** One memory to insert, already sanitised, digested, encoded and guarded by the usecase. */
export interface AgentMemoryInsert {
    readonly agentId: string;
    readonly policyCardVersion: number;
    readonly profileVersion: number | null;
    readonly sourceRunId: string | null;
    /** The person who added it, or null for a fact the agent's own run learned. Never both (CHECK). */
    readonly addedByUserId: string | null;
    readonly memoryText: string;
    readonly memoryEmbedding: string;
    readonly embeddingRevision: string;
    readonly embeddingDims: number;
    readonly textDigest: string;
    readonly category: string;
    readonly subjectUserId: string | null;
    readonly supersedesId: string | null;
    readonly expiresAt: Date;
}

function liveWhere(ctx: RequestContext, agentId: string, now: Date): Prisma.AgentMemoryWhereInput {
    return { tenantId: ctx.tenantId, agentId, supersededAt: null, expiresAt: { gt: now } };
}

export class AgentMemoryRepository {
    /**
     * Serialise the writers of one agent's memories until this transaction
     * ends. Taken before any read of its current rows, so a second writer reads
     * what the first committed. `$executeRawUnsafe` with a bound parameter: the
     * function returns void, which `$queryRaw` cannot deserialize.
     */
    static async lockAgent(db: PrismaTx, ctx: RequestContext, agentId: string): Promise<void> {
        await db.$executeRawUnsafe(
            `SELECT pg_advisory_xact_lock(hashtext($1))`,
            `agent-memory:${ctx.tenantId}:${agentId}`,
        );
    }

    /** Whether the agent already holds a memory this run wrote, live or not. */
    static async holdsRowFromRun(
        db: PrismaTx,
        ctx: RequestContext,
        agentId: string,
        sourceRunId: string,
    ): Promise<boolean> {
        const row = await db.agentMemory.findFirst({
            where: { tenantId: ctx.tenantId, sourceRunId, agentId },
            select: { id: true },
        });
        return row !== null;
    }

    /**
     * One agent's memories for the operator, newest first. Live only, or with
     * `includeHistory` also the superseded and expired ones. Reads one past
     * `limit` and reports `truncated`.
     */
    static async listForAgent(
        db: PrismaTx,
        ctx: RequestContext,
        agentId: string,
        options: { readonly now: Date; readonly includeHistory: boolean; readonly limit: number },
    ): Promise<{ rows: AgentMemoryListRow[]; truncated: boolean }> {
        const limit = Math.max(1, Math.min(options.limit, AGENT_MEMORY_LIST_MAX));
        const rows = await db.agentMemory.findMany({
            where: options.includeHistory ? { tenantId: ctx.tenantId, agentId } : liveWhere(ctx, agentId, options.now),
            select: LIST_SELECT,
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: limit + 1,
        });
        return { rows: rows.slice(0, limit), truncated: rows.length > limit };
    }

    /**
     * Every LIVE memory of one agent, for recall, at most `AGENT_MEMORY_MAX_LIVE`.
     * Reads one past the cap and reports `truncated`: a recall over part of the
     * set is told so, never served as if it were the whole.
     */
    static async listLiveForRecall(
        db: PrismaTx,
        ctx: RequestContext,
        agentId: string,
        now: Date,
        /** Only these kinds (Step 5: the run's version names the kinds it recalls). Absent: every kind. */
        categories?: readonly string[],
    ): Promise<{ rows: AgentMemoryRecallRow[]; truncated: boolean }> {
        const rows = await db.agentMemory.findMany({
            where: {
                ...liveWhere(ctx, agentId, now),
                ...(categories !== undefined ? { category: { in: [...categories] } } : {}),
            },
            select: RECALL_SELECT,
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: AGENT_MEMORY_MAX_LIVE + 1,
        });
        return { rows: rows.slice(0, AGENT_MEMORY_MAX_LIVE), truncated: rows.length > AGENT_MEMORY_MAX_LIVE };
    }

    /**
     * Per agent of the tenant: how many memories it holds, how many of them
     * are live, and when it last remembered (Step 9, the Memory page). Counts
     * only: no text is read. At most `AGENT_MEMORY_AGENTS_MAX` agents, read one
     * past and reported as `truncated`.
     */
    static async countByAgent(
        db: PrismaTx,
        ctx: RequestContext,
        now: Date,
    ): Promise<{
        rows: { agentId: string; total: number; live: number; lastRememberedAt: Date | null }[];
        truncated: boolean;
    }> {
        const all = await db.agentMemory.groupBy({
            by: ['agentId'],
            where: { tenantId: ctx.tenantId },
            _count: { _all: true },
            _max: { createdAt: true },
            orderBy: { agentId: 'asc' },
            take: AGENT_MEMORY_AGENTS_MAX + 1,
        });
        const kept = all.slice(0, AGENT_MEMORY_AGENTS_MAX);
        if (kept.length === 0) return { rows: [], truncated: false };
        const live = await db.agentMemory.groupBy({
            by: ['agentId'],
            where: {
                tenantId: ctx.tenantId,
                agentId: { in: kept.map((r) => r.agentId) },
                supersededAt: null,
                expiresAt: { gt: now },
            },
            _count: { _all: true },
            orderBy: { agentId: 'asc' },
            take: AGENT_MEMORY_AGENTS_MAX,
        });
        const liveBy = new Map(live.map((r) => [r.agentId, r._count._all]));
        return {
            truncated: all.length > AGENT_MEMORY_AGENTS_MAX,
            rows: kept.map((r) => ({
                agentId: r.agentId,
                total: r._count._all,
                live: liveBy.get(r.agentId) ?? 0,
                lastRememberedAt: r._max.createdAt ?? null,
            })),
        };
    }

    /** How many live memories the agent holds. */
    static async countLive(db: PrismaTx, ctx: RequestContext, agentId: string, now: Date): Promise<number> {
        return db.agentMemory.count({ where: liveWhere(ctx, agentId, now) });
    }

    /**
     * The NOT-superseded rows of one agent carrying any of `digests`, live or
     * expired: the partial unique index counts an expired row too, so the writer
     * must see it to supersede it before learning the fact again. The revision
     * says whether recall can still compare it, and the kind and the person
     * whether a starting fact takes its place.
     */
    static async findCurrentByDigests(
        db: PrismaTx,
        ctx: RequestContext,
        agentId: string,
        digests: readonly string[],
    ): Promise<
        { id: string; textDigest: string; embeddingRevision: string; expiresAt: Date; category: string; addedByUserId: string | null }[]
    > {
        if (digests.length === 0) return [];
        return db.agentMemory.findMany({
            where: { tenantId: ctx.tenantId, agentId, supersededAt: null, textDigest: { in: [...digests] } },
            select: { id: true, textDigest: true, embeddingRevision: true, expiresAt: true, category: true, addedByUserId: true },
            take: digests.length,
        });
    }

    /**
     * The NOT-superseded rows of one agent among `ids`: what a supersede may
     * name. Never a fact a person added (D-MEM-12): text a run read could then
     * retire what a person wrote. The run's own fact is kept beside it.
     */
    static async findCurrentByIds(
        db: PrismaTx,
        ctx: RequestContext,
        agentId: string,
        ids: readonly string[],
    ): Promise<{ id: string; expiresAt: Date }[]> {
        if (ids.length === 0) return [];
        return db.agentMemory.findMany({
            where: { tenantId: ctx.tenantId, agentId, supersededAt: null, addedByUserId: null, id: { in: [...ids] } },
            select: { id: true, expiresAt: true },
            take: ids.length,
        });
    }

    /** Insert one memory. The usecase has done every check; the database holds the shape. */
    static async insert(db: PrismaTx, ctx: RequestContext, row: AgentMemoryInsert): Promise<{ id: string }> {
        return db.agentMemory.create({
            data: {
                tenantId: ctx.tenantId,
                agentId: row.agentId,
                policyCardVersion: row.policyCardVersion,
                profileVersion: row.profileVersion,
                sourceRunId: row.sourceRunId,
                addedByUserId: row.addedByUserId,
                provenance: row.addedByUserId !== null ? 'TENANT_AUTHORED' : 'THIRD_PARTY_INGESTED',
                memoryText: row.memoryText,
                memoryEmbedding: row.memoryEmbedding,
                embeddingRevision: row.embeddingRevision,
                embeddingDims: row.embeddingDims,
                textDigest: row.textDigest,
                category: row.category,
                // The only verdict written: a fact either guard flags is dropped.
                guardVerdict: 'CLEAN',
                guardRuleIds: [],
                subjectUserId: row.subjectUserId,
                supersedesId: row.supersedesId,
                expiresAt: row.expiresAt,
            },
            select: { id: true },
        });
    }

    /**
     * Stamp memories as superseded, once. Conditional on `supersededAt IS NULL`,
     * so the count is the caller's evidence that no concurrent writer got there
     * first; the trigger refuses moving a stamp anyway.
     */
    static async stampSuperseded(
        db: PrismaTx,
        ctx: RequestContext,
        agentId: string,
        ids: readonly string[],
        at: Date,
    ): Promise<number> {
        if (ids.length === 0) return 0;
        const res = await db.agentMemory.updateMany({
            where: { tenantId: ctx.tenantId, agentId, supersededAt: null, id: { in: [...ids] } },
            data: { supersededAt: at },
        });
        return res.count;
    }

    /** Delete one memory outright, a person's act. Zero when it is not this agent's. */
    static async deleteOne(db: PrismaTx, ctx: RequestContext, agentId: string, memoryId: string): Promise<number> {
        const res = await db.agentMemory.deleteMany({ where: { tenantId: ctx.tenantId, agentId, id: memoryId } });
        return res.count;
    }

    /** Delete every memory of one agent, history included, a person's act. */
    static async deleteAllForAgent(db: PrismaTx, ctx: RequestContext, agentId: string): Promise<number> {
        const res = await db.agentMemory.deleteMany({ where: { tenantId: ctx.tenantId, agentId } });
        return res.count;
    }

    // ── The two deletes no person makes (agent memory, Step 8, D-MEM-10) ──
    //
    // Both run outside any request, on the global client: the daily sweep in
    // `jobs/data-lifecycle.ts` and the DSAR erasure in `jobs/dsar-erasure.ts`
    // are their only callers. So they take no request context, and each states
    // its whole scope in its own WHERE: a date and a tenant, or a person.

    /**
     * The daily sweep: delete one tenant's memories whose retention has passed
     * (`expiresAt < now`). Recall stopped returning them at `expiresAt`.
     */
    static async purgeExpired(db: AgentMemoryDeleteDb, tenantId: string, now: Date): Promise<number> {
        const res = await db.agentMemory.deleteMany({ where: { tenantId, expiresAt: { lt: now } } });
        return res.count;
    }

    /**
     * The daily sweep: delete one tenant's memories that a newer one replaced
     * at or before `cutoff` (now less the tenant's keep period). Recall stopped
     * returning them when they were replaced. `supersedesId` is a plain id, so
     * the memory that replaced one is unaffected.
     */
    static async purgeReplaced(db: AgentMemoryDeleteDb, tenantId: string, cutoff: Date): Promise<number> {
        const res = await db.agentMemory.deleteMany({
            where: { tenantId, supersededAt: { not: null, lte: cutoff } },
        });
        return res.count;
    }

    /**
     * The DSAR erasure: delete every memory linked to the erased person, in
     * every tenant, inside the erasure's own transaction. `subjectUserId` is set
     * when a fact named one member by address (D-MEM-8); a name the extraction
     * did not mark carries no link and is not found here.
     */
    static async deleteNamingPerson(db: AgentMemoryErasureDb, userId: string): Promise<number> {
        if (!userId) throw new Error('agent-memory: refusing to delete by an empty subject id.');
        const res = await db.agentMemory.deleteMany({ where: { subjectUserId: userId } });
        return res.count;
    }
}

/** The client the sweep's deletes need: the global client, or a test's. */
export interface AgentMemoryDeleteDb {
    agentMemory: {
        deleteMany(args: { where: Prisma.AgentMemoryWhereInput }): Promise<{ count: number }>;
    };
}

/** The client the erasure's delete needs (a narrower shape, so the erasure probe can serve it). */
export interface AgentMemoryErasureDb {
    agentMemory: {
        deleteMany(args: { where: { subjectUserId: string } }): Promise<{ count: number }>;
    };
}
