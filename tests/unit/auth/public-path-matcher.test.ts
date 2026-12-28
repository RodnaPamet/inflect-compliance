/**
 * H1 — public-path matcher for the token/slug-authed API routes.
 *
 * These routes carry a dynamic segment mid-path, so the prefix allowlist can't
 * express them without over-exposing the tenant API. `isPublicPath` must match
 * them exactly (real auth runs in-handler) and NOT match near-misses.
 */
import { isPublicPath, PUBLIC_API_REGEXES } from '@/lib/auth/guard';

describe('isPublicPath — dynamic public API routes (H1)', () => {
    it.each([
        '/api/t/acme/devices/report',
        '/api/t/tenant-123/devices/report',
        '/api/trust/acme/access-request',
        '/api/trust/download/abcDEF123token',
        '/api/pm-intake/forms/AbCdEfGhIjKlMnOpQrStUv',
        '/api/pm-intake/confirm',
        '/api/pm-email/resend',
        '/api/pm-chat/slack/events',
        '/api/pm-chat/slack/interactions',
        '/api/pm-chat/slack/commands',
        '/api/pm-chat/slack/options',
        `/api/pm-share/${'A'.repeat(43)}/pictures/${'B'.repeat(22)}`,
    ])('matches public token/slug-authed route: %s', (p) => {
        expect(isPublicPath(p)).toBe(true);
        expect(PUBLIC_API_REGEXES.some((re) => re.test(p))).toBe(true);
    });

    it.each([
        // NOT public — would over-expose the tenant API.
        '/api/t/acme/devices',
        '/api/t/acme/devices/report/extra',
        '/api/t/acme/risks',
        '/api/t/acme/controls',
        '/api/trust/acme/documents',
        '/api/trust/download',
        '/api/trust/',
        '/api/t/acme/devices/reportx',
        '/api/pm-intake',
        '/api/pm-intake/forms',
        '/api/pm-intake/forms/AbCdEfGhIjKlMnOpQrStUv/extra',
        '/api/pm-intake/confirm/extra',
        '/api/pm-email',
        '/api/pm-email/resend/extra',
        '/api/pm-email/other',
        '/api/pm-chat/slack',
        '/api/pm-chat/slack/events/extra',
        '/api/pm-chat/slack/options/extra',
        '/api/pm-chat/slack/callback',
        '/api/pm-chat/slack/identity-callback',
        '/api/pm-intake-admin/confirm',
        '/api/t/acme/pm/intake/requests',
        '/api/pm-share',
        `/api/pm-share/${'A'.repeat(43)}`,
        `/api/pm-share/${'A'.repeat(43)}/pictures`,
        `/api/pm-share/${'A'.repeat(43)}/pictures/${'B'.repeat(22)}/extra`,
        `/api/pm-share/${'A'.repeat(43)}/files/${'B'.repeat(22)}`,
        '/api/t/acme/pm/public-links',
    ])('does NOT match non-public route: %s', (p) => {
        expect(PUBLIC_API_REGEXES.some((re) => re.test(p))).toBe(false);
    });

    it('still matches the existing prefix + exact allowlist', () => {
        expect(isPublicPath('/api/auth/session')).toBe(true);
        expect(isPublicPath('/login')).toBe(true);
        expect(isPublicPath('/favicon.ico')).toBe(true);
        // A normal tenant API route stays private.
        expect(isPublicPath('/api/t/acme/risks')).toBe(false);
    });
});
