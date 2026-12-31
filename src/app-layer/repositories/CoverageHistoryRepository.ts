/**
 * The state of what coverage rests on, as it was at an instant, read from the
 * record the database keeps (`CoverageHistoryEvent`, `RequirementMappingRevision`;
 * migration `20270410100000_coverage_history`).
 *
 * Every read is the same question: each subject's LAST row up to the instant,
 * by `id`, left out when that row says it went. `id` is the order things
 * happened in, not `at`: a baseline row's is negative, so a change made while
 * the baseline ran still comes after it.
 *
 * Bounded as the live reads are: the caller passes its cap plus one. The
 * workspace's rows are read in its own transaction and filtered by `tenantId`;
 * the mappings are global. Read-only: nothing but the triggers writes here.
 */
import type { Applicability, EvidenceStatus, MappingStrength } from '@prisma/client';

import type { PrismaTx } from '@/lib/db-context';
import { traceRepository } from '@/lib/observability/repository-tracing';
import type { RequestContext } from '../types';

export interface RequirementLinkThen {
    readonly controlId: string;
    readonly requirementId: string;
    /** The link's own override; NULL follows the control. */
    readonly applicability: Applicability | null;
}

export interface ControlThen {
    readonly controlId: string;
    readonly applicability: Applicability;
}

export interface EvidenceLinkThen {
    readonly controlId: string;
    readonly evidenceId: string;
}

export interface EvidenceThen {
    readonly evidenceId: string;
    readonly evidenceStatus: EvidenceStatus;
    readonly archived: boolean;
    readonly deleted: boolean;
    readonly expiredAt: Date | null;
}

export interface MappingThen {
    readonly mappingId: string;
    readonly sourceRequirementId: string;
    readonly targetRequirementId: string;
    readonly strength: MappingStrength;
}

/** The columns are UTC wall time without a zone, so the instant is sent as one. */
const utc = (at: Date) => at.toISOString().replace('Z', '');

export class CoverageHistoryRepository {
    /** When the record began for this workspace: with the record, or with the workspace if it is younger. */
    static async startedAt(db: PrismaTx, ctx: RequestContext): Promise<Date | null> {
        const capture = await db.coverageHistoryCapture.findFirst({ select: { startedAt: true } });
        if (!capture) return null;
        const tenant = await db.tenant.findUniqueOrThrow({ where: { id: ctx.tenantId }, select: { createdAt: true } });
        return tenant.createdAt > capture.startedAt ? tenant.createdAt : capture.startedAt;
    }

    static async requirementLinks(db: PrismaTx, ctx: RequestContext, requirementIds: readonly string[], at: Date, limit: number): Promise<RequirementLinkThen[]> {
        if (requirementIds.length === 0) return [];
        return traceRepository('coverageHistory.requirementLinks', ctx, async () => db.$queryRaw<RequirementLinkThen[]>`
            SELECT "controlId", "requirementId", "applicability" FROM (
                SELECT DISTINCT ON ("controlId", "requirementId") "controlId", "requirementId", "applicability"::text AS "applicability", "change"
                  FROM "CoverageHistoryEvent"
                 WHERE "tenantId" = ${ctx.tenantId} AND "subject" = 'REQUIREMENT_LINK'
                   AND "requirementId" = ANY(${[...requirementIds]}::text[]) AND "at" <= ${utc(at)}::timestamp
                 ORDER BY "controlId", "requirementId", "id" DESC) last
             WHERE "change" <> 'REMOVED' ORDER BY "controlId", "requirementId" LIMIT ${limit}`);
    }

    /** The given controls that were there and not deleted. */
    static async controls(db: PrismaTx, ctx: RequestContext, controlIds: readonly string[], at: Date): Promise<ControlThen[]> {
        if (controlIds.length === 0) return [];
        return traceRepository('coverageHistory.controls', ctx, async () => db.$queryRaw<ControlThen[]>`
            SELECT "controlId", "applicability" FROM (
                SELECT DISTINCT ON ("controlId") "controlId", "applicability"::text AS "applicability", "deleted", "change"
                  FROM "CoverageHistoryEvent"
                 WHERE "tenantId" = ${ctx.tenantId} AND "subject" = 'CONTROL'
                   AND "controlId" = ANY(${[...controlIds]}::text[]) AND "at" <= ${utc(at)}::timestamp
                 ORDER BY "controlId", "id" DESC) last
             WHERE "change" <> 'REMOVED' AND NOT "deleted" ORDER BY "controlId" LIMIT ${controlIds.length}`);
    }

    static async evidenceLinks(db: PrismaTx, ctx: RequestContext, controlIds: readonly string[], at: Date, limit: number): Promise<EvidenceLinkThen[]> {
        if (controlIds.length === 0) return [];
        return traceRepository('coverageHistory.evidenceLinks', ctx, async () => db.$queryRaw<EvidenceLinkThen[]>`
            SELECT "controlId", "evidenceId" FROM (
                SELECT DISTINCT ON ("controlId", "evidenceId") "controlId", "evidenceId", "change"
                  FROM "CoverageHistoryEvent"
                 WHERE "tenantId" = ${ctx.tenantId} AND "subject" = 'EVIDENCE_LINK'
                   AND "controlId" = ANY(${[...controlIds]}::text[]) AND "at" <= ${utc(at)}::timestamp
                 ORDER BY "controlId", "evidenceId", "id" DESC) last
             WHERE "change" <> 'REMOVED' ORDER BY "controlId", "evidenceId" LIMIT ${limit}`);
    }

    /** The given evidence as it was, deleted items included: a reader is told why one stopped counting. */
    static async evidence(db: PrismaTx, ctx: RequestContext, evidenceIds: readonly string[], at: Date): Promise<EvidenceThen[]> {
        if (evidenceIds.length === 0) return [];
        return traceRepository('coverageHistory.evidence', ctx, async () => db.$queryRaw<EvidenceThen[]>`
            SELECT "evidenceId", "evidenceStatus", "archived", "deleted", "expiredAt" FROM (
                SELECT DISTINCT ON ("evidenceId") "evidenceId", "evidenceStatus"::text AS "evidenceStatus", "archived", "deleted", "expiredAt", "change"
                  FROM "CoverageHistoryEvent"
                 WHERE "tenantId" = ${ctx.tenantId} AND "subject" = 'EVIDENCE' AND "controlId" IS NULL AND "requirementId" IS NULL
                   AND "evidenceId" = ANY(${[...evidenceIds]}::text[]) AND "at" <= ${utc(at)}::timestamp
                 ORDER BY "evidenceId", "id" DESC) last
             WHERE "change" <> 'REMOVED' ORDER BY "evidenceId" LIMIT ${evidenceIds.length}`);
    }

    /**
     * The mappings landing on the given requirements that were in force, under
     * the window the inherited-coverage loader uses (`validTo`), GLOBAL.
     */
    static async mappingsInto(db: PrismaTx, ctx: RequestContext, targetRequirementIds: readonly string[], at: Date, limit: number): Promise<MappingThen[]> {
        if (targetRequirementIds.length === 0) return [];
        return traceRepository('coverageHistory.mappingsInto', ctx, async () => db.$queryRaw<MappingThen[]>`
            SELECT "mappingId", "sourceRequirementId", "targetRequirementId", "strength" FROM (
                SELECT DISTINCT ON ("targetRequirementId", "mappingId") "mappingId", "sourceRequirementId", "targetRequirementId",
                       "strength"::text AS "strength", "validTo", "change"
                  FROM "RequirementMappingRevision"
                 WHERE "targetRequirementId" = ANY(${[...targetRequirementIds]}::text[]) AND "at" <= ${utc(at)}::timestamp
                 ORDER BY "targetRequirementId", "mappingId", "id" DESC) last
             WHERE "change" <> 'REMOVED' AND ("validTo" IS NULL OR "validTo" > ${utc(at)}::timestamp)
             ORDER BY "mappingId" LIMIT ${limit}`);
    }
}
