/**
 * The External auditor's scope core (#6042, auditor step 13): may this request
 * read an area, and which rows of it.
 *
 * Reads ONLY `ctx.externalAudit`, which `getExternalAuditCtx` loads fresh on
 * every request. The role holds no permission key, so this module is the whole
 * of its read authority; a context without the authority reads nothing.
 *
 *   `assertCanReadExternalAuditArea(ctx, area, mode)` refuses, writing one
 *   hash-chained `AUTHZ_DENIED` row each time, when there is no live grant
 *   (none, or expired: re-checked here, not only when the context was built),
 *   the area is not granted, or a download is asked of an area without one.
 *
 *   The where-builders return each area's rows: the tenant's live rows for a
 *   WORKSPACE grant; for a CYCLES grant, what the chosen cycles' frameworks
 *   reach. "Within a cycle" means (owner decisions of 2026-12-02 included):
 *     - controls mapped to the frameworks' requirements, applicable or not;
 *     - evidence, policies, test plans and runs, risks and assets linked to
 *       those controls; vendors linked to them (`VendorLink`);
 *     - findings linked to those controls (as the control or the
 *       compensating control), PLUS findings attached to the cycle or to one
 *       of its audits;
 *     - the cycle's audits, and its FROZEN or EXPORTED packs (a draft pack is
 *       working material, in either mode).
 *   A builder never returns "everything": with no live grant, or CYCLES with
 *   no live cycle or framework, it returns a filter that matches nothing.
 *
 * Fail-closed by construction: an unknown area reads nothing, and a vendor
 * read whose control set is past its bound reads nothing rather than a part.
 */
import type { Prisma, PrismaClient } from '@prisma/client';
import { appendAuditEntryOrQueue } from '@/lib/audit';
import { forbidden } from '@/lib/errors/types';
import { DOWNLOADABLE_AREAS, type ExternalAuditAreaName } from '@/lib/external-audit/areas';
import {
    isExternalAuditAuthorityLive,
    type ExternalAuditAuthority,
} from '@/lib/external-audit/authority';
import type { RequestContext } from '../types';

export type ExternalAuditReadMode = 'view' | 'download';

export const EXTERNAL_AUDIT_REFUSAL = {
    NO_GRANT: 'EXTERNAL_AUDIT_NO_GRANT',
    GRANT_EXPIRED: 'EXTERNAL_AUDIT_GRANT_EXPIRED',
    AREA_NOT_GRANTED: 'EXTERNAL_AUDIT_AREA_NOT_GRANTED',
    DOWNLOAD_NOT_GRANTED: 'EXTERNAL_AUDIT_DOWNLOAD_NOT_GRANTED',
} as const;
export type ExternalAuditRefusal = (typeof EXTERNAL_AUDIT_REFUSAL)[keyof typeof EXTERNAL_AUDIT_REFUSAL];

/** Writes the `AUTHZ_DENIED` row and returns the 403 for the caller to throw. */
async function deny(
    ctx: RequestContext,
    area: ExternalAuditAreaName,
    mode: ExternalAuditReadMode,
    reason: ExternalAuditRefusal,
): Promise<Error> {
    await appendAuditEntryOrQueue({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        actorType: 'USER',
        entity: 'ExternalAuditArea',
        entityId: area,
        action: 'AUTHZ_DENIED',
        requestId: ctx.requestId,
        detailsJson: { category: 'access', event: 'authz_denied', reason, area, mode },
        metadataJson: { role: ctx.role, reason },
    });
    return forbidden(reason, { reason });
}

/**
 * Refuse, with an `AUTHZ_DENIED` row, unless this External auditor's live
 * grant covers `area` for `mode`. Returns the authority to build the read with.
 *
 * Each check reads `ctx.externalAudit` in its own throwing branch, which is
 * the shape the route-authorization analyser recognises as a decision
 * (`tests/helpers/route-authorization-graph.ts`, `externalAudit` is one of its
 * permission bags): the namespace's routes are then seen to authorise.
 */
export async function assertCanReadExternalAuditArea(
    ctx: RequestContext,
    area: ExternalAuditAreaName,
    mode: ExternalAuditReadMode = 'view',
    now: Date = new Date(),
): Promise<ExternalAuditAuthority> {
    if (!ctx.externalAudit || ctx.externalAudit.grantId === null) {
        throw await deny(ctx, area, mode, EXTERNAL_AUDIT_REFUSAL.NO_GRANT);
    }
    if (!isExternalAuditAuthorityLive(ctx.externalAudit, now)) {
        throw await deny(ctx, area, mode, EXTERNAL_AUDIT_REFUSAL.GRANT_EXPIRED);
    }
    if (!ctx.externalAudit.areas[area]?.view) {
        throw await deny(ctx, area, mode, EXTERNAL_AUDIT_REFUSAL.AREA_NOT_GRANTED);
    }
    if (mode === 'download' && !(ctx.externalAudit.areas[area].download && DOWNLOADABLE_AREAS.has(area))) {
        throw await deny(ctx, area, mode, EXTERNAL_AUDIT_REFUSAL.DOWNLOAD_NOT_GRANTED);
    }
    return ctx.externalAudit;
}

// ─── Where-builders ─────────────────────────────────────────────────────

/** Matches no row (every model here has a string `id`). */
const NOTHING = { id: { in: [] as string[] } };

type Reach =
    | { kind: 'none' }
    | { kind: 'workspace' }
    | { kind: 'cycles'; cycleIds: string[]; frameworkIds: string[] };

function reachOf(authority: ExternalAuditAuthority | undefined, now: Date): Reach {
    if (!authority || !isExternalAuditAuthorityLive(authority, now)) return { kind: 'none' };
    if (authority.scope.mode === 'WORKSPACE') return { kind: 'workspace' };
    const { cycleIds, frameworkIds } = authority.scope;
    if (cycleIds.length === 0) return { kind: 'none' };
    return { kind: 'cycles', cycleIds: [...cycleIds], frameworkIds: [...frameworkIds] };
}

/** The controls a CYCLES grant reaches: mapped to the frameworks' requirements, applicable or not. */
function inScopeControls(tenantId: string, frameworkIds: string[]): Prisma.ControlWhereInput {
    if (frameworkIds.length === 0) return NOTHING;
    return {
        tenantId,
        deletedAt: null,
        requirementLinks: { some: { requirement: { frameworkId: { in: frameworkIds } } } },
    };
}

interface ScopeInput {
    tenantId: string;
    externalAudit?: ExternalAuditAuthority;
}

export function externalAuditControlWhere(ctx: ScopeInput, now: Date = new Date()): Prisma.ControlWhereInput {
    const reach = reachOf(ctx.externalAudit, now);
    if (reach.kind === 'none') return NOTHING;
    if (reach.kind === 'workspace') return { tenantId: ctx.tenantId, deletedAt: null };
    return inScopeControls(ctx.tenantId, reach.frameworkIds);
}

export function externalAuditEvidenceWhere(ctx: ScopeInput, now: Date = new Date()): Prisma.EvidenceWhereInput {
    const reach = reachOf(ctx.externalAudit, now);
    if (reach.kind === 'none') return NOTHING;
    if (reach.kind === 'workspace') return { tenantId: ctx.tenantId, deletedAt: null };
    if (reach.frameworkIds.length === 0) return NOTHING;
    return {
        tenantId: ctx.tenantId,
        deletedAt: null,
        evidenceControlLinks: { some: { control: inScopeControls(ctx.tenantId, reach.frameworkIds) } },
    };
}

export function externalAuditPolicyWhere(ctx: ScopeInput, now: Date = new Date()): Prisma.PolicyWhereInput {
    const reach = reachOf(ctx.externalAudit, now);
    if (reach.kind === 'none') return NOTHING;
    if (reach.kind === 'workspace') return { tenantId: ctx.tenantId, deletedAt: null };
    if (reach.frameworkIds.length === 0) return NOTHING;
    return {
        tenantId: ctx.tenantId,
        deletedAt: null,
        controlLinks: { some: { control: inScopeControls(ctx.tenantId, reach.frameworkIds) } },
    };
}

export function externalAuditRiskWhere(ctx: ScopeInput, now: Date = new Date()): Prisma.RiskWhereInput {
    const reach = reachOf(ctx.externalAudit, now);
    if (reach.kind === 'none') return NOTHING;
    if (reach.kind === 'workspace') return { tenantId: ctx.tenantId, deletedAt: null };
    if (reach.frameworkIds.length === 0) return NOTHING;
    return {
        tenantId: ctx.tenantId,
        deletedAt: null,
        controls: { some: { control: inScopeControls(ctx.tenantId, reach.frameworkIds) } },
    };
}

export function externalAuditAssetWhere(ctx: ScopeInput, now: Date = new Date()): Prisma.AssetWhereInput {
    const reach = reachOf(ctx.externalAudit, now);
    if (reach.kind === 'none') return NOTHING;
    if (reach.kind === 'workspace') return { tenantId: ctx.tenantId, deletedAt: null };
    if (reach.frameworkIds.length === 0) return NOTHING;
    return {
        tenantId: ctx.tenantId,
        deletedAt: null,
        controls: { some: { control: inScopeControls(ctx.tenantId, reach.frameworkIds) } },
    };
}

export function externalAuditTestPlanWhere(
    ctx: ScopeInput,
    now: Date = new Date(),
): Prisma.ControlTestPlanWhereInput {
    const reach = reachOf(ctx.externalAudit, now);
    if (reach.kind === 'none') return NOTHING;
    if (reach.kind === 'workspace') return { tenantId: ctx.tenantId, deletedAt: null };
    if (reach.frameworkIds.length === 0) return NOTHING;
    return { tenantId: ctx.tenantId, deletedAt: null, control: inScopeControls(ctx.tenantId, reach.frameworkIds) };
}

/** Test runs follow their plan. */
export function externalAuditTestRunWhere(
    ctx: ScopeInput,
    now: Date = new Date(),
): Prisma.ControlTestRunWhereInput {
    const reach = reachOf(ctx.externalAudit, now);
    if (reach.kind === 'none') return NOTHING;
    return { tenantId: ctx.tenantId, testPlan: externalAuditTestPlanWhere(ctx, now) };
}

export function externalAuditFindingWhere(ctx: ScopeInput, now: Date = new Date()): Prisma.FindingWhereInput {
    const reach = reachOf(ctx.externalAudit, now);
    if (reach.kind === 'none') return NOTHING;
    if (reach.kind === 'workspace') return { tenantId: ctx.tenantId, deletedAt: null };
    const controls = inScopeControls(ctx.tenantId, reach.frameworkIds);
    return {
        tenantId: ctx.tenantId,
        deletedAt: null,
        OR: [
            ...(reach.frameworkIds.length > 0 ? [{ control: controls }, { compensatingControl: controls }] : []),
            { auditCycleId: { in: reach.cycleIds } },
            { audit: { auditCycleId: { in: reach.cycleIds }, deletedAt: null } },
        ],
    };
}

export function externalAuditAuditWhere(ctx: ScopeInput, now: Date = new Date()): Prisma.AuditWhereInput {
    const reach = reachOf(ctx.externalAudit, now);
    if (reach.kind === 'none') return NOTHING;
    if (reach.kind === 'workspace') return { tenantId: ctx.tenantId, deletedAt: null };
    return { tenantId: ctx.tenantId, deletedAt: null, auditCycleId: { in: reach.cycleIds } };
}

/** Only frozen or exported packs: a draft is working material, in either mode. */
export function externalAuditPackWhere(ctx: ScopeInput, now: Date = new Date()): Prisma.AuditPackWhereInput {
    const reach = reachOf(ctx.externalAudit, now);
    if (reach.kind === 'none') return NOTHING;
    const frozen: Prisma.AuditPackWhereInput = {
        tenantId: ctx.tenantId,
        deletedAt: null,
        status: { in: ['FROZEN', 'EXPORTED'] },
    };
    if (reach.kind === 'workspace') return frozen;
    return { ...frozen, auditCycleId: { in: reach.cycleIds } };
}

/** At most this many in-scope controls name the vendors a CYCLES grant reaches. */
export const MAX_VENDOR_SCOPE_CONTROLS = 5000;

/**
 * Vendors: `VendorLink` names a control by plain id (no FK), so a CYCLES grant
 * reads the in-scope control ids once. Past the bound it reads nothing rather
 * than a part.
 */
export async function externalAuditVendorWhere(
    db: Pick<PrismaClient, 'control'>,
    ctx: ScopeInput,
    now: Date = new Date(),
): Promise<Prisma.VendorWhereInput> {
    const reach = reachOf(ctx.externalAudit, now);
    if (reach.kind === 'none') return NOTHING;
    if (reach.kind === 'workspace') return { tenantId: ctx.tenantId, deletedAt: null };
    if (reach.frameworkIds.length === 0) return NOTHING;
    const controls = await db.control.findMany({
        where: inScopeControls(ctx.tenantId, reach.frameworkIds),
        select: { id: true },
        take: MAX_VENDOR_SCOPE_CONTROLS + 1,
    });
    if (controls.length === 0 || controls.length > MAX_VENDOR_SCOPE_CONTROLS) return NOTHING;
    return {
        tenantId: ctx.tenantId,
        deletedAt: null,
        links: { some: { entityType: 'CONTROL', entityId: { in: controls.map((c) => c.id) } } },
    };
}
