# Continuous vendor monitoring + breach intelligence

The operator + developer runbook for IC's continuous-assurance layer: the
always-on companion to the point-in-time vendor assessment.

A vendor assessment is a snapshot that goes stale the moment it's signed.
Continuous monitoring re-checks a vendor's posture on a daily cadence and,
when posture changes, flips the vendor into reassessment-due, records a posture
timeline, and (opt-in) raises a finding + notifies the owner.

## What it monitors

Three **free / public** signal families, each per vendor, each toggleable on
the `VendorMonitor` row:

1. **Attestation expiry** — the parsed SOC 2 / ISO cert period (`auditPeriodEnd`
   from the vendor-doc extraction). Expiry is judged by the LATEST report of
   each type, read newest first with failed extractions skipped, so a renewed
   report replaces the lapsed one (#5137). When the earliest-expiring of those
   lapses, the vendor's signed assessment no longer reflects a current
   attestation: the monitor sets `Vendor.nextReviewAt = now` (stale → overdue),
   records `ATTESTATION_EXPIRED` + `REASSESSMENT_TRIGGERED`, and — if findings
   are enabled — raises a `VENDOR_ATTESTATION_EXPIRED` finding.
2. **Breach intelligence** — a keyless public breach-catalog domain check
   (HIBP `/breaches` filtered by the vendor's registrable domain). A breach
   dated later than the last one seen flips the vendor into reassessment-due,
   records `BREACH_DETECTED`, and (opt-in) raises a `VENDOR_BREACH` finding.
3. **TLS / security-header grade** — a light public grade (A–F) of the
   vendor's homepage security headers (HSTS, CSP, X-Frame-Options, …),
   SSL-Labs-style but keyless. Records a `TLS_GRADE` timeline event on change +
   updates rolling state. Informational — does not raise a finding.
   The vendor domain is tenant-entered, so the homepage is requested only
   through the bot seam `botFetch` (`src/lib/web-bot-auth/bot-fetch.ts`),
   which is `safeFetch` underneath: the domain must be a bare host name, the
   address must be public and is pinned, and a redirect is followed only by
   checking its target the same way (https, public, at most five hops). The
   origin's `robots.txt` is read first, and again for any other origin a
   redirect leads to, and every URL requested (each redirect hop included) is
   judged against its origin's rules by its own path; a site that disallows
   the monitor is recorded `REFUSED` with reason `ROBOTS` and the disallowed
   URL is not requested. A `Crawl-delay` is honoured (D-L1-13): every request
   to that origin waits its turn, retries, same-origin redirects and the next
   organisation's check included (`src/lib/web-bot-auth/crawl-pace.ts`). One
   grade waits at most 30 seconds in all; a site that asks for more is
   `REFUSED` with reason `ROBOTS` too. The reason is kept on the monitor
   (`tlsRefusalReason`), and the vendor page then says that the site's
   `robots.txt` does not allow the check, rather than that the site refused the
   monitor. The pace is remembered per process, so
   a check started by a person on the web tier does not know when the worker
   last asked. A refused, unreachable or invalid domain is left ungraded and
   its outcome recorded.

Every posture change lands one **`VendorPostureEvent`** — the append-only
continuous-assurance timeline, idempotent via `@@unique([tenantId,
fingerprint])`.

## Scope — what this is NOT

- **Not paid security ratings.** SecurityScorecard / BitSight-style
  commercial ratings are a **future connector** — not built here. Monitoring
  uses only free, keyless public signals.
- **Not active scanning.** The monitor checks public signals + attestation
  expiry. It never pentests or probes vendor infrastructure.
- **Not a replacement for the assessment.** It keeps the assessment *fresh* —
  it flips it stale and triggers a human reassessment; it does not answer the
  questionnaire.

## Propose-not-commit

Monitoring **always** records the timeline and notifies the vendor owner. A
scored **Finding** materialises only when the tenant opts in via
`VendorMonitor.materializeFindings` (default `false`) — mirroring the
vendor-doc pre-fill stance: nothing scored silently. Findings are idempotent by
`(sourceKind, sourceRef)`; notifications by `dedupeKey`.

## Operating it

**Schedule.** The `vendor-monitoring` job runs daily at 02:00 UTC (after the
NVD sync, before the morning digest). It sweeps every enabled `VendorMonitor`
with a per-tenant system context, then runs the vendor reassessment-reminder
cadence in the same pass. The reminder notifies an overdue vendor's owner once
per review date and does not move `nextReviewAt`: a vendor stays overdue until
a completed assessment review rolls the date forward, or someone edits it.

**On-demand.** `POST /api/t/:slug/vendors/:vendorId/monitor/run` runs the
monitor for one vendor immediately (creates the monitor row on first run).
`GET …/monitor` returns the monitor state + posture timeline;
`PATCH …/monitor` toggles config (`enabled`, per-signal, `materializeFindings`).
All gated under `vendors.view` / `vendors.edit`. The vendor detail page's
**Monitoring** tab surfaces the state card + "Run monitor now" + timeline; the
vendor dashboard shows the **Continuous assurance** signals (N expired
attestations, M recent breach activity, K overdue reassessment).

**Providers.** Selected by env, defaulting to the deterministic network-free
stub (CI-safe):

| Env var | Default | Real value |
| --- | --- | --- |
| `VENDOR_MONITOR_ENABLED` | on | `0` disables the sweep (air-gapped) |
| `VENDOR_MONITOR_BREACH_PROVIDER` | `stub` | `hibp-domain` (keyless public catalog) |
| `VENDOR_MONITOR_TLS_PROVIDER` | `stub` | `header-grade` (homepage headers) |

The sweep runs with `attempts: 1` — it is idempotent and re-runs daily, so a
transient feed failure self-heals on the next cycle rather than retry-storming
the public feeds.

**How the monitor identifies itself (Web Bot Auth).** Every TLS-grade request
carries the User-Agent `InflectCompliance-VendorMonitor/1.1 (+<APP_URL>/bots/vendor-monitor)`
and, when `WEB_BOT_AUTH_SIGNING_KEY` is set and `APP_URL` is a bare https
origin, an HTTP Message Signature naming the deployment's key directory
(`<APP_URL>/.well-known/http-message-signatures-directory`). Without a key the
requests go out unsigned, exactly as before. The public page at
`/bots/vendor-monitor` states what the monitor fetches, when (the daily sweep
and on-demand checks, once per monitoring organisation), its key
directory and how a site opts out; its User-Agent links there. The breach
check sends the same User-Agent to HIBP, unsigned. The identity is the
deployment's: nothing in a request names a tenant.

### Registering with Cloudflare Verified Bots (operator act)

Registration is the operator's act, done once in Cloudflare's dashboard. It is
not code and nothing automates it. The code side is complete: the directory's
proof covers `"@authority";req` and `content-digest`, Cloudflare's published
validator accepts it (record:
`evals/web-bot-auth/records/2026-12-21-directory-validator.json`), and the
monitor's conduct is what the Verified Bots policy asks for (its own
User-Agent, a public page, `robots.txt`, `Crawl-delay`).

**First, check production.**

1. In the deployment's environment: `WEB_BOT_AUTH_SIGNING_KEY` is set (make
   one with `openssl rand -hex 32`, used nowhere else), `APP_URL` is the
   public https origin, and `VENDOR_MONITOR_TLS_PROVIDER` is `header-grade`.
   With the default, `stub`, the monitor sends nothing, so there would be
   nothing for Cloudflare to recognise or for the measurement below to count.
2. The directory answers 200, with no sign-in, challenge or bot protection in
   front of it (verifiers fetch it unsigned):
   `curl -si <APP_URL>/.well-known/http-message-signatures-directory` shows
   `content-type: application/http-message-signatures-directory+json`, a
   `content-digest`, a `signature-input` that names `"content-digest"`, and a
   `signature`. A 404 means the key is not set.
3. The check Cloudflare publishes accepts it. Run the **Web Bot Auth
   directory** workflow (`.github/workflows/web-bot-auth-directory.yml`) by
   hand; its step "Judge the directory production serves" ends with "HTTP
   signature directory is valid!". It proves that no proxy in front of the app
   rewrites the response, which the committed record cannot. The workflow also
   runs every Monday.
4. `<APP_URL>/bots/vendor-monitor` loads without signing in and states what
   the monitor actually fetches.

**Then register**, signed in to a Cloudflare account that belongs to the
operator (no website has to be on Cloudflare):

1. Open **Manage Account → Configurations → Bot Submission Form**.
2. Verification method: **Request Signature** (a newer copy of the
   documentation calls it **Web Bot Auth**).
3. Validation instructions:
   `<APP_URL>/.well-known/http-message-signatures-directory`, in full.
4. User-Agent: `InflectCompliance-VendorMonitor`. Bot page, where the form
   asks for one: `<APP_URL>/bots/vendor-monitor`.
5. Kind **Direct**, behaviour **Monitoring & Operations**, where the form asks.
6. Submit. The status is under **BotBase → Submission history**; Cloudflare's
   documentation says a newly approved key can take up to a day to be
   recognised.

**What could not be confirmed from here** (2026-12-21): the labels on the live
form, which is behind the dashboard's sign-in; how long a review takes; and
whether Cloudflare reads a registered directory again on its own or has to be
told about a rotated key. Ask at submission, and write the answers here.
Cloudflare also publishes a format checker, `https://crawltest.com/cdn-cgi/web-bot-auth`;
nothing has been sent to it.

**After registration**, measure for 14 days: the `REFUSED` share of
`vendor_monitor.tls_fetch{reason="NONE"}`, signed against the unsigned
baseline. Record it, whatever the result, under sub-phase 2.5 of
`docs/ai-architecture/web-bot-auth.md`.

## Adding a new signal source

Mirror the existing provider shape (do NOT fork a second ingestion path):

1. Add a provider interface + a deterministic `TestMode…` stub + a real
   provider under `src/app-layer/services/vendor-monitoring/`. A provider
   that calls a fixed host named in code uses `fetchWithRetry`; one that
   requests a third-party website, or any host a tenant enters (the vendor
   domain is one), uses `botFetch` from `@/lib/web-bot-auth/bot-fetch`
   (`safeFetch` plus the bot's User-Agent and signature; the
   `local/web-bot-auth-single-seam` rule refuses a signature or a bot
   User-Agent made anywhere else) and joins the `BOT_SEAM_CALLERS` of
   `tests/guards/ssrf-egress-coverage.test.ts`.
2. Add a pure evaluator (freshness / threshold) in `evaluate.ts`.
3. Plan a `PlannedEvent` in `runVendorMonitor` (fingerprint for idempotency;
   optional `finding` spec gated on `materializeFindings`).
4. Extend `tests/guardrails/vendor-monitoring-coverage.test.ts`.

## Future work

- Paid security-rating connector (SecurityScorecard / BitSight) behind the
  same provider seam.
- Per-tenant breach-feed webhook ingestion (push, not daily poll).
