/**
 * What `compareCoverage` says of the cases a replay meets only by chance. The
 * replay itself (tests/integration/coverage-over-time.test.ts) holds the
 * figures to the product's own at the time.
 */
import { NIS2_FAMILY_URN } from '@/app-layer/domain/mapping-report-alignment';
import type { FamilyRequirementAliases } from '@/app-layer/services/framework-representation-aliases';
import { compareCoverage, type CoverageCatalogue, type CoverageFacts } from '@/app-layer/services/coverage-over-time';

const OWN = 'urn:own';
const OTHER = 'urn:other';
const AT = [new Date('2027-01-10T23:59:59.999Z'), new Date('2027-01-20T23:59:59.999Z')] as const;

/** R1 has a twin row, R1b, in the framework's other representation. */
const catalogue: CoverageCatalogue = {
    family: OWN,
    requirements: [{ id: 'R1', code: '1' }, { id: 'R2', code: '2' }],
    aliases: { lookupIds: ['R1', 'R1b', 'R2'], toOwnRequirementId: new Map([['R1', 'R1'], ['R1b', 'R1'], ['R2', 'R2']]) } satisfies FamilyRequirementAliases,
    obligations: new Map([
        ['R1', { family: OWN, code: '1' }], ['R1b', { family: OWN, code: '1' }], ['R2', { family: OWN, code: '2' }],
        ['S1', { family: OTHER, code: 'S1' }],
    ]),
};
const item = (evidenceId: string, over: Partial<NonNullable<CoverageFacts['evidence']>['items'][number]> = {}) =>
    ({ evidenceId, evidenceStatus: 'APPROVED' as const, archived: false, deleted: false, expiredAt: null, ...over });
const facts = (i: 0 | 1, over: Partial<CoverageFacts> = {}): CoverageFacts =>
    ({ at: AT[i], requirementLinks: [], controls: [], mappings: [], evidence: { links: [], items: [] }, ...over });
const link = (controlId: string, requirementId: string, applicability: 'APPLICABLE' | 'NOT_APPLICABLE' | null = null) => ({ controlId, requirementId, applicability });
const control = (controlId: string, applicability: 'APPLICABLE' | 'NOT_APPLICABLE' = 'APPLICABLE') => ({ controlId, applicability });
const mapping = (strength: 'EQUAL' | 'INTERSECT' | 'RELATED') => ({ mappingId: 'm', sourceRequirementId: 'S1', targetRequirementId: 'R2', strength });

describe('coverage on two dates', () => {
    it('has no figures for a date on which nothing reached the framework, and none without a requirement', () => {
        const held = { requirementLinks: [link('c', 'R1')], controls: [control('c')] };
        const { before, after } = compareCoverage(catalogue, facts(0), facts(1, held));
        expect(before).toBeNull();
        expect(after).toMatchObject({ total: 2, covered: 1, evidenced: 0, notCovered: 1 });
        const empty = { ...catalogue, requirements: [] };
        expect(compareCoverage(empty, facts(0, held), facts(1, held))).toEqual({ before: null, after: null, changes: [] });
    });

    it('a framework reached only through a mapping has no evidence figure: no control of its own could hold any', () => {
        const reached = { requirementLinks: [link('c', 'S1')], controls: [control('c')], mappings: [mapping('EQUAL')] };
        expect(compareCoverage(catalogue, facts(0, reached), facts(1, reached)).after).toEqual({
            total: 2, covered: 0, evidenced: null, partiallyCovered: 1, reviewNeeded: 0, notCovered: 1,
        });
    });

    it('a link moved from one representation to the other is no change', () => {
        const on = (requirementId: string) => ({ requirementLinks: [link('c', requirementId)], controls: [control('c')] });
        expect(compareCoverage(catalogue, facts(0, on('R1')), facts(1, on('R1b'))).changes).toEqual([]);
    });

    it('evidence is asked at each date: an item with an end date counts before it and not after', () => {
        const held = {
            requirementLinks: [link('c', 'R1')], controls: [control('c')],
            evidence: { links: [{ controlId: 'c', evidenceId: 'e' }], items: [item('e', { expiredAt: new Date('2027-01-15T00:00:00Z') })] },
        };
        const { changes } = compareCoverage(catalogue, facts(0, held), facts(1, held));
        expect(changes).toEqual([expect.objectContaining({ requirementId: 'R1', direction: 'DOWN', evidenceLost: [{ controlId: 'c', evidenceId: 'e', cause: 'EXPIRED' }] })]);
    });

    it('a control that went takes its evidence with it, and is named once', () => {
        const evidence = { links: [{ controlId: 'c', evidenceId: 'e' }], items: [item('e')] };
        const { changes } = compareCoverage(catalogue,
            facts(0, { requirementLinks: [link('c', 'R1')], controls: [control('c')], evidence }),
            facts(1, { controls: [control('c')], evidence }));
        expect(changes).toEqual([expect.objectContaining({ controlsRemoved: [{ controlId: 'c', cause: 'UNLINKED' }], evidenceLost: [], direction: 'DOWN' })]);
    });

    it('an override on the link decides over the control, and covering stays', () => {
        const evidence = { links: [{ controlId: 'c', evidenceId: 'e' }], items: [item('e')] };
        const { changes, after } = compareCoverage(catalogue,
            facts(0, { requirementLinks: [link('c', 'R1', 'APPLICABLE')], controls: [control('c', 'NOT_APPLICABLE')], evidence }),
            facts(1, { requirementLinks: [link('c', 'R1')], controls: [control('c', 'NOT_APPLICABLE')], evidence }));
        expect(changes).toEqual([expect.objectContaining({ applicabilityChanged: [{ controlId: 'c', applicable: false }], evidenceLost: [], direction: 'DOWN' })]);
        expect(after).toMatchObject({ covered: 1, evidenced: 0 });
    });

    it('a mapping says nothing about a requirement with a control of its own on both dates', () => {
        const held = { requirementLinks: [link('c', 'R2'), link('c', 'S1')], controls: [control('c')] };
        expect(compareCoverage(catalogue, facts(0, { ...held, mappings: [mapping('EQUAL')] }), facts(1, { ...held, mappings: [mapping('RELATED')] })).changes).toEqual([]);
    });

    describe('a mapping that starts at NIS2’s library row, with controls on its articles', () => {
        const withNis2: CoverageCatalogue = {
            ...catalogue,
            obligations: new Map([
                ...catalogue.obligations,
                ...['NIS2-RE', 'Art.23(1)', 'Art.23(2)'].map((code) => [code, { family: NIS2_FAMILY_URN, code }] as const),
            ]),
        };
        const held = (strength: 'EQUAL' | 'SUPERSET' | 'RELATED', ...on: string[]): Partial<CoverageFacts> => ({
            requirementLinks: on.map((code) => link(`c-${code}`, code)), controls: on.map((code) => control(`c-${code}`)),
            mappings: [{ mappingId: 'm', sourceRequirementId: 'NIS2-RE', targetRequirementId: 'R2', strength }],
        });
        const routes = (before: Partial<CoverageFacts>, after: Partial<CoverageFacts>) =>
            compareCoverage(withNis2, facts(0, before), facts(1, after)).changes.flatMap((c) => c.routes).map(({ from: _from, ...route }) => route);

        it('names both when a control on the row joined one on an article as the mapping changed', () => {
            // The mapping alone would have lowered this to RELATED.
            expect(routes(held('EQUAL', 'Art.23(1)'), held('SUPERSET', 'Art.23(1)')))
                .toEqual([{ before: 'SUBSET', after: 'RELATED', because: 'MAPPING', linkedCodes: ['Art.23(1)'] }]);
            expect(routes(held('EQUAL', 'Art.23(1)'), held('SUPERSET', 'Art.23(1)', 'NIS2-RE')))
                .toEqual([{ before: 'SUBSET', after: 'SUPERSET', because: 'BOTH', linkedCodes: ['Art.23(1)', 'NIS2-RE'] }]);
        });

        it('names both when the first control came on an article as the mapping changed', () => {
            expect(routes(held('EQUAL'), held('SUPERSET', 'Art.23(1)')))
                .toEqual([{ before: null, after: 'RELATED', because: 'BOTH', linkedCodes: ['Art.23(1)'] }]);
        });

        it('names the controls when they alone moved, and no article when none held any', () => {
            expect(routes(held('EQUAL', 'Art.23(2)'), held('EQUAL', 'NIS2-RE')))
                .toEqual([{ before: 'SUBSET', after: 'EQUAL', because: 'CONTROLS', linkedCodes: ['Art.23(2)', 'NIS2-RE'] }]);
            expect(routes(held('EQUAL'), held('EQUAL', 'NIS2-RE'))).toEqual([{ before: null, after: 'EQUAL', because: 'CONTROLS' }]);
        });
    });

    it('a mapping whose other end nobody holds moves nothing', () => {
        expect(compareCoverage(catalogue, facts(0, { mappings: [mapping('EQUAL')] }), facts(1, { mappings: [mapping('RELATED')] })).changes).toEqual([]);
    });

    it('evidence withheld says nothing about evidence', () => {
        const held = { requirementLinks: [link('c', 'R1')], controls: [control('c')], evidence: undefined };
        const { before, changes } = compareCoverage(catalogue, facts(0, held), facts(1, { ...held, controls: [control('c', 'NOT_APPLICABLE')] }));
        expect(before).toMatchObject({ covered: 1, evidenced: null });
        expect(changes[0]).toMatchObject({ direction: 'SAME', before: { evidenced: null }, after: { evidenced: null } });
    });
});
