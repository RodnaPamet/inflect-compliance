/** P27 — who writes in an area of a company's books, and when ERP may act. */
import { ERP_AREA_STATES, areaRefusal, type ErpAreaFacts } from '@/lib/erp/cutover/areas';

const facts = (over: Partial<ErpAreaFacts> = {}): ErpAreaFacts => ({ rehearsal: false, area: { domainState: 'NATIVE', nativeFrom: '2027-01-01' }, today: '2027-01-01', ...over });

describe('an area has one writer', () => {
    it('lets ERP act from the first day of a native area, and not a day before', () => {
        expect(areaRefusal(facts(), 'SEND')).toBeNull();
        expect(areaRefusal(facts({ today: '2026-12-31' }), 'ISSUE')).toBe('ERP_AUTHORITY_NOT_YET');
    });

    it('leaves the former system the writer in every other state, and nobody while the records move', () => {
        const answers = [...ERP_AREA_STATES, 'SOMETHING_NEW'].map((domainState) => areaRefusal(facts({ area: { domainState, nativeFrom: '2020-01-01' } }), 'ISSUE'));
        expect(answers).toEqual(['ERP_AUTHORITY_EXTERNAL', 'ERP_CUTOVER_FROZEN', null, 'ERP_AUTHORITY_EXTERNAL', 'ERP_AUTHORITY_EXTERNAL', 'ERP_AUTHORITY_EXTERNAL']);
        expect(areaRefusal(facts({ area: null }), 'ISSUE')).toBe('ERP_AUTHORITY_EXTERNAL');
        expect(areaRefusal(facts({ area: { domainState: 'NATIVE', nativeFrom: null } }), 'ISSUE')).toBe('ERP_AUTHORITY_EXTERNAL');
    });

    it('lets a rehearsal write its own papers and send none', () => {
        expect(areaRefusal(facts({ rehearsal: true, area: null }), 'ISSUE')).toBeNull();
        expect(areaRefusal(facts({ rehearsal: true }), 'SEND')).toBe('ERP_REHEARSAL_WORKSPACE');
    });
});
