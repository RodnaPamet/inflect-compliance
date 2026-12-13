# 2026-12-13 — A module's keys and agent tools follow the module (Inflect Business P02.2b)

## Design

P02.2a bound a request's held modules to the database for the task engine.
P02.2b uses the same set for the two other places a module reaches a person or
an agent: permission keys and agent tools.

```
resolveTenantContext / finaliseApiKeyAuth
  role set (or custom role)  ->  withRestrictedAccess (U20 grant)
                             ->  withHeldModules(heldModules)   <- P02.2b
  appPermissions + heldModules on the context

MCP registry
  READ_TOOLS + moduleReadToolsFor(ctx.heldModules) + external tools
  -> isToolLoadable -> canSee -> authorizeToolCall (keys already masked)
```

- **Keys.** A permission domain belongs to a module when its name is the
  module's root or starts with the root and an underscore
  (`moduleOfPermissionDomain`). `withHeldModules` switches every action of such
  a domain off when the module is not held, and returns the same object when
  nothing changes. It runs last, so an OWNER's payroll grant in a workspace
  that no longer holds ERP reaches nothing. Because the mask is applied where
  `appPermissions` is built, `requirePermission`, `assertPermission`, the
  usecases and the pages all read the masked set without a module branch.
- **Agent tools.** Each module declares its tools in
  `src/lib/modules/<root>/agent-tools.ts` (both empty today). The registry
  imports them through the reviewed seam as `MODULE_READ_TOOLS` and joins a
  module's list to the read tools only when the context holds the module. A
  workspace that does not hold the module cannot resolve the name. Every module
  tool must name a key of its own module, so the masked key refuses the call
  even if the offer were wrong.

## Files

| File | Role |
| --- | --- |
| `src/lib/permissions.ts` | `moduleOfPermissionDomain`, `withHeldModules` |
| `src/lib/tenant-context.ts` | Reads held modules once, masks `appPermissions`, returns `heldModules` |
| `src/app-layer/context.ts` | Takes `heldModules` from the resolved context instead of a second read |
| `src/lib/auth/api-key-auth.ts` | Masks a key's scoped permissions by the workspace's held modules |
| `src/lib/modules/{crm,erp}/agent-tools.ts` | Each module's agent tool list (empty) |
| `src/lib/mcp/tools/registry.ts` | `MODULE_READ_TOOLS`, `moduleReadToolsFor`, joined in `allReadTools` |
| `tests/unit/module-permission-keys.test.ts` | Domain rule both ways, mask, tool-key rule, name collisions |
| `tests/unit/module-agent-tools-offer.test.ts` | A module's tools offered only to a context holding it |
| Four MCP guards | Tool scope, key scope, shared authorization and autonomy read module tools too |

## Decisions

- **Mask by domain name, not by manifest lookup.** The manifest's
  `permissions` list and the domain rule are held equal by a test, both ways,
  so the mask cannot drift from what a module declares, and the hot path does
  no lookup.
- **Mask after the restricted grant.** U20's grant is a person's list; P02.2b
  decides whether the workspace holds the product at all. The grant survives a
  withdrawal and comes back with the module, as the module's records do.
- **Jobs stay unmasked until P02.3.** `permissionsForMembership` (job and
  initiator contexts) does not apply the mask yet; P02.3 re-scopes queued work
  as a whole, held modules included.
- **An unheld module's tool is unknown, not denied.** Refusing it would write
  an `AUTHZ_DENIED` row for a tool the workspace was never sold, which is noise
  in the rogue-agent signal.
- **Build-wide tool lists left for the first module tool.** The Managed Agents
  agent body, `tool-definitions.ts` and the harness register list built-in
  tools only. With no module tool shipped there is nothing to list; P11 decides
  how a module tool appears there.
