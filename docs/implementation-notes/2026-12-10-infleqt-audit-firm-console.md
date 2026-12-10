# 2026-12-10 — An audit firm's console and its clients (Infleqt Audit 1a)

**Commit:** see the pull request for #6226.

## Design

The audit firm is an Organization; each client is a workspace under it. The
organization console already listed and created workspaces. 1a fits it to an
audit firm, with the owner's decisions of 2026-12-10:

- **The console keeps Clients, Members, Settings and the audit log** (decision
  28). The same three gates the workspace edition uses, one layer up:
  - the edge, from `orgMemberships[].edition` on the session claim
    (`orgEditionRefusalSlug`, in a middleware block of its own after the org
    access gate, so that gate's single anti-enumeration answer is unchanged);
  - `getOrgCtx`, which reads the edition with the organization and refuses an
    org API path outside `AUDIT_EDITION_ORG_API_ROOTS` (every org route passes
    its request; the route walk holds that);
  - the organization layout, from the stamped path, redirecting to Clients.
  The portfolio dashboard, the roll-ups, Initiatives, maturity, threat level,
  the AI switches and the evaluation nightlies are refused.
- **A firm Owner or Admin opens a client** (decision 29). `canCreateTenants`
  is a new org permission: an owner always, an admin only in an audit firm.
  Removing a client stays `canManageTenants`, the owner's.
- **The new-client form asks the year end** (decision 30) and offers no
  framework (decision 23). The year end goes through the year-end module
  (`financialYearEndColumnsForNewWorkspace`), so the setting's rule (both or
  neither, a day every year has) is the one applied.
- **Clients** lists each client with its year end, newest first, read one past
  the page. **Settings** shows the firm, and none of the AI switches.

## Files

| File | Role |
| --- | --- |
| `src/lib/edition/edition.ts` | `AUDIT_EDITION_ORG_*_ROOTS`, `editionAdmitsOrgPath`, `orgEditionRefusalSlug`, `orgEditionHome` |
| `src/auth.ts` | `orgMemberships[].edition` on the claim |
| `src/middleware.ts` | The org edition block |
| `src/app-layer/context.ts`, `src/lib/server/org-context.server.ts` | Edition on the org contexts; `getOrgCtx` refusal |
| `src/app/org/[orgSlug]/layout.tsx` | Page gate; edition on the provider |
| `src/lib/permissions.ts` | `canCreateTenants`, `getOrgPermissions(role, edition)` |
| `src/app-layer/usecases/org-tenants.ts` | Create asks `canCreateTenants` and writes the year end; `listFirmClients` |
| `src/app-layer/usecases/financial-year-end.ts` | The year-end columns for a new workspace |
| `src/components/layout/OrgSidebarNav.tsx` | Firm menu |
| `src/app/org/[orgSlug]/(app)/tenants/*` | Clients table, new-client form |
| `src/app/org/[orgSlug]/(app)/settings/*` | Firm details for an audit firm |

## Decisions

- **A permission key, not a predicate.** A predicate beside the permission set
  would have left `requireOrgPermission` (and its audited refusal) unable to
  gate the route. The key costs a mechanical update to the tests that spell the
  whole set out.
- **The year end is optional.** The decision was to ask it; a firm may not know
  it yet, and the workspace setting takes it later.
- **The edition is optional on `OrgContext`** and absent reads as Inflect
  Compliance, so a context built elsewhere is never granted what the audit
  edition widens.
- **The roadmap's 1a line said "installs the audit frameworks"**, against
  decision 23; the line is corrected in the same change.
