# 2026-12-25 — Repairs from the final review of the reasoning programme

**Commit:** `fix(frameworks): a mapped control is never called linked, and the register says what merged`

A last agent review read what is on main and in completion package FC2. This note holds the code half of its repairs.
The register's half is in `2026-12-24-reasoning-register-corrections.md`. Another agent reviewed these repairs before the
merge and raised four; what they changed is written into the sections below.

## Design

**No control is described by another control's route.** A requirement can lose two controls at once: one linked
to it, one that only a mapping brings. The row's `via` was DIRECT, so its badge read "Linked directly" over both. The
answer now carries `routes`, one per control in the order of `controlIds`: `via`, the mapping, and where the control's
own link lands. The badge and the line under it name one route, the witness's. The panel writes the mapping beside a mapped control
whose strength or linked requirement is not the one they name. That covers a linked requirement, and one that two
controls reach through two mappings. Nothing was removed from the answer, and an older answer without `routes` draws the
names with no claim.

**The notice about other codes needs something left out.** `findUnalignedMappings` said "what your other frameworks
reach is not shown" for every workspace that opened NIS2. It now reads where those mappings start from and asks, in one
more read, whether the workspace holds a control there. The question covers both catalogue rows of the source framework
and both spellings of its codes, as inherited coverage does.

**One loader.** `createDbEdgeLoader` made one read per requirement visited and had no caller left in the product. It is a
test helper now (`tests/helpers/per-requirement-edge-loader.ts`), the plain reading `preloadMappingEdges` is compared
with. The repository method only it used is gone.

**What the chain's oracle shares.** Its header now names three answers it does not work out for itself: whether an
entry reconciles with its quote, what stops a quote from being offered, and whether a linked invoice has a record that
still stands. "No mismatch" shows nothing about the rules behind those three. The chain suite spells out its expected
answer for each of them.

**The offline check.** Two accepted revisions of one document are refused by name (`TWO_EVIDENCE_REVISIONS`); the last
one listed used to win. A refused line carries its number in the file, blank lines counted.

## Files

| File | Role |
|---|---|
| `src/app-layer/usecases/framework/evidence-gaps.ts`, `EvidenceGapPanel.tsx`, `messages/{en,bg}.json` | Each control's route, and its words |
| `src/app-layer/services/unaligned-mappings.ts` | The second question |
| `src/app-layer/usecases/gap-analysis.ts`, `RequirementMappingRepository.ts`, `docs/requirement-mapping-sets.md` | The old loader taken out |
| `src/lib/audit-snapshot-offline/validate.ts` | The new refusal, and line numbers |
| `src/app-layer/usecases/crm/invoice-evidence-chain.ts`, `tests/helpers/crm-evidence-chain-oracle.ts` | The number of reads, and what the oracle shares with the chain |

## Decisions

- **Mark the mapped control rather than leave it out.** It does lose its evidence, and it does reach the requirement.
- **Past the read limit the notice stays.** Nobody can then say that nothing is left out.
- **The full-loss rule did not change.** The roadmap and the help guide were wrong about it: a control resting on evidence
  due for review keeps the mark off.
- **The guard over the offline folder lets one more file name it, `docs/reasoning/Review.csv`.** The register is a table,
  not a document file, and it cites those files. Any other table or script is refused, in that folder too.

## Risk and rollback

STANDARD: no schema, permission, session or audit change. The answer gains one member. Rollback: revert the commit.
