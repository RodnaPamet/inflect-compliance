/**
 * The control list's framework badge and ISO domain keys: a mapped framework's
 * key reads as its short badge label whatever its casing, an unknown key falls
 * back to the framework's authored name, and only an exact ISO 27001 domain
 * string resolves to a domain key.
 */
import { ISO27001_DOMAIN, frameworkShortLabel, iso27001DomainKey } from '@/lib/controls/control-taxonomy';

describe('frameworkShortLabel', () => {
    it('reads a known key as its badge label', () => {
        expect(frameworkShortLabel('SOC2', 'SOC 2 (Trust Services Criteria)')).toBe('SOC 2');
    });

    it('reads a lower-case spelling of a known key as the same badge', () => {
        expect(frameworkShortLabel('nist-ssdf', 'Secure Software Development Framework')).toBe('NIST SSDF');
    });

    it('falls back to the authored name for a key it does not know', () => {
        expect(frameworkShortLabel('ACME-INTERNAL', 'Acme Internal Standard')).toBe('Acme Internal Standard');
    });
});

describe('iso27001DomainKey', () => {
    it('resolves an exact domain string to its key', () => {
        expect(iso27001DomainKey(ISO27001_DOMAIN.GOVERNANCE)).toBe('GOVERNANCE');
    });

    it('passes tenant free text and empty values through as no key', () => {
        expect(iso27001DomainKey('Business Continuity')).toBeNull();
        expect(iso27001DomainKey('')).toBeNull();
        expect(iso27001DomainKey(null)).toBeNull();
    });
});
