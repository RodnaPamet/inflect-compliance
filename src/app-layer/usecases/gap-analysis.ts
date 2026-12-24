/**
 * Cross-Framework Gap Analysis Usecase
 *
 * Product-facing app-layer service that bridges persisted requirement mappings
 * to the resolution engine and traceability/gap-analysis business logic.
 *
 * This is the primary consumer-facing entry point for:
 * 1. "What does requirement X in framework A imply for framework B?"
 * 2. "What's my cross-framework coverage and where are the gaps?"
 * 3. "What mapping sets are available?"
 *
 * Architecture:
 * ─────────────
 *   API Route / Report Generator / Admin UI
 *       │
 *       ▼
 *   gap-analysis usecase (this file)
 *       │
 *       ├── RequirementMappingRepository  (persisted edges)
 *       ├── mapping-resolution.ts         (BFS traversal engine)
 *       └── cross-framework-traceability  (business semantics)
 *
 * Design decisions:
 * - Mappings are GLOBAL reference data (no tenant scoping on mapping reads)
 * - Framework requirement lookups are also global (frameworks are shared)
 * - All output preserves semantic nuance (strength, confidence, rationale)
 * - Output is structured for UI consumption (sorted, explained, summarized)
 * - Conservative: never overclaims compliance from partial mappings
 */

import type { PrismaTx } from '@/lib/db-context';
import { runInGlobalContext } from '@/lib/db-context';
import { RequirementMappingRepository } from '../repositories/RequirementMappingRepository';
import type { ResolvedMappingEdge, MappingStrengthValue } from '../domain/requirement-mapping.types';
import { clampMaxDepth, resolveMapping, type MappingEdgeLoader } from '../services/mapping-resolution';
import { resolveMappingReportSources } from '../services/mapping-report-sources';
import {
    buildTraceabilityReport,
    analyzeGaps,
    strengthToConfidence,
    isActionableCoverage,
    frameworkFamilyKeys,
    frameworkKeysOutsideFamily,
    type FrameworkIdentityRegistry,
    type TraceabilityReport,
    type GapAnalysisResult,
    type CoverageConfidence,
} from '../services/cross-framework-traceability';
import { logger } from '@/lib/observability/logger';
import { MAPPING_WALK_EDGE_CAP } from '@/lib/mapping-report-bounds';

// ─── Framework Identity Registry ─────────────────────────────────────

/** The framework catalogue is a small GLOBAL table (tens of rows, no tenantId). */
const FRAMEWORK_CATALOGUE_CAP = 500;

/**
 * `Framework.key` → `sourceUrn` for the whole catalogue.
 *
 * The traceability service is pure and sees only framework KEYS, but a
 * framework can exist twice in `Framework` under two different keys (seed row
 * vs library row — `key` is `@unique`). `sourceUrn` is what ties them, so the
 * caller has to supply it or the service can only reconcile the seeded keys
 * `LEGACY_KEY_FAMILY_URNS` happens to name.
 */
async function loadFrameworkIdentityRegistry(db: PrismaTx): Promise<FrameworkIdentityRegistry> {
    const rows = await db.framework.findMany({
        select: { key: true, sourceUrn: true },
        take: FRAMEWORK_CATALOGUE_CAP,
    });
    return new Map(rows.map((f) => [f.key, f.sourceUrn]));
}

// ─── Edge Loader Factory ─────────────────────────────────────────────

/**
 * Create a MappingEdgeLoader backed by the persisted RequirementMapping table.
 *
 * This is the bridge between the database and the resolution engine:
 * - Loads all outgoing edges from a given source requirement
 * - Returns denormalized ResolvedMappingEdge DTOs
 * - The resolution engine uses this to perform BFS traversal
 *
 * NOTE: one query per requirement visited. The two mapping reports use
 * `preloadMappingEdges` instead, whose query count does not grow with the walk.
 */
export function createDbEdgeLoader(db: PrismaTx): MappingEdgeLoader {
    return async (sourceRequirementId: string): Promise<ResolvedMappingEdge[]> => {
        const rawMappings = await RequirementMappingRepository.findBySourceRequirement(db, {
            sourceRequirementId,
        });
        return rawMappings.map(RequirementMappingRepository.resolveEdge);
    };
}

/**
 * Read every mapping edge a walk from these requirements can follow, one read
 * per LEVEL, and serve the walk from memory.
 *
 * A walk asks for one requirement's edges at a time. Asked of the database,
 * that was one query per requirement visited: hundreds for one comparison,
 * more of them in flight at once than the pool every request shares holds.
 * Here level `n` is the distinct requirements `n` hops from any root, so a
 * report costs `maxDepth + 1` reads at most (the last is the walk's depth
 * probe) whatever the framework's size.
 *
 * Bounded by `MAPPING_WALK_EDGE_CAP` across the levels, one past it, so a cut
 * is a fact the report can state (`truncated`) rather than one it cannot see.
 */
export async function preloadMappingEdges(
    db: PrismaTx,
    rootRequirementIds: readonly string[],
    maxDepth?: number,
): Promise<{ loadEdges: MappingEdgeLoader; truncated: boolean }> {
    const now = new Date();
    const bySource = new Map<string, ResolvedMappingEdge[]>();
    let level = [...new Set(rootRequirementIds)];
    let loaded = 0;
    let truncated = false;

    for (let depth = 0; depth <= clampMaxDepth(maxDepth) && level.length > 0 && !truncated; depth++) {
        for (const id of level) bySource.set(id, []);
        const room = MAPPING_WALK_EDGE_CAP - loaded;
        // guardrail-allow: n+1 — one read per LEVEL of the walk, at most `maxDepth + 1`
        const rows = await RequirementMappingRepository.findBySourceRequirements(db, {
            sourceRequirementIds: level,
            take: room + 1,
            now,
        });
        truncated = rows.length > room;
        const next = new Set<string>();
        for (const row of truncated ? rows.slice(0, room) : rows) {
            const edge = RequirementMappingRepository.resolveEdge(row);
            bySource.get(edge.source.requirementId)?.push(edge);
            if (!bySource.has(edge.target.requirementId)) next.add(edge.target.requirementId);
            loaded++;
        }
        level = [...next];
    }

    return { loadEdges: async (id) => bySource.get(id) ?? [], truncated };
}

// ─── Available Mapping Sets ──────────────────────────────────────────

/**
 * Summary of a mapping set available for gap analysis.
 */
export interface MappingSetSummary {
    readonly id: string;
    readonly name: string;
    readonly description: string | null;
    readonly sourceFramework: {
        readonly id: string;
        readonly key: string;
        readonly name: string;
    };
    readonly targetFramework: {
        readonly id: string;
        readonly key: string;
        readonly name: string;
    };
    readonly mappingCount: number;
    readonly version: number;
}

/**
 * List all available mapping sets with framework info and entry counts.
 * This is the "what's available" query for UI framework-pair selection.
 */
export async function listAvailableMappingSets(
    db?: PrismaTx,
): Promise<MappingSetSummary[]> {
    const run = async (dbCtx: PrismaTx) => {
        const sets = await RequirementMappingRepository.listMappingSets(dbCtx);
        return sets.map(s => ({
            id: s.id,
            name: s.name,
            description: s.description,
            sourceFramework: s.sourceFramework,
            targetFramework: s.targetFramework,
            mappingCount: s._count.mappings,
            version: s.version,
        }));
    };

    return db ? run(db) : runInGlobalContext(run);
}

// ─── Single Requirement Traceability ─────────────────────────────────

/**
 * Input for a single-requirement traceability query.
 */
export interface RequirementTraceabilityInput {
    /** Source requirement ID (FrameworkRequirement.id) */
    readonly sourceRequirementId: string;
    /**
     * Target framework key to analyze against. Omitted: every framework
     * outside the source requirement's own family (both representations of
     * it), which is what a per-requirement "where does this lead" view asks.
     */
    readonly targetFrameworkKey?: string;
    /** Maximum traversal depth (default 3, max 10) */
    readonly maxDepth?: number;
}

/**
 * Resolve traceability for a single requirement against a target framework.
 *
 * "If I'm compliant with requirement X in framework A,
 *  what does that imply for framework B?"
 *
 * Returns a fully structured TraceabilityReport with:
 * - Individual findings with confidence levels
 * - Edge chains for auditability
 * - Human-readable explanations
 * - Summary statistics
 */
export async function getRequirementTraceability(
    input: RequirementTraceabilityInput,
    db?: PrismaTx,
): Promise<TraceabilityReport> {
    const component = 'gap-analysis';

    const run = async (dbCtx: PrismaTx) => {
        const frameworks = await loadFrameworkIdentityRegistry(dbCtx);
        const targetFrameworkKey = input.targetFrameworkKey ?? null;

        // Every key in the target's family: the BFS filters candidate paths by
        // framework key, so asking for one representation discards the paths
        // that land on the other. With no target, every key OUTSIDE the
        // source's family — the same filter, so the walk's depth probe reports
        // a cut only for a path the report would have shown.
        let targetFrameworkKeys: string[];
        if (targetFrameworkKey !== null) {
            targetFrameworkKeys = frameworkFamilyKeys(targetFrameworkKey, frameworks);
        } else {
            const sourceRow = await dbCtx.frameworkRequirement.findUnique({
                where: { id: input.sourceRequirementId },
                select: { framework: { select: { key: true } } },
            });
            targetFrameworkKeys = sourceRow
                ? frameworkKeysOutsideFamily(sourceRow.framework.key, frameworks)
                : [];
        }

        // `resolveMapping` reads an EMPTY filter as no filter, so "no other
        // framework exists" must not reach it: it would report the source's
        // own family as somewhere else.
        const edges = targetFrameworkKeys.length > 0
            ? await preloadMappingEdges(dbCtx, [input.sourceRequirementId], input.maxDepth)
            : null;
        const trace = edges
            ? await resolveMapping(
                {
                    sourceRequirementId: input.sourceRequirementId,
                    targetFrameworkKeys,
                    maxDepth: input.maxDepth,
                },
                edges.loadEdges,
            )
            : await resolveMapping(
                { sourceRequirementId: input.sourceRequirementId, maxDepth: input.maxDepth },
                async () => [],
            );

        const report = {
            ...buildTraceabilityReport(trace, targetFrameworkKey, frameworks),
            edgesTruncated: edges?.truncated ?? false,
        };

        logger.info('Requirement traceability resolved', {
            component,
            sourceRequirementId: input.sourceRequirementId,
            targetFrameworkKey: input.targetFrameworkKey,
            findings: report.summary.totalFindings,
            bestConfidence: report.summary.bestConfidence,
        });

        return report;
    };

    return db ? run(db) : runInGlobalContext(run);
}

// ─── Framework Pair Mapping List ─────────────────────────────────────

/**
 * A single mapping edge in the framework-pair listing.
 * Structured for direct UI consumption.
 */
export interface MappingEdgeView {
    readonly id: string;
    readonly sourceRequirement: {
        readonly id: string;
        readonly code: string;
        readonly title: string;
    };
    readonly targetRequirement: {
        readonly id: string;
        readonly code: string;
        readonly title: string;
    };
    readonly strength: MappingStrengthValue;
    readonly confidence: CoverageConfidence;
    readonly isActionable: boolean;
    readonly rationale: string | null;
}

/**
 * Result of listing mappings for a framework pair.
 */
export interface FrameworkPairMappings {
    readonly sourceFramework: { readonly key: string; readonly name: string };
    readonly targetFramework: { readonly key: string; readonly name: string };
    readonly mappings: readonly MappingEdgeView[];
    readonly summary: {
        readonly total: number;
        readonly byStrength: Record<MappingStrengthValue, number>;
        readonly actionableCount: number;
    };
}

/**
 * List all mappings between two frameworks with business-semantic annotations.
 *
 * This is the "show me the mapping table" query for browsing all edges
 * between a source and target framework.
 */
export async function getFrameworkPairMappings(
    sourceFrameworkKey: string,
    targetFrameworkKey: string,
    db?: PrismaTx,
): Promise<FrameworkPairMappings | null> {
    const component = 'gap-analysis';

    const run = async (dbCtx: PrismaTx) => {
        // Resolve framework IDs from keys (key has @unique constraint)
        const sourceFw = await dbCtx.framework.findUnique({
            where: { key: sourceFrameworkKey },
            select: { id: true, key: true, name: true },
        });
        const targetFw = await dbCtx.framework.findUnique({
            where: { key: targetFrameworkKey },
            select: { id: true, key: true, name: true },
        });

        if (!sourceFw || !targetFw) {
            logger.warn('Framework pair not found for mapping query', {
                component,
                sourceFrameworkKey,
                targetFrameworkKey,
                sourceFound: !!sourceFw,
                targetFound: !!targetFw,
            });
            return null;
        }

        const rawMappings = await RequirementMappingRepository.findByFrameworkPair(dbCtx, {
            sourceFrameworkId: sourceFw.id,
            targetFrameworkId: targetFw.id,
        });

        const mappings: MappingEdgeView[] = rawMappings.map(raw => {
            const edge = RequirementMappingRepository.resolveEdge(raw);
            const confidence = strengthToConfidence(edge.strength);
            return {
                id: edge.id,
                sourceRequirement: {
                    id: edge.source.requirementId,
                    code: edge.source.requirementCode,
                    title: edge.source.requirementTitle,
                },
                targetRequirement: {
                    id: edge.target.requirementId,
                    code: edge.target.requirementCode,
                    title: edge.target.requirementTitle,
                },
                strength: edge.strength,
                confidence,
                isActionable: isActionableCoverage(confidence),
                rationale: edge.rationale,
            };
        });

        // Compute strength distribution
        const byStrength: Record<MappingStrengthValue, number> = {
            EQUAL: 0, SUPERSET: 0, SUBSET: 0, INTERSECT: 0, RELATED: 0,
        };
        for (const m of mappings) {
            byStrength[m.strength]++;
        }

        logger.info('Framework pair mappings listed', {
            component,
            sourceFrameworkKey,
            targetFrameworkKey,
            total: mappings.length,
        });

        return {
            sourceFramework: { key: sourceFw.key, name: sourceFw.name },
            targetFramework: { key: targetFw.key, name: targetFw.name },
            mappings,
            summary: {
                total: mappings.length,
                byStrength,
                actionableCount: mappings.filter(m => m.isActionable).length,
            },
        };
    };

    return db ? run(db) : runInGlobalContext(run);
}

// ─── Cross-Framework Gap Analysis ────────────────────────────────────

/**
 * Input for a full cross-framework gap analysis.
 */
export interface GapAnalysisInput {
    /** Source framework key (where the customer has compliance posture) */
    readonly sourceFrameworkKey: string;
    /** Target framework key (what coverage is being assessed) */
    readonly targetFrameworkKey: string;
    /** Maximum traversal depth for transitive resolution (default 3) */
    readonly maxDepth?: number;
    /** Pagination: maximum number of target requirements to include in results */
    readonly limit?: number;
    /** Pagination: number of target requirements to skip before results */
    readonly offset?: number;
}

/**
 * Perform full cross-framework gap analysis.
 *
 * "Given my compliance posture in framework A,
 *  which requirements in framework B still need attention?"
 *
 * Resolves ALL source requirements against ALL target requirements and
 * determines per-requirement gap status with conservative semantics:
 * - COVERED: FULL or HIGH confidence (EQUAL, SUPERSET)
 * - PARTIALLY_COVERED: PARTIAL or OVERLAP (SUBSET, INTERSECT)
 * - REVIEW_NEEDED: INFORMATIONAL only (RELATED)
 * - NOT_COVERED: No applicable mapping
 *
 * Output is structured for direct UI consumption:
 * - Sorted gaps-first (NOT_COVERED at top)
 * - Includes explanations and source/target info
 * - Summary with coverage percentages
 */
export async function performGapAnalysis(
    input: GapAnalysisInput,
    db?: PrismaTx,
): Promise<GapAnalysisResult | null> {
    const component = 'gap-analysis';

    const run = async (dbCtx: PrismaTx) => {
        // 1. Resolve framework IDs (key has @unique constraint)
        const sourceFw = await dbCtx.framework.findUnique({
            where: { key: input.sourceFrameworkKey },
            select: { id: true, key: true, name: true, sourceUrn: true },
        });
        const targetFw = await dbCtx.framework.findUnique({
            where: { key: input.targetFrameworkKey },
            select: { id: true, key: true, name: true },
        });

        if (!sourceFw || !targetFw) {
            logger.warn('Framework pair not found for gap analysis', {
                component,
                sourceFrameworkKey: input.sourceFrameworkKey,
                targetFrameworkKey: input.targetFrameworkKey,
            });
            return null;
        }

        // 2. Load requirements from both frameworks.
        //
        // No `assessable` filter, because there is no such column: the flag
        // lives only in the library YAML, and `library-importer.ts` uses it to
        // decide which nodes to persist, so every stored row is already an
        // assessable one. The filter this replaced named the missing column,
        // which made every call without an opt-out flag a Prisma validation
        // error — the usecase could not succeed on its default path.
        //
        // `deprecatedAt: null` for the reason `computeCoverage` gives: a
        // requirement a re-imported library dropped is no longer an obligation.
        const sourceReqs = await dbCtx.frameworkRequirement.findMany({
            where: { frameworkId: sourceFw.id, deprecatedAt: null },
            select: { id: true, code: true, title: true },
            orderBy: { code: 'asc' },
        });

        let targetReqs = await dbCtx.frameworkRequirement.findMany({
            where: { frameworkId: targetFw.id, deprecatedAt: null },
            select: { id: true, code: true, title: true },
            orderBy: { code: 'asc' },
        });

        if (sourceReqs.length === 0 || targetReqs.length === 0) {
            logger.warn('No requirements found for gap analysis', {
                component,
                sourceFrameworkKey: input.sourceFrameworkKey,
                targetFrameworkKey: input.targetFrameworkKey,
                sourceCount: sourceReqs.length,
                targetCount: targetReqs.length,
            });
            return null;
        }

        // 3. Apply pagination if specified
        if (input.offset) {
            targetReqs = targetReqs.slice(input.offset);
        }
        if (input.limit) {
            targetReqs = targetReqs.slice(0, input.limit);
        }

        // 4. Walk from every row that means a source requirement, not only the
        // requested representation's own: mapping sets hang off the library
        // row, which the Frameworks list hides behind its installable twin.
        const sources = await resolveMappingReportSources(dbCtx, sourceFw, sourceReqs);
        const sourceIds = [...sources.keys()];
        const edges = await preloadMappingEdges(dbCtx, sourceIds, input.maxDepth);

        // 5. Run gap analysis through the business logic layer
        const targetReqInputs = targetReqs.map(r => ({
            requirementId: r.id,
            requirementCode: r.code,
            requirementTitle: r.title ?? r.code,
            frameworkKey: targetFw.key,
            frameworkName: targetFw.name,
        }));

        // The catalogue, so the target framework is matched as a FAMILY: a
        // mapping authored against the library representation has to answer
        // for a tenant whose requirement rows are the seeded one.
        const frameworks = await loadFrameworkIdentityRegistry(dbCtx);

        const result = {
            ...await analyzeGaps(
                sourceIds,
                targetReqInputs,
                sourceFw.key,
                targetFw.key,
                edges.loadEdges,
                { maxDepth: input.maxDepth, frameworks, sources },
            ),
            edgesTruncated: edges.truncated,
        };

        logger.info('Gap analysis completed', {
            component,
            sourceFrameworkKey: input.sourceFrameworkKey,
            targetFrameworkKey: input.targetFrameworkKey,
            totalTargetRequirements: result.summary.totalTargetRequirements,
            covered: result.summary.covered,
            partiallyCovered: result.summary.partiallyCovered,
            notCovered: result.summary.notCovered,
            coveragePercent: result.summary.coveragePercent,
        });

        return result;
    };

    return db ? run(db) : runInGlobalContext(run);
}
