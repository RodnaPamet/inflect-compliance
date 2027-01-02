/**
 * Edge-compatible auth guard helpers.
 * Pure functions — no Node.js or Prisma imports.
 * Used by middleware.ts for path classification and redirect building.
 */
import { NextResponse } from 'next/server';

import { EDGE_ADMIN_ROLES } from './edge-admin-roles';
import { LAYERED_ADMIN_SECTION_REFUSED_ROLES, layeredModuleAdminSectionOf } from '@/lib/modules/layered-admin-section';
import { sanitizeRedirectPath } from './redirect-path';
import { shouldBlockAdminRequest } from '@/lib/security/admin-session-guard';

// ─── Public path allowlist ───
//
// The workspace picker (`/tenants`) is deliberately NOT here. It was, from
// R-1, "so it is reachable before an active tenant is set", but no gate in
// the middleware needs an active tenant for a path outside `/t/`, so the
// carve-out only changed what an UNAUTHENTICATED request got: the page's own
// `redirect('/login')`, which Next sends as a 307 carrying the whole root
// layout (about 800 KB, every i18n message; DAST rule 10044, 2026-11-13).
// Behind the gate it gets the edge's bodyless login redirect, and a session
// still owing its second factor is sent to the challenge rather than shown
// its workspaces.

const PUBLIC_PATH_PREFIXES = [
    '/login',
    '/register',
    '/forgot-password',  // Password-reset request page — unauthenticated users must reach it
    '/reset-password',   // Password-reset confirm page — reached from an emailed token link
    '/no-tenant',        // Landing page for uninvited users — must not gate-loop
    '/invite/',          // Invite preview page (tenant + org) — public so unauthenticated users can see invite details
    '/api/auth',         // Auth.js callbacks, session, csrf, providers
    '/api/invites/',     // Tenant invite redemption API (public) + start-signin cookie setter
    '/api/org/invite/',  // Org invite API (public) — preview/redeem + start-signin cookie setter, mirrors /api/invites/
    '/api/health',       // Health check (no auth) — deprecated alias
    '/api/livez',        // Liveness probe (no auth)
    '/api/readyz',       // Readiness probe (no auth)
    '/api/staging/seed', // Staging seed endpoint (token-gated internally)
    '/audit/shared',     // Shared audit pack read-only view (token-gated, no login)
    '/api/audit/shared', // Shared audit pack API endpoint (token-gated)
    '/vendor-assessment/',     // Epic G-3 — external respondent page (token-gated)
    '/api/vendor-assessment/', // Epic G-3 — external respondent API (token-gated)
    // Inflect Business P08.3d — a CRM booking link's page (token-gated). The
    // page asks the API's own link check (does it open, in which language);
    // the booking is read in the browser from `/api/crm-booking/<token>`
    // (PUBLIC_API_REGEXES below), which refuses every link it will not open
    // with one 404. Middleware edge-rate-limits this prefix per address
    // BEFORE this allow.
    '/crm-booking/',
    // Islestone module A9b2 — a public PM intake form (`/pm-forms/<publicId>`)
    // and a requester's confirmation page (`/pm-forms/confirm/<token>`). Both
    // read no session. The form page asks `resolvePublicIntakeForm`, which
    // answers one 404 for every form that is not open to the public; the
    // confirmation page reads nothing. Metered first
    // (`pmPublicIntakeRateKey`).
    '/pm-forms/',
    // Islestone module 8.4e — a PM public link's page (`/pm-share/<token>`): a
    // project's roadmap or one page, shown to anyone with the address. It reads
    // no session and asks `openPublicLink`, which answers one 404 for every
    // address that shows nothing now. Metered first (`pmPublicLinkRateKey`).
    '/pm-share/',
    // Trust Center — INTENTIONALLY public, unauthenticated compliance page at
    // /trust/<slug>. The page reads ONLY the curated TrustCenter row (enabled
    // ones), never tenant data. Middleware edge-rate-limits /trust/ BEFORE
    // this allow (see src/middleware.ts) to protect against scraping/DoS.
    '/trust/',
    '/_next',            // Next.js internals
];

const PUBLIC_PATH_EXACT = new Set([
    '/favicon.ico',
    '/robots.txt',
    '/sitemap.xml',
    // The web app manifest (`src/app/manifest.webmanifest/route.ts`): a browser
    // asks for it without the session's cookie, also from the sign-in page, and
    // a redirect to `/login` in its place would leave the product with no name
    // or icon to install. The product's name, icons and one address; no tenant.
    '/manifest.webmanifest',
    // Web Bot Auth key directory (docs/ai-architecture/web-bot-auth.md
    // Phase 1). Public keys only, no tenant data, 404 when unconfigured; the
    // per-IP read budget is charged in the handler. EXACT path: no other
    // `/.well-known/` path is opened by this entry.
    '/.well-known/http-message-signatures-directory',
    // MCP's OAuth discovery documents (#6120): what `/api/mcp` accepts and
    // where its token endpoint is. Static metadata built from APP_URL, no
    // tenant, no row; the per-IP read budget is charged in the handler. EXACT
    // paths, as above.
    '/.well-known/oauth-protected-resource',
    '/.well-known/oauth-protected-resource/api/mcp',
    '/.well-known/oauth-authorization-server',
    // Which other addresses of this deployment may use a passkey made on this
    // one (docs/mfa-session-security.md). The browser asks for it, with no
    // cookie. Our own public addresses, no tenant; the per-IP read budget is
    // charged in the handler. EXACT path, as above.
    '/.well-known/webauthn',
    // The vendor monitor's public bot page (Web Bot Auth Phase 2, D-L1-6):
    // its User-Agent links here. Reads no database row and names no tenant.
    // EXACT path: nothing else under `/bots/` is opened by this entry.
    '/bots/vendor-monitor',
    // The public home page and privacy policy (#5957): Google's OAuth
    // verification needs both reachable without signing in. Static copy only:
    // no database row, no tenant. EXACT paths: nothing under them is opened.
    '/about',
    '/privacy',
    // The phone's side of a passkey by QR code (`usecases/passkey-phone.ts`).
    // Nobody is signed in on the phone: the secret is in the fragment, which no
    // server sees, and the page hands it to `/api/auth/passkey-phone/`. The page
    // reads no row. EXACT path.
    '/passkey',
]);

const STATIC_EXTENSIONS = /\.(ico|png|jpg|jpeg|gif|svg|webp|css|js|woff|woff2|ttf|eot|map|json)$/;

/**
 * The directories `public/` serves. A static file is known by WHERE it lives,
 * never by its extension alone: the last segment of an app or API path is a
 * record id, a slug or a version, and may end in anything.
 * `tests/unit/guard.test.ts` holds this list equal to `public/` on disk.
 */
export const PUBLIC_ASSET_DIRS: readonly string[] = ['/swagger-ui/', '/vendor/'];

/**
 * A file served as it is on disk: one at the root (`/icon.svg`,
 * `/openapi.json`; no app route is a dynamic root segment) or one under a
 * `public/` directory. `/_next` is in PUBLIC_PATH_PREFIXES.
 */
function isStaticAsset(pathname: string): boolean {
    if (!STATIC_EXTENSIONS.test(pathname)) return false;
    return /^\/[^/]+$/.test(pathname) || PUBLIC_ASSET_DIRS.some((dir) => pathname.startsWith(dir));
}

/**
 * Public API routes that the prefix allowlist cannot express — they carry a
 * dynamic tenant slug or resource id in the MIDDLE of the path, so a prefix
 * would over-expose the whole tenant API. These are anonymous, token- or
 * slug-authed endpoints whose real authentication runs INSIDE the handler
 * (device-token verify; trust-center slug/token checks). The middleware
 * matcher only stops the blanket 401 so the request reaches that handler.
 *
 *   - `POST /api/t/<slug>/devices/report`            — device-agent token auth
 *   - `POST /api/trust/<slug>/access-request`        — anonymous gated-doc request
 *   - `GET  /api/trust/download/<token>`             — single-use download token
 *   - `GET|POST /api/crm-intake/<publicId>`          — a published CRM intake form
 *     (Inflect Business P03.1b): the form's public id names the workspace,
 *     and the handler refuses a workspace that does not hold CRM
 *   - `GET /api/crm-quote-document/<token>`          — a CRM quote customer link
 *     (P06.3a): the token's hash names the link, and the handler refuses a
 *     revoked or expired link, a workspace that does not hold CRM, and a link
 *     whose creator may no longer read the revision
 *   - `GET /api/dsar-export/<token>`                 — a one-person export's
 *     one-time link (F4): the token's hash names the export, and the handler
 *     refuses one that is not released, a lapsed link and a deleted workspace
 *   - `GET|POST /api/crm-booking/<token>`            — a CRM booking link
 *     (P08.3b): the token's hash names the link, and the handler refuses a
 *     revoked or lapsed link, a workspace that does not hold CRM, and a
 *     booking whose host may no longer read CRM
 *   - `POST /api/pm-intake/forms/<publicId>` and `POST /api/pm-intake/confirm`
 *     — a published PM intake form's submit, and its requester confirming
 *     their address (Islestone module A9b): the form's public id or the
 *     emailed token names the workspace, and the handlers refuse, with one
 *     404, a deployment whose switch is off, a form that is not open and a
 *     workspace that does not hold PM. Metered first (`pmPublicIntakeRateKey`)
 *   - `GET /api/pm-share/<token>/pictures/<ref>`     — one picture of a page
 *     shown to anyone with a link (Islestone module 8.4e): the token's hash
 *     names the link, and the handler refuses, with one 404, everything its
 *     page refuses and every picture that does not stand in the page's text
 *     now. Metered first (`pmPublicLinkRateKey`)
 *   - `POST /api/pm-email/resend`                    — the inbound email
 *     provider's webhook (Islestone module A9c): `admitResendWebhook` checks
 *     the deployment's switch, a per-IP limit, a body cap and the Svix
 *     signature before anything is read from the body, and the recipient's
 *     address names the workspace, which must hold PM
 *   - `POST /api/pm-chat/slack/{events,interactions,commands,options}` —
 *     Slack's deliveries to the PM module (Islestone module A38b, A38c):
 *     `acceptSlackRequest` checks the deployment's switch, a per-IP limit, a
 *     body cap and Slack's signature over the raw body before anything is
 *     parsed, and the Slack team names the workspace, which must hold PM. What
 *     a person does there runs as the member who linked that Slack user
 */
export const PUBLIC_API_REGEXES: readonly RegExp[] = [
    /^\/api\/t\/[^/]+\/devices\/report$/,
    /^\/api\/trust\/(?:[^/]+\/access-request|download\/[^/]+)$/,
    /^\/api\/crm-intake\/[^/]+$/,
    /^\/api\/crm-quote-document\/[^/]+$/,
    /^\/api\/dsar-export\/[^/]+$/,
    /^\/api\/crm-booking\/[^/]+$/,
    /^\/api\/pm-intake\/(?:forms\/[^/]+|confirm)$/,
    /^\/api\/pm-share\/[^/]+\/pictures\/[^/]+$/,
    /^\/api\/pm-email\/resend$/,
    /^\/api\/pm-chat\/slack\/(?:events|interactions|commands|options)$/,
];

/**
 * The edge's read-tier key for a PM public intake path (Islestone module A9b), or
 * `null` for any other path: `pmintakeform` for a form's page and its submit,
 * `pmintakeconfirm` for the confirmation page and its POST. Both are fixed words, so the
 * budget is the address's: a form's id and the emailed token are text the caller
 * typed, and a key that carried one would open a fresh budget for each value sent
 * (Islestone keys a form by its id too).
 */
export function pmPublicIntakeRateKey(pathname: string): string | null {
    if (pathname === '/api/pm-intake/confirm' || pathname.startsWith('/pm-forms/confirm/')) return 'pmintakeconfirm';
    return pathname.startsWith('/pm-forms/') || pathname === '/api/pm-intake' || pathname.startsWith('/api/pm-intake/') ? 'pmintakeform' : null;
}

/** Whether a path belongs to a PM public link (Islestone module 8.4e): its page, or a picture of it. */
export const isPmPublicLinkPath = (pathname: string): boolean => pathname.startsWith('/pm-share/') || pathname.startsWith('/api/pm-share/');

/**
 * The edge's read-tier key for a PM public link, or `null` for any other path: `pmshare`
 * for the page, `pmsharepicture` for its pictures, which a page asks for many at a time.
 * Fixed words, as {@link pmPublicIntakeRateKey}'s are and for its reason: a guessed token
 * must not buy a budget of its own.
 */
export function pmPublicLinkRateKey(pathname: string): string | null {
    if (!isPmPublicLinkPath(pathname)) return null;
    return pathname.startsWith('/api/') ? 'pmsharepicture' : 'pmshare';
}

/**
 * Endpoints whose caller is a MACHINE, not a browser session.
 *
 * These were all unreachable. The edge gate runs
 * `isPublicPath(pathname)` and then, on a missing JWT,
 * `if (isApiRoute(pathname)) return unauthorizedJson()` — so a caller with
 * no NextAuth cookie is refused BEFORE the handler that would have
 * authenticated it. Stripe, Microsoft Graph, a SCIM IdP and
 * an MCP client all send exactly that request, and all got 401.
 *
 * Nothing about the routes looked wrong, which is why this survived: every
 * one of them verifies its own caller, correctly, in code that never ran.
 * The gap was that "authenticates itself" was never expressed to the edge.
 *
 * Each entry below MUST authenticate inside the handler. That is not a
 * convention — `tests/guards/machine-caller-paths-self-authenticate.test.ts`
 * fails if an entry here has no in-handler gate, because an allowlist entry
 * without one is a hole, and this list is the only thing standing between a
 * public prefix and the tenant API.
 *
 * And "the handler" means EVERY handler the file exports. Matching here is
 * path-scoped, not method-scoped: an entry added for one credential-less
 * method opens the others too. That is how `GET /api/security/csp-report`
 * came to serve the cross-tenant CSP violation buffer to the internet
 * (#2103) while its own comment said the middleware protected it. If a
 * route needs one method open and another closed, the closed one gates
 * itself in code — there is no way to say so here.
 */
export const MACHINE_CALLER_PREFIXES = [
    // Bearer SCIM token, tenant-scoped — `authenticateScimRequest`
    // (src/lib/scim/auth.ts). The IdP has no cookie by construction.
    '/api/scim',
    // `stripe-signature` header verified against the raw body by
    // `constructWebhookEvent`. The route's own docblock already said
    // "Public (no auth), but verifies signature".
    '/api/stripe/webhook',
    // Graph validation-token handshake plus a `clientState` anti-spoof
    // check against the stored subscription id. Its header comment reads
    // "Unauthenticated by design (Graph is the caller)" — which was true
    // of the handler and false of the deployment.
    '/api/webhooks/sharepoint',
    // Per-provider raw-body signature verification; the tenant is resolved
    // from the IntegrationConnection and never from the caller.
    '/api/integrations/webhooks',
    // `Bearer <TenantApiKey>` → `verifyMcpCredential` → verifyApiKey with
    // an `mcp:read` capability scope.
    '/api/mcp',
    // The inbound A2A endpoint (#3679): another organisation's agent, which has
    // no cookie by construction. Its OWN entry rather than a widening of the
    // `iflk_` carve-out on `/api/t/**`, which also skips the admin-role and MFA
    // gates (`matchTenantApiKeyRequest`). The edge decides nothing here: the
    // handler checks the peer's `iflp_` credential, its Ed25519 signature over
    // the exact body, its card pin and its kill before it reads the body
    // (`handleInboundA2a`).
    '/api/a2a',
    // The Agent 365 messaging endpoint (Step 6b): Microsoft's Bot Framework
    // Connector, delivering a Teams or Outlook message to an agent, which has
    // no cookie by construction. The handler verifies the Connector's signed
    // token for the addressed agent identity before it acts on anything
    // (`handleInboundAgent365Message`).
    '/api/agent365',
    // Browser-sent CSP violation reports. Credential-less by spec — the
    // browser will not attach cookies, so requiring one guarantees zero
    // reports. Protected by a per-IP report limiter and a 16 KB body cap.
    // POST only, in intent: the GET on the same path returns the
    // process-wide violation buffer and gates itself on
    // PLATFORM_ADMIN_API_KEY, because this list cannot express a method.
    '/api/security/csp-report',
    '/api/csp-report',
    // Web-vitals beacon, same reasoning: `navigator.sendBeacon` from a page
    // that may not yet have a session.
    '/api/telemetry/vitals',
    /*
        Platform-operator routes, gated on PLATFORM_ADMIN_API_KEY (#3132).

        The same defect this list was created for, missed when it was written:
        all four routes verify the platform key correctly, in code that never
        ran, because an operator's `curl` carries no NextAuth cookie and the
        edge refused it at `middleware.ts`'s `!token` branch. A correct key and
        a wrong key returned byte-identical 401s, which is what kept it hidden.

        The kill switch is the reason this matters rather than being tidy:
        `/api/admin/agent-kill-switch` exists to stop every agent at once, and
        its only remote control was unreachable.

        SAFE ONLY BECAUSE EVERY METHOD GATES ITSELF, and that is checked rather
        than assumed — matching here is path-scoped, so this entry opens all
        four files and any added later. `machine-caller-paths-self-authenticate`
        derives the population from the directory and asserts a gate inside
        EVERY exported handler, which is the lesson `/api/security/csp-report`
        taught at the cost of serving a cross-tenant buffer to the internet
        (#2103).

        A sibling stem like `/api/administrators` is NOT opened: the matcher
        above is exact-or-subpath, never a bare `startsWith`.
    */
    '/api/admin',
    // The LLM evaluation nightlies' switch read (owner decision 2026-11-27).
    // A GitHub Actions runner, which has no cookie by construction, asks on
    // each scheduled run whether its nightly is on. GET only, and it gates
    // itself: `Authorization: Bearer <EVALS_SWITCH_READ_TOKEN>` compared in
    // constant time by `verifyEvalsSwitchReadToken`, 503 while no token is
    // configured. It answers three booleans and nothing else. EXACT-or-subpath
    // like every entry, so `/api/evals` and its other children stay closed.
    '/api/evals/nightly-switches',
];

/**
 * Check if a pathname is public (should bypass auth).
 */
export function isPublicPath(pathname: string): boolean {
    // Exact matches
    if (PUBLIC_PATH_EXACT.has(pathname)) return true;

    // Prefix matches
    if (PUBLIC_PATH_PREFIXES.some((p) => pathname.startsWith(p))) return true;

    // Regex matches — public API routes with a dynamic segment mid-path.
    if (PUBLIC_API_REGEXES.some((re) => re.test(pathname))) return true;
    // Exact match OR a `<prefix>/…` sub-path. Deliberately NOT a bare
    // `startsWith`: that would make `/api/mcp` also open `/api/mcp-admin`,
    // and an allowlist whose entries quietly cover their own siblings is
    // the shape that turns one intended hole into several.
    if (MACHINE_CALLER_PREFIXES.some(
        (p) => pathname === p || pathname.startsWith(p.endsWith('/') ? p : `${p}/`),
    )) return true;

    return isStaticAsset(pathname);
}

/**
 * The `iflk_` API-key prefix, duplicated for the Edge runtime.
 *
 * The canonical definition is `API_KEY_PREFIX` in
 * `src/lib/auth/api-key-auth.ts`, which cannot be imported here: that
 * module pulls in Prisma and `node:crypto`, and this file is bundled into
 * the Edge middleware. The duplication is checked, not trusted —
 * `tests/unit/edge-api-key-request.test.ts` imports both and fails if they
 * diverge, and it also pins `matchTenantApiKeyRequest` to accept exactly the
 * header shapes `extractBearerToken` + `isApiKeyToken` accept. A rename on
 * either side therefore turns CI red rather than silently re-closing the
 * partner surface.
 */
export const EDGE_API_KEY_PREFIX = 'iflk_';

/**
 * FNV-1a (32-bit) over the presented API key, hex-encoded.
 *
 * Used ONLY to derive a per-key rate-limit bucket. Deliberately NOT a
 * truncation of the key: `checkApiReadRateLimit` logs its `tenantSlug` argument at WARN level
 * on every 429 (`apiReadRateLimit.ts` — "API read rate limit exceeded"), so a
 * truncated key would write live key material into structured logs exactly
 * when a caller is being abusive. A 32-bit digest of a 192-bit-entropy secret
 * is not invertible, and a bucket collision between two keys costs at most a
 * shared 120/min budget.
 */
function fnv1a32(input: string): string {
    let h = 0x811c9dc5;
    for (let i = 0; i < input.length; i++) {
        h ^= input.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
}

/**
 * Recognise a tenant-API request that carries an `iflk_` API key instead of a
 * session cookie, and return the rate-limit scope to meter it under.
 * Returns null for anything else.
 *
 * #2224 — `getToken()` reads `Authorization: Bearer`, tries to JWE-decode
 * whatever it finds, and returns null on an `iflk_` key. The edge then 401s a
 * key-only caller before `tryApiKeyAuth` (wired into BOTH `getTenantCtx` and
 * `getLegacyCtx`) ever runs, so the partner flow documented in
 * `docs/api-consumer-guide.md` could not work on any of the 305 tenant routes.
 *
 * This is deliberately a RECOGNITION, not a verification. Nothing here decides
 * whether the key is real, unexpired, unrevoked or scoped — Prisma is not
 * reachable from the Edge runtime, and the handler is and remains the sole
 * authority (`verifyApiKey` → `tryApiKeyAuth`, which THROWS 401 on an invalid
 * key rather than falling back to the cookie). The edge only decides "this is
 * not a browser session, let the handler judge it".
 *
 * Narrow by construction, because the fall-through skips the JWT-derived edge
 * gates (admin role, MFA, tenant-access):
 *   - `/api/t/**` only — the surface the credential is documented for.
 *   - `Bearer <token>` parsed exactly as `extractBearerToken` parses it.
 *   - `iflk_` prefix required.
 * The tenant-access gate this bypasses is replaced in the handler:
 * `getTenantCtx` rejects a key whose tenant is not the slug in the URL.
 */
export function matchTenantApiKeyRequest(
    pathname: string,
    authorization: string | null | undefined,
): string | null {
    if (!pathname.startsWith('/api/t/')) return null;
    if (!authorization) return null;
    // Mirror of `extractBearerToken`: exactly two space-separated parts, the
    // first case-insensitively "bearer".
    const parts = authorization.split(' ');
    if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer') return null;
    const token = parts[1];
    if (!token.startsWith(EDGE_API_KEY_PREFIX)) return null;
    return `apikey:${fnv1a32(token)}`;
}

/**
 * Check if a pathname is an API route.
 */
export function isApiRoute(pathname: string): boolean {
    return pathname.startsWith('/api/');
}

/**
 * Check if a pathname requires admin role.
 * Recognizes both flat and tenant-scoped admin paths.
 */
export function isAdminPath(pathname: string): boolean {
    // Flat: /admin, /api/admin
    if (pathname.startsWith('/admin') || pathname.startsWith('/api/admin')) return true;
    // Tenant-scoped: /t/:slug/admin, /api/t/:slug/admin
    if (/^\/t\/[^/]+\/admin/.test(pathname)) return true;
    if (/^\/api\/t\/[^/]+\/admin/.test(pathname)) return true;
    return false;
}

/**
 * Check if a pathname is a tenant-scoped route.
 */
export function isTenantPath(pathname: string): boolean {
    return pathname.startsWith('/t/') || pathname.startsWith('/api/t/');
}

/**
 * Check if a pathname is an org-scoped route.
 *
 * Mirror of `isTenantPath` for the hub-and-spoke organization layer.
 * Used by the middleware-level org-access gate (GAP O4-1) to decide
 * whether to apply the JWT-bound org membership check on top of the
 * existing layout/page/API guards.
 */
export function isOrgPath(pathname: string): boolean {
    return pathname.startsWith('/org/') || pathname.startsWith('/api/org/');
}

/**
 * Paths that stay reachable while `mfaPending` is true.
 *
 * This is an ALLOWLIST, and since #2223 it is the ONLY thing that softens
 * MFA enforcement. The middleware used to gate MFA on
 * `isTenantPath(pathname) && !isMfaAllowedPath(pathname)`, which enforced by
 * URL SHAPE while authorization is enforced per route — so a session that had
 * presented a password and not a second factor was refused on `/api/t/**` and
 * admitted on all 93 flat API routes, 19 of which build a full tenant context
 * through `getLegacyCtx` (`/api/audit-log`, `/api/evidence`, `/api/findings`,
 * …), plus `/api/org/**` and `/api/admin`. The check is now "every
 * authenticated request except these".
 *
 * Public and machine-caller paths are NOT listed here and do not need to be:
 * `isPublicPath` returns them at step 1 of the middleware, before the JWT is
 * ever read, so `/api/auth/`, the health probes, `/api/scim`, `/api/mcp`, the
 * webhooks and the CSP-report beacon never reach the MFA branch at all. A
 * server-to-server caller also carries no `mfaPending` claim, so the check
 * would be a no-op for it even if it did.
 *
 * What IS here is the enrolment + challenge surface, because a user cannot
 * clear `mfaPending` without it:
 *
 *   - `/t/<slug>/auth/mfa`        — the challenge page.
 *   - `/t/<slug>/security/mfa`    — the ENROLMENT page. Under a REQUIRED
 *     policy an unenrolled user is `mfaPending` from first sign-in, and the
 *     challenge page's own "Set up MFA" button points here; without this
 *     entry that click bounced straight back to the challenge, so a
 *     REQUIRED-policy tenant could not onboard anyone. The docstring above
 *     claimed enrolment worked long before it did.
 *   - `/api/t/<slug>/security/mfa/**` — the APIs both of those pages call.
 *   - `/api/auth/` — sign-out, session, csrf. Redundant with `isPublicPath`
 *     and kept because this predicate is also read on its own.
 *
 * Adding an entry here creates a surface a half-authenticated session can
 * reach. Add only what is needed to COMPLETE the challenge.
 */
export function isMfaAllowedPath(pathname: string): boolean {
    // MFA challenge page, enrolment page, and the APIs those two pages call.
    //
    // Every pattern is ANCHORED on a segment boundary. An unanchored
    // `/security/mfa` prefix also matches `/security/mfa/policy` and
    // `/security/mfa-policy`, and `PUT` on the policy route is gated on
    // `admin.manage` and nothing else — `updateTenantMfaPolicy` has an
    // anti-lockout check for switching TO required and none for switching
    // AWAY. So an mfaPending ADMIN holding only a password could have sent
    // `{"mfaPolicy":"DISABLED"}`, signed out and back in fully authenticated,
    // and turned MFA off for every user in the tenant. The allowlist must
    // admit only what COMPLETES a challenge, never what redefines whether one
    // is required.
    if (/^\/t\/[^/]+\/auth\/mfa(?:\/|$)/.test(pathname)) return true;
    if (/^\/t\/[^/]+\/security\/mfa(?:\/|$)/.test(pathname)) return true;
    // Enumerated, not prefixed: `enroll` and `challenge` are the two the
    // challenge and enrolment pages call. A future sibling under this path is
    // NOT admitted by default, which is the failure mode above.
    if (/^\/api\/t\/[^/]+\/security\/mfa\/(?:enroll|challenge)(?:\/|$)/.test(pathname)) return true;
    // Auth callbacks (sign-out, etc.)
    if (pathname.startsWith('/api/auth/')) return true;
    return false;
}

// The open-redirect rule lives in `./redirect-path` so the client sign-in
// page can hold it too; re-exported here for the server callers.
export { sanitizeRedirectPath };

/**
 * Build a login redirect URL with a safe 'next' parameter.
 */
export function buildLoginRedirect(
    baseUrl: string,
    pathname: string
): URL {
    const loginUrl = new URL('/login', baseUrl);
    const safeNext = sanitizeRedirectPath(pathname);
    if (safeNext !== '/') {
        loginUrl.searchParams.set('next', safeNext);
    }
    return loginUrl;
}

/**
 * Return a 401 Unauthorized JSON response for API routes.
 */
export function unauthorizedJson(): NextResponse {
    return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401 }
    );
}

/**
 * Return a 403 Forbidden JSON response.
 */
export function forbiddenJson(reason?: string): NextResponse {
    return NextResponse.json(
        { error: reason || 'Forbidden' },
        { status: 403 }
    );
}

/**
 * Extract the tenant slug from a tenant-scoped URL path.
 *
 * Handles both:
 *   /t/:slug/...           → slug
 *   /api/t/:slug/...       → slug
 *
 * Returns null for any path that is not tenant-scoped.
 */
export function extractTenantSlugFromPath(pathname: string): string | null {
    // /t/:slug/...  or  /t/:slug (trailing-slash-less)
    const webMatch = pathname.match(/^\/t\/([^/]+)(?:\/|$)/);
    if (webMatch) return webMatch[1];

    // /api/t/:slug/...
    const apiMatch = pathname.match(/^\/api\/t\/([^/]+)(?:\/|$)/);
    if (apiMatch) return apiMatch[1];

    return null;
}

/**
 * The workspace whose MFA challenge this request must pass first, if any, for
 * the session's NON-primary workspaces (`mfaPendingTenantIds`; the primary one
 * is `mfaPending`, handled before this):
 *   - a path inside a pending workspace answers that workspace;
 *   - an org path answers the first pending workspace, because an org route
 *     exposes a portfolio that includes it;
 *   - any other path answers nothing.
 * Paths that must stay reachable mid-challenge are the caller's to exempt
 * (`isMfaAllowedPath`). See `src/lib/auth/workspace-mfa.ts`.
 */
export function pendingMfaWorkspaceSlug(
    pathname: string,
    token: {
        memberships?: ReadonlyArray<{ slug: string; tenantId: string }> | null;
        mfaPendingTenantIds?: readonly string[] | null;
    },
): string | null {
    const pending = new Set(token.mfaPendingTenantIds ?? []);
    if (pending.size === 0) return null;
    const memberships = token.memberships ?? [];
    const slug = extractTenantSlugFromPath(pathname);
    if (slug) {
        const membership = memberships.find((m) => m.slug === slug);
        return membership && pending.has(membership.tenantId) ? slug : null;
    }
    if (isOrgPath(pathname)) {
        return memberships.find((m) => pending.has(m.tenantId))?.slug ?? null;
    }
    return null;
}

/**
 * Pure gate function: check whether a user's memberships array allows access
 * to the given path. Extracted as a pure function so it can be unit-tested
 * without Next.js framework machinery.
 *
 * R-1: `memberships` replaces the old single-slug `jwtTenantSlug` parameter.
 * A user is allowed through to `/t/:slug/...` if ANY of their memberships
 * contains a matching slug.
 *
 * Returns:
 *   'allow'             — pass through
 *   'no_tenant_access'  — authed user has no tenant memberships at all
 *   'cross_tenant'      — the URL slug is not in any of the user's memberships
 *
 * `membershipsTruncated` — set when the JWT carries only a capped subset
 * of the user's memberships (see `MAX_JWT_MEMBERSHIPS` in `auth.ts`). A
 * slug-miss is then NOT definitive — the slug may be a membership that
 * did not fit — so the gate returns 'allow' and lets the authoritative,
 * DB-backed server-side check (`TenantLayout` / `getTenantCtx`) decide.
 * This is safe because the middleware gate is the early-rejection layer,
 * never the sole authority.
 */
export type TenantGateResult = 'allow' | 'no_tenant_access' | 'cross_tenant';

export function checkTenantAccess(
    pathname: string,
    memberships: ReadonlyArray<{ slug: string }> | null | undefined,
    membershipsTruncated = false,
): TenantGateResult {
    // Only gate tenant-scoped routes.
    const urlSlug = extractTenantSlugFromPath(pathname);
    if (!urlSlug) return 'allow';

    // Public paths that should always pass (e.g. MFA challenge within a tenant URL).
    // Already checked upstream in isPublicPath, but be defensive.
    if (isPublicPath(pathname)) return 'allow';

    // An empty list is unambiguous — a truncated list is never empty, so
    // this genuinely means the user holds no memberships.
    if (!memberships || memberships.length === 0) return 'no_tenant_access';

    if (!memberships.some((m) => m.slug === urlSlug)) {
        // Slug not in the (possibly capped) list. If capped, defer to
        // the server-side gate rather than redirect a legitimate member.
        return membershipsTruncated ? 'allow' : 'cross_tenant';
    }
    return 'allow';
}

// ── Admin-path gate ──────────────────────────────────────────────────

/**
 * The built-in roles the edge admits to an admin path. OWNER is strictly
 * superior to ADMIN. Defined in `./edge-admin-roles` so the admin pages, which
 * are client components, apply the same set (#4581 B).
 */
export { EDGE_ADMIN_ROLES };

/**
 * The ONLY admin paths the edge admits an `AI_ADMIN` to (#3699) — tenant
 * templates, `[slug]` standing for the URL's tenant slug, each matched as the
 * path itself or a sub-path on a SEGMENT boundary.
 *
 * `AI_ADMIN` runs the agent register and holds the agent keys and no
 * tenant-wide admin key, so it reaches exactly the admin surface those keys
 * gate:
 *
 *   - `/api/t/[slug]/admin/agents`          every agent admin API — the
 *     register, policy cards, tool grants, the kill switch, harness scans and
 *     scanner keys, parameter sets, reports, skills, and the two-step
 *     ownership transfer (`admin.agent_ownership`);
 *   - `/api/t/[slug]/admin/mcp/quarantine`  the quarantine triage read, gated
 *     `admin.agent_registry` — the one agent-key API outside `/admin/agents`,
 *     and the only data path of `/agents/quarantine`;
 *   - `/t/[slug]/admin/agents`, `/t/[slug]/admin/mcp/agent-receipts`,
 *     `/t/[slug]/admin/mcp/quarantine`  the agent PAGES still under `/admin`,
 *     all compatibility redirects to `/t/[slug]/agents/**`, which is not an
 *     admin path at all.
 *
 * NOT `/admin/mcp` itself (agent CREDENTIALS, `admin.view`), not
 * `/admin/security-settings/agent-enforcement` (`admin.manage`), not
 * `/admin/agent-driver` (`admin.tenant_lifecycle`): those keys are tenant-wide
 * and the role holds none of them. Every other `/admin/**` path refuses it.
 *
 * The edge only PRE-FILTERS. The handler's literal `requirePermission` stays
 * the authority on every one of these routes, and is what writes
 * `AUTHZ_DENIED`. `tests/unit/ai-admin-edge-allowlist.test.ts` pins this list
 * by exact set equality and runs the real middleware for an AI_ADMIN against a
 * sample of every other admin root, derived from the filesystem.
 */
export const AI_ADMIN_ADMIN_PATH_PREFIXES: readonly string[] = [
    '/api/t/[slug]/admin/agents',
    // A2A host consumers (#3861). NOT an expansion of what an AI_ADMIN can
    // already do, which is the reason this is a one-line addition rather than
    // a decision to escalate:
    //
    //   · the routes are gated on `admin.agent_registry` and
    //     `admin.agent_kill_switch`, both of which an AI_ADMIN already HOLDS;
    //   · `/api/t/[slug]/admin/agents` is already listed above, and the PEER
    //     A2A routes live under it — so an AI_ADMIN can already issue a
    //     credential that admits ANOTHER ORGANISATION'S agent. Admitting a
    //     host consumer is the same authority over the same keys.
    //
    // `tests/unit/ai-admin-handler-authz.test.ts` is what forced the choice,
    // and it leaves no third option: a route OUTSIDE this list may not name a
    // key an AI_ADMIN holds. The alternative was to move the routes under
    // `admin/agents/host-consumers`, which was rejected — a catch-all
    // `admin/agents(/.*)?` rule and the `[agentId]` segment both match it, so
    // the word "host-consumers" would become an agent id nobody could ever
    // use. A separate `admin/a2a` subtree keeps the paths unambiguous.
    '/api/t/[slug]/admin/a2a',
    // The lightweight agent builder (Inflect Business P11.3c; U25). Not an
    // expansion either: every route takes `admin.agent_registry`, which an
    // AI_ADMIN already holds, over the register's own usecases (register,
    // profile versions, risk assessment, switch-on), and narrows them to
    // agents whose whole authority is module tools. The same test that
    // placed `admin/a2a` here places this.
    '/api/t/[slug]/admin/agent-builder',
    '/api/t/[slug]/admin/mcp/quarantine',
    '/t/[slug]/admin/agents',
    '/t/[slug]/admin/mcp/agent-receipts',
    '/t/[slug]/admin/mcp/quarantine',
];

/**
 * Whether `pathname` is inside `AI_ADMIN_ADMIN_PATH_PREFIXES`.
 *
 * Fails closed on anything not in canonical form, because an allowlist that
 * reasons about segments must be shown segments: a percent-encoding (`%2F`
 * would make `agents%2F..%2Fmembers` one segment to this function and a
 * different route to a decoder downstream), a backslash, an empty segment
 * (`//`), or a `.`/`..` segment. The URL parser normalises dot segments before
 * the middleware sees the path; refusing them here costs nothing and does not
 * depend on it. A prefix is matched as itself or `<prefix>/…`, never by bare
 * `startsWith`, so `/admin/agents-evil` and `/admin/agentsX` are not inside
 * `/admin/agents`.
 */
export function isAiAdminAdminPath(pathname: string): boolean {
    const template = tenantPathTemplate(pathname);
    if (template === null) return false;
    return AI_ADMIN_ADMIN_PATH_PREFIXES.some(
        (prefix) => template === prefix || template.startsWith(`${prefix}/`),
    );
}

/**
 * `pathname` as a tenant TEMPLATE — `/api/t/acme/admin/agents` →
 * `/api/t/[slug]/admin/agents` — or `null` when it is not a tenant path in
 * canonical form (see `isAiAdminAdminPath` for what canonical means and why
 * anything else fails closed). A single trailing slash is the path itself and
 * is dropped.
 */
function tenantPathTemplate(pathname: string): string | null {
    if (/[%\\]/.test(pathname)) return null;
    const match = pathname.match(/^(\/api)?\/t\/([^/]+)(\/.*)?$/);
    if (!match) return null;
    const rest = match[3] ?? '';
    const segments = rest.split('/').slice(1);
    // A single trailing slash is the path itself; any other empty segment is not canonical.
    const inner = segments.length > 0 && segments[segments.length - 1] === '' ? segments.slice(0, -1) : segments;
    if ([match[2], ...inner].some((s) => s === '' || s === '.' || s === '..')) return null;
    return `${match[1] ?? ''}/t/[slug]${rest}`;
}

// ── External auditor gate (#6041) ────────────────────────────────────

/**
 * The only tenant paths the edge admits an `EXTERNAL_AUDITOR` to — tenant
 * templates, each matched as the path itself or a sub-path on a SEGMENT
 * boundary, GET or HEAD only:
 *
 *   - `/t/[slug]/external-audit`      the external-audit screens, in their own
 *     frame beside `(app)` (owner decision 2026-12-02; built in Step 14);
 *   - `/api/t/[slug]/external-audit`  their read API.
 *
 * Plus the MFA challenge and enrolment paths (`isMfaAllowedPath`), any method,
 * so a workspace that requires MFA can be signed in to at all: the edge sends a
 * pending session to `/t/<slug>/auth/mfa` first, and refusing that page would
 * bounce the two redirects off each other for ever.
 *
 * The role is rung 0 with an all-false permission set, so every other route
 * refuses it anyway; this list is what keeps a route added later from leaking
 * to it by accident. Read-only on purpose: the namespace never writes, and a
 * POST to a page path is a server action. A non-canonical path (`%`, `\`, an
 * empty or dot segment) is refused, as for `AI_ADMIN`.
 *
 * The edge only PRE-FILTERS. `getTenantCtx`, `getLegacyCtx` and the `(app)`
 * layout refuse the role on the server. Pinned by
 * `tests/unit/external-auditor-edge-allowlist.test.ts`. The list and the home
 * live in the dependency-free `./external-audit-paths`.
 */
import { EXTERNAL_AUDITOR_PATH_PREFIXES } from './external-audit-paths';
export { EXTERNAL_AUDITOR_PATH_PREFIXES };
export { externalAuditHome } from './external-audit-paths';

/**
 * The request header the middleware stamps with the request's own path on every
 * pass-through request, overwriting whatever the client sent. Read by the
 * `(app)` layout, which is not handed the path otherwise.
 */
export const PATHNAME_HEADER = 'x-inflect-pathname';

/**
 * The edge's question for one request: the tenant to send a refused External
 * auditor home to, or `null` when this gate has nothing to say — not a tenant
 * path, no claim entry for its tenant (a capped claim defers to the server
 * gates), another role there, or a path the role may reach.
 */
export function externalAuditorRefusalSlug(
    pathname: string,
    method: string | null | undefined,
    memberships: ReadonlyArray<{ slug: string; role: string }> | null | undefined,
): string | null {
    const urlSlug = extractTenantSlugFromPath(pathname);
    if (!urlSlug) return null;
    const here = memberships?.find((m) => m.slug === urlSlug);
    if (here?.role !== 'EXTERNAL_AUDITOR') return null;
    return checkExternalAuditorAccess(pathname, method) === 'deny' ? urlSlug : null;
}

export function checkExternalAuditorAccess(
    pathname: string,
    method: string | null | undefined,
): 'allow' | 'deny' {
    if (isMfaAllowedPath(pathname)) return 'allow';
    const m = (method ?? '').toUpperCase();
    if (m !== 'GET' && m !== 'HEAD') return 'deny';
    const template = tenantPathTemplate(pathname);
    if (!template) return 'deny';
    return EXTERNAL_AUDITOR_PATH_PREFIXES.some(
        (prefix) => template === prefix || template.startsWith(`${prefix}/`),
    )
        ? 'allow'
        : 'deny';
}

// ── Client gate (Infleqt Audit 2a, #6231) ────────────────────────────

/**
 * The only tenant paths the edge admits a `CLIENT` to — tenant templates, each
 * matched as the path itself or a sub-path on a SEGMENT boundary, GET or HEAD
 * only in deploy 1:
 *
 *   - `/t/[slug]/client`      the Client's screens, in their own frame beside
 *     `(app)` (owner decision 2026-12-11, as for the External auditor);
 *   - `/api/t/[slug]/client`  their API (Phase 3).
 *
 * Plus the MFA challenge and enrolment paths (`isMfaAllowedPath`), any method,
 * for the reason the External auditor's gate gives. The role is rung 0 with an
 * all-false permission set, so every other route refuses it anyway; this list
 * keeps a route added later from leaking to it. GET/HEAD under the namespace,
 * and the writes in `CLIENT_WRITE_TEMPLATES` (3b, #6237) by their exact method
 * and template, never cross-site (`shouldBlockAdminRequest`, the admin API's
 * Sec-Fetch-Site rule). A non-canonical path is refused.
 *
 * The edge only PRE-FILTERS: `getTenantCtx`, `getLegacyCtx` and the `(app)`
 * layout refuse the role on the server. Pinned by
 * `tests/unit/client-edge-allowlist.test.ts`.
 */
import { CLIENT_PATH_PREFIXES, CLIENT_WRITE_TEMPLATES, matchesClientWriteTemplate } from './client-paths';
export { CLIENT_PATH_PREFIXES, CLIENT_WRITE_TEMPLATES };
export { clientHome } from './client-paths';

/**
 * The tenant to send a refused Client home to, or `null` when this gate has
 * nothing to say: not a tenant path, no claim entry for its tenant (a capped
 * claim defers to the server gates), another role there, or a path the role
 * may reach.
 */
export function clientRefusalSlug(
    pathname: string,
    method: string | null | undefined,
    memberships: ReadonlyArray<{ slug: string; role: string }> | null | undefined,
    /** The request's headers: a write is refused from another site (`Sec-Fetch-Site`). */
    headers?: Pick<Headers, 'get'> | null,
): string | null {
    const urlSlug = extractTenantSlugFromPath(pathname);
    if (!urlSlug) return null;
    const here = memberships?.find((m) => m.slug === urlSlug);
    if (here?.role !== 'CLIENT') return null;
    return checkClientAccess(pathname, method, headers?.get('sec-fetch-site') ?? null) === 'deny' ? urlSlug : null;
}

export function checkClientAccess(
    pathname: string,
    method: string | null | undefined,
    secFetchSite?: string | null,
): 'allow' | 'deny' {
    if (isMfaAllowedPath(pathname)) return 'allow';
    const m = (method ?? '').toUpperCase();
    const template = tenantPathTemplate(pathname);
    if (!template) return 'deny';
    if (m === 'GET' || m === 'HEAD') {
        return CLIENT_PATH_PREFIXES.some((prefix) => template === prefix || template.startsWith(`${prefix}/`))
            ? 'allow'
            : 'deny';
    }
    // A write (3b): only a named template, and never from another site.
    if (!CLIENT_WRITE_TEMPLATES.some((w) => w.method === m && matchesClientWriteTemplate(template, w.template))) {
        return 'deny';
    }
    return shouldBlockAdminRequest(secFetchSite, m) ? 'deny' : 'allow';
}

// ── Project guest gate (module map, 8.4f) ────────────────────────────

/**
 * What the edge admits a `PROJECT_GUEST` to: the listed routes and pages of the
 * Islestone module, each by its exact template and method
 * (`src/lib/modules/pm/contract/guest-routes.ts`), and the MFA challenge and
 * enrolment paths (`isMfaAllowedPath`), any method, for the reason the External
 * auditor's gate gives. A write never cross-site (`shouldBlockAdminRequest`), as the
 * Client's. Everything else refuses, the rest of the module first, and a route or
 * page added tomorrow with it. A non-canonical path is refused.
 *
 * The edge only PRE-FILTERS: `getTenantCtx` reads the same list and gives a listed
 * request its keys, `getLegacyCtx` refuses the role, and so does the `(app)` layout
 * but for a listed page. Pinned by `tests/unit/project-guest-edge-allowlist.test.ts`.
 */
import { pmGuestAccessTo, type PmGuestAccess } from '@/lib/modules/pm/contract/guest-routes';
export { projectGuestHome, PROJECT_GUEST_WITHOUT_MODULE } from './project-guest-paths';

/** What a guest's request to `pathname` asks and holds, or null: the list does not name it. */
export function projectGuestAccess(pathname: string, method: string | null | undefined): PmGuestAccess | null {
    return pmGuestAccessTo(tenantPathTemplate(pathname), method);
}

/** Whether the claim names this request's workspace as one where the person is a guest. */
export function isProjectGuestAt(pathname: string, memberships: ReadonlyArray<{ slug: string; role: string }> | null | undefined): boolean {
    const urlSlug = extractTenantSlugFromPath(pathname);
    return urlSlug !== null && memberships?.find((m) => m.slug === urlSlug)?.role === 'PROJECT_GUEST';
}

/**
 * The tenant to send a refused guest home to, or `null` when this gate has nothing
 * to say, as `clientRefusalSlug`.
 */
export function projectGuestRefusalSlug(
    pathname: string,
    method: string | null | undefined,
    memberships: ReadonlyArray<{ slug: string; role: string }> | null | undefined,
    headers?: Pick<Headers, 'get'> | null,
): string | null {
    if (!isProjectGuestAt(pathname, memberships)) return null;
    return checkProjectGuestAccess(pathname, method, headers?.get('sec-fetch-site') ?? null) === 'deny' ? extractTenantSlugFromPath(pathname) : null;
}

export function checkProjectGuestAccess(
    pathname: string,
    method: string | null | undefined,
    secFetchSite?: string | null,
): 'allow' | 'deny' {
    if (isMfaAllowedPath(pathname)) return 'allow';
    if (!projectGuestAccess(pathname, method)) return 'deny';
    const m = (method ?? '').toUpperCase();
    // A read may come from another site: a link in somebody's webmail is one.
    if (m === 'GET' || m === 'HEAD') return 'allow';
    return shouldBlockAdminRequest(secFetchSite, m) ? 'deny' : 'allow';
}

/**
 * The static directories beside `[agentId]` under
 * `src/app/api/t/[tenantSlug]/admin/agents/`. A single segment after
 * `/admin/agents/` is an AGENT ID only when it is none of these.
 *
 * A name this list does not know is read as an agent id, so the edge would
 * admit an AUDITOR's GET of it and leave the refusal to that route's handler.
 * That is safe — the handler is the authority and audits the denial — but it is
 * a pre-filter wider than the view key, so the list is pinned against the
 * filesystem by `tests/unit/agent-registry-view-key.test.ts` and a new static
 * route under the agent subtree fails CI until it is listed here.
 */
export const AGENT_ADMIN_API_STATIC_SEGMENTS: readonly string[] = [
    'a2a-signing-key',
    'agent-rule-scans',
    'assurance-checks',
    'audit-pilot',
    'budget',
    'concurrency',
    'discovered',
    'external-tools',
    'harness-acceptances',
    'harness-estates',
    'harness-scanner-keys',
    'harness-scans',
    'intake',
    'integration-scans',
    'kill-switch',
    // Agent memory, Step 9: the Memory page's index (`agent_memory.view`).
    'memories',
    'owner-orphan-pass',
    'parameter-sets',
    'peers',
    'probe-runs',
    'prober-keys',
    'reports',
    'review-quality',
    'skills',
    'tool-manifests',
];

/**
 * The admin API READS the edge admits an AUDITOR to (#3710, #3678) — the agent
 * inventory, which the read-only `admin.agent_registry_view` gates and AUDITOR
 * holds. Exact templates, `[agentId]` standing for one segment that is not in
 * `AGENT_ADMIN_API_STATIC_SEGMENTS`, and GET or HEAD only:
 *
 *   - `/api/t/[slug]/admin/agents`                the register list
 *   - `/api/t/[slug]/admin/agents/[agentId]`      one agent's register row —
 *     the detail page's Overview tab reads it from the browser, which is why the
 *     edge must admit it at all
 *   - `/api/t/[slug]/admin/agents/harness-scans`  the scan list
 *   - `/api/t/[slug]/admin/agents/harness-estates` the client estates and their
 *     schedule health, built from the scans (owner decision, 2026-10-19). The
 *     exact list template only: one estate's path is PATCH and DELETE
 *   - `/api/t/[slug]/admin/agents/integration-scans` the third-party
 *     application scan list, the harness list's twin; its POST is the
 *     scanner's ingest key, which AUDITOR does not hold
 *   - `/api/t/[slug]/admin/agents/agent-rule-scans` the agent-surface rules
 *     scan list, the same twin; its POST is the scanner's third ingest key
 *   - `/api/t/[slug]/admin/agents/probe-runs`     the probe-run list (no
 *     excerpt, no endpoint); its POST is a prober's ingest key
 *   - `/api/t/[slug]/admin/agents/reports`        the governance pack
 *   - `/api/t/[slug]/admin/mcp/quarantine`        the quarantine triage read
 *     (#4898). Its route takes the view key and its usecase refuses an AUDITOR
 *     unless an owner has turned `auditorReadsQuarantine` on, so the edge
 *     admitting it decides nothing by itself
 *
 * Nothing under those paths, no other method, and no other admin path: AUDITOR
 * holds no key that writes. Its other admin read, the DSAR register
 * (`compliance_dsar_view`), has its own allowance below
 * (`DSAR_VIEW_READ_PATHS`, #6033). The handler's literal `requirePermission`
 * stays the authority, as for every role.
 */
export const AUDITOR_ADMIN_READ_PATHS: readonly string[] = [
    '/api/t/[slug]/admin/agents',
    '/api/t/[slug]/admin/agents/[agentId]',
    '/api/t/[slug]/admin/agents/harness-scans',
    '/api/t/[slug]/admin/agents/harness-estates',
    '/api/t/[slug]/admin/agents/integration-scans',
    '/api/t/[slug]/admin/agents/agent-rule-scans',
    '/api/t/[slug]/admin/agents/probe-runs',
    '/api/t/[slug]/admin/agents/reports',
    // The quarantine triage read (#4898). Admitted at the edge so the usecase
    // can apply the Owner's switch: an AUDITOR reads it only while an owner has
    // turned `auditorReadsQuarantine` on, and is refused there otherwise.
    '/api/t/[slug]/admin/mcp/quarantine',
];

const AGENT_DETAIL_TEMPLATE = '/api/t/[slug]/admin/agents/[agentId]';
const AGENT_SUBTREE = '/api/t/[slug]/admin/agents/';

/** Whether an AUDITOR's request is one of `AUDITOR_ADMIN_READ_PATHS`. */
export function isAuditorAdminReadPath(pathname: string, method: string | null | undefined): boolean {
    const verb = (method ?? '').toUpperCase();
    if (verb !== 'GET' && verb !== 'HEAD') return false;
    const raw = tenantPathTemplate(pathname);
    if (raw === null) return false;
    const template = raw.endsWith('/') ? raw.slice(0, -1) : raw;
    for (const allowed of AUDITOR_ADMIN_READ_PATHS) {
        if (allowed === AGENT_DETAIL_TEMPLATE) {
            if (!template.startsWith(AGENT_SUBTREE)) continue;
            const segment = template.slice(AGENT_SUBTREE.length);
            if (segment !== '' && !segment.includes('/') && !AGENT_ADMIN_API_STATIC_SEGMENTS.includes(segment)) {
                return true;
            }
        } else if (template === allowed) {
            return true;
        }
    }
    return false;
}

/**
 * The two admin API READS the edge admits an AUDITOR to (#5695, owner
 * decisions 2026-11-15: `identity_reconciliation.view` opens the legacy-access
 * reconciliation queue, and the built-in roles that hold it are OWNER, ADMIN
 * and AUDITOR; decisions stay on their existing keys). Exact templates, GET or
 * HEAD only:
 *
 *   - `/api/t/[slug]/admin/legacy-access/queue`             the queue rows
 *   - `/api/t/[slug]/admin/legacy-access/queue/latest-run`  the connection's
 *     name and its latest PASSED match run, which the queue needs first
 *
 * Nothing beneath them and no sibling: `queue/decide` and `queue/bulk-confirm`
 * are `identity_reconciliation.confirm` and stay behind the admin roles here.
 * Both routes' only verb is a GET whose literal `requirePermission` names the
 * view key, and that handler stays the authority — it is what refuses a
 * custom role that withholds the key, and what writes `AUTHZ_DENIED`. The edge
 * reads the MEMBERSHIP role, as for every admin path, so a custom role that
 * grants the key on a READER, EDITOR or AI_ADMIN membership is still refused
 * here; it reaches the queue only on an ADMIN membership.
 * `tests/unit/reconciliation-view-key-edge.test.ts` pins the list, the roles
 * and the refusals with the real middleware.
 */
export const RECONCILIATION_VIEW_READ_PATHS: readonly string[] = [
    '/api/t/[slug]/admin/legacy-access/queue',
    '/api/t/[slug]/admin/legacy-access/queue/latest-run',
];

/**
 * The built-in roles below `EDGE_ADMIN_ROLES` whose permission set holds
 * `identity_reconciliation.view`: AUDITOR alone (owner decision 2026-11-15).
 * Spelled out rather than computed, because this module runs at the edge and
 * stays free of the permission tables; the test above holds it equal to
 * `getPermissionsForRole`, so a role that gains or loses the key fails CI until
 * this set follows. AUDITOR does not hold `confirm`.
 */
export const RECONCILIATION_VIEW_EDGE_ROLES: ReadonlySet<string> = new Set(['AUDITOR']);

/** Whether this request is a GET/HEAD of one of `RECONCILIATION_VIEW_READ_PATHS`. */
export function isReconciliationViewReadPath(pathname: string, method: string | null | undefined): boolean {
    const verb = (method ?? '').toUpperCase();
    if (verb !== 'GET' && verb !== 'HEAD') return false;
    const raw = tenantPathTemplate(pathname);
    if (raw === null) return false;
    const template = raw.endsWith('/') ? raw.slice(0, -1) : raw;
    return RECONCILIATION_VIEW_READ_PATHS.includes(template);
}

/**
 * The DSAR register's admin API READ the edge admits an AUDITOR to (#6033,
 * owner decision 2026-11-29: the Auditor's `admin.compliance_dsar_view` is made
 * to work, so an auditor reads the register as compliance evidence). One exact
 * template, GET or HEAD only:
 *
 *   - `/api/t/[slug]/admin/dsar-requests`  the register's rows
 *
 * The same route's POST and PATCH are `admin.compliance_dsar_manage`, which
 * AUDITOR does not hold, and stay refused here because only a read is
 * admitted. The handler's literal `requirePermission` on the view key stays
 * the authority. The edge reads the MEMBERSHIP role, so a custom role granting
 * the key on a READER, EDITOR or AI_ADMIN membership is still refused.
 * `tests/unit/dsar-view-key-edge.test.ts` pins the list, the roles and the
 * refusals with the real middleware.
 */
export const DSAR_VIEW_READ_PATHS: readonly string[] = ['/api/t/[slug]/admin/dsar-requests'];

/**
 * The built-in roles below `EDGE_ADMIN_ROLES` whose permission set holds
 * `admin.compliance_dsar_view`: AUDITOR alone. Spelled out, as
 * `RECONCILIATION_VIEW_EDGE_ROLES` is, because this module runs at the edge
 * and stays free of the permission tables; the test above holds it equal to
 * `getPermissionsForRole`.
 */
export const DSAR_VIEW_EDGE_ROLES: ReadonlySet<string> = new Set(['AUDITOR']);

/** Whether this request is a GET/HEAD of one of `DSAR_VIEW_READ_PATHS`. */
export function isDsarViewReadPath(pathname: string, method: string | null | undefined): boolean {
    const verb = (method ?? '').toUpperCase();
    if (verb !== 'GET' && verb !== 'HEAD') return false;
    const raw = tenantPathTemplate(pathname);
    if (raw === null) return false;
    const template = raw.endsWith('/') ? raw.slice(0, -1) : raw;
    return DSAR_VIEW_READ_PATHS.includes(template);
}

/**
 * Pure gate function: may this session reach an admin path, judged by the
 * role it holds IN THE TENANT THE PATH NAMES (#3701)?
 *
 * The gate used to read `token.role`, which is the role on the session's
 * primary (oldest) membership. A user who was a READER in their first tenant
 * and an OWNER in a second was refused every admin route in the second, and a
 * user who was an OWNER in their first tenant passed this gate in any tenant
 * they held at all. It failed closed in the first case and was caught by the
 * handler's own `requirePermission` in the second, but the edge was answering
 * a question about the wrong tenant.
 *
 * Returns:
 *   'allow' — the role here is an admin role, or is AI_ADMIN and the path is
 *             one of the agent admin paths (`AI_ADMIN_ADMIN_PATH_PREFIXES`,
 *             #3699), or is AUDITOR and the request is a GET of the agent
 *             inventory (`AUDITOR_ADMIN_READ_PATHS`, #3710) or of the
 *             reconciliation queue (`RECONCILIATION_VIEW_READ_PATHS`, #5695)
 *             or of the DSAR register (`DSAR_VIEW_READ_PATHS`, #6033)
 *   'deny'  — the role here is not
 *   'defer' — the URL's tenant is not in the claim. This gate does not own
 *             that answer: the tenant-access gate does, and it refuses
 *             `cross_tenant` when the claim is complete, or defers to the
 *             DB-backed server gate when it was capped at sign-in. Refusing
 *             here instead would deny a legitimate member whose membership did
 *             not fit in the cookie.
 *
 * A flat admin path names no tenant, so it is judged by the primary role, as
 * before. (`/api/admin` is a machine-caller prefix and never reaches this
 * gate; the `/admin` page is what remains.)
 */
export type AdminGateResult = 'allow' | 'deny' | 'defer';

export function checkAdminAccess(
    pathname: string,
    primaryRole: string | null | undefined,
    memberships: ReadonlyArray<{ slug: string; role: string }> | null | undefined,
    /**
     * The request method — read only for the AUDITOR branch (#3710), which is
     * GET/HEAD-only. Absent, that branch admits nothing.
     */
    method?: string | null,
): AdminGateResult {
    const urlSlug = extractTenantSlugFromPath(pathname);
    if (!urlSlug) {
        return primaryRole && EDGE_ADMIN_ROLES.has(primaryRole) ? 'allow' : 'deny';
    }
    const here = memberships?.find((m) => m.slug === urlSlug);
    if (!here) return 'defer';
    if (EDGE_ADMIN_ROLES.has(here.role)) return 'allow';
    // #3699 — AI_ADMIN in THIS tenant, on an agent admin path only. A flat
    // path (above) never admits it: it names no tenant, so no agent register.
    if (here.role === 'AI_ADMIN' && isAiAdminAdminPath(pathname)) return 'allow';
    // #3710 — AUDITOR in THIS tenant, reading the agent inventory only.
    if (here.role === 'AUDITOR' && isAuditorAdminReadPath(pathname, method)) return 'allow';
    // #5695 — AUDITOR (the one view-key holder below the admin roles) in THIS
    // tenant, reading the reconciliation queue only.
    if (RECONCILIATION_VIEW_EDGE_ROLES.has(here.role) && isReconciliationViewReadPath(pathname, method)) return 'allow';
    // #6033 — AUDITOR (the one DSAR view-key holder below the admin roles) in
    // THIS tenant, reading the DSAR register only.
    if (DSAR_VIEW_EDGE_ROLES.has(here.role) && isDsarViewReadPath(pathname, method)) return 'allow';
    // Decision 822 — a role-layered module's admin section (`admin/pm…`) is
    // its own Admins', who may be any product role here: the handler's
    // `requirePermission('pm_admin.…')` decides, and the module gate (step
    // 5a-module) still refuses a workspace that does not hold the module.
    // Never a confined role, which reaches only its own namespace.
    if (!LAYERED_ADMIN_SECTION_REFUSED_ROLES.has(here.role) && layeredModuleAdminSectionOf(pathname) !== null) {
        return 'allow';
    }
    return 'deny';
}

// ── Org-route gate (mirror of the tenant gate) ───────────────────────

/**
 * Extract the org slug from `/org/:slug/...` or `/api/org/:slug/...`.
 * Returns null for any path that is not org-scoped.
 */
export function extractOrgSlugFromPath(pathname: string): string | null {
    const webMatch = pathname.match(/^\/org\/([^/]+)(?:\/|$)/);
    if (webMatch) return webMatch[1];

    const apiMatch = pathname.match(/^\/api\/org\/([^/]+)(?:\/|$)/);
    if (apiMatch) return apiMatch[1];

    return null;
}

/**
 * Pure gate: check whether a user's `orgMemberships` allows access to
 * an `/org/:slug/...` or `/api/org/:slug/...` path. Same shape as
 * `checkTenantAccess` so the middleware can route both gates through
 * a parallel branch.
 *
 * Returns:
 *   'allow'           — pass through
 *   'no_org_access'   — authed user has no org memberships at all
 *   'cross_org'       — the URL slug is not in any of the user's org memberships
 *
 * Anti-enumeration: middleware MUST collapse both `no_org_access` and
 * `cross_org` to the SAME external response (404 / no-tenant). The
 * distinction exists for log/metric tagging, not for the user.
 *
 * `orgMembershipsTruncated` — same contract as `checkTenantAccess`'s
 * `membershipsTruncated`: a slug-miss against a capped list defers to
 * the authoritative server-side org gate instead of denying.
 */
export type OrgGateResult = 'allow' | 'no_org_access' | 'cross_org';

export function checkOrgAccess(
    pathname: string,
    orgMemberships: ReadonlyArray<{ slug: string }> | null | undefined,
    orgMembershipsTruncated = false,
): OrgGateResult {
    const urlSlug = extractOrgSlugFromPath(pathname);
    if (!urlSlug) return 'allow';

    if (isPublicPath(pathname)) return 'allow';

    if (!orgMemberships || orgMemberships.length === 0) return 'no_org_access';

    if (!orgMemberships.some((m) => m.slug === urlSlug)) {
        return orgMembershipsTruncated ? 'allow' : 'cross_org';
    }
    return 'allow';
}
