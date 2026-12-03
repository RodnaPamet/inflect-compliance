# 2026-12-03 — External auditor invitations and grant writer (auditor step 15a, #6044)

## Design

Step 12 shipped `EXTERNAL_AUDITOR` with no writer. Steps 13 and 14 gave it a grant to read and pages to read it with. This step adds the writer: an invitation from the External auditors pane, written with its grant.

```
POST /admin/external-auditors          inviteExternalAuditor (one tx)
  ├─ writeExternalAuditorInviteInTx    tenant-invites.ts: TenantInvite role=EXTERNAL_AUDITOR
  └─ ExternalAuditorGrant(inviteId)    + areas + cycles
        │  email: the shared invite budget and sender
        ▼
redeemInvite / redeemPendingInvitesByEmail
  └─ finalizeInviteRedemption (one tx): grant live? → membership upsert → grant.membershipId = m, inviteId = null
        ▼
getExternalAuditCtx → resolveExternalAuditAuthority(membershipId)   (Step 13, unchanged)
```

- `PUT …/:grantId` replaces the areas and cycles and sets the scope and expiry.
- `POST …/:grantId/revoke` stamps `revokedAt`, and revokes a pending invitation with it.
- `PUT …/template` upserts the tenant's default.
- `GET` returns every grant with its state, the cycles a grant may name, and the template.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/usecases/external-auditors.ts` | the pane's usecase: list, invite, change, revoke, template |
| `src/app-layer/usecases/tenant-invites.ts` | `writeExternalAuditorInviteInTx`, `revokePendingInviteInTx`; redemption attaches the grant; member invites never replace a pending External auditor invitation |
| `src/app-layer/schemas/external-auditor.schemas.ts` | request bodies |
| `src/app/api/t/[tenantSlug]/admin/external-auditors/**` | four routes, `admin.members` |
| `src/app/api/t/[tenantSlug]/admin/_lib/create-invite-handler.ts` | the invite budget and email split out, so every invite route shares them |
| `tests/guards/external-auditor-grant-single-write-seam.test.ts` | the grant tables have two writers |

## Decisions

- **Revoking stamps the grant and nothing else** (owner decision 2026-12-03). The membership stays ACTIVE and its pages say nothing has been shared. A revoked grant is final: re-inviting an ACTIVE member is refused, so access comes back by removing the member and inviting again. Access stops at once either way, because the grant is read on every request.
- **The role never travels through `createInviteToken`.** Its writers' list still refuses the role, so the members page cannot invite an External auditor without a grant. The pane's usecase calls a separate writer whose only caller it is; the census test holds both facts.
- **Redemption refuses an ACTIVE member** instead of consuming the invitation and leaving the role alone, as a member invite does (#5318). An External auditor invitation on an ACTIVE member would otherwise leave a live grant pointing at nobody. The sign-in auto-redemption skips such an invitation before its claim, so it is not spent.
- **A pending invitation for one kind never replaces the other.** The `(tenantId, email)` unique key makes an invite a single row, and a member invite overwriting an External auditor invitation would keep its grant. A re-issued invitation drops any grant its earlier, closed self carried.
- **An earlier membership in an OWNER-managed role** (OWNER, AI_ADMIN) is re-invited as an External auditor only by a holder of `admin.owner_management`, the members page's rule for moving one out of that role.
- **The expiry is at most a year out**, matching the template's 1–365 days. The deadline is checked in the usecase, because it depends on the clock.
- **No migration.** The tables, CHECKs and RLS shipped in Step 13, and `app_user` already writes them. Ownership of the grant is checked in code and by the seam guard.
