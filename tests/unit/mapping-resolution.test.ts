/**
 * Mapping Resolution Engine Tests
 *
 * Tests the BFS-based cross-framework mapping resolution engine:
 * - Direct (depth=1) mapping resolution
 * - Transitive (depth>1) resolution across multiple frameworks
 * - Depth limiting (clamping, default, max)
 * - Cycle detection and prevention
 * - Strength propagation (edges composed in order)
 * - Target framework filtering
 * - Minimum strength filtering
 * - Deterministic output ordering
 * - Empty/missing edge handling
 * - Batch resolution
 * - Statistics computation
 *
 * All tests use in-memory edge loaders — no database or mocking required.
 * The engine is decoupled from Prisma by design.
 */

import {
    resolveMapping,
    resolveMappingBatch,
    computeEffectiveStrength,
    DEFAULT_MAX_DEPTH,
    ABSOLUTE_MAX_DEPTH,
    type MappingEdgeLoader,
    type MappingPathEdge,
} from '@/app-layer/services/mapping-resolution';
import {
    MAPPING_STRENGTHS,
    MAPPING_STRENGTH_RANK,
    type ResolvedMappingEdge,
    type MappingStrengthValue,
} from '@/app-layer/domain/requirement-mapping.types';

// ─── Test Graph ──────────────────────────────────────────────────────
//
// The test graph models three frameworks with cross-framework mappings:
//
//   ISO 27001          NIST CSF          SOC 2
//   ─────────          ────────          ─────
//   A.5.1  ──EQUAL──▶  GV.OC-01
//   A.5.1  ──SUBSET──▶ GV.RM-01
//   A.5.2  ──INTERSECT▶ GV.RR-01
//                       GV.OC-01 ──RELATED──▶ CC1
//                       GV.RR-01 ──SUPERSET─▶ CC5
//                                             CC1 ──RELATED──▶ (back to GV.OC-01 — cycle!)
//
// A.5.1 should resolve:
//   Direct:     GV.OC-01 (EQUAL), GV.RM-01 (SUBSET)
//   Transitive: CC1 (via GV.OC-01, effective=RELATED: EQUAL then RELATED)
//
// A.5.2 should resolve:
//   Direct:     GV.RR-01 (INTERSECT)
//   Transitive: CC5 (via GV.RR-01, effective=RELATED: INTERSECT then SUPERSET)

function makeEdge(
    id: string,
    source: { reqId: string; code: string; title: string; fwKey: string; fwName: string },
    target: { reqId: string; code: string; title: string; fwKey: string; fwName: string },
    strength: MappingStrengthValue,
    rationale: string = '',
): ResolvedMappingEdge {
    return {
        id,
        strength,
        rationale,
        source: {
            requirementId: source.reqId,
            requirementCode: source.code,
            requirementTitle: source.title,
            frameworkId: `fw-${source.fwKey}`,
            frameworkKey: source.fwKey,
            frameworkName: source.fwName,
        },
        target: {
            requirementId: target.reqId,
            requirementCode: target.code,
            requirementTitle: target.title,
            frameworkId: `fw-${target.fwKey}`,
            frameworkKey: target.fwKey,
            frameworkName: target.fwName,
        },
    };
}

// Framework fixtures
const ISO = { fwKey: 'ISO27001', fwName: 'ISO 27001' };
const NIST = { fwKey: 'NIST-CSF', fwName: 'NIST CSF 2.0' };
const SOC2 = { fwKey: 'SOC2', fwName: 'SOC 2' };

// Requirement fixtures
const ISO_A51 = { reqId: 'req-a51', code: 'A.5.1', title: 'Info Security Policies', ...ISO };
const ISO_A52 = { reqId: 'req-a52', code: 'A.5.2', title: 'Info Security Roles', ...ISO };
const NIST_GVOC01 = { reqId: 'req-gvoc01', code: 'GV.OC-01', title: 'Organizational Context', ...NIST };
const NIST_GVRM01 = { reqId: 'req-gvrm01', code: 'GV.RM-01', title: 'Risk Management', ...NIST };
const NIST_GVRR01 = { reqId: 'req-gvrr01', code: 'GV.RR-01', title: 'Roles & Responsibilities', ...NIST };
const SOC2_CC1 = { reqId: 'req-cc1', code: 'CC1', title: 'Control Environment', ...SOC2 };
const SOC2_CC5 = { reqId: 'req-cc5', code: 'CC5', title: 'Control Activities', ...SOC2 };

// Edge database (adjacency list)
const EDGE_DB: Record<string, ResolvedMappingEdge[]> = {
    // ISO → NIST
    'req-a51': [
        makeEdge('e1', ISO_A51, NIST_GVOC01, 'EQUAL', 'Both address gov context'),
        makeEdge('e2', ISO_A51, NIST_GVRM01, 'SUBSET', 'Partial risk mgmt coverage'),
    ],
    'req-a52': [
        makeEdge('e3', ISO_A52, NIST_GVRR01, 'INTERSECT', 'Overlapping role definitions'),
    ],
    // NIST → SOC2
    'req-gvoc01': [
        makeEdge('e4', NIST_GVOC01, SOC2_CC1, 'RELATED', 'Governance context → control env'),
    ],
    'req-gvrr01': [
        makeEdge('e5', NIST_GVRR01, SOC2_CC5, 'SUPERSET', 'Roles fully covers control activities'),
    ],
    // Cycle: SOC2 CC1 → NIST GV.OC-01 (creates circular reference)
    'req-cc1': [
        makeEdge('e6', SOC2_CC1, NIST_GVOC01, 'RELATED', 'Circular back-reference'),
    ],
};

/**
 * In-memory edge loader for tests — simulates DB lookups.
 */
const testLoader: MappingEdgeLoader = async (sourceReqId: string) => {
    return EDGE_DB[sourceReqId] ?? [];
};

/**
 * Empty edge loader — returns no edges for any requirement.
 */
const emptyLoader: MappingEdgeLoader = async () => [];

// ═════════════════════════════════════════════════════════════════════
// Tests
// ═════════════════════════════════════════════════════════════════════

describe('Mapping Resolution Engine', () => {
    // ─── computeEffectiveStrength ─────────────────────────────────
    describe('computeEffectiveStrength', () => {
        it('returns RELATED for empty edge list', () => {
            expect(computeEffectiveStrength([])).toBe('RELATED');
        });

        it('returns the edge strength for a single-edge path', () => {
            const edge: MappingPathEdge = {
                id: 'e1', depth: 1, strength: 'EQUAL', rationale: null,
                source: { requirementId: 'a', requirementCode: 'A', requirementTitle: 'A', frameworkKey: 'F1', frameworkName: 'F1' },
                target: { requirementId: 'b', requirementCode: 'B', requirementTitle: 'B', frameworkKey: 'F2', frameworkName: 'F2' },
            };
            expect(computeEffectiveStrength([edge])).toBe('EQUAL');
        });

        it('a RELATED step leaves RELATED', () => {
            const edges: MappingPathEdge[] = [
                { id: 'e1', depth: 1, strength: 'EQUAL', rationale: null,
                  source: { requirementId: 'a', requirementCode: 'A', requirementTitle: 'A', frameworkKey: 'F1', frameworkName: 'F1' },
                  target: { requirementId: 'b', requirementCode: 'B', requirementTitle: 'B', frameworkKey: 'F2', frameworkName: 'F2' } },
                { id: 'e2', depth: 2, strength: 'RELATED', rationale: null,
                  source: { requirementId: 'b', requirementCode: 'B', requirementTitle: 'B', frameworkKey: 'F2', frameworkName: 'F2' },
                  target: { requirementId: 'c', requirementCode: 'C', requirementTitle: 'C', frameworkKey: 'F3', frameworkName: 'F3' } },
            ];
            expect(computeEffectiveStrength(edges)).toBe('RELATED');
        });

        // Read as sets of obligations: SUPERSET is A ⊇ B, SUBSET is A ⊆ B,
        // INTERSECT is "they share something", RELATED claims no set relation.
        // Owner decision 2026-12-24: a chain says only what follows from its
        // steps. The weakest step was the old answer and overclaimed the rows
        // marked with it.
        const edge = (strength: MappingStrengthValue, depth: number): MappingPathEdge => ({
            id: `e${depth}`, depth, strength, rationale: null,
            source: { requirementId: `n${depth - 1}`, requirementCode: 'S', requirementTitle: 'S', frameworkKey: 'F', frameworkName: 'F' },
            target: { requirementId: `n${depth}`, requirementCode: 'T', requirementTitle: 'T', frameworkKey: 'F', frameworkName: 'F' },
        });
        const chain = (...strengths: MappingStrengthValue[]) =>
            computeEffectiveStrength(strengths.map((s, n) => edge(s, n + 1)));

        it.each([
            ['SUPERSET', 'SUPERSET', 'SUPERSET'],
            ['SUBSET', 'SUBSET', 'SUBSET'],
            ['SUPERSET', 'SUBSET', 'INTERSECT'], // was SUBSET
            ['SUPERSET', 'INTERSECT', 'INTERSECT'],
            ['INTERSECT', 'SUBSET', 'INTERSECT'],
            ['INTERSECT', 'INTERSECT', 'RELATED'], // was INTERSECT
            ['INTERSECT', 'SUPERSET', 'RELATED'], // was INTERSECT
            ['SUBSET', 'SUPERSET', 'RELATED'], // was SUBSET
            ['SUBSET', 'INTERSECT', 'RELATED'], // was INTERSECT
        ] as const)('%s then %s is %s', (first, then, expected) => {
            expect(chain(first, then)).toBe(expected);
        });

        it('EQUAL changes nothing, RELATED leaves nothing, and no chain is stronger than a step', () => {
            for (const a of MAPPING_STRENGTHS) {
                expect(chain('EQUAL', a)).toBe(a);
                expect(chain(a, 'EQUAL')).toBe(a);
                expect(chain('RELATED', a)).toBe('RELATED');
                expect(chain(a, 'RELATED')).toBe('RELATED');
                for (const b of MAPPING_STRENGTHS) {
                    const weakest = Math.min(MAPPING_STRENGTH_RANK[a], MAPPING_STRENGTH_RANK[b]);
                    expect(MAPPING_STRENGTH_RANK[chain(a, b)]).toBeLessThanOrEqual(weakest);
                }
            }
        });

        it('agrees with every pair of small sets it could be said of', () => {
            // The table checked against what it means: over all triples of
            // non-empty subsets of four obligations, a composed claim must hold
            // of A and C whenever the two steps hold.
            const holds: Record<MappingStrengthValue, (a: number, b: number) => boolean> = {
                EQUAL: (a, b) => a === b,
                SUPERSET: (a, b) => (a & b) === b,
                SUBSET: (a, b) => (a & b) === a,
                INTERSECT: (a, b) => (a & b) !== 0,
                RELATED: () => true,
            };
            const sets = Array.from({ length: 15 }, (_, n) => n + 1);
            for (const first of MAPPING_STRENGTHS) {
                for (const then of MAPPING_STRENGTHS) {
                    const composed = chain(first, then);
                    const wrong = sets.some((a) => sets.some((b) => holds[first](a, b)
                        && sets.some((c) => holds[then](b, c) && !holds[composed](a, c))));
                    expect({ first, then, composed, wrong }).toEqual({ first, then, composed, wrong: false });
                }
            }
        });
    });

    // ─── Direct Mapping Resolution ───────────────────────────────
    describe('Direct mapping resolution', () => {
        it('resolves direct (depth=1) mappings from A.5.1', async () => {
            const result = await resolveMapping(
                { sourceRequirementId: 'req-a51', maxDepth: 1 },
                testLoader,
            );

            expect(result.paths).toHaveLength(2);
            expect(result.stats.directPaths).toBe(2);
            expect(result.stats.transitivePaths).toBe(0);

            // Both should be depth 1
            expect(result.paths.every(p => p.depth === 1)).toBe(true);
            expect(result.paths.every(p => p.isDirect)).toBe(true);

            // Check target codes
            const targetCodes = result.paths.map(p => p.target.requirementCode);
            expect(targetCodes).toContain('GV.OC-01');
            expect(targetCodes).toContain('GV.RM-01');
        });

        it('resolves single direct mapping from A.5.2', async () => {
            const result = await resolveMapping(
                { sourceRequirementId: 'req-a52', maxDepth: 1 },
                testLoader,
            );

            expect(result.paths).toHaveLength(1);
            expect(result.paths[0].target.requirementCode).toBe('GV.RR-01');
            expect(result.paths[0].effectiveStrength).toBe('INTERSECT');
        });

        it('returns empty paths for requirement with no mappings', async () => {
            const result = await resolveMapping(
                { sourceRequirementId: 'nonexistent', maxDepth: 1 },
                testLoader,
            );

            expect(result.paths).toHaveLength(0);
            expect(result.stats.totalPaths).toBe(0);
            expect(result.source.requirementId).toBe('nonexistent');
        });

        it('populates source info from discovered edges', async () => {
            const result = await resolveMapping(
                { sourceRequirementId: 'req-a51', maxDepth: 1 },
                testLoader,
            );

            expect(result.source.requirementId).toBe('req-a51');
            expect(result.source.requirementCode).toBe('A.5.1');
            expect(result.source.frameworkKey).toBe('ISO27001');
        });
    });

    // ─── Transitive Mapping Resolution ───────────────────────────
    describe('Transitive mapping resolution', () => {
        it('discovers transitive mappings: ISO → NIST → SOC2', async () => {
            const result = await resolveMapping(
                { sourceRequirementId: 'req-a51', maxDepth: 3 },
                testLoader,
            );

            // Direct: GV.OC-01, GV.RM-01
            // Transitive: CC1 (via GV.OC-01)
            expect(result.paths).toHaveLength(3);
            expect(result.stats.directPaths).toBe(2);
            expect(result.stats.transitivePaths).toBe(1);
        });

        it('computes effective strength for transitive paths', async () => {
            const result = await resolveMapping(
                { sourceRequirementId: 'req-a51', maxDepth: 3 },
                testLoader,
            );

            // Find the transitive path to CC1
            const cc1Path = result.paths.find(p => p.target.requirementCode === 'CC1');
            expect(cc1Path).toBeDefined();
            expect(cc1Path!.depth).toBe(2);
            expect(cc1Path!.isDirect).toBe(false);
            // EQUAL then RELATED = RELATED
            expect(cc1Path!.effectiveStrength).toBe('RELATED');
            expect(cc1Path!.edges).toHaveLength(2);
        });

        it('transitive path from A.5.2: ISO → NIST → SOC2', async () => {
            const result = await resolveMapping(
                { sourceRequirementId: 'req-a52', maxDepth: 3 },
                testLoader,
            );

            // Direct: GV.RR-01
            // Transitive: CC5 (via GV.RR-01)
            expect(result.paths).toHaveLength(2);
            const cc5Path = result.paths.find(p => p.target.requirementCode === 'CC5');
            expect(cc5Path).toBeDefined();
            // INTERSECT then SUPERSET: A.5.2 shares something with a
            // requirement that is broader than CC5, which need not be the
            // part CC5 asks for. (Read INTERSECT while a chain took its
            // weakest step; owner decision 2026-12-24.)
            expect(cc5Path!.effectiveStrength).toBe('RELATED');
        });

        it('includes full edge chain in transitive paths', async () => {
            const result = await resolveMapping(
                { sourceRequirementId: 'req-a51', maxDepth: 3 },
                testLoader,
            );

            const cc1Path = result.paths.find(p => p.target.requirementCode === 'CC1');
            expect(cc1Path!.edges).toHaveLength(2);
            expect(cc1Path!.edges[0].source.requirementCode).toBe('A.5.1');
            expect(cc1Path!.edges[0].target.requirementCode).toBe('GV.OC-01');
            expect(cc1Path!.edges[1].source.requirementCode).toBe('GV.OC-01');
            expect(cc1Path!.edges[1].target.requirementCode).toBe('CC1');
        });
    });

    // ─── Depth Limiting ──────────────────────────────────────────
    describe('Depth limiting', () => {
        it('limits traversal to maxDepth=1 (direct only)', async () => {
            const result = await resolveMapping(
                { sourceRequirementId: 'req-a51', maxDepth: 1 },
                testLoader,
            );

            expect(result.paths.every(p => p.depth === 1)).toBe(true);
            expect(result.config.maxDepth).toBe(1);
        });

        it('limits traversal to maxDepth=2 (one transitive hop)', async () => {
            const result = await resolveMapping(
                { sourceRequirementId: 'req-a51', maxDepth: 2 },
                testLoader,
            );

            // Direct (2) + CC1 via GV.OC-01 (depth=2)
            expect(result.paths).toHaveLength(3);
            expect(result.paths.every(p => p.depth <= 2)).toBe(true);
        });

        it('uses DEFAULT_MAX_DEPTH when not specified', async () => {
            const result = await resolveMapping(
                { sourceRequirementId: 'req-a51' },
                testLoader,
            );

            expect(result.config.maxDepth).toBe(DEFAULT_MAX_DEPTH);
        });

        it('clamps maxDepth to ABSOLUTE_MAX_DEPTH', async () => {
            const result = await resolveMapping(
                { sourceRequirementId: 'req-a51', maxDepth: 999 },
                testLoader,
            );

            expect(result.config.maxDepth).toBe(ABSOLUTE_MAX_DEPTH);
        });

        it('clamps maxDepth to minimum of 1', async () => {
            const result = await resolveMapping(
                { sourceRequirementId: 'req-a51', maxDepth: 0 },
                testLoader,
            );

            expect(result.config.maxDepth).toBe(1);
        });
    });

    // ─── Cycle Detection ─────────────────────────────────────────
    describe('Cycle detection', () => {
        it('does not loop on cyclical edges (CC1 → GV.OC-01 → CC1)', async () => {
            // CC1 maps back to GV.OC-01 which was already visited via A.5.1
            const result = await resolveMapping(
                { sourceRequirementId: 'req-a51', maxDepth: 10 },
                testLoader,
            );

            // Should NOT contain infinite paths — just the 3 reachable nodes
            // (GV.OC-01, GV.RM-01, CC1) — GV.OC-01 won't be re-expanded via CC1
            expect(result.paths.length).toBeLessThanOrEqual(3);

            // Verify no duplicate target requirement IDs
            const targetIds = result.paths.map(p => p.target.requirementId);
            const uniqueTargetIds = new Set(targetIds);
            expect(targetIds.length).toBe(uniqueTargetIds.size);
        });

        it('handles self-referential edges safely', async () => {
            const selfRefLoader: MappingEdgeLoader = async (id) => {
                if (id === 'req-self') {
                    return [makeEdge('eself', 
                        { reqId: 'req-self', code: 'SELF', title: 'Self', fwKey: 'F1', fwName: 'F1' },
                        { reqId: 'req-self', code: 'SELF', title: 'Self', fwKey: 'F1', fwName: 'F1' },
                        'EQUAL',
                    )];
                }
                return [];
            };

            const result = await resolveMapping(
                { sourceRequirementId: 'req-self', maxDepth: 5 },
                selfRefLoader,
            );

            // Self-reference should be skipped (source is in visited set)
            expect(result.paths).toHaveLength(0);
        });

        it('terminates on tight 2-node cycle', async () => {
            const cycleLoader: MappingEdgeLoader = async (id) => {
                if (id === 'req-a') {
                    return [makeEdge('ec1',
                        { reqId: 'req-a', code: 'A', title: 'Node A', fwKey: 'F1', fwName: 'F1' },
                        { reqId: 'req-b', code: 'B', title: 'Node B', fwKey: 'F2', fwName: 'F2' },
                        'EQUAL',
                    )];
                }
                if (id === 'req-b') {
                    return [makeEdge('ec2',
                        { reqId: 'req-b', code: 'B', title: 'Node B', fwKey: 'F2', fwName: 'F2' },
                        { reqId: 'req-a', code: 'A', title: 'Node A', fwKey: 'F1', fwName: 'F1' },
                        'EQUAL',
                    )];
                }
                return [];
            };

            const result = await resolveMapping(
                { sourceRequirementId: 'req-a', maxDepth: 10 },
                cycleLoader,
            );

            // Only B should be in results (A is source, B→A cycle prevented)
            expect(result.paths).toHaveLength(1);
            expect(result.paths[0].target.requirementCode).toBe('B');
        });
    });

    describe('Strongest shortest path (#5305)', () => {
        // S ──RELATED──▶ X ──EQUAL──▶ T
        // S ──EQUAL────▶ Y ──EQUAL──▶ T    (and T ──EQUAL──▶ U below it)
        const node = (id: string, fw = 'F') => ({ reqId: `req-${id}`, code: id, title: id, fwKey: fw, fwName: fw });
        const S = node('S', 'SRC');
        const X = node('X', 'MID');
        const Y = node('Y', 'MID');
        const T = node('T', 'TGT');
        const U = node('U', 'TGT');
        const graph = (sFirst: 'X' | 'Y'): MappingEdgeLoader => async (id) => {
            if (id === 'req-S') {
                const toX = makeEdge('sx', S, X, 'RELATED');
                const toY = makeEdge('sy', S, Y, 'EQUAL');
                return sFirst === 'X' ? [toX, toY] : [toY, toX];
            }
            if (id === 'req-X') return [makeEdge('xt', X, T, 'EQUAL')];
            if (id === 'req-Y') return [makeEdge('yt', Y, T, 'EQUAL')];
            if (id === 'req-T') return [makeEdge('tu', T, U, 'EQUAL')];
            return [];
        };
        const pathTo = (r: Awaited<ReturnType<typeof resolveMapping>>, code: string) =>
            r.paths.find((p) => p.target.requirementCode === code);

        it.each(['X', 'Y'] as const)(
            'reaches T at EQUAL whichever edge the loader returns first (S→%s first)',
            async (first) => {
                const r = await resolveMapping({ sourceRequirementId: 'req-S', maxDepth: 3 }, graph(first));
                const t = pathTo(r, 'T');
                expect(t?.effectiveStrength).toBe('EQUAL');
                expect(t?.edges.map((e) => e.id)).toEqual(['sy', 'yt']);
                // Everything below T inherits the stronger route too.
                expect(pathTo(r, 'U')?.effectiveStrength).toBe('EQUAL');
                // One path per target, as before.
                expect(r.paths.filter((p) => p.target.requirementCode === 'T')).toHaveLength(1);
            },
        );

        it('the reported target framework filter still applies to the replaced path', async () => {
            const r = await resolveMapping(
                { sourceRequirementId: 'req-S', maxDepth: 3, targetFrameworkKeys: ['TGT'] },
                graph('X'),
            );
            expect(r.paths.map((p) => [p.target.requirementCode, p.effectiveStrength])).toEqual([
                ['T', 'EQUAL'],
                ['U', 'EQUAL'],
            ]);
        });
    });

    describe('A requirement reached by a broader and a narrower path at once', () => {
        // S ──SUPERSET──▶ X ──EQUAL──▶ M        S covers M
        // S ──SUBSET────▶ Y ──EQUAL──▶ M        S is part of M
        // M ──SUBSET──▶ N, M ──INTERSECT──▶ O
        // From M the first path is the better start for O (INTERSECT, against
        // RELATED) and the second for N (SUBSET, against INTERSECT), so the
        // walk has to follow both, whichever it met first.
        const node = (id: string) => ({ reqId: `req-${id}`, code: id, title: id, fwKey: id, fwName: id });
        const [S, X, Y, M, N, O] = ['S', 'X', 'Y', 'M', 'N', 'O'].map(node);
        const graph = (first: 'X' | 'Y', calls: string[]): MappingEdgeLoader => async (id) => {
            calls.push(id);
            if (id === 'req-S') {
                const both = [makeEdge('sx', S, X, 'SUPERSET'), makeEdge('sy', S, Y, 'SUBSET')];
                return first === 'X' ? both : both.reverse();
            }
            if (id === 'req-X') return [makeEdge('xm', X, M, 'EQUAL')];
            if (id === 'req-Y') return [makeEdge('ym', Y, M, 'EQUAL')];
            if (id === 'req-M') return [makeEdge('mn', M, N, 'SUBSET'), makeEdge('mo', M, O, 'INTERSECT')];
            return [];
        };

        it.each(['X', 'Y'] as const)('reports the stronger path and extends both (S→%s first)', async (first) => {
            const calls: string[] = [];
            const r = await resolveMapping({ sourceRequirementId: 'req-S', maxDepth: 3 }, graph(first, calls));
            const strengths = Object.fromEntries(r.paths.map((p) => [p.target.requirementCode, p.effectiveStrength]));
            expect(strengths).toEqual({ X: 'SUPERSET', Y: 'SUBSET', M: 'SUPERSET', N: 'SUBSET', O: 'INTERSECT' });
            expect(r.paths.find((p) => p.target.requirementCode === 'N')?.edges.map((e) => e.id)).toEqual(['sy', 'ym', 'mn']);
            // One path per target and one read per requirement, still.
            expect(r.paths).toHaveLength(5);
            expect(calls.filter((id) => id === 'req-M')).toHaveLength(1);
        });

        it('the minimum strength filter keeps the path that meets it', async () => {
            const r = await resolveMapping(
                { sourceRequirementId: 'req-S', maxDepth: 3, minStrength: 'SUBSET' },
                graph('X', []),
            );
            expect(r.paths.map((p) => p.target.requirementCode).sort()).toEqual(['M', 'N', 'X', 'Y']);
        });
    });

    // ─── Target Framework Filtering ──────────────────────────────
    describe('Target framework filtering', () => {
        it('filters results to specific target framework', async () => {
            const result = await resolveMapping(
                { sourceRequirementId: 'req-a51', maxDepth: 3, targetFrameworkKeys: ['SOC2'] },
                testLoader,
            );

            // Should only include CC1 (SOC2), not GV.OC-01 / GV.RM-01 (NIST)
            expect(result.paths).toHaveLength(1);
            expect(result.paths[0].target.frameworkKey).toBe('SOC2');
            expect(result.paths[0].target.requirementCode).toBe('CC1');
        });

        it('filters to multiple target frameworks', async () => {
            const result = await resolveMapping(
                { sourceRequirementId: 'req-a51', maxDepth: 3, targetFrameworkKeys: ['NIST-CSF', 'SOC2'] },
                testLoader,
            );

            expect(result.paths).toHaveLength(3);
            const frameworks = new Set(result.paths.map(p => p.target.frameworkKey));
            expect(frameworks).toEqual(new Set(['NIST-CSF', 'SOC2']));
        });

        it('returns empty when target framework has no mappings', async () => {
            const result = await resolveMapping(
                { sourceRequirementId: 'req-a51', maxDepth: 3, targetFrameworkKeys: ['NONEXISTENT'] },
                testLoader,
            );

            expect(result.paths).toHaveLength(0);
        });
    });

    // ─── Minimum Strength Filtering ──────────────────────────────
    describe('Minimum strength filtering', () => {
        it('filters by minimum effective strength', async () => {
            const result = await resolveMapping(
                { sourceRequirementId: 'req-a51', maxDepth: 3, minStrength: 'SUBSET' },
                testLoader,
            );

            // EQUAL-ranked GV.OC-01 (rank 5) ✓
            // SUBSET-ranked GV.RM-01 (rank 3) ✓
            // RELATED-ranked CC1 (rank 1) ✗ (below SUBSET threshold of rank 3)
            expect(result.paths).toHaveLength(2);
            expect(result.paths.every(p => p.effectiveStrengthRank >= 3)).toBe(true);
        });

        it('EQUAL minimum filters to only equivalent mappings', async () => {
            const result = await resolveMapping(
                { sourceRequirementId: 'req-a51', maxDepth: 3, minStrength: 'EQUAL' },
                testLoader,
            );

            expect(result.paths).toHaveLength(1);
            expect(result.paths[0].effectiveStrength).toBe('EQUAL');
        });

        it('RELATED minimum includes everything', async () => {
            const result = await resolveMapping(
                { sourceRequirementId: 'req-a51', maxDepth: 3, minStrength: 'RELATED' },
                testLoader,
            );

            expect(result.paths).toHaveLength(3);
        });
    });

    // ─── Deterministic Output Order ──────────────────────────────
    describe('Deterministic output', () => {
        it('orders by depth ascending, then strength descending, then code alphabetically', async () => {
            const result = await resolveMapping(
                { sourceRequirementId: 'req-a51', maxDepth: 3 },
                testLoader,
            );

            // Depth 1: GV.OC-01 (EQUAL, rank 5), GV.RM-01 (SUBSET, rank 3)
            // Depth 2: CC1 (RELATED, rank 1)
            expect(result.paths[0].target.requirementCode).toBe('GV.OC-01');
            expect(result.paths[0].effectiveStrength).toBe('EQUAL');
            expect(result.paths[1].target.requirementCode).toBe('GV.RM-01');
            expect(result.paths[1].effectiveStrength).toBe('SUBSET');
            expect(result.paths[2].target.requirementCode).toBe('CC1');
            expect(result.paths[2].effectiveStrength).toBe('RELATED');
        });

        it('produces identical output on repeated runs', async () => {
            const r1 = await resolveMapping(
                { sourceRequirementId: 'req-a51', maxDepth: 3 },
                testLoader,
            );
            const r2 = await resolveMapping(
                { sourceRequirementId: 'req-a51', maxDepth: 3 },
                testLoader,
            );

            expect(r1.paths.length).toBe(r2.paths.length);
            for (let i = 0; i < r1.paths.length; i++) {
                expect(r1.paths[i].target.requirementCode).toBe(r2.paths[i].target.requirementCode);
                expect(r1.paths[i].effectiveStrength).toBe(r2.paths[i].effectiveStrength);
                expect(r1.paths[i].depth).toBe(r2.paths[i].depth);
            }
        });
    });

    // ─── Statistics ──────────────────────────────────────────────
    describe('Statistics', () => {
        it('computes correct summary statistics', async () => {
            const result = await resolveMapping(
                { sourceRequirementId: 'req-a51', maxDepth: 3 },
                testLoader,
            );

            expect(result.stats.totalPaths).toBe(3);
            expect(result.stats.directPaths).toBe(2);
            expect(result.stats.transitivePaths).toBe(1);
            expect(result.stats.maxDepthReached).toBe(2);
            expect(result.stats.uniqueTargetRequirements).toBe(3);
            expect(result.stats.uniqueTargetFrameworks).toBe(2); // NIST + SOC2
        });

        it('reports zero stats for no-match query', async () => {
            const result = await resolveMapping(
                { sourceRequirementId: 'nonexistent' },
                testLoader,
            );

            expect(result.stats.totalPaths).toBe(0);
            expect(result.stats.directPaths).toBe(0);
            expect(result.stats.maxDepthReached).toBe(0);
        });
    });

    // ─── Batch Resolution ────────────────────────────────────────
    describe('Batch resolution', () => {
        it('resolves multiple source requirements in batch', async () => {
            const results = await resolveMappingBatch([
                { sourceRequirementId: 'req-a51', maxDepth: 1 },
                { sourceRequirementId: 'req-a52', maxDepth: 1 },
            ], testLoader);

            expect(results).toHaveLength(2);
            expect(results[0].source.requirementCode).toBe('A.5.1');
            expect(results[0].paths).toHaveLength(2);
            expect(results[1].source.requirementCode).toBe('A.5.2');
            expect(results[1].paths).toHaveLength(1);
        });
    });

    // ─── Edge Cases ──────────────────────────────────────────────
    describe('Edge cases', () => {
        it('handles empty edge loader', async () => {
            const result = await resolveMapping(
                { sourceRequirementId: 'anything' },
                emptyLoader,
            );

            expect(result.paths).toHaveLength(0);
            expect(result.source.requirementCode).toBe('<unknown>');
        });

        it('config captures null target framework keys when not specified', async () => {
            const result = await resolveMapping(
                { sourceRequirementId: 'req-a51' },
                testLoader,
            );

            expect(result.config.targetFrameworkKeys).toBeNull();
            expect(result.config.minStrength).toBeNull();
        });

        it('handles wide fan-out without blowup', async () => {
            // Create a loader that returns 50 outgoing edges per node
            const wideLoader: MappingEdgeLoader = async (id) => {
                if (!id.startsWith('req-root')) return [];
                return Array.from({ length: 50 }, (_, i) =>
                    makeEdge(`wide-${i}`,
                        { reqId: id, code: 'ROOT', title: 'Root', fwKey: 'F1', fwName: 'F1' },
                        { reqId: `req-leaf-${i}`, code: `LEAF-${i}`, title: `Leaf ${i}`, fwKey: 'F2', fwName: 'F2' },
                        'RELATED',
                    )
                );
            };

            const result = await resolveMapping(
                { sourceRequirementId: 'req-root', maxDepth: 1 },
                wideLoader,
            );

            expect(result.paths).toHaveLength(50);
        });
    });

    // ─── The depth bound says whether it hid anything ────────────
    describe('stats.depthLimited', () => {
        // A chain C0 → C1 → … → C<length>, one edge a hop, alternating
        // framework so the framework filter has something to exclude.
        const chainNode = (i: number) => ({
            reqId: `req-c${i}`,
            code: `C${i}`,
            title: `Chain ${i}`,
            fwKey: i % 2 === 0 ? 'EVEN' : 'ODD',
            fwName: i % 2 === 0 ? 'Even' : 'Odd',
        });

        /**
         * A loader over a chain of `length` edges that counts its calls. The
         * edge out of `C<weakFrom>` (when given) is RELATED, every other EQUAL.
         */
        function countingChain(length: number, opts: { weakFrom?: number } = {}) {
            const calls: string[] = [];
            const loader: MappingEdgeLoader = async (id) => {
                calls.push(id);
                const i = Number(id.replace('req-c', ''));
                if (!Number.isInteger(i) || i >= length) return [];
                return [makeEdge(`c${i}`, chainNode(i), chainNode(i + 1), i === opts.weakFrom ? 'RELATED' : 'EQUAL')];
            };
            return { loader, calls };
        }

        it('is TRUE when the chain is one edge longer than maxDepth, at one extra loader call', async () => {
            const { loader, calls } = countingChain(3);
            const result = await resolveMapping({ sourceRequirementId: 'req-c0', maxDepth: 2 }, loader);

            expect(result.paths.map((p) => p.target.requirementCode)).toEqual(['C1', 'C2']);
            expect(result.stats.depthLimited).toBe(true);
            // C0 and C1 expanded (N = 2), then ONE probe of C2, the node at the bound.
            expect(calls).toEqual(['req-c0', 'req-c1', 'req-c2']);
        });

        it('is FALSE when the chain ends exactly at maxDepth — the probe runs and finds nothing', async () => {
            const { loader, calls } = countingChain(2);
            const result = await resolveMapping({ sourceRequirementId: 'req-c0', maxDepth: 2 }, loader);

            expect(result.paths).toHaveLength(2);
            expect(result.stats.depthLimited).toBe(false);
            expect(calls).toEqual(['req-c0', 'req-c1', 'req-c2']);
        });

        it('makes no extra loader call when the walk never reached maxDepth', async () => {
            const { loader, calls } = countingChain(1);
            const result = await resolveMapping({ sourceRequirementId: 'req-c0', maxDepth: 3 }, loader);

            expect(result.paths).toHaveLength(1);
            expect(result.stats.depthLimited).toBe(false);
            // C0 expanded, C1 expanded (found nothing): N = 2, and no probe.
            expect(calls).toEqual(['req-c0', 'req-c1']);
        });

        it('is FALSE when the only edge past the bound fails the minimum strength', async () => {
            // C2 → C3 is RELATED; the walk asks for INTERSECT or better.
            const { loader, calls } = countingChain(3, { weakFrom: 2 });
            const result = await resolveMapping(
                { sourceRequirementId: 'req-c0', maxDepth: 2, minStrength: 'INTERSECT' },
                loader,
            );

            expect(result.paths).toHaveLength(2);
            expect(result.stats.depthLimited).toBe(false);
            expect(calls).toHaveLength(3);
        });

        it('is TRUE under a minimum strength the edge past the bound meets — the filter is not a blanket no', async () => {
            const { loader } = countingChain(3);
            const result = await resolveMapping(
                { sourceRequirementId: 'req-c0', maxDepth: 2, minStrength: 'INTERSECT' },
                loader,
            );
            expect(result.paths).toHaveLength(2);
            expect(result.stats.depthLimited).toBe(true);
        });

        it('is FALSE when the only edge past the bound lands outside the target frameworks', async () => {
            // C3 is in ODD; the walk asks for EVEN targets only.
            const { loader } = countingChain(3);
            const result = await resolveMapping(
                { sourceRequirementId: 'req-c0', maxDepth: 2, targetFrameworkKeys: ['EVEN'] },
                loader,
            );
            expect(result.stats.depthLimited).toBe(false);

            const odd = await resolveMapping(
                { sourceRequirementId: 'req-c0', maxDepth: 2, targetFrameworkKeys: ['ODD'] },
                loader,
            );
            expect(odd.stats.depthLimited).toBe(true);
        });

        it('reads the nodes at the bound a few at a time, never all at once', async () => {
            // One root fanning out to 60 requirements at the bound: the probe
            // used to load all 60 together, against a pool of 25.
            const root = { reqId: 'req-root', code: 'ROOT', title: 'Root', fwKey: 'R', fwName: 'R' };
            const leaves = Array.from({ length: 60 }, (_, i) => ({
                reqId: `req-l${i}`, code: `L${i}`, title: `Leaf ${i}`, fwKey: 'L', fwName: 'L',
            }));
            let inFlight = 0;
            let peak = 0;
            const loader: MappingEdgeLoader = async (id) => {
                inFlight++;
                peak = Math.max(peak, inFlight);
                await new Promise((resolve) => setImmediate(resolve));
                inFlight--;
                return id === 'req-root' ? leaves.map((l, i) => makeEdge(`r${i}`, root, l, 'EQUAL')) : [];
            };
            const result = await resolveMapping({ sourceRequirementId: 'req-root', maxDepth: 1 }, loader);
            expect(result.paths).toHaveLength(60);
            expect(peak).toBeLessThanOrEqual(10);
        });

        it('is FALSE when the edge past the bound returns to a requirement already reached', async () => {
            // C2 → C1: a cycle, not a route the bound cut off.
            const calls: string[] = [];
            const loader: MappingEdgeLoader = async (id) => {
                calls.push(id);
                if (id === 'req-c0') return [makeEdge('a', chainNode(0), chainNode(1), 'EQUAL')];
                if (id === 'req-c1') return [makeEdge('b', chainNode(1), chainNode(2), 'EQUAL')];
                if (id === 'req-c2') return [makeEdge('c', chainNode(2), chainNode(1), 'EQUAL')];
                return [];
            };
            const result = await resolveMapping({ sourceRequirementId: 'req-c0', maxDepth: 2 }, loader);
            expect(result.stats.depthLimited).toBe(false);
            expect(calls).toEqual(['req-c0', 'req-c1', 'req-c2']);
        });
    });
});
