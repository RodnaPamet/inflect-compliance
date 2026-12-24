# 2026-12-22 — A grant never exceeds the person making it

**Commit:** `fix(security): nobody grants a role, a permission or a key scope they do not hold`

## Design

One rule: nobody hands out, to anyone including themselves, authority they do
not hold. Creating, changing and assigning a custom role already answered to it
(`assertGrantWithinOwnAuthority`). A built-in role, a cleared custom role and an
API key's scopes did not, although each puts permissions in somebody's hands and
a custom role can give an ADMIN less than ADMIN has.

`src/app-layer/policies/role-grant.policies.ts` is the rule as a policy:

```
grantBeyondHolder(ctx, granted, alreadyHeld?)
  = keys in granted, masked by the workspace's modules,
    that ctx.appPermissions lacks
    and that alreadyHeld does not already give the person receiving it
```

`assertMayGrant` and `assertMayGrantBuiltInRole` refuse a non-empty answer with
the refusal a custom-role write already gave: 403,
`CUSTOM_ROLE_GRANT_EXCEEDS_HOLDER`, the keys in `details.exceeded`.

An API key is issued by a person only (`NOT_A_PERSON`, audited), and then only
with scopes whose permissions that person holds.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/policies/role-grant.policies.ts` | the rule, asked by every writer below |
| `src/app-layer/usecases/custom-roles.ts` | clearing a custom role, deleting one members carry, restoring one by re-invitation |
| `src/app-layer/usecases/tenant-admin.ts` | the members-page role change |
| `src/app-layer/usecases/tenant-invites.ts` | an invitation |
| `src/app-layer/usecases/access-review.ts` | a member campaign's MODIFY, when recorded and at the close |
| `src/app-layer/usecases/entra-group-mappings.ts` | a group mapping created, moved to another role or raised in priority |
| `src/app-layer/usecases/api-keys.ts` | who creates a key, and what it may carry |
| `scripts/flue-enable-tenant.ts` | its `key` step says what a person creates; it no longer issues a key |

## Decisions

- **Judge what the change adds.** Comparing the whole new role with the caller
  would refuse a narrowed administrator every demotion, which is the direction
  that takes authority away. So the permissions the person already has are left
  out: their custom role's when it is being cleared, their built-in role's when
  that is being changed.
- **Mask both sides with the workspace's modules.** A request's own set has a
  module's keys switched off where the workspace does not hold it, while
  `getPermissionsForRole` carries them switched on. Unmasked, an ordinary ADMIN
  of a workspace without CRM could invite nobody.
- **No exception list for API-key scopes.** Every scope the API offers, `*`
  included, maps to permissions a built-in ADMIN holds, so an ADMIN issues any of
  them. A test asks this of every scope, so a future scope outside ADMIN's set is
  noticed when it is added.
- **A campaign is asked twice.** The person recording a decision and the person
  closing the campaign can differ, and either can lose a permission in between.
  The close judges the member's access as it is then, and refuses the whole close
  as its other rules do.
- **Raising a mapping's priority counts as a grant; lowering does not.** A raised
  mapping gives its role to people another mapping decided. Re-prioritising a
  different mapping stays ungated, as it was, because its effect on a person is
  not attributable to one row.
- **AI_ADMIN keeps its exemption.** Anybody who manages members may clear a
  legacy custom role from an AI admin: that is a repair of a row the database no
  longer lets anybody write.
- **Writers with another authority behind them do not ask**: the platform
  operator, an organization's fan-out and client teams, SCIM and SSO within their
  fixed ceilings, the Entra sync (it applies mappings already judged) and
  redemption (judged when the invitation was sent).
  `tests/unit/built-in-role-grant-writers.test.ts` lists each with its reason.
