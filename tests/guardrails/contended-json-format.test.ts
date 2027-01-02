/**
 * Contended JSON files keep their own serialisation format (#3290).
 *
 * THE DEFECT
 * ──────────
 * Several JSON files are edited by multiple branches at once and each has its
 * own format, with nothing asserting it. A writer that guesses — a conflict
 * resolver's default indent, a `json.dumps` kwarg, a formatter-on-save —
 * rewrites the whole file while the intended change is one line. The merge is
 * CLEAN, nothing is flagged, and every branch behind it now conflicts on lines
 * nobody meant to touch.
 *
 * Three incidents in one day, all caught by a habit rather than a control:
 *
 *   1. `ci-checks-unreachable-before-merge.json` — adding ONE registry entry
 *      with `json.dumps(..., sort_keys=True)` gave 35 insertions / 30 deletions,
 *      because `sort_keys` also reorders each entry's inner keys. Caught only by
 *      checking the diff was purely additive; redone as +5/-0.
 *   2. `doc-classification.json` — a resolver defaulted to 2-space against the
 *      file's 4 and turned a 3-line change into a whole-file rewrite, on a file
 *      THREE branches were editing. It would have merged cleanly.
 *   3. `messages/en.json` + `bg.json` — caught pre-commit by reading
 *      `git diff --numstat`, specifically because of incident 2.
 *
 * "Look at the diffstat before committing" is a habit, not a control. This is
 * the control.
 *
 * WHY ROUND-TRIP AND NOT "PARSES AS JSON"
 * ───────────────────────────────────────
 * Every one of these files parses fine in every format. Parseability is exactly
 * what makes the corruption invisible, so the assertion has to be that
 * `serialise(parse(raw)) === raw` BYTE FOR BYTE under the file's own declared
 * format — which also documents that format where a writer will look for it.
 *
 * MEASURED: there is no convention to converge on
 * ──────────────────────────────────────────────
 *   ci-checks-unreachable-before-merge.json   indent 4   ASCII-escaped
 *   doc-classification.json                   indent 4   non-ASCII literal
 *   messages/en.json                          indent 2   non-ASCII literal
 *   messages/bg.json                          indent 2   non-ASCII literal
 *   ui-core-classification.json               indent 1   MIXED — see EXEMPT
 *
 * Four distinct formats, each undiscoverable without measuring the file first.
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

const ROOT = path.resolve(__dirname, '../..');

interface Format {
    readonly indent: number;
    /** true = non-ASCII is `\uXXXX`-escaped, as Python's `ensure_ascii=True`. */
    readonly escapeNonAscii: boolean;
    readonly trailingNewline: boolean;
    /**
     * sha256 of every key in document order, which the round-trip CANNOT see.
     *
     * A MUTATION RUN FOUND THIS GAP, and it is the gap that matters: re-writing
     * the registry with `sort_keys=True` changes 32 lines on disk — reordering
     * each entry's inner keys from `kind/reason/coveredBy` to
     * `coveredBy/kind/reason` — and the round-trip still PASSED, because
     * `JSON.parse` -> `JSON.stringify` reproduces whatever order is on disk.
     *
     * So the format check alone would have missed INCIDENT 1, the one that
     * motivated this guard. A digest is one line per file instead of thousands
     * of key names, and any reorder changes it.
     */
    /**
     * OPTIONAL, and the omissions are deliberate — see `messages/*.json` below.
     *
     * Only declare it where key order is an INVARIANT. A file that legitimately
     * gains keys on most PRs has no stable key order, so a digest there fails on
     * every honest addition and trains people to update the hash reflexively,
     * which destroys the signal it exists to carry.
     */
    readonly keyOrderSha?: string;
}

const GOVERNED: Readonly<Record<string, Format>> = {
    'tests/guardrails/ci-checks-unreachable-before-merge.json': {
        indent: 4,
        escapeNonAscii: true,
        trailingNewline: true,
        // Updated 2026-10-10: one entry added for `laya-image.yml:build-scan-push`,
        // Step 6d's dispatch-only image publish. The digest moves when a key is
        // added, which is the point — it makes editing a contended file a
        // deliberate act recorded in two places rather than one.
        //
        // Updated again 2026-10-11: one entry added for `ci.yml:laya-image`, the
        // path-scoped PR build of that same image. 72 keys. The file diff is
        // +6/-1 — five lines of new entry plus one replaced `coveredBy` value —
        // so the FORMAT half round-tripped untouched and only the key-order
        // digest moved, which is this pin working as designed.
        //
        // Updated again 2026-10-14: one entry added for
        // `main-ci-failure-notice.yml:notice` (#3505) — the `workflow_run` job
        // that opens an issue when a run on `main` fails. The diff is +5/-0, a
        // pure append, so again only this digest moved. Worth noting WHY that
        // job had to be registered rather than fixed: it is the one job in the
        // repo that is unreachable from a pull request ON PURPOSE, since its
        // whole function is to react to a run that has already merged.
        //
        // And again, hours later: TWO entries REMOVED — `ci.yml:laya-image` and
        // `laya-image.yml:build-scan-push` — because the Laya image estate was
        // retired (owner decision, same day). 19 keys down to 17.
        //
        // The two edits CONFLICTED on this line, which is the pin working as
        // designed and worth recording as the worked example: both branches were
        // green alone, both moved the digest, and git cannot merge two different
        // hashes. Resolving it meant re-applying the deletion to the version of
        // the registry that already carried the addition and recomputing — not
        // picking a side, which would have left the file and the digest
        // describing different documents.
        //
        // First time this pin has recorded a DELETION rather than an addition.
        // The digest cannot tell the two apart, which is why the reason is
        // written rather than inferred from the count.
        // Updated again 2026-10-17: one entry added for
        // `skills-evaluate.yml:record` (#3666), the manual job that records
        // skill evaluations with the repository secret. A pure append, +5/-0.
        // Updated again 2026-10-20: one entry added for
        // `scanner-image.yml:build-scan-push`, the dispatch-only publish of the
        // harness scanner's image for Inflect's own estate. A pure append, +5/-0.
        // And again the same day: `scanner-vm.yml:scanner-vm`, the dispatch-only
        // workflow that configures and starts that scanner on the VM. +5/-0.
        // Updated 2026-10-23: two entries for the public docs site —
        // `docs-site.yml:deploy` (main-only Pages deploy) and
        // `docs-site.yml:pull_request.paths` (its path-scoped PR build). A
        // textual insert before `ghcr-publish.yml`, +10/-0; no key moved.
        //
        // Updated 2026-10-24 for `queue-failure-attribution.yml:attribute`
        // (#3307), inserted in ALPHABETICAL position after
        // `queue-candidate-sweep.yml:sweep` rather than appended: a mid-file
        // insert touches only its own lines, where appending rewrites the
        // previous entry's closing brace and two PRs then conflict on a line
        // neither of them meant to edit. +5/-0.
        //
        // Updated 2026-10-31 for `vm-capacity.yml:vm-capacity`, the
        // dispatch-only, read-only capacity snapshot of the production VM (the
        // AI roadmap's capacity budget, C0). Its key sorts last, so it is an
        // append; git aligns the old closing brace with the new entry's, +5/-0.
        //
        // Updated 2026-11-10 for `vm-check.yml:vm-check`, the dispatch-only
        // read-only checks of the production VM from a fixed list. Its key
        // sorts after `vm-capacity`, so it is an append again, +5/-0.
        //
        // Updated 2026-11-11 for `retriever-benchmark.yml:bench` and
        // `retriever-benchmark.yml:summary`, the dispatch-only benchmark that
        // decides D-L4-3 on a GitHub runner. Inserted in ALPHABETICAL position
        // before `secret-rotation.yml`, so no neighbour's brace moved, +10/-0.
        // Updated 2026-11-11 for `garak.yml:garak`, the nightly LLM red-team
        // (docs/ai-architecture/garak.md Phase 1). Inserted in alphabetical
        // position before `ghcr-publish.yml:build-push` ('ga' < 'gh'), +5/-0.
        // Both 2026-11-11 entries merged together: the digest is over the file
        // holding both, computed with the guard's own keyOrder.
        // Updated 2026-11-12 for `vm-apply.yml:vm-apply`, the dispatch-only
        // named changes to the production VM. Its key sorts between
        // `scanner-vm` and `vm-capacity`, so it is a mid-file insert, +5/-0.
        // Merged 2026-11-12: the digest is over the file holding the
        // 2026-11-11 entries and `vm-apply.yml:vm-apply` together.
        // Updated 2026-11-12 for `agent-evals.yml:inspect`, the nightly Inspect
        // evaluation of the product's own engines (docs/ai-architecture/inspect.md
        // Phase 1). Inserted in alphabetical position first, before
        // `bundle-analyze.yml:analyze` ('ag' < 'bu'), +5/-0.
        // Merged 2026-11-12 with #5360: the digest is over the file holding the
        // final batch's entries and `vm-apply.yml:vm-apply` together.
        // Updated 2026-11-15 by a DELETION: `scanner-image.yml:build-scan-push`
        // went with the workflow and the in-repo harness scanner (scanent #26;
        // the VM runs scanent's own image). -5/+0; no other key moved.
        // Updated 2026-11-15 for tei-embed's patched TEI image (Retriever 1.1,
        // owner decision option B on #5687): `ci.yml:tei-embed-image`, its
        // path-scoped PR build, before `ci.yml:test-summary` ('tei' < 'tes'),
        // and `tei-embed-image.yml:build-scan-push`, its dispatch and weekly
        // publish, before `vm-apply.yml` ('t' < 'v'). Two mid-file inserts,
        // +10/-0.
        // Merged 2026-11-15: the digest is over the file without the scanner's
        // entry and with both tei-embed entries.
        // Updated 2026-11-15 for the postgres-pgvector image (vector store
        // Phase 1.1, D-L4-1 and D-L4-8): `ci.yml:postgres-image`, its
        // path-scoped PR build, before `ci.yml:tei-embed-image` ('p' < 't'), and
        // `postgres-pgvector-image.yml:build-scan-push` and `:decide`, its
        // scheduled publish, before `queue-candidate-sweep.yml` ('p' < 'q').
        // Three mid-file inserts, +15/-0.
        // Updated 2026-11-24 for the nightly whole-product mobile audit (#5899):
        // `mobile-audit.yml:audit` and `mobile-audit.yml:notify`, before
        // `override-freshness.yml` ('m' < 'o'). Two mid-file inserts, +10/-0.
        // Updated 2026-11-27 for the parse-fidelity measurement (document
        // parsing Phase 0.3): `parse-fidelity.yml:docling`, dispatch only,
        // before `postgres-pgvector-image.yml` ('pa' < 'po'). One mid-file
        // insert, +5/-0.
        // Updated 2026-12-04 for the weekly TLS key-exchange check (#6086):
        // `tls-key-exchange.yml:hybrid-group` and `:notify-on-failure`, after
        // `tei-embed-image.yml` and before `vm-apply.yml` ('te' < 'tl' < 'v').
        // Two mid-file inserts, +10/-0.
        // Updated 2026-12-08 for the collector's sandbox image (#5331):
        // `ci.yml:collector-image` between `ci.yml:codeql` and
        // `ci.yml:coverage-gate` ('cod' < 'col' < 'cov'), and
        // `collector-image.yml:build-scan-push` after the `ci.yml:` block and
        // before `dast-full.yml` ('ci.' < 'collector-' < 'dast'). Two mid-file
        // inserts, +10/-0. First written APPENDED at the end, which kept the
        // format and the diffstat but broke the sorted order this file keeps —
        // caught here, which is the check doing exactly its job.
        // Updated 2026-12-09 for the dependency-drift automation (#6176):
        // `override-freshness.yml:update`, the job that opens the pull request
        // moving the lagging lockfile entries, after
        // `override-freshness.yml:freshness` ('f' < 'u') and before
        // `parse-fidelity.yml` ('o' < 'pa'). One mid-file insert, +5/-0.
        // Updated 2026-12-18 for the PM module's perf run (F3):
        // `pm-perf.yml:plans`, the nightly plan checks, after
        // `parse-fidelity.yml:docling` ('pa' < 'pm') and before
        // `postgres-pgvector-image.yml` ('pm' < 'po'). One mid-file insert,
        // +5/-0.
        // Updated 2026-12-19 for the code sandbox's image (agent code
        // execution, D-L1-17): `ci.yml:code-runner-image` before
        // `ci.yml:codeql` ('code-' < 'codeq', '-' sorting before 'q'), and
        // `code-runner-image.yml:build-scan-push` after the `ci.yml:` block and
        // before `collector-image.yml` ('cod' < 'col'). Two mid-file inserts,
        // +10/-0, no existing key moved.
        // Both inserts above, merged: the hash is over the file holding all three.
        // Updated 2026-12-21 for `restore-drill.yml:restore-drill` (#6096), the
        // monthly restore of the production backup. A mid-file insert before
        // `retriever-benchmark.yml:bench` ('res' < 'ret'), +5/-0; the two
        // freshness entries above it were reworded and no other key moved.
        // Updated 2026-12-22 for `rag-eval-on-revision.yml:decide` (Ragas 3.2),
        // which opens the issue saying a measurement is due. A mid-file insert
        // before `rag-eval.yml:rag-eval` ('-' < '.'), +5/-0; that entry was
        // reworded and no other key moved.
        // Updated 2026-12-22 for the jobs that write what a package-running job
        // found, each inserted beside that job: `garak.yml:issue`,
        // `parse-fidelity.yml:issue`, `rag-eval.yml:issue`,
        // `rag-eval-on-revision.yml:issue` and `override-freshness.yml:propose`.
        // Five mid-file inserts, no existing key moved.
        // Updated 2026-12-22 for the weekly Web Bot Auth directory check:
        // `web-bot-auth-directory.yml:notify-on-failure` and `:validate`, after
        // `vm-check.yml` ('v' < 'w'), so the last two keys of the file. +10/-0.
        // Updated 2026-12-22 for the PM module's latency run (A41b):
        // `pm-perf.yml:latency` before `pm-perf.yml:plans` ('l' < 'p'). One
        // mid-file insert, +5/-0.
        // Both are in the digest, recomputed over the merged file.
        //
        // Updated 2026-12-29: one entry added for `evaluation-switches.yml:read`,
        // the dispatch-only read of the three evaluation switches. 61 keys, +5/-0.
        //
        // Updated 2027-01-01: `ci.yml:queue-tested` added after
        // `ci.yml:collector-image`, the push-only job that lets main skip the
        // jobs the merge queue already passed. 63 keys, +5/-0.
        // Updated 2026-12-31 for the PM module's weekly launch load:
        // `pm-launch-load.yml:launch` before `pm-perf.yml:latency` ('l' < 'p').
        // 64 keys, one mid-file insert, +5/-0.
        keyOrderSha: '5b2830e90da738e636c9a4b4e210c1a381d3ac55afe2d2707a351b71f58fd7e2',
    },
    'docs/_status/doc-classification.json': {
        indent: 4,
        escapeNonAscii: false,
        trailingNewline: true,
        // Moved 2026-10-13 by ADDING one entry (the TypeSafe customer notice),
        // not by reordering: the file is sorted and the new key landed in its
        // sorted position, so the diff is three lines. Recorded here because
        // this pin cannot tell an addition from a `sort_keys` rewrite — and the
        // first attempt at that edit WAS the rewrite this pin exists for, a
        // `json.dumps(indent=2, sort_keys-style)` that changed 831 lines while
        // the file still parsed.
        //
        // Moved 2026-10-17 by ADDING two entries in their sorted positions
        // (docs/a2a-threat-model.md and docs/integration-passport.md, step 0c
        // of the agentic IAM plan). No existing key moved.
        // Moved 2026-10-17 the same way: one entry added in sorted position
        // (docs/agentic-audit-procedures.md, step 0d of #3654).
        // Moved again 2026-10-17 by one sorted ADDITION, the scanner DPIA
        // (#3664): a three-line diff, +3/-0.
        // Moved 2026-10-18 by one sorted ADDITION, docs/a2a-mapping.md (step
        // 2e, #3673): +3/-0.
        // Moved 2026-10-19 by one sorted ADDITION,
        // docs/agent-harness-scanner-onboarding.md (step 4a, #3678): +3/-0.
        // Moved 2026-10-19 by one sorted ADDITION,
        // docs/agentic-audit-reliance-memo.md (step 4d, #3681): +3/-0.
        // Moved 2026-10-19 by one sorted ADDITION,
        // docs/agentic-iam-managed-service.md (step 4e, #3682): +3/-0.
        // Moved 2026-10-20 by one sorted ADDITION,
        // docs/sap-agent-integration-roadmap.md (the SAP roadmap, #3859): +3/-0.
        // Worth recording what the writer did, since this pin is aimed at it: the
        // edit re-serialised the whole `docs` map through `sorted()` — the
        // rewrite shape this digest exists for. It was a no-op only because the
        // file was already sorted, which the +3/-0 diff is the evidence for. The
        // digest moved because of the ADDITION, as it does for every honest one;
        // it is not evidence that nothing else moved. The diff is.
        // Moved 2026-10-20 by one sorted ADDITION,
        // docs/adr/0003-a2a-host-consumers.md (#3861): +3/-0. The guard that
        // found it was `docs-accuracy`'s "every doc on disk is classified" —
        // the ADR had been committed three commits earlier and never
        // classified, which no amount of reading the diff had surfaced.
        // Moved 2026-10-21 by one sorted ADDITION, docs/runbooks/joule-byoa.md
        // (#3865, the Joule BYOA runbook): +3/-0 against main.
        //
        // Worth recording what went wrong first, since this pin is aimed at it.
        // The first attempt appended THREE entries at the end of the map with a
        // Python `json.dump(indent=4)` — so the keys were out of sorted position
        // AND two of them were `docs/implementation-notes/**`, which this file's
        // own `description` field says in as many words must never appear here
        // because that subtree is classified BY PATH. The file documented its own
        // constraint and I added the entries anyway. CI caught it three ways at
        // once: this digest, the round-trip, and docs-accuracy's path-derived
        // check.
        //
        // Moved 2026-10-21 by one sorted ADDITION,
        // docs/adr/0004-interactive-agent-runs.md (#3868 step 1, M1's ADR):
        // +3/-0, inserted textually after the 0003 entry so no existing key
        // moved. 153 entries.
        //
        // Worth recording, because the pin caught the writer rather than the
        // diff this time. The first attempt DID use a Python round-trip —
        // `json.dumps(indent=4)` through an OrderedDict — and it produced the
        // correct +3/-0 for the `docs` map while silently rewriting the
        // `description` field, because `json.dumps` defaults to
        // `ensure_ascii=True` and this file is declared `escapeNonAscii: false`.
        // Every em-dash in that one long line became `\u2014`. The diffstat read
        // 4 insertions / 1 deletion and looked like a one-line touch; what it
        // actually was is the whole-file-rewrite class, scoped to the only line
        // containing non-ASCII. Reverted and redone as a textual insert.
        //
        // So the two halves of this Format caught different things: the
        // `escapeNonAscii` round-trip would have caught the revert-worthy part,
        // and this digest caught the honest addition. Neither sees the other's.
        //
        // Moved 2026-10-22 for `docs/sap/metadata/README.md` (#3871 prep), a
        // +3/-0 textual insert. The digest changes on ANY added key, so this
        // line moving is expected and is not evidence of a reorder — the
        // failure message's "shape of a sort_keys rewrite" hint fits the
        // reorder case and reads as an accusation in the addition case. Both
        // writers were tried here and produced the SAME digest, because the
        // file is already fully sorted; the textual insert was kept anyway, per
        // the note above.
        //
        // Moved 2026-10-23 for `docs/docs-site.md` (the public docs site), a
        // +3/-0 textual insert in sorted position.
        // Moved 2026-10-24 for `docs/a2a-host-consumer-pilot-runbook.md`
        // (#4054), the same shape: a +3/-0 textual insert in sorted position,
        // before `docs/a2a-mapping.md` because 'h' < 'm'. No existing entry
        // moved, which is the distinction this digest exists to draw — the
        // round-trip cannot tell one added key from a `sort_keys` rewrite.
        // Moved 2026-10-24 by three sorted ADDITIONS, the Claude agent designs
        // (docs/claude-agent-sdk-design.md, docs/claude-managed-agents-design.md,
        // docs/claude-tool-runner-design.md), one contiguous textual insert
        // between `docs/ci-local.md` and `docs/cloud-storage.md`: +9/-0.
        // RECOMPUTED, not picked — and this is the case where the distinction
        // matters most. #4499 (the AI-architecture roadmap docs) and #3872 (the SAP
        // MCP runbook) each added entries in different sorted positions, so the
        // merged file's key ORDER is neither branch's. Taking either side's digest
        // would leave this red; worse, a digest that happened to match would be
        // asserting a key order the file no longer has.
        //
        // Derived with the guard's own `keyOrder`/`keyOrderSha` over the merged
        // file, then confirmed by running the guard. Unlike a counted baseline,
        // a digest cannot be composed by arithmetic.
        //
        // Moved 2026-10-30 by two sorted ADDITIONS, the owner's two additions
        // to the AI architecture roadmap: docs/ai-architecture/web-bot-auth.md,
        // after `docs/ai-architecture/weaviate.md` ('wea' < 'web'), and
        // docs/ai-architecture/mastercard-agent-pay.md, between `langfuse.md`
        // and `modal-inference.md`. Two textual inserts, +6/-0 against main.
        // The previous digest was first recomputed over main's file and
        // matched, so the additions are the only change.
        //
        // Moved 2026-11-18 by two sorted ADDITIONS, the docs sync's two new
        // developer docs: docs/assistant.md, after `docs/app-layer.md`
        // ('ap' < 'as'), and docs/knowledge-store.md, after
        // `docs/keyboard-shortcuts.md` ('ke' < 'kn'). Two textual inserts,
        // +6/-0 against main; the previous digest was recomputed over main's
        // file first and matched.
        //
        // Moved 2026-11-22 by one sorted ADDITION, docs/mobile-roadmap.md (the
        // mobile-view audit and roadmap), +3/-0 against main; the previous
        // digest matched main's file before the insert.
        //
        // Moved 2026-11-23 by two sorted ADDITIONS: docs/mobile-audit.md (the
        // mobile audit harness and E2E project), before `docs/mobile-roadmap.md`
        // ('au' < 'ro'), and the drafted Step 6a customer notice
        // docs/notices/2026-11-23-anthropic-hosted-managed-agents.md, after the
        // TypeSafe notice ('2026-10' < '2026-11'). Recomputed with this guard's
        // own `keyOrder` over the merged file.
        //
        // Moved 2026-11-25 by one sorted ADDITION, docs/calendar-push-design.md
        // (epic #5937), before `docs/calendar-surface-do-not-touch.md`
        // ('pu' < 'su'), +3/-0 against main; the previous digest matched main's
        // file before the insert.
        //
        // Moved 2026-11-25 by one sorted ADDITION, the DSAR erasure runbook
        // docs/runbooks/dsar-erasure.md (#5802), after `docs/rsc-guidelines.md`
        // ('rs' < 'ru') and before `docs/runbooks/enabling-the-flue-engine.md`
        // ('ds' < 'en'), +3/-0 against main; recomputed with this guard's own
        // `keyOrder` over the file merged with #5937's addition.
        //
        // Moved 2026-11-25 by two sorted ADDITIONS, the calendar vendor
        // runbooks (#5957): docs/runbooks/calendar-vendor-verification.md,
        // after `docs/rsc-guidelines.md` and before `docs/runbooks/dsar-erasure.md`
        // ('ca' < 'ds'), and docs/runbooks/google-calendar-oauth-verification.md,
        // after `failed-migration-recovery.md` and before `joule-byoa.md`
        // ('f' < 'g' < 'j'). Two textual inserts, +6/-0 against main; the
        // previous digest matched main's file before the inserts.
        //
        // Moved 2026-11-28 by one sorted ADDITION, docs/isa-integration-design.md
        // (#6013), after `docs/integration-registry-sync-architecture.md`
        // ('integ' < 'isa') and before `docs/jml-hris-write-back-design.md`,
        // +3/-0 against main; the previous digest matched main's file before
        // the insert, and this one is the guard's own reading of the merged file.
        //
        // Moved 2026-11-29 by one sorted ADDITION, docs/auditor-workspace-design.md
        // (#6029), after `docs/attributions.md` and before
        // `docs/audits-surface-do-not-touch.md` ('audito' < 'audits'), +3/-0
        // against main; the previous digest matched main's file before the insert.
        //
        // Moved 2026-12-03 by one sorted ADDITION,
        // docs/post-quantum-cryptography-design.md (#6085), after
        // `docs/plan-prisma-7-migration.md` and before
        // `docs/primitives-api-reference.md` ('pl' < 'po' < 'pr'), +3/-0 against
        // main; the previous digest matched main's file before the insert.
        //
        // Moved 2026-12-05 by one sorted ADDITION, docs/cryptography-inventory.md
        // (#6087), after `docs/coverage-policy.md` and before `docs/dast.md`
        // ('co' < 'cr' < 'da'), +3/-0 against main; the previous
        // digest matched main's file before the insert.
        //
        // Moved 2026-12-12 by six sorted ADDITIONS, the Inflect Business P00
        // folder docs/inflect-business/ (README, acceptance-cases, journeys,
        // module-contracts, nap-responsibilities, ownership-map), one block
        // after `docs/incident-response.md` and before
        // `docs/infleqt-audit-roadmap.md` ('inflec' < 'infleq'), +18/-0, and
        // by one sorted ADDITION, docs/microsoft-agent-365-integration-design.md
        // (#6344): +3/-0. RECOMPUTED over the merged file with the guard's own
        // `keyOrderSha`, not picked from either side.
        //
        // Moved 2026-12-13 by two sorted ADDITIONS, docs/reasoning/REVIEW.md
        // and docs/reasoning/ROADMAP.md (the evidence-gap projection
        // experiment), one block after `docs/rate-limiting.md` and before
        // `docs/requirement-mapping-sets.md` ('rat' < 'rea' < 'req'), +6/-0.
        //
        // Moved 2026-12-17 by one sorted ADDITION,
        // docs/inflect-business/islestone-module.md (the Islestone module
        // migration map), after `docs/inflect-business/acceptance-cases.md`
        // and before `docs/inflect-business/journeys.md` ('a' < 'i' < 'j'),
        // +3/-0 against main; the previous digest matched main's file before
        // the insert.
        //
        // Moved 2026-12-19 by one sorted ADDITION,
        // docs/agent-code-execution-design.md (D-L1-17, agent code
        // execution), after `docs/adr/0004-interactive-agent-runs.md` and
        // before `docs/agent-harness-contract.md` ('agent-c' < 'agent-h'),
        // +3/-0, and by one sorted ADDITION,
        // docs/inflect-business/sales-metrics.md (Inflect Business P11.1a, the
        // CRM sales metric dictionary), after
        // `docs/inflect-business/ownership-map.md` and before
        // `docs/infleqt-audit-roadmap.md` ('o' < 's'; 'inflec' < 'infleq'),
        // +3/-0. RECOMPUTED over the merged file with the guard's own
        // `keyOrderSha`, not picked from either side.
        //
        // Moved 2026-12-20 by one sorted ADDITION, docs/agent-memory-design.md
        // (agent memory, Step 1), after
        // `docs/agent-harness-scanner-onboarding.md` and before
        // `docs/agent-skill-standard.md` ('agent-h' < 'agent-m' < 'agent-s'),
        // +3/-0, recomputed with the guard's own `keyOrderSha`.
        //
        // Moved 2026-12-21 by one sorted ADDITION,
        // docs/agent-code-execution-dpia.md (agent code execution, Step 7),
        // after `docs/agent-code-execution-design.md` ('des' < 'dpi'), +3/-0,
        // recomputed with the guard's own `keyOrderSha`.
        // Moved again 2026-12-21 by one sorted ADDITION,
        // docs/agent-code-execution-escape-tabletop.md (Step H), after
        // `docs/agent-code-execution-dpia.md` ('dpi' < 'esc'), +3/-0.
        // Moved again 2026-12-21 by one sorted ADDITION,
        // docs/agent-personas.md (agent personas, Step 1), after
        // `docs/agent-memory-design.md` ('agent-m' < 'agent-p'), +3/-0.
        // Moved again 2026-12-21 by one sorted ADDITION,
        // docs/runbooks/crm-pilot.md (Inflect Business P13.1b), after
        // `docs/runbooks/calendar-vendor-verification.md` and before
        // `docs/runbooks/dsar-erasure.md` ('ca' < 'cr' < 'ds'), +3/-0,
        // recomputed with the guard's own `keyOrderSha`.
        // Moved again 2026-12-25 by one sorted ADDITION,
        // docs/pm-external-agents.md (Islestone module 7.7), after
        // `docs/plan-prisma-7-migration.md` ('pl' < 'pm'), +3/-0, recomputed
        // with the guard's own `keyOrderSha`.
        // Moved 2026-12-26 by ADDING the 45 entries of `docs/pm/` (Islestone
        // module 8.6a) in one sorted block after `docs/pm-external-agents.md`
        // ('-' < '/'), +135/-0, recomputed with the guard's own `keyOrderSha`.
        //
        // Moved 2026-12-26 by one sorted ADDITION, docs/pm/launch-checklist.md
        // (PM module, 9.2), after `docs/pm/intake.md` and before
        // `docs/pm/live-updates.md` ('la' < 'li'), +3/-0; the previous digest
        // matched the file before the insert.
        //
        // Moved 2026-12-26 by one sorted ADDITION, docs/pm/public-links.md
        // (Islestone module 8.4e): +3/-0, recomputed with the guard's own
        // `keyOrderSha`.
        //
        // Moved 2026-12-26 by one sorted ADDITION, docs/module-questions.md
        // (Islestone module 7.9): +3/-0, recomputed with the guard's own
        // `keyOrderSha`.
        //
        // Moved 2026-12-26 by one sorted ADDITION, docs/pm/guests.md
        // (Islestone module 8.4f), after `docs/pm/goals.md` ('go' < 'gu'):
        // +3/-0, recomputed with the guard's own `keyOrderSha`.
        //
        // Moved again 2026-12-27 by one sorted ADDITION,
        // docs/runbooks/client-data-imports.md (Infleqt Audit 6c), after
        // `docs/runbooks/calendar-vendor-verification.md` ('ca' < 'cl' < 'cr'),
        // +3/-0, recomputed with the guard's own `keyOrderSha`.
        //
        // Moved 2026-12-28 by one sorted ADDITION,
        // docs/security/infleqt-audit-security-review.md (#6249), after
        // `docs/security/aisvs-self-assessment.md`: +3/-0, recomputed with the
        // guard's own `keyOrderSha`.
        //
        //
        // Moved again 2026-12-25 by four sorted ADDITIONS, one block after
        // `docs/reasoning/ROADMAP.md`: docs/reasoning/f2-study/ README.md,
        // cases.md, expected-answers.md and moderator-script.md (the F2 study
        // kit), 'RO' < 'f2' < 'req', +12/-0; recomputed
        // with the guard's own `keyOrderSha`.
        // +docs/runbooks/app-domain-move.md: one entry, inserted in its place.
        //
        // Moved 2026-12-31 by one sorted ADDITION,
        // docs/inflect-business/audit-evidence-format.md (P26), after
        // `docs/inflect-business/acceptance-cases.md`: +3/-0, recomputed with
        // the guard's own `keyOrderSha`.
        //
        // Moved 2026-12-31 by one sorted ADDITION, docs/runbooks/erp-cutover.md
        // (Inflect Business P27), after `docs/runbooks/enabling-the-flue-engine.md`
        // ('en' < 'er'), +3/-0; recomputed with the guard's own `keyOrderSha`.
        // Moved 2026-12-31 by one sorted addition, docs/security-copy.md, between
        // docs/sap/… and docs/security-hardening.md: +3/-0.
        //
        // Moved 2027-01-02 by one sorted ADDITION, docs/runbooks/dsar-person-export.md
        // (F4), after `docs/runbooks/dsar-erasure.md` ('e' < 'p'), +3/-0; recomputed
        // with the guard's own `keyOrderSha`.
        keyOrderSha: '753c95e960d00f7dc1fa5067d6e67825b3c6b3c210e94634468d55acd177b70d',
    },
    // NO keyOrderSha for the two catalogues, deliberately. They gain keys on
    // essentially every i18n PR — #3289 added eighteen while this guard was in
    // CI, which is how the omission got measured rather than guessed. A digest
    // here would fail on every honest addition, so every i18n PR would carry two
    // hash updates and people would start updating them without reading, which
    // is worse than no check.
    //
    // The FORMAT check still applies and is the hazard that matters for these:
    // a resolver re-indenting a 5,000-key catalogue is the rewrite that makes
    // every concurrent i18n branch conflict. Key ORDER here is not an invariant;
    // indent and escaping are.
    'messages/en.json': { indent: 2, escapeNonAscii: false, trailingNewline: true },
    'messages/bg.json': { indent: 2, escapeNonAscii: false, trailingNewline: true },
};

/**
 * Files that cannot be governed, with the measurement that says why.
 *
 * `ui-core-classification.json` is MIXED-ENCODING: literal non-ASCII for its
 * first ~34,000 characters and `\uXXXX` escapes after that. Measured, the first
 * divergence is at character 34,064 — the file has `—` where any uniform
 * serialiser emits a literal em-dash. NO single (indent, escapeNonAscii) pair
 * reproduces it, so ANY programmatic rewrite of that file is lossy by
 * construction.
 *
 * Listed rather than silently omitted: leaving the worst file out of the table
 * with no record would be the same invisible gap this guard exists to close.
 * Normalising it means one deliberate commit whose diff is enormous ON PURPOSE
 * and contains nothing else — at which point delete this entry and govern it.
 */
const EXEMPT: Readonly<Record<string, string>> = {
    'docs/_status/ui-core-classification.json':
        'mixed encoding: literal non-ASCII before char ~34064, \\uXXXX escapes after. ' +
        'No uniform serialiser round-trips it; normalise in a dedicated commit first.',
};

function escapeNonAsciiChars(s: string): string {
    let out = '';
    for (const ch of s) {
        const cp = ch.codePointAt(0) ?? 0;
        out += cp > 127 ? `\\u${cp.toString(16).padStart(4, '0')}` : ch;
    }
    return out;
}

/**
 * The serialisation half of a `Format`. `keyOrderSha` is a RECORDED FACT about
 * the file, not an input to writing it, so asking for it here would force the
 * exemption probe below to invent a digest it has no use for.
 */
type Serialisation = Omit<Format, 'keyOrderSha'>;

function serialise(parsed: unknown, fmt: Serialisation): string {
    let out = JSON.stringify(parsed, null, fmt.indent);
    if (fmt.escapeNonAscii) out = escapeNonAsciiChars(out);
    return fmt.trailingNewline ? `${out}\n` : out;
}

/**
 * Every key in document order, depth-first, as one newline-joined string.
 *
 * Arrays contribute their index so a reordered array of objects is visible too.
 */
function keyOrder(value: unknown, prefix = ''): string[] {
    if (Array.isArray(value)) {
        return value.flatMap((v, i) => keyOrder(v, `${prefix}[${i}]`));
    }
    if (value !== null && typeof value === 'object') {
        return Object.keys(value as Record<string, unknown>).flatMap((k) => [
            `${prefix}.${k}`,
            ...keyOrder((value as Record<string, unknown>)[k], `${prefix}.${k}`),
        ]);
    }
    return [];
}

function keyOrderSha(parsed: unknown): string {
    return createHash('sha256').update(keyOrder(parsed).join('\n')).digest('hex');
}

/** First differing character index, or -1. */
function firstDiff(a: string, b: string): number {
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i += 1) if (a[i] !== b[i]) return i;
    return a.length === b.length ? -1 : n;
}

describe('#3290 — contended JSON files round-trip byte-identically', () => {
    it('the table is non-trivial and every entry names a file that exists', () => {
        // Denominator beside the result: a table that lost its entries, or whose
        // paths rotted, would pass every assertion below over nothing.
        expect(Object.keys(GOVERNED).length).toBeGreaterThanOrEqual(4);
        // The digest is opt-in, so it could silently become opt-out-of-entirely.
        // At least one file must carry one, or the key-order half of this guard
        // governs nothing while still reading as present.
        const withDigest = Object.values(GOVERNED).filter((f) => f.keyOrderSha !== undefined);
        expect(withDigest.length).toBeGreaterThanOrEqual(2);
        for (const rel of [...Object.keys(GOVERNED), ...Object.keys(EXEMPT)]) {
            expect(fs.existsSync(path.join(ROOT, rel))).toBe(true);
        }
    });

    it.each(Object.keys(GOVERNED))('%s round-trips byte-identically', (rel) => {
        const fmt = GOVERNED[rel] as Format;
        const abs = path.join(ROOT, rel);
        const raw = fs.readFileSync(abs, 'utf-8');
        const ours = serialise(JSON.parse(raw), fmt);
        if (raw !== ours) {
            const i = firstDiff(raw, ours);
            throw new Error(
                `${rel} is not in its declared format ` +
                    `(indent ${fmt.indent}, ${fmt.escapeNonAscii ? 'ASCII-escaped' : 'non-ASCII literal'}).\n\n` +
                    `  first difference at character ${i} of ${raw.length}\n` +
                    `    on disk: ${JSON.stringify(raw.slice(i, i + 40))}\n` +
                    `    declared: ${JSON.stringify(ours.slice(i, i + 40))}\n\n` +
                    `Something rewrote this file in a different format — a conflict\n` +
                    `resolver's default indent, a formatter-on-save, or a serialiser\n` +
                    `kwarg such as \`sort_keys\`. The file still PARSES, which is why\n` +
                    `nothing else caught it, and every branch editing it now conflicts\n` +
                    `on lines nobody meant to touch.\n\n` +
                    `Re-serialise it in the declared format, or — if the format was\n` +
                    `changed deliberately — update this table in the same diff.`,
            );
        }

        // THE HALF THE ROUND-TRIP IS BLIND TO. Reordering keys leaves the
        // serialisation self-consistent, so only a recorded digest catches it.
        if (fmt.keyOrderSha === undefined) return;
        const sha = keyOrderSha(JSON.parse(raw));
        if (sha !== fmt.keyOrderSha) {
            throw new Error(
                `${rel} has the right FORMAT but its KEY ORDER changed.\n\n` +
                    `  recorded: ${fmt.keyOrderSha}\n` +
                    `  on disk:  ${sha}\n\n` +
                    `The round-trip check cannot see this — \`JSON.parse\` then\n` +
                    `\`JSON.stringify\` reproduces whatever order is on disk, so a\n` +
                    `reordered file is still self-consistent. This is the shape of a\n` +
                    `\`sort_keys=True\` rewrite: on the registry it changes 32 lines\n` +
                    `while every other check stays green.\n\n` +
                    `If keys were reordered deliberately, update the digest in the\n` +
                    `same diff. If not, restore the original order — a reorder makes\n` +
                    `every concurrent branch conflict on lines nobody edited.`,
            );
        }
    });

    it('every EXEMPT file is still genuinely un-round-trippable', () => {
        // A stale exemption is worse than none: it reads as considered and
        // governs nothing. If someone normalises the file, this fails and says
        // to delete the entry — the same no-stale discipline the ratchets use.
        for (const [rel, reason] of Object.entries(EXEMPT)) {
            const raw = fs.readFileSync(path.join(ROOT, rel), 'utf-8');
            const parsed = JSON.parse(raw);
            const anyMatches = [1, 2, 4]
                .flatMap((indent) => [true, false].map((esc) => ({ indent, esc })))
                .some(
                    ({ indent, esc }) =>
                        serialise(parsed, {
                            indent,
                            escapeNonAscii: esc,
                            trailingNewline: true,
                        }) === raw ||
                        serialise(parsed, {
                            indent,
                            escapeNonAscii: esc,
                            trailingNewline: false,
                        }) === raw,
                );
            if (anyMatches) {
                throw new Error(
                    `${rel} is EXEMPT but now round-trips under a uniform format.\n` +
                        `Recorded reason: ${reason}\n\n` +
                        `It was normalised. Delete its EXEMPT entry and add it to\n` +
                        `GOVERNED with the format that matches, in this same diff.`,
                );
            }
        }
    });
});
