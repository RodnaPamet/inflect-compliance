# 2026-12-21 — Web Bot Auth Phase 3: signed agents are labelled at the public door

**Commits:** `feat(web-bot-auth): the key directory's proof covers its body's digest`,
`feat(web-bot-auth): judge a signed request, and read a stranger's key directory`,
`feat(trust-center): count the signed agents that visit, by operator`,
`feat(web-bot-auth): the vendor monitor honours a crawl-delay`

Phase 3 of `docs/ai-architecture/web-bot-auth.md` (3.1 to 3.5), and the two
things that stood between the deployment and its registration with Cloudflare
(2.4): the directory's proof did not cover `content-digest`, and the monitor
did not honour a `Crawl-delay` (D-L1-13).

The pull request is SIGNIFICANT: it adds a table.

## Design

```
GET /trust/<slug>            the centre is found, the page renders
POST /api/trust/<slug>/access-request   the request is stored
GET /api/trust/download/<token>         the token is spent
        │
        └─ noteSignedVisit(request, { surface, center })     returns nothing
             prepareSignedRequest     no I/O: caps, strict parse, tag, window,
               │                      covered components, authority, algorithm
               │   unsigned ─────────► nothing at all
               │   invalid / unverified ► metric
               └─ candidate
                    after() ── the answer has been sent ───────────────────┐
                    settleSignedRequest(candidate, keyDirectories)         │
                      keyDirectories.find(url, keyid)   cache, then one    │
                                                        bounded safeFetch  │
                      Ed25519 over the rebuilt base                        │
                    verified ► one more visit for the operator's origin  ◄─┘
                    every signed outcome ► web_bot_auth.inbound{surface,outcome,reason}
```

**Four outcomes.** `unsigned`; `invalid`, when the signature is wrong whoever
made it (malformed, expired, not yet valid, the authority or the agent not
covered, a mismatch); `unverified`, when nobody can say (no directory, a
directory refused or unavailable, an unknown key, another algorithm, a
component we do not rebuild, too long a window, several signatures);
`verified`. Only the last is labelled, with the pair the draft asks for: the
directory's URL and the key.

**What bounds the fetch**, since a stranger names the URL:

| Bound | Value |
| --- | --- |
| Where | an https origin on a public DNS name, default port, the well-known path only; no redirect followed; `publicOnly`, so a deployment's `EGRESS_PRIVATE_CIDR_ALLOWLIST` never applies |
| One read | 5 s over DNS, headers and body; 64,000 bytes; 100 keys (the published validator's caps) |
| Per directory | read again after 1 h; for a key the copy lacks, at most every 5 min; a failure remembered 5 min; concurrent reads share one fetch |
| Per process | one fetch at a time, four waiting, 30 a minute; 200 directories and 500 failures held |

Past any bound the answer is `unverified`. The caches are bounded by count and
swept when written; no timer lives at module scope.

**What is stored.** `TrustCenterAgentVisitDay`: tenant, UTC day, operator
origin, a number. There was no visit count to extend. At most 50 operators are
named per tenant and day, held under a per-tenant advisory lock; later ones
count in one row, `other`. So a tenant's day is 51 rows at most, whatever a
stranger does. `app_user` can only read it; the owning role writes it, as for
every public trust-center write. `data-lifecycle` deletes rows after 365 days.

**The directory's own proof** covers `("@authority";req "content-digest")`,
with a `Content-Digest` header over the body as sent. `Cache-Control` gains
`no-transform`, because a proxy that re-encoded the body would break it.

**The crawl-delay.** Every request to an origin that asks for one waits its
turn: robots.txt, the page, a retry, a same-origin redirect, and the next
organisation's check of the same vendor in the same process. Waiting moves the
grade's deadline and is bounded on its own, 30 seconds a grade. A site that
asks for more is `REFUSED` with reason `ROBOTS`.

## Files

| File | Role |
| --- | --- |
| `src/lib/web-bot-auth/structured-fields.ts` | strict RFC 8941 parser for the shapes the three headers use |
| `src/lib/web-bot-auth/verify.ts` | `prepareSignedRequest`, `settleSignedRequest`, `verifySignedRequest` |
| `src/lib/web-bot-auth/directory-reader.ts` | a stranger's directory: URL check, bounded fetch, caches; `fetchKeyDirectory` for Agent Pay 2.4 |
| `src/lib/web-bot-auth/directory.ts` | the deployment's own directory: `content-digest` covered |
| `src/lib/web-bot-auth/crawl-pace.ts`, `robots.ts` | the crawl-delay |
| `src/app-layer/services/vendor-monitoring/tls-provider.ts` | waits its turn |
| `src/app-layer/automation/webhook-safety.ts` | `EgressPolicy.publicOnly` |
| `src/lib/trust-center/signed-visit.ts`, `agent-visits.ts` | the label, and the count |
| `prisma/migrations/20261221190000_trust_center_agent_visit_day/` | the table, its CHECKs, RLS and grants |
| `src/app-layer/jobs/data-lifecycle.ts` | the 365-day purge |
| `usecases/trust-center.ts`, `AgentVisitsAdmin.tsx` | the admin section |
| `evals/web-bot-auth/` | vectors, and the record of Cloudflare's validator |

## Decisions

- **The verification waits in `after()`.** The page's data does not depend on
  it, so making the page wait would let a stranger's slow server slow our
  answer. The checks that need no network run at once, so an unsigned request
  schedules nothing. A process killed between the answer and the count loses
  the count; a count is worth that.
  Checked on a running Next server with a directory that takes three seconds:
  the signed request's page answered after 0.26 s, the directory was asked
  after that and answered at 3.3 s, and the visit was counted then. A second
  visit used the cached directory.
- **The caller gets no verdict.** `noteSignedVisit` returns nothing, so no
  route can branch on a signature by accident. That is D-L1-7 held by a type,
  beside the test that a verified request reaches no gated document.
- **The visit is noted only once the thing visited is known to exist.** A
  request for an unknown slug or a bad token never causes a fetch.
- **The parser is ours.** The decisions note carried `structured-headers` as
  the default for the inbound parser, with an in-house one as the
  alternative. Four shapes of the grammar are needed, and a runtime
  dependency that parses hostile input on a public page is a cost of its own.
  Checked against the library over 400,000 mutated headers: it accepted
  nothing the library refuses, every value both accept is equal, and it is
  stricter in one case (base64 without its padding).
- **Both forms of `Signature-Agent` are accepted inbound.** Senders in the
  field use the legacy String; the draft asks for the Dictionary. The label is
  the same either way.
- **The directory response's own signature is not required.** It stops a site
  from listing a key whose holder did not agree. The verifier closes that from
  the other side: a request signature counts only when it covers the
  `signature-agent` that named the directory. The draft makes the proof a
  SHOULD, and requiring it would leave live operators `unverified`.
- **A cached directory outlives a failed refresh without a limit** (D-L1-14
  states none). A key its operator removed stops verifying with the next
  successful read, at most an hour later.
- **The nonce is not stored.** A replay inside the window adds to a count and
  opens nothing.
- **Raw SQL for the count.** The increment must be atomic, and through the
  audit extension every visit a stranger makes would append a hash-chained
  audit row.
- **The operator's address is text on the page, never a link**, with a line
  saying that Inflect checks the signature and not who runs the address.
- **A crawl-delay over 30 seconds stops the check** rather than being
  ignored or waited for. The sweep grades vendors one after another, and a
  site's stated policy is either kept or not acted against.

## Limits

- The caches, the fetch budget and the crawl pace are per process.
- A stranger with many domains can use up a day's 50 names, or the fetch
  budget, so a genuine new agent may read `other` or go uncounted. It costs a
  count, never an answer.
- A signature over a component the verifier does not rebuild, `@query` among
  them, is `unverified`.
- The validator is not a standing CI job (1.4). A unit test recomputes the
  bytes it accepted, so a change to them fails until it is run again.
