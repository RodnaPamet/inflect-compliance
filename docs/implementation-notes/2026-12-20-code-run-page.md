# 2026-12-20 — Agent code execution, Step 5 deploy 1: the run page and the EVIDENCE proposal

**Commit:** see the pull request for Step 5 deploy 1 (#6552).

## Design

```
Tool Runner run_code call
  └─ runGuardedTool ── aroundCall ── arm (stashes result by toolCallId)
        │ returns (guard released)          │ throws (guard flagged)
        ▼                                   ▼
  takeReleasedResult → DONE step's         result dropped; the step keeps
  outputJson.codeResult (encrypted)        only the existing error

Run page (server)                         File route (GET …/code-files/:artefactId)
  listRunCodeFiles (metadata only)          readRunCodeFile → inline only for
  CodeStepPanel: program, inputs,           PNG/JPEG/GIF/WebP whose bytes match;
  exit, stdout, stderr, files               else octet-stream attachment;
  AttachEvidenceDialog (brake-gated)        nosniff + sandbox CSP always

POST …/code-files/:artefactId/evidence-proposal
  proposeRunCodeEvidence → createAgentProposal(kind EVIDENCE, CREATE,
  composedByUserId = asker)  — writes no Evidence

approveAgentProposal (EVIDENCE)
  brake → prepareEvidenceApproval (no edits, readable payload, storable,
  controls exist, artefact unchanged) → approver needs evidence.upload and
  the run read → claim → uploadEvidenceFile as the approver
```

The new enum value ships in two deploys, as `PROCESS_MAP` and `MODULE` did:
this deploy adds the value and teaches every reader, with
`EVIDENCE_PROPOSALS_IMPLEMENTED = false`; the next flips it in a commit of its
own once this image is published.

## Files

| File | Role |
| --- | --- |
| `prisma/schema/enums.prisma`, migration `20261220150000_agent_proposal_evidence_kind` | `AgentProposalKind.EVIDENCE` (`ADD VALUE IF NOT EXISTS`) |
| `src/lib/agentic/code-execution/run-code-tool.ts`, `binding-types.ts` | Produced → released hand-off; `takeReleasedResult` |
| `src/lib/agentic/tool-runner/tools.ts` | A `run_code` DONE step records `codeResult` |
| `src/lib/agentic/code-execution/code-step-view.ts` | Client-safe parse of a code step and its files |
| `src/lib/agentic/code-execution/code-file-kind.ts` | Extension → type; magic-byte check for inline images |
| `src/lib/agentic/code-execution/proposed-evidence.ts` | Strict `ProposedEvidenceSchema` |
| `src/app-layer/usecases/agent-run-code.ts` | List and read a run's files; propose a file as evidence |
| `src/app-layer/usecases/evidence-proposal.ts` | Brake, composer, storability, controls, approval preparation, approver rule, apply |
| `src/app-layer/usecases/agent-proposals.ts`, `agent-proposal-diff.ts` | EVIDENCE in parsing, preparation, approval dispatch and the review diff |
| `src/lib/agentic/proposal-kind-rollout.ts`, `proposal-labels.ts`, `proposal-approve-permission.ts`, `proposal-refusal-keys.ts`, `proposal-diff-status.ts` | Brake and readers of the kind |
| `src/app/api/t/[tenantSlug]/agent-runs/[id]/code-files/…` | The file route and the evidence-proposal route |
| `src/app/t/[tenantSlug]/(app)/agents/runs/[runId]/CodeStepPanel.tsx`, `AttachEvidenceDialog.tsx`, `page.tsx`, `AgentRunDetailClient.tsx` | The timeline |
| `src/components/agentic/CodeFileView.tsx`, `ProposalDiffPanel.tsx` | A file as reviewers see it |

## Decisions

- **A new kind, not a reused one** (owner decision D-CX-8). The design
  assumed "the existing evidence proposal"; there was none. A kind keeps the
  proposal queue's four-eyes, expiry and audit for the step that turns a
  model-made file into a compliance record.
- **The compose rule decides self-approval** (D-CX-9). The asker is recorded
  as `composedByUserId`, so `agentComposeNeedsSecondApprover` (on by default)
  applies unchanged; nothing new to configure.
- **The approver needs the run read as well as `evidence.upload`.** They must
  be able to open the file they are approving; an EDITOR without the agent
  activity view is refused by name, and the queue does not offer them Approve.
- **The artefact is re-read before the claim.** A file gone or changed since
  it was asked for refuses with the proposal still pending, rather than
  claiming it and failing after.
- **Approve-with-edits is refused for the kind**, as for `PROCESS_MAP`: the
  file is the record, and an edited title belongs in a new request.
- **Only the released result is recorded.** The ledger has never kept tool
  results; a code step is the exception because its output is what the person
  reviewing the run needs, and only what the guard let the model see is kept.
  A step from before this deploy says its output was not kept.
- **SVG is never inline.** The program, and so the model, wrote every byte;
  only raster images whose magic bytes agree with their name render, and every
  answer is sandboxed.
- **The attach button is a secondary action**, held by the primary-ratio
  ratchet; the page's primary actions stay the run's own.
