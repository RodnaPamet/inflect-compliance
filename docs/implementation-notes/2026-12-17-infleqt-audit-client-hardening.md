# 2026-12-17 — Infleqt Audit 3H: the client exchange, hardened

Issue #6241. Owner decisions 77-80 in `docs/infleqt-audit-roadmap.md`.

## Design

Three strands, one per gap the phase left.

**The upload says what it takes.** The client request read carries
`uploadLimits` (`{ maxBytes, acceptedTypes }`), built in
`services/file-safety.ts` from the deployment's own `FILE_MAX_SIZE_BYTES` and
`FILE_ALLOWED_MIME`, so what the page says and what the server refuses are the
same two values. The form shows them under the file field before anything is
chosen, passes the types to the picker's `accept`, and checks a chosen file
against them before sending (`refusalBeforeSending`). A server refusal is
recognised by its code (`uploadRefusalOf`: `FILE_TOO_LARGE`,
`FILE_TYPE_NOT_ALLOWED`, `FILE_INFECTED`) and said in place, in the person's
language, instead of the generic toast; an unrecognised failure keeps the toast.

**A file's safety is one rule, shown on both sides.** `fileSafetyOf(scanStatus)`
is the download gate's own `isDownloadAllowed`, with INFECTED split out:
`AVAILABLE`, `WAITING_FOR_CHECK` or `FLAGGED`. Both request views (the
client's and the firm's "Provided by the client") carry it per file item, and
`RequestItemList` renders a link only for `AVAILABLE`; the other two are a
plain name with a badge. With the scanner unreachable the upload stays
PENDING (decision 79, today's behaviour kept on purpose): permissive mode
serves it and shows it available, strict mode shows it waiting.

**Proofs.** `tests/integration/client-exchange-hardening.test.ts` proves
decision 55 (a client's file is read through its own request only; another
request, a colleague it is not shared with, another workspace and the general
evidence routes all refuse), that a draft is invisible to a client, that the
client view carries none of the firm-only fields, and the safety states.
`tests/e2e/client-exchange.spec.ts` runs the whole exchange in the browser.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/services/file-safety.ts` | `fileSafetyOf`, `uploadLimits` |
| `src/app-layer/usecases/client-evidence-requests.ts` | `safety` per item, `uploadLimits` on the view |
| `src/app-layer/usecases/audit-evidence-requests.ts` | `safety` on the firm's client items |
| `src/components/client/upload-limits.ts` | refusal codes, size and kind wording |
| `src/components/client/ClientRequestDetail.tsx` | limits before choosing, refusal in place |
| `src/components/evidence-requests/RequestItemList.tsx` | link only when available; badges |
| `tests/e2e/client-exchange.spec.ts` | the whole exchange, two auditors, two client users |
| `tests/e2e/totp.ts` | TOTP, moved from the mobile audit so the E2E suite can share it |
| `tests/helpers/make-context.ts` | a CLIENT context has `canRead` false, as the real one |
| `src/app/t/[tenantSlug]/client/layout.tsx` | the page sits in a `<main>` landmark |

## Decisions

- **The browser test opens its own client workspace.** An isolated tenant is
  Inflect Compliance, and a client workspace exists only under an audit firm,
  so the seed's partner opens one per run through the firm console's API and
  removes it (the firm's soft delete) at the end. It is not put in the
  isolated-tenant tracker: that teardown also deletes the tenant's owner, who
  here is the seed's partner. Every other person is registered through
  `createIsolatedTenant` and is cleaned up as usual.
- **Setup by API, the exchange by screen.** The audit, the requests and the
  invitations are made through the product's API, as the evidence-request
  spec does; everything a person does in the exchange is done on the page.
- **The test helper now matches the real context.** `makeRequestContext('CLIENT')`
  gave `canRead: true`, which a real Client never has (rung 0). The general
  evidence download then refused with 404 instead of the real 403, so the
  proof was asserting a status production never returns.
- **The client frame had no main landmark.** The browser test found it: the
  frame wrapped the page in a plain `div`, so assistive technology had no main
  region to jump to and `getByRole('main')` found nothing. It is a `<main>`
  now, as the product frame's is.
- **Only the uploader hears of a flagged file** (decision 78). No bell or email
  to the auditors; the audit log records the refusal as before.
