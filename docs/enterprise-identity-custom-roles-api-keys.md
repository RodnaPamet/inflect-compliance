# Enterprise Identity: Custom Roles & API Keys

> Epic 21 — Tenant-scoped RBAC customization and machine-to-machine authentication.

## Architecture Overview

```
                    ┌──────────────────────────────┐
                    │       Request Arrives         │
                    └──────────────┬───────────────┘
                                   │
                          Authorization: Bearer ...?
                                   │
                    ┌──────── iflk_ prefix? ────────┐
                    │                                │
                    ▼                                ▼
            API Key Auth                      Session Auth
            ┌────────────┐                  ┌──────────────┐
            │ Hash lookup │                 │ NextAuth JWT  │
            │ Expiry chk  │                 │ + Membership  │
            │ Revoke chk  │                 │   resolution  │
            │ Scope map   │                 │ + Custom role  │
            └─────┬──────┘                  │   resolution  │
                  │                         └──────┬───────┘
                  │                                │
                  ▼                                ▼
            ┌──────────────────────────────────────────┐
            │            RequestContext                 │
            │  userId, tenantId, role, appPermissions  │
            │  apiKeyId?, apiKeyScopes?                │
            └──────────────────────────────────────────┘
```

## Custom Roles

### Model

| Field | Type | Purpose |
|-------|------|---------|
| `id` | CUID | Primary key |
| `tenantId` | FK → Tenant | Tenant isolation |
| `name` | String | Human-readable label |
| `description` | String? | Optional description |
| `baseRole` | Role enum | Fallback role for base permissions |
| `permissionsJson` | Json | Full `PermissionSet` blob |
| `isActive` | Boolean | Soft-delete flag |

### Permission Resolution

```
If membership.customRoleId is set AND customRole.isActive:
  → parsePermissionsJson(customRole.permissionsJson, customRole.baseRole)
Else:
  → getPermissionsForRole(membership.role)
```

**Fallback guarantee**: `parsePermissionsJson` falls back to `baseRole` defaults
for any missing or malformed fields in the stored JSON. This means a partially
corrupted `permissionsJson` never produces a `null` or empty permission set.

### Which memberships may carry one

Because a custom role REPLACES the membership's permissions, an OWNER or
`AI_ADMIN` membership never carries one (`BUILT_IN_SCOPE_ROLES` in
`src/lib/roles.ts`; #3720 and #3699). Assigning one to such a membership is
refused for every caller, and a member who carries one is not promoted into
either role until it is removed: 409, `BUILT_IN_SCOPE_ROLE_CARRIES_NO_CUSTOM_ROLE`.
Clearing a legacy one from an OWNER is an OWNER's change (403 for an ADMIN,
`CLEARING_OWNER_CUSTOM_ROLE_IS_OWNER_TIER`). The database enforces the same rule
with the CHECK `TenantMembership_built_in_scope_role_no_custom_role`.

For the same reason a custom role is never built on either role: a membership
carrying a custom role resolves to the role's base, so one based on OWNER would
make every carrier an OWNER. The usecases accept ADMIN, EDITOR, AUDITOR and
READER as a base, and the database enforces it with the CHECK
`TenantCustomRole_base_role_not_built_in_scope` (#3734). A legacy row built on
OWNER or `AI_ADMIN` can be edited to a valid base, or deleted: the soft delete
moves its base to READER in the same write.

Custom roles are assigned on the members page only, under its grant check. An
access-review MODIFY sets a built-in role only: one naming a custom role is
refused at submission and at close (`CAMPAIGN_MODIFY_SETS_NO_CUSTOM_ROLE`,
#3727), and an executed MODIFY clears any custom role the member carried.

### Nobody grants what they do not hold

Creating, changing or assigning a custom role is refused when it holds a
permission its author does not (403, `CUSTOM_ROLE_GRANT_EXCEEDS_HOLDER`, naming
the permissions in `details.exceeded`). Two other grants answer to the same rule
and give the same refusal, through `src/app-layer/policies/role-grant.policies.ts`:

- **A built-in role**: the members page, an invitation, an access-review MODIFY
  (when it is recorded and again when the campaign closes) and an Entra group
  mapping. It matters for a caller whose own custom role holds less than ADMIN.
- **Clearing a custom role**, one's own included, and deleting a role members
  carry: each carrier falls back to the built-in role under it.

Only what the change adds is judged, so a demotion, or clearing a role that gave
more than the built-in one, is never refused by it. A module's keys count only
where the workspace holds the module. A built-in OWNER or ADMIN hands out every
role they could before, and the OWNER-tier rules are asked first.

### PermissionSet Shape

`PermissionSet` and its companion `PERMISSION_SCHEMA` live in
[`src/lib/permissions.ts`](../src/lib/permissions.ts), which is the single
source of truth for the domain list and each domain's actions. **Read the
type there — this document deliberately does not restate it.**

An enumeration copied into prose merges cleanly and drifts silently: the copy
that used to sit here was four domains and five actions behind the type by the
time #2225 measured it, and nothing in CI could have noticed, because a
markdown table is not type-checked. `PERMISSION_SCHEMA` is exported precisely
so that callers — the custom-role editor's permission grid, the API-key scope
map, and any future surface — enumerate it rather than re-declaring it.

All fields are `boolean`. Validated on write by `validatePermissionsJson()`,
merged over the base role's defaults on read by `parsePermissionsJson()`.

### What a switched-off domain closes

A usecase of a domain that has keys asks that domain's key, not only the base
role's coarse read or write tier: the list, the detail, every sub-read, export
and bulk verb, over the tenant routes, the flat `/api/...` routes and the server
pages alike. Where a page of one domain lists records of another, those names
are left out for somebody without the other domain's view key. The counts on the
composed dashboards stay for every reader. An API key follows its scopes the
same way: deleting, restoring or purging a record takes `admin:write` and the
record's own write scope.

### Backward Compatibility

- The existing `Role` enum (`ADMIN`, `EDITOR`, `AUDITOR`, `READER`) is unchanged.
- `TenantMembership.role` remains the default/fallback field.
- `TenantMembership.customRoleId` is **nullable** — `null` = use enum role.
- Existing memberships without a custom role behave exactly as before.
- Deleting a custom role sets `customRoleId = null` on all affected memberships
  (via `SetNull` referential action), restoring enum role behavior.

### Admin Management

- **Page**: `/admin/roles`
- **Operations**: Create, edit (name/description/permissions), soft-delete
- **UI**: Checkbox-based permission grid editor — prevents malformed JSON
- **Presets**: "Load from ADMIN/EDITOR/AUDITOR/READER" to start from known-good sets

---

## API Keys

### Model

| Field | Type | Purpose |
|-------|------|---------|
| `id` | CUID | Primary key |
| `tenantId` | FK → Tenant | Tenant isolation |
| `name` | String | Human-readable label (e.g. "CI/CD Pipeline") |
| `keyPrefix` | String | First 13 chars for identification (e.g. `iflk_a1b2c3d4`) |
| `keyHash` | String | SHA-256 hex digest — **never stores plaintext** |
| `scopes` | Json | Array of scope strings |
| `expiresAt` | DateTime? | Optional expiry — `null` = no expiry |
| `revokedAt` | DateTime? | Non-null = permanently revoked |
| `lastUsedAt` | DateTime? | Updated on each successful auth |
| `lastUsedIp` | String? | Client IP of last auth |
| `createdById` | FK → User | Audit trail — who created the key |
| `agentId` | FK → RegisteredAgent? | The registered agent the key acts for, if any. A bound key is refused at REST and at `/api/mcp` while that agent is killed or not ACTIVE |
| `maxAutonomyLevel` | Int? | The autonomy ceiling an agent-bound key carries into the MCP funnel |
| `requiresTokenExchange` | Boolean | Set at creation, never changed (#5004): the key reaches MCP tools only through an exchanged token (see below) |

### Key Lifecycle

```
1. A person creates the key via UI (a key, an agent or a job is refused: 403
   NOT_A_PERSON, with an AUTHZ_DENIED row)
   → A scope granting a permission its creator lacks is refused
     (CUSTOM_ROLE_GRANT_EXCEEDS_HOLDER); a built-in ADMIN holds what every
     scope grants
   → generateApiKey() produces plaintext + SHA-256 hash
   → Hash stored in DB, plaintext returned ONCE to the UI
   → The maker's own ACTIVE membership is held while the row is written
   → UI shows plaintext in a copy-once warning box

2. Machine uses key
   → Authorization: Bearer iflk_...
   → verifyApiKey() hashes the token, looks up by keyHash
   → Checks revokedAt, expiresAt
   → Builds RequestContext with scopes

3. Admin revokes key, or its maker's membership of the workspace ends
   → Sets revokedAt = now(); final, also when the maker comes back
   → All future auth attempts fail immediately
   → An evidence ZIP import the key queued is refused when the worker runs it
```

### Key Format

```
iflk_ + 48 hex chars = 53 chars total
       └─ 24 bytes of crypto.randomBytes = 192 bits of entropy
```

**Why SHA-256 (not bcrypt)?** API keys have 192 bits of entropy — far above
the brute-force threshold. SHA-256 is deterministic (needed for DB lookup)
and fast. bcrypt/argon2 are designed for low-entropy passwords.

### Scope Model

Scopes use the format `resource:action`:

| Scope | Effect |
|-------|--------|
| `*` | Full access (all resources, all actions) |
| `controls:*` | All actions on controls |
| `controls:read` | controls.view |
| `controls:write` | controls.create, controls.edit |
| `evidence:read` | evidence.view, evidence.download |
| `evidence:write` | evidence.upload, evidence.edit |
| `policies:admin` | policies.approve |
| `admin:write` | admin.manage, admin.members, admin.sso, admin.scim |
| `crm:read` / `:write` / `:admin` | CRM's records and CRM's section of the admin console. Finance, marketing, the inbox, fulfilment and quote approval are in no scope: they are a person's |
| `erp_accounting:read` / `:write`, `erp_inventory:read` / `:write` | ERP's books, and ERP's stock and purchasing. They open the routes of that area under `/erp/`; bank, payments, cash and people records are a person's, and so is every approval |
| `processes:read` | No REST permission. It is the resource scope of the MCP tool `propose_process_map` (#5055): a propose key carries it so it never needs `processes:write`, which would let it overwrite maps over REST |
| `pm:read` | Islestone's configuration in the PM module's public API: projects, teams, statuses, types, labels, cycles, members |
| `pm_work_items:read` / `:write` / `:delete`, `pm_comments:write` | Work items in the PM module's public API; see below |
| `mcp:read` / `mcp:propose` | Capability scopes for `/api/mcp`: they set no permission flag. `mcp:read` admits the read tools, `mcp:propose` the propose-not-commit tools; each tool still needs its own resource scope |

`VALID_SCOPES` in `src/lib/auth/api-key-auth.ts` is the full list; the table
above is the shape, not the inventory. Two scopes are granted only by their
own name — `admin:agent_registry_view` and `audits:workpaper_view` — and no
`*` or `<resource>:*` key carries them (`WILDCARD_EXCLUDED_ACTIONS`).

### Module scopes and project limits

A module with roles of its own (PM, Islestone) has its own closed list of
scopes (`src/lib/modules/pm/contract/api-keys.ts`). They work differently from
the rest:

- **Named one by one.** There is no `pm:*`, and `*` carries none of them.
- **Never more than the person who made the key.** The key holds what its scopes
  name AND what its creator's role in the module holds at that moment
  (`src/lib/auth/api-key-modules.ts`). A narrower role narrows the key at its
  next request; a creator who leaves the workspace ends it there.
- **Made by a person.** A key cannot make one, a key bound to an agent cannot
  hold one, and a scope the maker's own role lacks is a 400 (`SCOPE_NOT_HELD`).
- **One door.** The key reaches `/api/t/<slug>/pm/v1/…` and no other path of the
  module, whatever its scopes (`api-key-path-scope.ts`, reason
  `module_public_api_only`).
- **Limited to projects, if asked.** `moduleLimits: { PM: { projectIds: [...] } }`
  names up to 50 projects the maker sees. It is set when the key is made; to
  change it, make another key. A project that is deleted only shrinks what the
  key sees, and a key whose projects are all gone sees none.

### MCP keys and the exchanged token

A key with an MCP scope can be traded at `POST /api/mcp/token` (RFC 8693
token exchange) for a short-lived `ifxt_` access token naming an audience:
up to 32 MCP tool names, or `mcp:resources`. The token lives five minutes by
default and fifteen at most, the exchange runs the same credential, scope,
registration and tool-allowlist checks as `/api/mcp`, and `/api/mcp` refuses
the token at any tool outside its audience, so an exchange only ever narrows.
The route takes `API_KEY_CREATE_LIMIT`, the budget minting a key takes.

A key created with `requiresTokenExchange` (offered only when the key holds an
MCP scope; a request without one is a 400) is refused when presented directly
at `/api/mcp`: a 403 with an `AUTHZ_DENIED` row (gate `token_exchange_required`),
after the per-key budget and before the registration gate. Its exchanged token
is admitted, and it starts no agent run, because a run's tool calls carry no
audience. REST routes are unaffected. To move a key in or out of the
requirement, re-issue it.

### Scope Enforcement

```
Request authenticated via API key?
  ├─ Yes → enforceApiKeyScope(ctx, resource, action)
  │        └─ Checks ctx.apiKeyScopes against requested resource:action
  │        └─ Throws 403 if scope not granted
  └─ No  → Normal user permission checks (no scope enforcement)
```

**Key principle**: API key scopes are *in addition to* the PermissionSet check.
The RequestContext's `appPermissions` is derived from scopes, so both checks
align. `enforceApiKeyScope` provides a clear, auditable enforcement point.

### Admin Management

- **Page**: `/admin/api-keys`
- **Operations**: Create, list, revoke (no edit — immutable after creation)
- **Copy-once**: Plaintext key shown in amber warning box with show/hide toggle
- **Scope picker**: Visual checkbox grid grouped by resource
- **Expiry presets**: 30d, 90d, 180d, 1y, or no expiry

---

## Auth Coexistence

| Aspect | Session Auth | API Key Auth |
|--------|-------------|-------------|
| **Token** | JWT cookie (NextAuth) | `iflk_...` bearer token |
| **Identity source** | User → TenantMembership | TenantApiKey.createdById |
| **Permission source** | Custom role or enum role | Scopes → PermissionSet |
| **MFA** | Enforced per tenant policy | Not applicable (M2M) |
| **Revocation** | sessionVersion increment | revokedAt timestamp |
| **Tenant isolation** | Membership FK | TenantApiKey.tenantId FK |
| **Detection** | `ctx.apiKeyId === undefined` | `ctx.apiKeyId !== undefined` |

**No leakage**: API key auth constructs an entirely fresh `RequestContext`
from the key's stored data. It never touches session/JWT state or membership
tables, preventing any cross-path permission inheritance.

---

## Rollout Notes

### Migration Safety

1. **TenantCustomRole**: Zero-downtime. No existing tables modified.
   New nullable FK on TenantMembership with `SetNull` referential action.
2. **TenantApiKey**: Zero-downtime. New table only. No existing tables modified.
3. Both migrations are additive — safe to deploy without a maintenance window.

### Feature Activation

- Custom roles are opt-in. Tenants that don't create custom roles see
  zero behavioral changes. The enum role path is the default.
- API keys are opt-in. No keys exist until an admin creates one.
  The auth middleware only triggers when it detects the `iflk_` prefix.

### Caveats

- **API key scopes are coarse-grained**: `resource:read` / `resource:write`.
  Future work could add `resource:action:id` for record-level scoping.
- **API keys do not support MFA**: Machine credentials are inherently
  non-interactive. Key expiry and revocation are the primary security controls.
- **Custom role permissions are additive over the base role's defaults**:
  The admin UI allows setting any permission, but `parsePermissionsJson`
  falls back to `baseRole` defaults for missing fields.
