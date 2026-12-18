# 2026-12-18 — Infleqt Audit 4Ug: the firm's three request fields

**Commit:** see PR for #6450 (Infleqt Audit 4Ug)

## Design

An audit firm names up to three fields once, such as "Area" or "Financial
statement line", and fills them on every request in every client workspace
from its own lists (owner decisions 124-127).

```
AuditFirmRequestField       (organization row)  slot 1..3, fieldName (null = not in use)
AuditFirmRequestFieldValue  (organization row)  valueLabel, labelKey, retiredAt
  partial unique (fieldId, labelKey) WHERE retiredAt IS NULL
AuditEvidenceRequest.firmFieldValue1Id..3Id  → value (RESTRICT)
  trigger audit_evidence_request_firm_field_values (SECURITY DEFINER):
  a changed column holds a LIVE value of the workspace's own firm's field in that slot

usecases/firm-request-fields.ts      the only writer: name / add / rename / retire / restore
                                     assertAuditFirm (edition gate) + canManageMembers
lib/audit-evidence-requests/
  firm-fields.ts                     readFirmRequestFields(tenantId): global client, by the
                                     workspace's own organization, audit firms only
  firm-fields-shape.ts               pure: view of a request's values, the write check

routes  GET                    /api/org/:slug/request-fields                 any member
        PUT, POST              /api/org/:slug/request-fields/:slot           canManageMembers
        PATCH                  /api/org/:slug/request-fields/values/:id      canManageMembers
        GET                    /api/t/:slug/audits/evidence-requests/firm-fields   audits.view
        create / PATCH request take firmFields; the list takes firmField1..3

screens firm settings page     "Request fields" card (FirmRequestFieldsCard)
        request form            "Fields" section, a picker per named field
        request list            a column and a filter per named field
        request page (both)     a fact per named field
        client list             "Area: Inventory · Line: Stock" under the title
```

## Files

| File | Role |
| --- | --- |
| `prisma/schema/audit-workflow.prisma`, `auth.prisma`, `enums.prisma` | The two models, the request columns, `ORG_REQUEST_FIELDS_CHANGED` |
| `prisma/migrations/20261218180000_audit_firm_request_fields/` | Tables, partial unique, CHECKs, both triggers |
| `src/lib/audit-evidence-requests/firm-fields.ts`, `firm-fields-shape.ts` | The workspace reader and the pure rules |
| `src/app-layer/usecases/firm-request-fields.ts` | The firm's writer |
| `src/app-layer/usecases/audit-evidence-requests.ts` | Values on create, edit, copy-forward, the views and the list filter |
| `src/app-layer/usecases/client-evidence-requests.ts` | Values on the client's list and request |
| `src/app/api/org/[orgSlug]/request-fields/**` | The firm's routes |
| `src/app/api/t/[tenantSlug]/audits/evidence-requests/firm-fields/route.ts` | The form's read |
| `src/lib/edition/edition.ts` | `request-fields` among the organization API an audit firm keeps |
| `src/app/org/[orgSlug]/(app)/settings/FirmRequestFieldsCard.tsx` | The firm's card |
| `src/app/t/[tenantSlug]/(app)/audits/requests/_components/RequestFormFirmFields.tsx` | The form section |
| `src/app/t/[tenantSlug]/(app)/audits/requests/RequestsClient.tsx`, `filter-defs.ts` | Columns and filters |
| `src/components/evidence-requests/RequestGroups.tsx` | `FirmFieldsLine` for the client list |

## Decisions

- **The definitions are the organization's, and a workspace reads them only
  through one reader.** A client workspace's own database session is not a
  member of its firm, so no request read joins the definitions: the views read
  `readFirmRequestFields(tenantId)` (global client, filtered by the workspace's
  own `organizationId`, audit firms only) and map the stored ids in memory. A
  workspace outside an audit firm reads none and cannot set any.
- **The database holds the slot and the firm.** The request trigger is
  SECURITY DEFINER because the definitions are not readable from the
  workspace's session; it checks only a column that changed, so a value
  retired after it was set stays, and a newly set one must be live. The usecase
  refuses the same cases first with a reason (`FIRM_FIELD_VALUE_UNKNOWN`,
  `FIRM_FIELD_NOT_IN_USE`).
- **Who sets a value is the request's own edit rule.** The values travel in the
  create and edit bodies, so a Client, a reader and anybody not on the request
  are refused by the rules that already guard the request.
- **Retire, never delete** (decision 126). The request reference is RESTRICT;
  a rename shows on every request at once; a retired value is offered only on
  a request that already holds it. Clearing a field's name takes it out of use
  and keeps the stored values, so naming it again brings them back.
- **One live name per field, any case**, by a partial unique index on
  `labelKey`; a retired value may share it, and restoring one whose name is
  taken is refused.
- **The firm's audit trail names the change, the slot and the ids, never a
  label**: one new action, `ORG_REQUEST_FIELDS_CHANGED`, with the kind of
  change in `detailsJson`.
- **The list filters from the rows, as the audit filter does.** The values a
  filter offers are the ones the loaded rows hold; the API also takes
  `firmField1..3` for a caller that wants the server to narrow.
- **Copy-forward brings the values that are still live**; a retired one is not
  copied, because the trigger would refuse it as a new value.
- **"Add another" clears the fields**, as it clears everything about the
  request itself (decision 110).
- **The firm's owners and admins are `canManageMembers`**, the partner and
  manager tier, rather than a new organization permission: adding a key to
  `OrgPermissionSet` would touch every place that builds one, for the same set
  of people.
