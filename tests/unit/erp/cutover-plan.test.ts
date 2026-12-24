/** P27.3 — what moving a company to ERP takes: its lines, its signatures and what is compared when an area starts. */
import { ERP_AREAS } from '@/lib/erp/cutover/areas';
import {
    ERP_CUTOVER_DRILLS, ERP_CUTOVER_FILING_DRILLS, ERP_FIGURE_SECTIONS, capacitiesFor, certificateMonths, cutoverDayRefusal, cutoverLines, cutoverServices,
    firstCloseDay, isLastNumber, isSystemCode, mayCloseAreas, movedSections, notNeededAllowed, sectionsToCompare, type ErpFigures,
} from '@/lib/erp/cutover/plan';

const codes = (over: Partial<Parameters<typeof cutoverLines>[0]> = {}) =>
    cutoverLines({ areas: ERP_AREAS, withCrm: false, formerSystem: true, services: ['VAT_RETURN'], ...over }).map((l) => (l.itemSubject ? `${l.itemCode}:${l.itemSubject}` : l.itemCode));

describe('the day of a cutover', () => {
    it('is the first of a month for sales and payroll, and any day for the rest', () => {
        expect(cutoverDayRefusal('2026-06-15', ['STOCK', 'PAYMENTS', 'FILINGS'])).toBeNull();
        expect(cutoverDayRefusal('2026-06-15', ['STOCK', 'SALES'])).toBe('ERP_CUTOVER_MONTH_START');
        expect(cutoverDayRefusal('2026-06-15', ['PAYROLL'])).toBe('ERP_CUTOVER_MONTH_START');
        expect(cutoverDayRefusal('2026-06-01', ERP_AREAS)).toBeNull();
    });

    it('is compared with one of the three months before it, across a year end too', () => {
        expect(certificateMonths('2027-02-01')).toEqual(['2027-01', '2026-12', '2026-11']);
        expect(firstCloseDay('2026-12-15')).toBe('2027-01-01');
    });
});

describe('the checklist', () => {
    it('has a line for each thing the areas need, once', () => {
        const all = codes({ withCrm: true });
        expect(new Set(all).size).toBe(all.length);
        expect(all).toEqual(expect.arrayContaining(['MIGRATION_ACCEPTED', 'NUMBERS_CONTINUE', 'SERVICE_SIGN_OFF:VAT_RETURN', 'DEADLINE_OWNER:VAT_RETURN', 'CRM_HANDOFF', 'CRM_DISCONNECT', 'DRILL:NAP_OUTAGE']));
        const stock = codes({ areas: ['STOCK'], services: [], formerSystem: false });
        expect(stock.filter((c) => c.startsWith('DRILL:'))).toEqual(ERP_CUTOVER_DRILLS.map((d) => `DRILL:${d}`));
        for (const gone of ['MIGRATION_ACCEPTED', 'NUMBERS_CONTINUE', 'CRM_HANDOFF']) expect(stock).not.toContain(gone);
        expect(codes({ areas: ['PAYROLL'] }).filter((c) => c.startsWith('DRILL:'))).toHaveLength(ERP_CUTOVER_DRILLS.length + ERP_CUTOVER_FILING_DRILLS.length);
    });

    it('answers for the tax services of its own areas only', () => {
        expect(cutoverServices(['FILINGS'], { vatRegistered: true, named: ['SAF_T', 'EMPLOYMENT_REGISTER', 'SOMETHING_ELSE'] })).toEqual(['VAT_RETURN', 'CIT_ANNUAL_RETURN', 'SAF_T']);
        expect(cutoverServices(['PAYROLL'], { vatRegistered: true, named: [] })).toEqual(['SOCIAL_INSURANCE_DECLARATION', 'EMPLOYMENT_REGISTER']);
        expect(cutoverServices(['SALES', 'STOCK'], { vatRegistered: true, named: ['VAT_RETURN'] })).toEqual([]);
    });

    it('lets nobody answer what the records say, nor skip a line a former system left behind', () => {
        expect(isSystemCode('EFFECTS_SETTLED')).toBe(true);
        expect(isSystemCode('BACKUP_RUNNING')).toBe(false);
        expect(notNeededAllowed('PARALLEL_CERTIFIED', true)).toBe(false);
        expect(notNeededAllowed('PARALLEL_CERTIFIED', false)).toBe(true);
        expect(notNeededAllowed('EFFECTS_SETTLED', false)).toBe(false);
    });

    it('takes a last number of up to ten digits', () => {
        expect([0, 9_999_999_999].every(isLastNumber)).toBe(true);
        expect([-1, 1.5, 10_000_000_000, '7', null, Number.NaN].some(isLastNumber)).toBe(false);
    });
});

describe('who signs and what is compared', () => {
    it('asks payroll and treasury only where they are moved', () => {
        expect(capacitiesFor(ERP_AREAS)).toHaveLength(7);
        expect(capacitiesFor(['SALES'])).toEqual(['OWNER', 'CONTROLLER', 'ACCOUNTANT', 'OPERATIONS_LEAD', 'SECURITY_LEAD']);
    });

    it('compares everything while the book stands still, and one part once ERP works in it', () => {
        const figures = Object.fromEntries(ERP_FIGURE_SECTIONS.map((s) => [s, { count: 1, last: 'a' }])) as ErpFigures;
        const later: ErpFigures = { ...figures, ledger: { last: 'a', count: 2 }, payroll: { last: 'a', count: 1 } };
        // The order of the names inside a part says nothing.
        expect(movedSections(figures, later, sectionsToCompare('SALES', true, ERP_AREAS))).toEqual(['ledger']);
        expect(movedSections(figures, later, sectionsToCompare('SALES', false, ERP_AREAS))).toEqual([]);
        expect(movedSections({}, later, sectionsToCompare('SALES', false, ERP_AREAS))).toEqual(['numbering']);
    });

    it('compares what the warehouses hold and sent out only where the stock changes over too', () => {
        const only = sectionsToCompare('SALES', true, ['SALES', 'PAYMENTS']);
        expect(ERP_FIGURE_SECTIONS.filter((s) => !only.includes(s))).toEqual(['dispatches', 'stock']);
        expect(sectionsToCompare('SALES', true, ['SALES', 'STOCK'])).toEqual(ERP_FIGURE_SECTIONS);
    });

    it('closes only when nothing waits and ERP kept an area', () => {
        expect(mayCloseAreas(['NATIVE', 'RETURNED', 'ABANDONED'])).toBe(true);
        expect(mayCloseAreas(['NATIVE', 'FROZEN'])).toBe(false);
        expect(mayCloseAreas(['RETURNED'])).toBe(false);
        expect(mayCloseAreas([])).toBe(false);
    });
});
