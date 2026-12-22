/**
 * Infleqt Audit 4Up (#6459) — the pure find and replace rules (decision 165):
 * the text is found literally, case is ignored unless asked, the replacement
 * is taken literally, and a result is judged as a save would judge it.
 */
import {
    countMatches,
    excerptOfReplace,
    planReplace,
    replaceAllMatches,
} from '@/lib/audit-evidence-requests/find-replace';
import { EVIDENCE_REQUEST_TEXT_MAX, EVIDENCE_REQUEST_TITLE_MAX } from '@/lib/audit-evidence-requests/rules';
import { sanitizePlainText } from '@/lib/security/sanitize';

const opts = (find: string, replacement: string, matchCase = false) => ({ find, replacement, matchCase });

describe('matching', () => {
    it('ignores case unless asked, and never overlaps', () => {
        expect(countMatches('Tax tax TAX', 'tax', false)).toBe(3);
        expect(countMatches('Tax tax TAX', 'tax', true)).toBe(1);
        expect(countMatches('aaaa', 'aa', true)).toBe(2);
        expect(countMatches(null, 'x', false)).toBe(0);
        expect(countMatches('x', '', false)).toBe(0);
    });

    it('finds the text literally, never as a pattern', () => {
        expect(countMatches('a.b axb', 'a.b', false)).toBe(1);
        expect(countMatches('(1) [2] *3* $4 ^5 \\6', '(1) [2] *3* $4 ^5 \\6', true)).toBe(1);
    });

    it('takes the replacement literally', () => {
        expect(replaceAllMatches('price', opts('price', '$& and $1'))).toBe('$& and $1');
    });

    it('works in Cyrillic, ignoring case', () => {
        expect(replaceAllMatches('Данъчна декларация, данъчна', opts('ДАНЪЧНА', 'Годишна'))).toBe('Годишна декларация, Годишна');
    });
});

describe('planReplace', () => {
    it('changes only the fields chosen', () => {
        const plan = planReplace({ title: 'FY2025 tax', description: 'tax for FY2025' }, opts('FY2025', 'FY2026'), ['title']);
        expect(plan).toEqual({ titleMatches: 1, descriptionMatches: 0, titleAfter: 'FY2026 tax', descriptionAfter: null, refusal: null });
    });

    it('judges the result as a save would', () => {
        expect(planReplace({ title: 'x', description: null }, opts('y', 'z'), ['title']).refusal).toBe('NO_MATCH');
        expect(planReplace({ title: 'abc', description: null }, opts('abc', '  '), ['title']).refusal).toBe('TITLE_EMPTY');
        expect(planReplace({ title: 'abc', description: null }, opts('b', 'b'.repeat(EVIDENCE_REQUEST_TITLE_MAX)), ['title']).refusal).toBe(
            'TITLE_TOO_LONG',
        );
        expect(
            planReplace({ title: 't', description: 'd'.repeat(EVIDENCE_REQUEST_TEXT_MAX) }, opts('d', 'dd'), ['description']).refusal,
        ).toBe('DESCRIPTION_TOO_LONG');
    });
});

describe('planReplace, against what a save stores (4UH)', () => {
    it('has no match where the text already reads as it would', () => {
        expect(planReplace({ title: 'ISO 27001', description: 'iso 27001' }, opts('iso 27001', 'ISO 27001'), ['title', 'description'])).toEqual({
            titleMatches: 0,
            descriptionMatches: 1,
            titleAfter: null,
            descriptionAfter: 'ISO 27001',
            refusal: null,
        });
        expect(planReplace({ title: 'ISO 27001', description: null }, opts('iso 27001', 'ISO 27001'), ['title']).refusal).toBe('NO_MATCH');
    });

    it('judges the cleaned text, tags the text around the match completes included', () => {
        // The usecase's own cleaning (`asSaved`), so the plan is judged on what a save would really store.
        const clean = (text: string) => sanitizePlainText(text).trim();
        const plan = planReplace({ title: 'a X', description: null }, opts('X', '<b>'), ['title'], clean);
        expect(plan).toMatchObject({ titleAfter: 'a', refusal: null });
        expect(planReplace({ title: 'Xb>', description: null }, opts('X', '<'), ['title'], clean).refusal).toBe('TITLE_EMPTY');
    });
});

describe('excerptOfReplace', () => {
    it('shows the text around the first match, before and after, cut with an ellipsis', () => {
        const text = `${'a'.repeat(100)} FY2025 ${'b'.repeat(100)}`;
        const excerpt = excerptOfReplace(text, opts('fy2025', 'FY2026'))!;
        expect(excerpt.before.startsWith('…')).toBe(true);
        expect(excerpt.before.endsWith('…')).toBe(true);
        expect(excerpt.before).toContain('FY2025');
        expect(excerpt.after).toContain('FY2026');
        expect(excerpt.after).not.toContain('FY2025');
        expect(excerptOfReplace('nothing here', opts('FY2025', 'x'))).toBeNull();
    });
});
