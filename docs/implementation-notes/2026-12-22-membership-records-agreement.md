# 2026-12-22 — A membership records that the person joined

**Commit:** `fix(security): SCIM invites a person who already has an account`

## Design

Two rules, one column between them.

**Joining.** A workspace's identity provider may ask an existing account holder
to join; it does not make them a member. `POST /Users` for an account with no
tie to the workspace writes an invitation and answers a SCIM resource that says
`active: false`:

```
POST /Users ─┬ no account                         → account + ACTIVE membership
             ├ membership here, any status        → that membership, as before
             ├ ACTIVE in a sibling workspace      → ACTIVE membership
             │   (same organization)
             └ anybody else                       → TenantInvite (scimProvisionedAt)
                                                    id = the invitation's
   accepts the link ─→ redeemInvite ─→ ACTIVE membership, same SCIM id
   DELETE / active:false ─→ invitation withdrawn, same row and id kept
   active:true / POST again ─→ a new link on the same row
```

**Reach.** `TenantMembership.acceptedAt` records that the person joined by their
own act. An administrator's act that lands on the account (ending every session,
writing the global name) is allowed when it is set, or when the person belongs
to no other customer. Otherwise the act is limited to this workspace and says
so. `lib/auth/membership-agreement.ts` answers the question for all of them; the
data-subject register asks its first half in SQL, in the usecase's filter and in
the table's row policy.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261222110000_membership_records_agreement/` | `acceptedAt` on both membership tables (existing rows set), `scimProvisionedAt`, `recordedInTenantId`, the register's row policy |
| `src/lib/auth/membership-agreement.ts` | The one reader: how far an act may reach a person |
| `src/app-layer/usecases/scim-users.ts` | Decides who is a member, who is tied, who is invited |
| `src/app-layer/usecases/scim-invited-users.ts` | The invited person as a SCIM resource: read, change, withdraw, ask again |
| `src/app-layer/usecases/tenant-invites.ts` | The invitation writes for SCIM; which redemption records the person's act |
| `src/app-layer/events/scim-audit.ts`, `src/lib/scim/edition-role.ts` | Moved out of `scim-users.ts`, so both SCIM files share them |
| `src/app-layer/usecases/session-security.ts`, `org-tenants.ts` | Limit a revocation to the workspace's own sign-ins when the reach is not wider |
| `src/app-layer/usecases/dsar-register.ts` | The register's filter; records which workspace took the request |
| `src/lib/auth/oauth-email-trust.ts` | A claimed account loses the record |

## Decisions

- **The invitation row is the pending resource, not an INVITED membership.**
  `resolveTenantContext` refuses DEACTIVATED and REMOVED and would admit an
  INVITED row, and seat counts, assignee lists and the members page would each
  have had to learn that a row can exist without a member. An invitation is
  already none of those things, has a writer, an e-mail, an expiry and an
  acceptance page.
- **The SCIM id is the invitation's, and never changes.** An identity provider
  stores the id of the first answer. Handing out the account's user id before the
  person has joined would tell a workspace something about an account that is not
  its own, so the id is one the workspace made. The invitation is unique per
  address, so it survives withdrawal and renewal.
- **Same organization counts as a tie.** One customer runs its workspaces, and
  moving a colleague between them is what its directory is for. Holding only an
  organization membership does not count: that person has no workspace yet.
- **An earlier membership here counts, whoever ended it.** The row is this
  workspace's own record of the person. Only a removed member, whose row is gone,
  is asked again.
- **An invitation from SCIM is not redeemed by signing in.** That shortcut stands
  for a person here having typed the address. A directory sync has no such person.
- **Existing rows count as accepted.** Nothing changes for today's members. The
  value comes from a column default that is dropped in the same migration, so no
  row is rewritten and no trigger fires.
- **Existing requests take their workspace from the audit trail.** An account
  claim withdraws `acceptedAt`, and a request that named no workspace would then
  have left the register that has to answer it. Every recording wrote a
  `DSAR_REQUESTED` row, so the migration reads the workspace off it.
- **A claim runs before the sign-in's invitation is redeemed.** The other order
  withdrew the record of the workspace the person had just joined.
- **NULL is the safe value.** A writer that forgets the column, or a container
  still running the previous release, makes a member with the narrower reach. The
  person accepting an invitation adds the record later. An ACTIVE member cannot be
  invited, so an administrator deactivates them first.
- **SCIM creating the account does not record an agreement.** A directory made
  the account, not the person. While they belong nowhere else the second half of
  the rule gives an administrator the full reach, which is every ordinary
  provisioned employee; it narrows only once the person joins another customer.
- **A limited act is reported, not refused.** An administrator who signs
  somebody out needs to know that sign-ins elsewhere are still live, and that
  deactivating the membership is what ends the access here.
- **`recordedInTenantId` has no foreign key and is not named `tenantId`.** A
  request belongs to the person and outlives the workspace that took it.
