/**
 * Two small read models of the risk pages: the matrix's "levels in use" fold
 * (one entry per highest likelihood/impact pair, ordered by likelihood then
 * impact) and the report templates' displayed text, where a stock template
 * whose description a tenant edited keeps the tenant's words.
 */
import { foldRiskLevelGroups } from '@/lib/risk-matrix/levels-in-use';
import { reportTemplateText } from '@/lib/risk-report/system-templates';

describe('foldRiskLevelGroups', () => {
    it('orders entries by likelihood, then by impact within one likelihood', () => {
        const folded = foldRiskLevelGroups([
            { likelihood: 3, impact: 5, residualLikelihood: null, residualImpact: null, count: 1 },
            { likelihood: 3, impact: 2, residualLikelihood: null, residualImpact: null, count: 2 },
            { likelihood: 1, impact: 4, residualLikelihood: null, residualImpact: null, count: 3 },
            { likelihood: 2, impact: 1, residualLikelihood: 3, residualImpact: 2, count: 4 },
        ]);
        expect(folded).toEqual([
            { likelihood: 1, impact: 4, count: 3 },
            { likelihood: 3, impact: 2, count: 6 },
            { likelihood: 3, impact: 5, count: 1 },
        ]);
    });
});

describe('reportTemplateText for a stock template with an edited description', () => {
    const t = (key: string) => `bg:${key}`;

    it('translates the stock name but keeps the tenant’s own description', () => {
        expect(
            reportTemplateText(
                { name: 'Risk Deep Dive', type: 'RISK_DEEP_DIVE', description: 'Our own words', isSystem: true },
                t,
            ),
        ).toEqual({ name: 'bg:RISK_DEEP_DIVE.name', description: 'Our own words' });
    });

    it('shows no description when the tenant cleared it', () => {
        expect(reportTemplateText({ name: 'Business Impact Analysis', type: 'BIA', isSystem: true }, t)).toEqual({
            name: 'bg:BIA.name',
            description: null,
        });
    });
});
