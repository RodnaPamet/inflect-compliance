/**
 * The three bounds behind the Frameworks list's "partly covered from your
 * other frameworks" hint (`summariseInheritedReach` in
 * `app-layer/usecases/framework/inherited-coverage.ts`), and which of them
 * fired.
 *
 * The hint is `truncated` when ANY of three reads stopped at its bound:
 *
 *   - MAPPING_EDGES        — a counted framework's mapping-edge read
 *                            (`MAPPING_EDGE_CAP`, 2,000 edges);
 *   - REQUIREMENTS         — a counted framework's requirement read
 *                            (`INHERITED_REQUIREMENT_CAP`, 2,000 requirements);
 *   - CANDIDATE_FRAMEWORKS — more frameworks qualified for a hint than one
 *                            list render works out (`INHERITED_REACH_CANDIDATE_CAP`, 12).
 *
 * Each means something different to the reader — a count that may be low, or
 * a framework that carries no hint at all — so the banner names the bound that
 * fired, with ITS limit, rather than one sentence for all three.
 *
 * Client-safe on purpose, like `mapping-edge-cap.ts`: the server applies these
 * bounds and the page words them, and a client component must never import a
 * module that reaches the database.
 */
import { MAPPING_EDGE_CAP } from './mapping-edge-cap';

/** The requirement read of one framework's inherited-coverage report. */
export const INHERITED_REQUIREMENT_CAP = 2000;

/** How many frameworks one Frameworks-list render works the reach out for. */
export const INHERITED_REACH_CANDIDATE_CAP = 12;

/** In the order the banner lists them. */
export const INHERITED_REACH_CUTS = ['MAPPING_EDGES', 'REQUIREMENTS', 'CANDIDATE_FRAMEWORKS'] as const;
export type InheritedReachCut = (typeof INHERITED_REACH_CUTS)[number];

/** The cut a single framework's report can carry. */
export type InheritedReportCut = Exclude<InheritedReachCut, 'CANDIDATE_FRAMEWORKS'>;

/** The limit each bound stops at, for the banner. */
export const INHERITED_REACH_CUT_CAP: Readonly<Record<InheritedReachCut, number>> = {
    MAPPING_EDGES: MAPPING_EDGE_CAP,
    REQUIREMENTS: INHERITED_REQUIREMENT_CAP,
    CANDIDATE_FRAMEWORKS: INHERITED_REACH_CANDIDATE_CAP,
};

/**
 * Which bounds fired for one list render: the candidate cap when more
 * frameworks qualified than were worked out, and every cut any counted
 * framework's report carried. In `INHERITED_REACH_CUTS` order, each once; an
 * empty list exactly when nothing was cut.
 */
export function inheritedReachCutsOf(
    candidateCount: number,
    chosenCount: number,
    reportCuts: readonly (readonly InheritedReportCut[])[],
): InheritedReachCut[] {
    const fired = new Set<InheritedReachCut>(reportCuts.flat());
    if (candidateCount > chosenCount) fired.add('CANDIDATE_FRAMEWORKS');
    return INHERITED_REACH_CUTS.filter((cut) => fired.has(cut));
}
