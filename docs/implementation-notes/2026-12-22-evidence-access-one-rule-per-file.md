# 2026-12-22 — Evidence access: one rule per record and per file

## Design

Three questions decide who reaches a piece of evidence, and each has one answer
in the code:

1. **May this person read evidence?** `evidence.view`, asked by
   `assertCanReadEvidence` / `canReadEvidence` in `evidence.policies.ts`.
2. **May this person take the file?** `evidence.download` for a member
   (`assertCanDownloadEvidence` in `downloadEvidenceFile`), the grant's own rule
   for an External auditor. Both then go through `serveEvidenceFileInTx`, which
   holds the lifecycle, the scan status, the holder rule and the audit row. The
   audit-pack bundle and the evidence-request file ask the same key because they
   read the bytes themselves, and so does publishing a file through the trust
   center, which hands its bytes to visitors.
3. **Is the file somebody's register data?** The evidence of an agent
   recertification is readable by the campaign's reviewer and by holders of
   `admin.agent_registry`. `agent-campaign-evidence-access.ts` finds the campaign
   from the FILE, so every route that serves the file gives the same answer.

A file is reached through the record that holds it. No route takes a storage
key.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/policies/evidence.policies.ts` | The view and download predicates, over the granular permissions |
| `src/app-layer/services/agent-campaign-evidence-access.ts` | Which files an agent campaign holds, and who may read them |
| `src/app-layer/usecases/evidence.ts` | The shared download gate; submission recorded with a content change |
| `src/app-layer/repositories/EvidenceRepository.ts` | Everybody who submitted since the last decision |
| `src/app-layer/usecases/audit-pack-sharepoint-export.ts` | Leaves out a file the exporter may not read, and counts it |
| `src/app-layer/services/knowledge-sources.ts` | Never indexes an agent campaign's file |
| `src/app-layer/usecases/trust-center-documents.ts` | Publishes only a file its publisher may download |
| `src/lib/storage/local-provider.ts` | Has no signed URL |

## Decisions

- **A surface about evidence refuses; a surface beside it omits.** The register,
  a control's evidence tab and an export answer 403. A control's or a risk's
  detail read leaves the evidence out, as #5376 decided for linked records whose
  kind the reader may not view.
- **The campaign rule follows the file, not the Evidence row.** The row names the
  campaign and its hash and nothing about an agent, so it stays listed and can
  support a control. Hiding it would have made a control read as unevidenced.
- **Removal takes `evidence.edit`, a decision takes `evidence.view`.** Delete,
  restore, purge and the retention sweep stay on the ADMIN tier and ask the edit
  key beside it, as every other register does. Approving stays on that tier too,
  and asks the view key: a reviewer decides on what they can open.
- **The knowledge index excludes the file outright** rather than filtering
  answers, because a search answer is built from chunks that no longer carry the
  file's rule.
- **The submitter is everybody who submitted since the last decision,** not the
  latest one. With the latest alone, a second person's edit would clear the
  first submitter to approve.
- **The route that served a file by storage key was removed** rather than given
  the download's gates. Nothing in the product, the documentation or an e-mail
  used it: the local provider built its address, and no caller asks that provider
  for one. Two gates for one file is how they drift.
