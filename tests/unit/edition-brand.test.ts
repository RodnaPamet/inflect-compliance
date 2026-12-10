/**
 * Infleqt Audit 0d — the brand a request's host carries, and the name an
 * edition goes by (`src/lib/edition/brand.ts`, `request-brand.ts`).
 *
 * A host picks wording and whether sign-up is offered; it is caller-chosen,
 * so it is matched exactly against the configured list and only a listed host
 * ever becomes an email link's origin.
 */
import {
    accountEmailOrigin,
    accountEmailProductName,
    brandNameFor,
    DEFAULT_AUDIT_EDITION_HOSTS,
    hostIsAuditEdition,
    normaliseHost,
    parseAuditEditionHosts,
} from '@/lib/edition/brand';
import { brandForRequest } from '@/lib/edition/request-brand';

function headers(values: Record<string, string>) {
    return new Headers(values);
}

const saved = process.env.AUDIT_EDITION_HOSTS;
afterEach(() => {
    if (saved === undefined) delete process.env.AUDIT_EDITION_HOSTS;
    else process.env.AUDIT_EDITION_HOSTS = saved;
});

describe('brand names', () => {
    it('names each edition', () => {
        expect(brandNameFor('AUDIT')).toBe('Infleqt Audit');
        expect(brandNameFor('COMPLIANCE')).toBe('Inflect Compliance');
    });
});

describe('host matching', () => {
    it('reduces a host header to its bare lowercase name', () => {
        expect(normaliseHost('Audit.Infleqt.IO:443')).toBe('audit.infleqt.io');
        expect(normaliseHost('audit.infleqt.io., proxy.internal')).toBe('audit.infleqt.io');
        expect(normaliseHost('')).toBeNull();
        expect(normaliseHost('evil.com/path')).toBeNull();
        expect(normaliseHost('a b')).toBeNull();
    });

    it('defaults to the owner-chosen domain and drops entries that are not host names', () => {
        expect(parseAuditEditionHosts(undefined)).toEqual(DEFAULT_AUDIT_EDITION_HOSTS);
        expect(parseAuditEditionHosts('  ')).toEqual(['audit.infleqt.io']);
        expect(parseAuditEditionHosts('A.example.com, *.wild.com, b.example.com')).toEqual(['a.example.com', 'b.example.com']);
        expect(parseAuditEditionHosts('*.wild.com')).toEqual(['audit.infleqt.io']);
    });

    it('matches exact names only, never a suffix or a prefix', () => {
        const hosts = ['audit.infleqt.io'];
        expect(hostIsAuditEdition('audit.infleqt.io', hosts)).toBe(true);
        expect(hostIsAuditEdition('AUDIT.infleqt.io:8443', hosts)).toBe(true);
        expect(hostIsAuditEdition('x.audit.infleqt.io', hosts)).toBe(false);
        expect(hostIsAuditEdition('audit.infleqt.io.attacker.com', hosts)).toBe(false);
        expect(hostIsAuditEdition(null, hosts)).toBe(false);
    });
});

describe('brandForRequest', () => {
    it('reads the proxy host first, then Host', () => {
        expect(brandForRequest(headers({ 'x-forwarded-host': 'audit.infleqt.io', host: 'app:3000' }))).toEqual({
            edition: 'AUDIT',
            name: 'Infleqt Audit',
            selfSignUpOffered: false,
            origin: 'https://audit.infleqt.io',
        });
        expect(brandForRequest(headers({ host: 'audit.infleqt.io' })).edition).toBe('AUDIT');
    });

    it('every other host is Inflect Compliance, with sign-up and no origin', () => {
        const cases: Record<string, string>[] = [
            { host: 'inflect.example.com' },
            {},
            { 'x-forwarded-host': 'audit.infleqt.io.evil.com' },
        ];
        for (const h of cases) {
            expect(brandForRequest(headers(h))).toEqual({
                edition: 'COMPLIANCE',
                name: 'Inflect Compliance',
                selfSignUpOffered: true,
            });
        }
    });

    it('follows the configured list', () => {
        process.env.AUDIT_EDITION_HOSTS = 'audit.staging.example.com';
        expect(brandForRequest(headers({ host: 'audit.staging.example.com' })).edition).toBe('AUDIT');
        expect(brandForRequest(headers({ host: 'audit.infleqt.io' })).edition).toBe('COMPLIANCE');
    });
});

describe('account emails', () => {
    it('speak in the host brand and link to the audit host only when it is one', () => {
        expect(accountEmailProductName(undefined)).toBe('Inflect Compliance');
        expect(accountEmailProductName({ name: 'Infleqt Audit', origin: 'https://audit.infleqt.io' })).toBe('Infleqt Audit');
        expect(accountEmailOrigin(undefined, 'https://app.example.com')).toBe('https://app.example.com');
        expect(accountEmailOrigin({ name: 'Inflect Compliance' }, 'https://app.example.com')).toBe('https://app.example.com');
        expect(accountEmailOrigin({ name: 'Infleqt Audit', origin: 'https://audit.infleqt.io' }, 'https://app.example.com')).toBe(
            'https://audit.infleqt.io',
        );
        expect(accountEmailOrigin(undefined, undefined)).toBe('');
    });
});
