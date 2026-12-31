/**
 * What the deployment may name as the address of "Send feedback" (Islestone module 9.1) and
 * of its status page (9.2b). The button promises that only the person's words are sent, so an
 * address that carries something is refused at start-up and not trimmed.
 */
import { isPlainWebAddress } from '@/lib/security/plain-web-address';

describe('the address of a page elsewhere', () => {
    it.each(['https://app.example.com/pm-forms/abc123', 'https://feedback.example.com', 'http://localhost:3000/pm-forms/abc123', 'http://127.0.0.1:3000/pm-forms/abc123'])('takes %s', (address) => {
        expect(isPlainWebAddress(address)).toBe(true);
    });

    it.each([
        ['something in the query', 'https://app.example.com/pm-forms/abc123?from=acme'],
        ['a bare question mark, to which something could be added', 'https://app.example.com/pm-forms/abc123?'],
        ['a fragment', 'https://app.example.com/pm-forms/abc123#acme'],
        ['an account', 'https://acme@app.example.com/pm-forms/abc123'],
        ['plain http to another machine', 'http://app.example.com/pm-forms/abc123'],
        ['a script', 'javascript:alert(1)'],
        ['an email address', 'mailto:hello@example.com'],
        ['a path alone', '/pm-forms/abc123'],
        ['no address', 'yes'],
    ])('refuses %s', (_what, address) => {
        expect(isPlainWebAddress(address)).toBe(false);
    });
});
