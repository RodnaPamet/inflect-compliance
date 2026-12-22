/**
 * Signed-agent visits to a trust center, counted per day and operator
 * (web-bot-auth 3.3).
 *
 * ── A count, not a log ──
 *
 * One row per (tenant, UTC day, operator origin), never a row per visit. No
 * address, user agent, key, path or time of day reaches this module: its only
 * input about the visitor is the origin of the key directory that verified.
 *
 * ── What a stranger can grow ──
 *
 * Any owner of a domain can publish a key directory, so anybody can become a
 * new operator. A tenant's day therefore names at most `MAX_OPERATORS_PER_DAY`
 * of them; every later one is counted in the single row `other`. The insert
 * that could add a row takes a per-tenant lock first, so two concurrent first
 * visits cannot both take the last place.
 *
 * ── Why raw SQL on the global client ──
 *
 * As everywhere in this folder, a public visitor has no tenant context and the
 * table owner reads and writes. Raw, because the increment must be atomic, and
 * because the audit extension would otherwise append a hash-chained row for
 * every visit a stranger makes.
 */
import { sideDoorTenantWhere } from '@/lib/edition/edition';
import { prisma } from '@/lib/prisma';

/** Operators named per tenant and UTC day. The next one counts as `other`. */
export const MAX_OPERATORS_PER_DAY = 50;
export const OTHER_OPERATORS = 'other';

/** The trust center visited: by its public slug, or by the tenant a spent token belongs to. */
export type VisitedTrustCenter = { readonly slug: string } | { readonly tenantId: string };

/**
 * Add one visit. Answers whether it was counted: an unknown or disabled trust
 * center counts nothing, like every other read here.
 */
export async function countAgentVisit(
    center: VisitedTrustCenter,
    operatorOrigin: string,
    now: Date = new Date(),
): Promise<boolean> {
    const found = await prisma.trustCenter.findFirst({
        where: { ...center, enabled: true, tenant: sideDoorTenantWhere('trust-center') },
        select: { tenantId: true },
    });
    if (!found) return false;
    const { tenantId } = found;
    const day = now.toISOString().slice(0, 10);

    // The ordinary case, and it can add no row, so it takes no lock.
    const counted = await prisma.$executeRaw`
        UPDATE "TrustCenterAgentVisitDay" SET "visits" = "visits" + 1
         WHERE "tenantId" = ${tenantId} AND "day" = ${day}::date AND "operatorOrigin" = ${operatorOrigin}`;
    if (counted > 0) return true;

    await prisma.$transaction([
        prisma.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`trust-center-agent-visit:${tenantId}`}))`,
        // A statement of its own: under READ COMMITTED its count sees what the
        // previous holder of the lock committed.
        prisma.$executeRaw`
            INSERT INTO "TrustCenterAgentVisitDay" ("tenantId", "day", "operatorOrigin", "visits")
            SELECT ${tenantId}, ${day}::date,
                   CASE WHEN EXISTS (
                            SELECT 1 FROM "TrustCenterAgentVisitDay"
                             WHERE "tenantId" = ${tenantId} AND "day" = ${day}::date
                               AND "operatorOrigin" = ${operatorOrigin})
                          OR (SELECT count(*) FROM "TrustCenterAgentVisitDay"
                               WHERE "tenantId" = ${tenantId} AND "day" = ${day}::date
                                 AND "operatorOrigin" <> ${OTHER_OPERATORS}) < ${MAX_OPERATORS_PER_DAY}
                        THEN ${operatorOrigin}::text ELSE ${OTHER_OPERATORS}::text END,
                   1
            ON CONFLICT ("tenantId", "day", "operatorOrigin")
                DO UPDATE SET "visits" = "TrustCenterAgentVisitDay"."visits" + 1`,
    ]);
    return true;
}
