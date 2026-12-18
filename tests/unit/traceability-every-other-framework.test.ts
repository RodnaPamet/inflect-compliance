/**
 * A traceability report with NO target framework: "where does this
 * requirement lead", across every framework but its own (the framework page's
 * traceability sheet).
 *
 *   1. `frameworkKeysOutsideFamily` names every key outside the family, both
 *      representations of the family excluded.
 *   2. `buildTraceabilityReport(trace, null)` keeps paths into every other
 *      framework and drops a path back into the source's own family, either
 *      representation of it.
 *   3. The depth marker is carried whatever the target.
 */
import {
    buildTraceabilityReport,
    frameworkKeysOutsideFamily,
    type FrameworkIdentityRegistry,
} from '@/app-layer/services/cross-framework-traceability';
import { resolveMapping } from '@/app-layer/services/mapping-resolution';
import type { ResolvedMappingEdge } from '@/app-layer/domain/requirement-mapping.types';

const URN = 'urn:test:family-a';
const frameworks: FrameworkIdentityRegistry = new Map([
    ['A-LIB', URN],
    ['A-SEED', URN],
    ['B', null],
    ['C', null],
]);

const node = (id: string, fw: string) => ({
    requirementId: id,
    requirementCode: `${fw}-${id}`,
    requirementTitle: `Title ${id}`,
    frameworkId: `fw-${fw}`,
    frameworkKey: fw,
    frameworkName: `Framework ${fw}`,
});

function edge(id: string, from: [string, string], to: [string, string]): ResolvedMappingEdge {
    return { id, strength: 'EQUAL', rationale: null, source: node(...from), target: node(...to) };
}

// a1 (A-LIB) → b1 (B) → a2 (A-SEED, the source's own family) ; a1 → c1 (C)
const EDGES: ResolvedMappingEdge[] = [
    edge('e1', ['a1', 'A-LIB'], ['b1', 'B']),
    edge('e2', ['b1', 'B'], ['a2', 'A-SEED']),
    edge('e3', ['a1', 'A-LIB'], ['c1', 'C']),
];
const loader = async (id: string) => EDGES.filter((e) => e.source.requirementId === id);

describe('traceability across every other framework', () => {
    it('names every framework key outside the family', () => {
        expect(frameworkKeysOutsideFamily('A-SEED', frameworks).sort()).toEqual(['B', 'C']);
        expect(frameworkKeysOutsideFamily('B', frameworks).sort()).toEqual(['A-LIB', 'A-SEED', 'C']);
    });

    it('keeps paths into other frameworks and drops a path back into the source family', async () => {
        // An unfiltered walk reaches the source's own family through B.
        const trace = await resolveMapping({ sourceRequirementId: 'a1' }, loader);
        expect(trace.paths.map((p) => p.target.frameworkKey).sort()).toEqual(['A-SEED', 'B', 'C']);

        const report = buildTraceabilityReport(trace, null, frameworks);
        expect(report.targetFrameworkKey).toBeNull();
        expect(report.findings.map((f) => f.target.frameworkKey).sort()).toEqual(['B', 'C']);
    });

    it('still reads one framework when one is named', async () => {
        const trace = await resolveMapping({ sourceRequirementId: 'a1' }, loader);
        expect(buildTraceabilityReport(trace, 'C', frameworks).findings.map((f) => f.target.frameworkKey)).toEqual(['C']);
    });

    it('carries the depth marker with no target', async () => {
        const trace = await resolveMapping({ sourceRequirementId: 'a1', maxDepth: 1 }, loader);
        expect(trace.stats.depthLimited).toBe(true);
        expect(buildTraceabilityReport(trace, null, frameworks).depthLimited).toBe(true);
    });
});
