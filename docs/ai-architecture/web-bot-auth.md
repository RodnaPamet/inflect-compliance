inflect · ai architecture · web bot auth · roadmap v1 · 2026-10-30

# Web Bot Auth — signed requests from Inflect's crawlers, verified agents at its door, Layer 1

> **Status: living design** — the integration roadmap for Cloudflare's Web Bot
> Auth (HTTP Message Signatures for automated traffic). It is an **addition to
> the v6 target**, requested by the owner on 2026-10-30: the blueprint names no
> such box. The **Current state** section is true today (main 3.340.0,
> `c08922f3c`). The **Roadmap** section is the plan. This is a child of
> [`docs/ai-architecture-roadmap.md`](../ai-architecture-roadmap.md): read that
> first for the target map, the global rules **G1–G13**, and the sequencing.
> If the code contradicts a fact here, the code wins and the pull request that
> finds it corrects this document.

## Where it sits in the master roadmap

| | |
| --- | --- |
| Layer · box | 1 — Security, guards & alignment · an added box, "Web Bot Auth" (agent identity at the HTTP boundary) |
| Wave | 1 for Phases 0–2 (no dependency, zero GPU, and it fixes a live blind spot in vendor monitoring); 3 for Phase 3 |
| Depends on | nothing for Phases 0–2; Phase 3 waits on Phase 1's verifier pieces |
| Unblocks | vendor monitoring that can tell "refused" from "unreachable"; registration as a verified bot; a signed-agent label on the public trust center; [`mastercard-agent-pay.md`](./mastercard-agent-pay.md) Phase 2, whose Know Your Agent check validates a customer agent's key directory with Phase 3's verifier |
| Owner decisions | **D-L1-5** (the signing identity is the deployment, never a tenant), **D-L1-6** (outbound conduct: honest User-Agent, bot page, robots.txt, Cloudflare registration), **D-L1-7** (inbound verification: label only, never authorization) — all three decided by the owner on 2026-11-11, defaults adopted |
| Complete at | Phase 3 |

## At a glance

Purple hexagon: the Phase 0 decision. Blue: a phase not yet on `main`; it turns green (`done`) in the pull request that meets its "done when". Purple box: an act by the operator, outside the code. Pink: the evaluation record. Dashed: another roadmap this one feeds.

```mermaid
flowchart LR
  P0{{"Phase 0 · read and decide<br/>D-L1-5, D-L1-6, D-L1-7<br/>monitor on safeFetch: landed<br/>refused vs unreachable"}}:::gate
  P1["Phase 1 · key and directory<br/>one deployment Ed25519 key<br/>signed JWKS at .well-known<br/>Cloudflare's validator, weekly"]:::done
  P2["Phase 2 · sign the monitor<br/>one bot seam, honest UA<br/>bot page, robots.txt: landed<br/>registration and measurement open"]:::todo
  REG["Operator registers<br/>Cloudflare Verified Bots<br/>method: Request Signature"]:::gate
  P3["Phase 3 · verify at the door<br/>trust center labels signed agents<br/>never authorization"]:::done
  REC["Conformance record<br/>reference verifier + vectors"]:::eval
  IAM["agentic IAM<br/>a web tool signs here"]:::ext
  AP["mastercard-agent-pay P2<br/>agent key directories"]:::ext
  P0 --> P1 --> P2 --> REG
  P1 --> P3
  REC -.->|gates| P2
  P2 -.->|rule for| IAM
  P3 -.->|verifier for| AP

  classDef done fill:#d1fae5,stroke:#047857,color:#064e3b
  classDef todo fill:#dbeafe,stroke:#1d4ed8,color:#1e3a8a
  classDef gate fill:#ede9fe,stroke:#6d28d9,color:#3b0764
  classDef ext fill:#ffffff,stroke:#64748b,color:#334155,stroke-dasharray:3 3
  classDef eval fill:#fce7f3,stroke:#be185d,color:#831843
  classDef declined fill:#f3f4f6,stroke:#6b7280,color:#374151,stroke-dasharray:4 3
```

## Current state (true today)

### The protocol, as read on 2026-10-30

Read from public sources through search; the two primary pages (the IETF
datatracker and Cloudflare's developer docs) were outside this session's
network allowlist, so **Phase 0.1 re-reads both before any code is written**.

- **What it is.** A bot or agent signs each HTTP request with an Ed25519 key
  under HTTP Message Signatures (RFC 9421) and publishes its public keys, so a
  site can tell who operates the client instead of guessing from IP ranges
  and User-Agent strings. Three request headers carry it: `Signature-Input`
  (the covered components and the parameters `created`, `expires`, `keyid`
  and `tag="web-bot-auth"`), `Signature`, and `Signature-Agent`, which points
  at the operator's key directory. `keyid` is the key's JWK SHA-256
  thumbprint (RFC 7638).
- **The key directory.** A JSON Web Key Set at
  `/.well-known/http-message-signatures-directory`, served as
  `application/http-message-signatures-directory+json`. Cloudflare requires
  the directory response itself to be signed, one signature per key, and
  accepts Ed25519 only.
- **Standardisation.** The IETF `webbotauth` working group's active document
  is `draft-ietf-webbotauth-httpsig-protocol` (revision -00, dated around
  2026-09-01), which absorbed the separate directory draft. It is an
  Internet-Draft, not an RFC, and its details are still moving.
- **One open conflict, to settle in 0.1.** Later drafts make
  `Signature-Agent` a Dictionary structured field (`agent1="https://…"`);
  a secondary source reports that Cloudflare's verifier, as documented on
  2026-07-01, still expected the earlier bare string. Which form to send is
  a Phase 0.1 finding, not a guess.
- **Cloudflare's programme.** Operators register a bot in the dashboard with
  verification method "Request Signature" and the directory URL; Cloudflare
  ships an `http-signature-directory` CLI that validates a directory. Since
  2026-07-01 "signed agents" are part of the Verified Bots programme,
  distinguished by a metadata field rather than a separate category.
- **Reference implementation.** Cloudflare's `web-bot-auth` on npm
  (Apache-2.0), depending on `http-message-sig`, `jsonwebkey-thumbprint` and
  `structured-headers`. An exactly pinned devDependency here (0.3.0), used
  only as the oracle of the conformance tests, in both directions. No
  application code loads it.

### What Inflect sends to third-party websites today

- **One unattended crawler: the vendor-monitoring sweep** (`vendor-monitoring`,
  daily 02:00 UTC). Two of its providers fetch over the public web:
  - **The TLS / security-header grade** (`HeaderGradeTlsProvider`,
    `services/vendor-monitoring/tls-provider.ts`, provider `header-grade`)
    GETs `https://<vendor domain>` with User-Agent
    `InflectCompliance-VendorMonitor/1.0` and grades the response headers.
  - **The breach catalogue** (`HibpDomainBreachProvider`, provider
    `hibp-domain`) queries a fixed HIBP endpoint with the same User-Agent.
  Both default to `stub` (`VENDOR_MONITOR_TLS_PROVIDER`,
  `VENDOR_MONITOR_BREACH_PROVIDER`); whether production sets the real
  providers is not visible from the repository.
- **The TLS grade fetches through `safeFetch`; the breach check does not
  need to** (2026-10-31, closing sub-phase 0.5). The vendor domain is entered
  by a tenant, so `HeaderGradeTlsProvider` requests it only through
  `safeFetch`: the domain must be a bare host name, its address must be
  public and is pinned, and a redirect is followed only by calling
  `safeFetch` again on its target (https, public, at most five hops, 20
  seconds for the whole grade). `tls-provider.ts` is in the `SINKS` of
  `tests/guards/ssrf-egress-coverage.test.ts`. The breach check queries a
  fixed HIBP host named in code, with the domain URL-encoded into the query,
  so it stays on `fetchWithRetry` (G6 admits code-constant hosts).
- **A refusal is recorded, never read as no change** (2026-11-11, sub-phase
  0.4). The TLS provider returns an outcome on every signal (`TlsSignal.outcome`,
  `TLS_FETCH_OUTCOMES`): `GRADED`; `REFUSED` for any 4xx (a 403, a 429 that
  outlasted the one retry) or a recognised challenge, read from headers only
  (`cf-mitigated: challenge`, `x-amzn-waf-action: challenge|captcha`), on
  whatever status it rides, including a 2xx, which is never graded;
  `UNREACHABLE` for a network failure, a timeout, a name that does not
  resolve, a 5xx that outlasted the retry, or a redirect chain that reached no
  page; `BLOCKED` for a value that is not a bare host name, or a start URL or
  redirect target the SSRF guard refused. The sweep still leaves `tlsGrade`
  and `tlsCheckedAt` on a fetch that did not grade, and now writes
  `VendorMonitor.tlsFetchOutcome` and `tlsFetchOutcomeAt` on every fetch
  (a CHECK pins the four values and pairs the two columns), with
  `tlsRefusalReason` when the site's `robots.txt` was the reason, emits
  `vendor_monitor.tls_fetch{provider,outcome}`, and the vendor page marks
  the grade **Stale** with the reason whenever the last outcome is not
  `GRADED` (`isTlsGradeStale`, decided on the server). No response body is
  read or stored.
- **There is no second crawler.** `SimpleMetadataProvider`
  (`services/vendor-enrichment.ts`) fetched homepages with a browser-like
  User-Agent and a bare `fetch`, and nothing selected it. It was deleted on
  2026-10-31 (sub-phase 0.6, at its default) rather than kept as an SSRF sink
  waiting for a caller; `getEnrichmentProvider()` returns the test provider
  and takes no name.
- **Everything else outbound is credentialed or already signed**, and out of
  scope: automation webhooks and the audit stream (HMAC
  `X-Inflect-Signature`), MCP connections (`wire-transport.ts`, per-connection
  credentials), A2A (per-tenant Ed25519 receipts to pinned peers), the OIDC
  client. **No agent engine has a web-fetch tool**: the Tool Runner's client
  sends Messages calls only, and Flue's tools are the funnel's.

### Ed25519 is already handled in-house

`src/lib/agentic/a2a/signing-key.ts` builds an Ed25519 key from a 32-byte
seed with `node:crypto` and derives its SPKI fingerprint; `TenantA2aSigningKey`
holds one key per tenant, encrypted under the tenant's DEK, and rotation
retires the old key while keeping its public half. Its rule is "no deployment
key", because an A2A receipt exists to name the tenant. This roadmap needs the
opposite rule, for the opposite reason (D-L1-5).

### What reaches Inflect's own door

- **The anonymous public surfaces** are the trust center page `/trust/<slug>`
  (edge rate limit `trust` per IP through `checkApiReadRateLimit`,
  applied before the public allow), the anonymous `/api/trust/…` endpoints,
  and `/robots.txt`.
- **A signed request to the trust center is labelled, and nothing else
  happens** (2026-12-21, Phase 3). `src/lib/web-bot-auth/verify.ts` judges
  the three headers; `directory-reader.ts` reads the operator's key directory
  through `safeFetch`, cached and capped. A verified visit adds one to
  `TrustCenterAgentVisitDay` (tenant, UTC day, operator origin, count), which
  the trust-center admin page shows. Every other outcome is a metric,
  `web_bot_auth.inbound{surface,outcome,reason}`. The work that needs a
  network runs after the answer has been sent. No other public surface reads a
  signature.
- **`/api/mcp` and `/api/a2a` authenticate with credentials** (`iflk_`,
  `iflp_`); a signature would add identity, never authority, there.
- **`/.well-known/http-message-signatures-directory` serves the deployment's
  own public keys** when `WEB_BOT_AUTH_SIGNING_KEY` is set, and answers 404
  when it is not (Phase 1). It is the one `/.well-known/` path of this
  protocol on the public allowlist in `src/lib/auth/guard.ts`.
- **Cloudflare is not in front of the app.** The repository mentions it only
  as an S3-compatible option (R2) and as one fallback header
  (`cf-connecting-ip`) in session tracking.

## Fit, and what is deliberately not adopted

**Adopted.** Web Bot Auth in both directions, in this order:

1. **Outbound: sign the product's own crawlers.** One deployment key, a
   signed directory on the operator's origin, and one fetch seam that every
   unattended request to a third-party website goes through. The vendor
   monitor is the first and only caller today.
2. **Inbound: label signed agents on the public surfaces.** Verify a signed
   request to the trust center and record which operator sent it. Nothing
   else changes.

**The identity is the deployment, never a tenant (D-L1-5).** A monitored
vendor must not learn which customer monitors it. A key per tenant would turn
every signed request into a disclosure of a customer relationship, readable
by the vendor and by its CDN. So the signature names Inflect's crawler and
nothing else: no tenant id, slug or name in the signature base, the headers,
the User-Agent or the directory. A test asserts it. The A2A rule "no
deployment key" stays right where it is, because an A2A receipt exists to
name the tenant. The two rules point in opposite directions on purpose, and
neither is to be "harmonised" into the other.

**Signing earns identifiability, not access.** A vendor's WAF may still
refuse a verified bot. The gain is that the site can choose, Cloudflare and
other verifiers can classify the monitor, and Phase 0's outcome taxonomy
makes a refusal visible either way.

**Not adopted, with the reason.**

- *Signing model calls.* Agent runs call a model vendor's API under an API
  key. Web Bot Auth identifies a client to a website, not to an API that
  already authenticates it.
- *Signing MCP, A2A, webhooks or the SIEM stream.* Each is credentialed or
  already signed to a party that pinned us. A second signature adds nothing.
- *A verified signature as authorization.* It proves who operates a client,
  not that the client may read anything. Gated trust-center documents keep
  their access-request token; no tenant setting turns a signature into a
  grant.
- *Crawling through Cloudflare's infrastructure* (Browser Rendering, a signing
  proxy). It would put a sub-processor between Inflect and the vendors and
  hand it the monitored-domain list. Inflect signs its own requests.
- *A browser-like User-Agent.* The unused enrichment provider's string is the
  pattern Web Bot Auth exists to replace; Phase 2 does not copy it, and
  Phase 0 decides whether that provider is deleted or moved onto the seam.
- *Agents that browse, now.* No engine has a web tool. If one ever gets one,
  it fetches through the Phase 2 seam and signs as the deployment; the
  [agentic IAM roadmap](../agentic-iam-roadmap.md) owns whether that is
  allowed at all.

## Roadmap (future direction)

### Phase 0 — Read the standard, decide, and make refusals visible

**Sub-phases.**
- [x] 0.1 Read the primary texts (2026-11-11,
      [`2026-11-11-web-bot-auth-decisions.md`](../implementation-notes/2026-11-11-web-bot-auth-decisions.md)):
      `draft-ietf-webbotauth-httpsig-protocol-01` (submitted 2026-10-29) and
      its editor's copy of 2026-11-10, read from the working group's source
      repository; Cloudflare's Web Bot Auth and Verified Bots documentation,
      read from its source repository; Cloudflare's directory validator
      `http-signature-directory` 0.8.0. The IETF and Cloudflare sites
      themselves were refused by the session's network, and the note lists
      exactly what was not read. **The conflict is real**: the draft says a
      signer MUST send the Dictionary form, and Cloudflare's verifier fails
      it (and the `key` parameter covering a member needs). Inflect sends the
      legacy String form carrying the full well-known directory URL, the one
      value correct under every text read, with the switch to the Dictionary
      form held as one named choice. Covered components `("@method"
      "@authority" "@path" "signature-agent")`, falling back to the draft's
      minimum `("@authority" "signature-agent")` only on a measured refusal;
      `created`, `expires = created + 60` s, `keyid`, `alg="ed25519"`, a
      64-byte random `nonce` (required by neither verifier, sent anyway),
      `tag="web-bot-auth"`. `keyid` is the base64url RFC 7638 thumbprint over
      `{"crv","kty","x"}`. The directory is served as
      `application/http-message-signatures-directory+json`, 200 only and never
      a redirect, with one response signature per key over
      `("@authority";req "content-digest")`, made only for the operator's own
      authority. The draft's four Ed25519 vectors (thumbprint, both request
      forms, the signed directory) reproduce byte for byte on `node:crypto`.
- [x] 0.2 D-L1-5, D-L1-6 and D-L1-7 adopted by the owner on 2026-11-11 at
      their defaults, and only those: one Ed25519 key per deployment, never
      per tenant; named User-Agent, public bot page, robots.txt honoured,
      Cloudflare registration by the operator after Phase 2; inbound a label
      only, with an open directory fetch, cached and capped. The note lists
      what the draft and Cloudflare's policy add (crawl directives, lookup on
      the URL-and-key pair, three distinct outcomes, a failed fetch never
      evicting a cached directory) as proposals for the owner, not as part of
      what was adopted. The master decision table's rows are the coordinator's
      edit and are not made here.
- [x] 0.3 Library decision, by risk review (G5), 2026-11-11: **sign in-house
      on `node:crypto`**; `web-bot-auth@0.2.0` (Apache-2.0, 0.x, one npm
      maintainer, "not audited") is an exactly pinned devDependency used only
      as the conformance oracle, and Cloudflare's Rust validator runs in CI
      as a tool, not an app dependency. The inbound parser was left to Phase 3
      with an exact-pinned `structured-headers` as the default; Phase 3 wrote
      its own instead (3.1 says why). The oracle is pinned at 0.3.0 today.
- [x] 0.4 Make the monitor's refusals visible **before** signing anything
      (2026-11-11; see "What Inflect sends to third-party websites today" and
      `docs/implementation-notes/2026-11-11-vendor-monitor-tls-fetch-outcome.md`).
      The TLS provider returns an outcome: `GRADED`, `REFUSED` (403, a 429
      that outlasted the retries, or a recognised challenge response),
      `UNREACHABLE` (network failure, timeout, 5xx) or `BLOCKED` (the domain
      is not a bare host name, or it or a redirect target is an address the
      SSRF guard refuses: the vendor record needs correcting, not the
      vendor's site). The sweep records the
      last outcome and its time on the monitor, emits
      `vendor_monitor.tls_fetch{outcome}`, and the vendor page shows a stale
      grade as stale. `REFUSED` before signing is the baseline Phase 2 is
      measured against.
- [x] 0.5 Close the G6 gap (2026-10-31): the TLS grade moved onto
      `safeFetch` (bare host names only, private-address and rebinding
      checks, a deadline, redirects followed one re-checked hop at a time,
      the body never read), and `tls-provider.ts` joined the SSRF guard's
      `SINKS`. The breach check stays on `fetchWithRetry`: its host is the
      fixed HIBP endpoint, not tenant-entered. The vendor domain is
      tenant-entered; until then nothing stopped it from naming a host inside
      the deployment's network.
- [x] 0.6 The unreachable `SimpleMetadataProvider` was deleted (2026-10-31,
      the default): nothing selected it, its User-Agent impersonated a
      browser, and it fetched the tenant-entered domain with a bare `fetch`.

**Prompt.**
```text
Context (main, sub-phases 0.5 and 0.6 landed 2026-10-31): the vendor-monitoring sweep
(daily 02:00 UTC) is the product's only unattended crawler of third-party websites.
HeaderGradeTlsProvider GETs https://<tenant-entered vendor domain> through safeFetch, one
re-checked hop per redirect, retrying a 429/5xx/network failure once; every non-2xx
outcome becomes grade null. HibpDomainBreachProvider queries a fixed HIBP endpoint through
fetchWithRetry. Both send User-Agent InflectCompliance-VendorMonitor/1.0.
vendor-monitoring.ts treats null as "nothing observed", so a refused fetch leaves the old
grade and tlsCheckedAt with no event.

Task: Phase 0 of docs/ai-architecture/web-bot-auth.md. (1) Read the current
draft-ietf-webbotauth-httpsig-protocol and Cloudflare's Web Bot Auth verifier docs;
write docs/implementation-notes/2026-MM-DD-web-bot-auth-decisions.md recording the wire
format (Signature-Agent form, covered components, window, nonce, directory media type
and response signing, keyid derivation), D-L1-5/6/7 as initialled, and the library
decision from a G5 risk review. (2) TLS provider outcome taxonomy GRADED | REFUSED |
UNREACHABLE | BLOCKED; persist the last outcome and its time on the monitor (migration);
metric vendor_monitor.tls_fetch{outcome}; the vendor page marks a stale grade stale; an
address the SSRF guard refused is BLOCKED, never UNREACHABLE. (3) Tests: a 403
and a challenge response record REFUSED, not null; a network error records UNREACHABLE;
a refused fetch leaves the grade and marks it stale.

Constraints: nothing is signed in this phase; no new outbound host; the outcome
column carries no response body.

Done when: the outcome metric exists in production and the decisions are initialled.
```

**Hardening.** G6 (the SSRF gap closes before anything new is sent), G10
(the decisions live in a dated note, and the tests name the invariant
"a refusal is recorded, never read as no change"), G11 (the refused share
before signing is the baseline; a change without one is an anecdote).

### Phase 1 — The deployment key and the signed directory

**Sub-phases.** The first slice landed on 2026-11-11
(`docs/implementation-notes/2026-11-11-web-bot-auth-key-directory.md`); what
it left open is named on each line.
- [x] 1.1 `WEB_BOT_AUTH_SIGNING_KEY` (a 32-byte Ed25519 seed) and
      `WEB_BOT_AUTH_PREVIOUS_SIGNING_KEY` (rotation grace) in `src/env.ts`,
      both optional. Absent means no key is constructed and the directory
      route answers 404 (G9). The env schema refuses a malformed seed, a seed
      equal to either `DATA_ENCRYPTION_KEY` (judged on the decoded bytes, so
      a second spelling is the same key), a previous key equal to the current
      one, and in production a published test seed. The route's loader asks
      the same again and fails closed, because tests and
      `SKIP_ENV_VALIDATION` builds skip the schema.
- [x] 1.2 `src/lib/web-bot-auth/`, pure: `seed.ts` (strict decoding and the
      refusals), `key.ts` (seed to key, public JWK, RFC 7638 thumbprint as
      `keyid`), `message-signature.ts` (the RFC 9421 signature base,
      `@signature-params` and Ed25519 members, which both the directory and
      the request signer use), `directory.ts` (the JWKS document, current key
      plus previous key during the grace), and `sign.ts`. *(Ticked 2026-12-21:
      `signRequest` waited for 0.1's wire format and landed with its first
      caller in Phase 2 on 2026-11-12, held by the request half of the
      conformance record. Only this box had not been ticked.)*
- [x] 1.3 `GET /.well-known/http-message-signatures-directory`
      (`src/app/.well-known/…/route.ts`): the media type
      `application/http-message-signatures-directory+json`, the response
      signed once per published key over `("@authority";req "content-digest")`
      with `tag="http-message-signatures-directory"`, a `Content-Digest`
      header (RFC 9530, SHA-256 of the body as sent), the authority taken from
      `APP_URL` and never from the request's `Host`, `Cache-Control:
      public, max-age=300, no-transform` inside a one-hour signature (a proxy
      that re-encoded the body would break the digest), the exact path added
      to `PUBLIC_PATH_EXACT`. GET only. The per-IP read budget
      (`API_READ_LIMIT`) is charged in the handler rather than at the edge,
      so `src/middleware.ts` did not change. *(`content-digest` was added on
      2026-12-21: until then the proof covered the authority alone and
      Cloudflare's validator refused it.)*
- [x] 1.4 Conformance as a record (G11): the vector set
      `evals/web-bot-auth/vectors.json`: RFC 8037 A.3's thumbprint, RFC
      8032 TEST 1, and RFC 9421 B.2.6's signature base and signature,
      reproduced byte for byte, plus regression vectors of the served
      directory judged by an independent verifier
      (`tests/helpers/web-bot-auth-verifier.ts`); and, since 2026-12-21,
      Cloudflare's own validator, `http-signature-directory` 0.9.0, run
      against the bytes this code serves:
      `evals/web-bot-auth/records/2026-12-21-directory-validator.json`. It
      accepts the directory with one key and with two during a rotation, and
      refuses the response as it was before `content-digest` was covered and
      one signed for another authority. A unit test recomputes the accepted
      bytes, so a change to what is served fails until the validator is run
      again. Since 2026-12-22 the validator is also a standing check,
      `.github/workflows/web-bot-auth-directory.yml`, weekly and by hand: it
      judges the directory this code serves
      (`scripts/web-bot-auth/validate-directory.ts`, which also writes the
      record), judges the one production serves, and fails when Cloudflare has
      published a newer validator than the pinned one. It is not a pull
      request check, because the unit test already stops a change there.
- [x] 1.5 The tenant-free assertion, for the directory: requests carrying
      different tenants' cookies, slugs, hosts and forwarded hosts get a
      byte-identical body, `Signature-Input` and `Signature`. The route
      takes no context, so nothing a request carries can reach it. The same
      assertion over request headers and the signature base belongs with
      `signRequest`.

**Prompt.**
```text
Context (main 3.340.0 + Phase 0): the wire format and library decision are recorded in
the Phase 0 note; Ed25519 keys are built from seeds with node:crypto in
src/lib/agentic/a2a/signing-key.ts; env vars are declared in src/env.ts; public paths
are listed in src/lib/auth/guard.ts and rate-limited at the edge in src/middleware.ts.

Task: Phase 1. (1) WEB_BOT_AUTH_SIGNING_KEY and WEB_BOT_AUTH_PREVIOUS_SIGNING_KEY in
src/env.ts, optional; production startup refuses a malformed seed or one equal to
DATA_ENCRYPTION_KEY. (2) src/lib/web-bot-auth/{key,sign,directory}.ts as pure modules
per the note's wire format; keyid is the RFC 7638 JWK thumbprint. (3)
src/app/.well-known/http-message-signatures-directory/route.ts: GET, the note's media
type, the response signed once per published key, short Cache-Control, 404 when no key
is configured; add the exact path to PUBLIC_PATH_EXACT and an edge rate limit. (4)
evals/web-bot-auth/: conformance cases (reference verifier accepts our requests and
directory; the draft's examples reproduce exactly; the directory validator passes) and
a committed record. (5) Tests: absent key builds no signer and serves 404; headers and
directory are byte-identical across tenant contexts; a request signed with the previous
key verifies only inside the grace.

Constraints: no caller signs anything yet (Phase 2 does); no tenant-derived value
reaches the signer; the seed is never logged.

Done when: the record is committed and the directory validates in CI.
```

**Hardening.** G9 (absent config constructs nothing, and serves nothing), G5
(the seed is a credential: env-held like the master KEK, never in the
database, never logged), G11 (conformance is a record, not a passing unit
test against our own parser), D-L1-5 (the tenant-free test).

### Phase 2 — Sign the vendor monitor, and say who it is

**Sub-phases.** The first slice landed on 2026-11-12
(`docs/implementation-notes/2026-11-12-web-bot-auth-sign-monitor.md`); what
it left open is named on each line.
- [x] 2.1 One seam, `botFetch(url, init)` (`src/lib/web-bot-auth/bot-fetch.ts`):
      `safeFetch`, then `signRequest` (`sign.ts`, closing 1.2's open item:
      `@method`, `@authority`, `@path`, `signature-agent` in the legacy String
      form naming the directory URL, `expires = created + 60`, a fresh 64-byte
      nonce, `tag="web-bot-auth"`, GET and HEAD only, every hop and retry
      signed on its own), then the User-Agent
      `InflectCompliance-VendorMonitor/1.1 (+<APP_URL>/bots/vendor-monitor)`.
      No key, or a refused one, sends unsigned as before; the previous key
      never signs. The TLS grade's requests all go through it, and
      `tests/guards/ssrf-egress-coverage.test.ts` holds that its file calls no
      other fetch. `local/web-bot-auth-single-seam` refuses a load of
      `sign.ts`, or a literal carrying the bot's token, anywhere under `src/`
      but the seam. **Open:** the breach provider sends the bot's User-Agent
      (imported from the seam) but stays unsigned on `fetchWithRetry` to the
      fixed HIBP host.
- [x] 2.2 The public page `/bots/vendor-monitor` (exact path in
      `PUBLIC_PATH_EXACT`, en and bg): what the monitor fetches (robots.txt,
      one homepage GET, the HIBP query), its schedule (the daily sweep, plus
      on-demand checks, once per monitoring organisation), the User-Agent, the key
      directory and current `keyid` when the deployment signs, and the
      robots.txt opt-out. Every fact is read from the seam. It names no
      tenant and reads no row. **Open:** a contact address of the operator's
      own; the page points to the site's published contact details.
- [x] 2.3 `robots.txt` per D-L1-6, RFC 9309 (`robots.ts`): read through the
      seam before the homepage, once per origin per grade (a redirect to
      another origin reads that origin's too), and every URL requested — each
      redirect hop, same-origin ones included — is judged by its own path; groups by the product token,
      falling back to `*`; longest match wins, allow wins a tie; 500 KiB read.
      A disallow is `REFUSED` with `refusalReason: 'ROBOTS'` and no homepage
      request; a 4xx restricts nothing; a 5xx or network failure requests
      nothing (complete disallow) and is `UNREACHABLE`. The reason reaches
      `vendor_monitor.tls_fetch{reason,signed}` and the sweep's audit row.
      A `crawl-delay` is honoured since 2026-12-21 (D-L1-13, adopted by the
      owner on 2026-11-12, which Cloudflare's conduct policy asks for): every
      request to the origin waits its turn, a retry, a same-origin redirect
      and the next organisation's check in the same process included; one
      grade waits at most 30 seconds in all, and a site that asks for more is
      `REFUSED` with reason `ROBOTS`. The vendor page says the site opted
      out since 2026-12-29: the reason is stored beside the outcome
      (`VendorMonitor.tlsRefusalReason`) and cleared by the next fetch that
      states none.
- [ ] 2.4 Operator act: register the directory with Cloudflare Verified Bots
      and with any other verifier that asks. **The code no longer blocks it**
      (2026-12-21): the directory's proof covers `content-digest`, and
      Cloudflare's validator accepts it (1.4). **What the operator does**, in
      full in `docs/vendor-monitoring.md`, "Registering with Cloudflare
      Verified Bots":
      1. Once the release that carries `content-digest` is live, check that
         `<APP_URL>/.well-known/http-message-signatures-directory` answers 200
         with a `Content-Digest` header, and that
         `VENDOR_MONITOR_TLS_PROVIDER` is `header-grade` (with the default,
         `stub`, the monitor sends nothing to recognise).
      2. In the Cloudflare dashboard, open **Manage Account → Configurations →
         Bot Submission Form**, choose the verification method **Request
         Signature** (a newer copy of the documentation calls it **Web Bot
         Auth**), give that directory URL, the User-Agent
         `InflectCompliance-VendorMonitor`, the kind **Direct** and the
         behaviour **Monitoring & Operations**, and submit.
      3. Write the submission date under 2.5: its 14 days start there.
- [ ] 2.5 Measure: the `REFUSED` share (`reason="NONE"`) for 14 days after
      registration against Phase 0's baseline, recorded here, whatever the
      result.
- [x] The request half of the conformance record (G11, gates signed
      crawling): `evals/web-bot-auth/records/2026-11-12-request-signing.json`,
      recomputed by `tests/unit/web-bot-auth/request-signing-conformance.test.ts`.
      The pinned devDependency `web-bot-auth` (0.3.0) verifies our request and
      refuses it at another path, authority or method, with another
      `Signature-Agent`, after its window and under another key.

**Prompt.**
```text
Context (main 3.340.0 + Phases 0-1): the vendor monitor records GRADED/REFUSED/
UNREACHABLE and fetches through safeFetch; src/lib/web-bot-auth/ signs requests with
the deployment key and serves a signed directory; custom ESLint rules live in
eslint-rules/ (CommonJS, RuleTester beside each).

Task: Phase 2. (1) src/lib/web-bot-auth/bot-fetch.ts: botFetch(url, init) = safeFetch +
signRequest + the D-L1-6 User-Agent; the TLS and breach providers call it. (2)
eslint-rules/web-bot-auth-single-seam.js: refuse signRequest or a bot User-Agent literal
outside bot-fetch.ts, with a RuleTester test. (3) A public bot page on the operator's
origin (purpose, schedule, directory URL, contact, opt-out), added to the public path
allowlist. (4) robots.txt honoured per domain per sweep through botFetch; a disallowed
site records REFUSED with reason ROBOTS. (5) A runbook section in
docs/vendor-monitoring.md for registering with Cloudflare Verified Bots. (6) Tests: every
monitor request carries a signature the reference verifier accepts; robots disallow
yields REFUSED/ROBOTS and no homepage request; no tenant value appears in any header.

Constraints: one identity for the deployment; the bot page names no customer; the
registration is the operator's act.

Done when: the monitor's production requests are signed, the directory is registered,
and the 14-day REFUSED share is recorded beside the baseline.
```

**Hardening.** G6 (the seam is `safeFetch` underneath, so signing never
becomes a way around the SSRF checks), G10 (single seam held by an ESLint
rule, not a regex), D-L1-6 (honest User-Agent, a page, robots.txt — the
conduct a verifier's programme asks for), G9 (no key, no signature; the
monitor still works unsigned).

### Phase 3 — Verify signed agents at the public door

**Sub-phases.** Built on 2026-12-21
(`docs/implementation-notes/2026-12-21-web-bot-auth-inbound-verification.md`).
- [x] 3.1 `src/lib/web-bot-auth/verify.ts`, in the Node runtime, for
      `/trust/<slug>` and the two anonymous `/api/trust/…` endpoints.
      `prepareSignedRequest` runs every check that needs no key and does no
      I/O: size caps, a strict structured-field parse, `tag="web-bot-auth"`,
      the window, the covered components (the authority is mandatory, and is
      `APP_URL`'s, never the request's `Host`), the algorithm. An unsigned or
      malformed request costs no network call. `settleSignedRequest` then
      reads the key and checks the signature. Four outcomes, kept apart:
      `unsigned`; `invalid` (the signature is wrong); `unverified` (nobody
      can say); `verified`, the only one that is labelled. Both forms of
      `Signature-Agent` are read, the legacy String and the draft's
      Dictionary, each proved against the reference library. The parser is
      in-house (`structured-fields.ts`) rather than `structured-headers`: it
      needs four shapes of the grammar and no runtime dependency, and 400,000
      mutated headers found none it accepts that the library refuses.
- [x] 3.2 `src/lib/web-bot-auth/directory-reader.ts`: the directory named by
      `Signature-Agent` is a URL the requester chose, so it is an https origin
      on a public DNS name, only the well-known path there is read, and only
      through `safeFetch` with `publicOnly` (a deployment's own private-network
      allowlist does not apply to a stranger's URL), no redirect followed, 5
      seconds, 64,000 bytes, 100 keys. Cached by URL for an hour, a failure
      for five minutes; at most 200 directories and 500 failures held, one
      fetch at a time with four waiting, 30 a minute for the process, and
      concurrent reads of one directory share one fetch. A failed refresh
      never evicts a cached directory (D-L1-14). An open fetch under those
      bounds, not an allowlist (D-L1-7). `fetchKeyDirectory` and
      `parseKeyDirectory` are exported for
      [`mastercard-agent-pay.md`](./mastercard-agent-pay.md) 2.4.
- [x] 3.3 The result is a label and nothing else, recorded as a count by
      operator origin. There was no visit count to add it to, so
      `TrustCenterAgentVisitDay` holds one row per tenant, UTC day and
      operator, with a number: no address, no user agent, no key, no row per
      visit. At most 50 operators are named a day; later ones count as
      `other`. Kept 365 days. The callers get no verdict back
      (`noteSignedVisit` returns nothing), so none can branch on one, and a
      test proves that a verified request reaches no gated document without
      its token.
- [x] 3.4 Changes nothing, on purpose: rate limits stay as they are, by IP at
      the edge. A separate per-verified-operator budget is considered only
      after measurement (3.5's counts and the `web_bot_auth.inbound` metric):
      the `/api/mcp` lesson is that hosted agents share egress addresses, so a
      verified agent may deserve its own bucket rather than its IP's.
- [x] 3.5 The trust-center admin page shows signed-agent visits by operator
      for the last 30 days, counts only, under the page's own permission. When
      there are none it says so, and that agents which do not sign are not
      counted. No blocking control until the counts justify one.

**Prompt.**
```text
Context (main 3.340.0 + Phases 0-2): src/lib/web-bot-auth/ signs and serves a directory;
/trust/<slug> is public and edge rate-limited per IP (src/middleware.ts); /api/trust/*
anonymous endpoints authenticate in-handler; safeFetch enforces https, private-address
and rebinding checks.

Task: Phase 3 per D-L1-7. (1) src/lib/web-bot-auth/verify.ts: strict parse of
Signature-Input / Signature / Signature-Agent; tag, window and covered-component checks
before any network call; directory fetch via safeFetch with byte cap and deadline,
cached by URL (TTL plus negative cache) and bounded per host, or an allowlist if D-L1-7
chose one; returns { directoryOrigin, keyid } | null. (2) Call it from the trust-center
page and /api/trust/* handlers; record visit counts by operator origin; grant nothing.
(3) Trust-center admin: signed-agent visit counts by operator. (4) Tests: an unsigned
request makes zero fetches; expired, wrong-authority, unknown-keyid and mismatched-
directory requests are unverified; a Signature-Agent naming a private address is refused
before resolution; a verified request reaches no gated document without its token.

Constraints: failure is "unverified", never "verified"; no new rate-limit bucket in
this phase; no per-request directory fetch without the cache.

Done when: the trust center labels the signed agents that visit it, and every negative
case above is a passing test.
```

**Hardening.** G6 (the requester-chosen directory URL is the risk this
phase exists to bound), G9 (verification failures fail to "unverified",
never to "verified"), G10 (negative vectors are tests; the zero-fetch test
names the invariant), D-L1-7 (a label is never authorization).

## Evals for this framework

| What | How | Record |
| --- | --- | --- |
| Signing conformance | reference verifier accepts our requests; draft examples reproduce byte for byte | `evals/web-bot-auth/records/` (G11), gates Phase 2 |
| Directory validity | Cloudflare's `http-signature-directory` validator over the served bytes, recomputed by a unit test on every pull request; weekly by `web-bot-auth-directory.yml`, production's directory included | same folder |
| Tenant-free identity | headers, signature base and directory identical across tenant contexts | CI |
| Effect on the monitor | `REFUSED` share, 14 days after registration against the Phase 0 baseline | here, under 2.5 |
| Inbound safety | zero fetches for unsigned requests; the negative vectors; private-address directory refused; a request signed by the reference library verifies | CI, over `evals/web-bot-auth/vectors.json` |

## Updating the master

Flip the row on the master [Status board](../ai-architecture-roadmap.md#status-board)
per phase; D-L1-5, D-L1-6 and D-L1-7 in the decision table. When Phase 0
lands, the master's Layer 1 current-state paragraph says the vendor monitor
records refusals; when Phase 2 lands, it says the monitor signs, and the
Web Bot Auth node in **The target, with status** turns green.

## Sources read

Read on 2026-10-30 through search, pending Phase 0.1's reading of the
primary texts:

- [IETF Web Bot Auth working group](https://datatracker.ietf.org/wg/webbotauth/)
  and [`draft-ietf-webbotauth-httpsig-protocol`](https://datatracker.ietf.org/doc/draft-ietf-webbotauth-httpsig-protocol/)
- [Cloudflare: Web Bot Auth](https://developers.cloudflare.com/bots/reference/bot-verification/web-bot-auth/)
  and [Verified Bots](https://developers.cloudflare.com/bots/concepts/bot/verified-bots/)
- [Cloudflare blog: signed agents](https://blog.cloudflare.com/signed-agents/)
  and [message signatures in the Verified Bots programme](https://blog.cloudflare.com/verified-bots-with-cryptography/)
- [`web-bot-auth` on npm](https://www.npmjs.com/package/web-bot-auth) (0.2.0)

Read again on 2026-12-21, from the primary pages: Cloudflare's
[Web Bot Auth](https://developers.cloudflare.com/bots/reference/bot-verification/web-bot-auth/)
documentation, the
[directory draft](https://datatracker.ietf.org/doc/html/draft-meunier-webbotauth-httpsig-directory-00),
and the source of the validator (0.9.0) in
[cloudflare/web-bot-auth](https://github.com/cloudflare/web-bot-auth). The
documentation does not mention `content-digest`; the draft makes it a SHOULD
and the validator requires it. Cloudflare's dashboard itself was not opened.
