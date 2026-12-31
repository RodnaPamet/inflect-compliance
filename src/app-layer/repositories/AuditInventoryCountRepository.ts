/**
 * THE ONLY WRITER of an auditor's test counts (Infleqt Audit 7b):
 * `AuditInventoryCount`, its places, lines and entries
 * (`tests/guards/audit-dataset-single-write-seam.test.ts`). It adds, and sets a
 * count aside once; it changes and deletes nothing else. The callers hold the
 * audit's row: shared to count, so people count side by side, and for themselves
 * to draw or to set aside.
 */
import { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { COUNTS_PER_AUDIT, COUNT_LINES_MAX } from '@/lib/audit-inventory/draw';
import { ENTRIES_PER_LINE, PLACE_RECORDS_PER_COUNT } from '@/lib/audit-inventory/count';
import type { RequestContext } from '../types';

type Ctx = Pick<RequestContext, 'tenantId'>;
type Actor = Pick<RequestContext, 'tenantId' | 'userId'>;

export type StoredCount = Prisma.AuditInventoryCountGetPayload<object>;
/** The file of its list. The list's own row stays when its rows are deleted. */
const DRAWN_FROM = { dataset: { select: { sourceFileSha256: true, sheetName: true } } } as const satisfies Prisma.AuditInventoryCountInclude;
export type StoredDraw = Prisma.AuditInventoryCountGetPayload<{ include: typeof DRAWN_FROM }>;
export type StoredLine = Prisma.AuditInventoryCountLineGetPayload<object>;
export type StoredEntry = Prisma.AuditInventoryCountEntryGetPayload<object>;
export type StoredPlace = Prisma.AuditInventoryCountPlaceGetPayload<object>;

/** What the counting of a line may know of it: nothing of the book, nor why it was chosen. */
const BLIND_LINE_SELECT = { id: true, itemCode: true, itemName: true, unit: true, place: true, basis: true } as const satisfies Prisma.AuditInventoryCountLineSelect;
export type BlindLine = Prisma.AuditInventoryCountLineGetPayload<{ select: typeof BLIND_LINE_SELECT }>;

export interface CountProgress {
    all: number;
    toCount: number;
    counted: number;
    notCounted: number;
    withdrawn: number;
}

export class AuditInventoryCountRepository {
    // ─── Counts ───

    /** The newest first. An audit takes no more than this reads. */
    static async listForAudit(db: PrismaTx, ctx: Ctx, auditId: string): Promise<StoredCount[]> {
        return db.auditInventoryCount.findMany({ where: { tenantId: ctx.tenantId, auditId }, orderBy: { number: 'desc' }, take: COUNTS_PER_AUDIT });
    }

    /** The number and label of each, for the way back from a finding or a request (7f). */
    static async namesOf(db: PrismaTx, ctx: Ctx, countIds: readonly string[]): Promise<Array<{ id: string; number: number; label: string }>> {
        if (countIds.length === 0) return [];
        return db.auditInventoryCount.findMany({ where: { tenantId: ctx.tenantId, id: { in: [...countIds] } }, select: { id: true, number: true, label: true }, take: countIds.length });
    }

    static async get(db: PrismaTx, ctx: Ctx, countId: string): Promise<StoredCount | null> {
        return db.auditInventoryCount.findFirst({ where: { id: countId, tenantId: ctx.tenantId, audit: { deletedAt: null } } });
    }

    static async findByCommand(db: PrismaTx, ctx: Ctx, commandKey: string): Promise<StoredCount | null> {
        return db.auditInventoryCount.findUnique({ where: { tenantId_commandKey: { tenantId: ctx.tenantId, commandKey } } });
    }

    /** Every draw of an audit, the first one first, whatever became of it, with the client's file it came from. */
    static async drawsOf(db: PrismaTx, ctx: Ctx, auditId: string): Promise<StoredDraw[]> {
        return db.auditInventoryCount.findMany({ where: { tenantId: ctx.tenantId, auditId, datasetId: { not: null } }, orderBy: { number: 'asc' }, take: COUNTS_PER_AUDIT, include: DRAWN_FROM });
    }

    /** When the draws of the last hour were made, the first one first. */
    static async drawnSince(db: PrismaTx, ctx: Ctx, since: Date, most: number): Promise<Date[]> {
        const drawn = await db.auditInventoryCount.findMany({ where: { tenantId: ctx.tenantId, createdAt: { gt: since }, datasetId: { not: null } }, orderBy: { createdAt: 'desc' }, take: most, select: { createdAt: true } });
        return drawn.map(({ createdAt }) => createdAt).reverse();
    }

    /** What stands on a dataset: the counts drawn from it and not set aside. */
    static async standingOn(db: PrismaTx, ctx: Ctx, datasetId: string): Promise<Array<{ id: string; number: number }>> {
        return db.auditInventoryCount.findMany({ where: { tenantId: ctx.tenantId, datasetId, setAsideAt: null }, orderBy: { number: 'asc' }, take: COUNTS_PER_AUDIT, select: { id: true, number: true } });
    }

    /** The count and its lines. The caller holds the audit's row, which keeps the numbers 1, 2, 3 apart. */
    static async add(
        db: PrismaTx,
        ctx: Actor,
        count: Omit<Prisma.AuditInventoryCountUncheckedCreateInput, 'id' | 'tenantId' | 'drawnByUserId' | 'createdAt' | 'version' | 'lines' | 'placeRecords'>,
        lines: ReadonlyArray<Omit<Prisma.AuditInventoryCountLineCreateManyInput, 'id' | 'tenantId' | 'countId' | 'createdAt'>>,
    ): Promise<StoredCount> {
        const stored = await db.auditInventoryCount.create({ data: { ...count, tenantId: ctx.tenantId, drawnByUserId: ctx.userId } });
        if (lines.length > 0) await db.auditInventoryCountLine.createMany({ data: lines.map((line) => ({ ...line, tenantId: ctx.tenantId, countId: stored.id })) });
        return stored;
    }

    /** Null: it is no longer as the caller saw it. */
    static async setAside(db: PrismaTx, ctx: Actor, countId: string, version: number, why: { code: string; note: string | null }): Promise<StoredCount | null> {
        const { count } = await db.auditInventoryCount.updateMany({
            where: { id: countId, tenantId: ctx.tenantId, version, setAsideAt: null },
            data: { version: version + 1, setAsideAt: new Date(), setAsideByUserId: ctx.userId, setAsideCode: why.code, setAsideNote: why.note },
        });
        return count === 1 ? this.get(db, ctx, countId) : null;
    }

    /** How far each count is, by the rule of `standingOf` (`lib/audit-inventory/count.ts`). The entries are read once, not once a line. */
    static async progressOf(db: PrismaTx, ctx: Ctx, countIds: readonly string[]): Promise<Map<string, CountProgress>> {
        if (countIds.length === 0) return new Map();
        const rows = await db.$queryRaw<Array<CountProgress & { countId: string }>>`
            WITH e AS MATERIALIZED (
                    SELECT "id", "lineId", "round", "kind", "quantity", "replacesEntryId", max("round") OVER (PARTITION BY "lineId") AS "last"
                      FROM "AuditInventoryCountEntry" WHERE "tenantId" = ${ctx.tenantId} AND "countId" = ANY (${[...countIds]}::text[])),
                 s AS (
                    SELECT e."lineId", CASE WHEN bool_or(e."kind" = 'WITHDRAWN') THEN 'WITHDRAWN' WHEN bool_or(e."quantity" IS NOT NULL) THEN 'COUNTED'
                                            WHEN bool_or(e."kind" = 'NOT_COUNTED') THEN 'NOT_COUNTED' END AS "state"
                      FROM e WHERE e."round" = e."last" AND e."id" NOT IN (SELECT c."replacesEntryId" FROM e c WHERE c."replacesEntryId" IS NOT NULL)
                     GROUP BY e."lineId")
            SELECT l."countId", count(*)::int AS "all", count(*) FILTER (WHERE s."state" = 'COUNTED')::int AS "counted", count(*) FILTER (WHERE s."state" = 'NOT_COUNTED')::int AS "notCounted",
                   count(*) FILTER (WHERE s."state" = 'WITHDRAWN')::int AS "withdrawn", count(*) FILTER (WHERE s."state" IS NULL)::int AS "toCount"
              FROM "AuditInventoryCountLine" l LEFT JOIN s ON s."lineId" = l."id"
             WHERE l."tenantId" = ${ctx.tenantId} AND l."countId" = ANY (${[...countIds]}::text[])
             GROUP BY l."countId"`;
        return new Map(rows.map(({ countId, ...progress }) => [countId, progress]));
    }

    /**
     * Everything recorded in each count, as one text that is another as soon as there is
     * one record more. Records are never changed, so their ids are enough.
     */
    static async markOfRecords(db: PrismaTx, ctx: Ctx, countIds: readonly string[]): Promise<Map<string, string>> {
        if (countIds.length === 0) return new Map();
        const ids = [...countIds];
        const rows = await db.$queryRaw<Array<{ countId: string; mark: string }>>`
            SELECT "countId", encode(sha256(convert_to(string_agg("id", ' ' ORDER BY "id" COLLATE "C"), 'UTF8')), 'hex') AS "mark"
              FROM (SELECT "countId", "id" FROM "AuditInventoryCountLine" WHERE "tenantId" = ${ctx.tenantId} AND "countId" = ANY (${ids}::text[])
                    UNION ALL SELECT "countId", "id" FROM "AuditInventoryCountEntry" WHERE "tenantId" = ${ctx.tenantId} AND "countId" = ANY (${ids}::text[])
                    UNION ALL SELECT "countId", "id" FROM "AuditInventoryCountPlace" WHERE "tenantId" = ${ctx.tenantId} AND "countId" = ANY (${ids}::text[])) r
             GROUP BY "countId"`;
        return new Map(rows.map(({ countId, mark }) => [countId, mark]));
    }

    // ─── Lines ───

    static async lines(db: PrismaTx, ctx: Ctx, countId: string): Promise<StoredLine[]> {
        return db.auditInventoryCountLine.findMany({ where: { tenantId: ctx.tenantId, countId }, orderBy: [{ listLineNo: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }, { id: 'asc' }], take: COUNT_LINES_MAX });
    }

    /** What was taken for certain or drawn, of each of these counts. */
    static async sampleOf(db: PrismaTx, ctx: Ctx, countIds: readonly string[]): Promise<StoredLine[]> {
        if (countIds.length === 0) return [];
        return db.auditInventoryCountLine.findMany({ where: { tenantId: ctx.tenantId, countId: { in: [...countIds] }, basis: { in: ['CERTAIN', 'DRAWN'] } }, orderBy: [{ countId: 'asc' }, { id: 'asc' }], take: countIds.length * COUNT_LINES_MAX });
    }

    /** The lines of these counts with goods that somebody called damaged, whether or not that still counts. */
    static async linesWithDamage(db: PrismaTx, ctx: Ctx, countIds: readonly string[]): Promise<StoredLine[]> {
        if (countIds.length === 0) return [];
        return db.auditInventoryCountLine.findMany({ where: { tenantId: ctx.tenantId, countId: { in: [...countIds] }, itemCode: { not: null }, entries: { some: { damaged: { gt: 0 } } } }, orderBy: [{ countId: 'asc' }, { id: 'asc' }], take: countIds.length * COUNT_LINES_MAX });
    }

    static async blindLines(db: PrismaTx, ctx: Ctx, countId: string): Promise<BlindLine[]> {
        return db.auditInventoryCountLine.findMany({ where: { tenantId: ctx.tenantId, countId }, orderBy: { id: 'asc' }, take: COUNT_LINES_MAX, select: BLIND_LINE_SELECT });
    }

    static async blindLine(db: PrismaTx, ctx: Ctx, countId: string, lineId: string): Promise<BlindLine | null> {
        return db.auditInventoryCountLine.findFirst({ where: { tenantId: ctx.tenantId, countId, id: lineId }, select: BLIND_LINE_SELECT });
    }

    static async line(db: PrismaTx, ctx: Ctx, countId: string, lineId: string): Promise<StoredLine | null> {
        return db.auditInventoryCountLine.findFirst({ where: { tenantId: ctx.tenantId, countId, id: lineId } });
    }

    static async lineByCommand(db: PrismaTx, ctx: Ctx, commandKey: string): Promise<StoredLine | null> {
        return db.auditInventoryCountLine.findUnique({ where: { tenantId_commandKey: { tenantId: ctx.tenantId, commandKey } } });
    }

    static async lineOf(db: PrismaTx, ctx: Ctx, countId: string, itemCode: string, place: string): Promise<BlindLine | null> {
        return db.auditInventoryCountLine.findFirst({ where: { tenantId: ctx.tenantId, countId, itemCode, place }, select: BLIND_LINE_SELECT });
    }

    /** The lines these items have in these counts, by count and place. */
    static async linesOfItems(db: PrismaTx, ctx: Ctx, countIds: readonly string[], itemCodes: readonly string[]): Promise<StoredLine[]> {
        if (countIds.length === 0 || itemCodes.length === 0) return [];
        return db.auditInventoryCountLine.findMany({ where: { tenantId: ctx.tenantId, countId: { in: [...countIds] }, itemCode: { in: [...itemCodes] } }, orderBy: [{ countId: 'asc' }, { place: 'asc' }], take: COUNTS_PER_AUDIT * COUNT_LINES_MAX });
    }

    static async howManyLines(db: PrismaTx, ctx: Ctx, countId: string): Promise<number> {
        return db.auditInventoryCountLine.count({ where: { tenantId: ctx.tenantId, countId } });
    }

    static async hasLineIn(db: PrismaTx, ctx: Ctx, countId: string, place: string): Promise<boolean> {
        return (await db.auditInventoryCountLine.findFirst({ where: { tenantId: ctx.tenantId, countId, place }, select: { id: true } })) !== null;
    }

    static async addLine(db: PrismaTx, ctx: Actor, line: Omit<Prisma.AuditInventoryCountLineUncheckedCreateInput, 'id' | 'tenantId' | 'addedByUserId' | 'createdAt' | 'entries'>): Promise<StoredLine> {
        return db.auditInventoryCountLine.create({ data: { ...line, tenantId: ctx.tenantId, addedByUserId: ctx.userId } });
    }

    // ─── Entries ───

    static async entries(db: PrismaTx, ctx: Ctx, countId: string): Promise<StoredEntry[]> {
        return db.auditInventoryCountEntry.findMany({ where: { tenantId: ctx.tenantId, countId }, orderBy: [{ lineId: 'asc' }, { ordinal: 'asc' }], take: COUNT_LINES_MAX * ENTRIES_PER_LINE });
    }

    static async entriesOfLine(db: PrismaTx, ctx: Ctx, lineId: string): Promise<StoredEntry[]> {
        return db.auditInventoryCountEntry.findMany({ where: { tenantId: ctx.tenantId, lineId }, orderBy: { ordinal: 'asc' }, take: ENTRIES_PER_LINE });
    }

    /** Of each of these lines, the first one first. */
    static async entriesOfLines(db: PrismaTx, ctx: Ctx, lineIds: readonly string[]): Promise<StoredEntry[]> {
        if (lineIds.length === 0) return [];
        return db.auditInventoryCountEntry.findMany({ where: { tenantId: ctx.tenantId, lineId: { in: [...lineIds] } }, orderBy: [{ lineId: 'asc' }, { ordinal: 'asc' }], take: lineIds.length * ENTRIES_PER_LINE });
    }

    /** Of every line of each of these counts, of each line the first one first. */
    static async entriesOfCounts(db: PrismaTx, ctx: Ctx, countIds: readonly string[]): Promise<StoredEntry[]> {
        if (countIds.length === 0) return [];
        return db.auditInventoryCountEntry.findMany({ where: { tenantId: ctx.tenantId, countId: { in: [...countIds] } }, orderBy: [{ lineId: 'asc' }, { ordinal: 'asc' }], take: countIds.length * COUNT_LINES_MAX * ENTRIES_PER_LINE });
    }

    static async hasEntry(db: PrismaTx, ctx: Ctx, countId: string, entryId: string): Promise<boolean> {
        return (await db.auditInventoryCountEntry.findFirst({ where: { tenantId: ctx.tenantId, countId, id: entryId }, select: { id: true } })) !== null;
    }

    static async entryByCommand(db: PrismaTx, ctx: Ctx, commandKey: string): Promise<StoredEntry | null> {
        return db.auditInventoryCountEntry.findUnique({ where: { tenantId_commandKey: { tenantId: ctx.tenantId, commandKey } } });
    }

    static async addEntry(db: PrismaTx, ctx: Actor, entry: Omit<Prisma.AuditInventoryCountEntryUncheckedCreateInput, 'id' | 'tenantId' | 'recordedByUserId' | 'recordedAt'>): Promise<StoredEntry> {
        return db.auditInventoryCountEntry.create({ data: { ...entry, tenantId: ctx.tenantId, recordedByUserId: ctx.userId } });
    }

    // ─── Places ───

    /** Every record of a count's places, of each the newest first. A count takes no more than this reads. */
    static async placeRecords(db: PrismaTx, ctx: Ctx, countId: string): Promise<StoredPlace[]> {
        return db.auditInventoryCountPlace.findMany({ where: { tenantId: ctx.tenantId, countId }, orderBy: [{ place: 'asc' }, { ordinal: 'desc' }], take: PLACE_RECORDS_PER_COUNT });
    }

    /** Those that correct the day of what was counted there, of all these counts. */
    static async dayCorrections(db: PrismaTx, ctx: Ctx, countIds: readonly string[]): Promise<StoredPlace[]> {
        if (countIds.length === 0) return [];
        return db.auditInventoryCountPlace.findMany({ where: { tenantId: ctx.tenantId, countId: { in: [...countIds] }, countedOn: { not: null } }, orderBy: [{ countId: 'asc' }, { place: 'asc' }, { ordinal: 'desc' }], take: countIds.length * PLACE_RECORDS_PER_COUNT });
    }

    static async howManyPlaceRecords(db: PrismaTx, ctx: Ctx, countId: string): Promise<number> {
        return db.auditInventoryCountPlace.count({ where: { tenantId: ctx.tenantId, countId } });
    }

    static async lastPlaceRecord(db: PrismaTx, ctx: Ctx, countId: string, place: string): Promise<StoredPlace | null> {
        return db.auditInventoryCountPlace.findFirst({ where: { tenantId: ctx.tenantId, countId, place }, orderBy: { ordinal: 'desc' } });
    }

    static async placeByCommand(db: PrismaTx, ctx: Ctx, commandKey: string): Promise<StoredPlace | null> {
        return db.auditInventoryCountPlace.findUnique({ where: { tenantId_commandKey: { tenantId: ctx.tenantId, commandKey } } });
    }

    static async addPlaceRecord(db: PrismaTx, ctx: Actor, record: Omit<Prisma.AuditInventoryCountPlaceUncheckedCreateInput, 'id' | 'tenantId' | 'recordedByUserId' | 'recordedAt'>): Promise<StoredPlace> {
        return db.auditInventoryCountPlace.create({ data: { ...record, tenantId: ctx.tenantId, recordedByUserId: ctx.userId } });
    }

    // ─── Turns ───

    /** Those who write to one line, one row of a run, one place, the lines or the evidence of one count and those who send one command twice wait for each other, for milliseconds, and for nobody else. Held until the transaction ends. */
    static async waitTurn(db: PrismaTx, ctx: Ctx, on: `line:${string}` | `result:${string}` | `place:${string}` | `lines:${string}` | `evidence:${string}` | `command:${string}` | `cutoff:${string}` | `follow-up:${string}`): Promise<void> {
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('audit-inventory-count'), hashtext(${`${ctx.tenantId}:${on}`}))`;
    }
}
