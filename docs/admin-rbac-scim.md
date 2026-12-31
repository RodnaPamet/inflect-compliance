# Admin, RBAC & SCIM — Operational Guide

## Admin Information Architecture

```
/t/[tenantSlug]/admin
├── Audit Log (default tab)
├── Policy Templates
├── Members & Roles    → /admin/members
├── Roles & Access     → /admin/rbac
├── Billing            → /admin/billing
├── SSO & Identity     → /admin/sso
├── SCIM Provisioning  → /admin/scim
└── Security & MFA     → /admin/security
```

All admin pages require `canAdmin` permission (ADMIN role on `TenantMembership`).

## Member Management

### Invite a Member
1. Navigate to **Members & Roles**
2. Enter email address and select role
3. Click **Send Invite**

### Change a Member's Role
1. Open **Members & Roles**
2. Click the role dropdown next to the member
3. Select the new role

**Safety**: The last ADMIN cannot demote themselves.

### Remove/Deactivate a Member
1. Open **Members & Roles**
2. Click the action menu → **Deactivate**
3. Member's status changes to DEACTIVATED

Deactivated members lose access. Their historical records (audit entries, task assignments, evidence reviews) remain intact.

## Roles

| Role | Permissions |
|------|------------|
| **ADMIN** | Full access: member management, settings, billing, SSO, SCIM |
| **EDITOR** | Create/edit resources (controls, risks, evidence, policies) |
| **AUDITOR** | Read-only + audit cycle management |
| **READER** | Read-only access to tenant resources |

## SSO Configuration

Navigate to **SSO & Identity** (`/admin/sso`).

### Supported Protocols
- **OIDC** — Okta, Azure AD, Google Workspace, Auth0
- **SAML 2.0** — Any SAML-compliant IdP

### Enforcement
- **Disabled**: SSO available but not required
- **Enabled**: SSO available for configured email domains
- **Enforced**: All non-admin users must use SSO (break-glass: admins with local password can bypass)

## SCIM 2.0 Provisioning

### Endpoints

| Endpoint | Methods | Purpose |
|----------|---------|---------|
| `/api/scim/v2/ServiceProviderConfig` | GET | SCIM capabilities (public) |
| `/api/scim/v2/Users` | GET, POST | List/create users |
| `/api/scim/v2/Users/:id` | GET, PATCH, PUT, DELETE | User CRUD |
| `/api/scim/v2/Groups` | GET, POST | List/create groups |
| `/api/scim/v2/Groups/:id` | GET, PATCH, PUT, DELETE | Group CRUD + membership |

`POST /Groups` requires an `externalId` and it must be an opaque identifier —
no whitespace, 6-255 chars of `[A-Za-z0-9._:@|-]`. It is NOT required to be a
UUID: Okta group ids look like `00g1a2b3c4D5E6f7g8h9`, and requiring a UUID
would 400 every non-Entra IdP this page advertises. Format is not the control
either way — a single-token display name is indistinguishable from an opaque
id by shape. What protects this value is that it is what the group → role
mappings (`TenantEntraGroupMapping.aadGroupId`) are joined on, that the role
ceiling clamps whatever a mapping resolves to, and that there is no fall-back to
`displayName`.

A Group resource's `members` are projected from the members IC actually
resolved (via `UserIdentityLink`), reported as this service provider's own User
ids. Pushed member values that matched no identity link do not appear. A person
who has been invited and has not joined has no identity link, so a push naming
them is a `400`, as it is for anybody without one: it neither adds them nor
changes the role they were invited at.

### Setup
1. Navigate to **SCIM Provisioning** (`/admin/scim`)
2. Click **Generate Token** and copy the token (shown once only)
3. Configure your IdP's SCIM connector:
   - **Base URL**: The SCIM endpoint shown on the page
   - **Auth**: Bearer token (HTTP header)
   - **Operations**: Create, Update, Deactivate

### Token Rotation
1. Generate a new token
2. Update your IdP with the new token
3. Revoke the old token

A token goes on working when the person who made it leaves, so rotate it then. The
page names who made each token (`TenantScimToken.createdByUserId`, recorded since
2026-12-29) and says when they have left.

### Role Mapping

| SCIM Role Value | Local Role | Status |
|----------------|------------|--------|
| `reader` | READER | ✅ Default |
| `editor` | EDITOR | ✅ Allowed |
| `auditor` | AUDITOR | ✅ Allowed |
| `admin` | — | ⛔ Blocked |
| `owner` | — | ⛔ Blocked |

**ADMIN and OWNER cannot be assigned via SCIM.** They must be set by an existing
admin in the product.

The allow-list above is `SCIM_ASSIGNABLE_ROLES` in `src/lib/scim/roles.ts`, and
it is the ONLY copy. It also bounds the **Groups** path, which resolves roles
through the Entra group → role mappings (`/admin/entra`), where ADMIN *is* a
legal mapping target for the sign-in path. A pushed SCIM group whose
`externalId` matches an ADMIN mapping therefore assigns nothing; if the same
user also matches an EDITOR mapping, EDITOR is applied — the ceiling clamps the
resolution rather than voiding it.

A mapping may also give a role in the PM module (Islestone;
`TenantEntraGroupMapping.pmRole`, applied by
`usecases/module-roles-from-groups.ts`). A push has a ceiling of its own there:
`SCIM_GROUP_PM_ROLES`, MEMBER and VIEWER. A mapping to the module's ADMIN waits
for the person's next Microsoft sign-in. A push also takes such a role away when
the person leaves the group, but decides nothing while some mapped group is not
one the provider pushes, because it cannot know who is in it. A role given by
hand on `/admin/members` is never changed by a group.

### A person who already has an account

`POST /Users` for an address nobody has registered creates the account and an
ACTIVE membership, and answers `201` with `active: true`. For an address that
belongs to an existing account the answer depends on whether the person is
already tied to the workspace:

| The person | What `POST /Users` does |
|---|---|
| Is a member here | Answers `200` with the member |
| Was a member here before (the membership row is still there) | Reactivates the membership |
| Is an ACTIVE member of another workspace of the **same organization** | Adds them here, ACTIVE |
| None of these | **Invites them.** No membership is made |

The last case is decided in `usecases/scim-users.ts` and carried out in
`usecases/scim-invited-users.ts`. The person gets the ordinary invitation e-mail
and joins by opening its link and accepting; signing in alone does not accept it.
Until then:

- the answer is `201` with `active: false`. Its `id` is the invitation's, and it
  stays the person's SCIM id after they join, so the identity provider goes on
  addressing them by the id it stored. The person's own user id is accepted too
  once they are a member;
- the answer holds what this request sent and nothing from the account. A name is
  answered back and not kept, and later reads show the address in its place;
- `GET /Users/:id`, the listing and `filter=userName eq "…"` all find the person,
  with `active: false`. Once they accept, the same id answers `active: true`;
- they join at the role SCIM sent, else READER. A later role change moves the role
  on the invitation;
- `DELETE` or `active: false` withdraws the invitation (`204`, or the resource),
  and its link stops working. `active: true`, or another `POST`, sends a new one
  under the same id. So does either of them after an invitation has expired (7
  days). While one is in force, repeating the request sends nothing;
- an invitation an administrator already sent to that address stands as it is, at
  its role. SCIM can withdraw one only for a role it may assign, so one for ADMIN
  is a `403` (`mutability`);
- at most five invitations a day go to one address; the next is a `429`. A
  withdrawal that meets the person accepting at the same moment is a `409`, and
  the next sync decides from the membership.

An identity provider that reads `active` back can show such a person as out of
step until they accept. That is the state, not an error: they are not a member.

### Protected memberships

SCIM does not modify a membership whose role it could not itself have assigned
— ADMIN and OWNER. That covers the status writes as well as the role writes:

| SCIM operation against an ADMIN/OWNER membership | Result |
|---|---|
| `DELETE /Users/:id` | `403` (`scimType: mutability`), nothing written |
| `PATCH active=false` (a real transition) | `403`, nothing written |
| `PUT` with a status change | `403`, nothing written |
| `PUT` or `PATCH` of a profile field (display name) | Succeeds; the profile write is **silently skipped**, like the role write. `User.name` is on the GLOBAL user row, so performing it would let one tenant's SCIM token rename another tenant's administrator. Skipped rather than `403` so a routine IdP sync cycle does not fail for every admin. The same write is skipped for a member of any role who has not joined the workspace themselves and also belongs to another customer (see "How far an administrator's act reaches" in `docs/epic-1-access-control.md`) |
| `POST /Users` re-creating a deactivated one | Reactivation skipped; the response reports the membership's real status |
| Any role change (Users or Groups path) | Silently skipped |

Deactivating an administrator is a privileged act, so it belongs to a session in
`/admin/members`, not to a bearer token. A `PATCH active=true` that changes
nothing is *not* refused — a full IdP sync re-pushes it every cycle.

### Deactivation Behavior
- SCIM `DELETE` or `PATCH active=false` → membership `DEACTIVATED`; for a person
  who has been invited and has not joined, the invitation is withdrawn
- User loses tenant access immediately
- What a person was given beyond their role is cleared with the membership, in
  the same transaction: `restrictedAccess`, `lineOfDefence` and their
  `TenantModuleRole` rows. The audit row names what was cleared
  (`detailsJson.standingCleared`), and reactivation brings none of it back. If
  the person owned an auditor agent, each ACTIVE one raises an independence
  finding (`usecases/membership-standing.ts`)
- The API keys, shared audit pack links and other links the person made here stop,
  in the same transaction and for good; SCIM tokens and device tokens go on
  (`usecases/leaver-access.ts`; audit row `MEMBER_KEYS_AND_LINKS_STOPPED`). A push
  that repeats itself about somebody already deactivated stops nothing: what they
  still have is listed on `/admin/members`, and their keys on `/admin/api-keys`.
  Nobody saw a dialog, so the workspace's Owners and Admins are told by a bell when
  anything stopped (`SCIM_KEYS_AND_LINKS_STOPPED`, `notifications/scim-deprovision.ts`)
- Historical records preserved (audit trail, task ownership, evidence)
- Re-provisioning the same user reactivates their membership — unless it is a
  protected membership (see above). A member who was **removed** on
  `/admin/members` has no membership left to reactivate, so re-provisioning them
  sends an invitation, unless they work in another workspace of the organization
- An **AI_ADMIN** membership is not protected from a status write: the
  directory deactivates one as it does an EDITOR, so a leaver loses the agent
  keys at once (owner decision, 2026-10-18). Because only an OWNER deactivates
  one on `/admin/members`, each such deprovision — `DELETE`, `PATCH active=false`
  or `PUT` with `active: false`, taking the membership from ACTIVE to
  DEACTIVATED — puts a bell notification in front of every ACTIVE OWNER, naming
  the person and the directory and linking to the members page (owner
  decision, 2026-10-25; `notifyOwnersOfScimAiAdminDeprovision`). A retry of the
  same deprovision notifies nobody twice. The notification is best-effort: the
  deprovision is committed and answered whether or not it is sent

### Audit Events

**Users-path** operations emit structured audit events. **The Groups path emits
none** — `src/app-layer/usecases/scim-groups.ts` contains zero
`appendAuditEntry` / `emitScimAudit` calls, so a group create, member add or
member removal leaves no audit row, even though a member change can alter a
user's role through the mapping engine. That is a known gap, not a description
of current behaviour, and it is tracked with the wider point that SCIM
*refusals* are audit-invisible too (`assertScimMayWrite` emits a `logger.warn`
where `requirePermission` writes a hash-chained `AUTHZ_DENIED` row).

The Users-path events are:
- `SCIM_USER_CREATED`
- `SCIM_USER_UPDATED`
- `SCIM_USER_DEACTIVATED`
- `SCIM_USER_REACTIVATED`
- `SCIM_USER_INVITED` and `SCIM_USER_INVITE_WITHDRAWN`, on the invitation
  (`entity: TenantInvite`). They name the invitation, never the address. A role
  changed before the person joins is a `SCIM_USER_UPDATED` on the invitation. The
  person's own `MEMBER_INVITE_ACCEPTED` records the join
