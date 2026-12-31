# 2026-12-18 — CRM booking link page (Inflect Business P08.3d)

**Commit:** see the pull request for P08.3d.

## Design

```
customer ─► /crm-booking/<token>          (no session; edge limit per address)
              server: readCrmBookingLinkPage(token) → { opens, locale }
                      (the API's own resolveLink: hash, expiry, CRM held,
                      a host who may read CRM to confirm; opens nothing → that sentence,
                      no read; default language)
                      catalogue = BOOKING_LINK_MESSAGE_PATHS in that language
              browser: GET  /api/crm-booking/<token>[?fromDate=]  → the view
                       POST /api/crm-booking/<token> {} | {startsAt}
                       → the view as it now stands + new links, shown once
```

The page is a shell over the P08.3b public API. It decides nothing the
server does not: the act it offers is the view's `can` (confirm a hold,
move to an offered time, cancel), the times are the server's offered
starts a week at a time, and every refusal of a link the API will not open
is the API's one 404, read here as "this link opens nothing".

## Files

| File | Role |
| --- | --- |
| `src/app/crm-booking/[token]/page.tsx` | Server page: workspace language, `noindex`, `no-referrer` |
| `src/app/crm-booking/[token]/BookingLinkClient.tsx` | The view, its one act, refusals and the result |
| `src/app/crm-booking/[token]/RescheduleTimes.tsx` | Offered times a week at a time, choose and move |
| `src/app/crm-booking/[token]/NewBookingLinks.tsx` | The links a confirmation or move gives, shown once |
| `src/app/crm-booking/[token]/booking-link-ui.ts` | API path, refusal keys, status badges |
| `src/app/crm-booking/[token]/booking-link-messages.ts` | The page's catalogue parts |
| `src/lib/crm/booking-display.ts` | Display helpers shared with the team bookings page |
| `src/app-layer/usecases/crm/booking-public.ts` | `readCrmBookingLinkPage` |
| `tests/helpers/module-ownership.ts` | A module self-gated public page reads REFUSE without the module |
| `src/lib/auth/guard.ts` | `/crm-booking/` in `PUBLIC_PATH_PREFIXES` |
| `src/middleware.ts` | 0d2: the page's edge limit, keyed by address |
| `src/lib/observability/vital-route.ts` | `/crm-booking` is a capability parent |

## Decisions

- **`/crm-booking/`, not `/booking/`.** The module-boundary rule reads a
  file's owner from its path: a segment starting `crm-` is CRM's. A page at
  `src/app/booking/` would be legacy code, which may not import a CRM
  usecase; under `crm-booking` it is CRM's own surface, owned in the map as
  `public:crm-booking`. The team page's link path moved with it.
- **The booking is read in the browser, not on the server.** The API
  already carries the per-address limits, the one-404 rule and the
  no-store answer; a server read would be a second door with its own
  rules. The server asks only the API's own link check
  (`readCrmBookingLinkPage`, the same `resolveLink`), for two things: the
  workspace's language, and whether the link opens at all. A link that
  opens nothing shows that sentence, in the default language, and the
  browser reads nothing. An unexpected failure of the check lets the
  browser ask the API, whose answer is the final one.
- **The page is a module self-gated public page.** A public page outside
  the tenant tree is a baseline row, and a CRM-owned row reading UNGATED
  for a workspace without CRM is a leak the widening check never admits.
  The page's check asks `readHeldModules` for CRM (through `resolveLink`),
  so the baseline helper reads it as it reads the flat public API routes:
  REFUSE without the module (`moduleSelfGateOf` now takes `public` beside
  `flat`).
- **The edge limit is keyed by address alone.** A token in a rate-limit key
  is a capability written to the limiter's store, and keying by the
  presented credential gives every guess a fresh budget.
- **Refusals are the page's own sentences.** The customer reads the
  workspace's language and the server's sentences are English; each
  CRM_BOOKING_* reason the API gives has a sentence, `429` asks to wait, and
  anything else is one "did not work". A refusal that may have changed the
  booking (a lapsed hold, a taken time, a calendar conflict) reads the view
  again; too many tries and an invalid start do not.
- **The catalogue carries every namespace the page reaches.** A unit test
  walks the client's import graph and fails on a namespace the page's
  catalogue lacks (it found `common.copy`, read by `CopyText`).
- **The public view's calendar freshness is not shown.** It is in the API's
  answer (P08.3b) and names a reason (for example a revoked calendar); the
  page shows only the slot state's sentence. Whether the public answer
  should carry it at all is left to the P08.H review.
