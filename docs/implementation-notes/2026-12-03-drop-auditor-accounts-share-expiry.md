# 2026-12-03 — Drop the auditor list's tables, require share-link expiry (auditor step 17, #6046)

**Commit:** see the pull request for #6046.

## Design

The last clean-up of the auditor programme (#6029). Step 16 (#6045) retired
the "auditor accounts" list and kept its two tables one release, so the audit
log could still name the auditors its `AUDITOR_*` rows refer to. This step
drops them and makes share-link expiry a database rule.

```
migration 20261203120000_drop_auditor_accounts_enforce_share_expiry
  DROP TABLE "AuditorPackAccess", "AuditorAccount"; DROP TYPE "AuditorStatus"
  UPDATE "AuditPackShare" SET "expiresAt" = … WHERE "expiresAt" IS NULL   (#6032's backfill, again)
  ADD CONSTRAINT "AuditPackShare_expiresAt_required" CHECK ("expiresAt" IS NOT NULL) NOT VALID
  DO $$ … VALIDATE only when no row offends, else RAISE WARNING $$
```

**Audit log.** `auditPersonRef` still recognises an auditor-list row (kind
`auditor`); `AuditLogRepository.resolvePeople` no longer looks it up, and the
page's Person cell comes from `auditPersonDisplay`, which reads
"Removed auditor list entry" for that kind (owner decision, 2026-12-03),
and label-or-id for everyone else.

**Share links.** `shareLinkExpired` (`src/lib/audit-share-expiry.ts`) is the
one rule: no expiry is expired. The two token readers (`getPackByShareToken`,
`addShareComment`) and the pack page's share list ask it; the "No expiry"
text is gone. The seed sets an expiry.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261203120000_drop_auditor_accounts_enforce_share_expiry/` | the drop, the backfill, the CHECK |
| `prisma/schema/{audit-workflow,enums,auth}.prisma` | the two models, the enum and their relations removed |
| `prisma/fresh-db-schema-drift.expected.sql`, `tests/guardrails/schema-drift-gate-runs-in-ci.test.ts` | the `AuditorAccount.emailHash` residue removed (96 → 95) |
| `src/app-layer/repositories/AuditLogRepository.ts`, `usecases/auditLog.ts`, `src/lib/audit/audit-person.ts`, `admin/audit-log/page.tsx` | the fixed label |
| `src/lib/mcp/tools/dashboard-redaction.ts` | the two names kept under `audits.view`, declared in `ACTIVITY_RETIRED_ENTITIES` |
| `src/lib/security/{pii-middleware,person-columns,classification}.ts`, `scripts/{encrypt-existing-data,backfill-encryption}.*` | the model's entries removed |
| `src/lib/audit-share-expiry.ts`, `usecases/audit-readiness/sharing.ts`, `audits/packs/[packId]/page.tsx`, `prisma/seed.ts` | expiry fails closed |

## Decisions

- **A CHECK, not `SET NOT NULL`.** The column stays optional in Prisma, so the
  client type, the drift residue and every caller are unchanged; NOT VALID
  then a conditional VALIDATE is the house shape that never fails
  `migrate deploy` on a row nobody here can see. After the backfill no row
  can offend.
- **Readers still treat NULL as expired.** The database refuses a new one; the
  rule in code covers a row that predates the CHECK, if the WARNING branch
  ever ran, and keeps the type honest.
- **The redaction names stay.** An entity in no list is shown to every
  principal (`activityEntityKey` → null), so dropping `AuditorAccount` and
  `AuditorPackAccess` would have exposed historical rows' entity, id and
  action to principals without `audits.view`. The guard's "no stale entries"
  check accepts a name only through `ACTIVITY_RETIRED_ENTITIES`, and only
  while it is neither a model nor a name `src` still writes.
- **One deploy is enough.** The app container migrates before it serves. Step
  16 removed every writer; this PR removes the last reader in the same
  release. The tables carried no trigger or view.
