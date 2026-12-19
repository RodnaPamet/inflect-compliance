# 2026-12-19 — A description on each client item (Infleqt Audit 4Um)

**Commit:** see PR for #6456

## Design

Every item a client adds to an evidence request, upload or web link, carries
an optional description (owner decisions 152-155):

```
add (file / link) ──► itemDescription (encrypted, ≤ 500, sanitised)
        │
        ├─ adder edits: POST …/client/requests/:id/items/:itemId/description
        │     rule = clientItemRemovalRefusal (theirs, Open/Returned, asked, not promoted)
        │     write = updateMany WHERE promotedAt IS NULL AND addedByUserId = caller
        │
        └─ ACCEPT: promoteClientItemsInTx copies it into Evidence.description,
              then the provenance sentence; the item's description is frozen
```

Both sides read it: the client's item view and the firm's `clientItems`.
A colleague's upload held back by the 4Ul downloads restriction still shows
its name and description (decision 155).

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261219120000_audit_evidence_request_client_item_description/` | The column, and the freeze trigger that admits a description change only before promotion, plus a re-wrap after |
| `src/lib/security/encrypted-fields.ts` | `itemDescription` added to the item's manifest entry |
| `src/app-layer/usecases/client-evidence-requests.ts` | `cleanClientItemDescription`, description on add, `describeClientRequestItem`, item view fields |
| `src/app-layer/policies/client-scope.ts` | `assertClientMayRemoveItem` takes an `act`, so a description change is refused in its own words |
| `src/app-layer/usecases/audit-evidence-requests.ts` | Firm view field; `promotedEvidenceDescription` on acceptance |
| `src/app/api/t/[tenantSlug]/client/requests/[requestId]/items/[itemId]/description/route.ts` | The edit route |
| `src/lib/auth/client-paths.ts` | The tenth client write template |
| `src/components/client/ItemDescription.tsx` | The form field and the edit dialog |
| `src/components/evidence-requests/RequestItemList.tsx` | Shows the description; offers the edit where the server says so |

## Decisions

- **Named `itemDescription`, encrypted.** The manifest is keyed by field name
  and `description` is plaintext on other models. The text is the client's own
  about its business, as `Evidence.description` already is, so it is
  ciphertext and never in an audit row (the audit row says only whether one
  was set).
- **Refused, not cut, at 500.** A silently shortened description says
  something the client did not write. Blank is no description. The length is
  checked in the usecase: a CHECK would read ciphertext.
- **One rule with removal.** Decision 153 is "while it could still be
  removed", so the view's `canEditDescription` and the write both ask
  `clientItemRemovalRefusal`; a colleague's attempt is a WHO refusal and is
  recorded, a submitted or accepted item a WHEN refusal and is not.
- **A POST template, not PATCH.** The client edge allowlist is exact method and
  template; a sub-resource POST keeps its method union `POST | DELETE`.
- **The trigger holds when, not who.** After promotion only a key-rotation
  re-wrap (`v1:`/`v2:` → `v2:`) passes; a NULL on either side is compared
  through `COALESCE`, since a bare `NOT (NULL)` would have let a clear through.
- **The Evidence description keeps the provenance.** The client's text comes
  first and the "Provided by the client for evidence request R-n." sentence
  follows, so the register still says where the item came from.
