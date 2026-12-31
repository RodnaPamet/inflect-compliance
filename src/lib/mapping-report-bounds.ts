/**
 * The bounds of the framework page's two mapping reports — a requirement's
 * traceability sheet (`?action=traceability`) and "Compare with…"
 * (`?action=gap-analysis`) — and the depth the mapping walk stops at.
 *
 * Client-safe on purpose, like `inherited-reach-bounds.ts`: the server applies
 * these bounds and the page words them, and a client component must never
 * import a module that reaches the database.
 *
 * `MAPPING_WALK_MAX_DEPTH` restates `DEFAULT_MAX_DEPTH` from
 * `app-layer/services/mapping-resolution.ts` (which a client cannot import);
 * the usecase passes it explicitly and a unit test holds the two equal, so the
 * page never names a depth the walk did not stop at.
 */

/** How many mapping hops the walk follows before it stops (its `depthLimited` probe looks one further). */
export const MAPPING_WALK_MAX_DEPTH = 3;

/** How many findings one requirement's traceability report lists. */
export const TRACEABILITY_FINDING_CAP = 500;

/** How many of the compared framework's requirements one comparison reports on. */
export const COMPARISON_REQUIREMENT_CAP = 2000;

/**
 * How many mapping edges one report reads for its walk. The shipped sets hold
 * about 1,700 in all, so this only bounds a catalogue somebody has grown well
 * past them; a report built from a cut read says so.
 */
export const MAPPING_WALK_EDGE_CAP = 10_000;

/** The cuts each report can carry, in the order the page words them. */
export const MAPPING_REPORT_CUTS = ['FINDINGS', 'REQUIREMENTS', 'MAPPING_EDGES'] as const;
export type MappingReportCut = (typeof MAPPING_REPORT_CUTS)[number];

export const MAPPING_REPORT_CUT_CAP: Readonly<Record<MappingReportCut, number>> = {
    FINDINGS: TRACEABILITY_FINDING_CAP,
    REQUIREMENTS: COMPARISON_REQUIREMENT_CAP,
    MAPPING_EDGES: MAPPING_WALK_EDGE_CAP,
};
