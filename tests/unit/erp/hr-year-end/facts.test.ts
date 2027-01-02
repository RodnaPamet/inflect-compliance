/** What a person types for somebody's year, and the answers the year's usecases share (Inflect Business P32.3). */
import { cleanFacts } from '@/app-layer/usecases/erp/hr/year-end/facts';
import { asYearRefusal, assertFormPublished, requireAccepted, requireYear, rulesOrRefuse, storedJson, yearDigest } from '@/app-layer/usecases/erp/hr/year-end/guards';
import type { YearFacts } from '@/lib/erp/hr/year-end/contract';

const facts = (more: Partial<YearFacts> = {}): YearFacts => ({
    firstName: ' Синтетична ', middleName: '', familyName: "О'Тест", mainEmployer: true, statementReference: 'SYN-1', debts: null, debtsPaperOn: null, capacity: null, insurance: null, lifeHealth: null, retirement: null, donations: null,
    children: null, disabledChildren: null, otherEmployers: [], untaxed: [], typedReliefs: null, sickPay: null, rounding: null, ...more,
});
const other = { employerId: '123456786', name: 'Synthetic', taxableMinor: 1, contributionsMinor: 0, abroadMinor: 0, taxMinor: 0, capacityMinor: 0, insuranceMinor: 0, lifeHealthMinor: 0, reference: 'SYN-2' };
const reasonOf = (act: () => unknown): { reason?: string; field?: string } | null => {
    try { act(); return null; } catch (e) { return (e as { details?: { reason?: string; field?: string } }).details ?? {}; }
};

describe('typed facts', () => {
    it('keeps a name as written, and drops a relief of nothing', () => {
        const f = cleanFacts(facts({ insurance: { amountMinor: 0, paperOn: null }, donations: { amounts: { '01': 0, '02': 0, '03': 0 }, paperOn: null }, untaxed: [{ code: '109', amountMinor: 0 }] }));
        expect(f).toMatchObject({ firstName: 'Синтетична', familyName: "О'Тест", insurance: null, donations: null, untaxed: [] });
    });
    it.each<[string, Partial<YearFacts>]>([
        ['firstName', { firstName: '' }],
        ['familyName', { familyName: 'Тест 2' }],
        ['insurance', { insurance: { amountMinor: -1, paperOn: null } }],
        ['insurance', { insurance: { amountMinor: 1.5, paperOn: null } }],
        ['insurance', { insurance: { amountMinor: 1, paperOn: '2026-02-30' } }],
        ['children', { children: { count: 0, paperOn: null } }],
        ['disabledChildren', { disabledChildren: { count: 21, paperOn: null } }],
        ['otherEmployers', { otherEmployers: [{ ...other, employerId: 'BG123' }] }],
        ['otherEmployers', { otherEmployers: [{ ...other, name: ' ' }] }],
    ])('refuses %s', (field, more) => {
        expect(reasonOf(() => cleanFacts(facts(more)))).toMatchObject({ field });
    });
});

describe('what the year\'s usecases share', () => {
    it('holds no amounts and no form for a year nobody published them for', () => {
        expect(requireYear(2026)).toBe(2026);
        for (const year of [2025, 2026.5, '2026']) expect(reasonOf(() => requireYear(year))).toMatchObject({ field: 'taxYear' });
        expect(reasonOf(() => rulesOrRefuse(2030))).toMatchObject({ reason: 'ERP_YEAR_RULES_MISSING' });
        expect(reasonOf(() => assertFormPublished(2026))).toBeNull();
        expect(reasonOf(() => assertFormPublished(2027))).toMatchObject({ reason: 'ERP_YEAR_FORM_NOT_PUBLISHED' });
    });
    it('takes every warning by name, no more and no less', () => {
        expect(requireAccepted(['B', 'A', 'A'], ['A', 'B'])).toEqual(['A', 'B']);
        for (const asked of [['A'], ['A', 'B', 'C']]) expect(reasonOf(() => requireAccepted(asked, ['A', 'B']))).toMatchObject({ reason: 'ERP_YEAR_WARNINGS_NOT_ACCEPTED' });
    });
    it('reads the database\'s refusal by its name, and passes on what it does not know', async () => {
        await expect(asYearRefusal(() => Promise.reject(new Error('ERP_YEAR_FIXED: an approved record')))).rejects.toMatchObject({ details: { reason: 'ERP_YEAR_FIXED' } });
        await expect(asYearRefusal(() => Promise.reject(new Error('connection lost')))).rejects.toThrow('connection lost');
    });
    it('tells two records apart by a hash of what they say, whatever the order of its parts', () => {
        expect(yearDigest('settlement', { a: 1, b: 2 })).toBe(yearDigest('settlement', { b: 2, a: 1 }));
        expect(yearDigest('settlement', { a: 1 })).not.toBe(yearDigest('statement', { a: 1 }));
        expect(reasonOf(() => storedJson('{'))).toMatchObject({ reason: 'ERP_YEAR_CONTENT_ALTERED' });
    });
});
