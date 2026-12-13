/**
 * CRM's normalisers (Inflect Business P03): the keys search and matching use.
 */
import {
    companyIdentifierValue,
    emailForLookup,
    jurisdictionCode,
    nameKey,
    phoneForLookup,
} from '@/lib/crm/normalize';

describe('nameKey', () => {
    it('folds case and Latin accents, keeps Cyrillic letters, and collapses spaces', () => {
        expect(nameKey('  Café   Résumé SARL ')).toBe('cafe resume sarl');
        expect(nameKey('БУЛГАРТАЛК ООД')).toBe('булгарталк оод');
        expect(nameKey('Йордан Ёлкин')).toBe('йордан ёлкин');
        expect(nameKey(null)).toBe('');
    });
});

describe('jurisdictionCode', () => {
    it('is two letters, upper case, or nothing', () => {
        expect(jurisdictionCode(' bg ')).toBe('BG');
        expect(jurisdictionCode('BGR')).toBeNull();
        expect(jurisdictionCode('')).toBeNull();
    });
});

describe('companyIdentifierValue', () => {
    it('drops separators and the jurisdiction’s own prefix before a digit', () => {
        expect(companyIdentifierValue('BG', 'BG 831 641 791')).toBe('831641791');
        expect(companyIdentifierValue('BG', '831-641-791')).toBe('831641791');
        expect(companyIdentifierValue('BG', 'bg831641791')).toBe('831641791');
    });

    it('keeps a prefix that is part of the number, and another country’s prefix', () => {
        expect(companyIdentifierValue('GB', 'SC123456')).toBe('SC123456');
        expect(companyIdentifierValue('BG', 'DE123456789')).toBe('DE123456789');
    });

    it('is nothing when nothing is left', () => {
        expect(companyIdentifierValue('BG', ' - ')).toBeNull();
        expect(companyIdentifierValue('BG', null)).toBeNull();
    });
});

describe('contact details for lookup', () => {
    it('lower-cases an address and refuses what is not one', () => {
        expect(emailForLookup(' Office@Example.TEST ')).toBe('office@example.test');
        expect(emailForLookup('office at example')).toBeNull();
    });

    it('keeps the digits of a number and a leading plus, and refuses a fragment', () => {
        expect(phoneForLookup('+359 (2) 123-4567')).toBe('+35921234567');
        expect(phoneForLookup('02 123 4567')).toBe('021234567');
        expect(phoneForLookup('ext 12')).toBeNull();
    });
});
