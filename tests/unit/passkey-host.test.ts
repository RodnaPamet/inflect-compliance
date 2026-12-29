/**
 * Which address a passkey is made on. A request's host is chosen by the caller,
 * so it counts only when the deployment itself names it, and only where a
 * browser runs WebAuthn at all.
 */
import { passkeyHostOf } from '@/lib/auth/passkey-host';

const NAMES = ['NEXTAUTH_URL', 'AUTH_URL', 'APP_URL', 'APP_HOSTS', 'AUDIT_EDITION_HOSTS'] as const;
const before = Object.fromEntries(NAMES.map((name) => [name, process.env[name]]));

function deployment(over: Partial<Record<(typeof NAMES)[number], string>>) {
    for (const name of NAMES) process.env[name] = over[name] ?? '';
}
afterAll(() => {
    for (const name of NAMES) {
        if (before[name] === undefined) delete process.env[name];
        else process.env[name] = before[name];
    }
});

const from = (host: string, forwarded?: string) =>
    passkeyHostOf(new Headers({ host, ...(forwarded ? { 'x-forwarded-host': forwarded } : {}) }));

describe('passkeyHostOf', () => {
    it('is the deployment’s own host, and its origin', () => {
        deployment({ NEXTAUTH_URL: 'https://app.example.com', APP_URL: 'https://app.example.com/' });
        expect(from('app.example.com')).toEqual({ rpId: 'app.example.com', origins: ['https://app.example.com'] });
        // Behind the proxy, the host the browser used is the forwarded one.
        expect(from('app:3000', 'app.example.com')?.rpId).toBe('app.example.com');
    });

    it('is the audit edition’s host when the request came there', () => {
        deployment({ NEXTAUTH_URL: 'https://app.example.com', AUDIT_EDITION_HOSTS: 'audit.example.com' });
        expect(from('audit.example.com')).toEqual({
            rpId: 'audit.example.com',
            origins: ['https://audit.example.com'],
        });
    });

    it('is each address the product is served on, whichever one APP_URL names', () => {
        for (const url of ['https://app.inflect.bg', 'https://app.infleqt.io']) {
            deployment({ NEXTAUTH_URL: url, APP_URL: url });
            for (const host of ['app.inflect.bg', 'app.infleqt.io']) {
                expect(from('app:3000', host)).toEqual({ rpId: host, origins: [`https://${host}`] });
            }
        }
        // A list of its own replaces the default one.
        deployment({ NEXTAUTH_URL: 'https://app.example.com', APP_HOSTS: 'old.example.com' });
        expect(from('old.example.com')?.rpId).toBe('old.example.com');
        expect(from('app.infleqt.io')).toBeNull();
    });

    it('is never a host the deployment does not name', () => {
        deployment({ NEXTAUTH_URL: 'https://app.example.com' });
        expect(from('evil.example')).toBeNull();
        expect(from('app.example.com', 'evil.example')).toBeNull();
        expect(from('sub.app.example.com')).toBeNull();
    });

    it('works on localhost with its port, and not where a browser refuses', () => {
        deployment({ NEXTAUTH_URL: 'http://localhost:3006' });
        expect(from('localhost:3006')).toEqual({ rpId: 'localhost', origins: ['http://localhost:3006'] });

        deployment({ NEXTAUTH_URL: 'http://app.example.com' });
        expect(from('app.example.com')).toBeNull();

        deployment({ NEXTAUTH_URL: 'https://10.0.0.5' });
        expect(from('10.0.0.5')).toBeNull();
    });
});
