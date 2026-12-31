/**
 * What the coverage history must say, read from the live tables, and what it
 * does say. Both as plain sorted lines, so two states compare with `toEqual`.
 */
import type { PrismaClient } from '@prisma/client';

type Raw = Pick<PrismaClient, '$queryRawUnsafe'>;

const lines = (rows: unknown[]) => rows.map((r) => (r as { line: string }).line).sort();
const at = (column: string) => `coalesce(to_char(${column}, 'YYYY-MM-DD"T"HH24:MI:SS.MS'), '-')`;
const EVIDENCE = (status: string, archived: string, deleted: string) =>
    `concat_ws(' ', ${status}, ${archived}, ${deleted}, ${at('x."expiredAt"')}, ${at('x."retentionUntil"')}, ${at('x."nextReviewDate"')})`;

/** Every link, control and evidence item of one workspace as the tables hold it now. */
export async function liveState(db: Raw, tenantId: string): Promise<string[]> {
    return lines(await db.$queryRawUnsafe<unknown[]>(
        `SELECT concat_ws(' ', 'EVIDENCE_LINK', x."controlId", x."evidenceId") AS line FROM "EvidenceControlLink" x WHERE x."tenantId" = $1
         UNION ALL
         SELECT concat_ws(' ', 'REQUIREMENT_LINK', x."controlId", x."requirementId", coalesce(x."applicability"::text, '-')) FROM "ControlRequirementLink" x WHERE x."tenantId" = $1
         UNION ALL
         SELECT concat_ws(' ', 'CONTROL', x."id", x."applicability", x."deletedAt" IS NOT NULL) FROM "Control" x WHERE x."tenantId" = $1
         UNION ALL
         SELECT concat_ws(' ', 'EVIDENCE', x."id", ${EVIDENCE('x."status"', 'x."isArchived"', 'x."deletedAt" IS NOT NULL')}) FROM "Evidence" x WHERE x."tenantId" = $1`,
        tenantId,
    ));
}

/** The same, from each subject's last row in the history. */
export async function recordedState(db: Raw, tenantId: string): Promise<string[]> {
    return lines(await db.$queryRawUnsafe<unknown[]>(
        `SELECT CASE x."subject"
                    WHEN 'EVIDENCE_LINK' THEN concat_ws(' ', x."subject", x."controlId", x."evidenceId")
                    WHEN 'REQUIREMENT_LINK' THEN concat_ws(' ', x."subject", x."controlId", x."requirementId", coalesce(x."applicability"::text, '-'))
                    WHEN 'CONTROL' THEN concat_ws(' ', x."subject", x."controlId", x."applicability", x."deleted")
                    ELSE concat_ws(' ', x."subject", x."evidenceId", ${EVIDENCE('x."evidenceStatus"', 'x."archived"', 'x."deleted"')})
                END AS line
           FROM (SELECT DISTINCT ON (h."subject", h."controlId", h."requirementId", h."evidenceId") h.*
                   FROM "CoverageHistoryEvent" h WHERE h."tenantId" = $1
                  ORDER BY h."subject", h."controlId", h."requirementId", h."evidenceId", h."id" DESC) x
          WHERE x."change" <> 'REMOVED'`,
        tenantId,
    ));
}
