/** When a year's return may be corrected, and on which form it may be filed (Inflect Business P19). */
import { citPacketService as service } from '@/app-layer/usecases/erp/cit/packet';
import { cleanTaxYear, requireCitRules } from '@/app-layer/usecases/erp/cit/support';

const reason = (basis: ReturnType<typeof service.correctionBasis>) => (typeof basis === 'string' ? basis : basis.reason);

describe('the corporate-tax return of a year', () => {
    it.each([
        ['2027-06-30', 0, 'REPLACE_BEFORE_DEADLINE'],
        ['2027-06-30', 3, 'REPLACE_BEFORE_DEADLINE'],
        ['2027-07-01', 0, 'STATUTORY_CORRECTION'],
        ['2027-09-30', 0, 'STATUTORY_CORRECTION'],
        // One correction by itself; the next is a written notice.
        ['2027-09-30', 1, 'WRITTEN_NOTICE'],
        ['2027-10-01', 0, 'WRITTEN_NOTICE'],
        ['2031-12-31', 0, 'WRITTEN_NOTICE'],
        ['2032-01-01', 0, 'ERP_CIT_TOO_OLD'],
    ])('on %s after %i corrections is %s', (today, corrections, expected) => {
        expect(reason(service.correctionBasis('2026', today, corrections))).toBe(expected);
    });

    it('moves the September deadline to the next working day', () => {
        // 30 September 2028 is a Saturday.
        expect(reason(service.correctionBasis('2027', '2028-10-02', 0))).toBe('STATUTORY_CORRECTION');
        expect(reason(service.correctionBasis('2027', '2028-10-03', 0))).toBe('WRITTEN_NOTICE');
    });

    it('hands off only a year whose form the agency published', () => {
        expect(service.handoffRefusal('2025')).toBeNull();
        expect(service.handoffRefusal('2026')).toMatchObject({ reason: 'ERP_CIT_FORM_NOT_PUBLISHED' });
    });

    it('takes a year it has rules for, and names what is wrong with another', () => {
        expect(requireCitRules(cleanTaxYear(2026)).currency).toBe('EUR');
        for (const wrong of ['2026', 2026.5, 1999, 2101, null]) {
            expect(() => cleanTaxYear(wrong)).toThrow(expect.objectContaining({ details: { reason: 'ERP_FIELD_INVALID', field: 'taxYear' } }));
        }
        expect(() => requireCitRules(2100)).toThrow(expect.objectContaining({ details: { reason: 'ERP_FILING_NO_RULES', periodLabel: '2100' } }));
    });
});
