/**
 * Reads behind the evidence-gap projection (`services/evidence-gap-projection.ts`).
 *
 * Every read here is BOUNDED and ORDERED: the caller passes `limit` (its cap
 * plus one, so a cut is a fact it holds) and every query sorts by `id`, so a
 * cut keeps the same rows on every run, and two reads of one table cannot
 * disagree about which rows exist — the kind of difference a projection must
 * not report as a change. (An earlier note here said the 2,000-edge mapping
 * read in `services/inherited-requirement-coverage.ts` keeps an arbitrary
 * subset. It did not: Prisma 7 sends `ORDER BY "id" ASC` for a `take` with no
 * order, so that cut kept the lowest ids and was reported as `truncated`; the
 * order is now written in its source too. See docs/reasoning/REVIEW.md,
 * "Correction".)
 *
 * Tenant tables (Evidence, EvidenceControlLink, ControlRequirementLink) are
 * filtered by `ctx.tenantId` and read inside the caller's tenant transaction.
 * The framework catalogue, requirement rows and cross-framework mappings are
 * GLOBAL tables, read exactly as the inherited-coverage loader reads them.
 *
 * Read-only. Nothing here writes, and nothing here changes how any coverage
 * surface reads.
 */
import type { PrismaTx } from '@/lib/db-context';
import { coverageQualifyingEvidenceWhere } from '@/lib/compliance/coverage-evidence';
import { traceRepository } from '@/lib/observability/repository-tracing';
import type { RequestContext } from '../types';

export interface QualifyingEvidenceRow {
    readonly id: string;
    readonly status: string;
    readonly isArchived: boolean;
    readonly deletedAt: Date | null;
    readonly expiredAt: Date | null;
    readonly retentionUntil: Date | null;
}

export interface EvidenceControlEdgeRow {
    readonly id: string;
    readonly evidenceId: string;
    readonly controlId: string;
    readonly control: { readonly code: string | null; readonly name: string };
}

export interface ControlRequirementEdgeRow {
    readonly id: string;
    readonly controlId: string;
    readonly requirementId: string;
    readonly requirement: {
        readonly code: string;
        readonly frameworkId: string;
    };
}

export interface CatalogueRow {
    readonly id: string;
    readonly key: string;
    readonly name: string;
    readonly sourceUrn: string | null;
}

export interface RequirementRow {
    readonly id: string;
    readonly code: string;
    readonly frameworkId: string;
}

export interface MappingEdgeRow {
    readonly id: string;
    readonly sourceRequirementId: string;
    readonly targetRequirementId: string;
    readonly strength: string;
    readonly targetRequirement: { readonly code: string; readonly frameworkId: string };
}

export class EvidenceGapRepository {
    /**
     * Evidence that counts toward coverage at `now` — the ONE predicate
     * (`coverageQualifyingEvidenceWhere`), never a copy of it.
     */
    static async listQualifyingEvidence(
        db: PrismaTx,
        ctx: RequestContext,
        now: Date,
        limit: number,
    ): Promise<QualifyingEvidenceRow[]> {
        return traceRepository('evidenceGap.listQualifyingEvidence', ctx, async () =>
            db.evidence.findMany({
                where: { tenantId: ctx.tenantId, ...coverageQualifyingEvidenceWhere(now) },
                select: {
                    id: true,
                    status: true,
                    isArchived: true,
                    deletedAt: true,
                    expiredAt: true,
                    retentionUntil: true,
                },
                orderBy: { id: 'asc' },
                take: limit,
            }),
        );
    }

    /**
     * Evidence → control links for the given evidence, to controls that are
     * not soft-deleted (the readiness report's `control: { deletedAt: null }`).
     */
    static async listControlEdges(
        db: PrismaTx,
        ctx: RequestContext,
        evidenceIds: readonly string[],
        limit: number,
    ): Promise<EvidenceControlEdgeRow[]> {
        if (evidenceIds.length === 0) return [];
        return traceRepository('evidenceGap.listControlEdges', ctx, async () =>
            db.evidenceControlLink.findMany({
                where: {
                    tenantId: ctx.tenantId,
                    evidenceId: { in: [...evidenceIds] },
                    control: { deletedAt: null },
                },
                select: {
                    id: true,
                    evidenceId: true,
                    controlId: true,
                    control: { select: { code: true, name: true } },
                },
                orderBy: { id: 'asc' },
                take: limit,
            }),
        );
    }

    /** Control → requirement links for the given controls, to live requirements. */
    static async listRequirementEdges(
        db: PrismaTx,
        ctx: RequestContext,
        controlIds: readonly string[],
        limit: number,
    ): Promise<ControlRequirementEdgeRow[]> {
        if (controlIds.length === 0) return [];
        return traceRepository('evidenceGap.listRequirementEdges', ctx, async () =>
            db.controlRequirementLink.findMany({
                where: {
                    tenantId: ctx.tenantId,
                    controlId: { in: [...controlIds] },
                    requirement: { deprecatedAt: null },
                },
                select: {
                    id: true,
                    controlId: true,
                    requirementId: true,
                    requirement: { select: { code: true, frameworkId: true } },
                },
                orderBy: { id: 'asc' },
                take: limit,
            }),
        );
    }

    /** The GLOBAL framework catalogue, ordered so a cut is reproducible. */
    static async listCatalogue(db: PrismaTx, ctx: RequestContext, limit: number): Promise<CatalogueRow[]> {
        return traceRepository('evidenceGap.listCatalogue', ctx, async () =>
            db.framework.findMany({
                select: { id: true, key: true, name: true, sourceUrn: true },
                orderBy: { id: 'asc' },
                take: limit,
            }),
        );
    }

    /** Live requirement rows with any of the given codes in any of the given frameworks (GLOBAL). */
    static async listRequirementsByCodes(
        db: PrismaTx,
        ctx: RequestContext,
        frameworkIds: readonly string[],
        codes: readonly string[],
        limit: number,
    ): Promise<RequirementRow[]> {
        if (frameworkIds.length === 0 || codes.length === 0) return [];
        return traceRepository('evidenceGap.listRequirementsByCodes', ctx, async () =>
            db.frameworkRequirement.findMany({
                where: { frameworkId: { in: [...frameworkIds] }, code: { in: [...codes] }, deprecatedAt: null },
                select: { id: true, code: true, frameworkId: true },
                orderBy: { id: 'asc' },
                take: limit,
            }),
        );
    }

    /**
     * Cross-framework mappings LEAVING the given source requirements, live at
     * `now` under the same temporal window the inherited-coverage loader uses,
     * to live target requirements (GLOBAL).
     */
    static async listMappingsFromSources(
        db: PrismaTx,
        ctx: RequestContext,
        sourceRequirementIds: readonly string[],
        now: Date,
        limit: number,
    ): Promise<MappingEdgeRow[]> {
        if (sourceRequirementIds.length === 0) return [];
        return traceRepository('evidenceGap.listMappingsFromSources', ctx, async () => {
            const rows = await db.requirementMapping.findMany({
                where: {
                    sourceRequirementId: { in: [...sourceRequirementIds] },
                    OR: [{ validTo: null }, { validTo: { gt: now } }],
                    targetRequirement: { deprecatedAt: null },
                },
                select: {
                    id: true,
                    sourceRequirementId: true,
                    targetRequirementId: true,
                    strength: true,
                    targetRequirement: { select: { code: true, frameworkId: true } },
                },
                orderBy: { id: 'asc' },
                take: limit,
            });
            return rows.map((r) => ({ ...r, strength: String(r.strength) }));
        });
    }

    // ─── Reads for the framework evidence-gap panel (F2, 2026-12-18) ───
    //
    // The panel narrows the tenant-wide projection to ONE framework family and
    // names what it shows. These reads add names and one population check;
    // none of them changes what the projection decides.

    /**
     * Whether any live control linked to a requirement of the given frameworks
     * holds at least one coverage-qualifying evidence item at `now` — the
     * panel's population. Without one, "no evidence gap" on this framework
     * would be a claim about nothing, so the panel says NOT ASSESSED instead.
     */
    static async hasCurrentEvidenceOnFrameworks(
        db: PrismaTx,
        ctx: RequestContext,
        frameworkIds: readonly string[],
        now: Date,
    ): Promise<boolean> {
        if (frameworkIds.length === 0) return false;
        return traceRepository('evidenceGap.hasCurrentEvidenceOnFrameworks', ctx, async () => {
            const row = await db.controlRequirementLink.findFirst({
                where: {
                    tenantId: ctx.tenantId,
                    requirement: { frameworkId: { in: [...frameworkIds] }, deprecatedAt: null },
                    control: {
                        deletedAt: null,
                        evidenceControlLinks: {
                            some: { evidence: coverageQualifyingEvidenceWhere(now) },
                        },
                    },
                },
                select: { id: true },
                orderBy: { id: 'asc' },
            });
            return row !== null;
        });
    }

    /** Titles and sections of the given requirement rows (GLOBAL), bounded by the ids given. */
    static async listRequirementNames(
        db: PrismaTx,
        ctx: RequestContext,
        requirementIds: readonly string[],
    ): Promise<Array<{ id: string; title: string; section: string | null }>> {
        if (requirementIds.length === 0) return [];
        return traceRepository('evidenceGap.listRequirementNames', ctx, async () =>
            db.frameworkRequirement.findMany({
                where: { id: { in: [...requirementIds] } },
                select: { id: true, title: true, section: true },
                orderBy: { id: 'asc' },
                take: requirementIds.length,
            }),
        );
    }

    /** Titles of the given evidence items, in this tenant, bounded by the ids given. */
    static async listEvidenceTitles(
        db: PrismaTx,
        ctx: RequestContext,
        evidenceIds: readonly string[],
    ): Promise<Array<{ id: string; title: string }>> {
        if (evidenceIds.length === 0) return [];
        return traceRepository('evidenceGap.listEvidenceTitles', ctx, async () =>
            db.evidence.findMany({
                where: { tenantId: ctx.tenantId, id: { in: [...evidenceIds] } },
                select: { id: true, title: true },
                orderBy: { id: 'asc' },
                take: evidenceIds.length,
            }),
        );
    }
}
