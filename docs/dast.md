# Dynamic Application Security Testing (DAST) — OWASP ZAP

The repo's security gates were entirely **static** (CodeQL SAST, Trivy
container CVEs, npm audit, RLS, Epic A–F runtime hardening). DAST adds
the missing **dynamic** layer: it boots the real running app and probes
it over HTTP the way an attacker would.

Workflow: `.github/workflows/dast.yml` — nightly `0 4 * * *` (off-peak,
after the 03:30 load test) + `workflow_dispatch`.

> **Until 27 December 2026 no scan was signed in (#6879).** The site for the
> sign-in header was `localhost:3006`, and ZAP compares it with the request's host
> name, which holds no port. So every scan of every role saw the sign-in page and
> the pages around it, about 30 addresses, and was green. What this guide says of
> earlier results ("0 alerts across all roles", the flips to blocking) rests on
> those scans. Signed in, the same nightly scan reaches 58 addresses
> for a client, 173 to 288 for the roles of a workspace and 233 and 398 for the two
> of the PM module.

## What the Baseline scan is (and isn't)

We run the **ZAP Baseline** scan, which is **passive**: ZAP spiders the
app and inspects the responses it gets, but does **not** mutate requests
or inject payloads. It catches:

- Missing/weak security headers (CSP, X-Content-Type-Options, HSTS, …)
- Cookies without `Secure` / `HttpOnly` / `SameSite`
- Cacheable sensitive content, information disclosure, verbose errors
- Mixed content, clickjacking exposure, server banner leakage

It does **not** catch active-exploitation classes — **reflected/stored
XSS, SQL injection, command injection, auth-bypass via mutated
requests**. Those need the **Full (active) scan**, ZAP's destructive
sibling, which fuzzes inputs + submits forms. That now runs as a
**separate WEEKLY workflow** (`.github/workflows/dast-full.yml`,
`zaproxy/action-full-scan`, Sundays 05:00 UTC + dispatch) — authenticated
as OWNER, of the seed workspace and of the PM module's, blocking since 2026-10-12 (any un-allowlisted alert fails it,
and a HIGH fails it even when allowlisted), SARIF category `zap-full`. It is
SAFE because it only ever targets the **ephemeral CI app** (fresh seeded
Postgres, no real data, no SMTP, rate-limiting off) — never a real env.

### Coverage

- **Authenticated as OWNER.** A pre-scan step performs the real NextAuth
  v4 credentials login (`GET /api/auth/csrf` → `POST /api/auth/callback/credentials`
  with the `admin@acme.com` seed user) and hands ZAP the resulting
  `next-auth.session-token` cookie via its header-injection env vars
  (`ZAP_AUTH_HEADER`/`_VALUE`/`_SITE`) — `action-baseline` has no
  context/auth inputs, so header injection is the only mechanism, and a
  `.zap/zap-context.xml` is **not** used. The scan therefore covers both
  the public surface (login/register/forgot-password/health) AND gated
  `/api/t/<slug>/**` + `/t/<slug>/**` routes as a logged-in OWNER. The
  login step fails loudly if the session cookie can't authenticate
  `/api/auth/me`.
- **The scanner is asked whether it signs in.** That the cookie is good does not
  say that ZAP sends it: ZAP leaves the header out without a word where the host
  name does not contain `ZAP_AUTH_HEADER_SITE`. So a step between the login and the
  scan (`.zap/assert-scanner-signs-in.mjs`) lets the same image visit a small server
  of its own with the same variables, and fails unless every request came with the
  sign-in. It takes about half a minute.
- **Multi-role matrix.** The scan runs once per seeded role
  (OWNER `admin@acme.com`, EDITOR `editor@acme.com`, READER
  `viewer@acme.com`, AUDITOR `auditor@acme.com`, CLIENT
  `client@acme.com`) — each logs in separately and scans that role's
  reachable surface, with a per-role SARIF category
  (`zap-baseline-<role>`), issue title, and artifact. With the PM
  module's two roles below, seven jobs run in parallel. They all scan one
  build, which the job `build` makes first and hands on as an artifact: until the end
  of December 2026 each made its own, 9 to 15 minutes of a job's 20, and on slow
  runners the scan was cut off.
- **The Client scan** (Infleqt Audit 2H). A Client exists only in an
  audit firm's workspace, so the seed creates one apart from
  `acme-corp`: the audit-edition organization `acme-audit`, its client
  workspace `acme-client` (owned by the firm's `partner@acme.com`) and
  the Client `client@acme.com`, a manager. A Client always owes an MFA
  code, so its login step runs `.zap/pass-mfa.mjs`, which enrols an
  authenticator and passes the challenge through the app's own MFA APIs
  and returns the refreshed session cookie. The step then fails unless
  `/t/acme-client/client` answers 200, so a Client scan that could see
  only the MFA pages never goes green. The seed gives that workspace one
  open request asked of the Client, due in a few days
  (`prisma/client-request-seed.ts`), and the scan starts at the client home. The
  due date matters: the spider runs no JavaScript, and the server's HTML links
  only what the dashboard and My Day list
  (`tests/integration/client-seeded-request.test.ts` holds that link). Client
  scans before 2026-12-28 had no request and read no request page; that the crawl
  now does is to be confirmed from the first report that lists the address.
  The weekly active scan signs in as OWNER and `pm-owner`, never as a Client, so
  nothing attacks the Client's pages; what a Client can reach is proved by the
  tests in
  [`docs/security/infleqt-audit-security-review.md`](security/infleqt-audit-security-review.md).
  No distinct ADMIN-role seed user exists, so OWNER covers the admin tier. **This is per-role PASSIVE surface coverage, NOT
  automated broken-access-control detection** — a READER session here
  scans what a READER can reach, but ZAP baseline does not assert "a
  READER must be *denied* a create route." That BAC invariant is
  enforced + tested at the app layer (`tenant-crud-authz-parity` unit
  test + `requirePermission` gates + e2e); true DAST BAC detection
  would need ZAP's Access Control add-on (Automation Framework) — a
  separate future investment.
- **The PM module's scans** (Islestone module HM). A module is granted to
  an organization, and PM is not combined with CRM or ERP (decision 836),
  so the seed gives it a workspace of its own instead of granting it to
  `acme-org`: the organization `acme-pm` in EXPLICIT mode, which reaches
  the Platform's pages and PM alone, its workspace `acme-projects`, the
  owner `pm-owner@acme.com` and the reader `pm-reader@acme.com`, with one
  record of each kind that has a page (`prisma/pm-workspace-seed.ts`).
  - *Roles.* `pm-owner` and `pm-reader`, the widest and the narrowest of the
    module's roles, in the nightly baseline; `pm-owner` in the weekly full
    scan (SARIF `zap-full-pm-owner`), as a job with an hour of its own. The
    other roles' scans are unchanged.
  - *Where it starts.* The matrix entry's `home` (`/t/acme-projects/pm`) is
    the scan's target. ZAP requests a target's path first and then crawls
    the whole host from `/` and from that page. From `/` alone the module's
    records would lie past the spider's default depth of five.
  - *What fails when the module is lost.* The login step requires `home` to
    answer 200; a workspace without the grant, or not named in
    `MODULE_PREVIEW_PM_TENANTS` (set in the job's `env`, for the seed and the
    app), answers a redirect, and the job stops there. On a pull request the
    same is held by `tests/integration/pm-seeded-workspace.test.ts`.
  - *What it does not reach.* The module's data API: the spider follows links,
    and the pages call the API from the browser. The authorization of those
    routes is `pm-permission-matrix`'s. Nor what a switch keeps closed (public
    forms, intake by email, files, imports, chat): the scan opens none.

## Reporting

- **Security tab** — the scan's JSON report is converted to SARIF
  (`.zap/zap-json-to-sarif.mjs`, dependency-free) and uploaded under a
  per-role category `zap-baseline-<role>`, alongside CodeQL + Trivy.
- **Artifact** — `report_html.html` (+ md/json) is uploaded as
  `zap-baseline-report-<role>` (7-day retention) for human triage.
- **Auto-issue** — on findings, `zaproxy/action-baseline` opens/updates
  a GitHub issue titled "ZAP Baseline Findings — `<role>` (nightly)"
  (its built-in `allow_issue_writing`; we do not roll our own).

## Triaging a finding

1. Open the HTML artifact (or the auto-issue / Security-tab alert).
2. Identify the **URL** + the **rule code** (e.g. `10038` = CSP header).
3. Decide: **genuine** or **false-positive**?
   - **Genuine** → fix the app (add the header, set the cookie flag,
     stop caching the sensitive route, …). Re-run `workflow_dispatch`.
   - **False-positive** (framework behaviour ZAP can't see, intentional
     design) → add the rule id to `.zap/rules.tsv` as `IGNORE` **with a
     one-line `#` reason** (the `dast-workflow-pinning` guardrail
     requires the reason). Prefer `WARN` over `IGNORE` when you want it
     visible-but-non-failing.

**An `IGNORE` covers Medium and below — never a High.** A pluginId entry
silences that rule at every ZAP risk level, which is right for the
framework false-positives the allowlist was built for and wrong for a
High. So `.zap/assert-no-high-risk.mjs` runs after every scan and reads
the report's `ignoredAlerts` as well as its live `alerts`: a High or
Critical fails the job whether or not a rules.tsv line covers it. A HIGH
is fixed, not allowlisted.

For each High the job's log names the address, the parameter, what was
sent and the scanner's own reason, because one scan can find what the next
does not. Rule 43 (*Source Code Disclosure - File Inclusion*) is an example:
it asks for a made-up name and for the name of the page, and takes two
answers that are under three quarters alike for a file of the server's. A
refusal therefore never repeats what was asked for, and is a full sentence:
beside the request number, 36 characters that differ in each answer, three
words are not alike enough.

**One id, several alerts.** A pluginId matches every alert the rule
emits, including differently-named sub-alerts — `10055` alone covers
"CSP: Wildcard Directive", "CSP: style-src unsafe-inline" and "CSP:
Notices". Name each accepted sub-alert in the reason column, or the
entry silently grows scope the next time ZAP splits a rule.

`.zap/rules.tsv` is the single allowlist. Seeded with three well-known
Next.js false-positives (10202 anti-CSRF, 10049 cacheable `/api/health`,
10027 build-manifest comments).

### Initial findings triage (first nightly pass)

The first authenticated runs surfaced six header findings (FAIL-NEW: 0
— all WARN/INFO). Triage:

- **10037 Server Leaks Information via X-Powered-By → FIXED.**
  `poweredByHeader: false` in `next.config.js` drops the header.
- **10055 CSP wildcard, 90004 COEP missing, 10038 CSP-not-set,
  10109 Modern Web App → ACCEPTED (IGNORE, with reasons in rules.tsv).**
  These are deliberate/required design choices, not gaps:
  - `img-src`/`connect-src` use the `https:` scheme-source on purpose —
    narrowing to explicit hosts would break OAuth avatars, Sentry,
    Upstash, Stripe, OTel, HIBP, … . The load-bearing `script-src` is
    strict (nonce + strict-dynamic, no `unsafe-inline`).
  - COEP `require-corp` would **block the cross-origin OAuth-provider
    avatar images** — so COEP is intentionally omitted (COOP + CORP are
    set). Enabling it would regress the avatar feature.
  - CSP-not-set only on the static files excluded from the middleware
    matcher (robots/sitemap/favicon) — CSP is meaningless there.
- **10019 Content-Type missing → ACCEPTED (IGNORE).** Triaged from its
  initial WARN after confirming the only offending responses are the
  **bodyless redirects** `GET /` and `GET /dashboard` (30x, no body → no
  Content-Type is correct). Risk 0 (informational); `X-Content-Type-Options:
  nosniff` is set globally regardless.
- **10099 Source Code Disclosure - SQL → ACCEPTED (IGNORE), false positive.**
  The passive rule matched the plain-English session-management microcopy
  *"Revoke any device to sign it out on its next request."*
  (`admin/members` page) — a bundled i18n string, **not** SQL source code.
  It fired identically on `/`, `/login`, and the 404s served for
  `robots.txt`/`sitemap.xml` because it is the same shared JS chunk ZAP
  reads on every response, which is the tell of a regex false-match rather
  than a per-endpoint leak. No SQL, no source disclosure. With this, the
  nightly baseline is **WARN-NEW: 0 / FAIL-NEW: 0** — a clean, stable
  allowlist.

The takeaway: the app's CSP is already strong; the remaining findings
are accepted trade-offs documented in `.zap/rules.tsv`, not changes to
make. (Tightening them would break functionality — the opposite of
hardening.)

## Gating posture

**Nightly baseline — BLOCKING since 2026-08-29** (`fail_action: true`,
no `continue-on-error`). Two independent gates can fail the job:

1. `fail_action: true` — any alert **not** listed in `.zap/rules.tsv`.
2. the **Fail on HIGH+** step (`.zap/assert-no-high-risk.mjs`) — any
   High/Critical alert, *including* one an `IGNORE` line covers.

Dropping `continue-on-error` is load-bearing beyond the findings
verdict: `action-baseline` calls `core.setFailed` on `zap-baseline.py`
exit code 3 ("could not scan the target") regardless of `fail_action`,
so `continue-on-error` was also masking a scan that never ran as a green
nightly. A green run now means a scan actually happened.

**Weekly full scan — BLOCKING since 2026-10-12** (`fail_action: true`,
no `continue-on-error`), with the same two gates as the baseline. It was
deferred for Medium and below until 2026-10-11, because the active
scan's findings baseline was younger; the guardrail failed the day after
that deadline, and the six Sunday runs before it showed the ZAP Full
Scan step itself succeeding (the allowlist held), so the flip was made.
A red Sunday run is therefore not advisory: triage it — fix the app, or
add a reasoned `.zap/rules.tsv` entry. A High was never deferred.

**What it attacks, and its hour.** Signed in, the scan of the seed
workspace's owner found 239 addresses, and 146 of them were scripts of
the build under `/_next/static/chunks/`. Each was attacked with every
rule, and the rule for scripting in the page opens each address in a
browser: that scan ran for more than an hour and a half where its job has
one. `.zap/active-scan-scope.py` leaves those scripts out of the attack.
They are still crawled and read by the passive rules, and the folders
above them and the styles are still attacked.

Without the scripts that one rule still needs about 80 minutes for the owner's
pages. It presses the buttons, fields and boxes of a page one after the other
and looks all of them up again after each, so its time grows with the square of
how many a page has: a round over the statement of applicability, 93 rows with
616 of them, takes six times as long as one over a page with 201. Four jobs
share the pages (`attacks` in the matrix): the administration, the registers,
the reports, and the rest, each with about 20 minutes of that rule. Each finds
every page and attacks its own part, and
`tests/guardrails/dast-workflow-pinning.test.ts` checks that every page is
attacked by exactly one. The PM module's scan is one job, `everything`.

**Its browser does not print** (`print.enabled` in the step's `cmd_options`).
After a page's "Print" Firefox waited for its print window, which nobody closes
there, and the rule stood still for more than two minutes at a press. The button is still
pressed, and the page that has it stays in the attack.

At its end the step prints the five rules that took longest. A scan that
nears its hour again is divided or mended there; the job's limit stays.

**How a deferral works.** A non-blocking scan must carry a
machine-readable marker in its workflow file:

```
# DAST-NON-BLOCKING-UNTIL: YYYY-MM-DD — <written reason>
```

`tests/guardrails/dast-workflow-pinning.test.ts` parses that date and
compares it **against the real clock**, failing the day after it passes,
and rejects a date more than 180 days out. A scan with no marker must be
blocking. So a deferral cannot outlive its own deadline unnoticed.

> **Why the mechanism is shaped this way.** The original 30-day window
> closed on **2026-07-24** and the flip did not happen for another 36
> days. The guard that should have caught it only grepped for a comment
> containing *some* date — it never parsed or compared one, so it was
> structurally incapable of failing while reading, in CI, as coverage of
> exactly that deadline. The date comparison above is now exercised
> against fixed clocks in the guardrail, so an all-green population
> cannot be mistaken for a check that never ran.

### Flipping a scan to blocking

Do it only on evidence, not on the calendar: pull the recent runs'
`report_json.json` artifacts and confirm **zero un-allowlisted alerts**
(`site[].alerts` empty) and **zero HIGH+** across every role. Then drop
`continue-on-error`, set `fail_action: true`, and delete the marker in
the same diff — the guardrail fails on a stale marker left beside a
blocking scan.

## Roadmap

1. ✅ **Authenticated-OWNER baseline** — NextAuth CSRF login → session
   cookie via `ZAP_AUTH_HEADER*` (header injection; no context file).
2. ✅ **Multi-role scan** — OWNER/EDITOR/READER/AUDITOR/CLIENT matrix, and the
   PM module's two roles (per-role surface coverage; BAC itself is enforced + tested at the app layer).
3. ✅ **Weekly Full (active) scan** — `.github/workflows/dast-full.yml`.
4. ✅ **Baseline blocking** — flipped 2026-08-29 on evidence of a
   stable allowlist (0 un-allowlisted alerts, 0 HIGH+ across all four
   roles), with the sunset check rebuilt to compare against the clock.
5. ✅ **Weekly Full scan blocking** — flipped 2026-10-12, when its
   `DAST-NON-BLOCKING-UNTIL: 2026-10-11` marker expired and the six
   preceding Sunday runs showed the shared allowlist holding for the
   active scan.
