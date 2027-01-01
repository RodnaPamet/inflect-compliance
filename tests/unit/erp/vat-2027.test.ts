/**
 * The VAT rules of 2027: what stays, what is cited anew, and that the 2026
 * rules somebody may have reviewed keep their exact hash.
 */
import { BG_VAT_RULESET, BG_VAT_RULESET_2027, taxCodeOn } from '@/lib/erp/vat/ruleset';
import { suggestedCode } from '@/lib/erp/vat/classify';
import { taxDeadline } from '@/lib/erp/vat/deadline';
import { rulesetHash } from '@/lib/erp/vat/hash';
import messagesBg from '../../../messages/bg.json';
import messagesEn from '../../../messages/en.json';

it('the 2026 rules are the ones that were there before 2027 was added', () => {
    expect(rulesetHash(BG_VAT_RULESET)).toBe('1e053242132095b54a51b04b66d06b2a1e339b6c24a5e53bdede7ea442f70f33');
});

it('2027 keeps the codes, the 14th and the rounding, under its own hash', () => {
    expect(BG_VAT_RULESET_2027.codes).toEqual(BG_VAT_RULESET.codes);
    expect([BG_VAT_RULESET_2027.deadlineDay, BG_VAT_RULESET_2027.rounding]).toEqual([14, BG_VAT_RULESET.rounding]);
    expect(rulesetHash(BG_VAT_RULESET_2027)).not.toBe(rulesetHash(BG_VAT_RULESET));
    expect(taxCodeOn(BG_VAT_RULESET_2027, 'OUT_DOM_20', '2027-01-31')?.rateBp).toBe(2000);
});

it('January is due on Monday 15 February, because the 14th is a Sunday', () => {
    expect(taxDeadline(BG_VAT_RULESET_2027, '2027-01')).toMatchObject({ nominalDay: '2027-02-14', dueDay: '2027-02-15', moved: true });
    expect(taxDeadline(BG_VAT_RULESET, '2026-12')).toMatchObject({ dueDay: '2027-01-14', moved: false });
    // Easter Monday is 3 May and the holidays around it do not reach the 14th.
    expect(taxDeadline(BG_VAT_RULESET_2027, '2027-04').dueDay).toBe('2027-05-14');
});

it('every question left open for the accountant has its words', () => {
    for (const messages of [messagesEn, messagesBg]) {
        const words = messages.modules.erp.tax.openQuestion as Record<string, string>;
        for (const q of [...BG_VAT_RULESET.openQuestions, ...BG_VAT_RULESET_2027.openQuestions]) expect(words[q]).toBeTruthy();
    }
});

it('a line that says why it carries no VAT suggests its code', () => {
    expect(suggestedCode('SALES', 0, 'SERVICE_TO_EU')).toBe('OUT_EU_SERVICE');
    expect(suggestedCode('SALES', 0, 'SERVICE_OUTSIDE_EU')).toBe('OUT_OUTSIDE_BG');
    expect(suggestedCode('SALES', 0, 'EXEMPT_45')).toBe('OUT_EXEMPT');
    expect(suggestedCode('SALES', 0)).toBeNull();
    expect(suggestedCode('PURCHASES', 0, 'SERVICE_TO_EU')).toBeNull();
});
