import { RequestContext } from '../types';
import { RiskRepository, RiskFilters, RiskListParams } from '../repositories/RiskRepository';
import { TaskRepository } from '../repositories/TaskRepository';
import { RiskTemplateRepository } from '../repositories/RiskTemplateRepository';
import { assertCanAdmin } from '../policies/common';
import { assertCanUpdateControl, canReadControls } from '../policies/control.policies';
import { assertCanCreateRisk, assertCanUpdateRisk, assertCanReadRisk } from '../policies/risk.policies';
import { assertCanReadEvidence } from '../policies/evidence.policies';
import { logEvent } from '../events/audit';
import { emitAutomationEvent } from '../automation';
import { emitRiskCreatedEvent } from './risk-automation-events';
import { notFound, badRequest, conflict } from '@/lib/errors/types';
import { readRiskMatrixAxes } from './risk-matrix-axes';
import {
    findSoftDeleteBlockers,
    findBlockedParents,
    softDeleteBlockedMessage,
    bulkSoftDeleteBlockedMessage,
} from '@/lib/soft-delete-blockers';
import { calculateRiskScore } from '@/lib/risk-scoring';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { sanitizePlainText, sanitizeUrlText } from '@/lib/security/sanitize';
import { normalizeLinddunCodes, petHintsForCodes, type LinddunCode } from '@/lib/privacy/linddun';
import { cachedListRead, bumpEntityCacheVersion } from '@/lib/cache/list-cache';
import { createAssignmentNotification } from '../notifications/assignment';
import { recordRiskCreated } from '@/lib/observability/business-metrics';
import { logger } from '@/lib/observability';
import type { TreatmentDecision, RiskStatus, TaskLinkEntityType, FairConfidence } from '@prisma/client';
// Value import — `Prisma.DbNull` is a runtime sentinel (RQ3-2 clears
// stored triples with it), not just a type namespace.
import { Prisma } from '@prisma/client';
import { computeTEF, computeVulnerability, computeLEF, computePLM, computeFairALE, pertMean } from './fair-calculator';
import { recordScoreEvent } from './risk-score-events';

// Epic D.2 — sanitise optional free-text on UPDATE without disturbing
// the three-state contract: undefined → don't touch, null → SET NULL,
// string → sanitise + SET. The shared `sanitizePlainText` helper
// returns '' for null/undefined inputs, which would silently turn an
// "untouched" column into an empty-string write — hence this guard.
function sanitizeOptional(v: string | null | undefined): string | null | undefined {
    if (v === undefined) return undefined;
    if (v === null) return null;
    return sanitizePlainText(v);
}

// Second half of the same contract: a client that clears a text input may
// send '' rather than null, and '' is not a meaningful value here — it
// renders as blank but sorts, filters and groups differently from NULL, so
// the two look identical to a user and differ to a query. `ownerUserId` had
// this guard inline (an empty string is an invalid FK); category and
// treatmentOwner did not. Composes on top of sanitizeOptional so "don't
// touch" still survives as undefined.
//
// WHICH FIELDS GET THIS: the short ones the product filters, groups or
// facets on (category, treatmentOwner) — where a stray '' becomes a real
// bucket in a dropdown. Long free text (description, treatmentNotes,
// threat, vulnerability) is never filtered or grouped, so '' and NULL are
// genuinely equivalent there and the extra coercion would buy nothing. The
// detail form already sends `value || null`, so this is defence for other
// API consumers rather than the primary path.
function emptyToNull(v: string | null | undefined): string | null | undefined {
    if (v === undefined) return undefined;
    return v === '' ? null : v;
}

// ─── Tenant-level usecases ───

export async function listRisks(
    ctx: RequestContext,
    filters: RiskFilters = {},
    options: { take?: number } = {},
) {
    assertCanReadRisk(ctx);
    return cachedListRead({
        ctx,
        entity: 'risk',
        operation: 'list',
        // `take` participates in the cache key so a bounded SSR
        // result can't poison the unbounded API GET cache.
        params: options.take ? { ...filters, _take: options.take } : filters,
        loader: async () => {
            // B7 — fetch rows + unified linked-task counts (TaskLink RISK)
            // in one tenant context so the list page can show a Tasks column.
            const { rows, counts } = await runInTenantContext(
                ctx,
                async (db) => {
                    const rows = await RiskRepository.list(
                        db,
                        ctx,
                        filters,
                        options,
                    );
                    const counts =
                        await TaskRepository.countLinkedToEntities(
                            db,
                            ctx,
                            'RISK' as TaskLinkEntityType,
                            rows.map((r: { id: string }) => r.id),
                        );
                    return { rows, counts };
                },
            );
            const withCounts = rows.map((r) => ({
                ...r,
                taskTotal: counts.get(r.id)?.total ?? 0,
                taskDone: counts.get(r.id)?.done ?? 0,
            }));
            return attachOwnerUsers(ctx, withCounts);
        },
    });
}

/**
 * Counts for the KPI filter cards, resolved by aggregate.
 *
 * Risks was the last list surface still counting client-side; Policies,
 * Controls and Vendors each serve these from the DB. See
 * `RiskRepository.kpiCounts` for why a card's number cannot come from the
 * returned rows.
 */
export async function listRiskKpiCounts(ctx: RequestContext, filters: RiskFilters = {}) {
    assertCanReadRisk(ctx);
    return runInTenantContext(ctx, (db) => RiskRepository.kpiCounts(db, ctx, filters));
}

export async function listRisksPaginated(ctx: RequestContext, params: RiskListParams) {
    assertCanReadRisk(ctx);
    return cachedListRead({
        ctx,
        entity: 'risk',
        operation: 'listPaginated',
        params,
        loader: async () => {
            const result = await runInTenantContext(ctx, (db) =>
                RiskRepository.listPaginated(db, ctx, params),
            );
            const enriched = await attachOwnerUsers(
                ctx,
                result.items as RiskRowWithOwner[],
            );
            return { ...result, items: enriched };
        },
    });
}

// Epic 44.4 — batch-attach `owner` ({ id, name, email }) per risk.
// `Risk.ownerUserId` doesn't carry a Prisma `@relation` to User
// today, so this stays a usecase-layer enrichment rather than a
// `findMany({ include })`. Single batched lookup keeps the cost
// bounded — 1 extra query per page of risks regardless of count.
//
// ## Cache-staleness caveat
//
// `listRisks` is wrapped by `cachedListRead`; the enriched shape is
// what gets cached. Cache invalidation fires on Risk writes (via
// `bumpEntityCacheVersion('risk')`), but NOT on User writes — so a
// user renaming themselves will have their previous display name
// linger in the risks-list cache until any other risk write bumps
// the version. Acceptable for now; if it bites, the fix is to
// invalidate the risk cache on user-rename in the auth layer or to
// drop the cache on this list path entirely.
type RiskRowWithOwner = {
    ownerUserId: string | null;
    owner?: { id: string; name: string | null; email: string | null } | null;
    [k: string]: unknown;
};
async function attachOwnerUsers<T extends RiskRowWithOwner>(
    ctx: RequestContext,
    rows: T[],
): Promise<T[]> {
    const ids = Array.from(
        new Set(
            rows
                .map((r) => r.ownerUserId)
                .filter((v): v is string => Boolean(v)),
        ),
    );
    if (ids.length === 0) {
        return rows.map((r) => ({ ...r, owner: null }));
    }
    const users = await runInTenantContext(ctx, (db) =>
        db.user.findMany({
            where: { id: { in: ids } },
            select: { id: true, name: true, email: true },
        }),
    );
    const byId = new Map(users.map((u) => [u.id, u]));
    return rows.map((r) => ({
        ...r,
        owner: r.ownerUserId ? (byId.get(r.ownerUserId) ?? null) : null,
    }));
}

export async function getRisk(ctx: RequestContext, id: string) {
    assertCanReadRisk(ctx);
    return runInTenantContext(ctx, async (db) => {
        const risk = await RiskRepository.getById(db, ctx, id);
        if (!risk) throw notFound('Risk not found');
        // The linked controls are control rows, so they answer to controls.view.
        return canReadControls(ctx) ? risk : { ...risk, controls: [] };
    });
}

/**
 * Reject an `ownerUserId` that is not an ACTIVE member of the caller's tenant.
 *
 * `Risk.ownerUserId` is an FK to the GLOBAL `User` table, so the database
 * accepts any existing user id — including one from another tenant. Every
 * write path that takes an owner straight from the request body therefore has
 * to check membership itself; `bulkImportRisks` already resolves owners
 * against the ACTIVE-member roster, and this is the same rule for the
 * single-write + bulk-assign paths. `null`/'' (clear the owner) is always
 * allowed; only a non-empty id is verified.
 */
async function assertActiveOwner(db: PrismaTx, tenantId: string, ownerUserId: string) {
    const member = await db.tenantMembership.findFirst({
        where: { tenantId, userId: ownerUserId, status: 'ACTIVE' },
        select: { userId: true },
    });
    if (!member) throw badRequest('Owner must be an active member of this tenant');
}

export async function createRisk(ctx: RequestContext, data: {
    title: string;
    description?: string | null;
    category?: string | null;
    threat?: string;
    vulnerability?: string;
    impact?: number;
    likelihood?: number;
    treatment?: string | null;
    treatmentOwner?: string | null;
    treatmentNotes?: string | null;
    ownerUserId?: string | null;
    targetDate?: string | null;
    nextReviewAt?: string | null;
    /**
     * The template the New Risk form started from, if any (#5313 item 48,
     * owner decision 2026-11-15). Provenance only: it changes nothing about
     * the risk, which carries the values the person submitted, and it is
     * recorded in the creation audit row's `detailsJson` rather than on the
     * risk (no column, by decision).
     */
    templateId?: string | null;
}) {
    assertCanCreateRisk(ctx);

    // An id that names no template is refused rather than recorded: the
    // audit row would otherwise vouch for a provenance that does not exist.
    const templateId = data.templateId || null;
    if (templateId && !(await RiskTemplateRepository.getById(templateId))) {
        throw badRequest('Risk template not found', { reason: 'RISK_TEMPLATE_NOT_FOUND' });
    }

    const created = await runInTenantContext(ctx, async (db) => {
        if (data.ownerUserId) await assertActiveOwner(db, ctx.tenantId, data.ownerUserId);
        // Each axis is bounded by the tenant's own matrix (#5080).
        const axes = await readRiskMatrixAxes(db, ctx.tenantId);
        const inherentScore = calculateRiskScore(
            data.likelihood ?? 3, data.impact ?? 3, axes.likelihoodLevels, axes.impactLevels,
        );

        const risk = await RiskRepository.create(db, ctx, {
            // Epic D.2 — sanitise free-text before persistence.
            title: sanitizePlainText(data.title),
            description: data.description ? sanitizePlainText(data.description) : null,
            category: data.category ? sanitizePlainText(data.category) : null,
            // null, not '' — both columns are `String?`. Writing '' made an
            // absent value indistinguishable from a deliberately blank one,
            // and combined with the update path's `?? undefined` (fixed
            // below) it meant threat/vulnerability could never return to
            // empty once written. Matches description/category above.
            threat: data.threat ? sanitizePlainText(data.threat) : null,
            vulnerability: data.vulnerability ? sanitizePlainText(data.vulnerability) : null,
            impact: data.impact ?? 3,
            likelihood: data.likelihood ?? 3,
            inherentScore,
            score: inherentScore,

            treatment: (data.treatment || null) as TreatmentDecision | null,
            treatmentOwner: data.treatmentOwner ? sanitizePlainText(data.treatmentOwner) : null,
            treatmentNotes: data.treatmentNotes ? sanitizePlainText(data.treatmentNotes) : null,
            ownerUserId: data.ownerUserId || null,
            createdByUserId: ctx.userId,
            targetDate: data.targetDate ? new Date(data.targetDate) : null,
            nextReviewAt: data.nextReviewAt ? new Date(data.nextReviewAt) : null,
        });

        // RQ2-1 — opening INHERENT ledger entry, same transaction as
        // the row write so provenance can never drift from state.
        await recordScoreEvent(db, ctx.tenantId, {
            riskId: risk.id,
            kind: 'INHERENT',
            likelihood: data.likelihood ?? 3,
            impact: data.impact ?? 3,
            score: inherentScore,
            source: 'USER',
            createdByUserId: ctx.userId,
        });

        await logEvent(db, ctx, {
            action: 'CREATE',
            entityType: 'Risk',
            entityId: risk.id,
            details: `Created risk: ${risk.title} (score: ${inherentScore})`,
            detailsJson: templateId
                ? { category: 'custom', event: 'create', templateId }
                : { category: 'custom', event: 'create' },
        });

        return risk;
    });
    await bumpEntityCacheVersion(ctx, 'risk');
    recordRiskCreated({ source: 'manual' });
    // After the commit, so a rolled-back create fires no rule. Every caller
    // that creates a risk through here (the form, the CSV import) fires
    // "Risk created" once per risk (owner decision, 2026-11-22).
    await emitRiskCreatedEvent(ctx, created);
    return created;
}


interface RiskCreateInput {
    title: string;
    description?: string | null;
    category?: string | null;
    threat?: string;
    vulnerability?: string;
    impact?: number;
    likelihood?: number;
    treatment?: string | null;
    treatmentOwner?: string | null;
    treatmentNotes?: string | null;
    ownerUserId?: string | null;
    status?: string;
    targetDate?: string | null;
    nextReviewAt?: string | null;
    /** LINDDUN privacy-threat classification (category codes) — a lens
     *  alongside `category`; see src/lib/privacy/linddun.ts. */
    linddunCategories?: string[] | null;
}

export async function createRiskFromTemplate(ctx: RequestContext, templateId: string, overrides: Partial<RiskCreateInput> = {}) {
    assertCanCreateRisk(ctx);

    const template = await RiskTemplateRepository.getById(templateId);
    if (!template) throw notFound('Risk template not found');

    const created = await runInTenantContext(ctx, async (db) => {
        const axes = await readRiskMatrixAxes(db, ctx.tenantId);
        const likelihood = overrides.likelihood ?? template.defaultLikelihood;
        const impact = overrides.impact ?? template.defaultImpact;
        const score = calculateRiskScore(likelihood, impact, axes.likelihoodLevels, axes.impactLevels);

        const risk = await RiskRepository.create(db, ctx, {
            // Epic D.2 — sanitise the merged value (override OR template),
            // since the override comes from the API caller.
            title: sanitizePlainText(overrides.title ?? template.title),
            description: ((): string | null => {
                const v = overrides.description ?? template.description ?? null;
                return v ? sanitizePlainText(v) : null;
            })(),
            category: ((): string | null => {
                const v = overrides.category ?? template.category ?? null;
                return v ? sanitizePlainText(v) : null;
            })(),
            likelihood,
            impact,
            score,
            inherentScore: score,

            status: (overrides.status || 'OPEN') as RiskStatus,
            ownerUserId: overrides.ownerUserId || null,
            createdByUserId: ctx.userId,
            targetDate: overrides.targetDate ? new Date(overrides.targetDate) : null,
            nextReviewAt: overrides.nextReviewAt ? new Date(overrides.nextReviewAt) : null,
            // P2 — the LINDDUN privacy lens rides along: a privacy risk
            // template carries its LINDDUN classification, copied to the
            // created risk (override wins). Normalized to valid codes only;
            // omitted (column stays NULL) when there are none.
            linddunCategories: ((): string[] | undefined => {
                const codes = normalizeLinddunCodes(
                    overrides.linddunCategories ?? template.linddunCategories,
                );
                return codes.length > 0 ? codes : undefined;
            })(),
        });

        // RQ2-1 — opening INHERENT ledger entry (template-accepted
        // values are a human decision → USER source).
        await recordScoreEvent(db, ctx.tenantId, {
            riskId: risk.id,
            kind: 'INHERENT',
            likelihood,
            impact,
            score,
            source: 'USER',
            justification: `Created from template: ${template.title}`,
            createdByUserId: ctx.userId,
        });

        await logEvent(db, ctx, {
            action: 'CREATE',
            entityType: 'Risk',
            entityId: risk.id,
            details: `Created risk from template: ${risk.title} (score: ${score})`,
            detailsJson: { category: 'custom', event: 'create' },
        });

        return risk;
    });
    await bumpEntityCacheVersion(ctx, 'risk');
    await emitRiskCreatedEvent(ctx, created);
    return created;
}

/**
 * P2 — the LINDDUN privacy LENS for a risk: its privacy-threat classification
 * plus the ADVISORY PET treatment hints those categories suggest. Read-only —
 * the hints are surfaced for the risk owner to consider, NEVER auto-applied as
 * treatments (IC suggests PETs; the tenant decides).
 */
export async function getRiskPrivacyLens(ctx: RequestContext, riskId: string) {
    assertCanReadRisk(ctx);
    return runInTenantContext(ctx, async (db) => {
        const risk = await db.risk.findFirst({
            where: { tenantId: ctx.tenantId, id: riskId },
            select: { id: true, linddunCategories: true },
        });
        if (!risk) throw notFound('Risk not found');
        const codes = normalizeLinddunCodes(risk.linddunCategories) as LinddunCode[];
        return {
            riskId: risk.id,
            linddunCategories: codes,
            // ADVISORY suggestions only — not auto-applied.
            petTreatmentHints: petHintsForCodes(codes),
        };
    });
}

export async function updateRisk(ctx: RequestContext, id: string, data: {
    title?: string;
    description?: string | null;
    category?: string | null;
    // Nullable like description/category: an explicit null is the caller
    // saying "clear this", which `undefined` cannot express (it means
    // "leave unchanged"). Narrowing these to `string | undefined` is what
    // made threat/vulnerability unclearable once set.
    threat?: string | null;
    vulnerability?: string | null;
    impact?: number;
    likelihood?: number;
    /// RQ2-1 — direct residual assessment. Both must be supplied
    /// together; residualScore is DERIVED from them (never accepted
    /// raw) and the write lands a RESIDUAL ledger event.
    residualLikelihood?: number;
    residualImpact?: number;
    /// Optional rationale recorded on the ledger event (override
    /// reasons etc.). Ignored when no score dimension changes.
    scoreJustification?: string | null;
    treatment?: string | null;
    treatmentOwner?: string | null;
    treatmentNotes?: string | null;
    ownerUserId?: string | null;
    status?: string;
    targetDate?: string | null;
    nextReviewAt?: string | null;
    /// P2 — LINDDUN privacy classification. undefined leaves it untouched;
    /// an array (possibly empty) replaces it (normalized to valid codes).
    linddunCategories?: string[] | null;
}) {
    assertCanUpdateRisk(ctx);

    const { risk: updated, previousOwnerId, previousStatus } = await runInTenantContext(ctx, async (db) => {
        // Each axis is bounded by the tenant's own matrix (#5080).
        const axes = await readRiskMatrixAxes(db, ctx.tenantId);

        // Capture the prior row: the prior owner (so the assignment
        // notification only fires on an actual change), and the stored axes
        // a one-axis edit is scored against.
        const before = await RiskRepository.getById(db, ctx, id);
        const previousOwnerId = before?.ownerUserId ?? null;
        const previousStatus = before?.status ?? null;

        // Either axis alone re-scores against the other's STORED value
        // (#5318). Scoring only when both were sent left `{ likelihood: 5 }`
        // on a 2x3 risk at score 6 with no ledger event, so the heatmap cell
        // and the score/band disagreed.
        const scoredLikelihood = data.likelihood ?? before?.likelihood;
        const scoredImpact = data.impact ?? before?.impact;
        const inherentScore =
            (data.likelihood !== undefined || data.impact !== undefined) && scoredLikelihood && scoredImpact
                ? calculateRiskScore(scoredLikelihood, scoredImpact, axes.likelihoodLevels, axes.impactLevels)
                : undefined;

        // RQ2-1 — residual decomposition: both-or-neither, derived
        // rollup. An incomplete pair is a caller bug, not a partial
        // write.
        if ((data.residualLikelihood === undefined) !== (data.residualImpact === undefined)) {
            throw badRequest(
                'residualLikelihood and residualImpact must be supplied together',
            );
        }
        const residualScore =
            data.residualLikelihood !== undefined && data.residualImpact !== undefined
                ? calculateRiskScore(
                    data.residualLikelihood, data.residualImpact, axes.likelihoodLevels, axes.impactLevels,
                )
                : undefined;

        // A newly-supplied owner must be an active member; `undefined` leaves
        // it untouched and ''/null clears it — neither needs the check.
        if (data.ownerUserId) await assertActiveOwner(db, ctx.tenantId, data.ownerUserId);

        const risk = await RiskRepository.update(db, ctx, id, {
            // Epic D.2 — sanitise on update only when the field is
            // actually being written (preserves "don't touch" semantics
            // for undefined; preserves explicit-clear for null).
            // `?? undefined` is correct ONLY for title, which is non-nullable
            // — it turns a nonsensical explicit null into "don't touch".
            // threat/vulnerability carried it too until 2026-08-05, which
            // collapsed null → undefined and made the field unclearable:
            // sanitizeOptional had already produced the right answer and the
            // `??` threw it away, two lines from description/category which
            // preserve the same contract correctly.
            title: sanitizeOptional(data.title) ?? undefined,
            description: sanitizeOptional(data.description),
            category: emptyToNull(sanitizeOptional(data.category)),
            threat: sanitizeOptional(data.threat),
            vulnerability: sanitizeOptional(data.vulnerability),
            impact: data.impact,
            likelihood: data.likelihood,

            treatment: data.treatment as TreatmentDecision | undefined,
            treatmentOwner: emptyToNull(sanitizeOptional(data.treatmentOwner)),
            treatmentNotes: sanitizeOptional(data.treatmentNotes),
            // "Assigned to" — undefined leaves it untouched; '' or null
            // clears (an empty string would be an invalid FK).
            ownerUserId:
                data.ownerUserId === undefined
                    ? undefined
                    : data.ownerUserId || null,
            // Three states (#5212): undefined leaves the date alone, and an
            // explicit null or '' CLEARS it. Collapsing both to undefined
            // made clearing a review date a silent no-op behind a "saved" toast.
            targetDate:
                data.targetDate === undefined ? undefined : data.targetDate ? new Date(data.targetDate) : null,
            nextReviewAt:
                data.nextReviewAt === undefined ? undefined : data.nextReviewAt ? new Date(data.nextReviewAt) : null,
            // P2 — undefined leaves the LINDDUN classification untouched; an
            // array (incl. empty) replaces it with the normalized valid codes.
            linddunCategories:
                data.linddunCategories === undefined
                    ? undefined
                    : normalizeLinddunCodes(data.linddunCategories),
            inherentScore,
            score: inherentScore,
            residualLikelihood: data.residualLikelihood,
            residualImpact: data.residualImpact,
            residualScore,
            residualScoreSetAt: residualScore !== undefined ? new Date() : undefined,

            status: data.status as RiskStatus | undefined,
        });

        if (!risk) throw notFound('Risk not found');

        // RQ2-1 — ledger entries, same transaction as the row write.
        if (inherentScore !== undefined) {
            await recordScoreEvent(db, ctx.tenantId, {
                riskId: id,
                kind: 'INHERENT',
                likelihood: scoredLikelihood as number,
                impact: scoredImpact as number,
                score: inherentScore,
                source: 'USER',
                justification: data.scoreJustification ?? null,
                createdByUserId: ctx.userId,
            });
        }
        if (residualScore !== undefined) {
            await recordScoreEvent(db, ctx.tenantId, {
                riskId: id,
                kind: 'RESIDUAL',
                likelihood: data.residualLikelihood as number,
                impact: data.residualImpact as number,
                score: residualScore,
                source: 'USER',
                justification: data.scoreJustification ?? null,
                createdByUserId: ctx.userId,
            });
        }

        await logEvent(db, ctx, {
            action: 'UPDATE',
            entityType: 'Risk',
            entityId: id,
            details: JSON.stringify(data),
            detailsJson: { category: 'custom', event: 'update' },
        });

        return { risk, previousOwnerId, previousStatus };
    });
    await bumpEntityCacheVersion(ctx, 'risk');

    // Automation, after the commit. The changed fields are the keys the
    // caller supplied; a status change also fires RISK_STATUS_CHANGED.
    const changedFields = Object.keys(data).filter(
        (k) => (data as Record<string, unknown>)[k] !== undefined,
    );
    await emitAutomationEvent(ctx, {
        event: 'RISK_UPDATED',
        entityType: 'Risk',
        entityId: id,
        actorUserId: ctx.userId,
        data: { changedFields },
    });
    if (data.status !== undefined && previousStatus !== null && data.status !== previousStatus) {
        await emitAutomationEvent(ctx, {
            event: 'RISK_STATUS_CHANGED',
            entityType: 'Risk',
            entityId: id,
            actorUserId: ctx.userId,
            data: { fromStatus: previousStatus, toStatus: data.status },
        });
    }

    // In-app RISK_ASSIGNED bell notification for the new owner — only
    // when the assignee actually changed to a real user. Mirrors the
    // control-owner pattern: after-commit, own short transaction,
    // fire-and-forget, day-granular dedupe. See setControlOwner.
    const newOwnerId = updated.ownerUserId ?? null;
    if (newOwnerId && newOwnerId !== previousOwnerId && ctx.tenantSlug) {
        const tenantSlug = ctx.tenantSlug;
        try {
            await runInTenantContext(ctx, (db) =>
                createAssignmentNotification(db, 'RISK_ASSIGNED', {
                    tenantId: ctx.tenantId,
                    assigneeUserId: newOwnerId,
                    entityId: id,
                    entityLabel: updated.title ?? '(untitled)',
                    entityKey: updated.key ?? null,
                    tenantSlug,
                }),
            );
        } catch (err) {
            logger.warn('failed to create risk-assigned notification', {
                component: 'notifications',
                riskId: id,
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }
    return updated;
}

// ── RQ-1 FAIR taxonomy ────────────────────────────────────────────────

/** A PERT triple as accepted on the wire (RQ3-2). */
export interface FairTripleInput {
    min: number;
    mode: number;
    max: number;
}

/** RQ3-2 — the five calibrated ranges; null clears a factor. */
export interface FairDistributionsInput {
    tef?: FairTripleInput | null;
    vulnerability?: FairTripleInput | null;
    plm?: FairTripleInput | null;
    slef?: FairTripleInput | null;
    slm?: FairTripleInput | null;
}

/** The FAIR input fields a client may set (all optional, all nullable). */
export interface RiskFairInput {
    threatEventFrequency?: number | null;
    contactFrequency?: number | null;
    probabilityOfAction?: number | null;
    vulnerabilityProbability?: number | null;
    threatCapability?: number | null;
    controlStrength?: number | null;
    primaryLossMagnitude?: number | null;
    productivityLoss?: number | null;
    responseCost?: number | null;
    replacementCost?: number | null;
    secondaryLossEventFrequency?: number | null;
    secondaryLossMagnitude?: number | null;
    regulatoryFineEstimate?: number | null;
    reputationDamageEstimate?: number | null;
    competitiveAdvantageLoss?: number | null;
    fairConfidence?: FairConfidence | null;
    fairInputsJson?: Record<string, unknown> | null;
    /** RQ3-2 — range-first path. When present (even null), the five
     *  triples become the source of truth: they are persisted to
     *  fairInputsJson and the point columns are DERIVED (PERT mean). */
    distributions?: FairDistributionsInput | null;
}

/**
 * RQ3-2 — canonicalise a wire triple: the three values are a
 * calibration SET; order is presentation. Sorting ascending recovers
 * the only coherent reading (smallest = min, middle = likely,
 * largest = max) and keeps the stored JSON safe for the simulator's
 * triangular inverse-CDF (a mode outside [min, max] would NaN it).
 * The panel's warn-only validator already told the user about the
 * inversion — the write path just refuses to store a poisoned triple.
 */
function normalizeTriple(t: FairTripleInput): FairTripleInput {
    const s = [t.min, t.mode, t.max].sort((a, b) => a - b);
    return { min: s[0], mode: s[1], max: s[2] };
}

/**
 * Recompute the stored FAIR derived columns (LEF, fairAle) from the
 * current inputs. Uses TEF/Vuln directly when set, else derives them
 * from their sub-factors. Clears the derived columns when there isn't
 * enough data — so a half-filled FAIR section never leaves a stale ALE.
 */
async function recomputeFairDerived(
    db: PrismaTx,
    tenantId: string,
    riskId: string,
): Promise<void> {
    const r = await db.risk.findFirst({ where: { id: riskId, tenantId } });
    if (!r) return;
    const tef =
        r.threatEventFrequency ??
        (r.contactFrequency != null && r.probabilityOfAction != null
            ? computeTEF(r.contactFrequency, r.probabilityOfAction)
            : null);
    const vuln =
        r.vulnerabilityProbability ??
        (r.threatCapability != null && r.controlStrength != null
            ? computeVulnerability(r.threatCapability, r.controlStrength)
            : null);

    if (tef == null || vuln == null) {
        // Not enough FAIR data — clear derived so analytics fall back to
        // legacy SLE×ARO via resolveALE.
        if (r.lossEventFrequency != null || r.fairAle != null) {
            await db.risk.update({
                where: { id: riskId },
                data: { lossEventFrequency: null, fairAle: null, fairComputedAt: new Date() },
            });
        }
        return;
    }

    const lef = computeLEF(tef, vuln);
    const plm = computePLM({
        productivityLoss: r.productivityLoss,
        responseCost: r.responseCost,
        replacementCost: r.replacementCost,
        flatEstimate: r.primaryLossMagnitude,
    });
    const fairAle = computeFairALE({
        tef,
        vulnerability: vuln,
        plm,
        slef: r.secondaryLossEventFrequency ?? 0,
        slm: r.secondaryLossMagnitude ?? 0,
    });
    await db.risk.update({
        where: { id: riskId },
        data: { lossEventFrequency: lef, fairAle, fairComputedAt: new Date() },
    });
}

/** Update a risk's FAIR inputs + recompute the derived LEF/ALE. */
export async function updateRiskFair(ctx: RequestContext, id: string, input: RiskFairInput) {
    assertCanUpdateRisk(ctx);
    const result = await runInTenantContext(ctx, async (db) => {
        const existing = await db.risk.findFirst({ where: { id, tenantId: ctx.tenantId }, select: { id: true } });
        if (!existing) throw notFound('Risk not found');
        const { distributions, fairInputsJson, ...points } = input;
        if (distributions !== undefined) {
            // RQ3-2 — range-first path. The triples ARE the inputs;
            // every point column is derived (PERT mean), and the
            // legacy sub-factor columns are cleared so the panel's
            // single-source semantics hold (their information was
            // folded into the seeded ranges client-side).
            const norm = (t: FairTripleInput | null | undefined) => (t ? normalizeTriple(t) : null);
            const tef = norm(distributions?.tef);
            const vuln = norm(distributions?.vulnerability);
            const plm = norm(distributions?.plm);
            const slef = norm(distributions?.slef);
            const slm = norm(distributions?.slm);
            const stored: Record<string, FairTripleInput> = {};
            if (tef) stored.tef = tef;
            if (vuln) stored.vulnerability = vuln;
            if (plm) stored.plm = plm;
            if (slef) stored.slef = slef;
            if (slm) stored.slm = slm;
            const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
            await db.risk.update({
                where: { id },
                data: {
                    fairInputsJson: Object.keys(stored).length > 0
                        ? (stored as unknown as Prisma.InputJsonValue)
                        : Prisma.DbNull,
                    threatEventFrequency: tef ? pertMean(tef) : null,
                    vulnerabilityProbability: vuln ? clamp01(pertMean(vuln)) : null,
                    primaryLossMagnitude: plm ? pertMean(plm) : null,
                    secondaryLossEventFrequency: slef ? clamp01(pertMean(slef)) : null,
                    secondaryLossMagnitude: slm ? pertMean(slm) : null,
                    contactFrequency: null,
                    probabilityOfAction: null,
                    threatCapability: null,
                    controlStrength: null,
                    productivityLoss: null,
                    responseCost: null,
                    replacementCost: null,
                    fairConfidence: input.fairConfidence ?? undefined,
                },
            });
        } else {
            // Legacy point path (API back-compat). A NUMERIC point
            // write makes any stored triples stale — clear them unless
            // the caller is managing fairInputsJson explicitly, so the
            // simulator never prefers ranges the points have moved
            // past. (A confidence-only write touches no estimates and
            // leaves the triples alone.)
            const { fairConfidence: _conf, ...numericPoints } = points;
            const hasPointWrite = Object.values(numericPoints).some((v) => v !== undefined);
            const jsonValue =
                fairInputsJson !== undefined
                    ? fairInputsJson === null
                        ? Prisma.DbNull
                        : (fairInputsJson as Prisma.InputJsonValue)
                    : hasPointWrite
                      ? Prisma.DbNull
                      : undefined;
            await db.risk.update({
                where: { id },
                data: { ...points, fairInputsJson: jsonValue },
            });
        }
        await recomputeFairDerived(db, ctx.tenantId, id);
        await logEvent(db, ctx, {
            action: 'RISK_FAIR_UPDATED',
            entityType: 'Risk',
            entityId: id,
            details: 'Updated FAIR quantification inputs',
            detailsJson: { category: 'status_change', summary: 'FAIR inputs updated' },
        });
        return db.risk.findFirst({ where: { id, tenantId: ctx.tenantId } });
    });
    await bumpEntityCacheVersion(ctx, 'risk');
    return result;
}

/** Bulk soft-delete risks selected in the table action bar. */
export async function bulkDeleteRisk(ctx: RequestContext, riskIds: string[]) {
    assertCanAdmin(ctx);
    assertCanUpdateRisk(ctx);
    const result = await runInTenantContext(ctx, async (db) => {
        const rows = await RiskRepository.listByIds(db, ctx, riskIds);
        if (rows.length === 0) return { deleted: 0 };
        // #5083: a treatment plan holds a risk down at the 90-day purge. One
        // query per blocking edge, not per risk.
        const blocked = await findBlockedParents(db, 'Risk', rows.map((r) => r.id));
        if (blocked.size > 0) {
            throw conflict(bulkSoftDeleteBlockedMessage('risks', blocked));
        }
        await db.risk.deleteMany({ where: { id: { in: rows.map((r) => r.id) }, tenantId: ctx.tenantId } });
        for (const r of rows) {
            await logEvent(db, ctx, {
                action: 'SOFT_DELETE',
                entityType: 'Risk',
                entityId: r.id,
                details: 'Risk soft-deleted (bulk)',
                detailsJson: { category: 'entity_lifecycle', entityName: 'Risk', operation: 'deleted', summary: 'Risk soft-deleted' },
            });
        }
        return { deleted: rows.length };
    });
    // As deleteRisk does (#5318): without it the list re-fetch is served from
    // the 60 s list cache and the deleted risks still appear.
    if (result.deleted > 0) await bumpEntityCacheVersion(ctx, 'risk');
    return result;
}

export async function deleteRisk(ctx: RequestContext, id: string) {
    assertCanAdmin(ctx);
    assertCanUpdateRisk(ctx);

    const result = await runInTenantContext(ctx, async (db) => {
        // #5083: refused BEFORE the soft delete, so the row never reaches the
        // purge in a state that would abort it.
        const blockers = await findSoftDeleteBlockers(db, 'Risk', id);
        if (blockers.length > 0) {
            throw conflict(softDeleteBlockedMessage('risk', blockers));
        }
        const deleted = await RiskRepository.delete(db, ctx, id);
        if (!deleted) throw notFound('Risk not found');

        await logEvent(db, ctx, {
            action: 'SOFT_DELETE',
            entityType: 'Risk',
            entityId: id,
            details: 'Risk soft-deleted',
            detailsJson: { category: 'entity_lifecycle', entityName: 'Risk', operation: 'deleted', summary: 'SOFT_DELETE' },
        });

        return { success: true };
    });
    await bumpEntityCacheVersion(ctx, 'risk');
    return result;
}

// ─── Restore / Purge / Include Deleted ───

import { restoreEntity, purgeEntity } from './soft-delete-operations';

export async function restoreRisk(ctx: RequestContext, id: string) {
    assertCanUpdateRisk(ctx);
    const result = await restoreEntity(ctx, 'Risk', id);
    await bumpEntityCacheVersion(ctx, 'risk');
    return result;
}

export async function purgeRisk(ctx: RequestContext, id: string) {
    assertCanUpdateRisk(ctx);
    const result = await purgeEntity(ctx, 'Risk', id);
    await bumpEntityCacheVersion(ctx, 'risk');
    return result;
}

// Safety cap on the recycle-bin view's tenant-wide scan. Same value and same
// reasoning as `FULL_SCAN_CAP` in control/queries.ts: the view intentionally
// reads the whole tenant so it cannot paginate, and the cap is a latency /
// memory guard against a pathological tenant rather than a page size.
const FULL_SCAN_CAP = 5000;

/**
 * The deleted-risks read (`GET /risks?includeDeleted=true`): ONLY soft-deleted
 * risks, under the same filters and search as `listRisks`, in the same row
 * shape (the list's select, linked-task counts and owner) plus who deleted
 * each and when.
 *
 * It used to be `withDeleted({ where: { tenantId } })` here: `withDeleted`
 * only lifts the soft-delete read filter, so it returned every risk, live and
 * deleted alike; no filter reached it; and with no `select` it returned full
 * rows, decrypting `treatmentNotes` on every one. The Controls twin was fixed
 * the same way (#4275).
 */
export async function listRisksWithDeleted(ctx: RequestContext, filters: RiskFilters = {}) {
    assertCanAdmin(ctx);
    assertCanReadRisk(ctx);
    const { rows, counts } = await runInTenantContext(ctx, async (db) => {
        // Still a whole-tenant scan when unfiltered, so still capped.
        const rows = await RiskRepository.listDeleted(db, ctx, filters, { take: FULL_SCAN_CAP });
        const counts = await TaskRepository.countLinkedToEntities(
            db,
            ctx,
            'RISK' as TaskLinkEntityType,
            rows.map((r: { id: string }) => r.id),
        );
        return { rows, counts };
    });
    const withCounts = rows.map((r) => ({
        ...r,
        taskTotal: counts.get(r.id)?.total ?? 0,
        taskDone: counts.get(r.id)?.done ?? 0,
    }));
    return attachOwnerUsers(ctx, withCounts);
}

export async function linkControlToRisk(ctx: RequestContext, riskId: string, controlId: string) {
    // The mapping is `controls.edit`'s, as its route and its twin on the
    // control side ask; the risk it names has to be one the caller may see.
    assertCanUpdateControl(ctx);
    assertCanReadRisk(ctx);

    const linked = await runInTenantContext(ctx, async (db) => {
        const rc = await RiskRepository.linkControl(db, ctx, riskId, controlId);
        if (!rc) throw notFound('Risk not found');

        await logEvent(db, ctx, {
            action: 'CREATE',
            entityType: 'RiskControl',
            entityId: rc.id,
            details: `Mapped control ${controlId} to risk ${riskId}`,
            detailsJson: { category: 'custom', event: 'create' },
        });

        return rc;
    });
    // Linking affects both risk list (controls[] count) and control list
    // (risks[] count). Bump both.
    await bumpEntityCacheVersion(ctx, 'risk');
    await bumpEntityCacheVersion(ctx, 'control');
    await emitAutomationEvent(ctx, {
        event: 'RISK_CONTROLS_MAPPED',
        entityType: 'Risk',
        entityId: riskId,
        actorUserId: ctx.userId,
        stableKey: `${riskId}:${controlId}:LINKED`,
        data: { controlId, action: 'LINKED' },
    });
    return linked;
}

// ─── Attached Evidence ───
//
// Evidence attached directly to a risk via `Evidence.riskId` — same
// pattern as Control/Task. The risk Evidence tab renders this through
// the shared <EvidenceSubTable> ({ links, evidence } shape; `links`
// always empty). Distinct from the read-only INHERITED evidence
// (aggregated from the risk's mapped controls), which the tab shows in
// its own section.

/** Risk attached-evidence payload — `{ links, evidence }` for the shared sub-table. */
export async function getRiskEvidenceTab(ctx: RequestContext, riskId: string) {
    assertCanReadRisk(ctx);
    assertCanReadEvidence(ctx);
    return runInTenantContext(ctx, async (db) => {
        const risk = await db.risk.findFirst({
            where: { id: riskId, tenantId: ctx.tenantId },
            select: { id: true },
        });
        if (!risk) throw notFound('Risk not found');
        // Read through the join so one artifact can be attached to many
        // risks. `Evidence.riskId` survives as "uploaded from" provenance
        // (the detail sheet's back-reference) but is no longer the
        // association — it could only ever hold one risk, which is what
        // forced a re-upload to attach the same document twice.
        const links = await db.evidenceRiskLink.findMany({
            where: { riskId, tenantId: ctx.tenantId, evidence: { deletedAt: null } },
            orderBy: { createdAt: 'desc' },
            include: { evidence: true },
            take: 500,
        });
        return { links: [], evidence: links.map((l) => l.evidence) };
    });
}

/** Attach a URL as evidence on a risk (file uploads go through /evidence/uploads with a riskId). */
export async function linkRiskEvidence(
    ctx: RequestContext,
    riskId: string,
    data: { url: string; note?: string | null },
) {
    assertCanUpdateRisk(ctx);
    // The URL becomes the row's `content` and, with no note, its title. It is
    // percent-encoded rather than run through `sanitizePlainText`, which would
    // decode `&region=` into `®ion=` (see `sanitizeUrlText`). A note that is
    // blank once its markup is gone falls back to the URL, like no note.
    const url = sanitizeUrlText(data.url);
    const note = data.note ? sanitizePlainText(data.note) : null;
    const result = await runInTenantContext(ctx, async (db) => {
        const risk = await db.risk.findFirst({
            where: { id: riskId, tenantId: ctx.tenantId },
            select: { id: true },
        });
        if (!risk) throw notFound('Risk not found');
        const evidence = await db.evidence.create({
            data: {
                tenantId: ctx.tenantId,
                // Kept as the "uploaded from" provenance stamp.
                riskId,
                type: 'LINK',
                title: note?.trim() ? note : url,
                content: url,
                status: 'DRAFT',
                ownerUserId: ctx.userId,
            },
        });
        // The association itself lives in the join.
        await db.evidenceRiskLink.create({
            data: {
                tenantId: ctx.tenantId,
                evidenceId: evidence.id,
                riskId,
                createdByUserId: ctx.userId,
            },
        });
        await logEvent(db, ctx, {
            action: 'RISK_EVIDENCE_LINKED',
            entityType: 'Risk',
            entityId: riskId,
            details: `Evidence linked: ${url}`,
            detailsJson: { category: 'relationship', operation: 'linked', sourceEntity: 'Risk', sourceId: riskId, targetEntity: 'Evidence', targetId: evidence.id, relation: 'LINK' },
        });
        return evidence;
    });
    await bumpEntityCacheVersion(ctx, 'evidence');
    return result;
}

/** Detach evidence from a risk — clears `Evidence.riskId`; the evidence survives in the library. */
export async function unlinkRiskEvidence(
    ctx: RequestContext,
    riskId: string,
    evidenceId: string,
) {
    assertCanUpdateRisk(ctx);
    const outcome = await runInTenantContext(ctx, async (db) => {
        const link = await db.evidenceRiskLink.findFirst({
            where: { evidenceId, riskId, tenantId: ctx.tenantId },
            select: { id: true },
        });
        if (!link) throw notFound('Risk evidence not found');
        // Detach = drop the join row. The evidence survives in the library
        // and stays attached to any OTHER risks it is linked to — the
        // point of the join.
        await db.evidenceRiskLink.delete({ where: { id: link.id } });
        // Clear the provenance stamp too when it pointed at this risk, so
        // the row doesn't claim it came from somewhere it is no longer
        // attached to.
        await db.evidence.updateMany({
            where: { id: evidenceId, tenantId: ctx.tenantId, riskId },
            data: { riskId: null },
        });
        await logEvent(db, ctx, {
            action: 'RISK_EVIDENCE_UNLINKED',
            entityType: 'Risk',
            entityId: riskId,
            details: `Evidence unlinked: ${evidenceId}`,
            detailsJson: { category: 'relationship', operation: 'unlinked', sourceEntity: 'Risk', sourceId: riskId, targetEntity: 'Evidence', targetId: evidenceId },
        });
        return { success: true };
    });
    await bumpEntityCacheVersion(ctx, 'evidence');
    return outcome;
}

// ─── Bulk import (CSV → one request) ───

export interface RiskImportRow {
    title: string;
    description?: string | null;
    category?: string | null;
    likelihood?: number;
    impact?: number;
    owner?: string | null;
    ownerUserId?: string | null;
}

export interface RiskImportResult {
    created: number;
    skipped: number;
    createdIds: string[];
    errors: { row: number; title: string; message: string }[];
}

/**
 * Bulk-create risks from a parsed CSV in ONE request (replacing the old
 * per-row POST loop). Mirrors `bulkImportAssets`:
 *
 *   • **Dedupe by title.** A row whose (case-insensitive) title already exists
 *     in the tenant — or repeats earlier in the same batch — is skipped, so
 *     re-importing the same CSV is idempotent.
 *   • **Owner resolution.** A free-text `owner` cell is resolved to a real
 *     `ownerUserId` against the tenant roster (member name OR email,
 *     case-insensitive); on a match the assignee is set and the free-text is
 *     dropped, otherwise it falls back to the legacy `treatmentOwner` string.
 *
 * Each row is created through `createRisk` (derive-on-write score, per-risk
 * CREATE audit entry). Per-row errors are isolated — one bad row never rolls
 * back the good ones.
 */
export async function bulkImportRisks(
    ctx: RequestContext,
    rows: RiskImportRow[],
): Promise<RiskImportResult> {
    assertCanCreateRisk(ctx);

    // One up-front read pass: existing titles (dedupe) + member roster (owner).
    const { existingTitles, ownerByKey } = await runInTenantContext(ctx, async (db) => {
        const existing = await db.risk.findMany({ // guardrail-allow: unbounded — dedupe needs the full tenant title set; selects `title` only (tiny rows).
            where: { tenantId: ctx.tenantId },
            select: { title: true },
        });
        const members = await db.tenantMembership.findMany({
            where: { tenantId: ctx.tenantId, status: 'ACTIVE' },
            select: { userId: true, user: { select: { name: true, email: true } } },
        });
        const ownerByKey = new Map<string, string>();
        for (const m of members) {
            const name = m.user?.name?.trim().toLowerCase();
            const email = m.user?.email?.trim().toLowerCase();
            if (name) ownerByKey.set(name, m.userId);
            if (email) ownerByKey.set(email, m.userId);
        }
        return { existingTitles: existing.map((r: { title: string }) => r.title), ownerByKey };
    });

    const seen = new Set(existingTitles.map((n) => n.trim().toLowerCase()));
    const result: RiskImportResult = { created: 0, skipped: 0, createdIds: [], errors: [] };

    let i = 0;
    for (const row of rows) {
        i += 1;
        const titleLc = row.title?.trim().toLowerCase() ?? '';
        if (!titleLc) {
            result.errors.push({ row: i, title: row.title ?? '', message: 'Title is required' });
            continue;
        }
        if (seen.has(titleLc)) {
            result.skipped += 1;
            continue;
        }
        seen.add(titleLc);

        // Resolve free-text owner → member; keep the free-text as a legacy
        // treatmentOwner fallback when it matches no one.
        let ownerUserId = row.ownerUserId ?? null;
        let treatmentOwner: string | null = null;
        if (row.owner) {
            const match = !ownerUserId ? ownerByKey.get(row.owner.trim().toLowerCase()) : undefined;
            if (match) ownerUserId = match;
            else treatmentOwner = row.owner;
        }

        try {
            const risk = await createRisk(ctx, {
                title: row.title,
                description: row.description ?? undefined,
                category: row.category ?? undefined,
                likelihood: row.likelihood,
                impact: row.impact,
                ownerUserId,
                treatmentOwner,
            });
            result.created += 1;
            result.createdIds.push(risk.id);
        } catch (e) {
            result.errors.push({ row: i, title: row.title, message: e instanceof Error ? e.message : String(e) });
        }
    }

    return result;
}

// ─── Bulk actions (canonical BulkActionBar rollout) ───

export async function bulkSetRiskStatus(
    ctx: RequestContext,
    riskIds: string[],
    status: 'OPEN' | 'MITIGATING' | 'MITIGATED' | 'ACCEPTED' | 'CLOSED',
) {
    assertCanUpdateRisk(ctx);
    const moved = await runInTenantContext(ctx, async (db) => {
        const rows = await RiskRepository.listByIds(db, ctx, riskIds);
        if (rows.length === 0) return [];
        await RiskRepository.bulkUpdate(db, ctx, riskIds, { status });
        for (const r of rows) {
            await logEvent(db, ctx, {
                action: 'UPDATE',
                entityType: 'Risk',
                entityId: r.id,
                details: `Risk status set to ${status}`,
                detailsJson: {
                    category: 'status_change',
                    entityName: 'Risk',
                    fromStatus: r.status,
                    toStatus: status,
                },
            });
        }
        return rows.map((r) => ({ id: r.id, fromStatus: r.status as string }));
    });
    await bumpEntityCacheVersion(ctx, 'risk');
    for (const r of moved) {
        if (r.fromStatus === status) continue;
        await emitAutomationEvent(ctx, {
            event: 'RISK_STATUS_CHANGED',
            entityType: 'Risk',
            entityId: r.id,
            actorUserId: ctx.userId,
            data: { fromStatus: r.fromStatus, toStatus: status },
        });
    }
    return { updated: moved.length };
}

export async function bulkAssignRisk(
    ctx: RequestContext,
    riskIds: string[],
    ownerUserId: string | null,
) {
    assertCanUpdateRisk(ctx);
    const updated = await runInTenantContext(ctx, async (db) => {
        // Same membership rule as the single-write paths — a bulk assign
        // must not be a back door to stamping a foreign user id on N risks.
        if (ownerUserId) await assertActiveOwner(db, ctx.tenantId, ownerUserId);
        const rows = await RiskRepository.listByIds(db, ctx, riskIds);
        if (rows.length === 0) return 0;
        await RiskRepository.bulkUpdate(db, ctx, riskIds, {
            ownerUserId: ownerUserId || null,
        });
        for (const r of rows) {
            await logEvent(db, ctx, {
                action: 'UPDATE',
                entityType: 'Risk',
                entityId: r.id,
                details: ownerUserId ? `Risk owner reassigned` : `Risk owner cleared`,
                detailsJson: {
                    category: 'entity_lifecycle',
                    entityName: 'Risk',
                    operation: 'updated',
                    changedFields: ['ownerUserId'],
                    after: { ownerUserId: ownerUserId || null },
                    summary: ownerUserId ? `owner reassigned (bulk)` : `owner cleared (bulk)`,
                },
            });
        }
        return rows.length;
    });
    await bumpEntityCacheVersion(ctx, 'risk');
    return { updated };
}

