# 2026-11-29 — Share links always expire, and their opens are recorded

Step 3 of the auditor programme (#6029, issue #6032).

## Design

```
pack page ──picks a date (or none)──► POST …/packs/:id?action=share
                                        │
                     resolveShareExpiry (src/lib/audit-share-expiry.ts)
                       none → now + 30 days
                       bad / past / > end of day now+365 → refused by name
                                        │
                                AuditPackShare.expiresAt (always set)

auditor ──GET /api/audit/shared/:token──► getPackByShareToken
   valid link → recordShareOpen: openCount + 1, lastOpenedAt = now
                first open in 15 min → AUDIT_PACK_SHARE_OPENED (actor AUDITOR)
```

The pack page reads the same module: it offers 7, 30, 90 and 365 days and a
date picker with no day past the ceiling, and no "No expiry". Each link on the
page says how often it was opened and when last.

## Files

| File | Role |
| --- | --- |
| `src/lib/audit-share-expiry.ts` | The rule: default, ceiling, quiet interval, refusals. Client-safe |
| `src/app-layer/usecases/audit-readiness/sharing.ts` | Refuses by name; records each open; writes the audit row |
| `prisma/migrations/20261129120000_audit_pack_share_expiry_and_opens` | `lastOpenedAt`, `openCount`; backfills open-ended links |
| `src/lib/audit-pack-refusals.ts` | The three refusal names the page translates |
| `src/app/t/[tenantSlug]/(app)/audits/packs/[packId]/page.tsx` | Picker without "No expiry"; open counts per link |

## Decisions

- **Refused, never clamped.** A date past the ceiling could be quietly moved to
  the ceiling, but then the person who picked it believes a link lives longer
  than it does. The refusal names the rule.
- **The ceiling is the end of the UTC day 365 days out**, not now + 365 days to
  the millisecond: the picker expires a link at the end of the day picked, and
  the last offered day must be accepted.
- **Every open is counted; the audit row is throttled.** `openCount` and
  `lastOpenedAt` move on every valid open, so the count is honest. The audit
  row is written only when the previous open was more than 15 minutes ago: a
  reader paging through a pack is one row, not one per request. The guarded
  `updateMany` decides it, so two concurrent opens log once (READ COMMITTED
  re-reads the row after the first commits).
- **Recording never refuses the link.** A failure is a WARN log; the link is
  still served. The record is about the link, not a condition of it.
- **No person and no address in the row.** The share id and pack id only; the
  holder of a bearer token is not identified, and their IP is not a fact the
  trail should keep about an external party.
- **The column stays nullable until #6046.** A container of the previous build
  can still write an open-ended link while a deploy rolls; #6046 backfills
  again and adds `NOT NULL`. Until then the read keeps treating a NULL as no
  expiry, and the page labels it so.
- **A revoked link is backfilled with its revocation time**, so no row claims
  it could be opened later.
