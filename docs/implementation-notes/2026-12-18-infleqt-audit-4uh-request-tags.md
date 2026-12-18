# 2026-12-18 — Infleqt Audit 4Uh: tags on an evidence request

**Commit:** see the 4Uh pull request (#6451)

## Design

The firm puts its own labels on evidence requests to sort its work, and the
request list filters by them. Owner decisions 128-131:

- **128.** Tags belong to each client workspace. A tag is typed on a request,
  and offered again from the tags that workspace's requests already carry.
  There is no list of tags apart from those rows.
- **129.** Firm only: a Client never sees a tag.
- **130.** Anybody doing audit fieldwork tags a request at any status, Accepted
  and Cancelled included, until the audit is completed or cancelled.
- **131.** Copy-forward always brings the tags.

```
typed text ─ sanitise ─ trim, one space ─► label ("Year end")
                                   └ lower case ─► key   ("year end")

AuditEvidenceRequestTag (tenant, request, label, key)
  unique (tenant, request, key)     → one tag per request, whatever its case
  index  (tenant, key)              → workspace list, label lookup, list filter
```

A new tag whose key the workspace already uses takes the label that key was
first given (the oldest row of the key). So "year END" typed on a second
request reads "Year end", the way the workspace first wrote it.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261218190000_audit_evidence_request_tags/` | The table, its CHECKs, a trigger that refuses any UPDATE, tenant RLS. `app_user` gets SELECT, INSERT and DELETE |
| `src/lib/audit-evidence-requests/tags.ts` | Pure: the label and key of what was typed, the cap and the length, shared by the server and the screens |
| `src/app-layer/usecases/evidence-request-tags.ts` | The only writer: add, remove, the workspace's tags, `addTagsInTx` (the form) and `copyTagsInTx` (copy-forward) |
| `src/app-layer/policies/audit-evidence-request.policies.ts` | `assertCanTagEvidenceRequests`: fieldwork, with an `AUTHZ_DENIED` row on refusal |
| `src/app-layer/usecases/audit-evidence-requests.ts` | The view carries `tags` and `tagsEditable`; the list takes `tag`; create takes `tags`; copy-forward reports `tagsCopied` |
| `src/app/api/t/[tenantSlug]/audits/evidence-requests/{tags,[requestId]/tags,[requestId]/tags/[tagId]}` | GET the workspace's tags (audits.view), POST and DELETE a request's (audits.fieldwork) |
| `_components/RequestTagsField.tsx` | The page's tag fact (chips, a picker that creates from what was typed, removal through the undo window) and the form's picker |
| `RequestsClient.tsx`, `filter-defs.ts` | A tags column while any row carries one, and a tag filter from the rows' tags |
| `src/components/ui/combobox/index.tsx` | `forceMount` on the create row (below) |

## Decisions

- **No tag table of its own.** A tag is the rows that carry it, the way the
  evidence tags are (`EvidenceTag`). A list of tags to maintain would need its
  own writer, its own rename and retire rules, and somebody to own it. The
  owner chose "created by typing", which this is.
- **The database checks the key is folded, not that it equals `lower(label)`.**
  JavaScript's and Postgres's lower case disagree on some scripts (Greek final
  sigma, dotted İ). An equality CHECK would refuse a tag the application had
  folded correctly.
- **The client read never selects tags.** The client usecase has its own select,
  so a tag cannot reach a Client by accident. The integration test reads the
  client's request and list and finds neither the label nor a `tags` member.
- **A draft's tags count only for someone who sees drafts.** Otherwise the
  workspace list could name a tag that only a hidden draft carries.
- **The cap is held under a row lock.** `addTagsInTx` takes the request
  `FOR UPDATE` before counting, so two people tagging at once cannot pass ten
  together. Inserts use `skipDuplicates`: two people putting on the same tag at
  the same moment is the same act, not a failed transaction.
- **The edit form does not change tags.** The new-request form takes tags; an
  existing request's tags are changed on its page, where each is put on or
  taken off at once. Tags are not under the request's edit rule (decision 130),
  so sending them through the edit form would have mixed two rules in one save.
- **Combobox create row is `forceMount`.** Left to cmdk's scoring of the search
  against the row's text, the "Create …" row vanished for "Cut off" in both tag
  pickers, so a tag with a space in it could not be created. A minimal Combobox
  did not reproduce it, so the cause is not pinned down. The fix states the
  rule instead: the Combobox decides whether its create row shows, and cmdk
  never filters it. Both tag tests fail without it.
