# 2026-12-29 — The vendor page says when a site opted out of the check

**Commit:** `feat(vendors): the vendor page says when a site's robots.txt does not allow the check`

## Design

The vendor monitor reads a site's `robots.txt` before it grades the site, and a
site that disallows it (or asks for a longer delay than one grade may wait) is
recorded `REFUSED` with reason `ROBOTS`. The reason reached the metric and the
audit row only, so the vendor page used one sentence, "the site refused the
monitor", for two different facts: a block at the door, and a choice the site
publishes for every automated visitor.

`VendorMonitor.tlsRefusalReason` now keeps it. `planTlsObservation` decides it
with the outcome, and the sweep writes the two in one update, so the next fetch
that states no reason clears it. The panel shows the opt-out sentence only for
`REFUSED` together with `ROBOTS`.

## Files

| File | Role |
|---|---|
| `prisma/schema/vendor.prisma`, `prisma/migrations/20270403100000_vendor_monitor_tls_refusal_reason/` | the nullable column and its vocabulary CHECK |
| `src/app-layer/services/vendor-monitoring/evaluate.ts` | the reason is part of the observation, null unless `REFUSED` |
| `src/app-layer/usecases/vendor-monitoring.ts` | writes it; the metric and the audit row read the same value |
| `src/app/t/[tenantSlug]/(app)/vendors/[vendorId]/_components/VendorMonitoringPanel.tsx`, `messages/*.json` | the sentence, in both languages |

## Decisions

- **No CHECK pairs the reason with the outcome.** A container built before the
  column writes `tlsFetchOutcome` and does not know the reason. On a row that
  holds `ROBOTS`, a pairing CHECK would refuse that container's update, during a
  rolling deploy or after a rollback, and the monitor would stop for that vendor.
  The page reads the reason only beside `REFUSED` instead. What is left is an
  older container recording a block at the door over a stored `ROBOTS`: the next
  fetch by a current one corrects it.
- **No backfill.** The reason of a past fetch is in the audit trail, not on the
  row, and the next scheduled run writes it.
- **The page still offers no way round an opt-out.** The sentence says the page
  was not requested, so nobody reads a missing grade as a fault to retry.
