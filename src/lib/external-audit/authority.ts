/**
 * What an External auditor may read (#6042, auditor step 13), resolved FRESH on
 * every request from the membership's `ExternalAuditorGrant`.
 *
 * The role holds no permission key (`noPermissions()`): this authority, on
 * `ctx.externalAudit`, is the whole of its reach, and it only ever narrows.
 * Every way of not having a usable grant — none, revoked, expired — resolves to
 * `EMPTY_EXTERNAL_AUDIT_AUTHORITY`, which reads nothing.
 *
 * `CYCLES` keeps only LIVE cycles (soft-deleted ones drop out) and the
 * frameworks they name; a cycle whose framework key matches no framework
 * contributes no framework. So `CYCLES` with no live cycle, or none whose
 * framework exists, sees nothing: deleting a cycle never widens a grant.
 *
 * The tenant's grant TEMPLATE is never read here.
 */
import type { ExternalAuditArea, PrismaClient } from '@prisma/client';
import { EXTERNAL_AUDIT_AREAS, type ExternalAuditAreaName } from './areas';

// Compile-time proof the client-safe list names exactly the database enum.
type MissingArea = Exclude<ExternalAuditArea, ExternalAuditAreaName>;
type ExtraArea = Exclude<ExternalAuditAreaName, ExternalAuditArea>;
const AREAS_MATCH_ENUM: [MissingArea | ExtraArea] extends [never] ? true : never = true;
void AREAS_MATCH_ENUM;

export interface ExternalAuditAreaGrant {
    view: boolean;
    download: boolean;
}

export type ExternalAuditScope =
    | { mode: 'WORKSPACE' }
    | { mode: 'CYCLES'; cycleIds: readonly string[]; frameworkIds: readonly string[] };

export interface ExternalAuditAuthority {
    /** NULL when there is no usable grant. */
    grantId: string | null;
    expiresAt: Date | null;
    areas: Readonly<Record<ExternalAuditAreaName, ExternalAuditAreaGrant>>;
    scope: ExternalAuditScope;
}

function noAreas(): Record<ExternalAuditAreaName, ExternalAuditAreaGrant> {
    return Object.fromEntries(EXTERNAL_AUDIT_AREAS.map((a) => [a, { view: false, download: false }])) as Record<
        ExternalAuditAreaName,
        ExternalAuditAreaGrant
    >;
}

/** No area, and a `CYCLES` scope with no cycle: reads nothing. */
export const EMPTY_EXTERNAL_AUDIT_AUTHORITY: ExternalAuditAuthority = Object.freeze({
    grantId: null,
    expiresAt: null,
    areas: Object.freeze(noAreas()),
    scope: Object.freeze({ mode: 'CYCLES' as const, cycleIds: [], frameworkIds: [] }),
});

/** A grant past its expiry (or with none) is no grant — re-checked at every use. */
export function isExternalAuditAuthorityLive(a: ExternalAuditAuthority, now: Date): boolean {
    return a.grantId !== null && a.expiresAt !== null && a.expiresAt.getTime() > now.getTime();
}

/** Bounds: a grant names at most these many cycles; more is read as none. */
export const MAX_GRANT_CYCLES = 50;

type Db = Pick<PrismaClient, 'externalAuditorGrant' | 'auditCycle' | 'framework'>;

export async function resolveExternalAuditAuthority(
    db: Db,
    input: { tenantId: string; membershipId: string; now: Date },
): Promise<ExternalAuditAuthority> {
    const grant = await db.externalAuditorGrant.findFirst({
        where: { tenantId: input.tenantId, membershipId: input.membershipId },
        select: {
            id: true,
            scopeMode: true,
            expiresAt: true,
            revokedAt: true,
            areas: { select: { area: true, canView: true, canDownload: true }, take: EXTERNAL_AUDIT_AREAS.length },
            cycles: { select: { auditCycleId: true }, take: MAX_GRANT_CYCLES + 1 },
        },
    });
    if (!grant || grant.revokedAt !== null || grant.expiresAt.getTime() <= input.now.getTime()) {
        return EMPTY_EXTERNAL_AUDIT_AUTHORITY;
    }

    const areas = noAreas();
    for (const row of grant.areas) {
        // Download implies view, and only on EVIDENCE — the CHECKs hold both;
        // read defensively all the same.
        const view = row.canView;
        areas[row.area] = { view, download: view && row.canDownload && row.area === 'EVIDENCE' };
    }

    if (grant.scopeMode === 'WORKSPACE') {
        return { grantId: grant.id, expiresAt: grant.expiresAt, areas, scope: { mode: 'WORKSPACE' } };
    }

    // CYCLES. Past the bound is read as none rather than a partial set.
    const named = grant.cycles.length > MAX_GRANT_CYCLES ? [] : grant.cycles.map((c) => c.auditCycleId);
    const live =
        named.length === 0
            ? []
            : await db.auditCycle.findMany({
                  where: { tenantId: input.tenantId, id: { in: named }, deletedAt: null },
                  select: { id: true, frameworkKey: true },
                  take: MAX_GRANT_CYCLES,
              });
    const keys = [...new Set(live.map((c) => c.frameworkKey))];
    const frameworks =
        keys.length === 0
            ? []
            : await db.framework.findMany({
                  where: { key: { in: keys } },
                  select: { id: true },
                  take: MAX_GRANT_CYCLES,
              });
    return {
        grantId: grant.id,
        expiresAt: grant.expiresAt,
        areas,
        scope: {
            mode: 'CYCLES',
            cycleIds: live.map((c) => c.id).sort(),
            frameworkIds: frameworks.map((f) => f.id).sort(),
        },
    };
}
