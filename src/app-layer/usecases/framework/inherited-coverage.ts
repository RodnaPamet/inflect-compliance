/**
 * Coverage a framework inherits from the tenant's OTHER frameworks.
 *
 * `computeCoverage` (coverage.ts) answers "which requirements have a control
 * linked to them". This answers the question beside it: for each requirement,
 * do the tenant's controls on another framework reach it through a curated
 * cross-framework mapping? It is how an ISO 42001 holder opening AIUC-1 sees
 * which requirements their existing controls already bear on, instead of fifty
 * blanks.
 *
 * INHERITED COVERAGE IS NEVER COVERAGE. A requirement reached only through a
 * mapping is at best `PARTIALLY_COVERED`, even over an EQUAL or SUPERSET edge,
 * for the reason `services/agent-risk-coverage.ts` gives for the same cap: a
 * mapping is Inflect's judgement that two obligations overlap, not the tenant
 * asserting that a control governs this one. Nothing here feeds
 * `coveragePercent`, and a requirement with a control of its own reads
 * `DIRECT` whatever else reaches it.
 *
 * WHY NOT `performGapAnalysis`. That usecase compares two framework CATALOGUES —
 * how much of B is mapped from A — with no tenant in it, so it cannot say what
 * THIS tenant's controls give them. This report is tenant-scoped and goes
 * through the same loader as per-agent risk coverage
 * (`services/inherited-requirement-coverage.ts`), so the two surfaces cannot
 * disagree about which controls reach a requirement.
 *
 * NIS2'S MAPPINGS COUNT HERE (owner decision, 1 January 2027). They are written
 * against the library's twelve rows, and a workspace's controls sit on the
 * directive's articles; `services/paired-requirement-reach.ts` joins the two for
 * what a mapping reaches. Never for `DIRECT`: that stays what `computeCoverage`
 * counts, so a control on a library row is no article's own, and no percentage,
 * Statement of Applicability or readiness figure moves.
 *
 * Read-only. No audit event: it reads links other seams wrote.
 */
import { runInTenantContext } from '@/lib/db-context';
import { logger } from '@/lib/observability/logger';
import { notFound } from '@/lib/errors/types';
import { assertCanViewFrameworks } from '../../policies/framework.policies';
import { MAPPING_STRENGTH_RANK } from '../../domain/requirement-mapping.types';
import {
    determineGapStatus,
    strengthToConfidence,
} from '../../services/cross-framework-traceability';
import { resolveFamilyRequirementAliases } from '../../services/framework-representation-aliases';
import { frameworkFamilyId } from '../../domain/framework-representation';
import {
    loadControlsByRequirement,
    loadFrameworkCatalogue,
    loadInheritedCoverage,
    type InheritedCoverage,
} from '../../services/inherited-requirement-coverage';
import { resolvePairedLibraryRows } from '../../services/paired-library-rows';
import {
    INHERITED_REACH_CANDIDATE_CAP,
    INHERITED_REQUIREMENT_CAP,
    inheritedReachCutsOf,
    type InheritedReachCut,
    type InheritedReportCut,
} from '@/lib/inherited-reach-bounds';
import type { RequestContext } from '../../types';

/** Bound on one framework's requirement rows; the largest shipped is in the hundreds. */
const REQUIREMENT_CAP = INHERITED_REQUIREMENT_CAP;

export type InheritedRequirementStatus =
    /** The tenant holds a control linked to this requirement itself. */
    | 'DIRECT'
    /** No control of its own; reached by an INTERSECT-or-stronger route the tenant holds. */
    | 'PARTIALLY_COVERED'
    /** No control of its own; reached only by RELATED routes the tenant holds. */
    | 'REVIEW_NEEDED'
    /** No control of its own and no route the tenant holds. */
    | 'NOT_COVERED';

export interface InheritedRequirementEntry {
    readonly code: string;
    readonly title: string;
    readonly section: string | null;
    readonly status: InheritedRequirementStatus;
    /** Routes the tenant holds at least one control on, strongest first. */
    readonly routes: readonly InheritedCoverage[];
}

export interface InheritedCoverageReport {
    readonly framework: { readonly key: string; readonly name: string };
    /** Every non-deprecated requirement of the framework. */
    readonly total: number;
    readonly summary: {
        readonly direct: number;
        readonly partiallyCovered: number;
        readonly reviewNeeded: number;
        readonly notCovered: number;
    };
    /** The frameworks the tenant's controls reach this one from, and how many requirements each reaches. */
    readonly sourceFrameworks: readonly {
        readonly key: string;
        readonly name: string;
        readonly requirements: number;
    }[];
    /** Every requirement at least one held route reaches, in framework order. */
    readonly requirements: readonly InheritedRequirementEntry[];
    /**
     * TRUE when a read hit its cap, so the report is built from a subset. A
     * capped read cannot tell "N" from "the first N of more", so the report
     * says which it was. What that does to a count depends on the read: a cut
     * REQUIREMENTS read makes every count a lower bound, but an unread mapping
     * edge moves a requirement OUT of `notCovered` (and from `reviewNeeded` to
     * `partiallyCovered`), so under MAPPING_EDGES those two can be too high.
     */
    readonly truncated: boolean;
    /**
     * Which read was cut, when `truncated`: a requirement read (the framework's
     * own, or the library rows they stand under), the mapping-edge read, or both. Empty exactly when nothing was.
     */
    readonly truncatedBy: readonly InheritedReportCut[];
}

const byStrengthThenSource = (a: InheritedCoverage, b: InheritedCoverage) =>
    MAPPING_STRENGTH_RANK[b.strength] - MAPPING_STRENGTH_RANK[a.strength] ||
    a.frameworkKey.localeCompare(b.frameworkKey) ||
    a.requirementCode.localeCompare(b.requirementCode);

/**
 * The status of one requirement, from whether it has a control of its own and
 * the routes the tenant holds (already sorted strongest first).
 */
function classifyRequirement(
    hasDirectControl: boolean,
    heldRoutes: readonly InheritedCoverage[],
): InheritedRequirementStatus {
    if (hasDirectControl) return 'DIRECT';
    if (heldRoutes.length === 0) return 'NOT_COVERED';
    const status = determineGapStatus(strengthToConfidence(heldRoutes[0].strength));
    // The cap — see the module header. COVERED never comes from a mapping.
    if (status === 'COVERED' || status === 'PARTIALLY_COVERED') return 'PARTIALLY_COVERED';
    if (status === 'REVIEW_NEEDED') return 'REVIEW_NEEDED';
    return 'NOT_COVERED';
}

export async function computeInheritedCoverage(
    ctx: RequestContext,
    frameworkKey: string,
    opts: { now?: Date; /** A smaller limit, for tests. */ requirementCap?: number } = {},
): Promise<InheritedCoverageReport> {
    const now = opts.now ?? new Date();
    const cap = opts.requirementCap ?? REQUIREMENT_CAP;
    assertCanViewFrameworks(ctx);

    return runInTenantContext(ctx, async (db) => {
        const fw = await db.framework.findFirst({
            where: { key: frameworkKey },
            select: { id: true, key: true, name: true, sourceUrn: true },
        });
        if (!fw) throw notFound('Framework not found');

        const read = await db.frameworkRequirement.findMany({
            where: { frameworkId: fw.id, deprecatedAt: null },
            select: { id: true, code: true, title: true, section: true, category: true },
            orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
            take: cap + 1,
        });
        const requirements = read.slice(0, cap);

        // Every row, in either representation of this framework, that means
        // each requirement: the mapping edges land on library rows, a tenant
        // may be looking at the seeded one, and its own control links may sit
        // on either.
        const aliases = await resolveFamilyRequirementAliases(db, fw, requirements);
        const idsByOwnRequirement = new Map<string, string[]>();
        for (const [anyId, ownId] of aliases.toOwnRequirementId) {
            const bucket = idsByOwnRequirement.get(ownId);
            if (bucket) bucket.push(anyId);
            else idsByOwnRequirement.set(ownId, [anyId]);
        }

        // And every library row a requirement stands under, for what a mapping
        // reaches alone: never in `aliases`, which decides what is its own.
        const paired = await resolvePairedLibraryRows(db, fw, requirements, cap);
        const underRows = new Map<string, { id: string; part: boolean }[]>();
        for (const [id, { under }] of paired.rows) {
            for (const { requirementId, part } of under) {
                underRows.set(requirementId, [...(underRows.get(requirementId) ?? []), { id, part }]);
            }
        }
        const requirementsTruncated = read.length > cap || paired.truncated;

        const catalogue = await loadFrameworkCatalogue(db);
        const [directControls, inherited] = await Promise.all([
            loadControlsByRequirement(db, ctx, aliases.lookupIds),
            loadInheritedCoverage(
                db,
                ctx,
                catalogue,
                requirements.map((r) => ({
                    key: r.id,
                    requirementIds: idsByOwnRequirement.get(r.id) ?? [r.id],
                    underRows: underRows.get(r.id),
                })),
                now,
            ),
        ]);

        const summary = { direct: 0, partiallyCovered: 0, reviewNeeded: 0, notCovered: 0 };
        const reachedBySource = new Map<string, { key: string; name: string; codes: Set<string> }>();
        const entries: InheritedRequirementEntry[] = [];

        for (const requirement of requirements) {
            const rowIds = idsByOwnRequirement.get(requirement.id) ?? [requirement.id];
            const hasDirectControl = rowIds.some((id) => (directControls.get(id)?.length ?? 0) > 0);
            // Only routes the tenant holds a control on: a mapping nobody has
            // implemented the other end of reaches nothing.
            const heldRoutes = (inherited.routes.get(requirement.id) ?? [])
                .filter((route) => route.controls.length > 0)
                .sort(byStrengthThenSource);

            const status = classifyRequirement(hasDirectControl, heldRoutes);
            if (status === 'DIRECT') summary.direct++;
            else if (status === 'PARTIALLY_COVERED') summary.partiallyCovered++;
            else if (status === 'REVIEW_NEEDED') summary.reviewNeeded++;
            else summary.notCovered++;

            if (heldRoutes.length === 0) continue;
            for (const route of heldRoutes) {
                const source = reachedBySource.get(route.frameworkKey) ?? {
                    key: route.frameworkKey,
                    name: route.frameworkName,
                    codes: new Set<string>(),
                };
                source.codes.add(requirement.code);
                reachedBySource.set(route.frameworkKey, source);
            }
            entries.push({
                code: requirement.code,
                title: requirement.title,
                section: requirement.section || requirement.category || null,
                status,
                routes: heldRoutes,
            });
        }

        return {
            framework: { key: fw.key, name: fw.name },
            total: requirements.length,
            summary,
            sourceFrameworks: [...reachedBySource.values()]
                .map((s) => ({ key: s.key, name: s.name, requirements: s.codes.size }))
                .sort((a, b) => b.requirements - a.requirements || a.key.localeCompare(b.key)),
            requirements: entries,
            truncated: requirementsTruncated || inherited.truncated,
            truncatedBy: [
                ...(inherited.truncated ? (['MAPPING_EDGES'] as const) : []),
                ...(requirementsTruncated ? (['REQUIREMENTS'] as const) : []),
            ],
        };
    });
}

// ─── The Frameworks list's hint (#6030) ──────────────────────────────────────

/** How many frameworks one list render works the reach out for (client-safe home: `lib/inherited-reach-bounds`). */
export { INHERITED_REACH_CANDIDATE_CAP };

export interface InheritedReachSummary {
    /**
     * Framework key → requirements with no control of their own that the
     * tenant's controls on another framework reach (PARTIALLY_COVERED plus
     * REVIEW_NEEDED). Only frameworks with at least one are present.
     */
    readonly reach: Readonly<Record<string, number>>;
    /**
     * TRUE when the hint is built from less than the whole: more frameworks
     * qualified than `INHERITED_REACH_CANDIDATE_CAP` (the rest carry no hint),
     * OR a counted framework's own report was cut (its mapping-edge or
     * requirement read hit its cap, so its count is a lower bound).
     */
    readonly truncated: boolean;
    /**
     * Which bounds fired, so the banner can name each with its own limit
     * (`lib/inherited-reach-bounds.ts`). Additive beside `truncated`, which
     * stays TRUE exactly when this is non-empty.
     */
    readonly truncatedBy: readonly InheritedReachCut[];
    /**
     * The frameworks whose reach could not be worked out, each logged. They
     * carry no hint, which on the page is also what "nothing reaches it" looks
     * like, so the list says some counts are missing when this is non-empty.
     * Kept apart from `truncated`: a failure is not a bound.
     */
    readonly failed: readonly string[];
}

/**
 * The Frameworks list's "partly covered from your other frameworks" hint.
 *
 * The list's percentage counts only requirements with a control of their own,
 * so a framework the tenant already answers through the crosswalks (ISA 315,
 * reached from COSO, ISO/IEC 27001 and SOC 2) reads 0% "Available". This says
 * how many of its requirements the tenant's other controls reach, without
 * changing what the percentage means: inherited coverage is never coverage
 * (see the module header).
 *
 * Bounded before it reads anything per framework. A framework is a candidate
 * only when some mapping set targets its family FROM a family the tenant holds
 * a control link in (`coverages[key].mapped > 0`), and its own coverage is not
 * already complete. Two global queries decide that; `computeInheritedCoverage`
 * then runs once per candidate, at most `INHERITED_REACH_CANDIDATE_CAP` of them.
 * A candidate whose computation fails is left out — the hint is an extra, and
 * never the reason a row is missing — and named in `failed`, with one warning
 * in the log.
 */
export async function summariseInheritedReach(
    ctx: RequestContext,
    coverages: Readonly<Record<string, { readonly mapped: number; readonly total: number }>>,
    opts: { now?: Date } = {},
): Promise<InheritedReachSummary> {
    assertCanViewFrameworks(ctx);
    // One instant for every candidate, so the hints on one render are judged
    // at the same moment rather than at each computation's own clock.
    const now = opts.now ?? new Date();

    const { catalogue, sets } = await runInTenantContext(ctx, async (db) => ({
        catalogue: await loadFrameworkCatalogue(db),
        // Global and small: one row per curated source/target pair.
        sets: await db.requirementMappingSet.findMany({
            select: { sourceFrameworkId: true, targetFrameworkId: true },
            take: 1000,
        }),
    }));

    const familyById = new Map(catalogue.map((fw) => [fw.id, frameworkFamilyId(fw)] as const));
    const familyByKey = new Map(catalogue.map((fw) => [fw.key, frameworkFamilyId(fw)] as const));

    const heldFamilies = new Set<string>();
    for (const [key, cov] of Object.entries(coverages)) {
        const family = familyByKey.get(key);
        if (family && cov.mapped > 0) heldFamilies.add(family);
    }

    const reachedFamilies = new Set<string>();
    for (const set of sets) {
        const source = familyById.get(set.sourceFrameworkId);
        const target = familyById.get(set.targetFrameworkId);
        if (source && target && source !== target && heldFamilies.has(source)) reachedFamilies.add(target);
    }

    const candidates = Object.entries(coverages)
        .filter(([key, cov]) => {
            const family = familyByKey.get(key);
            return family !== undefined && reachedFamilies.has(family) && cov.total > 0 && cov.mapped < cov.total;
        })
        .map(([key]) => key)
        .sort();

    const chosen = candidates.slice(0, INHERITED_REACH_CANDIDATE_CAP);
    const settled = await Promise.allSettled(
        chosen.map((key) => computeInheritedCoverage(ctx, key, { now })),
    );

    const reach: Record<string, number> = {};
    // A counted framework whose own report was cut makes the hint a lower
    // bound, and the summary says so rather than dropping the report's flag.
    const reportCuts: (readonly InheritedReportCut[])[] = [];
    const failed: string[] = [];
    settled.forEach((result, i) => {
        if (result.status !== 'fulfilled') {
            failed.push(chosen[i]);
            // The class and code only: a database error's message can quote the query.
            logger.warn('Inherited reach not worked out for a framework', {
                component: 'inherited-coverage',
                tenantId: ctx.tenantId,
                frameworkKey: chosen[i],
                errorName: result.reason instanceof Error ? result.reason.name : 'unknown',
                errorCode: (result.reason as { code?: unknown } | null | undefined)?.code,
            });
            return;
        }
        reportCuts.push(result.value.truncatedBy);
        const reached = result.value.summary.partiallyCovered + result.value.summary.reviewNeeded;
        if (reached > 0) reach[chosen[i]] = reached;
    });

    const truncatedBy = inheritedReachCutsOf(candidates.length, chosen.length, reportCuts);
    return { reach, truncated: truncatedBy.length > 0, truncatedBy, failed };
}
