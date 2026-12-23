# 2026-12-22 — Sign-in on the audit host (Infleqt Audit 5a, part 1)

**Commit:** see the pull request for #6246 (part 1 of 3).

## Design

Infleqt Audit is served on `audit.infleqt.io` beside `app.inflect.bg`, by the
same app. Password sign-in and the SSO hand-off already worked on any host: the
browser posts to its own host, the session cookie is set on that host, and the
page navigates itself. Two flows did not, because they leave and come back:

- **Google and Microsoft.** NextAuth v4's origin is `NEXTAUTH_URL` whenever it
  is set (`detectOrigin`), so the provider's callback was always
  `app.inflect.bg/api/auth/callback/<id>`. A sign-in started on the audit host
  came back to a host holding none of its state and PKCE cookies.
- **A workspace's SSO.** The start routes seal the flow into a cookie on the
  browser's host, and the callback address came from `APP_URL`.

Both now take their origin from one rule, `signInOrigin`: the request's host
(`X-Forwarded-Host`, then `Host`) when it is exactly one of
`AUDIT_EDITION_HOSTS`, the configured origin otherwise.

For NextAuth there is no option to set the origin, so the catch-all route calls
`handleNextAuthRequest`. It reads the body, cookies and headers first, then
calls next-auth's public handler in its Pages Router form, `NextAuth(req, res,
options)`, with a request and a collecting response shaped from the App Router
request. `NEXTAUTH_URL` reads as the chosen origin for the length of that call.
That form calls `AuthHandler` with no await first, and `AuthHandler` computes its
origin before its own first await (`toInternalRequest` has no await for a plain
request object). So the variable is set and restored with no other request's
code able to run between.

## Files

| File | Role |
| --- | --- |
| `src/lib/auth/sign-in-origin.ts` | `signInOrigin` (the rule) and `signInBaseUrl` (the SSO routes' base) |
| `src/lib/auth/next-auth-host-route.ts` | next-auth's Pages Router handler, called with the per-request origin |
| `src/app/api/auth/[...nextauth]/route.ts` | Calls it, keeping the POST rate limit |
| `src/app/api/auth/sso/{oidc,saml}/{start,callback}/route.ts` | Callback, issuer and error redirects from `signInBaseUrl` |
| `tests/unit/next-auth-host-route.test.ts` | The real handler for both hosts, interleaved, and a whole OAuth sign-in; next-auth pinned |
| `tests/guardrails/auth-stack-pinning.test.ts` | The v4 route-shape assertion follows the handler |

## Decisions

- **The list, exactly.** A host header is caller-chosen on any request that
  reaches the app directly, and the origin becomes a redirect and an identity
  provider's callback, so nothing but a listed audit host is ever used.
  `app.inflect.bg` and every other host keep the configured origin, so
  Inflect Compliance behaves exactly as before.
- **The Pages Router form of the public handler.** next-auth's export map
  publishes neither its core handler nor its Next helpers, and importing them
  by a `node_modules` path breaks in a worktree (the first push did, and the
  dependency-paths ratchet refused it). The App Router form,
  `NextAuth(authOptions)`, awaits the body and `params` before it reads the
  origin, so a swap around it would race. The Pages Router form is the same
  `AuthHandler` behind the same export, reached with no await first. The
  version is pinned in package.json and asserted by the test, which also fails
  if the origin read ever moves after an await.
- **A session per host.** Cookies carry no `domain`, so a person signed in on
  one host is not signed in on the other. Sharing one would need a parent
  domain the two hosts do not have.
- **SSO follows the browser's host, not the workspace's edition.** The flow
  cookie is on the host the browser started on, so the callback must be that
  host. The SSO settings page already shows the callback for the host it is
  opened on.
- **What the owner does.** Add `https://audit.infleqt.io/api/auth/callback/google`
  and `…/microsoft-entra-id` to the Google and Microsoft app registrations; a firm that
  uses its own SSO registers the audit host's callback with its identity
  provider.
