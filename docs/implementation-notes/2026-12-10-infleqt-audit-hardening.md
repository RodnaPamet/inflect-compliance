# 2026-12-10 — Infleqt Audit edition hardening (0H)

**Commit:** see the pull request for #6225.

## Design

0b–0d put the edition's allowlist behind three gates: the edge (from the
session's claim), the tenant context builders (from the database), and the
`(app)` layout. 0H asks two questions of that: does every route reach a gate,
and does every gate apply the list. It answers them from the routes on disk.

**The walk** (`tests/unit/edition-route-walk.test.ts`):

1. The real middleware over every page and API route under the tenant tree, as
   each of seven roles, with an audit-edition claim: nothing off the list passes,
   nothing on it is refused by the edition, and an OWNER (who passes every role
   gate) is refused BY THE EDITION on every route off the list.
2. The same walk with no edition, and with another workspace of the session on
   the audit edition: no edition refusal anywhere, nothing changes.
3. `assertEditionAdmitsRequest` over every tenant API route and every flat
   context route; 4. `editionAdmitsPage` over every page.
5. The population: every tenant API route builds a context or is named with its
   reason; every top-level API directory and public page tree is classified, so a
   new one fails until triaged; every side-door route names the file that
   refuses it, and that file contains a call naming the door.

**The side doors.** The walk found surfaces that reach a workspace without a
tenant context and so never asked the edition: MCP (an audit firm can mint an
MCP-scoped key, because API keys are in the edition), A2A, device-agent reports,
the public trust center and its download tokens, public vendor questionnaires,
integration webhooks, OAuth callbacks and grant endpoints. Owner decision
(2026-12-10): refuse them all, through one rule (`EDITION_SIDE_DOORS`,
`editionAdmitsSideDoor` in `src/lib/edition/edition.ts`). Agent runs are refused
at `startWorkflowRun`, the one admission every start passes, so a switched
organization's background jobs start none.

Three shapes, chosen by what the surface already does:

- A lookup by slug or token spreads `sideDoorTenantWhere(door)` into its query,
  so an audit-edition workspace gets exactly the answer an unknown slug gets.
- A surface that already reads the workspace row selects
  `organization.productEdition` and asks `editionAdmitsSideDoor`.
- Anything else asks `tenantRefusesSideDoor`, which fails closed.

## Files

| File | Role |
| --- | --- |
| `src/lib/edition/edition.ts` | `EDITION_SIDE_DOORS`, `editionAdmitsSideDoor`, `sideDoorTenantWhere`, the calendar flat prefix |
| `src/lib/edition/tenant-edition.ts` | `tenantRefusesSideDoor` (fails closed) |
| `src/lib/mcp/auth.ts` | MCP endpoint and token exchange |
| `src/app-layer/usecases/entra-grant-auth.ts` | Grant endpoints (`not_in_edition` refusal) |
| `src/app-layer/usecases/a2a-*.ts`, `peer-invitations.ts` | A2A lookups |
| `src/lib/auth/device-token-auth.ts` | Device reports |
| `src/lib/trust-center/{public,gated}.ts` | Trust center pages, requests and download tokens |
| `src/lib/security/external-assessment-access.ts` | Vendor questionnaires |
| `src/app-layer/usecases/webhook-processor.ts`, `src/app/api/webhooks/sharepoint/route.ts` | Inbound webhooks |
| `src/app/api/integrations/*/callback/route.ts` | OAuth callbacks (context built without the request) |
| `src/app-layer/usecases/workflow-runs.ts` | Agent-run starts |

## Decisions

- **A 0b bug, fixed here.** The calendar's OAuth callbacks live under the flat
  `/api/integrations/calendar/`, and the flat allowlist matched first segments
  only, so an audit-edition user could not finish connecting a calendar.
  `AUDIT_EDITION_FLAT_API_PREFIXES` admits that one two-segment prefix.
- **Not found, not forbidden.** A public lookup answers an audit workspace as it
  answers an unknown one, so nothing confirms the workspace exists. Credentialed
  callers (a device token, an API key, a grant connection) get their surface's
  ordinary refusal with a named reason.
- **The refusal is positive.** `sideDoorTenantWhere` names the editions that
  admit a door, so an edition added later admits nothing until somebody says so.
- **Resume and the worker are not separately gated.** Resuming a run is reachable
  only through `/api/t/…/agent-runs`, which the edition refuses; a run queued
  before an organization is switched finishes. Starts are the chokepoint.
- **The edition has one writer** (guarded): the platform route, which reads the
  platform key before it writes, and nothing a firm's members, owners or keys hold.
