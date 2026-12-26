/**
 * The PM module's checklist records, their check results and sign-offs (Islestone
 * module A33b; Islestone's `ChecklistRecordRepository.ts`, sub-phase 4.5b, same
 * licensor; its ADR 0018). Every query filters by `tenantId` (row-level security
 * scopes it too). `app_user` holds no DELETE on the three tables: a record is
 * cancelled, never deleted.
 *
 * - Every record write takes the record's row `FOR UPDATE` first
 *   ({@link ChecklistRecordRepository.lock}), so the triggers never race the
 *   usecases' own checks.
 * - The only writers of a result's content are {@link insertResult} and
 *   {@link updateResult}, called by `recordCheckResult` alone; the only writers
 *   that repoint or remove one, and the only caller of {@link setMoveMarker}, are
 *   the move's (`tests/guards/pm-checklist-result-seam.test.ts`).
 * - Every writer records the record's change notice (A28).
 */
import { Prisma, type CheckResultValue, type ChecklistRecordStatus, type FileCheck } from '@prisma/client';

import type { PrismaTx } from '@/lib/db-context';
import type { EvidenceCounts } from '@/lib/pm/checklists/record-types';
import { EVIDENCE_PER_CHECK_RESULT } from '@/lib/pm/files/attachments';
import { CHECKLIST_CHECKS_MAX, CHECKLIST_SECTIONS_MAX } from '@/lib/pm/checklists/types';
import { servableRefusal } from '@/lib/pm/files/servable';
import { recordNotice } from '@/lib/pm/live/collector';

import type { ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import type { RequestContext } from '@/app-layer/types';

type Ctx = Pick<RequestContext, 'tenantId' | 'userId'>;

/** A record keeps every result a move removed: far beyond what moves leave behind. */
export const RECORD_RESULTS_TAKE = CHECKLIST_CHECKS_MAX * 8;
/** The most records one sweep queues a PDF of, and the most PDFs it draws again. */
const PDF_SWEEP_PAGE = 100;
/** Sign-off rows of one record, superseded ones included. */
export const RECORD_SIGN_OFFS_TAKE = CHECKLIST_SECTIONS_MAX * 16;

/** A record with what its lists and its page name of its checklist, version and project. */
export interface ChecklistRecordHeader {
    id: string;
    projectId: string;
    checklistId: string;
    versionId: string;
    workItemId: string | null;
    name: string | null;
    status: ChecklistRecordStatus;
    recipientListId: string | null;
    startedByUserId: string;
    startedAt: Date;
    completedByUserId: string | null;
    completedAt: Date | null;
    cancelledByUserId: string | null;
    cancelledAt: Date | null;
    contentHash: string | null;
    supersedesChecklistRecordId: string | null;
    version: number;
    versionNumber: number;
    versionContentHash: string;
    checklistName: string;
    checklistCurrentVersionNumber: number;
    checklistProjectId: string | null;
    projectName: string;
    projectKeyPrefix: string;
    projectArchivedAt: Date | null;
}

const HEADER_COLUMNS = Prisma.sql`
    w."id", w."projectId", w."checklistId", w."versionId", w."workItemId", w."name", w."status", w."recipientListId",
    w."startedByUserId", w."startedAt", w."completedByUserId", w."completedAt", w."cancelledByUserId", w."cancelledAt",
    w."contentHash", w."supersedesChecklistRecordId", w."version",
    v."number" AS "versionNumber", v."contentHash" AS "versionContentHash",
    c."name" AS "checklistName", c."currentVersionNumber" AS "checklistCurrentVersionNumber", c."projectId" AS "checklistProjectId",
    p."name" AS "projectName", p."keyPrefix" AS "projectKeyPrefix", p."archivedAt" AS "projectArchivedAt"`;

const HEADER_FROM = Prisma.sql`
    FROM "pm"."ChecklistRecord" w
    JOIN "pm"."ChecklistVersion" v ON v."id" = w."versionId" AND v."tenantId" = w."tenantId"
    JOIN "pm"."Checklist" c ON c."id" = w."checklistId" AND c."tenantId" = w."tenantId"
    JOIN "pm"."Project" p ON p."id" = w."projectId" AND p."tenantId" = w."tenantId"`;

/** The record's project is visible to the caller: live, and granted when grants apply. */
function visible(v: ProjectVisibility): Prisma.Sql {
    return v.kind === 'ALL' ? Prisma.sql`p."deletedAt" IS NULL` : Prisma.sql`p."deletedAt" IS NULL AND p."id" = ANY(${[...v.projectIds]}::text[])`;
}

function headerOf(row: ChecklistRecordHeader): ChecklistRecordHeader {
    return { ...row, version: Number(row.version), versionNumber: Number(row.versionNumber), checklistCurrentVersionNumber: Number(row.checklistCurrentVersionNumber) };
}

export interface ChecklistRecordListFilters {
    projectId?: string;
    checklistId?: string;
    status?: ChecklistRecordStatus;
    startedByUserId?: string;
    workItemId?: string;
    startedFrom?: Date;
    startedBefore?: Date;
}

export interface ChecklistRecordCursor {
    startedAt: Date;
    id: string;
}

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
    id: true,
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

export type ChecklistRecordSectionRow = Prisma.ChecklistSectionGetPayload<{ select: typeof sectionSelect }>;
export type ChecklistRecordCheckRow = Prisma.ChecklistCheckGetPayload<{ select: typeof checkSelect }>;

const resultSelect = {
    id: true,
    recordId: true,
    versionId: true,
    checkId: true,
    removedInVersionNumber: true,
    value: true,
    remark: true,
    workItemId: true,
    workItemOpenedHere: true,
    recordedByUserId: true,
    recordedAt: true,
    version: true,
} satisfies Prisma.CheckResultSelect;

export type CheckResultRow = Prisma.CheckResultGetPayload<{ select: typeof resultSelect }>;

const signOffSelect = {
    id: true,
    recordId: true,
    versionId: true,
    sectionId: true,
    signerUserId: true,
    signedByUserId: true,
    signedAt: true,
    resultsHash: true,
    supersededAt: true,
    carriedFromSignOffId: true,
} satisfies Prisma.ChecklistSignOffSelect;

export type SignOffRow = Prisma.ChecklistSignOffGetPayload<{ select: typeof signOffSelect }>;

/** A sign-off still to be given, with what a bell about it names and asks (A33d). */
export interface SignOffFacts {
    id: string;
    recordId: string;
    projectId: string;
    signerUserId: string | null;
    startedByUserId: string;
    sectionTitle: string;
    recordName: string | null;
    checklistName: string;
    projectName: string;
}

/** What a writer names so its notice is complete: the record's project and current version token. */
export interface NoticedChecklistRecord {
    id: string;
    projectId: string;
    version: number;
}

/** Sign-offs one read names: a removal's, at most this many. */
const OPEN_SIGN_OFFS_TAKE = 200;

/** The live, unsigned sign-offs of Started records of live, unarchived projects that `which` picks: in any other, nobody can sign or name a signer. */
async function signOffFacts(db: PrismaTx, ctx: Pick<Ctx, 'tenantId'>, which: Prisma.Sql): Promise<SignOffFacts[]> {
    return db.$queryRaw<SignOffFacts[]>(Prisma.sql`
        SELECT o."id", o."recordId", w."projectId", o."signerUserId", w."startedByUserId", s."title" AS "sectionTitle",
               w."name" AS "recordName", c."name" AS "checklistName", p."name" AS "projectName"
          FROM "pm"."ChecklistSignOff" o
          JOIN "pm"."ChecklistRecord" w ON w."id" = o."recordId" AND w."tenantId" = o."tenantId"
          JOIN "pm"."ChecklistSection" s ON s."id" = o."sectionId" AND s."tenantId" = o."tenantId"
          JOIN "pm"."Checklist" c ON c."id" = w."checklistId" AND c."tenantId" = w."tenantId"
          JOIN "pm"."Project" p ON p."id" = w."projectId" AND p."tenantId" = w."tenantId"
         WHERE o."tenantId" = ${ctx.tenantId} AND o."signedAt" IS NULL AND o."supersededAt" IS NULL AND ${which}
           AND w."status" = 'STARTED' AND p."deletedAt" IS NULL AND p."archivedAt" IS NULL
         ORDER BY o."id"
         LIMIT ${OPEN_SIGN_OFFS_TAKE}`);
}

function noticeOfRecord(w: NoticedChecklistRecord) {
    return { kind: 'checklistRecord' as const, op: 'upsert' as const, id: w.id, projectId: w.projectId, version: w.version };
}

export class ChecklistRecordRepository {
    // ─── The record ────────────────────────────────────────────

    /** Lock the record's row for this transaction: the first statement of every record write. */
    static async lock(db: PrismaTx, ctx: Pick<Ctx, 'tenantId'>, id: string): Promise<boolean> {
        const rows = await db.$queryRaw<Array<{ id: string }>>`
            SELECT "id" FROM "pm"."ChecklistRecord" WHERE "id" = ${id} AND "tenantId" = ${ctx.tenantId} FOR UPDATE`;
        return rows.length === 1;
    }

    /** One record whose project the caller sees (archived projects included), in one statement. */
    static async header(db: PrismaTx, ctx: Ctx, v: ProjectVisibility, id: string): Promise<ChecklistRecordHeader | null> {
        const rows = await db.$queryRaw<ChecklistRecordHeader[]>(Prisma.sql`
            SELECT ${HEADER_COLUMNS} ${HEADER_FROM}
             WHERE w."tenantId" = ${ctx.tenantId} AND w."id" = ${id} AND ${visible(v)}`);
        return rows[0] ? headerOf(rows[0]) : null;
    }

    /** The records of these ids whose project the reader sees (what a bell about one is asked again; A32d). */
    static async refsByIds(db: PrismaTx, ctx: Ctx, v: ProjectVisibility, ids: readonly string[]): Promise<Array<{ id: string; projectId: string }>> {
        if (ids.length === 0) return [];
        const project = v.kind === 'ALL' ? { deletedAt: null } : { deletedAt: null, id: { in: [...v.projectIds] } };
        return db.checklistRecord.findMany({ where: { tenantId: ctx.tenantId, id: { in: [...ids] }, project }, select: { id: true, projectId: true }, take: ids.length });
    }

    /** A cancelled record's reason (decrypted by the client's extension). */
    static async cancelReasonOf(db: PrismaTx, ctx: Ctx, id: string): Promise<string | null> {
        const row = await db.checklistRecord.findFirst({ where: { id, tenantId: ctx.tenantId }, select: { cancelReasonText: true } });
        return row?.cancelReasonText ?? null;
    }

    /**
     * Checklist records of visible projects, newest first, one page past `take`
     * left to the caller. By project and status on
     * `ChecklistRecord_tenantId_projectId_status_startedAt_idx`, by
     * checklist on `…_checklistId_startedAt_idx`, by item on `…_workItemId_idx`.
     */
    static async list(db: PrismaTx, ctx: Ctx, v: ProjectVisibility, filters: ChecklistRecordListFilters, take: number, cursor?: ChecklistRecordCursor): Promise<ChecklistRecordHeader[]> {
        const where: Prisma.Sql[] = [Prisma.sql`w."tenantId" = ${ctx.tenantId}`, visible(v)];
        if (filters.projectId) where.push(Prisma.sql`w."projectId" = ${filters.projectId}`);
        if (filters.checklistId) where.push(Prisma.sql`w."checklistId" = ${filters.checklistId}`);
        if (filters.status) where.push(Prisma.sql`w."status" = ${filters.status}::"pm"."ChecklistRecordStatus"`);
        if (filters.startedByUserId) where.push(Prisma.sql`w."startedByUserId" = ${filters.startedByUserId}`);
        if (filters.workItemId) where.push(Prisma.sql`w."workItemId" = ${filters.workItemId}`);
        if (filters.startedFrom) where.push(Prisma.sql`w."startedAt" >= ${filters.startedFrom}`);
        if (filters.startedBefore) where.push(Prisma.sql`w."startedAt" < ${filters.startedBefore}`);
        if (cursor) where.push(Prisma.sql`(w."startedAt", w."id") < (${cursor.startedAt}, ${cursor.id})`);
        const rows = await db.$queryRaw<ChecklistRecordHeader[]>(Prisma.sql`
            SELECT ${HEADER_COLUMNS} ${HEADER_FROM}
             WHERE ${Prisma.join(where, ' AND ')}
             ORDER BY w."startedAt" DESC, w."id" DESC
             LIMIT ${take}`);
        return rows.map(headerOf);
    }

    /** The workspace's name, for a record's PDF (A33d). */
    static async workspaceNameOf(db: PrismaTx, ctx: Ctx): Promise<string> {
        return (await db.tenant.findUnique({ where: { id: ctx.tenantId }, select: { name: true } }))?.name ?? '';
    }

    /** How many records were run against an item, whatever their project's visibility says (the item is visible). */
    static async countForItem(db: PrismaTx, ctx: Ctx, workItemId: string): Promise<number> {
        return db.checklistRecord.count({ where: { tenantId: ctx.tenantId, workItemId } });
    }

    /**
     * Each record's counts in two grouped statements: its live results
     * by value, and its version's checks.
     */
    static async countsFor(db: PrismaTx, ctx: Ctx, records: ReadonlyArray<{ id: string; versionId: string }>) {
        const out = new Map<string, { checks: number; passed: number; failed: number; notApplicable: number }>();
        if (records.length === 0) return out;
        const ids = records.map((w) => w.id);
        const versionIds = [...new Set(records.map((w) => w.versionId))];
        const [results, checks] = await Promise.all([
            db.checkResult.groupBy({
                by: ['recordId', 'value'],
                where: { tenantId: ctx.tenantId, recordId: { in: ids }, removedInVersionNumber: null },
                _count: { _all: true },
            }),
            db.checklistCheck.groupBy({ by: ['versionId'], where: { tenantId: ctx.tenantId, versionId: { in: versionIds } }, _count: { _all: true } }),
        ]);
        const checkCount = new Map(checks.map((c) => [c.versionId, c._count._all]));
        for (const w of records) out.set(w.id, { checks: checkCount.get(w.versionId) ?? 0, passed: 0, failed: 0, notApplicable: 0 });
        for (const r of results) {
            const row = out.get(r.recordId);
            if (!row) continue;
            if (r.value === 'PASSED') row.passed = r._count._all;
            else if (r.value === 'FAILED') row.failed = r._count._all;
            else row.notApplicable = r._count._all;
        }
        return out;
    }

    static async create(
        db: PrismaTx,
        ctx: Ctx,
        data: {
            projectId: string;
            checklistId: string;
            versionId: string;
            workItemId: string | null;
            name: string | null;
            recipientListId: string | null;
            supersedesChecklistRecordId: string | null;
        },
    ): Promise<{ id: string; version: number }> {
        const row = await db.checklistRecord.create({
            data: { tenantId: ctx.tenantId, ...data, startedByUserId: ctx.userId },
            select: { id: true, version: true },
        });
        recordNotice(db, ctx.tenantId, noticeOfRecord({ id: row.id, projectId: data.projectId, version: row.version }));
        return row;
    }

    /**
     * A write of the record's own row: only while Started and at the
     * version the caller read. Answers how many rows it changed (0: another
     * write won).
     */
    static async updateStarted(
        db: PrismaTx,
        ctx: Ctx,
        w: NoticedChecklistRecord,
        data: Prisma.ChecklistRecordUncheckedUpdateManyInput,
    ): Promise<number> {
        const r = await db.checklistRecord.updateMany({
            where: { id: w.id, tenantId: ctx.tenantId, status: 'STARTED', version: w.version },
            data: { ...data, version: { increment: 1 } },
        });
        if (r.count > 0) recordNotice(db, ctx.tenantId, noticeOfRecord({ ...w, version: w.version + 1 }));
        return r.count;
    }

    /** A completed record of this checklist and project (what a correction names). */
    static async completedOf(db: PrismaTx, ctx: Ctx, id: string, checklistId: string, projectId: string): Promise<boolean> {
        const row = await db.checklistRecord.findFirst({
            where: { id, tenantId: ctx.tenantId, checklistId, projectId, status: 'COMPLETED' },
            select: { id: true },
        });
        return row !== null;
    }

    /**
     * The move marker (Islestone's decision 468): transaction-local, naming the one
     * record this transaction moves. Called by `moveChecklistRecordToVersion`
     * alone (`tests/guards/pm-checklist-result-seam.test.ts`).
     */
    static async setMoveMarker(db: PrismaTx, recordId: string): Promise<void> {
        await db.$executeRaw`SELECT set_config('app.checklist_record_move', ${recordId}, true)`;
    }

    // ─── A version's content ────────────────────────────────────────

    static async versionByNumber(db: PrismaTx, ctx: Ctx, checklistId: string, number: number) {
        return db.checklistVersion.findFirst({
            where: { tenantId: ctx.tenantId, checklistId, number },
            select: { id: true, number: true, contentHash: true },
        });
    }

    /** One version's sections, in order (at most 30). */
    static async versionSections(db: PrismaTx, ctx: Ctx, versionId: string): Promise<ChecklistRecordSectionRow[]> {
        return db.checklistSection.findMany({
            where: { tenantId: ctx.tenantId, versionId },
            orderBy: { position: 'asc' },
            take: CHECKLIST_SECTIONS_MAX,
            select: sectionSelect,
        });
    }

    /** One version's checks, in order (at most 300). */
    static async versionChecks(db: PrismaTx, ctx: Ctx, versionId: string): Promise<ChecklistRecordCheckRow[]> {
        return db.checklistCheck.findMany({
            where: { tenantId: ctx.tenantId, versionId },
            orderBy: { position: 'asc' },
            take: CHECKLIST_CHECKS_MAX,
            select: checkSelect,
        });
    }

    /** The checks some removed results still point at, with their sections' titles. */
    static async checksByIds(db: PrismaTx, ctx: Ctx, ids: readonly string[]) {
        if (ids.length === 0) return [];
        return db.checklistCheck.findMany({
            where: { tenantId: ctx.tenantId, id: { in: [...ids] } },
            take: ids.length,
            select: { id: true, checkKey: true, title: true, section: { select: { title: true } } },
        });
    }

    // ─── Results ────────────────────────────────────────────────────

    /** A record's results, the ones a move removed included. */
    static async results(db: PrismaTx, ctx: Ctx, recordId: string): Promise<CheckResultRow[]> {
        return db.checkResult.findMany({
            where: { tenantId: ctx.tenantId, recordId },
            orderBy: { id: 'asc' },
            take: RECORD_RESULTS_TAKE,
            select: resultSelect,
        });
    }

    // ─── Evidence (A32d) ─────────────────────────────────────────────

    /** The check's live result on this record, or null while it has none. */
    static async liveResultOf(db: PrismaTx, ctx: Ctx, recordId: string, checkId: string): Promise<{ id: string } | null> {
        return db.checkResult.findFirst({ where: { tenantId: ctx.tenantId, recordId, checkId, removedInVersionNumber: null }, select: { id: true } });
    }

    /** The record a result is of: what a read of its evidence asks the visibility of. */
    static async recordOfResult(db: PrismaTx, ctx: Pick<Ctx, 'tenantId'>, checkResultId: string): Promise<string | null> {
        return (await db.checkResult.findFirst({ where: { id: checkResultId, tenantId: ctx.tenantId }, select: { recordId: true } }))?.recordId ?? null;
    }

    /** The record a result is of, with its project (8.4a): whom a bell about its file may reach. */
    static async recordAndProjectOfResult(db: PrismaTx, ctx: Pick<Ctx, 'tenantId'>, checkResultId: string): Promise<{ id: string; projectId: string } | null> {
        return (await db.checkResult.findFirst({ where: { id: checkResultId, tenantId: ctx.tenantId }, select: { record: { select: { id: true, projectId: true } } } }))?.record ?? null;
    }

    /**
     * Every live evidence file of a record, by result: counted by what the file
     * check says, and the SHA-256 of each available one. One statement: the
     * results' ids are an array taken first (an init plan on
     * `CheckResult_tenantId_recordId_idx`), so `Attachment_tenantId_checkResultId_idx`
     * is probed by result and never walked by its workspace prefix (Islestone's
     * issue 219).
     */
    static async evidenceOf(db: PrismaTx, ctx: Ctx, recordId: string): Promise<{ counts: Map<string, EvidenceCounts>; hashes: Map<string, string[]> }> {
        const rows = await db.$queryRaw<Array<{ checkResultId: string; check: FileCheck; allowedAt: Date | null; storageKey: string | null; sha256: string | null }>>`
            SELECT a."checkResultId", f."check"::text AS "check", f."allowedAt", f."storageKey", f."sha256"
              FROM "pm"."Attachment" a
              JOIN "pm"."StoredFile" f ON f."id" = a."storedFileId" AND f."tenantId" = a."tenantId"
             WHERE a."tenantId" = ${ctx.tenantId} AND a."deletedAt" IS NULL AND a."parent" = 'CHECK_RESULT'
               AND a."checkResultId" = ANY (ARRAY(
                   SELECT r."id" FROM "pm"."CheckResult" r
                    WHERE r."tenantId" = ${ctx.tenantId} AND r."recordId" = ${recordId}
                    ORDER BY r."id"
                    LIMIT ${RECORD_RESULTS_TAKE}))`;
        const counts = new Map<string, EvidenceCounts>();
        const hashes = new Map<string, string[]>();
        for (const row of rows) {
            const refusal = servableRefusal(row);
            const state = refusal === null ? 'available' : refusal === 'FILE_CHECKING' ? 'checking' : 'held';
            const c = counts.get(row.checkResultId) ?? { available: 0, checking: 0, held: 0 };
            counts.set(row.checkResultId, { ...c, [state]: c[state] + 1 });
            if (state === 'available' && row.sha256) hashes.set(row.checkResultId, [...(hashes.get(row.checkResultId) ?? []), row.sha256]);
        }
        return { counts, hashes };
    }

    /**
     * A record's evidence as its PDF draws it (A32f): each file's name, size, hash
     * and state, and where an available image's stripped copy is. The results' ids
     * are taken first, so the attachments are found by result
     * (`Attachment_tenantId_checkResultId_idx`), as {@link evidenceOf}'s are.
     */
    static async evidenceFilesOf(db: PrismaTx, ctx: Ctx, recordId: string) {
        const results = await db.checkResult.findMany({ where: { tenantId: ctx.tenantId, recordId }, orderBy: { id: 'asc' }, take: RECORD_RESULTS_TAKE, select: { id: true } });
        if (results.length === 0) return [];
        return db.attachment.findMany({
            where: { tenantId: ctx.tenantId, parent: 'CHECK_RESULT', deletedAt: null, checkResultId: { in: results.map((r) => r.id) } },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: RECORD_RESULTS_TAKE * EVIDENCE_PER_CHECK_RESULT,
            select: {
                checkResultId: true,
                storedFile: { select: { id: true, fileName: true, byteCount: true, sha256: true, check: true, allowedAt: true, storageKey: true, contentType: true, previewKey: true, provider: true } },
            },
        });
    }

    /**
     * What the quarter hour's sweep queues (A32f): the records completed between
     * the two moments that have no PDF, and the one PDF of a record whose check
     * could not finish and that nobody allowed, to be drawn once more.
     */
    static async pdfsDue(db: PrismaTx, ctx: Pick<Ctx, 'tenantId'>, completedBefore: Date, since: Date): Promise<Array<{ recordId: string; rerender: boolean }>> {
        return db.$queryRaw<Array<{ recordId: string; rerender: boolean }>>`
            (SELECT w."id" AS "recordId", false AS "rerender"
               FROM "pm"."ChecklistRecord" w
              WHERE w."tenantId" = ${ctx.tenantId} AND w."status" = 'COMPLETED' AND w."completedAt" <= ${completedBefore} AND w."completedAt" >= ${since}
                AND NOT EXISTS (SELECT 1 FROM "pm"."Attachment" a
                                 WHERE a."tenantId" = w."tenantId" AND a."checklistRecordId" = w."id" AND a."placement" = 'GENERATED' AND a."deletedAt" IS NULL)
              ORDER BY w."completedAt"
              LIMIT ${PDF_SWEEP_PAGE})
            UNION ALL
            (SELECT a."checklistRecordId" AS "recordId", true AS "rerender"
               FROM "pm"."Attachment" a
               JOIN "pm"."StoredFile" f ON f."id" = a."storedFileId" AND f."tenantId" = a."tenantId"
              WHERE a."tenantId" = ${ctx.tenantId} AND a."placement" = 'GENERATED' AND a."checklistRecordId" IS NOT NULL AND a."deletedAt" IS NULL AND a."createdAt" >= ${since}
                AND f."check" = 'UNCHECKED' AND f."allowedAt" IS NULL
                AND NOT EXISTS (SELECT 1 FROM "pm"."Attachment" b
                                 WHERE b."tenantId" = a."tenantId" AND b."checklistRecordId" = a."checklistRecordId" AND b."id" <> a."id")
              ORDER BY a."createdAt"
              LIMIT ${PDF_SWEEP_PAGE})`;
    }

    /**
     * Take the lock a record's sending holds, and answer whether its people were
     * told already (A33e): the audit entry is the memory of it, on
     * `AuditLog(tenantId, entityId, createdAt)`.
     */
    static async lockSend(db: PrismaTx, ctx: Pick<Ctx, 'tenantId'>, recordId: string): Promise<boolean> {
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pm-checklist-record-send:${ctx.tenantId}:${recordId}`}))`;
        const told = await db.auditLog.findFirst({ where: { tenantId: ctx.tenantId, entityId: recordId, entity: 'ChecklistRecord', action: 'CHECKLIST_RECORD_SENT' }, select: { id: true } });
        return told !== null;
    }

    /**
     * What the quarter hour's run tells of (A33e): the records completed between
     * the two moments that nobody was told of, once their PDF is settled (its check
     * ended, and not for a first PDF that is drawn once more), or will not come: none
     * by the end of the window it is made in (`pdfsAwaitedSince`), or this
     * deployment files none (null).
     */
    static async sendsDue(db: PrismaTx, ctx: Pick<Ctx, 'tenantId'>, { completedBefore, since, pdfsAwaitedSince }: { completedBefore: Date; since: Date; pdfsAwaitedSince: Date | null }): Promise<string[]> {
        const pdf = (what: Prisma.Sql) => Prisma.sql`EXISTS (
            SELECT 1 FROM "pm"."Attachment" a
              JOIN "pm"."StoredFile" f ON f."id" = a."storedFileId" AND f."tenantId" = a."tenantId"
             WHERE a."tenantId" = w."tenantId" AND a."checklistRecordId" = w."id" AND a."placement" = 'GENERATED' AND a."deletedAt" IS NULL AND ${what})`;
        const drawnTwice = Prisma.sql`EXISTS (SELECT 1 FROM "pm"."Attachment" b WHERE b."tenantId" = a."tenantId" AND b."checklistRecordId" = a."checklistRecordId" AND b."id" <> a."id")`;
        const settled = pdf(Prisma.sql`(f."check" IN ('CLEAN', 'QUARANTINED') OR f."allowedAt" IS NOT NULL OR (f."check" = 'UNCHECKED' AND ${drawnTwice}))`);
        const due = pdfsAwaitedSince === null ? Prisma.sql`true` : Prisma.sql`(${settled} OR (w."completedAt" <= ${pdfsAwaitedSince} AND NOT ${pdf(Prisma.sql`f."check" = 'PENDING'`)}))`;
        const rows = await db.$queryRaw<Array<{ id: string }>>`
            SELECT w."id"
              FROM "pm"."ChecklistRecord" w
             WHERE w."tenantId" = ${ctx.tenantId} AND w."status" = 'COMPLETED' AND w."completedAt" <= ${completedBefore} AND w."completedAt" >= ${since}
               AND NOT EXISTS (SELECT 1 FROM "public"."AuditLog" l
                                WHERE l."tenantId" = w."tenantId" AND l."entityId" = w."id" AND l."entity" = 'ChecklistRecord' AND l."action" = 'CHECKLIST_RECORD_SENT')
               AND ${due}
             ORDER BY w."completedAt"
             LIMIT ${PDF_SWEEP_PAGE}`;
        return rows.map((r) => r.id);
    }

    /**
     * Whether evidence may be added to or taken from a result now: its record
     * Started in a live, unarchived project, the result live, its section open and
     * not signed. The record's row is locked first, so the answer holds until the
     * caller's write (the trigger `check_result_attachment_frozen` holds the same
     * for every writer). Null when the result is gone.
     */
    static async lockEvidenceTarget(db: PrismaTx, ctx: Pick<Ctx, 'tenantId'>, checkResultId: string) {
        const recordId = await ChecklistRecordRepository.recordOfResult(db, ctx, checkResultId);
        if (recordId === null || !(await ChecklistRecordRepository.lock(db, ctx, recordId))) return null;
        return ChecklistRecordRepository.evidenceTarget(db, ctx, checkResultId);
    }

    /** The same without the lock: what a reader is offered. */
    static async evidenceTarget(db: PrismaTx, ctx: Pick<Ctx, 'tenantId'>, checkResultId: string) {
        const [row] = await db.$queryRaw<Array<{ status: ChecklistRecordStatus; removed: boolean; signed: boolean; waiting: boolean; projectLive: boolean; projectArchived: boolean }>>`
            SELECT w."status"::text AS "status",
                   (r."removedInVersionNumber" IS NOT NULL) AS "removed",
                   EXISTS (SELECT 1 FROM "pm"."ChecklistSignOff" o
                            WHERE o."tenantId" = w."tenantId" AND o."recordId" = w."id" AND o."sectionId" = c."sectionId"
                              AND o."supersededAt" IS NULL AND o."signedAt" IS NOT NULL) AS "signed",
                   EXISTS (SELECT 1 FROM "pm"."ChecklistSignOff" o
                             JOIN "pm"."ChecklistSection" s2 ON s2."id" = o."sectionId" AND s2."tenantId" = o."tenantId"
                            WHERE o."tenantId" = w."tenantId" AND o."recordId" = w."id" AND o."supersededAt" IS NULL AND o."signedAt" IS NULL
                              AND s2."position" < s."position") AS "waiting",
                   (p."deletedAt" IS NULL) AS "projectLive",
                   (p."archivedAt" IS NOT NULL) AS "projectArchived"
              FROM "pm"."CheckResult" r
              JOIN "pm"."ChecklistRecord" w ON w."id" = r."recordId" AND w."tenantId" = r."tenantId"
              JOIN "pm"."ChecklistCheck" c ON c."id" = r."checkId" AND c."versionId" = r."versionId" AND c."tenantId" = r."tenantId"
              JOIN "pm"."ChecklistSection" s ON s."id" = c."sectionId" AND s."tenantId" = c."tenantId"
              JOIN "pm"."Project" p ON p."id" = w."projectId" AND p."tenantId" = w."tenantId"
             WHERE r."tenantId" = ${ctx.tenantId} AND r."id" = ${checkResultId}`;
        if (!row) return null;
        return { ...row, writable: row.status === 'STARTED' && !row.removed && !row.signed && !row.waiting && row.projectLive && !row.projectArchived };
    }

    /** A check's first result. Called by `recordCheckResult` alone. */
    static async insertResult(
        db: PrismaTx,
        ctx: Ctx,
        w: NoticedChecklistRecord & { versionId: string },
        data: { checkId: string; value: CheckResultValue; remark: string | null; workItemId: string | null; workItemOpenedHere: boolean; recordedAt: Date },
    ): Promise<CheckResultRow> {
        const row = await db.checkResult.create({
            data: { tenantId: ctx.tenantId, recordId: w.id, versionId: w.versionId, recordedByUserId: ctx.userId, ...data },
            select: resultSelect,
        });
        recordNotice(db, ctx.tenantId, noticeOfRecord(w));
        return row;
    }

    /** A changed result, at the version the caller read; 0 when another write won. Called by `recordCheckResult` alone. */
    static async updateResult(
        db: PrismaTx,
        ctx: Ctx,
        w: NoticedChecklistRecord,
        id: string,
        expectedVersion: number,
        data: { value: CheckResultValue; remark: string | null; workItemId: string | null; workItemOpenedHere: boolean; recordedAt: Date },
    ): Promise<number> {
        const r = await db.checkResult.updateMany({
            where: { id, tenantId: ctx.tenantId, recordId: w.id, version: expectedVersion, removedInVersionNumber: null },
            data: { ...data, recordedByUserId: ctx.userId, version: { increment: 1 } },
        });
        if (r.count > 0) recordNotice(db, ctx.tenantId, noticeOfRecord(w));
        return r.count;
    }

    /** The move: carried results repointed to the new version's checks, in one statement. */
    static async repointResults(db: PrismaTx, ctx: Ctx, w: NoticedChecklistRecord, toVersionId: string, moves: ReadonlyArray<{ resultId: string; toCheckId: string }>): Promise<number> {
        if (moves.length === 0) return 0;
        const pairs = Prisma.join(moves.map((m) => Prisma.sql`(${m.resultId}, ${m.toCheckId})`));
        const n = await db.$executeRaw(Prisma.sql`
            UPDATE "pm"."CheckResult" r
               SET "versionId" = ${toVersionId}, "checkId" = m."toCheckId"
              FROM (VALUES ${pairs}) AS m("resultId", "toCheckId")
             WHERE r."tenantId" = ${ctx.tenantId} AND r."recordId" = ${w.id} AND r."id" = m."resultId" AND r."removedInVersionNumber" IS NULL`);
        recordNotice(db, ctx.tenantId, noticeOfRecord(w));
        return n;
    }

    /** The move: the results whose check the new version lacks, kept on their version and marked. */
    static async markResultsRemoved(db: PrismaTx, ctx: Ctx, w: NoticedChecklistRecord, resultIds: readonly string[], removedInVersionNumber: number): Promise<number> {
        if (resultIds.length === 0) return 0;
        const r = await db.checkResult.updateMany({
            where: { tenantId: ctx.tenantId, recordId: w.id, id: { in: [...resultIds] }, removedInVersionNumber: null },
            data: { removedInVersionNumber },
        });
        recordNotice(db, ctx.tenantId, noticeOfRecord(w));
        return r.count;
    }

    /** The results that name a work item: the item's "Opened from" read, on `CheckResult_tenantId_workItemId_idx`. */
    static async resultsNamingItem(db: PrismaTx, ctx: Ctx, workItemId: string) {
        return db.checkResult.findMany({
            where: { tenantId: ctx.tenantId, workItemId, workItemOpenedHere: true },
            orderBy: { recordedAt: 'asc' },
            take: 1,
            select: { id: true, recordId: true, check: { select: { title: true } } },
        });
    }

    // ─── Sign-offs ──────────────────────────────────────────────────

    /** A record's sign-off rows; `live` leaves out the ones a move superseded. */
    static async signOffs(db: PrismaTx, ctx: Ctx, recordId: string, opts: { live: boolean }): Promise<SignOffRow[]> {
        return db.checklistSignOff.findMany({
            where: { tenantId: ctx.tenantId, recordId, ...(opts.live ? { supersededAt: null } : {}) },
            orderBy: { id: 'asc' },
            take: RECORD_SIGN_OFFS_TAKE,
            select: signOffSelect,
        });
    }

    /** One row per section that asks for a sign-off; a carried one (the move's) arrives signed. */
    static async insertSignOffs(
        db: PrismaTx,
        ctx: Ctx,
        w: NoticedChecklistRecord & { versionId: string },
        rows: ReadonlyArray<{
            sectionId: string;
            signerUserId: string | null;
            carried?: { fromSignOffId: string; signedByUserId: string; signedAt: Date; resultsHash: string };
        }>,
    ): Promise<number> {
        if (rows.length === 0) return 0;
        const r = await db.checklistSignOff.createMany({
            data: rows.map((s) => ({
                tenantId: ctx.tenantId,
                recordId: w.id,
                versionId: w.versionId,
                sectionId: s.sectionId,
                signerUserId: s.signerUserId,
                ...(s.carried
                    ? { carriedFromSignOffId: s.carried.fromSignOffId, signedByUserId: s.carried.signedByUserId, signedAt: s.carried.signedAt, resultsHash: s.carried.resultsHash }
                    : {}),
            })),
        });
        recordNotice(db, ctx.tenantId, noticeOfRecord(w));
        return r.count;
    }

    /** Name (or clear) the signer of a live, unsigned sign-off; 0 when it was signed meanwhile. */
    static async setSigner(db: PrismaTx, ctx: Ctx, w: NoticedChecklistRecord, signOffId: string, signerUserId: string | null): Promise<number> {
        const r = await db.checklistSignOff.updateMany({
            where: { id: signOffId, tenantId: ctx.tenantId, recordId: w.id, signedAt: null, supersededAt: null },
            data: { signerUserId },
        });
        if (r.count > 0) recordNotice(db, ctx.tenantId, noticeOfRecord(w));
        return r.count;
    }

    /** The named signer signs; 0 when the row is no longer theirs to sign. */
    static async sign(db: PrismaTx, ctx: Ctx, w: NoticedChecklistRecord, signOffId: string, signedAt: Date, resultsHash: string): Promise<number> {
        const r = await db.checklistSignOff.updateMany({
            where: { id: signOffId, tenantId: ctx.tenantId, recordId: w.id, signerUserId: ctx.userId, signedAt: null, supersededAt: null },
            data: { signedByUserId: ctx.userId, signedAt, resultsHash },
        });
        if (r.count > 0) recordNotice(db, ctx.tenantId, noticeOfRecord(w));
        return r.count;
    }

    /** The move: every live row of the version the record leaves becomes history. */
    static async supersedeSignOffs(db: PrismaTx, ctx: Ctx, w: NoticedChecklistRecord, ids: readonly string[], at: Date): Promise<number> {
        if (ids.length === 0) return 0;
        const r = await db.checklistSignOff.updateMany({
            where: { tenantId: ctx.tenantId, recordId: w.id, id: { in: [...ids] }, supersededAt: null },
            data: { supersededAt: at },
        });
        recordNotice(db, ctx.tenantId, noticeOfRecord(w));
        return r.count;
    }

    /** Of these sign-offs, those still to be given (A33d). */
    static async openSignOffs(db: PrismaTx, ctx: Pick<Ctx, 'tenantId'>, ids: readonly string[]): Promise<SignOffFacts[]> {
        return ids.length === 0 ? [] : signOffFacts(db, ctx, Prisma.sql`o."id" = ANY(${[...ids]}::text[])`);
    }

    /** The sign-offs still to be given that name nobody: only a member's removal leaves one so (`ChecklistSignOff_tenantId_signerUserId_idx`; A33d). */
    static async signOffsWithoutSigner(db: PrismaTx, ctx: Pick<Ctx, 'tenantId'>): Promise<SignOffFacts[]> {
        return signOffFacts(db, ctx, Prisma.sql`o."signerUserId" IS NULL`);
    }

    /**
     * A removed member's name cleared from the live, unsigned
     * sign-offs of Started records, in ONE statement that takes only the
     * sign-off rows (never a record's lock: a record write that
     * waits for the membership would otherwise deadlock the removal).
     */
    static async clearSignerOf(db: PrismaTx, ctx: Ctx, who: string | readonly string[], projectId?: string) {
        const people = typeof who === 'string' ? [who] : [...who];
        const rows = await db.$queryRaw<Array<{ id: string; recordId: string; sectionId: string; projectId: string; version: number; startedByUserId: string }>>`
            UPDATE "pm"."ChecklistSignOff" o
               SET "signerUserId" = NULL
              FROM "pm"."ChecklistRecord" w
             WHERE o."tenantId" = ${ctx.tenantId} AND o."signerUserId" = ANY(${people}::text[]) AND o."signedAt" IS NULL AND o."supersededAt" IS NULL
               AND w."id" = o."recordId" AND w."tenantId" = o."tenantId" AND w."status" = 'STARTED' ${projectId === undefined ? Prisma.empty : Prisma.sql`AND w."projectId" = ${projectId}`}
         RETURNING o."id", o."recordId", o."sectionId", w."projectId", w."version", w."startedByUserId"`;
        const seen = new Set<string>();
        for (const row of rows) {
            if (seen.has(row.recordId)) continue;
            seen.add(row.recordId);
            recordNotice(db, ctx.tenantId, noticeOfRecord({ id: row.recordId, projectId: row.projectId, version: Number(row.version) }));
        }
        return rows.map((r) => ({ ...r, version: Number(r.version) }));
    }
}
