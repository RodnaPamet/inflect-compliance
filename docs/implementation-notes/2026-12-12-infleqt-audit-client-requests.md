# 2026-12-12 — Infleqt Audit 3b: the Client's requests

**Issue:** #6237 (Phase 3 of `docs/infleqt-audit-roadmap.md`; owner decisions 61-66)

## Design

A person at the audited company answers evidence requests through their own
namespace. Everything they provide stays on the request until an auditor accepts
it.

```
Client page ─► /api/t/:slug/client/requests/**  (GET; six named writes)
                 │  edge: CLIENT_WRITE_TEMPLATES, exact method + template, not cross-site
                 ▼
             getClientCtx ─► usecases/client-evidence-requests.ts
                 │            clientEvidenceRequestWhere → assertClientMay → read/write
                 ▼
     AuditEvidenceRequestClientItem (FILE → its own FileRecord | LINK → encrypted url)

Auditor ACCEPT ─► transitionEvidenceRequest ─► promoteClientItemsInTx (same tx)
                     Evidence row per item + AuditEvidenceRequestEvidence + item stamp
```

- **Items.** A new table, `AuditEvidenceRequestClientItem`. A FILE holds a
  file record of its own. A LINK holds an http(s) URL in `webAddress`, encrypted at rest. The
  title is plaintext and sanitised. CHECKs pin each kind's shape. A trigger
  freezes what an item holds and allows the promotion stamp once. `webAddress` is
  left out of the trigger so the key-rotation sweeps can re-wrap it.
- **Upload.** `storeScannedUploadAlone` runs the same checks as every upload:
  type, size, the virus scan before the write, and the known-infected hash. It
  always creates a record of its own. The act is asked before the bytes are
  stored and again in the transaction that records the item. If that
  transaction fails, the bytes are dropped.
- **Removal.** Only the person who added an item removes it, while the request
  is Open or Returned, and never once the item is promoted. A removed upload's
  record is marked DELETED and its bytes are dropped after the commit. This is
  skipped if anything else came to hold the record: Evidence, another item, a
  NIS2 file or archive, or an access-review PDF.
- **Submit and recall.** Submitting needs an item or a note. Recall is the
  Client's own step, not one of the status machine's: anybody the request is
  asked of, or a manager, can recall it while it is SUBMITTED. It goes back to
  OPEN with its submission stamps cleared, and the requesters hear the bell.
- **Promotion.** It runs inside the acceptance's compare-and-set transaction.
  Each item becomes one Evidence row (status SUBMITTED; a FILE holds the
  item's record, a LINK its address), linked to the request, and the item is
  stamped. A refused acceptance promotes nothing.
- **Reading files.** `serveClientItemFile` reads nothing itself. The Client's
  download and the auditors' each read the item beside their own gate, then
  hand it over. Both record the egress in the distribution ledger.
- **Pages.** The home is the request list (`EntityListPage`, filtered in the
  page). The request page shows the item forms, Submit, Recall and Remove only
  where the server's `actions` and `canRemove` say so. The discussion is the
  auditors' thread, read and answered through the namespace. The auditor's
  request page gains a "Provided by the client" section.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261212100000_audit_evidence_request_client_items/` | Enum, table, CHECKs, freeze trigger, RLS |
| `src/lib/client/scope-rules.ts` | `RECALL`, `CLIENT_RECALL`, `clientItemRemovalRefusal` |
| `src/app-layer/policies/client-scope.ts` | Asserts read `ctx.client` inline; `assertClientMayRemoveItem` |
| `src/app-layer/usecases/client-evidence-requests.ts` | The Client's list, detail, items, submit, recall, download |
| `src/app-layer/usecases/audit-evidence-requests.ts` | Items on the auditor view, promotion on accept, auditor download |
| `src/app-layer/usecases/comments.ts` | The Client's list and post on a request's thread |
| `src/app-layer/services/scanned-upload.ts` | `storeScannedUploadAlone`, `discardScannedWrite` |
| `src/app-layer/services/client-request-files.ts` | The shared item cap, select and serve |
| `src/lib/auth/client-paths.ts`, `src/lib/auth/guard.ts`, `src/middleware.ts` | The six write templates at the edge |
| `src/app/api/t/[tenantSlug]/client/requests/**` | The namespace's routes |
| `src/app/api/t/[tenantSlug]/audits/evidence-requests/[requestId]/client-items/[itemId]/download/route.ts` | The auditors' download |
| `src/components/client/*`, `src/components/evidence-requests/RequestItemList.tsx` | Pages and the shared item list |

## Decisions

- **No dedup for a Client's upload.** A removal deletes the file. A record
  shared through SHA-256 dedup could be one the firm's Evidence holds, so the
  Client's upload never reuses one. Removal also checks for holders, in case a
  later upload elsewhere deduplicated onto the Client's record.
- **Recall stays out of `TRANSITION_RULES`.** The auditor page offers
  everything in the machine to a requestee. A firm-side requestee in the
  compliance edition was never given recall, so recall is the Client's own
  step.
- **`client` is a permission bag** to `route-authorization-graph`, as
  `externalAudit` is. The asserts throw what a helper builds, so the decision
  reads `ctx.client` in its own body.
- **Two writers of the request tables**, named in the single-write-seam
  guard: the auditor's usecase and the Client's.
- **One named upload-safety read** is admitted by the 2H evidence guard:
  `refuseIfHashKnownInfected`, which returns nothing and refuses on what it
  found. The guard's file-repository rule now counts reads only.
- **The comment thread is a subset** of the product's, not the product's.
  The product's thread needs the firm's tenant context, which the Client frame
  does not mount. A Client posts and replies; it edits and removes nothing.
