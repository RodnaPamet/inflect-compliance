/**
 * Username conventions at their edges: the template that is not a string, the
 * `{middle}` tokens, a login that cleans to nothing, and the romanised pass over
 * a roster that holds somebody it cannot split and names written in two scripts.
 *
 * The main suite (`identity-conventions-similarity.test.ts`) holds the rules a
 * convention exists for; this one holds the corners those rules meet.
 */

import {
    ConventionSyntaxError,
    generateUsername,
    matchConvention,
    parseConvention,
    type ConventionEmployee,
} from '@/lib/identity/reconcile/conventions';

describe('a template that is not text', () => {
    it('is refused as empty rather than read as the text "undefined"', () => {
        expect(() => parseConvention(undefined as unknown as string)).toThrow(ConventionSyntaxError);
        expect(() => parseConvention(undefined as unknown as string)).toThrow(/: empty$/);
        expect(() => parseConvention(null as unknown as string)).toThrow(/: empty$/);
    });
});

describe('the {middle} tokens', () => {
    const withMiddle: ConventionEmployee = {
        id: 'e-jqs',
        givenName: 'John',
        middleNames: ['Quincy', 'Adams'],
        familyName: 'Smith',
    };
    const withoutMiddle: ConventionEmployee = { id: 'e-js', givenName: 'John', familyName: 'Smith' };

    it('spell the first middle name in full, whatever case the token is written in', () => {
        expect(generateUsername(parseConvention('{first}.{middle}.{last}'), withMiddle)).toBe('john.quincy.smith');
        expect(generateUsername(parseConvention('{FIRST}.{MIDDLE}.{LAST}'), withMiddle)).toBe('john.quincy.smith');
    });

    it('generate nothing for somebody with no middle name, rather than collapse the dots', () => {
        expect(generateUsername(parseConvention('{first}.{middle}.{last}'), withoutMiddle)).toBeNull();
        expect(generateUsername(parseConvention('{MIDDLE}{last}'), withoutMiddle)).toBeNull();
    });

    it('generate nothing from a name split out of a full name, which carries no middle', () => {
        expect(generateUsername(parseConvention('{f}{middle}'), { id: 'e-full', fullName: 'John Smith' })).toBeNull();
        expect(generateUsername(parseConvention('{f}{last}'), { id: 'e-full', fullName: 'John Smith' })).toBe('jsmith');
    });
});

describe('a login that cleans to nothing', () => {
    const roster: ConventionEmployee[] = [{ id: 'e-js', givenName: 'John', familyName: 'Smith' }];

    it('matches nobody, under either form of the template', () => {
        for (const template of ['{f}{last}', '{f}{last}{n?}']) {
            const convention = parseConvention(template);
            for (const login of ['', '   ', '\u200b']) {
                expect(matchConvention(convention, login, roster)).toEqual({
                    employeeIds: [],
                    collides: false,
                    scheme: null,
                });
            }
        }
    });
});

describe('the romanised pass', () => {
    const ivan: ConventionEmployee = { id: 'e-ivan', givenName: 'Иван', familyName: 'Иванов' };

    it('passes over somebody whose name it cannot split, and still finds the person it can', () => {
        const roster: ConventionEmployee[] = [
            { id: 'e-mono', fullName: 'Cher' },
            { id: 'e-three', fullName: 'Maria del Carmen' },
            ivan,
        ];
        const m = matchConvention(parseConvention('{f}{last}'), 'iivanov', roster);
        expect(m).toEqual({ employeeIds: ['e-ivan'], collides: false, scheme: 'bg-streamlined-2009' });
    });

    it('carries the middle name the template asks for into every romanised form', () => {
        const ivanQ: ConventionEmployee = { ...ivan, middleNames: ['Quincy'] };
        const convention = parseConvention('{f}{m}{last}');
        expect(matchConvention(convention, 'iqivanov', [ivanQ])).toEqual({
            employeeIds: ['e-ivan'],
            collides: false,
            scheme: 'bg-streamlined-2009',
        });
        // Without the middle name the template generates nothing, romanised or not.
        expect(matchConvention(convention, 'iqivanov', [ivan]).employeeIds).toEqual([]);
    });

    it('names the scheme of the family name when only the family name needed romanising', () => {
        const mixed: ConventionEmployee = { id: 'e-mixed', givenName: 'Ivan', familyName: 'Щерев' };
        const convention = parseConvention('{f}{last}');
        expect(matchConvention(convention, 'ishterev', [mixed]).scheme).toBe('bg-streamlined-2009');
        expect(matchConvention(convention, 'ishcherev', [mixed]).scheme).toBe('bg-traditional');
    });

    it('names the scheme of the given name when only the given name needed romanising', () => {
        const mixed: ConventionEmployee = { id: 'e-mixed', givenName: 'Мария', familyName: 'Smith' };
        const convention = parseConvention('{first}.{last}');
        expect(matchConvention(convention, 'maria.smith', [mixed]).scheme).toBe('bg-streamlined-2009');
        expect(matchConvention(convention, 'mariya.smith', [mixed]).scheme).toBe('bg-traditional');
    });

    it('a login no form of anybody explains matches nobody and names no scheme', () => {
        expect(matchConvention(parseConvention('{f}{last}'), 'zzz', [ivan])).toEqual({
            employeeIds: [],
            collides: false,
            scheme: null,
        });
    });
});
