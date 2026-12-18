# 2026-12-18 — Restrictions on the client, per evidence request (Infleqt Audit 4Ul)

**Issue:** #6455 · owner decisions 148-151 in `docs/infleqt-audit-roadmap.md`

## Design

Three switches on `AuditEvidenceRequest`, all off by default:

```
restrictClientVisibility   only the client users asked see it        (148)
restrictClientDownloads    a client downloads only its own uploads   (149)
restrictClientColleagues   no client adds colleagues                 (150)
```

`src/lib/audit-evidence-requests/restrictions.ts` names them once
(`REQUEST_RESTRICTIONS`, the column map, merge and diff helpers) and is
client-safe, so the firm's writer, the client's scope rules and both pages
read the same list.

**The client side reads them through the 2b rule set, and nowhere else.**
`ClientRequestFacts` gained a required `restrictions`, so every place that
builds facts (the client usecases, the comment loader) had to supply them
or `tsc` failed. Three rules change:

- `clientMayRead`: asked of you, or a manager while visibility is off.
  `clientEvidenceRequestWhere` says the same in the query (a manager's branch
  gains `OR: [visibility off, asked of me]`), so the list, the page, the
  discussion, the dashboard and My Day all lose the request together.
- `clientRefusal(REASSIGN)`: `COLLEAGUES_LOCKED` after "not a manager". It is
  a WHO refusal and writes `AUTHZ_DENIED`: the firm's choice, not a moment.
- `clientItemDownloadRefusal`: read the request, then refuse somebody else's
  item while downloads are restricted. `downloadClientRequestFile` asks it
  through `assertClientMayDownloadItem` before serving; the read carries
  `canDownload` per item so the page names the file without a link. A
  template is never an item, so the template download is untouched.

Each rule fails closed on an absent switch: visibility reads as on for a
manager not asked, downloads and colleagues as on.

**The firm side is one writer in the request usecase.**
`applyRestrictionsInTx` is a compare-and-set on the status and the switches
it read, writes `EVIDENCE_REQUEST_RESTRICTIONS_CHANGED` with `changed`,
`before` and `after`, and writes nothing when nothing changed. Three callers:
`setEvidenceRequestRestrictions` (the page, `PUT …/:id/restrictions`), the
edit (`restrictions` on the PATCH body, inside the edit rule), and creation
(`restrictions` on the POST body, recorded on the `EVIDENCE_REQUEST_CREATED`
row). Copy-forward passes the prior request's switches to the create.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261218230000_audit_evidence_request_restrictions/` | three `BOOLEAN NOT NULL DEFAULT false` columns |
| `src/lib/audit-evidence-requests/restrictions.ts` | the switches, column map, merge, diff, `RESTRICTION_STATUSES` |
| `src/lib/audit-evidence-requests/rules.ts` | `restrictionRefusal`: the edit rule's person, statuses before acceptance |
| `src/lib/client/scope-rules.ts` | visibility in `clientMayRead`, `COLLEAGUES_LOCKED`, `clientItemDownloadRefusal` |
| `src/app-layer/policies/client-scope.ts` | where-builder `OR`, `assertClientMayDownloadItem`, the refusal sentences |
| `src/app-layer/policies/audit-evidence-request.policies.ts` | `assertCanSetEvidenceRequestRestrictions` |
| `src/app-layer/usecases/audit-evidence-requests.ts` | the writer, create/edit/copy-forward, `clientRestrictions` on a single read |
| `src/app-layer/usecases/client-evidence-requests.ts` | facts, `canDownload`, `restrictions` on the read, the download gate |
| `src/app/api/t/[tenantSlug]/audits/evidence-requests/[requestId]/restrictions/route.ts` | `PUT`, `audits.fieldwork` |
| `…/_components/RequestRestrictions.tsx` | the three checkboxes and the page's fact with its dialog |
| `src/components/client/ClientRequestDetail.tsx`, `RequestItemList.tsx` | the client's list of restrictions; a file named without a link |

## Decisions

- **Wider than the edit rule, on purpose.** Decision 151 says "any status
  before it is accepted", and a submitted request is still the client's to
  see, so `RESTRICTION_STATUSES` adds SUBMITTED to the edit rule's three.
  The form still follows the edit rule (it cannot open a submitted request);
  the page's dialog reaches SUBMITTED. Cancelled and accepted are refused.
- **Single read only, audit edition only.** `clientRestrictions` is on
  `getEvidenceRequest` and every write's returned view, never on the list,
  and absent outside the audit edition, where a request has no client: the
  shared Inflect Compliance page renders nothing new (roadmap rule 3). The
  writer refuses `NOT_IN_EDITION` for any non-empty request outside it.
- **A web link stays a link.** Decision 149 is about files; a link is an
  address a client typed, and following it still needs the colleague's own
  access to whatever it points at.
- **No notification.** A restriction only takes away from the client, and
  the page they open shows it; telling every client user that a request they
  may no longer see was restricted would name it to them.
- **No database trigger.** The columns have one writer and the usecase holds
  the status rule; there is nothing for a trigger to protect that the
  compare-and-set does not.
- **The bell is unchanged.** A client hears of a request only when it is
  asked of them (`clientAudienceOf`, the step recipients), and visibility
  never hides a request from the people asked, so no bell reaches a client
  who cannot open the request.
