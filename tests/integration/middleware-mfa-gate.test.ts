/* eslint-disable @typescript-eslint/no-explicit-any -- middleware test harness
 * mirrors tests/integration/middleware-public-reachability.test.ts (NextRequest
 * fixtures + mocked rate-limiters + getToken). */
/**
 * #2223 — MFA is enforced against the authenticated PRINCIPAL, not the URL
 * prefix.
 *
 * The gate used to be `isTenantPath(pathname) && !isMfaAllowedPath(pathname)`,
 * so an `mfaPending` session was refused on `/api/t/**` and admitted on all 93
 * flat API routes — 19 of which build a full tenant context via `getLegacyCtx`.
 *
 * A structural ratchet over `isTenantPath` call sites would not have caught
 * that and would not catch a regression: the defect is that the PREDICATE was
 * the wrong question, and a call-site scan cannot see the difference. So every
 * assertion here is behavioural, through the real `middleware()` export, one
 * per class of path.
 *
 * The four classes, and what each is protecting:
 *
 *   1. tenant path            — the one surface that always worked
 *   2. flat authenticated     — the 93 that did not; the actual bug
 *   3. public                 — must not regress into an MFA-gated surface
 *   4. token-authenticated    — machine callers must be untouched
 */
import { NextRequest } from 'next/server';

jest.mock('../../src/lib/rate-limit/authRateLimit', () => ({
    checkAuthRateLimit: jest.fn().mockResolvedValue({ ok: true }),
}));
jest.mock('../../src/lib/rate-limit/apiReadRateLimit', () => ({
    checkApiReadRateLimit: jest.fn().mockResolvedValue({ ok: true }),
    isApiReadRateLimited: jest.fn().mockReturnValue(false),
    extractTenantSlug: jest.fn().mockReturnValue(null),
}));
jest.mock('next-auth/jwt', () => ({ getToken: jest.fn() }));

import middleware from '../../src/middleware';
import { getToken } from 'next-auth/jwt';

const mockGetToken = getToken as jest.Mock;

/** A signed-in user who has presented a password and not a second factor. */
function pendingToken(role: 'OWNER' | 'READER' | 'EDITOR' | 'AUDITOR' = 'READER') {
    return {
        sub: 'user-1',
        userId: 'user-1',
        role,
        mfaPending: true,
        tenantId: 'tenant-1',
        tenantSlug: 'primary',
        memberships: [{ slug: 'acme', role, tenantId: 'tenant-1' }],
        orgMemberships: [{ slug: 'acme', role: 'ORG_ADMIN', organizationId: 'org-1' }],
    };
}

function req(method: string, pathname: string, headers: Record<string, string> = {}) {
    return new NextRequest(`http://localhost:3000${pathname}`, {
        method,
        headers: new Headers(headers),
    });
}

beforeEach(() => {
    jest.clearAllMocks();
    mockGetToken.mockResolvedValue(pendingToken());
});

// ── Class 1 — tenant paths (the surface that already worked) ─────────

describe('MFA gate — class 1: tenant paths', () => {
    it('refuses a tenant API read', async () => {
        const res = await middleware(req('GET', '/api/t/acme/risks'), {} as any);
        expect(res.status).toBe(403);
        await expect(res.json()).resolves.toEqual({ error: 'MFA verification required' });
    });

    it("redirects a tenant page to the primary workspace's challenge, carrying `next`", async () => {
        // `mfaPending` is the PRIMARY workspace's, and the challenge verifies a
        // code for the workspace in its URL, so the redirect names the
        // primary's slug whichever workspace was opened. Sent to the URL's
        // workspace, a code checked there could never clear the primary.
        const res = await middleware(req('GET', '/t/acme/dashboard'), {} as any);
        expect(res.status).toBe(307);
        const loc = new URL(res.headers.get('location')!);
        expect(loc.pathname).toBe('/t/primary/auth/mfa');
        expect(loc.searchParams.get('next')).toBe('/t/acme/dashboard');
    });
});

// ── Class 1b — admin pages the edge role check refuses ───────────────

describe('MFA gate — class 1b: an admin page the edge role check refuses', () => {
    // The edge refuses a non-admin role on `/t/<slug>/admin/**`, and for a PAGE
    // it lets the request on to the App Router, whose server gate decides. That
    // gate admits an AUDITOR to the audit log (owner decision 2026-10-29), so the
    // page is rendered for them. The refused branch used to return before the
    // MFA gates, so a session still mid-challenge was served it.
    it.each(['AUDITOR', 'EDITOR', 'READER'] as const)(
        'role %s, mid-challenge, opening an admin page is sent to the challenge',
        async (role) => {
            mockGetToken.mockResolvedValue(pendingToken(role));
            for (const path of ['/t/acme/admin/audit-log', '/t/acme/admin/members']) {
                const res = await middleware(req('GET', path), {} as any);
                expect(res.status).toBe(307);
                const loc = new URL(res.headers.get('location')!);
                expect(loc.pathname).toBe('/t/primary/auth/mfa');
                expect(loc.searchParams.get('next')).toBe(path);
            }
        },
    );

    it('the same AUDITOR, challenge done, still reaches the page and its server gate', async () => {
        mockGetToken.mockResolvedValue({ ...pendingToken('AUDITOR'), mfaPending: false });
        const res = await middleware(req('GET', '/t/acme/admin/audit-log'), {} as any);
        expect(res.status).toBe(200);
        expect(res.headers.get('location')).toBeNull();
    });

    it('a refused admin API request is still answered 403 at the edge, before the MFA gate', async () => {
        mockGetToken.mockResolvedValue({ ...pendingToken('AUDITOR'), mfaPending: false });
        const res = await middleware(req('GET', '/api/t/acme/admin/members'), {} as any);
        expect(res.status).toBe(403);
        await expect(res.json()).resolves.toEqual({ error: 'Admin access required' });
    });
});

// ── Class 1c — a path whose last segment ends like a file ────────────

describe('MFA gate — class 1c: a path ending in a file extension', () => {
    it.each([
        '/api/t/acme/processes/p1/snapshots/3.json',
        '/api/t/acme/risks/a.png',
        '/api/evidence/ev-1.css',
        '/api/org/acme.js',
    ])('holds the API path %s like any other', async (path) => {
        const res = await middleware(req('GET', path), {} as any);
        expect(res.status).toBe(403);
        await expect(res.json()).resolves.toEqual({ error: 'MFA verification required' });
    });

    it.each(['/t/acme/risks/a.json', '/org/acme/clients.svg', '/account/security.png'])(
        'sends the page path %s to the challenge',
        async (path) => {
            const res = await middleware(req('GET', path), {} as any);
            expect(res.status).toBe(307);
            expect(new URL(res.headers.get('location')!).pathname).toBe('/t/primary/auth/mfa');
        },
    );

    it('refuses such a path without a session, as every other path', async () => {
        mockGetToken.mockResolvedValue(null);
        const api = await middleware(req('GET', '/api/t/acme/risks/a.png'), {} as any);
        expect(api.status).toBe(401);
        const page = await middleware(req('GET', '/t/acme/risks/a.json'), {} as any);
        expect(new URL(page.headers.get('location')!).pathname).toBe('/login');
    });

    it.each(['/logo.png', '/icon.svg', '/openapi.json', '/swagger-ui/swagger-ui.css'])(
        'still serves the static file %s to anybody',
        async (path) => {
            const res = await middleware(req('GET', path), {} as any);
            expect(res.status).toBe(200);
            expect(mockGetToken).not.toHaveBeenCalled();
        },
    );
});

// ── Class 2 — flat authenticated paths (the bug) ─────────────────────

describe('MFA gate — class 2: flat authenticated API paths', () => {
    // Every one of these builds a tenant context through `getLegacyCtx`, or is
    // org/admin-scoped. All were reachable mid-challenge before #2223.
    it.each([
        ['the hash-chained audit trail', '/api/audit-log'],
        ['encrypted-at-rest evidence', '/api/evidence'],
        ['a single evidence record', '/api/evidence/ev-1'],
        ['findings', '/api/findings'],
        ['audits', '/api/audits'],
        ['the dashboard aggregate', '/api/dashboard'],
        ['notifications', '/api/notifications'],
        ['tasks', '/api/tasks'],
        ['clauses', '/api/clauses'],
        ['the framework mapping', '/api/mapping'],
        ['an org portfolio', '/api/org/acme/portfolio'],
        ['an org audit log', '/api/org/acme/audit-log'],
    ])('refuses %s (%s)', async (_label, path) => {
        const res = await middleware(req('GET', path), {} as any);
        expect(res.status).toBe(403);
        await expect(res.json()).resolves.toEqual({ error: 'MFA verification required' });
    });

    it('no longer MFA-gates a flat admin API, because it is not session-auth (#3132)', async () => {
        /*
            This asserted 403 "MFA verification required" for an mfaPending
            OWNER on `/api/admin/diagnostics`. It no longer applies, and the
            reason is a change of KIND rather than a weakening.

            `/api/admin` became a machine-caller prefix in #3132: `isPublicPath`
            returns at step 1, before `getToken` runs, so there is no session to
            hold a second factor against. These routes are not
            session-authenticated at all — they verify PLATFORM_ADMIN_API_KEY,
            which is an operator credential, not a user's.

            A browser session therefore still cannot read this endpoint: it
            carries no platform key, so the handler returns 401. MFA has nothing
            to add to that — a second factor on a credential nobody's browser
            holds is not a gate, and the previous 403 was protecting a route
            that no session could reach anyway once the key check ran.

            What this test now pins is that the MFA branch is BYPASSED here, so
            a later change that quietly re-routed `/api/admin` through session
            auth would fail it.
        */
        mockGetToken.mockResolvedValue(pendingToken('OWNER'));
        const res = await middleware(req('GET', '/api/admin/diagnostics'), {} as any);
        expect(res.status).not.toBe(403);

        // The tenant API in the same breath, so this cannot be read as "the
        // MFA gate stopped working". It still refuses an mfaPending principal.
        const tenant = await middleware(req('GET', '/api/t/acme/risks'), {} as any);
        expect(tenant.status).toBe(403);
        await expect(tenant.json()).resolves.toEqual({ error: 'MFA verification required' });
    });

    it('redirects a non-tenant PAGE using the token tenant, not the URL', async () => {
        // `/admin`, `/` and `/org/<slug>/…` carry no tenant slug. The old code
        // derived the slug from the path and, finding none, fell through — so
        // every page outside `/t/` skipped the gate silently.
        mockGetToken.mockResolvedValue(pendingToken('OWNER'));
        for (const path of ['/', '/admin', '/org/acme/dashboard']) {
            const res = await middleware(req('GET', path), {} as any);
            expect(res.status).toBe(307);
            const loc = new URL(res.headers.get('location')!);
            expect(loc.pathname).toBe('/t/primary/auth/mfa');
            expect(loc.searchParams.get('next')).toBe(path);
        }
    });
});

// ── Class 3 — public paths ───────────────────────────────────────────

describe('MFA gate — class 3: public paths', () => {
    // These are allowed at step 1, BEFORE the JWT is read. Asserting that
    // `getToken` was never called is the stronger claim: it shows the MFA
    // branch is unreachable for them rather than merely non-firing.
    it.each([
        ['liveness probe', '/api/livez'],
        ['readiness probe', '/api/readyz'],
        ['health alias', '/api/health'],
        ['NextAuth session', '/api/auth/session'],
        ['NextAuth sign-out', '/api/auth/signout'],
        ['the login page', '/login'],
        ['the no-tenant landing', '/no-tenant'],
        ['an invite preview', '/invite/tok123'],
    ])('%s is served without the JWT ever being read (%s)', async (_label, path) => {
        const res = await middleware(req('GET', path), {} as any);
        expect(res.status).toBe(200);
        expect(mockGetToken).not.toHaveBeenCalled();
    });
});

// ── Class 3b — the workspace picker is behind the gate ───────────────

describe('MFA gate — class 3b: the workspace picker', () => {
    // `/tenants` was a public path until the DAST nightly of 2026-11-13. It
    // lists the session's workspaces, so a session still owing its second
    // factor is sent to the primary workspace's challenge, not shown them.
    it('a session mid-challenge opening the picker is sent to the challenge', async () => {
        const res = await middleware(req('GET', '/tenants'), {} as any);
        expect(mockGetToken).toHaveBeenCalled();
        expect(res.status).toBe(307);
        const loc = new URL(res.headers.get('location')!);
        expect(loc.pathname).toBe('/t/primary/auth/mfa');
        expect(loc.searchParams.get('next')).toBe('/tenants');
    });

    it('a session with the challenge done reaches the picker', async () => {
        mockGetToken.mockResolvedValue({ ...pendingToken(), mfaPending: false });
        const res = await middleware(req('GET', '/tenants'), {} as any);
        expect(res.status).toBe(200);
        expect(res.headers.get('location')).toBeNull();
    });

    it('no session gets the edge login redirect, with no body', async () => {
        mockGetToken.mockResolvedValue(null);
        const res = await middleware(req('GET', '/tenants'), {} as any);
        expect(res.status).toBe(307);
        const loc = new URL(res.headers.get('location')!);
        expect(loc.pathname).toBe('/login');
        expect(loc.searchParams.get('next')).toBe('/tenants');
        expect(await res.text()).toBe('');
    });
});

// ── Class 4 — token-authenticated machine callers ────────────────────

describe('MFA gate — class 4: token-authenticated machine surfaces', () => {
    it.each([
        ['SCIM', '/api/scim/v2/Users'],
        ['MCP', '/api/mcp'],
        ['the Stripe webhook', '/api/stripe/webhook'],
        ['the AV webhook', '/api/storage/av-webhook'],
        ['the SharePoint webhook', '/api/webhooks/sharepoint'],
        ['an integration webhook', '/api/integrations/webhooks/jira'],
        ['the CSP report beacon', '/api/csp-report'],
        ['the web-vitals beacon', '/api/telemetry/vitals'],
    ])('%s is untouched by the MFA gate (%s)', async (_label, path) => {
        const res = await middleware(req('POST', path), {} as any);
        expect(res.status).toBe(200);
        expect(mockGetToken).not.toHaveBeenCalled();
    });

    it('the gate is a no-op for any caller with no mfaPending claim', async () => {
        // A server-to-server credential produces no `mfaPending` at all. Prove
        // that directly rather than inferring it from the path exemptions
        // above: a token missing the field must not be treated as pending.
        mockGetToken.mockResolvedValue({
            sub: 'svc',
            role: 'READER',
            memberships: [{ slug: 'acme', role: 'READER', tenantId: 'tenant-1' }],
        });
        for (const path of ['/api/evidence', '/api/t/acme/risks', '/api/audit-log']) {
            const res = await middleware(req('GET', path), {} as any);
            expect(res.status).toBe(200);
        }
    });
});

// ── The allowlist — a pending user must be able to finish ────────────

describe('MFA gate — the challenge surface stays reachable', () => {
    it.each([
        ['the challenge page', '/t/acme/auth/mfa'],
        ['the enrolment page', '/t/acme/security/mfa'],
        ['the enrolment API', '/api/t/acme/security/mfa/enroll'],
        ['the challenge-verify API', '/api/t/acme/security/mfa/challenge/verify'],
    ])('%s is reachable while pending (%s)', async (_label, path) => {
        const res = await middleware(req('GET', path), {} as any);
        expect(res.status).toBe(200);
    });

    it('the enrolment page does not bounce back to the challenge', async () => {
        // Under a REQUIRED policy an unenrolled user is pending from first
        // sign-in, and the challenge page's "Set up MFA" button links here.
        // While `/t/<slug>/security/mfa` was gated, that click redirected
        // straight back to the challenge — a two-page loop with no way out.
        const res = await middleware(req('GET', '/t/acme/security/mfa'), {} as any);
        expect(res.headers.get('location')).toBeNull();
    });
});

// ── Nothing changes for a user who has completed the challenge ───────

describe('MFA gate — mfaPending false', () => {
    it.each([
        '/api/t/acme/risks',
        '/api/evidence',
        '/api/audit-log',
        '/t/acme/dashboard',
        '/',
    ])('%s passes once the challenge is done', async (path) => {
        mockGetToken.mockResolvedValue({ ...pendingToken('OWNER'), mfaPending: false });
        const res = await middleware(req('GET', path), {} as any);
        expect(res.status).toBe(200);
    });
});
