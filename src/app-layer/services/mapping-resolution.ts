/**
 * Requirement Mapping Resolution Engine
 *
 * Resolves direct and transitive cross-framework requirement mappings using
 * breadth-first graph traversal with configurable depth limiting and cycle
 * detection.
 *
 * Architecture:
 * ─────────────
 * Given a source requirement, the engine discovers all reachable requirements
 * across framework boundaries via persisted RequirementMapping edges. Results
 * include the full traversal path (edge chain) so consumers can explain *why*
 * two requirements are related and *how strong* the transitive connection is.
 *
 *   Source (ISO A.5.1)  ──EQUAL──▶  Target (NIST GV.OC-01)
 *                                         │
 *                                    ──SUBSET──▶  Target (SOC2 CC1)
 *
 * Traversal strategy:
 * - BFS for shortest-path-first ordering (deterministic, level-by-level)
 * - Visited set prevents cycles and redundant expansion
 * - Configurable max_depth (default 3, max 10)
 * - Each result carries the full edge path for explainability
 *
 * Strength propagation:
 * - Each edge has its own strength (EQUAL, SUPERSET, SUBSET, INTERSECT, RELATED)
 * - The "effective strength" of a path is its edges COMPOSED in order
 *   (`composeMappingStrengths`): what the chain logically supports saying
 *   about its two ends. It is never stronger than the weakest hop, and often
 *   weaker: two requirements that each overlap a third need not overlap each
 *   other, so INTERSECT then INTERSECT is RELATED (owner decision,
 *   2026-12-24). Taking the weakest hop instead called that chain an overlap.
 *
 * This service does NOT interact with the database directly — it accepts
 * a MappingEdgeLoader function that abstracts the data source. This makes
 * it testable without mocks and portable across DB/in-memory backends.
 */

import {
    MAPPING_STRENGTH_RANK,
    composeMappingStrengths,
    type MappingStrengthValue,
    type ResolvedMappingEdge,
} from '../domain/requirement-mapping.types';

// ─── Configuration ───────────────────────────────────────────────────

export const DEFAULT_MAX_DEPTH = 3;
export const ABSOLUTE_MAX_DEPTH = 10;

/** How many walks a batch runs at once, and how many nodes one walk's depth probe reads at once. */
const BATCH_CONCURRENCY = 10;

/** The depth a walk asked for `maxDepth` actually stops at. */
export function clampMaxDepth(maxDepth: number = DEFAULT_MAX_DEPTH): number {
    return Math.min(Math.max(maxDepth, 1), ABSOLUTE_MAX_DEPTH);
}

// ─── Types ───────────────────────────────────────────────────────────

/** A single edge in a mapping path, enriched with traversal metadata. */
export interface MappingPathEdge {
    /** The mapping edge ID */
    readonly id: string;
    /** Depth at which this edge was discovered (1 = direct) */
    readonly depth: number;
    /** Edge strength */
    readonly strength: MappingStrengthValue;
    /** Edge rationale */
    readonly rationale: string | null;
    /** Source requirement info */
    readonly source: {
        readonly requirementId: string;
        readonly requirementCode: string;
        readonly requirementTitle: string;
        readonly frameworkKey: string;
        readonly frameworkName: string;
    };
    /** Target requirement info */
    readonly target: {
        readonly requirementId: string;
        readonly requirementCode: string;
        readonly requirementTitle: string;
        readonly frameworkKey: string;
        readonly frameworkName: string;
    };
}

/**
 * A complete mapping path from the original source to a discovered target.
 * For direct mappings, `edges` has length 1.
 * For transitive mappings, `edges` has length > 1.
 */
export interface MappingPath {
    /** The final target requirement reached by this path */
    readonly target: {
        readonly requirementId: string;
        readonly requirementCode: string;
        readonly requirementTitle: string;
        readonly frameworkKey: string;
        readonly frameworkName: string;
    };
    /** Ordered list of edges from source to target */
    readonly edges: readonly MappingPathEdge[];
    /** Path depth (number of edges) */
    readonly depth: number;
    /** Whether this is a direct (depth=1) or transitive (depth>1) mapping */
    readonly isDirect: boolean;
    /**
     * Effective strength of the full path.
     * The edges' strengths composed in order (`computeEffectiveStrength`).
     */
    readonly effectiveStrength: MappingStrengthValue;
    /** Numeric rank of the effective strength (for sorting/filtering) */
    readonly effectiveStrengthRank: number;
}

/**
 * Complete result of a mapping resolution query.
 */
export interface MappingTraceResult {
    /** The source requirement that was queried */
    readonly source: {
        readonly requirementId: string;
        readonly requirementCode: string;
        readonly requirementTitle: string;
        readonly frameworkKey: string;
        readonly frameworkName: string;
    };
    /** All discovered mapping paths, ordered by depth then strength rank */
    readonly paths: readonly MappingPath[];
    /** Configuration used for this resolution */
    readonly config: {
        readonly maxDepth: number;
        readonly targetFrameworkKeys: readonly string[] | null;
        readonly minStrength: MappingStrengthValue | null;
    };
    /** Summary statistics */
    readonly stats: {
        readonly totalPaths: number;
        readonly directPaths: number;
        readonly transitivePaths: number;
        readonly maxDepthReached: number;
        readonly uniqueTargetRequirements: number;
        readonly uniqueTargetFrameworks: number;
        /**
         * TRUE when the walk stopped at `maxDepth` with something this query
         * would have reported one hop further: a node at `maxDepth` has an
         * outgoing edge to a requirement not already reached whose path keeps
         * `minStrength` and whose framework is in `targetFrameworkKeys` — the
         * same tests the loop applies before it reports a path. Without it a
         * result capped at the depth bound cannot tell "nothing lies beyond"
         * from "the bound stopped the walk".
         *
         * It looks ONE hop past the bound, no further. FALSE therefore means
         * nothing reportable sits at `maxDepth + 1`; with a framework filter
         * set, a hop to another framework could still lead to a target deeper
         * than that, and this flag does not claim otherwise.
         */
        readonly depthLimited: boolean;
    };
}

/**
 * Query input for mapping resolution.
 */
export interface TraceabilityQuery {
    /** The source requirement ID to start traversal from */
    readonly sourceRequirementId: string;
    /** Optional: only return paths reaching these target framework keys */
    readonly targetFrameworkKeys?: readonly string[];
    /** Maximum traversal depth (default: 3, max: 10) */
    readonly maxDepth?: number;
    /** Optional: minimum effective strength to include in results */
    readonly minStrength?: MappingStrengthValue;
}

// ─── Edge Loader Abstraction ─────────────────────────────────────────

/**
 * Function that loads outgoing mapping edges for a given requirement ID.
 * This abstraction decouples the resolution engine from the data source.
 *
 * For production: `preloadMappingEdges` (`usecases/gap-analysis.ts`), which reads
 * the edges a level at a time and answers from memory. Never one read per call:
 * a walk calls this once per requirement it visits.
 * For testing: can return canned data directly
 */
export type MappingEdgeLoader = (
    sourceRequirementId: string,
) => Promise<ResolvedMappingEdge[]>;

// ─── Resolution Engine ──────────────────────────────────────────────

/**
 * The effective strength of a path: its edges' strengths composed in order
 * (`composeMappingStrengths`). An empty path claims nothing.
 */
export function computeEffectiveStrength(edges: readonly MappingPathEdge[]): MappingStrengthValue {
    if (edges.length === 0) return 'RELATED';
    return edges.map((edge) => edge.strength).reduce(composeMappingStrengths);
}

/**
 * Whether a path at `held` makes one at `candidate` pointless to follow: every
 * continuation of `held` is at least as strong. Rank decides it for every pair
 * but one — SUPERSET and SUBSET. Followed by SUPERSET or INTERSECT the first
 * is the better start, followed by SUBSET the second is, so neither replaces
 * the other and the walk follows both.
 */
function supersedes(held: MappingStrengthValue, candidate: MappingStrengthValue): boolean {
    if (held === 'SUPERSET' && candidate === 'SUBSET') return false;
    return MAPPING_STRENGTH_RANK[held] >= MAPPING_STRENGTH_RANK[candidate];
}

/**
 * Convert a ResolvedMappingEdge to a MappingPathEdge with depth annotation.
 */
function toPathEdge(edge: ResolvedMappingEdge, depth: number): MappingPathEdge {
    return {
        id: edge.id,
        depth,
        strength: edge.strength,
        rationale: edge.rationale,
        source: {
            requirementId: edge.source.requirementId,
            requirementCode: edge.source.requirementCode,
            requirementTitle: edge.source.requirementTitle,
            frameworkKey: edge.source.frameworkKey,
            frameworkName: edge.source.frameworkName,
        },
        target: {
            requirementId: edge.target.requirementId,
            requirementCode: edge.target.requirementCode,
            requirementTitle: edge.target.requirementTitle,
            frameworkKey: edge.target.frameworkKey,
            frameworkName: edge.target.frameworkName,
        },
    };
}

/**
 * Resolve all mapping paths from a source requirement using BFS.
 *
 * Algorithm:
 * 1. Initialize BFS queue with the source requirement
 * 2. For each requirement in the queue, load its outgoing edges
 * 3. For each edge target not already visited, create a path and enqueue
 * 4. Continue until queue is empty or max depth is reached
 * 5. When nodes sat at max depth, probe their edges once (`stats.depthLimited`)
 * 6. Sort results by depth (ascending), then effective strength (descending)
 *
 * Cycle detection: A visited set tracks all requirement IDs already expanded.
 * Once a requirement is expanded, it is never expanded again (even if reached
 * via a different path). This ensures termination and avoids exponential blowup.
 *
 * Strongest shortest path: a requirement reached a second time AT THE SAME
 * DEPTH by a stronger path replaces the path recorded for it (#5305). BFS
 * finds every path of length d+1 while it expands depth d, before any node of
 * depth d+1 is expanded, so the replacement also reaches everything below it.
 * Keeping the first path instead made the result depend on edge order: S
 * RELATED→ X EQUAL→ T beat S EQUAL→ Y EQUAL→ T whenever the loader returned
 * S→X first, and the gap report showed T as REVIEW_NEEDED, not COVERED. A
 * LONGER path is never preferred, whatever its strength: depth ranks first.
 *
 * One node can carry TWO paths to follow. A composed strength is not simply
 * the weaker edge, so the stronger of two same-depth paths is not always the
 * better START: from SUPERSET a SUBSET edge gives INTERSECT, from SUBSET it
 * gives SUBSET. When a node is reached by both, the report shows the stronger
 * and the walk extends both (`supersedes`). Its edges are still loaded once.
 *
 * @param query - The traceability query
 * @param loadEdges - Function to load outgoing edges for a requirement
 * @returns Complete trace result with all discovered paths
 */
export async function resolveMapping(
    query: TraceabilityQuery,
    loadEdges: MappingEdgeLoader,
): Promise<MappingTraceResult> {
    const maxDepth = clampMaxDepth(query.maxDepth);
    const targetFrameworkKeys = query.targetFrameworkKeys?.length
        ? query.targetFrameworkKeys
        : null;
    const minStrengthRank = query.minStrength
        ? MAPPING_STRENGTH_RANK[query.minStrength]
        : 0;

    // ─── BFS State ───────────────────────────────────────────────
    // visited: set of requirement IDs already expanded (cycle prevention)
    // queue: BFS frontier — each entry is a requirement, the paths to extend
    // from it (one, or two: see `supersedes`) and its depth
    const visited = new Set<string>();
    visited.add(query.sourceRequirementId);

    interface QueueEntry {
        requirementId: string;
        paths: MappingPathEdge[][];
        depth: number;
    }

    const queue: QueueEntry[] = [{
        requirementId: query.sourceRequirementId,
        paths: [[]],
        depth: 0,
    }];

    const allPaths: MappingPath[] = [];

    /**
     * What is held for each requirement reached, so a stronger path of the
     * SAME depth found later can replace it: the queue entry (not yet expanded,
     * by BFS order) and the reported path (when it matched the framework filter).
     */
    const reached = new Map<string, { rank: number; entry: QueueEntry; pathIndex: number | null }>();

    /**
     * The entries the loop reached AT the depth bound and did not expand. The
     * probe after the loop reads their edges once, and only when there are any,
     * so a walk that never reached the bound makes no extra loader call.
     */
    const atBound: QueueEntry[] = [];

    // Source info — will be populated from the first edge that references the source
    let sourceInfo: MappingTraceResult['source'] | null = null;

    /** One edge, reached by one path to its source: record it, or let it replace a weaker one. */
    const follow = (edge: ResolvedMappingEdge, prefix: readonly MappingPathEdge[], depth: number): void => {
        const targetReqId = edge.target.requirementId;
        const newPath = [...prefix, toPathEdge(edge, depth)];
        const effectiveStrength = computeEffectiveStrength(newPath);
        const effectiveRank = MAPPING_STRENGTH_RANK[effectiveStrength];

        // Apply minimum strength filter
        if (effectiveRank < minStrengthRank) return;

        // Already reached (cycle detection) — unless by a path of the same
        // depth this one improves on (#5305) or stands beside (`supersedes`).
        if (visited.has(targetReqId)) {
            const prior = reached.get(targetReqId);
            if (!prior || prior.entry.depth !== depth) return;
            const held = prior.entry.paths;
            if (held.some((path) => supersedes(computeEffectiveStrength(path), effectiveStrength))) return;
            prior.entry.paths = [
                ...held.filter((path) => !supersedes(effectiveStrength, computeEffectiveStrength(path))),
                newPath,
            ];
            if (effectiveRank > prior.rank) {
                prior.rank = effectiveRank;
                if (prior.pathIndex !== null) {
                    allPaths[prior.pathIndex] = {
                        ...allPaths[prior.pathIndex],
                        edges: newPath,
                        effectiveStrength,
                        effectiveStrengthRank: effectiveRank,
                    };
                }
            }
            return;
        }

        // Build the mapping path
        const mappingPath: MappingPath = {
            target: {
                requirementId: targetReqId,
                requirementCode: edge.target.requirementCode,
                requirementTitle: edge.target.requirementTitle,
                frameworkKey: edge.target.frameworkKey,
                frameworkName: edge.target.frameworkName,
            },
            edges: newPath,
            depth: newPath.length,
            isDirect: newPath.length === 1,
            effectiveStrength,
            effectiveStrengthRank: effectiveRank,
        };

        // Apply target framework filter
        const matchesFramework = !targetFrameworkKeys ||
            targetFrameworkKeys.includes(edge.target.frameworkKey);

        const pathIndex = matchesFramework ? allPaths.push(mappingPath) - 1 : null;

        // Mark as visited and enqueue for further expansion
        // (even if filtered out by framework — it might lead to valid targets)
        visited.add(targetReqId);
        const entry: QueueEntry = { requirementId: targetReqId, paths: [newPath], depth };
        reached.set(targetReqId, { rank: effectiveRank, entry, pathIndex });
        queue.push(entry);
    };

    // ─── BFS Loop ────────────────────────────────────────────────
    while (queue.length > 0) {
        const current = queue.shift()!;

        // Don't expand beyond max depth — but remember the node, so the probe
        // below can say whether the bound hid anything.
        if (current.depth >= maxDepth) {
            atBound.push(current);
            continue;
        }

        // Load outgoing edges for the current requirement
        const edges = await loadEdges(current.requirementId);

        for (const edge of edges) {
            // Capture source info from the very first edge loaded
            if (!sourceInfo && current.depth === 0) {
                sourceInfo = {
                    requirementId: edge.source.requirementId,
                    requirementCode: edge.source.requirementCode,
                    requirementTitle: edge.source.requirementTitle,
                    frameworkKey: edge.source.frameworkKey,
                    frameworkName: edge.source.frameworkName,
                };
            }
            for (const prefix of current.paths) follow(edge, prefix, current.depth + 1);
        }
    }

    // ─── Depth-bound probe ───────────────────────────────────────
    // Every node at the bound, through the same loader the loop uses, in
    // chunks of BATCH_CONCURRENCY so one walk cannot send a burst wider than
    // the batch does. Read AFTER the loop, so each entry's paths are final (a
    // same-depth replacement may have swapped one for a stronger one). An edge
    // counts only when it passes the tests the loop applies before reporting:
    // an unreached target, the minimum effective strength over an extended
    // path, and the framework filter.
    let depthLimited = false;
    for (let i = 0; i < atBound.length && !depthLimited; i += BATCH_CONCURRENCY) {
        const chunk = atBound.slice(i, i + BATCH_CONCURRENCY);
        const probed = await Promise.all(chunk.map((entry) => loadEdges(entry.requirementId)));
        depthLimited = probed.some((edges, n) =>
            edges.some((edge) => {
                if (visited.has(edge.target.requirementId)) return false;
                if (targetFrameworkKeys && !targetFrameworkKeys.includes(edge.target.frameworkKey)) return false;
                return chunk[n].paths.some((path) => {
                    const extended = [...path, toPathEdge(edge, maxDepth + 1)];
                    return MAPPING_STRENGTH_RANK[computeEffectiveStrength(extended)] >= minStrengthRank;
                });
            }),
        );
    }

    // ─── Sort Results ────────────────────────────────────────────
    // Primary: depth ascending (direct before transitive)
    // Secondary: effective strength rank descending (strongest first)
    // Tertiary: target requirement code alphabetically (determinism)
    allPaths.sort((a, b) => {
        if (a.depth !== b.depth) return a.depth - b.depth;
        if (a.effectiveStrengthRank !== b.effectiveStrengthRank) {
            return b.effectiveStrengthRank - a.effectiveStrengthRank;
        }
        return a.target.requirementCode.localeCompare(b.target.requirementCode);
    });

    // ─── Compute Statistics ──────────────────────────────────────
    const uniqueTargets = new Set(allPaths.map(p => p.target.requirementId));
    const uniqueFrameworks = new Set(allPaths.map(p => p.target.frameworkKey));
    const directPaths = allPaths.filter(p => p.isDirect).length;
    const maxDepthReached = allPaths.length > 0
        ? Math.max(...allPaths.map(p => p.depth))
        : 0;

    // Fallback source info if no edges were found
    if (!sourceInfo) {
        sourceInfo = {
            requirementId: query.sourceRequirementId,
            requirementCode: '<unknown>',
            requirementTitle: '<unknown>',
            frameworkKey: '<unknown>',
            frameworkName: '<unknown>',
        };
    }

    return {
        source: sourceInfo,
        paths: allPaths,
        config: {
            maxDepth,
            targetFrameworkKeys: targetFrameworkKeys ? [...targetFrameworkKeys] : null,
            minStrength: query.minStrength ?? null,
        },
        stats: {
            totalPaths: allPaths.length,
            directPaths,
            transitivePaths: allPaths.length - directPaths,
            maxDepthReached,
            uniqueTargetRequirements: uniqueTargets.size,
            uniqueTargetFrameworks: uniqueFrameworks.size,
            depthLimited,
        },
    };
}

/**
 * Resolve mappings for multiple source requirements in batch.
 * Useful for gap analysis across an entire framework.
 *
 * Uses bounded parallelism (chunks of BATCH_CONCURRENCY) to reduce
 * latency while avoiding overwhelming the database connection pool.
 */
export async function resolveMappingBatch(
    queries: TraceabilityQuery[],
    loadEdges: MappingEdgeLoader,
): Promise<MappingTraceResult[]> {
    const results: MappingTraceResult[] = [];

    for (let i = 0; i < queries.length; i += BATCH_CONCURRENCY) {
        const chunk = queries.slice(i, i + BATCH_CONCURRENCY);
        const chunkResults = await Promise.all(
            chunk.map(query => resolveMapping(query, loadEdges)),
        );
        results.push(...chunkResults);
    }

    return results;
}
