/**
 * THE ONLY WRITER of what the auditor makes of the inventory work (Infleqt Audit
 * 7b-2): decisions on differences, conclusions and reviews, and the evidence attached
 * (`tests/guards/audit-dataset-single-write-seam.test.ts`). It adds, and marks an
 * attachment as taken off; it deletes nothing. The callers hold the audit's row, for themselves
 * to sign, and shared for the rest.
 */
import { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { COUNTS_PER_AUDIT, COUNT_LINES_MAX } from '@/lib/audit-inventory/draw';
import { ATTACHMENTS_PER_COUNT, DECISIONS_PER_LINE, SIGN_OFFS_PER_COUNT } from '@/lib/audit-inventory/results';
import { RESULTS_LISTED_MAX, RUNS_PER_AUDIT_READ } from '@/lib/audit-inventory/runs';
import type { RequestContext } from '../types';

type Ctx = Pick<RequestContext, 'tenantId'>;
type Actor = Pick<RequestContext, 'tenantId' | 'userId'>;

export type StoredDecision = Prisma.AuditInventoryDecisionGetPayload<object>;
export type StoredSignOff = Prisma.AuditInventorySignOffGetPayload<object>;
/** All of one but its words and figures, which a list of counts has no use for. */
const WITHOUT_WORDS = { inventoryConclusion: true, figures: true } as const satisfies Prisma.AuditInventorySignOffOmit;
export type SignOffMark = Omit<StoredSignOff, 'inventoryConclusion' | 'figures'>;
const WITH_EVIDENCE = { evidence: { select: { title: true, deletedAt: true, fileRecordId: true, fileName: true } } } as const satisfies Prisma.AuditInventoryEvidenceInclude;
export type StoredAttachment = Prisma.AuditInventoryEvidenceGetPayload<{ include: typeof WITH_EVIDENCE }>;

/** What the last decisions about the rows of one outcome come to. Amounts are decimal text without a sign. */
export interface DecidedOf {
    runId: string;
    outcome: string;
    items: number;
    about: string;
    explained: string;
}

const DECISION_OF_ITEM = { resultOutcome: true, resultRank: true, decisionCode: true, decidedByUserId: true, decidedAt: true, result: { select: { itemCode: true, itemName: true } } } as const satisfies Prisma.AuditInventoryDecisionSelect;
export type DecisionOfItem = Prisma.AuditInventoryDecisionGetPayload<{ select: typeof DECISION_OF_ITEM }>;

export class AuditInventoryJudgementRepository {
    // ─── Decisions ───

    /** Every decision on a line of a count, of each line the first one first. */
    static async decisions(db: PrismaTx, ctx: Ctx, countId: string): Promise<StoredDecision[]> {
        return db.auditInventoryDecision.findMany({ where: { tenantId: ctx.tenantId, countId, source: 'COUNT_LINE' }, orderBy: [{ countLineId: 'asc' }, { ordinal: 'asc' }], take: COUNT_LINES_MAX * DECISIONS_PER_LINE });
    }

    static async decisionsOfLine(db: PrismaTx, ctx: Ctx, countLineId: string): Promise<StoredDecision[]> {
        return db.auditInventoryDecision.findMany({ where: { tenantId: ctx.tenantId, countLineId, source: 'COUNT_LINE' }, orderBy: { ordinal: 'asc' }, take: DECISIONS_PER_LINE });
    }

    /** Of each of these lines, the first one first. */
    static async decisionsOfLines(db: PrismaTx, ctx: Ctx, countLineIds: readonly string[]): Promise<StoredDecision[]> {
        if (countLineIds.length === 0) return [];
        return db.auditInventoryDecision.findMany({ where: { tenantId: ctx.tenantId, countLineId: { in: [...countLineIds] }, source: 'COUNT_LINE' }, orderBy: [{ countLineId: 'asc' }, { ordinal: 'asc' }], take: countLineIds.length * DECISIONS_PER_LINE });
    }

    /** Of every line of each of these counts, of each line the first one first. */
    static async decisionsOfCounts(db: PrismaTx, ctx: Ctx, countIds: readonly string[]): Promise<StoredDecision[]> {
        if (countIds.length === 0) return [];
        return db.auditInventoryDecision.findMany({ where: { tenantId: ctx.tenantId, countId: { in: [...countIds] }, source: 'COUNT_LINE' }, orderBy: [{ countLineId: 'asc' }, { ordinal: 'asc' }], take: countIds.length * COUNT_LINES_MAX * DECISIONS_PER_LINE });
    }

    /** On rows of one outcome of a run, of each the first one first. */
    static async decisionsOfResults(db: PrismaTx, ctx: Ctx, runId: string, outcome: string, ranks: { from: number; to: number }): Promise<StoredDecision[]> {
        return db.auditInventoryDecision.findMany({
            where: { tenantId: ctx.tenantId, runId, source: 'RESULT', resultOutcome: outcome, resultRank: { gte: ranks.from, lte: ranks.to } },
            orderBy: [{ resultRank: 'asc' }, { ordinal: 'asc' }],
            take: RESULTS_LISTED_MAX * DECISIONS_PER_LINE,
        });
    }

    /** What the last decision about each row of these runs adds up to. */
    static async decidedOf(db: PrismaTx, ctx: Ctx, runIds: readonly string[]): Promise<DecidedOf[]> {
        if (runIds.length === 0) return [];
        return db.$queryRaw<DecidedOf[]>`
            SELECT l."runId", l."resultOutcome" AS "outcome", count(*)::int AS "items", trim_scale(sum(abs(l."about")))::text AS "about", trim_scale(sum(abs(l."explained")))::text AS "explained"
              FROM (SELECT DISTINCT ON ("runId", "resultOutcome", "resultRank") "runId", "resultOutcome", "about", "explained"
                      FROM "AuditInventoryDecision" WHERE "tenantId" = ${ctx.tenantId} AND "source" = 'RESULT' AND "runId" = ANY (${[...runIds]}::text[])
                     ORDER BY "runId", "resultOutcome", "resultRank", "ordinal" DESC) l
             GROUP BY 1, 2`;
    }

    /** When the last decision about a row of this run was made. */
    static async lastDecidedAt(db: PrismaTx, ctx: Ctx, runId: string): Promise<Date | null> {
        return (await db.auditInventoryDecision.findFirst({ where: { tenantId: ctx.tenantId, runId, source: 'RESULT' }, orderBy: { decidedAt: 'desc' }, select: { decidedAt: true } }))?.decidedAt ?? null;
    }

    /** Of a run, those made after this moment, the last one first, each with the item it is about. */
    static async decisionsAfter(db: PrismaTx, ctx: Ctx, runId: string, at: Date, most: number): Promise<DecisionOfItem[]> {
        return db.auditInventoryDecision.findMany({ where: { tenantId: ctx.tenantId, runId, source: 'RESULT', decidedAt: { gt: at } }, orderBy: [{ decidedAt: 'desc' }, { id: 'asc' }], take: most, select: DECISION_OF_ITEM });
    }

    static async decisionByCommand(db: PrismaTx, ctx: Ctx, commandKey: string): Promise<StoredDecision | null> {
        return db.auditInventoryDecision.findUnique({ where: { tenantId_commandKey: { tenantId: ctx.tenantId, commandKey } } });
    }

    /** The caller has the turn of the line, which keeps its numbers 1, 2, 3 apart. */
    static async addDecision(db: PrismaTx, ctx: Actor, decision: Omit<Prisma.AuditInventoryDecisionUncheckedCreateInput, 'id' | 'tenantId' | 'decidedByUserId' | 'decidedAt'>): Promise<StoredDecision> {
        return db.auditInventoryDecision.create({ data: { ...decision, tenantId: ctx.tenantId, decidedByUserId: ctx.userId } });
    }

    /** The decisions of each count, as one text that is another as soon as there is one more. */
    static async markOfDecisions(db: PrismaTx, ctx: Ctx, countIds: readonly string[]): Promise<Map<string, string>> {
        if (countIds.length === 0) return new Map();
        const rows = await db.$queryRaw<Array<{ countId: string; mark: string }>>`
            SELECT "countId", encode(sha256(convert_to(string_agg("id", ' ' ORDER BY "id" COLLATE "C"), 'UTF8')), 'hex') AS "mark"
              FROM "AuditInventoryDecision" WHERE "tenantId" = ${ctx.tenantId} AND "source" = 'COUNT_LINE' AND "countId" = ANY (${[...countIds]}::text[]) GROUP BY "countId"`;
        return new Map(rows.map(({ countId, mark }) => [countId, mark]));
    }

    /** The same of each run. */
    static async markOfRunDecisions(db: PrismaTx, ctx: Ctx, runIds: readonly string[]): Promise<Map<string, string>> {
        if (runIds.length === 0) return new Map();
        const rows = await db.$queryRaw<Array<{ runId: string; mark: string }>>`
            SELECT "runId", encode(sha256(convert_to(string_agg("id", ' ' ORDER BY "id" COLLATE "C"), 'UTF8')), 'hex') AS "mark"
              FROM "AuditInventoryDecision" WHERE "tenantId" = ${ctx.tenantId} AND "source" = 'RESULT' AND "runId" = ANY (${[...runIds]}::text[]) GROUP BY "runId"`;
        return new Map(rows.map(({ runId, mark }) => [runId, mark]));
    }

    // ─── Conclusions and reviews ───

    /** The first one first. */
    static async signOffs(db: PrismaTx, ctx: Ctx, countId: string): Promise<StoredSignOff[]> {
        return db.auditInventorySignOff.findMany({ where: { tenantId: ctx.tenantId, source: 'COUNT', countId }, orderBy: { ordinal: 'asc' }, take: SIGN_OFFS_PER_COUNT });
    }

    /** Of all these counts, of each the first one first. */
    static async signOffMarks(db: PrismaTx, ctx: Ctx, countIds: readonly string[]): Promise<SignOffMark[]> {
        if (countIds.length === 0) return [];
        return db.auditInventorySignOff.findMany({ where: { tenantId: ctx.tenantId, source: 'COUNT', countId: { in: [...countIds] } }, orderBy: [{ countId: 'asc' }, { ordinal: 'asc' }], take: COUNTS_PER_AUDIT * SIGN_OFFS_PER_COUNT, omit: WITHOUT_WORDS });
    }

    /** Of a run, the first one first. */
    static async signOffsOfRun(db: PrismaTx, ctx: Ctx, runId: string): Promise<StoredSignOff[]> {
        return db.auditInventorySignOff.findMany({ where: { tenantId: ctx.tenantId, source: 'RUN', runId }, orderBy: { ordinal: 'asc' }, take: SIGN_OFFS_PER_COUNT });
    }

    static async signOffMarksOfRuns(db: PrismaTx, ctx: Ctx, runIds: readonly string[]): Promise<SignOffMark[]> {
        if (runIds.length === 0) return [];
        return db.auditInventorySignOff.findMany({ where: { tenantId: ctx.tenantId, source: 'RUN', runId: { in: [...runIds] } }, orderBy: [{ runId: 'asc' }, { ordinal: 'asc' }], take: RUNS_PER_AUDIT_READ * SIGN_OFFS_PER_COUNT, omit: WITHOUT_WORDS });
    }

    /** Of a cut-off test (7e part 2), oldest first. */
    static async signOffsOfCutoff(db: PrismaTx, ctx: Ctx, cutoffTestId: string): Promise<StoredSignOff[]> {
        return db.auditInventorySignOff.findMany({ where: { tenantId: ctx.tenantId, source: 'CUTOFF', cutoffTestId }, orderBy: { ordinal: 'asc' }, take: SIGN_OFFS_PER_COUNT });
    }

    static async signOffMarksOfCutoffs(db: PrismaTx, ctx: Ctx, cutoffTestIds: readonly string[]): Promise<SignOffMark[]> {
        if (cutoffTestIds.length === 0) return [];
        return db.auditInventorySignOff.findMany({ where: { tenantId: ctx.tenantId, source: 'CUTOFF', cutoffTestId: { in: [...cutoffTestIds] } }, orderBy: [{ cutoffTestId: 'asc' }, { ordinal: 'asc' }], take: cutoffTestIds.length * SIGN_OFFS_PER_COUNT, omit: WITHOUT_WORDS });
    }

    static async signOffByCommand(db: PrismaTx, ctx: Ctx, commandKey: string): Promise<StoredSignOff | null> {
        return db.auditInventorySignOff.findUnique({ where: { tenantId_commandKey: { tenantId: ctx.tenantId, commandKey } } });
    }

    static async addSignOff(db: PrismaTx, ctx: Ctx, signOff: Omit<Prisma.AuditInventorySignOffUncheckedCreateInput, 'id' | 'tenantId' | 'signedAt'>): Promise<StoredSignOff> {
        return db.auditInventorySignOff.create({ data: { ...signOff, tenantId: ctx.tenantId } });
    }

    // ─── Evidence ───

    /** Every one, those taken off too. */
    static async attachments(db: PrismaTx, ctx: Ctx, countId: string): Promise<StoredAttachment[]> {
        return db.auditInventoryEvidence.findMany({ where: { tenantId: ctx.tenantId, countId }, orderBy: [{ attachedAt: 'asc' }, { id: 'asc' }], take: ATTACHMENTS_PER_COUNT, include: WITH_EVIDENCE });
    }

    /** One that is still attached. */
    static async attachmentOf(db: PrismaTx, ctx: Ctx, countId: string, entryId: string | null, evidenceId: string): Promise<{ id: string } | null> {
        return db.auditInventoryEvidence.findFirst({ where: { tenantId: ctx.tenantId, countId, entryId, evidenceId, takenOffAt: null }, select: { id: true } });
    }

    /** Those taken off too. */
    static async howManyAttachments(db: PrismaTx, ctx: Ctx, countId: string): Promise<number> {
        return db.auditInventoryEvidence.count({ where: { tenantId: ctx.tenantId, countId } });
    }

    static async attach(db: PrismaTx, ctx: Actor, to: { auditId: string; countId: string; entryId: string | null; evidenceId: string }): Promise<{ id: string }> {
        return db.auditInventoryEvidence.create({ data: { ...to, tenantId: ctx.tenantId, attachedByUserId: ctx.userId }, select: { id: true } });
    }

    /** What it was attached to, or null when it is no longer attached. The record of it stays. */
    static async takeOff(db: PrismaTx, ctx: Actor, countId: string, attachmentId: string): Promise<{ evidenceId: string; entryId: string | null } | null> {
        const attached = { tenantId: ctx.tenantId, countId, id: attachmentId, takenOffAt: null };
        const found = await db.auditInventoryEvidence.findFirst({ where: attached, select: { evidenceId: true, entryId: true } });
        const { count } = await db.auditInventoryEvidence.updateMany({ where: attached, data: { takenOffAt: new Date(), takenOffByUserId: ctx.userId } });
        return count === 1 ? found : null;
    }
}
