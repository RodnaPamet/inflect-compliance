/**
 * The evidence-gap question as ONE SQL statement: a semi-join written without
 * `reach`, as a reference for the projection (`services/evidence-gap-projection.ts`).
 *
 * TEST ONLY. It answers which controls are in each class, and which
 * requirements each of them reaches and how. It carries no witness, no cause
 * and no cap, and it takes `Framework.sourceUrn` and the bare requirement code
 * as the family join, so it suits fixtures whose twin rows share their codes.
 */
import { Prisma, type PrismaClient } from '@prisma/client';

export interface SemiJoinRow {
    readonly class: 'LOSS' | 'REVIEW_DUE';
    readonly controlId: string;
    /** Null on a control that reaches no requirement. */
    readonly requirementId: string | null;
    readonly via: 'DIRECT' | 'INHERITED' | null;
}

export async function evidenceGapSemiJoin(
    prisma: PrismaClient,
    tenantId: string,
    now: Date,
    horizon: Date,
): Promise<SemiJoinRow[]> {
    return prisma.$queryRaw<SemiJoinRow[]>(Prisma.sql`
        WITH supported AS (
            SELECT l."controlId",
                   bool_and(COALESCE(e."retentionUntil" < ${horizon}, false)
                         OR COALESCE(e."expiredAt" <= ${horizon}, false)) AS lost,
                   bool_and(COALESCE(e."retentionUntil" < ${horizon}, false)
                         OR COALESCE(e."expiredAt" <= ${horizon}, false)
                         OR COALESCE(e."nextReviewDate" < ${horizon}, false)) AS lost_or_due
              FROM "EvidenceControlLink" l
              JOIN "Evidence" e ON e.id = l."evidenceId" AND e."tenantId" = ${tenantId}
              JOIN "Control" c ON c.id = l."controlId" AND c."deletedAt" IS NULL
             WHERE l."tenantId" = ${tenantId}
               AND e.status = 'APPROVED' AND NOT e."isArchived" AND e."deletedAt" IS NULL
               AND (e."expiredAt" IS NULL OR e."expiredAt" > ${now})
             GROUP BY l."controlId"
        ), affected AS (
            SELECT "controlId", CASE WHEN lost THEN 'LOSS' ELSE 'REVIEW_DUE' END AS class
              FROM supported WHERE lost_or_due
        ), linked AS (
            SELECT rl."controlId", r.id AS "requirementId", COALESCE(f."sourceUrn", f.key) AS family, r.code
              FROM "ControlRequirementLink" rl
              JOIN "Control" c ON c.id = rl."controlId"
              JOIN "FrameworkRequirement" r ON r.id = rl."requirementId" AND r."deprecatedAt" IS NULL
              JOIN "Framework" f ON f.id = r."frameworkId"
             WHERE rl."tenantId" = ${tenantId}
               AND COALESCE(rl.applicability, c.applicability) <> 'NOT_APPLICABLE'
        ), mapped AS (
            SELECT DISTINCT linked."controlId", target.id AS "requirementId"
              FROM linked
              JOIN "FrameworkRequirement" s ON s.code = linked.code AND s."deprecatedAt" IS NULL
              JOIN "Framework" sf ON sf.id = s."frameworkId" AND COALESCE(sf."sourceUrn", sf.key) = linked.family
              JOIN "RequirementMapping" m ON m."sourceRequirementId" = s.id
               AND (m."validTo" IS NULL OR m."validTo" > ${now})
              JOIN "FrameworkRequirement" target ON target.id = m."targetRequirementId" AND target."deprecatedAt" IS NULL
        ), reached AS (
            SELECT "controlId", "requirementId", 'DIRECT' AS via FROM linked
            UNION ALL
            SELECT mapped."controlId", mapped."requirementId", 'INHERITED' FROM mapped
             WHERE NOT EXISTS (SELECT 1 FROM linked l
                                WHERE l."controlId" = mapped."controlId" AND l."requirementId" = mapped."requirementId")
        )
        SELECT a.class, a."controlId", reached."requirementId", reached.via
          FROM affected a LEFT JOIN reached ON reached."controlId" = a."controlId"
         ORDER BY a.class, a."controlId", reached."requirementId"`);
}
