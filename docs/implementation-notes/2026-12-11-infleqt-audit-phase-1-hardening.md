# 2026-12-11 — Infleqt Audit 1H: Phase 1 hardening

**Commit:** see pull request for #6230

## Design

One suite, `tests/integration/edition-firm-isolation.test.ts`, builds two audit
firms with two clients each, plus an Inflect Compliance organization, through
the real usecases (`createTenantUnderOrg`, `assignStaffToClient`), and asks the
database-backed gates: `getOrgServerContext` for a firm's console and
`getTenantServerContext` for a client's workspace. It proves:

- one firm reaches none of the other's console, workspaces, team panels or
  records (an evidence request in another client is neither listed nor copied
  forward);
- a staff auditor reaches only the clients they are on, in the workspace gate
  and the Clients list, and loses a client the moment they are taken off;
- the last firm owner and each client's last Owner hold, in the usecases and
  in the database trigger;
- decision 41, below.

Writing it found a gap: a partner or manager who opened a client holds its
Owner row untagged (`provisionedByOrgId` unset), so leaving the firm, which
removes only the firm's tagged rows, left them able to open that client. The
owner chose a handover (decision 41):

```
removeOrgMember (audit firm), in its transaction, after the fan-in and the staff release:
   handOverLeaverClientOwnership(tx, org, leaver, remover)
      leaver's untagged OWNER rows in the firm's clients, by tenant id
      remover is the leaver → 409 CLIENT_OWNERSHIP_NEEDS_HANDOVER
      per client: lockTenantOwners → count other ACTIVE owners
         none → remover's ACTIVE row becomes OWNER, untagged
                (no ACTIVE row → 409 CLIENT_OWNERSHIP_NEEDS_HANDOVER;
                 a row carrying a custom role → 409 BUILT_IN_SCOPE_ROLE_CARRIES_NO_CUSTOM_ROLE)
         delete the leaver's OWNER row
after commit: FIRM_CLIENT_OWNERSHIP_HANDED_OVER on each client's trail
```

## Files

| File | Role |
| --- | --- |
| `src/app-layer/usecases/firm-client-team.ts` | `handOverLeaverClientOwnership` |
| `src/app-layer/usecases/org-members.ts` | Calls it in an audit firm's removal; per-client audit rows; `handedOver` on the result |
| `src/app-layer/jobs/dsar-erasure-workspaces.ts` | The new action is a removal row naming the subject |
| `messages/*.json`, `src/data/error-i18n/bg.json` | The action's label; the refusals in Bulgarian |
| `tests/integration/edition-firm-isolation.test.ts` | The suite |

## Decisions

- **Promote, then delete, under the client's owner lock.** The count runs after
  the lock (#5388), the promotion lands before the delete, so the
  `tenant_membership_last_owner_guard` trigger never sees a client with no
  Owner. Locks are taken in tenant-id order after the organization's lock,
  the order every other path uses.
- **The remover's row stops being the firm's.** A promoted fan-out row keeps
  `provisionedByOrgId` and the next fan-in (the remover leaving or being
  demoted) would delete a client's only Owner, which the trigger refuses. The
  promoted row is untagged, so it is a handover the next leaving reaches.
- **Promote only where needed.** Where another ACTIVE Owner remains, the
  leaver's row goes and nobody is promoted (`promoted: false`, and the audit
  row's `newOwnerUserId` is null).
- **Refuse rather than invent an owner.** Self-removal, or a remover with no
  ACTIVE membership in the client, refuses the whole removal and writes
  nothing. So does a remover whose row carries a custom role: an Owner holds
  none, and every other promotion to Owner refuses rather than clearing it, so
  the handover never writes `customRoleId`. Creating a membership for the remover would be a new membership
  creation path (`no-auto-join`).
- **A removal row for DSAR.** The handover deletes the leaver's membership, so
  its tenant row names them (`detailsJson.targetUserId`) and its action is in
  `TARGET_RECORD_ACTIONS`, as #5940 requires of every removal.
- **Audit firms only.** A Compliance organization's removal is unchanged, and
  the suite asserts it.
- **What this does not change.** Demoting a partner to staff, and a leaver's
  untagged non-Owner rows in a client (an ex-owner who handed over by hand),
  are as before; decision 41 is about leaving with ownership.
