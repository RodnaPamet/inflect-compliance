/**
 * The External auditor's reads (#6043, auditor step 14): the ONLY reader of
 * the client's registers for the `EXTERNAL_AUDITOR` role.
 *
 * Every function:
 *   - asks `assertCanReadExternalAuditArea` FIRST (an `AUTHZ_DENIED` row per
 *     refusal; the grant's expiry re-checked at use);
 *   - reads through the area's where-builder from `external-audit-scope.ts`,
 *     so a `CYCLES` grant sees only what its cycles reach and no live grant
 *     sees nothing;
 *   - selects an explicit projection that names NO person (owner decision
 *     2026-12-02): no owner, assignee, executor, creator, user id, name or
 *     address. `tests/unit/external-audit-reads.test.ts` reads every select
 *     here and refuses a person field;
 *   - is bounded (cursor pages of at most `MAX_LIMIT`, nested lists `take`n)
 *     and never cached — the list cache keys ignore the grant.
 *
 * A detail read of a row outside the scope is a 404, indistinguishable from
 * a missing one. A linked control, audit or cycle outside the scope is left
 * out of a row rather than named.
 */
import type { Prisma } from '@prisma/client';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { notFound } from '@/lib/errors/types';
import { EXTERNAL_AUDIT_AREAS, type ExternalAuditAreaName } from '@/lib/external-audit/areas';
import { MAX_GRANT_CYCLES, isExternalAuditAuthorityLive } from '@/lib/external-audit/authority';
import {
    CURSOR_ORDER_BY,
    buildCursorWhere,
    clampLimit,
    computePageInfo,
} from '@/lib/pagination';
import {
    assertCanReadExternalAuditArea,
    externalAuditAssetWhere,
    externalAuditAuditWhere,
    externalAuditControlWhere,
    externalAuditEvidenceWhere,
    externalAuditFindingWhere,
    externalAuditPackWhere,
    externalAuditPolicyWhere,
    externalAuditRiskWhere,
    externalAuditTestPlanWhere,
    externalAuditTestRunWhere,
    externalAuditVendorWhere,
} from '../policies/external-audit-scope';
import type { RequestContext } from '../types';
import { buildSharedPackView } from './audit-readiness/sharing';
import { serveEvidenceFileInTx } from './evidence';
import { escapeLike } from '@/lib/db/like-text';

export interface ExternalAuditListQuery {
    cursor?: string | null;
    limit?: number | null;
    q?: string | null;
}

export interface ExternalAuditPage<T> {
    items: T[];
    pageInfo: { nextCursor?: string; hasNextPage: boolean };
}

/** Nested lists on a detail read are bounded here. */
export const EXTERNAL_AUDIT_NESTED_TAKE = 50;

// ─── Projections (no person anywhere) ───────────────────────────────────

export const EXTERNAL_AUDIT_CONTROL_SELECT = {
    id: true,
    code: true,
    name: true,
    status: true,
    applicability: true,
    category: true,
    frequency: true,
    createdAt: true,
} satisfies Prisma.ControlSelect;

export const EXTERNAL_AUDIT_EVIDENCE_SELECT = {
    id: true,
    title: true,
    type: true,
    status: true,
    category: true,
    dateCollected: true,
    nextReviewDate: true,
    isArchived: true,
    fileName: true,
    fileRecordId: true,
    createdAt: true,
    fileRecord: { select: { id: true, mimeType: true, sizeBytes: true, scanStatus: true } },
} satisfies Prisma.EvidenceSelect;

export const EXTERNAL_AUDIT_POLICY_SELECT = {
    id: true,
    title: true,
    status: true,
    category: true,
    nextReviewAt: true,
    lastReviewedAt: true,
    createdAt: true,
    currentVersion: { select: { versionNumber: true } },
} satisfies Prisma.PolicySelect;

export const EXTERNAL_AUDIT_RISK_SELECT = {
    id: true,
    key: true,
    title: true,
    category: true,
    status: true,
    treatment: true,
    likelihood: true,
    impact: true,
    inherentScore: true,
    residualScore: true,
    createdAt: true,
} satisfies Prisma.RiskSelect;

export const EXTERNAL_AUDIT_ASSET_SELECT = {
    id: true,
    key: true,
    name: true,
    type: true,
    status: true,
    classification: true,
    criticality: true,
    createdAt: true,
} satisfies Prisma.AssetSelect;

export const EXTERNAL_AUDIT_VENDOR_SELECT = {
    id: true,
    name: true,
    status: true,
    criticality: true,
    inherentRisk: true,
    residualRisk: true,
    isSubprocessor: true,
    country: true,
    createdAt: true,
} satisfies Prisma.VendorSelect;

export const EXTERNAL_AUDIT_TEST_PLAN_SELECT = {
    id: true,
    name: true,
    method: true,
    frequency: true,
    status: true,
    nextDueAt: true,
    createdAt: true,
    control: { select: { code: true, name: true } },
    runs: {
        select: { result: true, status: true, executedAt: true },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 1,
    },
} satisfies Prisma.ControlTestPlanSelect;

export const EXTERNAL_AUDIT_TEST_RUN_SELECT = {
    id: true,
    status: true,
    result: true,
    executedAt: true,
    createdAt: true,
} satisfies Prisma.ControlTestRunSelect;

export const EXTERNAL_AUDIT_FINDING_SELECT = {
    id: true,
    title: true,
    severity: true,
    type: true,
    status: true,
    dueDate: true,
    createdAt: true,
    controlId: true,
    auditId: true,
    auditCycleId: true,
    control: { select: { code: true, name: true } },
    audit: { select: { title: true, auditCycleId: true } },
    auditCycle: { select: { name: true } },
} satisfies Prisma.FindingSelect;

export const EXTERNAL_AUDIT_AUDIT_SELECT = {
    id: true,
    title: true,
    status: true,
    frameworkKey: true,
    schedule: true,
    createdAt: true,
    auditCycle: { select: { name: true } },
} satisfies Prisma.AuditSelect;

export const EXTERNAL_AUDIT_PACK_SELECT = {
    id: true,
    name: true,
    status: true,
    frozenAt: true,
    createdAt: true,
    cycle: { select: { name: true, frameworkKey: true } },
} satisfies Prisma.AuditPackSelect;

// ─── Shared helpers ─────────────────────────────────────────────────────

const Q_FIELD: Record<Exclude<ExternalAuditAreaName, 'AUDIT_PACKS'>, string> & { AUDIT_PACKS: string } = {
    CONTROLS: 'name',
    EVIDENCE: 'title',
    POLICIES: 'title',
    RISKS: 'title',
    ASSETS: 'name',
    VENDORS: 'name',
    TESTS: 'name',
    FINDINGS: 'title',
    AUDITS: 'title',
    AUDIT_PACKS: 'name',
};

function pageWhere<W>(area: ExternalAuditAreaName, scope: W, query: ExternalAuditListQuery): W {
    const parts: unknown[] = [scope];
    const cursor = buildCursorWhere(query.cursor ?? null);
    if (cursor) parts.push(cursor);
    const q = query.q?.trim();
    if (q) parts.push({ [Q_FIELD[area]]: { contains: escapeLike(q), mode: 'insensitive' } });
    return { AND: parts } as W;
}

function page<T extends { createdAt: Date; id: string }>(rows: T[], limit: number): ExternalAuditPage<T> {
    const { trimmedItems, nextCursor, hasNextPage } = computePageInfo(rows, limit);
    return { items: trimmedItems, pageInfo: { nextCursor, hasNextPage } };
}

/** The ids among `ids` that are in-scope controls (one bounded read). */
async function inScopeControlIds(db: PrismaTx, ctx: RequestContext, ids: string[]): Promise<Set<string>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Set();
    const rows = await db.control.findMany({
        where: { AND: [{ id: { in: unique } }, externalAuditControlWhere(ctx)] },
        select: { id: true },
        take: unique.length,
    });
    return new Set(rows.map((r) => r.id));
}

function cycleVisible(ctx: RequestContext, cycleId: string | null | undefined): boolean {
    if (!cycleId) return false;
    const scope = ctx.externalAudit?.scope;
    if (!scope) return false;
    return scope.mode === 'WORKSPACE' || scope.cycleIds.includes(cycleId);
}

/** In-scope frameworks only, so a CYCLES grant does not learn other mappings. */
function requirementLinkWhere(ctx: RequestContext): Prisma.ControlRequirementLinkWhereInput {
    const scope = ctx.externalAudit?.scope;
    if (!scope || scope.mode === 'WORKSPACE') return {};
    return { requirement: { frameworkId: { in: [...scope.frameworkIds] } } };
}

function linkedControls(ctx: RequestContext) {
    return {
        where: { control: externalAuditControlWhere(ctx) },
        select: { control: { select: { code: true, name: true } } },
        take: EXTERNAL_AUDIT_NESTED_TAKE,
    } as const;
}

// ─── The grant itself (the namespace's frame reads this) ────────────────

export interface ExternalAuditOverviewArea {
    area: ExternalAuditAreaName;
    download: boolean;
}

export type ExternalAuditOverview =
    | { granted: false; workspaceName: string }
    | {
          granted: true;
          workspaceName: string;
          /** The display name of who granted access; null when unknown or gone. */
          grantedBy: string | null;
          expiresAt: Date;
          areas: ExternalAuditOverviewArea[];
          /** The cycles a `CYCLES` grant reaches; null for the whole workspace. */
          cycles: string[] | null;
      };

/**
 * What the External auditor's own grant says, for the namespace's banner and
 * navigation: the areas it may open, until when, and who granted it.
 *
 * It asks no area assert, because it reads no register: it describes the
 * caller's own grant, from the live authority already on `ctx`. With no live
 * grant it says so (`granted: false`) rather than refusing, so the home page
 * can say nothing has been shared. The granter is the ONE person the
 * namespace names (the issue asks for it): display name only, never an
 * address or an id.
 */
export async function getExternalAuditOverview(ctx: RequestContext): Promise<ExternalAuditOverview> {
    const authority = ctx.externalAudit;
    return runInTenantContext(ctx, async (db) => {
        const tenant = await db.tenant.findFirst({ where: { id: ctx.tenantId }, select: { name: true } });
        const workspaceName = tenant?.name ?? '';
        if (!authority || !isExternalAuditAuthorityLive(authority, new Date()) || !authority.grantId) {
            return { granted: false, workspaceName };
        }
        const areas = EXTERNAL_AUDIT_AREAS.filter((a) => authority.areas[a].view).map((a) => ({
            area: a,
            download: authority.areas[a].download,
        }));
        if (areas.length === 0) return { granted: false, workspaceName };

        const grant = await db.externalAuditorGrant.findFirst({
            where: { id: authority.grantId, tenantId: ctx.tenantId },
            select: { createdByUserId: true },
        });
        const granter = grant
            ? await db.user.findFirst({ where: { id: grant.createdByUserId }, select: { name: true } })
            : null;
        const scope = authority.scope;
        const cycles =
            scope.mode === 'WORKSPACE'
                ? null
                : (
                      await db.auditCycle.findMany({
                          where: { tenantId: ctx.tenantId, id: { in: [...scope.cycleIds] } },
                          select: { name: true },
                          orderBy: { name: 'asc' },
                          take: MAX_GRANT_CYCLES,
                      })
                  ).map((c) => c.name);
        return {
            granted: true,
            workspaceName,
            grantedBy: granter?.name?.trim() || null,
            expiresAt: authority.expiresAt!,
            areas,
            cycles,
        };
    });
}

// ─── Controls ───────────────────────────────────────────────────────────

export async function listExternalAuditControls(ctx: RequestContext, query: ExternalAuditListQuery = {}) {
    await assertCanReadExternalAuditArea(ctx, 'CONTROLS');
    const limit = clampLimit(query.limit);
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.control.findMany({
            where: pageWhere('CONTROLS', externalAuditControlWhere(ctx), query),
            select: {
                ...EXTERNAL_AUDIT_CONTROL_SELECT,
                requirementLinks: {
                    where: requirementLinkWhere(ctx),
                    select: { requirement: { select: { framework: { select: { key: true, name: true } } } } },
                    take: EXTERNAL_AUDIT_NESTED_TAKE,
                },
            },
            orderBy: CURSOR_ORDER_BY,
            take: limit + 1,
        });
        const shaped = rows.map(({ requirementLinks, ...row }) => ({
            ...row,
            frameworks: [
                ...new Map(requirementLinks.map((l) => [l.requirement.framework.key, l.requirement.framework])).values(),
            ],
        }));
        return page(shaped, limit);
    });
}

export async function getExternalAuditControl(ctx: RequestContext, id: string) {
    await assertCanReadExternalAuditArea(ctx, 'CONTROLS');
    return runInTenantContext(ctx, async (db) => {
        const row = await db.control.findFirst({
            where: { AND: [{ id }, externalAuditControlWhere(ctx)] },
            select: {
                ...EXTERNAL_AUDIT_CONTROL_SELECT,
                objective: true,
                successCriteria: true,
                testingMethodology: true,
                applicabilityJustification: true,
                lastTested: true,
                requirementLinks: {
                    where: requirementLinkWhere(ctx),
                    select: {
                        requirement: { select: { code: true, title: true, framework: { select: { name: true } } } },
                    },
                    take: EXTERNAL_AUDIT_NESTED_TAKE,
                },
            },
        });
        if (!row) throw notFound('Control not found');
        const { requirementLinks, ...rest } = row;
        return {
            ...rest,
            requirements: requirementLinks.map((l) => ({
                code: l.requirement.code,
                title: l.requirement.title,
                framework: l.requirement.framework.name,
            })),
        };
    });
}

// ─── Evidence ───────────────────────────────────────────────────────────

export async function listExternalAuditEvidence(ctx: RequestContext, query: ExternalAuditListQuery = {}) {
    await assertCanReadExternalAuditArea(ctx, 'EVIDENCE');
    const limit = clampLimit(query.limit);
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.evidence.findMany({
            where: pageWhere('EVIDENCE', externalAuditEvidenceWhere(ctx), query),
            select: EXTERNAL_AUDIT_EVIDENCE_SELECT,
            orderBy: CURSOR_ORDER_BY,
            take: limit + 1,
        });
        return page(rows, limit);
    });
}

export async function getExternalAuditEvidence(ctx: RequestContext, id: string) {
    await assertCanReadExternalAuditArea(ctx, 'EVIDENCE');
    return runInTenantContext(ctx, async (db) => {
        const row = await db.evidence.findFirst({
            where: { AND: [{ id }, externalAuditEvidenceWhere(ctx)] },
            select: {
                ...EXTERNAL_AUDIT_EVIDENCE_SELECT,
                description: true,
                // TEXT evidence's body or a LINK's URL (owner decision
                // 2026-12-02); a FILE's `content` is its storage key and is
                // dropped below.
                content: true,
                evidenceControlLinks: linkedControls(ctx),
            },
        });
        if (!row) throw notFound('Evidence not found');
        const { content, evidenceControlLinks, ...rest } = row;
        return {
            ...rest,
            content: row.type === 'TEXT' || row.type === 'LINK' ? content : null,
            controls: evidenceControlLinks.map((l) => l.control),
        };
    });
}

// ─── Policies ───────────────────────────────────────────────────────────

export async function listExternalAuditPolicies(ctx: RequestContext, query: ExternalAuditListQuery = {}) {
    await assertCanReadExternalAuditArea(ctx, 'POLICIES');
    const limit = clampLimit(query.limit);
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.policy.findMany({
            where: pageWhere('POLICIES', externalAuditPolicyWhere(ctx), query),
            select: EXTERNAL_AUDIT_POLICY_SELECT,
            orderBy: CURSOR_ORDER_BY,
            take: limit + 1,
        });
        return page(rows, limit);
    });
}

export async function getExternalAuditPolicy(ctx: RequestContext, id: string) {
    await assertCanReadExternalAuditArea(ctx, 'POLICIES');
    return runInTenantContext(ctx, async (db) => {
        const row = await db.policy.findFirst({
            where: { AND: [{ id }, externalAuditPolicyWhere(ctx)] },
            select: {
                ...EXTERNAL_AUDIT_POLICY_SELECT,
                description: true,
                controlLinks: linkedControls(ctx),
            },
        });
        if (!row) throw notFound('Policy not found');
        const { controlLinks, ...rest } = row;
        return { ...rest, controls: controlLinks.map((l) => l.control) };
    });
}

// ─── Risks ──────────────────────────────────────────────────────────────

export async function listExternalAuditRisks(ctx: RequestContext, query: ExternalAuditListQuery = {}) {
    await assertCanReadExternalAuditArea(ctx, 'RISKS');
    const limit = clampLimit(query.limit);
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.risk.findMany({
            where: pageWhere('RISKS', externalAuditRiskWhere(ctx), query),
            select: EXTERNAL_AUDIT_RISK_SELECT,
            orderBy: CURSOR_ORDER_BY,
            take: limit + 1,
        });
        return page(rows, limit);
    });
}

export async function getExternalAuditRisk(ctx: RequestContext, id: string) {
    await assertCanReadExternalAuditArea(ctx, 'RISKS');
    return runInTenantContext(ctx, async (db) => {
        const row = await db.risk.findFirst({
            where: { AND: [{ id }, externalAuditRiskWhere(ctx)] },
            select: {
                ...EXTERNAL_AUDIT_RISK_SELECT,
                description: true,
                residualLikelihood: true,
                residualImpact: true,
                controls: linkedControls(ctx),
            },
        });
        if (!row) throw notFound('Risk not found');
        const { controls, ...rest } = row;
        return { ...rest, controls: controls.map((l) => l.control) };
    });
}

// ─── Assets ─────────────────────────────────────────────────────────────

export async function listExternalAuditAssets(ctx: RequestContext, query: ExternalAuditListQuery = {}) {
    await assertCanReadExternalAuditArea(ctx, 'ASSETS');
    const limit = clampLimit(query.limit);
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.asset.findMany({
            where: pageWhere('ASSETS', externalAuditAssetWhere(ctx), query),
            select: EXTERNAL_AUDIT_ASSET_SELECT,
            orderBy: CURSOR_ORDER_BY,
            take: limit + 1,
        });
        return page(rows, limit);
    });
}

export async function getExternalAuditAsset(ctx: RequestContext, id: string) {
    await assertCanReadExternalAuditArea(ctx, 'ASSETS');
    return runInTenantContext(ctx, async (db) => {
        const row = await db.asset.findFirst({
            where: { AND: [{ id }, externalAuditAssetWhere(ctx)] },
            select: {
                ...EXTERNAL_AUDIT_ASSET_SELECT,
                confidentiality: true,
                integrity: true,
                availability: true,
                controls: linkedControls(ctx),
            },
        });
        if (!row) throw notFound('Asset not found');
        const { controls, ...rest } = row;
        return { ...rest, controls: controls.map((l) => l.control) };
    });
}

// ─── Vendors ────────────────────────────────────────────────────────────

export async function listExternalAuditVendors(ctx: RequestContext, query: ExternalAuditListQuery = {}) {
    await assertCanReadExternalAuditArea(ctx, 'VENDORS');
    const limit = clampLimit(query.limit);
    return runInTenantContext(ctx, async (db) => {
        const scope = await externalAuditVendorWhere(db, ctx);
        const rows = await db.vendor.findMany({
            where: pageWhere('VENDORS', scope, query),
            select: EXTERNAL_AUDIT_VENDOR_SELECT,
            orderBy: CURSOR_ORDER_BY,
            take: limit + 1,
        });
        return page(rows, limit);
    });
}

export async function getExternalAuditVendor(ctx: RequestContext, id: string) {
    await assertCanReadExternalAuditArea(ctx, 'VENDORS');
    return runInTenantContext(ctx, async (db) => {
        const scope = await externalAuditVendorWhere(db, ctx);
        const row = await db.vendor.findFirst({
            where: { AND: [{ id }, scope] },
            select: {
                ...EXTERNAL_AUDIT_VENDOR_SELECT,
                description: true,
                websiteUrl: true,
                dataAccess: true,
                nextReviewAt: true,
            },
        });
        if (!row) throw notFound('Vendor not found');
        return row;
    });
}

// ─── Tests (control test plans and their runs) ──────────────────────────

export async function listExternalAuditTests(ctx: RequestContext, query: ExternalAuditListQuery = {}) {
    await assertCanReadExternalAuditArea(ctx, 'TESTS');
    const limit = clampLimit(query.limit);
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.controlTestPlan.findMany({
            where: pageWhere('TESTS', externalAuditTestPlanWhere(ctx), query),
            select: EXTERNAL_AUDIT_TEST_PLAN_SELECT,
            orderBy: CURSOR_ORDER_BY,
            take: limit + 1,
        });
        const shaped = rows.map(({ runs, ...row }) => ({ ...row, lastRun: runs[0] ?? null }));
        return page(shaped, limit);
    });
}

export async function getExternalAuditTest(ctx: RequestContext, id: string) {
    await assertCanReadExternalAuditArea(ctx, 'TESTS');
    return runInTenantContext(ctx, async (db) => {
        const plan = await db.controlTestPlan.findFirst({
            where: { AND: [{ id }, externalAuditTestPlanWhere(ctx)] },
            select: { ...EXTERNAL_AUDIT_TEST_PLAN_SELECT, description: true },
        });
        if (!plan) throw notFound('Test plan not found');
        const runs = await db.controlTestRun.findMany({
            where: { AND: [{ testPlanId: plan.id }, externalAuditTestRunWhere(ctx)] },
            select: EXTERNAL_AUDIT_TEST_RUN_SELECT,
            orderBy: CURSOR_ORDER_BY,
            take: EXTERNAL_AUDIT_NESTED_TAKE,
        });
        const { runs: last, ...rest } = plan;
        return { ...rest, lastRun: last[0] ?? null, runs };
    });
}

// ─── Findings ───────────────────────────────────────────────────────────

type FindingRow = Prisma.FindingGetPayload<{ select: typeof EXTERNAL_AUDIT_FINDING_SELECT }>;

/** Name a linked control, audit or cycle only when it is itself in scope. */
async function shapeFindings(db: PrismaTx, ctx: RequestContext, rows: FindingRow[]) {
    const controls = await inScopeControlIds(
        db,
        ctx,
        rows.map((r) => r.controlId).filter((v): v is string => !!v),
    );
    return rows.map(({ controlId, auditId, auditCycleId, control, audit, auditCycle, ...row }) => ({
        ...row,
        control: controlId && controls.has(controlId) ? control : null,
        audit: auditId && audit && cycleVisible(ctx, audit.auditCycleId) ? { title: audit.title } : null,
        auditCycle: cycleVisible(ctx, auditCycleId) ? auditCycle : null,
    }));
}

export async function listExternalAuditFindings(ctx: RequestContext, query: ExternalAuditListQuery = {}) {
    await assertCanReadExternalAuditArea(ctx, 'FINDINGS');
    const limit = clampLimit(query.limit);
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.finding.findMany({
            where: pageWhere('FINDINGS', externalAuditFindingWhere(ctx), query),
            select: EXTERNAL_AUDIT_FINDING_SELECT,
            orderBy: CURSOR_ORDER_BY,
            take: limit + 1,
        });
        const { trimmedItems, nextCursor, hasNextPage } = computePageInfo(rows, limit);
        return { items: await shapeFindings(db, ctx, trimmedItems), pageInfo: { nextCursor, hasNextPage } };
    });
}

export async function getExternalAuditFinding(ctx: RequestContext, id: string) {
    await assertCanReadExternalAuditArea(ctx, 'FINDINGS');
    return runInTenantContext(ctx, async (db) => {
        const row = await db.finding.findFirst({
            where: { AND: [{ id }, externalAuditFindingWhere(ctx)] },
            select: { ...EXTERNAL_AUDIT_FINDING_SELECT, description: true },
        });
        if (!row) throw notFound('Finding not found');
        const [shaped] = await shapeFindings(db, ctx, [row]);
        return shaped;
    });
}

// ─── Audits ─────────────────────────────────────────────────────────────

export async function listExternalAuditAudits(ctx: RequestContext, query: ExternalAuditListQuery = {}) {
    await assertCanReadExternalAuditArea(ctx, 'AUDITS');
    const limit = clampLimit(query.limit);
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.audit.findMany({
            where: pageWhere('AUDITS', externalAuditAuditWhere(ctx), query),
            select: EXTERNAL_AUDIT_AUDIT_SELECT,
            orderBy: CURSOR_ORDER_BY,
            take: limit + 1,
        });
        return page(rows, limit);
    });
}

export async function getExternalAuditAudit(ctx: RequestContext, id: string) {
    await assertCanReadExternalAuditArea(ctx, 'AUDITS');
    return runInTenantContext(ctx, async (db) => {
        const row = await db.audit.findFirst({
            where: { AND: [{ id }, externalAuditAuditWhere(ctx)] },
            select: {
                ...EXTERNAL_AUDIT_AUDIT_SELECT,
                auditScope: true,
                criteria: true,
                _count: { select: { checklist: true, findings: true } },
            },
        });
        if (!row) throw notFound('Audit not found');
        return row;
    });
}

// ─── Audit packs (list; the pack view is `getExternalAuditPackView`) ────

export async function listExternalAuditPacks(ctx: RequestContext, query: ExternalAuditListQuery = {}) {
    await assertCanReadExternalAuditArea(ctx, 'AUDIT_PACKS');
    const limit = clampLimit(query.limit);
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.auditPack.findMany({
            where: pageWhere('AUDIT_PACKS', externalAuditPackWhere(ctx), query),
            select: EXTERNAL_AUDIT_PACK_SELECT,
            orderBy: CURSOR_ORDER_BY,
            take: limit + 1,
        });
        return page(rows, limit);
    });
}

/**
 * One pack's view, as the share page builds it (`buildSharedPackView`), with
 * every person reference removed from its snapshots. A pack outside the
 * grant's scope, a DRAFT or a missing one is a 404.
 */
export async function getExternalAuditPackView(ctx: RequestContext, packId: string) {
    await assertCanReadExternalAuditArea(ctx, 'AUDIT_PACKS');
    return runInTenantContext(ctx, async (db) => {
        const inScope = await db.auditPack.findFirst({
            where: { AND: [{ id: packId }, externalAuditPackWhere(ctx)] },
            select: { id: true },
        });
        if (!inScope) throw notFound('Audit pack not found');
        const view = await buildSharedPackView(db, ctx.tenantId, packId, { omitPeople: true });
        if (!view) throw notFound('Audit pack not found');
        return view;
    });
}

/**
 * The External auditor's evidence download (#6043): the grant must allow
 * EVIDENCE downloads, then every gate a member's download passes
 * (`serveEvidenceFileInTx`), then this rule: some live record holding the file
 * is evidence the grant's scope reaches. The download is recorded as a
 * member's is (`EVIDENCE_DOWNLOADED`); the route writes the distribution row.
 */
export async function downloadExternalAuditEvidenceFile(ctx: RequestContext, fileId: string) {
    await assertCanReadExternalAuditArea(ctx, 'EVIDENCE', 'download');
    return runInTenantContext(ctx, (db) =>
        serveEvidenceFileInTx(db, ctx, fileId, 'download', async (tx, _chosen, live) => {
            const ids = live.map((h) => h.id);
            const inScope =
                ids.length === 0
                    ? 0
                    : await tx.evidence.count({ where: { AND: [{ id: { in: ids } }, externalAuditEvidenceWhere(ctx)] } });
            // Out of scope reads as missing, as a detail read does.
            if (inScope === 0) throw notFound('File not found');
        }),
    );
}

// ─── Dispatch (the namespace's two routes call these) ───────────────────

/** One page of an area's rows. Each arm asks the area's own assert first. */
export async function readExternalAuditArea(
    ctx: RequestContext,
    area: ExternalAuditAreaName,
    query: ExternalAuditListQuery = {},
) {
    switch (area) {
        case 'CONTROLS':
            return listExternalAuditControls(ctx, query);
        case 'EVIDENCE':
            return listExternalAuditEvidence(ctx, query);
        case 'POLICIES':
            return listExternalAuditPolicies(ctx, query);
        case 'RISKS':
            return listExternalAuditRisks(ctx, query);
        case 'ASSETS':
            return listExternalAuditAssets(ctx, query);
        case 'VENDORS':
            return listExternalAuditVendors(ctx, query);
        case 'TESTS':
            return listExternalAuditTests(ctx, query);
        case 'FINDINGS':
            return listExternalAuditFindings(ctx, query);
        case 'AUDITS':
            return listExternalAuditAudits(ctx, query);
        case 'AUDIT_PACKS':
            return listExternalAuditPacks(ctx, query);
    }
}

/** One record of an area; an audit pack is its pack view. */
export async function readExternalAuditRecord(ctx: RequestContext, area: ExternalAuditAreaName, id: string) {
    switch (area) {
        case 'CONTROLS':
            return getExternalAuditControl(ctx, id);
        case 'EVIDENCE':
            return getExternalAuditEvidence(ctx, id);
        case 'POLICIES':
            return getExternalAuditPolicy(ctx, id);
        case 'RISKS':
            return getExternalAuditRisk(ctx, id);
        case 'ASSETS':
            return getExternalAuditAsset(ctx, id);
        case 'VENDORS':
            return getExternalAuditVendor(ctx, id);
        case 'TESTS':
            return getExternalAuditTest(ctx, id);
        case 'FINDINGS':
            return getExternalAuditFinding(ctx, id);
        case 'AUDITS':
            return getExternalAuditAudit(ctx, id);
        case 'AUDIT_PACKS':
            return getExternalAuditPackView(ctx, id);
    }
}
