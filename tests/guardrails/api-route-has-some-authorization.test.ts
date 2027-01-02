/**
 * Guardrail (LAYER 2): every API route handler has SOME authorization.
 *
 * ─── WHAT THIS LAYER CLAIMS, AND WHAT IT DOES NOT ──────────────────────
 *
 * This walks ALL of `src/app/api/**\/route.ts` — every file git lists there,
 * counted at run time rather than here, where a figure only goes stale — and
 * asks one deliberately weak question per handler:
 *
 *     Is there ANY authorization on this path at all?
 *
 * A handler passes if it does one of:
 *
 *   (a) calls `requirePermission` / `requireAnyPermission` itself, or
 *   (b) reaches a permission decision through the call graph (the usecase
 *       layer's `assertCan*`, or an equivalent inline check on the request
 *       context), or
 *   (c) carries a declared exemption below, tagged with the CLASS of
 *       credential that authorises it instead.
 *
 * **It makes no claim that the authorization is correct, sufficient, or
 * correctly ordered.** Specifically, and these are not hypotheticals — each
 * one passes here today if you write it:
 *
 *   - **Ordering is not checked.** A handler that runs
 *     `prisma.risk.deleteMany(...)` and *then* calls a permission check
 *     reads as "has authorization". So does a check inside a `.map()`
 *     callback that runs after the destructive write.
 *   - **Sufficiency is not checked.** A DELETE handler gated on
 *     `risks.view` passes.
 *   - **Liveness is not checked.** A real gate sitting behind a feature
 *     flag that is permanently false passes.
 *
 * If any of those matter for a route — and for a privileged route they all
 * do — layer 1 is where it should be covered.
 *
 * But be precise about what that buys, because the sentence above used to
 * read as though layer 1 checked them: IT DOES NOT. Layer 1 asserts a literal
 * `requirePermission` in the file plus a path-matched rule. It does not check
 * ordering, sufficiency, or liveness either — a `risks.view` key on a DELETE
 * satisfies it. What layer 1 gives is a stronger and much more legible
 * REQUIREMENT (the gate is at the route boundary, where a denial is audited)
 * on a population someone curated deliberately. Neither layer verifies that
 * the gate governs the work; nothing here does.
 *
 * ─── THE RELATIONSHIP TO LAYER 1 ───────────────────────────────────────
 *
 * `tests/guardrails/api-permission-coverage.test.ts` is LAYER 1 and it is
 * the stronger claim: for its curated `PRIVILEGED_ROOTS` population it
 * demands a LITERAL `requirePermission(...)` in the route file plus a
 * matching `ROUTE_PERMISSIONS` entry. A usecase-layer `assertCan*` does
 * NOT satisfy layer 1 and must never be allowed to — the two mechanisms
 * are not equivalent:
 *
 *     `requirePermission` denial → hash-chained AUTHZ_DENIED audit row
 *     `assertCanAdmin`   denial → a 403 and nothing written
 *
 * That is the same defect Epic D.3 fixed for seven tenant routes. So a
 * route covered by layer 1 keeps ALL of layer 1's obligations; nothing
 * here relaxes them. This file is purely ADDITIVE: it exists because 489
 * of the 582 route files sit outside layer 1's population entirely
 * (issue #2099), where a missing gate was not failing — it was simply
 * never in the denominator.
 *
 * Some routes therefore appear in both files' carve-out lists, phrased
 * differently, because the two lists answer different questions:
 * layer 1 asks "why no route-level permission key?", this asks
 * "what authorises the caller at all?".
 *
 * ─── FAIL DIRECTION OF EVERY KNOWN BLIND SPOT ──────────────────────────
 *
 * "Fail closed" here means: the detector reports LESS authorization than
 * exists, so something fine gets flagged and costs a triage. "Fail open"
 * means the reverse, and is the dangerous direction. Enumerated honestly
 * rather than claimed away — this rule is NOT fail-closed as an unqualified
 * property:
 *
 * Fail CLOSED (safe; costs a triage):
 *   - Chains deeper than `MAX_MODULE_HOPS` (3) module boundaries.
 *   - A context bound to an identifier outside `CONTEXT_ROOTS`.
 *   - `const { role } = ctx` — destructuring loses the root.
 *   - Decisions written as a ternary, `&&` short-circuit, or `switch`
 *     rather than an `if`.
 *   - Handlers produced by a higher-order factory imported from beyond
 *     the hop budget, or from `node_modules`.
 *
 * Fail OPEN (dangerous; recorded because pretending otherwise is worse):
 *   - Ordering / sufficiency / liveness, as above. This is the big one.
 *   - `branchDenies` counts ANY `throw` in the branch, so a defensive
 *     `if (!ctx.permissions) throw new Error('bad ctx')` sanity assert
 *     reads as a permission decision.
 *   - Its 401/403 fallback is a text match on the branch, so a branch that
 *     merely *mentions* `status: 403` counts as denying.
 *   - A decision reached on SOME path through the call graph counts for the
 *     whole handler, even if the destructive path skips it.
 *   - `CONTEXT_ROOTS` is a NAME check with no type behind it, so anything
 *     bound to one of those names reads as a context. `const ctx = await
 *     req.json(); if (ctx.role !== 'OWNER') throw ...` passes — caller-
 *     supplied data deciding its own authorization. This is the exact mirror
 *     of the fail-CLOSED entry above (a real context under an unrecognised
 *     name), and only that safe direction was written down until adversarial
 *     review found the other one. Both directions of a name check have to be
 *     stated or the list flatters itself.
 *
 * The fail-open set is the price of asking a reachability question. It is
 * why this layer is named for reachability and why layer 1 was left alone.
 */

import * as fs from 'fs';
import * as path from 'path';

import {
    createAnalyzer,
    CONTEXT_ROOTS,
    type HandlerVerdict,
    type HttpMethod,
} from '../helpers/route-authorization-graph';
import { REPO_ROOT, repoRelativeFiles } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

const API_ROOT = path.join(REPO_ROOT, 'src/app/api');
const APP_ROOT = path.join(REPO_ROOT, 'src/app');

// ─── Exempt classes ──────────────────────────────────────────────────

/**
 * Each class names a CREDENTIAL that authorises the caller instead of a
 * tenant role, and — where one exists — a `mechanism` pattern that the
 * route source must still match. The pattern is what stops this from
 * being a bare list of trusted paths: the class asserts a property, and
 * CI checks the property is still there. A route that quietly stops
 * verifying its webhook signature fails this file even though its
 * exemption entry is untouched.
 *
 * `requiresNote: true` marks the classes that carry NO mechanism — there
 * is nothing to corroborate because the route really is open — so every
 * member must justify itself individually instead.
 */
interface ExemptClassDef {
    why: string;
    mechanism?: RegExp;
    requiresNote?: true;
}

type ExemptClass =
    | 'PUBLIC_UNAUTHENTICATED'
    | 'PRE_TENANT_AUTH'
    | 'SESSION_SELF_SERVICE'
    | 'CAPABILITY_TOKEN'
    | 'PROTOCOL_CREDENTIAL'
    | 'SIGNED_WEBHOOK'
    | 'MEMBERSHIP_SCOPED'
    | 'NO_AUTHORIZATION';

const EXEMPT_CLASSES: Record<ExemptClass, ExemptClassDef> = {
    PUBLIC_UNAUTHENTICATED: {
        why:
            'Genuinely open by design — liveness probes, the OpenAPI document, ' +
            'browser-originated report sinks, and pre-login UI configuration. ' +
            'There is no caller identity to authorise. Each member states its ' +
            'own case; nothing can be corroborated because there is no ' +
            'credential to look for.',
        requiresNote: true,
    },
    PRE_TENANT_AUTH: {
        why:
            'The authentication surface itself: sign-in/out, registration, ' +
            'password reset, SSO handshake, email verification. The caller is ' +
            'establishing or proving an identity, so there is no role yet for ' +
            'an authorization decision to read. Corroborated structurally — ' +
            'membership is confined to /api/auth/.',
    },
    SESSION_SELF_SERVICE: {
        why:
            'Acts on the SESSION\'s own user and takes no subject identifier ' +
            'from the request, so the session IS the authorization. Corroborated ' +
            'by the presence of a session/context resolver: a route that stops ' +
            'authenticating altogether fails here.',
        mechanism:
            /getServerSession|getSessionOrThrow|getLegacyCtx|getTenantCtx|getOrgCtx|\bauth\(\)/,
    },
    CAPABILITY_TOKEN: {
        why:
            'A single-use or bearer token carried in the URL IS the credential — ' +
            'invite redemption, an audit-pack share link, a gated trust-centre ' +
            'download, an external vendor-assessment response. The token is ' +
            'unguessable, scoped and (mostly) single-use; there is no session ' +
            'to resolve a role from. Each member names the verifier it must ' +
            'keep calling — or, where the check is one hop away in a usecase, ' +
            'the delegation it must keep making, and says so.',
        // No class-level mechanism ON PURPOSE. It used to be `/token/i`, which
        // matched any occurrence of the WORD — the `{ token }` every one of
        // these routes destructures out of its params, a `rawToken` local, a
        // Zod field, an `invalid_or_expired` neighbour. None of those verify
        // anything.
        //
        // Measured rather than asserted: with all 14 verifiers renamed out of
        // the real route files, `/token/i` still passed on 10 of 10 of them,
        // while the per-entry mechanisms below went red on 14 of 14. The old
        // pattern was not weak corroboration, it was none.
        //
        // Each of the 14 members now carries a per-entry `mechanism` naming
        // its real verifier, and `every CAPABILITY_TOKEN member names a real
        // verifier` below refuses a member that arrives without one — so
        // removing the class default is a tightening, not a hole.
    },
    PROTOCOL_CREDENTIAL: {
        why:
            'A non-session credential authenticates the whole surface — a SCIM ' +
            'bearer token, an MCP tenant API key, a device-agent token, the ' +
            'platform admin key, the staging seed token. Each member names the ' +
            'verifier it must keep calling.',
    },
    SIGNED_WEBHOOK: {
        why:
            'An inbound callback from an external system, authenticated by a ' +
            'payload signature or an OAuth state nonce rather than by a user. ' +
            'Corroborated by the signature/state check still being present.',
        mechanism: /signature|hmac|clientState|_state\b|constructWebhookEvent/i,
    },
    MEMBERSHIP_SCOPED: {
        why:
            'Resolves a tenant or org context — which authenticates the session ' +
            'AND checks membership — then reads only rows inside that scope, ' +
            'with no finer-grained permission on top. Weaker than a permission ' +
            'gate and recorded as such: membership is a boundary, not a role ' +
            'check. Corroborated by the context resolver still being called.',
        mechanism: /getTenantCtx|getOrgCtx|getSessionOrThrow/,
    },
    NO_AUTHORIZATION: {
        why:
            'The honest residual: no authorization on any path, and no ' +
            'credential class that explains it. This is the OUTPUT of this ' +
            'guardrail, not a carve-out. Every member must reference the issue ' +
            'tracking its fix. Keep this list at zero if you can and never add ' +
            'to it to make CI green.',
        requiresNote: true,
    },
};

// ─── The declared exemptions ─────────────────────────────────────────

interface ExemptEntry {
    /** `<path from src/app>#<METHOD>`, e.g. `api/health/route.ts#GET`. */
    handler: string;
    klass: ExemptClass;
    /** Required for classes with no mechanism; optional elsewhere. */
    note?: string;
    /** Overrides the class mechanism for this one handler. */
    mechanism?: RegExp;
}

const EXEMPT_HANDLERS: readonly ExemptEntry[] = [
    // ── PRE_TENANT_AUTH ──────────────────────────────────────────────
    { handler: 'api/auth/[...nextauth]/route.ts#GET', klass: 'PRE_TENANT_AUTH' },
    { handler: 'api/auth/[...nextauth]/route.ts#POST', klass: 'PRE_TENANT_AUTH' },
    { handler: 'api/auth/change-password/route.ts#POST', klass: 'PRE_TENANT_AUTH',
      note: 'Verifies the CURRENT password before setting the new one — the old credential is the authorization.' },
    { handler: 'api/auth/forgot-password/route.ts#POST', klass: 'PRE_TENANT_AUTH' },
    { handler: 'api/auth/logout/route.ts#POST', klass: 'PRE_TENANT_AUTH',
      note: 'Clears a cookie. Reads nothing, so there is nothing to authorise.' },
    { handler: 'api/auth/passkey-phone/open/route.ts#POST', klass: 'PRE_TENANT_AUTH',
      note: 'The phone\'s side of a passkey by QR code: a hashed-at-rest, five-minute 256-bit secret from the code is the credential.' },
    { handler: 'api/auth/passkey-phone/answer/route.ts#POST', klass: 'PRE_TENANT_AUTH',
      note: 'The same secret, for one answer. It grants nothing: the number it returns counts only in the signed-in session that asked.' },
    { handler: 'api/auth/register/route.ts#POST', klass: 'PRE_TENANT_AUTH' },
    { handler: 'api/auth/reset-password/route.ts#POST', klass: 'PRE_TENANT_AUTH',
      note: 'Consumes a single-use, hashed-at-rest reset token; the token is the credential.' },
    { handler: 'api/auth/sso/discover/route.ts#GET', klass: 'PRE_TENANT_AUTH' },
    { handler: 'api/auth/sso/oidc/callback/route.ts#GET', klass: 'PRE_TENANT_AUTH' },
    { handler: 'api/auth/sso/oidc/start/route.ts#GET', klass: 'PRE_TENANT_AUTH' },
    { handler: 'api/auth/sso/saml/callback/route.ts#POST', klass: 'PRE_TENANT_AUTH' },
    { handler: 'api/auth/sso/saml/start/route.ts#GET', klass: 'PRE_TENANT_AUTH' },
    { handler: 'api/auth/verify-email/resend/route.ts#POST', klass: 'PRE_TENANT_AUTH' },
    { handler: 'api/auth/verify-email/route.ts#GET', klass: 'PRE_TENANT_AUTH' },

    // ── PUBLIC_UNAUTHENTICATED ───────────────────────────────────────
    { handler: 'api/health/route.ts#GET', klass: 'PUBLIC_UNAUTHENTICATED',
      note: 'Liveness/health probe. Operators must keep monitoring access during an attack — see docs/rate-limiting.md.' },
    { handler: 'api/livez/route.ts#GET', klass: 'PUBLIC_UNAUTHENTICATED',
      note: 'Kubernetes liveness probe. Same reason as /api/health.' },
    { handler: 'api/readyz/route.ts#GET', klass: 'PUBLIC_UNAUTHENTICATED',
      note: 'Kubernetes readiness probe. Same reason as /api/health.' },
    { handler: 'api/docs/route.ts#GET', klass: 'PUBLIC_UNAUTHENTICATED',
      note: 'Serves the generated OpenAPI document, which describes the public API shape and contains no tenant data.' },
    { handler: 'api/csp-report/route.ts#POST', klass: 'PUBLIC_UNAUTHENTICATED',
      note: 'Edge forwarder for the legacy report-uri path; browsers post CSP reports without credentials by specification.' },
    { handler: 'api/security/csp-report/route.ts#POST', klass: 'PUBLIC_UNAUTHENTICATED',
      note: 'The current CSP violation sink. Browsers post reports without credentials by specification; the handler rate-limits, caps the payload and always answers 204.' },
    { handler: 'api/telemetry/vitals/route.ts#POST', klass: 'PUBLIC_UNAUTHENTICATED',
      note: 'Web-vitals beacon posted by the browser without credentials; accepts timing numbers only.' },
    { handler: 'api/auth/ui-config/route.ts#GET', klass: 'PUBLIC_UNAUTHENTICATED',
      note: 'Which sign-in providers to render on the login page. Read before any identity exists, by definition.' },
    { handler: 'api/risk-templates/route.ts#GET', klass: 'PUBLIC_UNAUTHENTICATED',
      note: 'Global risk-template library — product catalogue content with no tenant dimension. Declared public in the handler doc comment.' },
    { handler: 'api/trust/[slug]/access-request/route.ts#POST', klass: 'PUBLIC_UNAUTHENTICATED',
      note: 'A prospect asking a tenant for access to gated trust-centre documents. The caller is by construction an outsider; approval happens later, inside the tenant.' },
    { handler: 'api/crm-intake/[publicId]/route.ts#GET', klass: 'PUBLIC_UNAUTHENTICATED',
      note: 'A published CRM intake form, read by the prospect who will fill it in (Inflect Business P03.1b). The caller is by construction an outsider with no account. The workspace is the form\'s own, found from the unguessable publicId and never from the request; it returns only the fields and the consent wording, never the title, the assignees or the source code. A form that is not published, or a workspace that does not hold CRM, is one 404. Rate-limited by IP because withApiErrorHandling throttles only mutations.' },
    { handler: 'api/crm-intake/[publicId]/route.ts#POST', klass: 'PUBLIC_UNAUTHENTICATED',
      note: 'A prospect submitting a CRM intake form (P03.1b), the CRM twin of the trust-centre access request. The workspace, version, source and assignment come from the form, never from the body (strict schema); a replayed key returns the first result and a changed body under it is refused; the lead is triaged later, inside the workspace. A workspace that does not hold CRM is a 404. Rate-limited by IP under its own scope.' },
    { handler: 'api/crm-quote-document/[token]/route.ts#GET', klass: 'PUBLIC_UNAUTHENTICATED',
      note: 'A customer opening the CRM quote offer a seller sent them as a link (Inflect Business P06.3a). The caller is by construction an outsider with no account; the token (256 random bits, stored only as its SHA-256) is the credential, checked in the usecase: the link must be unrevoked and unexpired, the workspace must hold CRM, and the link\'s creator must still be an active member who may read the revision, which is read as them under the deal\'s visibility. It serves only the stored PDF after its hash checks. Every refusal is one 404. Rate-limited by IP because withApiErrorHandling throttles only mutations.' },
    { handler: 'api/dsar-export/[token]/route.ts#GET', klass: 'PUBLIC_UNAUTHENTICATED',
      note: 'The person a data subject access request is about opening the export a second person released to them (F4). The caller has no session by design (an employee or a customer contact may have no account); the token (256 random bits, stored only as its SHA-256) is the credential, checked in the usecase: the export must be released, its seven-day link live and the workspace not deleted. It is delivered once and its file deleted. Every refusal is one 404. Rate-limited by IP because withApiErrorHandling throttles only mutations.' },
    { handler: 'api/crm-booking/[token]/route.ts#GET', klass: 'PUBLIC_UNAUTHENTICATED',
      note: 'A customer opening the CRM booking link a seller sent them (Inflect Business P08.3b). The caller is by construction an outsider with no account; the token (256 random bits, stored only as its SHA-256) is the credential, checked in the usecase: the link must be unrevoked and not long lapsed, the workspace must hold CRM, and the booking\'s host must still be an active member who may read CRM. It returns the booking\'s times, status and schedule name and, for a reschedule link, the free times, never a person, an address or the host\'s calendar. Every refusal is one 404. Rate-limited by IP because withApiErrorHandling throttles only mutations.' },
    { handler: 'api/crm-booking/[token]/route.ts#POST', klass: 'PUBLIC_UNAUTHENTICATED',
      note: 'A customer confirming, moving or cancelling a CRM booking with its link (P08.3b). The token is the credential, checked as for the GET; the link names what it may do, is spent by its one use (a conditional claim) and answers the same result when used again; a confirm re-reads the calendar and a move re-checks the offered times, both under the database\'s no-overlap constraint. The body takes only a new start (strict schema). Rate-limited by IP under its own scope.' },
    { handler: 'api/pm-intake/forms/[publicId]/route.ts#POST', klass: 'PUBLIC_UNAUTHENTICATED',
      note: 'Someone outside the workspace sending a request through a PM intake form published for anyone with the link (Islestone module A9b). The caller is by construction an outsider with no account; the workspace, project and form version come from the form, found by its unguessable publicId, never from the body (strict schemas). Off in production until PM_INTAKE_PUBLIC_FORMS is on. The gate (admitPublicIntakeRequest) limits per IP and form, refuses a cross-site post and anything but JSON, and caps the body; the usecase then asks a signed form token spent once, a proof-of-work and the daily caps. A form that is not open, and a workspace that does not hold PM, are one 404.' },
    { handler: 'api/pm-intake/confirm/route.ts#POST', klass: 'PUBLIC_UNAUTHENTICATED',
      note: 'A PM public form\'s requester confirming the address they asked updates at (A9b). The emailed token (256 random bits, stored only as its SHA-256, good for seven days) is the credential, checked in the usecase; it can only mark that address confirmed on that one form. Every refusal is one 404. Limited per IP; cross-site and non-JSON posts are refused.' },
    { handler: 'api/pm-share/[token]/pictures/[ref]/route.ts#GET', klass: 'PUBLIC_UNAUTHENTICATED',
      note: 'One picture of a PM page shown to anyone with a link (Islestone module 8.4e). The caller is by construction an outsider with no account; the link\'s token (256 random bits, stored only as its SHA-256) is the credential, checked in the usecase at every request: the deployment and the workspace must have public links on, the workspace must hold PM, the link must not have ended, and its page must be live and in no private or archived project. It serves only the preview copy of a picture that stands in that page\'s text now, never a file by its id. Every refusal is one 404. Off in production until PM_PUBLIC_LINKS is on. Rate-limited by IP at the edge under a fixed scope.' },
    { handler: 'api/a2a/[tenantSlug]/agent-card.json/route.ts#GET', klass: 'PUBLIC_UNAUTHENTICATED',
      note: 'The tenant\'s published A2A agent card (#3742, threat-model R19). A peer fetches it to PIN it, before it holds any credential, so there is none to check. It names only what an operator would otherwise hand the peer out of band — the per-tenant endpoint, the identity, the receipt format and the public signing keys — never an agent, a workflow or the tenant\'s name; own-card.ts fixes the member set and a unit test asserts it over the whole document. Every reason there is no card answers one 404, so the route is no oracle for which slugs exist, and it is rate-limited by IP because withApiErrorHandling throttles only mutations.' },

    { handler: 'api/a2a/[tenantSlug]/.well-known/agent.json/route.ts#GET', klass: 'PUBLIC_UNAUTHENTICATED',
      note: 'The HOST-CONSUMER agent card (#3862), at the pre-0.3 filename SAP\'s Joule toolkit composes from the destination base URL. Unauthenticated for the same reason the peer card is: a host reads it before it holds anything. What it may disclose is bounded by host-card-skills.ts — the skills are the workflow definitions carrying reviewed public copy, so the list is IDENTICAL for every tenant and names no tenant, no agent and no tool. It deliberately does NOT publish the caller\'s grant (HostConsumer.workflowKeys), which is enforced per request from the row in startInboundRun; a card built from grants would have had to publish the union across a tenant\'s consumers. One 404 for every reason there is no card — including host consumers not enabled — so it is no oracle for which tenants have set this up. Rate-limited by IP under the shared a2a-agent-card scope.' },
    { handler: 'api/a2a/[tenantSlug]/.well-known/agent-card.json/route.ts#GET', klass: 'PUBLIC_UNAUTHENTICATED',
      note: 'The same host-consumer card at the A2A v0.3/v1.0 filename — a second PATH to one document, byte-identical to the sibling agent.json route and asserted so by test. Same reasoning, same single 404, same rate-limit bucket.' },

    // ── SESSION_SELF_SERVICE ─────────────────────────────────────────
    { handler: 'api/account/avatar/route.ts#POST', klass: 'SESSION_SELF_SERVICE',
      note: 'Upload MY avatar — storage key derives from session.user.id.' },
    { handler: 'api/account/avatar/route.ts#DELETE', klass: 'SESSION_SELF_SERVICE',
      note: 'Delete MY avatar — same keying.' },
    { handler: 'api/account/profile/route.ts#PATCH', klass: 'SESSION_SELF_SERVICE',
      note: 'Patch MY profile — writes to session.user.id, takes no user identifier from the request.' },
    { handler: 'api/auth/me/route.ts#GET', klass: 'SESSION_SELF_SERVICE',
      note: 'Read MY session user + first membership. 401s without a session.' },
    { handler: 'api/org/route.ts#GET', klass: 'SESSION_SELF_SERVICE',
      note: 'List the orgs I am a member of — queried by session.userId.' },
    { handler: 'api/org/route.ts#POST', klass: 'SESSION_SELF_SERVICE',
      note: 'Self-service org creation: the caller becomes ORG_ADMIN of a brand-new empty org and gains authority over nobody else. Rate-limited by the mutation tier.' },
    { handler: 'api/t/[tenantSlug]/security/mfa/challenge/verify/route.ts#POST', klass: 'SESSION_SELF_SERVICE',
      note: 'Complete MY MFA challenge during sign-in (Epic D.3 self-service carve-out).' },
    { handler: 'api/t/[tenantSlug]/security/mfa/challenge/passkey/start/route.ts#POST', klass: 'SESSION_SELF_SERVICE',
      note: 'What MY browser needs to answer the challenge with one of my passkeys.' },
    { handler: 'api/t/[tenantSlug]/security/mfa/challenge/passkey/verify/route.ts#POST', klass: 'SESSION_SELF_SERVICE',
      note: 'Complete MY MFA challenge with a passkey, the twin of the code above.' },
    { handler: 'api/t/[tenantSlug]/security/mfa/enroll/passkey/start/route.ts#POST', klass: 'SESSION_SELF_SERVICE',
      note: 'Start adding a passkey of MY OWN, the twin of the authenticator enrolment.' },
    { handler: 'api/t/[tenantSlug]/security/mfa/enroll/passkey/verify/route.ts#POST', klass: 'SESSION_SELF_SERVICE',
      note: 'Add a passkey of MY OWN, the twin of the authenticator enrolment.' },
    { handler: 'api/t/[tenantSlug]/security/mfa/enroll/passkey/phone/start/route.ts#POST', klass: 'SESSION_SELF_SERVICE',
      note: 'Show a QR code to add a passkey of MY OWN on my phone.' },
    { handler: 'api/t/[tenantSlug]/security/mfa/enroll/passkey/phone/verify/route.ts#POST', klass: 'SESSION_SELF_SERVICE',
      note: 'Add the passkey MY phone made, for the number it shows.' },
    { handler: 'api/t/[tenantSlug]/security/mfa/challenge/passkey/phone/start/route.ts#POST', klass: 'SESSION_SELF_SERVICE',
      note: 'Show a QR code to answer MY challenge with a passkey on my phone.' },
    { handler: 'api/t/[tenantSlug]/security/mfa/challenge/passkey/phone/verify/route.ts#POST', klass: 'SESSION_SELF_SERVICE',
      note: 'Complete MY MFA challenge for the number my phone shows.' },
    { handler: 'api/t/[tenantSlug]/security/mfa/enroll/route.ts#GET', klass: 'SESSION_SELF_SERVICE',
      note: 'Read MY MFA enrolment state. The sibling DELETE reaches a usecase assert on its own.' },
    { handler: 'api/t/[tenantSlug]/security/mfa/enroll/start/route.ts#POST', klass: 'SESSION_SELF_SERVICE',
      note: 'Start MY MFA enrolment (Epic D.3 self-service carve-out).' },
    { handler: 'api/t/[tenantSlug]/security/mfa/enroll/verify/route.ts#POST', klass: 'SESSION_SELF_SERVICE',
      note: 'Verify MY MFA enrolment (Epic D.3 self-service carve-out).' },
    { handler: 'api/t/[tenantSlug]/security/sessions/revoke-current/route.ts#POST', klass: 'SESSION_SELF_SERVICE',
      note:
          'Sign out MY other sessions (#4117; the Epic D.3 own-session carve-out). Acts on ctx.userId only, ' +
          'and the session it keeps is read from the verified JWT, never from the body. It used to reach ' +
          'revokeUserSessions, whose canAdmin check guarded only the OTHER-user branch: the graph found a ' +
          'decision that never applied to this route.' },

    // ── CAPABILITY_TOKEN ─────────────────────────────────────────────
    //
    // Every member names its verifier. Where the check lives one module hop
    // away — most of them, because these routes are thin glue — the entry
    // corroborates the DELEGATION and says so: it asserts the route still
    // hands the token to the thing that checks it, not that the check is
    // still correct. Weaker than naming the check, and stated rather than
    // implied. The two `start-signin` routes verify NOTHING and are called
    // out as such rather than given a cleverer regex.
    { handler: 'api/audit/shared/[token]/route.ts#GET', klass: 'CAPABILITY_TOKEN',
      mechanism: /getPackByShareToken/,
      note: 'Auditor share link. Explicitly rate-limited on (IP, token) because the token is the only credential. Verified one hop away: getPackByShareToken hashes it and requires an AuditPackShare with revokedAt null and an unexpired expiresAt; this corroborates the delegation.' },
    { handler: 'api/audit/shared/[token]/route.ts#POST', klass: 'CAPABILITY_TOKEN',
      mechanism: /addShareComment/,
      note: 'Comment on a shared audit pack through the same share token. addShareComment re-resolves the share by token hash and re-checks revoked/expired before the write, so the return channel does not trust the GET having succeeded.' },
    { handler: 'api/invites/[token]/route.ts#GET', klass: 'CAPABILITY_TOKEN',
      mechanism: /previewInviteByToken/,
      note: 'Invite preview. previewInviteByToken returns null unless the token names an invite that is unrevoked, unaccepted and unexpired; the route collapses that to a 410 so token existence is not disclosed.' },
    { handler: 'api/invites/[token]/route.ts#POST', klass: 'CAPABILITY_TOKEN',
      mechanism: /redeemInvite/,
      note: 'Redemption. The route requires a session first, then redeemInvite claims the token atomically (acceptedAt/revokedAt/expiresAt predicate on updateMany) and burns it on an email mismatch.' },
    { handler: 'api/invites/[token]/start-signin/route.ts#GET', klass: 'CAPABILITY_TOKEN',
      // FINDING, not corroboration. This route verifies NOTHING: it copies the
      // URL segment verbatim into an HttpOnly 10-minute cookie and redirects
      // to /login. The token is first checked much later, by redeemInvite in
      // the NextAuth signIn callback. There is no verifier in this file to
      // name, so the entry pins the COOKIE NAME instead — that name is the
      // seam `src/auth.ts` reads, and it is the only thing here whose loss
      // would mean something. Recorded as weak; see the note.
      mechanism: /inflect_invite_token/,
      note: 'WEAKLY GROUNDED: no verification happens here at all — the route stashes the unvalidated URL token in an HttpOnly cookie and redirects. Safe because it grants nothing and redeemInvite (signIn callback) is email-bound, so a planted cookie can only auto-accept an invite already addressed to that exact address. Corroborates the cookie name, not a check — and only in THIS file. Changing src/auth.ts to read a different cookie is the edit that actually breaks redemption, and it leaves this green; renaming both sides together is benign and turns it red. The pin is inverted relative to the risk, kept because a cookie name is the only textual anchor this route has.' },
    { handler: 'api/org/invite/[token]/route.ts#GET', klass: 'CAPABILITY_TOKEN',
      mechanism: /previewOrgInviteByToken/,
      note: 'Org-invite preview. previewOrgInviteByToken returns null for revoked, accepted, expired and unknown alike; the route maps all four to one 410 so callers cannot enumerate.' },
    { handler: 'api/org/invite/[token]/route.ts#POST', klass: 'CAPABILITY_TOKEN',
      mechanism: /redeemOrgInvite/,
      note: 'Org redemption. Session required by the route, then redeemOrgInvite performs the same atomic updateMany claim against acceptedAt/revokedAt/expiresAt as the tenant flow.' },
    { handler: 'api/org/invite/[token]/start-signin/route.ts#GET', klass: 'CAPABILITY_TOKEN',
      // FINDING — the org mirror of the tenant start-signin above, same shape,
      // same absence of a check. Corroborates the distinct cookie name.
      mechanism: /inflect_org_invite_token/,
      note: 'WEAKLY GROUNDED: mirrors /api/invites/[token]/start-signin and verifies nothing — it writes the raw URL token to an HttpOnly cookie and redirects to /login. redeemOrgInvite in the signIn callback is the only check, and it is email-bound. Corroborates the cookie name, not a check, and only in THIS file — same inverted pin as the tenant sibling above.' },
    { handler: 'api/trust/download/[token]/route.ts#GET', klass: 'CAPABILITY_TOKEN',
      mechanism: /resolveDownloadToken/,
      note: 'Single-use, expiring download token minted after an approved trust-centre access request. The verifier is called IN this route: resolveDownloadToken requires the ictc_ prefix, looks the token up by hash, and demands status APPROVED, an ENABLED trust centre, and an unexpired unconsumed request. Verification and the single-use claim were one call (consumeDownloadToken) until #5614; the claim is now spendDownloadToken, called further down once this route\'s own AV, lifecycle and storage-provider gates have passed, so a refusal no longer costs the requester their one use. This entry names the VERIFIER half deliberately — the claim is what makes the token single-use, not what authorises the caller.' },
    { handler: 'api/vendor-assessment/[assessmentId]/route.ts#GET', klass: 'CAPABILITY_TOKEN',
      mechanism: /loadResponseByToken/,
      note: 'External vendor respondent. The token arrives ONLY as ?t=… and is never read from a header or body. loadResponseByToken opens with verifyAccessToken, which hashes it, constant-time-compares the resolved assessment id against the URL id, and denies on expired/revoked/wrong-status.' },
    { handler: 'api/vendor-assessment/[assessmentId]/submit/route.ts#POST', klass: 'CAPABILITY_TOKEN',
      mechanism: /submitResponse/,
      note: 'External vendor submits their answers under the same token (body-carried here). submitResponse re-runs the full verifyAccessToken gate before writing — the write path does not trust the read path having passed.' },

    // ── PROTOCOL_CREDENTIAL ──────────────────────────────────────────
    { handler: 'api/admin/diagnostics/route.ts#GET', klass: 'PROTOCOL_CREDENTIAL',
      mechanism: /verifyPlatformApiKey/ },
    { handler: 'api/admin/tenants/route.ts#POST', klass: 'PROTOCOL_CREDENTIAL',
      mechanism: /verifyPlatformApiKey/ },
    { handler: 'api/admin/tenants/[slug]/transfer-ownership/route.ts#POST', klass: 'PROTOCOL_CREDENTIAL',
      mechanism: /verifyPlatformApiKey/ },
    { handler: 'api/admin/tenants/[slug]/plan/route.ts#POST', klass: 'PROTOCOL_CREDENTIAL',
      mechanism: /verifyPlatformApiKey/ },
    { handler: 'api/admin/organizations/[slug]/edition/route.ts#POST', klass: 'PROTOCOL_CREDENTIAL',
      mechanism: /verifyPlatformApiKey/ },
    { handler: 'api/admin/organizations/[slug]/modules/route.ts#POST', klass: 'PROTOCOL_CREDENTIAL',
      mechanism: /verifyPlatformApiKey/ },
    { handler: 'api/admin/organizations/[slug]/module-policy/route.ts#POST', klass: 'PROTOCOL_CREDENTIAL',
      mechanism: /verifyPlatformApiKey/ },
    { handler: 'api/admin/organizations/[slug]/module-subscriptions/route.ts#GET', klass: 'PROTOCOL_CREDENTIAL',
      mechanism: /verifyPlatformApiKey/ },
    { handler: 'api/admin/organizations/[slug]/module-subscriptions/route.ts#POST', klass: 'PROTOCOL_CREDENTIAL',
      mechanism: /verifyPlatformApiKey/ },
    // The PLATFORM-wide agent kill switch. Not a missing gate and not a
    // deferral: `requirePermission` resolves a TENANT role, so there is no key
    // it could check for "stop every agent in the deployment" — and no tenant
    // should hold one. All three verbs verify the platform admin key before any
    // work, through the same `verifyPlatformApiKey` the tenant-creation and
    // ownership-transfer routes above use. The two TENANT-scoped scopes of the
    // same control (one agent / this tenant) are NOT here: they use
    // requirePermission under admin.agent_kill_switch, and are covered by layer 1.
    { handler: 'api/admin/agent-kill-switch/route.ts#GET', klass: 'PROTOCOL_CREDENTIAL',
      mechanism: /verifyPlatformApiKey/ },
    { handler: 'api/admin/agent-kill-switch/route.ts#POST', klass: 'PROTOCOL_CREDENTIAL',
      mechanism: /verifyPlatformApiKey/ },
    { handler: 'api/admin/agent-kill-switch/route.ts#PATCH', klass: 'PROTOCOL_CREDENTIAL',
      mechanism: /verifyPlatformApiKey/ },
    // The evaluation nightlies' switch read (owner decision 2026-11-27): a
    // GitHub runner presents the CI bearer token; there is no session and no
    // tenant, so no role for a permission gate to read. Read-only, three
    // booleans.
    { handler: 'api/evals/nightly-switches/route.ts#GET', klass: 'PROTOCOL_CREDENTIAL',
      mechanism: /verifyEvalsSwitchReadToken/ },
    { handler: 'api/scim/v2/Users/route.ts#GET', klass: 'PROTOCOL_CREDENTIAL', mechanism: /authenticateScimRequest/ },
    { handler: 'api/scim/v2/Users/route.ts#POST', klass: 'PROTOCOL_CREDENTIAL', mechanism: /authenticateScimRequest/ },
    { handler: 'api/scim/v2/Users/[id]/route.ts#GET', klass: 'PROTOCOL_CREDENTIAL', mechanism: /authenticateScimRequest/ },
    { handler: 'api/scim/v2/Users/[id]/route.ts#PUT', klass: 'PROTOCOL_CREDENTIAL', mechanism: /authenticateScimRequest/ },
    { handler: 'api/scim/v2/Users/[id]/route.ts#PATCH', klass: 'PROTOCOL_CREDENTIAL', mechanism: /authenticateScimRequest/ },
    { handler: 'api/scim/v2/Users/[id]/route.ts#DELETE', klass: 'PROTOCOL_CREDENTIAL', mechanism: /authenticateScimRequest/ },
    { handler: 'api/scim/v2/Groups/route.ts#GET', klass: 'PROTOCOL_CREDENTIAL', mechanism: /authenticateScimRequest/ },
    { handler: 'api/scim/v2/Groups/route.ts#POST', klass: 'PROTOCOL_CREDENTIAL', mechanism: /authenticateScimRequest/ },
    { handler: 'api/scim/v2/Groups/[id]/route.ts#GET', klass: 'PROTOCOL_CREDENTIAL', mechanism: /authenticateScimRequest/ },
    { handler: 'api/scim/v2/Groups/[id]/route.ts#PUT', klass: 'PROTOCOL_CREDENTIAL', mechanism: /authenticateScimRequest/ },
    { handler: 'api/scim/v2/Groups/[id]/route.ts#PATCH', klass: 'PROTOCOL_CREDENTIAL', mechanism: /authenticateScimRequest/ },
    { handler: 'api/scim/v2/Groups/[id]/route.ts#DELETE', klass: 'PROTOCOL_CREDENTIAL', mechanism: /authenticateScimRequest/ },
    { handler: 'api/scim/v2/ServiceProviderConfig/route.ts#GET', klass: 'PROTOCOL_CREDENTIAL',
      // The one SCIM route with no authenticator, deliberately: RFC 7644 §4
      // makes /ServiceProviderConfig a discovery document an IdP fetches
      // BEFORE it has been given a token. It returns static capability flags.
      mechanism: /ServiceProviderConfig/,
      note: 'RFC 7644 §4 discovery document — fetched before the IdP holds a token, returns static capability flags only.' },
    { handler: 'api/mcp/route.ts#GET', klass: 'PROTOCOL_CREDENTIAL',
      // Since #4205 the route verifies the credential first and builds the
      // invocation after the per-key charge; this is the verification call.
      mechanism: /verifyMcpCredential\(req\)/,
      note: 'Bearer TenantApiKey. The per-tool enforceApiKeyScope + usecase assertCanRead sit deeper than the hop budget, so only the key check is visible from here.' },
    // The inbound A2A endpoint (#3679). Another organisation's agent: no
    // session or role stands behind it. `handleInboundA2a` checks, in order and
    // before the body is parsed, the peer's own `iflp_` credential (constant
    // time), its Ed25519 signature over the exact body against its REGISTERED
    // key, its card against the pin and its kill, and every refusal attributable
    // to a tenant writes the AUTHZ_DENIED row requirePermission would have.
    { handler: 'api/a2a/[tenantSlug]/peers/[peerId]/route.ts#POST', klass: 'PROTOCOL_CREDENTIAL',
      mechanism: /handleInboundA2a/,
      note: 'Inbound A2A (#3679): the peer\'s per-peer iflp_ bearer AND its per-message Ed25519 signature over the exact body, verified against PeerAgent.signingPublicKey, plus the card pin, the per-peer kill and the tenant caps — all inside handleInboundA2a, before the body is parsed. Not requirePermission: the caller is another organisation\'s agent and its reach is the receiving agent\'s grants (owner decision 4), not a key of its own. Every refusal attributable to a tenant writes AUTHZ_DENIED explicitly.' },
    // The per-tenant inbound endpoint the card names (#3742). The same
    // `handleInboundA2a`, with the peer found from its credential's hash
    // instead of the path; everything after that is the per-peer route's order.
    { handler: 'api/a2a/[tenantSlug]/route.ts#POST', klass: 'PROTOCOL_CREDENTIAL',
      mechanism: /handleInboundA2a/,
      note: 'Inbound A2A at the per-tenant address (#3742): the peer is identified by the SHA-256 of its iflp_ bearer through a unique index, and then admitted exactly as the per-peer route admits it — the kill, the live credential in constant time, the per-message Ed25519 signature over the exact body against PeerAgent.signingPublicKey, the card pin and the tenant caps, all inside handleInboundA2a before the body is parsed. A bearer no credential hashes to writes the AUTHZ_DENIED row against the tenant.' },
    // The Agent 365 messaging endpoint (Step 6b, #6341): Microsoft's Bot
    // Framework Connector, delivering a Teams or Outlook message.
    { handler: 'api/agent365/[tenantSlug]/messages/route.ts#POST', klass: 'PROTOCOL_CREDENTIAL',
      mechanism: /handleInboundAgent365Message/,
      note: 'Agent 365 messaging endpoint (Step 6b): the Connector\'s RS256 bearer token is verified inside handleInboundAgent365Message before anything acts — issuer https://api.botframework.com, a key from Microsoft\'s fixed key set (endorsements honoured), time with five minutes of skew, the serviceUrl claim equal to the activity\'s, and an audience that is one of the ADDRESSED agent identity\'s two ids, read from Inflect\'s own record. The run then starts in the matched member\'s own context, never a borrowed one.' },
    // The REST binding (#6124): the same core, host consumers only.
    { handler: 'api/a2a/[tenantSlug]/rest/[...path]/route.ts#GET', klass: 'PROTOCOL_CREDENTIAL',
      mechanism: /handleInboundA2a/,
      note: 'The HTTP+JSON binding of inbound A2A (#6124): a TRANSLATION into the v1.0 JSON-RPC request it means, decided entirely by handleInboundA2a with `binding: HTTP+JSON`. The core admits ONLY a host consumer (owner decision 2026-12-06): its signed 15-minute token is verified, the consumer row, kill switch, both enabling gates and the hourly quota are re-read, and any other credential (a peer\'s included) is refused BINDING_ADMITS_HOST_CONSUMERS_ONLY with an AUTHZ_DENIED row before the peer path reads anything. Only v1.0 is served here. Not requirePermission: no session stands behind a host application.' },
    { handler: 'api/a2a/[tenantSlug]/rest/[...path]/route.ts#POST', klass: 'PROTOCOL_CREDENTIAL',
      mechanism: /handleInboundA2a/,
      note: 'The HTTP+JSON binding of inbound A2A (#6124): a TRANSLATION into the v1.0 JSON-RPC request it means, decided entirely by handleInboundA2a with `binding: HTTP+JSON`. The core admits ONLY a host consumer (owner decision 2026-12-06): its signed 15-minute token is verified, the consumer row, kill switch, both enabling gates and the hourly quota are re-read, and any other credential (a peer\'s included) is refused BINDING_ADMITS_HOST_CONSUMERS_ONLY with an AUTHZ_DENIED row before the peer path reads anything. Only v1.0 is served here. Not requirePermission: no session stands behind a host application.' },
    { handler: 'api/a2a/[tenantSlug]/rest/[...path]/route.ts#DELETE', klass: 'PROTOCOL_CREDENTIAL',
      mechanism: /handleInboundA2a/,
      note: 'The HTTP+JSON binding of inbound A2A (#6124): a TRANSLATION into the v1.0 JSON-RPC request it means, decided entirely by handleInboundA2a with `binding: HTTP+JSON`. The core admits ONLY a host consumer (owner decision 2026-12-06): its signed 15-minute token is verified, the consumer row, kill switch, both enabling gates and the hourly quota are re-read, and any other credential (a peer\'s included) is refused BINDING_ADMITS_HOST_CONSUMERS_ONLY with an AUTHZ_DENIED row before the peer path reads anything. Only v1.0 is served here. Not requirePermission: no session stands behind a host application.' },
    // The host-consumer token endpoint (#3861). The client credentials ARE the
    // authentication — there is no session to require a permission of.
    { handler: 'api/a2a/[tenantSlug]/token/route.ts#POST', klass: 'PROTOCOL_CREDENTIAL',
      mechanism: /issueHostConsumerToken/,
      note: 'OAuth2 client-credentials exchange for a host consumer (#3861), the endpoint SAP\'s BTP destination calls before it calls the agent. The client id and secret are the credential: the secret is compared in CONSTANT TIME against the SHA-256 the row holds, and only after the row was found, so the comparison is against a real stored hash. Both gates are re-read here, not just at the inbound call — the deployment flag and the tenant\'s own setting — and so is the per-consumer kill switch, so a killed consumer cannot even OBTAIN a token and a kill leaves no window in which new ones are still minted. Every failure answers one shape, `invalid_client`, with the reason in an AUTHZ_DENIED row instead: an unknown client id and a wrong secret are deliberately indistinguishable to the caller, because telling them apart is a client-id oracle and a client id is long-lived. Not requirePermission: no session stands behind a BTP destination.' },
    { handler: 'api/mcp/entra-grant/route.ts#POST', klass: 'PROTOCOL_CREDENTIAL',
      mechanism: /authenticateGrantCaller/,
      note: 'Per-connection bearer `<connectionId>.<secret>`, compared in constant time against the connection\'s stored authorization secret (#3323). NOT requirePermission, and not because it was skipped: no API key can hold `admin.tenant_lifecycle` — `scopesToPermissions` states those "need a real session and no bearer token, however scoped, performs" — so the first version of this route was callable by a human in a browser and by nothing else, which is the inverse of its purpose. The tenant is still authenticated rather than asserted: it comes from the connection row the token names, never from an argument. The AUTHZ_DENIED row requirePermission would have written is written explicitly for every refusal that can be attributed to a tenant; the ones that cannot (a malformed token names none, and AuditLog is tenant-scoped) are logged, and that asymmetry is carried in GrantAuthRefusal.attributable so a new refusal kind must decide which it is.' },
    { handler: 'api/mcp/entra-service-principal/route.ts#POST', klass: 'PROTOCOL_CREDENTIAL',
      mechanism: /authenticateGrantCaller/,
      note: 'The outbound service-principal endpoint (#3671), the sibling of entra-grant and gated the same way: per-connection bearer `<connectionId>.<secret>` compared in constant time, the tenant taken from the connection row the token names. The token must be one Inflect issued for this endpoint (`outboundTokenHash`), so the grant connection cannot reach the disable. No requirePermission for the grant endpoint\'s reason — no bearer token can hold `admin.tenant_lifecycle` — and every refusal attributable to a tenant writes the AUTHZ_DENIED row explicitly.' },
    { handler: 'api/staging/seed/route.ts#POST', klass: 'PROTOCOL_CREDENTIAL',
      mechanism: /STAGING_SEED_TOKEN/,
      note: 'Refuses outright when NODE_ENV === production, then requires the x-seed-token header to equal STAGING_SEED_TOKEN.' },
    { handler: 'api/t/[tenantSlug]/devices/report/route.ts#POST', klass: 'PROTOCOL_CREDENTIAL',
      mechanism: /authorizeDeviceReport/,
      note: 'Per-tenant device-agent token (Bearer icdt_…). An endpoint agent has no login; the verifier also binds the token tenant to the URL slug.' },

    // ── SIGNED_WEBHOOK ───────────────────────────────────────────────
    { handler: 'api/stripe/webhook/route.ts#POST', klass: 'SIGNED_WEBHOOK',
      note: 'Stripe signature over the RAW body — the route must not JSON-parse first.' },
    { handler: 'api/pm-email/resend/route.ts#POST', klass: 'SIGNED_WEBHOOK',
      // The check is one hop away, in the gate the route awaits first:
      // `admitResendWebhook` (src/lib/pm/intake/email/http.ts) verifies the
      // Svix HMAC over the raw, capped body before it parses it, and
      // tests/guards/pm-public-intake-boundary.test.ts holds the route and the
      // gate to that order.
      mechanism: /await\s+admitResendWebhook\s*\(/,
      note: 'Resend\'s inbound email webhook for the PM module\'s intake addresses (Islestone module A9c). Svix signature (HMAC-SHA256 over id, timestamp and raw body, constant-time, five minutes either side) checked before the body is parsed. The workspace comes from the recipient address\'s unguessable token, never from a claim in the body; a workspace that does not hold PM stores nothing. Closed in production until PM_INTAKE_EMAIL=1.' },
    { handler: 'api/pm-chat/slack/events/route.ts#POST', klass: 'SIGNED_WEBHOOK',
      // One hop away, in the gate the route awaits first: `acceptSlackRequest`
      // (src/lib/pm/chat/http.ts) verifies Slack's HMAC over the raw, capped
      // body before it parses it; tests/guards/pm-chat-egress-and-receiver.test.ts
      // holds the route and the gate to that order.
      mechanism: /await\s+acceptSlackRequest\s*\(/,
      note: 'Slack\'s event deliveries to the PM module (Islestone module A38b). HMAC-SHA256 over version, timestamp and raw body, constant-time, five minutes either side, checked before the body is parsed. The workspace is the one that connected the Slack team; one that does not hold PM gets nothing, and the answer is the same. Closed everywhere until PM_SLACK=1.' },
    { handler: 'api/webhooks/sharepoint/route.ts#POST', klass: 'SIGNED_WEBHOOK',
      note: 'Microsoft Graph notification; clientState (<tenantId>:<policyId>) is compared against the stored subscription.' },
    { handler: 'api/security/csp-report/route.ts#GET', klass: 'PROTOCOL_CREDENTIAL',
      // Was NO_AUTHORIZATION until #2109. The GET is reachable at the edge
      // because the path is in PUBLIC_PATH_EXACT for the browser POST — the
      // allowlist is path-scoped and cannot express a method — so it gates
      // itself in-handler with the platform admin key, and is metered by
      // middleware section 0e.
      mechanism: /verifyPlatformApiKey/,
      note: 'Deployment-wide CSP violation summary, so a tenant role would be the wrong axis: the buffer is one ring buffer per process, shared by every tenant. Gated by the platform admin key, the same credential /api/admin/diagnostics uses.' },
    { handler: 'api/integrations/webhooks/[provider]/route.ts#POST', klass: 'SIGNED_WEBHOOK',
      // The verification is ONE HOP AWAY, so this entry corroborates on the
      // delegation rather than on the check. The route reads the raw body,
      // hands it to `processIncomingWebhook`, and turns `auth_failed` into a
      // 401; `usecases/webhook-processor.ts` is what calls `extractSignature`
      // / `verifyHmacSha256` / `verifyGitHubSignature` against the connection's
      // stored secret.
      //
      // The class default (/signature|hmac|clientState|…/) matched this file
      // only via its DOCBLOCK, which is why it survived until the corroboration
      // started ignoring comments. Corroborating on something the route's own
      // code actually contains is the honest version — and it is weaker: it
      // asserts that the route still delegates, not that the delegate still
      // verifies.
      mechanism: /processIncomingWebhook|auth_failed/,
      note: 'Provider signature verified in webhook-processor against the connection\'s stored webhook secret before any processing; the route delegates and maps auth_failed to 401.' },
    { handler: 'api/integrations/calendar/callback/route.ts#GET', klass: 'SIGNED_WEBHOOK',
      // The flow cookie is HMAC-signed by the server and carries the state, the
      // member who started it and the PKCE verifier (#5937). The callback then
      // resolves the session's tenant context and refuses anybody else.
      mechanism: /readCalendarOAuthFlow/,
      note: 'OAuth redirect. The sealed, signed calendar flow cookie (state + starter + PKCE verifier) is the CSRF defence; spent on every outcome.' },
    { handler: 'api/integrations/calendar/admin-callback/route.ts#GET', klass: 'SIGNED_WEBHOOK',
      mechanism: /readCalendarAdminConsentFlow/,
      note: 'Admin-consent OAuth redirect. The sealed, signed admin flow cookie (state + workspace + the admin who started it) is the CSRF defence; spent on every outcome. The session must be that admin and still hold admin.manage (assertPermission).' },

    // ── MEMBERSHIP_SCOPED ────────────────────────────────────────────
    { handler: 'api/org/[orgSlug]/route.ts#GET', klass: 'MEMBERSHIP_SCOPED',
      note: 'Org metadata + counts. getOrgCtx requires membership of ANY org role.' },
    { handler: 'api/org/[orgSlug]/tenants/route.ts#GET', klass: 'MEMBERSHIP_SCOPED',
      note: 'Tenants inside my org. The sibling POST reaches a usecase assert on its own.' },
    { handler: 'api/t/[tenantSlug]/onboarding/state/route.ts#GET', klass: 'MEMBERSHIP_SCOPED',
      note: 'Onboarding checklist progress for the current tenant — visible to every member by design.' },
    { handler: 'api/account/avatar/[userId]/route.ts#GET', klass: 'MEMBERSHIP_SCOPED',
      // Was NO_AUTHORIZATION until #2108. Not under /api/t/, so there is no
      // tenant in the path and no role to check against; the audience is
      // "any tenant we both belong to", which is a membership question.
      // `canViewAvatar` requires an ACTIVE membership shared with the subject
      // and answers everyone else with the same 404 an absent avatar returns,
      // so it does not double as an account-existence oracle.
      mechanism: /canViewAvatar/,
      note: 'Reads ANOTHER user, so neither self-service nor unguarded. Behaviour asserted in tests/unit/account-avatar-serve-authz.test.ts.' },
    { handler: 'api/t/[tenantSlug]/security/mfa/policy/route.ts#GET', klass: 'MEMBERSHIP_SCOPED',
      note: 'Reading whether the tenant requires MFA is open to every member; the PUT next to it is gated on admin.manage by layer 1.' },

    // ── NO_AUTHORIZATION — the residual, and the finding ─────────────
    //
    // EMPTY, as of 2026-08-23. Both original members were fixed rather than
    // reclassified to make CI quiet, and each moved to the class naming the
    // mechanism that now guards it — see PROTOCOL_CREDENTIAL (csp-report,
    // #2109) and MEMBERSHIP_SCOPED (avatar, #2108).
    //
    // Read this before adding one. The class doc says to keep the list at zero
    // and never add to it to make CI green; that is not aspirational. A route
    // reaching this bucket means the guard found real unauthorized access, and
    // both times it did, the answer was a fix with a behavioural test, not an
    // entry with a ticket number attached.
    //
    // Note what the analyser still cannot see, because it bears on the next
    // one: `verifyPlatformApiKey(request)` and `canViewAvatar(...)` are both
    // real gates, and BOTH still classify as NONE. The detector looks for
    // `if (<ctx.role|ctx.permissions|ctx.appPermissions>) throw`, so a gate
    // shaped as a credential verifier or a membership query is invisible to
    // it. That is why these two need an entry at all now that they are fixed —
    // the exemption records a gate the tier system cannot detect, which is a
    // different thing from recording a gap.
];

/**
 * Handlers whose ONLY authorization is a role-PRESENCE test —
 * `if (!ctx.role) throw forbidden(...)`. That condition is never false for
 * a real authenticated request, because `getTenantCtx` has already refused
 * a non-member, so it authenticates without authorising.
 *
 * Pinned by EXACT equality in both directions: a new one fails CI, and a
 * fixed one must be deleted from this list in the same diff. It is its own
 * tier rather than an exemption because these routes are not exempt from
 * anything — they are a known-weak shape we are choosing not to grow.
 */
const ROLE_PRESENCE_ONLY_HANDLERS: readonly string[] = [
    // EMPTY, and that is now the rule rather than a milestone: with nothing
    // pinned, the exact-equality assertion below reads "no handler anywhere
    // may reach only a role-presence check". A new `if (!ctx.role) throw`
    // route fails CI on arrival.
    //
    // It emptied in two steps.
    //
    // 2026-08-23 — six entries, ONE change. `assertCanViewFrameworks` was the
    // shared root cause: its whole body was the never-false check, so the
    // routes above it inherited the shape rather than each having their own.
    // Making it read `appPermissions.frameworks.view` cleared
    // `api/mcp#POST`, the three `frameworks/**#GET`,
    // `onboarding/frameworks#GET` and `reports/readiness#GET`. That last one
    // cleared WITHOUT a route-level `reports.view` gate, because
    // `generateReadinessReport` opens with the policy call — gating the route
    // instead would have left the Reports page, which calls that usecase
    // directly, reading the same payload ungated.
    //
    // 2026-08-24 — the last two. `search#GET` and `traceability/graph#GET`
    // each carried their own inline `if (!ctx.role)` inside their own
    // usecase, so neither was a dependent of the policy above. Both now gate
    // PER DOMAIN in `app-layer/policies/discovery.policies.ts`: each entity
    // query runs only under the matching `<domain>.view` permission and is
    // skipped otherwise, with `assertAnyDomainViewable` refusing outright the
    // degenerate caller who can see none of them. The graph usecase again
    // had a second caller — the server-rendered `controls/sankey` page — and
    // fixing the usecase rather than the route covers it by construction.
];

// ─── Discovery ───────────────────────────────────────────────────────

/**
 * The population comes from git, not an `fs` walk with a skip list — see
 * `tests/helpers/repo-files.ts`. Here it also buys correctness rather than
 * just hygiene: a `.claude/worktrees/<id>/` checkout contains a complete
 * second copy of `src/app/api`, and a naive walk from the repo root would
 * classify every route twice.
 */
const ROUTE_FILES = repoRelativeFiles()
    .filter(
        (rel) =>
            rel.startsWith('src/app/api/') &&
            (rel.endsWith('/route.ts') || rel.endsWith('/route.tsx')),
    )
    .map((rel) => path.join(REPO_ROOT, rel))
    .sort();
const analyzer = createAnalyzer(REPO_ROOT);

interface ClassifiedHandler {
    /** `<path from src/app>#<METHOD>`. */
    key: string;
    relFromApp: string;
    file: string;
    method: HttpMethod;
    verdict: HandlerVerdict;
}

const ALL_HANDLERS: ClassifiedHandler[] = ROUTE_FILES.flatMap((file) => {
    const relFromApp = path.relative(APP_ROOT, file);
    return analyzer.classify(file).map((verdict) => ({
        key: `${relFromApp}#${verdict.method}`,
        relFromApp,
        file,
        method: verdict.method,
        verdict,
    }));
});

const EXEMPT_BY_KEY = new Map(EXEMPT_HANDLERS.map((e) => [e.handler, e]));

function readSource(file: string): string {
    return fs.readFileSync(file, 'utf8');
}

/**
 * Source with comments removed.
 *
 * The mechanism corroboration below must not be satisfiable by the route's own
 * prose. Testing `/verifyWebhookSignature/` against raw source passes for a file
 * whose only mention is `// we no longer verifyWebhookSignature here` — which is
 * the exact state the check exists to catch, reading as a pass.
 *
 * Comments are blanked by `codeOf` (#4659). They used to be stripped with a
 * positional regex, on the grounds that removing a little too much is safe
 * for a credential-check regex. That held for this check, but a `/*` inside a
 * string opened a phantom comment that ran to the next `*\/` anywhere in the
 * file, and the one masker the repo keeps correct is the better default.
 *
 * String literal CONTENTS are NOT stripped, contrary to what this said before.
 * Two CAPABILITY_TOKEN entries silently depend on that — their mechanism names
 * a cookie NAME, which lives in a literal — so the claim was both false and
 * load-bearing. Left unstripped deliberately, now that it is stated: a
 * verifier reached by name through a string is rare but real, and stripping
 * literals would silently break those two.
 */
function readCodeOnly(file: string): string {
    return codeOf(readSource(file));
}

// ─── Tests ───────────────────────────────────────────────────────────

describe('every API route handler has SOME authorization (layer 2)', () => {
    it('walks the whole API tree, not a curated subset', () => {
        // The positive companion to every "no offenders" assertion below:
        // an empty or collapsed population would make them all vacuous.
        // Issue #2099 measured 582 files / 771 handlers; the floors sit
        // just under that so a genuine deletion spree still trips them.
        expect(ROUTE_FILES.length).toBeGreaterThan(500);
        expect(ALL_HANDLERS.length).toBeGreaterThan(700);
        // And the walk really did reach past layer 1's 15 curated roots.
        expect(
            ROUTE_FILES.filter((f) => !f.includes(`${path.sep}admin${path.sep}`)).length,
        ).toBeGreaterThan(500);
    });

    it('classifies a meaningful share of handlers as actually gated', () => {
        // Guards against a detector that silently stops resolving anything
        // and pushes the whole tree into the exempt/None buckets — every
        // offender list would then be "explained" by the allowlist.
        const gated = ALL_HANDLERS.filter(
            (h) =>
                h.verdict.tier === 'ROUTE_PERMISSION' ||
                h.verdict.tier === 'USECASE_ASSERT',
        );
        expect(gated.length).toBeGreaterThan(600);
        expect(
            ALL_HANDLERS.filter((h) => h.verdict.tier === 'ROUTE_PERMISSION').length,
        ).toBeGreaterThan(100);
    });

    it('no handler is left with no authorization and no declared class', () => {
        const offenders = ALL_HANDLERS.filter(
            (h) => h.verdict.tier === 'NONE' && !EXEMPT_BY_KEY.has(h.key),
        );

        if (offenders.length > 0) {
            throw new Error(
                [
                    'API handlers with no authorization reachable on any path:',
                    ...offenders.map((o) => `  - ${o.key}`),
                    '',
                    'Fix, in order of preference:',
                    "  1. Wrap the handler with requirePermission('<key>', …) from",
                    '     @/lib/security/permission-middleware — the only mechanism',
                    '     whose denials write an AUTHZ_DENIED audit row.',
                    '  2. Route the work through a usecase that calls an assertCan*',
                    '     guard within 3 module hops of the handler.',
                    '  3. If a NON-role credential authorises the caller (webhook',
                    '     signature, capability token, platform key, …), add an',
                    '     EXEMPT_HANDLERS entry naming the class — and make sure the',
                    '     class mechanism actually matches the route source.',
                    '',
                    'Do NOT add a NO_AUTHORIZATION entry to make this green. That',
                    'class is the finding this guardrail exists to surface.',
                ].join('\n'),
            );
        }
    });

    it('every exemption still points at a route file that exists', () => {
        const resolved = EXEMPT_HANDLERS.filter((e) =>
            fs.existsSync(path.join(APP_ROOT, e.handler.split('#')[0])),
        );
        // Positive companion: the emptiness asserted next means "nothing
        // dangles", not "the list is empty" or "APP_ROOT was wrong".
        expect(resolved.length).toBe(EXEMPT_HANDLERS.length);
        expect(EXEMPT_HANDLERS.length).toBeGreaterThan(50);

        const dangling = EXEMPT_HANDLERS.filter(
            (e) => !fs.existsSync(path.join(APP_ROOT, e.handler.split('#')[0])),
        );
        expect(dangling.map((e) => e.handler)).toEqual([]);
    });

    it('every exemption is still needed — none has been silently outgrown', () => {
        // The mirror of the offenders test, and the half that rots. An
        // exemption for a handler that has since GAINED a gate, or that no
        // longer exists as an export, is dead text that reads like a
        // considered carve-out. Exact equality in both directions.
        const noneKeys = new Set(
            ALL_HANDLERS.filter((h) => h.verdict.tier === 'NONE').map((h) => h.key),
        );
        // Positive companion: an analyser that resolved nothing would put the
        // whole tree in NONE and this test would pass vacuously; one that
        // resolved everything would empty the set and fail loudly instead of
        // quietly. Pin both sides of the band.
        expect(noneKeys.size).toBeGreaterThan(50);
        expect(noneKeys.size).toBeLessThan(150);

        const stale = EXEMPT_HANDLERS.filter((e) => !noneKeys.has(e.handler));

        if (stale.length > 0) {
            throw new Error(
                [
                    'EXEMPT_HANDLERS entries that no longer exempt anything:',
                    ...stale.map((e) => `  - ${e.handler} (${e.klass})`),
                    '',
                    'Either the handler gained real authorization — delete the entry',
                    'in the same diff — or it was renamed/removed, in which case the',
                    'exemption does not follow it and must be deleted too.',
                ].join('\n'),
            );
        }
    });

    it('every exemption names a class that carries a written rationale', () => {
        const offenders = EXEMPT_HANDLERS.filter((e) => {
            const def = EXEMPT_CLASSES[e.klass];
            return !def || def.why.trim().length < 60;
        });
        expect(offenders.map((e) => e.handler)).toEqual([]);
    });

    it('classes with nothing to corroborate require a per-handler note', () => {
        // PUBLIC_UNAUTHENTICATED and NO_AUTHORIZATION have no credential to
        // look for, so the class rationale alone would let a route join them
        // by assertion. Each member states its own case instead.
        const inScope = EXEMPT_HANDLERS.filter(
            (e) => EXEMPT_CLASSES[e.klass].requiresNote === true,
        );
        // Positive companion: the classes that need notes have members, so an
        // empty offender list is evidence rather than an empty scan.
        expect(inScope.length).toBeGreaterThan(5);

        const offenders = inScope.filter((e) => (e.note ?? '').trim().length < 40);

        if (offenders.length > 0) {
            throw new Error(
                [
                    'Exemptions in a no-corroboration class without a real note:',
                    ...offenders.map((e) => `  - ${e.handler} (${e.klass})`),
                    '',
                    'These classes assert nothing checkable, so the justification is',
                    'the only evidence a reviewer gets. Write one (>=40 chars).',
                ].join('\n'),
            );
        }
    });

    it('every corroborated exemption still matches its mechanism in the route source', () => {
        // This is what makes the allowlist more than a list of trusted
        // paths. A webhook route that stops verifying its signature, or a
        // self-service route that stops resolving a session, fails HERE —
        // its exemption entry is untouched but the property it claimed is
        // gone.
        //
        // Matched against CODE ONLY, and that is load-bearing. Run against raw
        // source, `/verifyWebhookSignature/` also matches
        // `// we no longer verifyWebhookSignature here`, so a route that had
        // deleted the check would pass on the strength of the comment saying
        // so. Adversarial review found one exemption in exactly that state.
        //
        // What this still CANNOT see, so it is not claimed above: that the
        // named call is REACHED. A verifier behind `if (false)`, or after the
        // work it should gate, satisfies the regex. Presence, not liveness.
        const offenders: string[] = [];
        let checked = 0;
        for (const e of EXEMPT_HANDLERS) {
            const mechanism = e.mechanism ?? EXEMPT_CLASSES[e.klass].mechanism;
            if (!mechanism) continue;
            const file = path.join(APP_ROOT, e.handler.split('#')[0]);
            if (!fs.existsSync(file)) continue; // reported by the dangling test
            checked += 1;
            if (!mechanism.test(readCodeOnly(file))) {
                offenders.push(`${e.handler} (${e.klass}) expected ${mechanism}`);
            }
        }

        // Positive companion: most of the allowlist really is corroborated.
        // Without this, dropping every `mechanism` would read as a clean pass.
        expect(checked).toBeGreaterThan(45);

        if (offenders.length > 0) {
            throw new Error(
                [
                    'Exempt routes that no longer show the credential check their',
                    'class claims authorises them:',
                    ...offenders.map((o) => `  - ${o}`),
                    '',
                    'Either the check moved (update the mechanism in the same diff,',
                    'and say where it went) or it is gone, in which case the route',
                    'is now unauthorized and the exemption is a lie.',
                ].join('\n'),
            );
        }
    });

    it('every CAPABILITY_TOKEN member names a real verifier, and loses it when the verifier goes', () => {
        // CAPABILITY_TOKEN has no class-level mechanism any more, so this is
        // what keeps the class from decaying back into a list of trusted
        // paths. Three properties, each closing a different way the old
        // `/token/i` was vacuous:
        //
        //   1. Every member carries a per-entry mechanism. No default to
        //      fall back on means a new member cannot arrive uncorroborated.
        //   2. The mechanism is a PLAIN IDENTIFIER. `/token/i` was vacuous
        //      because it was a word, not a name; a pattern with
        //      metacharacters is how that sneaks back in.
        //   3. The identifier is SPECIFIC to this kind of route — it does not
        //      appear in a corpus of routes that hold no capability token at
        //      all. `/token/i` was vacuous because it was a word; `/params/`
        //      or `/a/` would be vacuous the same way. A verifier's NAME does
        //      not occur in a health probe.
        //
        // Property 3 was originally written as a rename-mutation: delete every
        // occurrence of the identifier from the source and require the match to
        // go red. That proved NOTHING, and it is worth saying why, because it
        // looked like the strongest of the three.
        //
        // Property 2 constrains the mechanism to a plain identifier with no
        // metacharacters, and the check above has already asserted it matches.
        // A case-sensitive literal can never match a string from which every
        // occurrence of that literal was deleted — so the mutation's outcome
        // was guaranteed, and the loop re-derived only "the identifier is
        // present", which the line above it had just established. Measured:
        // setting all 14 mechanisms to `/params/` — Next.js boilerplate in
        // every one of these handlers, corroborating nothing — still reported
        // every member proved.
        //
        // Specificity is the property that was actually wanted.
        const members = EXEMPT_HANDLERS.filter((e) => e.klass === 'CAPABILITY_TOKEN');
        // Positive companion: the class is populated, so an empty offender
        // list below is evidence rather than an empty scan.
        // 13 since #4689 deleted the GET invite redeemer (`accept-redirect`),
        // 11 since #4853 deleted the org one (its GET and POST).
        expect(members.length).toBeGreaterThanOrEqual(11);
        expect(EXEMPT_CLASSES.CAPABILITY_TOKEN.mechanism).toBeUndefined();

        // Routes drawn from classes that CANNOT hold a capability token: two
        // health probes and two membership-scoped reads. Any identifier that
        // appears here is boilerplate, not a credential check.
        const CONTROL_ROUTES = [
            'api/health/route.ts',
            'api/readyz/route.ts',
            'api/org/[orgSlug]/route.ts',
            'api/t/[tenantSlug]/onboarding/state/route.ts',
        ];
        const controlCorpus = CONTROL_ROUTES.map((r) =>
            readCodeOnly(path.join(APP_ROOT, r)),
        ).join('\n');
        // The corpus has to be real for a non-match to mean anything, and it
        // has to contain the boilerplate this property exists to reject —
        // otherwise `/params/` would pass for want of a corpus rather than for
        // being specific.
        expect(controlCorpus.length).toBeGreaterThan(500);
        expect(/params/.test(controlCorpus)).toBe(true);

        const offenders: string[] = [];
        // Denominator excludes handlers whose file is gone — the dangling-entry
        // test owns that failure, and counting them here would report the same
        // problem as a mysterious arithmetic mismatch.
        const checkable = members.filter((e) =>
            fs.existsSync(path.join(APP_ROOT, e.handler.split('#')[0])),
        );
        let proved = 0;

        for (const e of checkable) {
            if (!e.mechanism) {
                offenders.push(`${e.handler} — no per-entry mechanism`);
                continue;
            }
            const identifier = e.mechanism.source;
            if (e.mechanism.flags !== '') {
                // `.test()` on a /g or /y regex advances lastIndex, and this
                // same RegExp object is shared with the corroboration test
                // above — so a flagged mechanism makes both order-dependent.
                offenders.push(
                    `${e.handler} — mechanism ${e.mechanism} carries flags; use an unflagged literal`,
                );
                continue;
            }
            if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(identifier)) {
                offenders.push(
                    `${e.handler} — mechanism ${e.mechanism} is a pattern, not the name of a verifier`,
                );
                continue;
            }
            if ((e.note ?? '').trim().length < 40) {
                offenders.push(
                    `${e.handler} — no note saying where the verification actually happens`,
                );
                continue;
            }

            const code = readCodeOnly(path.join(APP_ROOT, e.handler.split('#')[0]));
            if (!e.mechanism.test(code)) {
                offenders.push(
                    `${e.handler} — ${e.mechanism} is absent from the route's code`,
                );
                continue;
            }

            if (e.mechanism.test(controlCorpus)) {
                offenders.push(
                    `${e.handler} — ${e.mechanism} also matches routes that hold no capability ` +
                        `token, so it is a common word rather than a verifier's name`,
                );
                continue;
            }
            proved += 1;
        }

        // Diagnostics first: a bare count mismatch below would say a member
        // failed without saying which, or why.
        if (offenders.length > 0) {
            throw new Error(
                [
                    'CAPABILITY_TOKEN exemptions that are not really corroborated:',
                    ...offenders.map((o) => `  - ${o}`),
                    '',
                    'Open the route, find the call it actually relies on — a token',
                    'verification, a claim check, or the delegation that performs one —',
                    'and name it in a per-entry `mechanism`, with a note saying where',
                    'the check lives. If the route verifies nothing, say THAT in the',
                    'note rather than reaching for a regex that cannot fail.',
                ].join('\n'),
            );
        }

        // A floor on the denominator, so an empty offender list is evidence.
        // NOT paired with `expect(proved).toBe(checkable.length)`, which used
        // to sit here claiming to catch a run where "nothing was mutated at
        // all" — it could not: every offender path `continue`s, so zero
        // offenders already implies every checkable member incremented.
        // 13 since #4689 deleted the GET invite redeemer (`accept-redirect`),
        // 11 since #4853 deleted the org one (its GET and POST).
        expect(checkable.length).toBeGreaterThanOrEqual(11);
    });

    it('PRE_TENANT_AUTH membership stays confined to /api/auth/', () => {
        // The one class whose corroboration is structural rather than
        // textual: "the caller has no identity yet" is only credible on the
        // authentication surface itself.
        const members = EXEMPT_HANDLERS.filter((e) => e.klass === 'PRE_TENANT_AUTH');
        expect(members.length).toBeGreaterThan(5); // the class is populated

        const strays = members.filter((e) => !e.handler.startsWith('api/auth/'));
        expect(strays.map((e) => e.handler)).toEqual([]);
    });

    it('the role-PRESENCE-only tier has not grown', () => {
        const actual = ALL_HANDLERS.filter(
            (h) => h.verdict.tier === 'ROLE_PRESENCE_ONLY',
        )
            .map((h) => h.key)
            .sort();
        const pinned = [...ROLE_PRESENCE_ONLY_HANDLERS].sort();

        // Exact equality both directions. A new `if (!ctx.role)` route fails
        // because it is missing from the pin; a route that gains a real
        // permission check fails because its pin entry is now stale.
        expect(actual).toEqual(pinned);
    });

    it('the NO_AUTHORIZATION residual is empty', () => {
        // Calibration against an independent six-agent classification of all
        // 582 routes (2026-08-22): exactly 6 routes had no authorization
        // anywhere, of which 3 were refuted as membership-scoped reads,
        // leaving 2 tracked fixes (#2103, #2104) and 1 benign tenant read.
        // Matching that number was the evidence this rule is calibrated; a
        // rule producing 40 would have been measuring something else.
        //
        // Both tracked fixes landed on 2026-08-23 (#2109, #2108) and their
        // entries moved to the class naming the mechanism that now guards
        // them, so the residual is ZERO.
        //
        // A DOWNWARD ratchet, deliberately expressed as equality rather than
        // `<= 0`. The looser form reads identically today and stops meaning
        // anything the moment someone needs a number above zero — at which
        // point the honest change is to write that number here, in a diff,
        // with the issue that tracks it. Making CI green by widening a bound
        // is how this list would fill up.
        const residual = EXEMPT_HANDLERS.filter((e) => e.klass === 'NO_AUTHORIZATION');
        expect(residual.map((e) => e.handler)).toEqual([]);

        // Positive companion: the class still EXISTS and is still reachable.
        // Without this, deleting `NO_AUTHORIZATION` from `EXEMPT_CLASSES`
        // entirely would satisfy the assertion above while removing the guard's
        // whole output channel.
        expect(Object.keys(EXEMPT_CLASSES)).toContain('NO_AUTHORIZATION');
        expect(EXEMPT_CLASSES.NO_AUTHORIZATION.requiresNote).toBe(true);
    });
});

// ─── Detector regression proofs ──────────────────────────────────────
//
// Every assertion above is "no offenders", which a broken detector could
// satisfy by finding nothing anywhere. These prove the detector still
// discriminates, in both directions, on real files.

describe('the authorization detector still discriminates', () => {
    const probe = path.join(API_ROOT, 'health/route.ts');
    const tierOf = (src: string): string => {
        const verdicts = analyzer.classifyWithSource(probe, src);
        expect(verdicts).toHaveLength(1);
        return verdicts[0].tier;
    };

    it('does not mistake request-body validation for an authorization decision', () => {
        // The exact false positive that sank an earlier draft: it matched
        // `.role` on ANY object, so validating an inbound role field read as
        // an authz check. In this tree `.role` is read off `input`/
        // `membership`/`body` at least as often as off `ctx`.
        expect(
            tierOf(`
                export async function GET(req) {
                    const body = await req.json();
                    if (body.role === 'OWNER') { throw new Error('cannot invite an owner'); }
                    return null;
                }
            `),
        ).toBe('NONE');

        // Positive companion — the same SHAPE rooted at the request context
        // is a decision, proving the detector reached the point of decision
        // and rejected it on the root, not on the shape.
        expect(
            tierOf(`
                export async function GET(req, ctx) {
                    if (ctx.role !== 'OWNER') { throw new Error('forbidden'); }
                    return null;
                }
            `),
        ).toBe('USECASE_ASSERT');
    });

    it('separates a role-PRESENCE test from a real comparison', () => {
        expect(
            tierOf(`
                export async function GET(req, ctx) {
                    if (!ctx.role) { throw new Error('Authentication required'); }
                    return null;
                }
            `),
        ).toBe('ROLE_PRESENCE_ONLY');

        expect(
            tierOf(`
                export async function GET(req, ctx) {
                    if (!ctx.permissions.canAdmin) { throw new Error('forbidden'); }
                    return null;
                }
            `),
        ).toBe('USECASE_ASSERT');
    });

    it('notices when a real route loses the usecase call that authorised it', () => {
        // `POST /evidence/[id]/purge` is the deepest chain in the tree and
        // still the right probe, but since #2117 it carries BOTH layers: a
        // route-level `requirePermission` AND, three module hops away,
        // purgeEvidence → purgeEntity → assertCanAdmin. So the probe is run
        // in three states rather than two — otherwise the route gate alone
        // would answer every question and the graph walk would never be
        // exercised at all, which is the thing this test exists to prove.
        const purge = path.join(
            API_ROOT,
            't/[tenantSlug]/evidence/[id]/purge/route.ts',
        );
        const original = readSource(purge);

        // 1. As it ships — the strongest tier wins.
        expect(analyzer.classify(purge).map((v) => v.tier)).toEqual([
            'ROUTE_PERMISSION',
        ]);

        // 2. Route gate removed. The usecase assert is three hops away and
        //    invisible in this file; only the graph walk can find it.
        const noRouteGate = original.replace(/requirePermission/g, 'passthroughWrapper');
        expect(noRouteGate).not.toEqual(original);
        expect(
            analyzer.classifyWithSource(purge, noRouteGate).map((v) => v.tier),
        ).toEqual(['USECASE_ASSERT']);

        // 3. Usecase call removed too — nothing left to reach, so NONE.
        //    Without step 2 above, this step would pass on a walker that had
        //    stopped following imports entirely.
        const noneLeft = noRouteGate.replace(/purgeEvidence/g, 'noopEvidence');
        expect(noneLeft).not.toEqual(noRouteGate);
        expect(
            analyzer.classifyWithSource(purge, noneLeft).map((v) => v.tier),
        ).toEqual(['NONE']);
    });

    it('notices when a real route loses its route-level requirePermission', () => {
        const scim = path.join(API_ROOT, 't/[tenantSlug]/admin/scim/route.ts');
        const original = readSource(scim);
        expect(analyzer.classify(scim).every((v) => v.tier === 'ROUTE_PERMISSION')).toBe(
            true,
        );

        const mutated = original.replace(/requirePermission/g, 'passthroughWrapper');
        expect(mutated).not.toEqual(original);
        expect(
            analyzer
                .classifyWithSource(scim, mutated)
                .every((v) => v.tier === 'ROUTE_PERMISSION'),
        ).toBe(false);
    });

    it('pins the context roots the identity matcher trusts', () => {
        // Widening this set widens what counts as an authorization decision,
        // which is the fail-OPEN direction. It should be a deliberate diff
        // with a measurement behind it, not a drive-by addition.
        expect([...CONTEXT_ROOTS].sort()).toEqual([
            'ctx',
            'orgCtx',
            'requestContext',
            'serverCtx',
            'tenantCtx',
        ]);
    });
});
