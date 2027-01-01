/**
 * Class D — a needle that occurs more than once in what is read.
 *
 * THE DEFECT
 * ──────────
 * An assertion reads a WHOLE FILE and matches a string that appears in
 * several places in it. The named thing can then be deleted and a survivor
 * satisfies the guard. Three instances were proved by hand for #2246, all
 * three of which this detector reproduces with the same multiplicities:
 *
 *   · `audit-s5-readiness-scoring.test.ts:21` — `/frameworkKey\s+String/`
 *     against `prisma/schema/audit-workflow.prisma`, where Audit, AuditCycle
 *     and ReadinessSnapshot each declare that field. Detector: 3 occurrences.
 *     Line 22's `/auditCycleId\s+String\?/`: 2. (Those are the line numbers
 *     AS PROVED in #2246; two later seam edits have moved the same two
 *     assertions to :30 and :31 — the live citation is the `it` block at the
 *     bottom of this file, which is asserted rather than written down.)
 *   · `entra-ei2-group-mapping.test.ts:18` — a test named "the
 *     TenantEntraGroupMapping model is TENANT-SCOPED + uniquely keyed"
 *     asserting `@@index([tenantId])` against the whole of `auth.prisma`.
 *     Detector: 15 occurrences. Fifteen models satisfy an assertion about one.
 *   · `vendor-audit.test.ts:112` — `.toContain('model VendorEvidenceBundle')`,
 *     satisfied by `model VendorEvidenceBundleItem {` eighteen lines below.
 *     Detector: 2. Line 117's `/frozenAt\s+DateTime\?/`: 2.
 *
 * Deleting all three targets together left their suites 18/18 GREEN.
 *
 * `.toContain` IS IN SCOPE, and that is not a detail. The third instance is a
 * `.toContain` — the same defect one matcher away from where the first pass
 * was looking, which is how the class survived a round of fixes.
 *
 * THE PART WORTH INTERNALISING: THE TEST NEED NOT CHANGE
 * ─────────────────────────────────────────────────────
 * `.toContain('model VendorEvidenceBundle')` was UNAMBIGUOUS on the day it
 * was written. It became ambiguous later, when somebody added
 * `VendorEvidenceBundleItem` to the same schema file — a diff that touched no
 * test and turned an assertion into a tautology. So this ratchet will
 * sometimes fire on a PR that changes only `src/` or `prisma/`. That is the
 * detector working, not noise: it is reporting that a source change has just
 * hollowed out an existing guard, which is precisely the event nobody was
 * being told about.
 *
 * THE FIX SHAPE, for anything this reports
 * ────────────────────────────────────────
 *   1. Narrow the READ. `braceBlockAfter(schema, 'model VendorEvidenceBundle
 *      \\{')` gives you the one model; assert `frozenAt` inside it. The
 *      extractors are in `tests/helpers/source-blocks.ts`.
 *   2. Or narrow the NEEDLE so it can only match the thing it names —
 *      `model VendorEvidenceBundle {` with the brace beats the bare prefix.
 *   3. Assert the COUNT when the count is the point: a test named for one
 *      model can assert one occurrence rather than at-least-one.
 *
 * WHAT THIS RATCHET DOES NOT CLAIM
 * ────────────────────────────────
 * Multiplicity is a proxy, not a verdict. Some multi-occurrence assertions
 * are deliberate ("this migration enables RLS on each of its three tables").
 * The claim is narrower and still worth making: an assertion with more than
 * one satisfying site cannot, on its own, tell you the named one still
 * exists. Where that is fine, the ratchet's answer is that adding one must
 * come with removing one — the population only moves down.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import {
    analyseClassD,
    testFilesUnder,
    type ClassDReport,
} from '../helpers/assertion-reach';
import { assertRatchetSlack, ratchetSlackFailure } from '../helpers/ratchet-slack';

/**
 * `expect(<whole file>).toMatch|toContain(<literal>)` sites whose needle has
 * more than one satisfying position in the file that was read.
 *
 * History — only edit DOWNWARD, one line per change.
 *   • 1168 (2026-10-08, Step 5a): −7. The same two narrowings recorded against
 *     `HIGHLY_AMBIGUOUS_NEEDLE_BASELINE` below: four whole-schema `toContain`
 *     needles replaced by one read of the `enum Role` block, and three bare
 *     identifier needles on the access-review detail client replaced by their
 *     `const` declarations. The step's own diff would otherwise have spent this
 *     ratchet's headroom rather than its own.
 *   • 1575 (2026-09-02): seated when this ratchet landed. Measured by AST walk
 *     over every `.ts`/`.tsx` file git lists under `tests/` (2194 files).
 *     Distribution: 797 sites at exactly 2 occurrences, 502 at 3-4, 208 at
 *     5-9, 68 at 10 or more. By directory: guards 659, guardrails 437, unit
 *     401, integration 68, rendered 10.
 *   • 1554 (2026-09-03): re-measured after rebasing onto a main that had
 *     retired four guards and added six test files. Distribution: 786 at
 *     exactly 2, 497 at 3-4, 204 at 5-9, 67 at 10 or more. By directory:
 *     guards 640, guardrails 435, unit 401, integration 68, rendered 10.
 *   • 1467 (2026-09-03, #2246 Class A): −46. 88 guardrail files now mask
 *     comments at the read seam with `codeOf`, and the analyser follows the
 *     mask, so it counts satisfying positions in CODE. A needle whose extra
 *     matches were all in prose was never ambiguous, so most of the drop is
 *     accounting catching up with what those assertions always meant. Two of
 *     the 46 are a real narrowing: the NIST privacy and SSDF seed guards
 *     stopped reading the whole of `prisma/seed.ts` for `provider: 'NIST'`
 *     (satisfied by both NIST blocks) and now bind to `declarationOf(seed,
 *     'nistPrivacyMeta' | 'nistSsdfMeta')`.
 */
// Re-seated 2026-09-02 (#2226): same cause as the sibling span ratchet — twelve
// guard suites over never-applied Terraform and an EKS deploy pipeline were
// deleted, taking their short, repeated YAML/HCL identifiers with them.
// Re-seated 2026-09-03 (#2263): −2. Four sites fixed, two added. The v9 type
// import gave the two Initiatives clients a SECOND `from '@/components/ui/table'`
// line, so org-initiatives-widget's bare needle was satisfied by the type import
// alone; it now names the DataTable value import. table-platform-drift's
// `createColumns` (5x) / `DataTable` (17x) mentions in GUIDE.md collapsed into
// one assertion on the canonical import line, which occurs exactly once.
// Re-seated 2026-09-05 twice, by two branches that landed together — both
// reductions are real and they compose, so the number below is MEASURED on the
// merged tree rather than taken from either side.
//
// Agentic 2/10 (−1): `mcp-server-coverage`'s `/enforceApiKeyScope\(/` needle over
// `src/lib/mcp/resources.ts` was satisfied by either of that file's two call
// sites; the audience/liveness work collapsed both into one
// `assertFrameworkScope` helper, so the needle now names exactly one thing.
//
// Agentic 4/10 (−4): seeding the OWASP Agentic AI Top 10 gave prisma/seed.ts a
// SECOND `provider: 'OWASP'` and two more `CC-BY-SA-4.0` strings, so the AISVS
// seed guard's needles stopped naming AISVS's metadata; it now binds to
// `declarationOf(seed, 'aisvsMeta')`. The OWASP-privacy guard's three whole-seed
// greps went the same way — they were satisfied by an unrelated framework's
// metadata and would have stayed green with the privacy block deleted; replaced
// by one assertion bound to `declarationOf(seed, 'privacyRiskTemplates')`.
//
// A source refactor moving this number is the ordinary case, not a surprise —
// the count is a property of the pair, not of the test. Note 4/10's reduction is
// itself an instance of the defect this ratchet exists to catch: adding a second
// framework to a file made three existing guards stop naming the thing they were
// written for, with no test edited.
//
// Re-seated 2026-09-06 (−2), and this one was ALREADY RED before the branch
// that lowers it. Measured on a pristine checkout of the base commit with no
// local change present: live 1460 against a baseline of 1462, i.e. two units of
// unspent slack sitting on main. With DRIFT_ALLOWANCE at 0 that is not a
// rounding difference, it is exactly the headroom this sentinel exists to
// refuse — two ambiguous needles could have been added and the build would have
// stayed green. The cause is not attributed here on purpose: the improvement
// arrived with somebody else's merge, and inventing a story for it would be
// worse than recording that the number was measured rather than reasoned.

/** At or above this many satisfying positions, the needle names nothing. */
const HIGH_MULTIPLICITY = 5;

/**
 * The sharp end of the same population: needles with five or more satisfying
 * positions.
 *
 * Two occurrences can be a judgement call — a model and its `@@index` line.
 * Five cannot. `@@index([tenantId])` at 15, `"ADMIN"` at 22 and `/OWASP/` at
 * 54 are not assertions about a particular thing at all, and separating them
 * out gives the reduction work an order to run in.
 *
 * History — only edit DOWNWARD.
 *   • 165 (2026-10-08, Step 5a): −2 net. Step 5a's own diff pushed two needles
 *     ACROSS the threshold — `toContain('EDITOR')` on the concatenated prisma
 *     schema (4 → 5, because a new docblock names the role) and
 *     `toContain('canDecide')` on the access-review detail client (3 → 5,
 *     because the connected table added two call sites). Rather than raise the
 *     ceiling, both reads were narrowed to the construct each test is about:
 *     the `enum Role` BLOCK via `braceBlockAfter`, and the three `const`
 *     DECLARATIONS via `toMatch`. Narrowing the enum read retired its three
 *     sibling needles (`ADMIN`, `AUDITOR`, `READER`) too, which is why the
 *     number lands below where it started. Found by measuring every needle in
 *     every test that reads a file this diff touched, in both revisions, and
 *     reporting only the crossings — not by bisection.
 *   • 276 (2026-09-02): seated with the ratchet.
 *   • 271 (2026-09-03): re-measured after the rebase described above.
 *   • 269 (2026-09-03, #2263): the two GUIDE.md mention-needles retired — a
 *     guide legitimately repeats the API it documents, so no needle of that
 *     shape can ever be unique there. Replaced by the canonical import line.
 *   • 252 (2026-09-03, #2246 Class A): −17, same cause as the parent count.
 *     This end of the distribution moves fastest under comment masking: a
 *     needle reaching five-plus positions is usually a short identifier that
 *     a file's own header and section comments repeat.
 *   • 251 (2026-09-05): the whole-seed `/OWASP/` needle (54 positions) retired
 *     with the OWASP-privacy guard's rebinding; the two `CC-BY-SA` needles that
 *     the second OWASP framework pushed to five went with it.
 *   • 239 (2026-09-12, #2501): 240 → 242 → 239. The class fired on a diff that
 *     touched no test, which is the behaviour it exists for. Bare
 *     `/runInTenantContext/` needles read hris-sync.ts and identity-sync.ts
 *     whole; splitting both syncs into several transactions — and writing a
 *     docblock explaining why — took each from four satisfying positions to
 *     five, hollowing out two standing guards with no visible change to them.
 *     The fix bound all three such needles (hris-sync, identity-sync and the
 *     personnel.ts read beside it, which was already past five) to the single
 *     `@/lib/db-context` import line that actually makes a file
 *     tenant-scoped — the thing each test claims. Two crossed in, three
 *     retired, −1 net. RE-SEATED DOWNWARD IN THE SAME DIFF.
 */
//   • 250 (2026-09-06): −1, measured on a pristine base commit exactly as the
//     parent count above was. Same reading, same refusal to invent a cause.
// MEASURED on the merged tree, 2026-09-06: 1457. This branch drained two and
// main's DORA work drained one more, so neither side's number (1459 and 1458)
// describes the result of putting them together. DRIFT_ALLOWANCE is 0 here, so
// the higher of the two would have left a ratchet that cannot see the next
// regression — which is the whole reason it is measured rather than merged.
// • 1431 (2026-09-11, #2246 Class A batch 2): −2. Six guards that already
//   imported the extractors and still matched whole-file RAW text now mask at
//   the read seam (cve-integration-coverage, risk-quantitative-analytics,
//   audit-s1-residual-and-mitigated, trust-center-coverage,
//   rq3-6-loss-event-register, audit-s4-policy-governance — 130 assertion
//   sites, measured). Two of their needles had their extra satisfying
//   positions inside comments, so masking made them unique. RE-SEATED IN THE
//   SAME DIFF, downward: the alternative reading — "the ratchet went red, widen
//   it" — is the exact move #2246 exists to refuse.
// • 1428 (2026-09-12, #2501): −3, the same three bare `/runInTenantContext/`
//   needles described in the HIGHLY_AMBIGUOUS history above, bound to their
//   import line. All three were already ambiguous here before that diff, so
//   this end moves by the full three rather than by the net one.
// • 1420 (2026-09-18, #2622): −2, and THE CAUSE IS NOT AN ASSERTION CHANGE.
//   This entry first said the two whole-file reads in
//   `catalogue-reaches-production` were rewritten as `.includes(...)` calls.
//   That is false — grep that file on this branch and there is no `.includes(`
//   in it, its two needles are `callExpressionOf`/`declarationOf` and were
//   already construct-bound on main, and its entire diff here is one docblock
//   paragraph. The attribution was written from the PR's description instead
//   of from the diff, which is the failure this ratchet's own history is
//   supposed to prevent. Caught in pre-merge review.
//
//   What this PR actually changes in the two test files it touches
//   (`catalogue-reaches-production`, `guards/policy-template-library`) is
//   COMMENT TEXT ONLY — stale prose about ISO 27001 having no production
//   catalogue (#2624). The count moved because a needle is counted ambiguous
//   when it matches more than once IN ITS FILE, and a comment is part of the
//   file: rewriting prose can make a needle unique without touching a single
//   assertion. Worth knowing before hunting for an assertion that moved.
//
//   MEASURED ON THE MERGE, NOT CARRIED OVER. This branch and main each lowered
//   this baseline independently — 1427→1425 here, 1427→1422 there — and the
//   merge conflicted on the line. Neither number is right for the union and
//   picking a side would have been wrong in both directions: the union's live
//   count is 1420. A zero-headroom ratchet is shared state between every open
//   PR, so the value is re-measured on the merged tree rather than resolved by
//   preferring one branch's figure.
//   RE-SEATED 1420 -> 1419 IN THIS SAME PR, for a change made LATER in it.
//   Repointing the AISVS seed-wiring guard at the builder's own function body
//   replaced four whole-file `expect(seed).toContain(...)` reads with
//   `functionBodyOf(...)` ones — and a construct-bound subject leaves the
//   Class D population entirely, so fixing that guard removed a needle from
//   this count. Measured per-branch rather than assumed:
//
//       main alone    1422      main + #2634  1422
//       main + #2632  1419      main + #2635  1422
//                               main + #2636  1422
//
//   Worth recording because it means this baseline is NOT shared state with
//   the four sibling PRs open beside it: none of them moves the count, so the
//   merge order does not matter for this ratchet. The union was measured too,
//   and agrees at 1419.
//   1419 -> 1365 (2026-09-19, the #2246 Class A batch of 20 read seams).
//   Nothing in that diff touched an assertion: masking comments at the READ
//   removes comment occurrences from what each needle is counted against, so
//   54 needles that were ambiguous only THROUGH PROSE became unique. That is
//   the same mechanism the 2026-09-18 note above records for a comment
//   rewrite, applied deliberately and in bulk — three of the 20 mask
//   `readPrismaSchema()`, which is where most of the 54 come from, since the
//   concatenated schema is the most-read file in `tests/`.
//
//   SHARED STATE, AND MEASURED ON THIS TREE ONLY. This is a zero-headroom
//   number shared with every open PR; 1365 is the live count of
//   main@8a46be9c3 + this branch. Two sibling Class A batches were in flight
//   beside it, and any of them that also masks a read will lower it further —
//   so whoever merges second re-measures on the merged tree rather than
//   keeping this figure.
//   1365 -> 1333 (2026-09-20, the second #2246 Class A batch — 22 read
//   seams, 18 of which leave the Class A population). Same mechanism as the
//   1419 -> 1365 note above: masking comments at the READ removes comment
//   occurrences from what each needle is counted against, so 32 needles that
//   were ambiguous only THROUGH PROSE became unique. One of the 22 masks
//   `readPrismaSchema()` (`ai-system-registry`), which is again where a
//   disproportionate share comes from.
//
//   Five assertions in this batch were not merely ambiguous but green ON the
//   prose — the whole point of the Class A campaign — and were retargeted at
//   the construct that ships; that is recorded in the sibling ratchet's
//   history rather than here, because it moves THAT number.
//
//   SHARED STATE, MEASURED ON THIS TREE ONLY. Zero-headroom and shared with
//   every open PR: 1333 is the live count of main@70369107d + this branch. A
//   sibling Class A batch was in flight beside it, so whoever merges second
//   re-measures on the merged tree rather than keeping this figure.
//   1333 -> 1319 (2026-09-20, the THIRD #2246 Class A batch — the six `.sql`
//   seams #2644 had just made visible, converted with `sqlCodeOf`, plus 16
//   TypeScript read seams; 22 files leave the Class A population). Same
//   mechanism as the two notes above, and the split is worth recording: the
//   six `.sql` conversions moved this number by −9 on their own, because a
//   migration's `--` header comments repeat the table and column names the
//   assertions match, and the 16 TypeScript seams account for the other −5.
//   `device-connector` masks `readPrismaSchema()`, which is again a
//   disproportionate share of the second group.
//
//   SHARED STATE, MEASURED ON THIS TREE ONLY. Zero-headroom and shared with
//   every open PR: 1319 is the live count of main@fc8954092 + this branch.
//   Whoever merges second re-measures on the merged tree rather than keeping
//   this figure.
//   1276 -> 1278 (#2246, md/css batch). NOT two new ambiguous needles —
//   two that were always there and could not be seen. `assertion-reach.ts`
//   recognised only `codeOf` and `sqlCodeOf` as maskers, so a read masked with
//   `cssCodeOf` or `mdCodeOf` resolved as `content-transformed`, a capped skip,
//   and left the analysed population entirely. Teaching it both maskers put
//   those reads back, and their needles came with them.
//
//   This is the "gate opened" case the `.sql` note in raw-source-assertions.ts
//   describes, not a regression: the detector-or-backstop question resolves to
//   DETECTOR. Confirmed by direction — `lexableByExtension['.css']` went 8 -> 23
//   on the same diff, so the population grew rather than the debt.
//   1278 -> 1273 (2026-09-23, #2246 Class A batch 5): −5, from eight
//   `tests/guardrails/` read seams converted. Two were masked with `mdCodeOf`
//   and six were NARROWED to the region the test names — a heading list, a
//   `##` section, a table row — and a narrowed read leaves this population
//   rather than shrinking its count, so the −5 is the masked half plus the
//   needles that left with the narrowed reads.
//
//   ONE OF THE FIVE IS THE POINT. `docs/deployment.md` carries six
//   `REDIS_URL` occurrences and a table full of REQUIRED markers, so
//   `redis-prod-required`'s marker assertion was ambiguous here AND an
//   unbounded interior span in Class C — and neither ratchet is what caught
//   it. Converting the read did: downgrading the row the test names left it
//   8/8 green. Two detectors counting a site is not the same as either one
//   failing on it.
//
//   SHARED STATE: zero-headroom and shared with every open PR. 1255 is the
//   live count of main@a76c192d5 + this branch; whoever merges second
//   re-measures on the merged tree rather than keeping this figure.
//
// 1273 -> 1255 (2026-09-23, #2246 Class A batch 6): -18, freed by NARROWING
//   six markdown-reading guards in `tests/guardrails/` onto the document
//   section each one names. Narrowing removes a site from this population
//   wholesale — the subject stops being a whole-file read — so the needles
//   that were ambiguous only because the whole document was in scope leave
//   with it. The ones that mattered: `/helm upgrade --install/` matched 6
//   places in `docs/deployment.md`, `/autoscaling…|HPA/` 13, `/CC BY 4\.0|…/`
//   6 across the NIS2 licence sidecar. Every one of those was a guard whose
//   named section could be deleted while a sibling kept it green.
// 1255 -> 1215 (2026-09-23, #2246 Class A, the ten mixed-target `tests/guards`
//   files): -40, the same mechanism as batch 6 one directory over. 82 raw
//   markdown sites across six guards were bound to the section or the heading
//   lines their own test titles name, which takes the whole subject out of
//   this population. The needles that were ambiguous purely because a
//   670-line runbook was in scope: `--namespace inflect-production` matched
//   20 places in `docs/incident-response.md`, `Rollback` 22, `/\bpage\b/` 14
//   in `docs/design-system.md`, `/params/i` 10 in `docs/codebase-hygiene.md`.
//   Bound to the Rollback playbook, the spacing scale and the pillar headings
//   they are 5, 1, 3 and 1.
//
//   SHARED STATE, and this branch has a sibling: a parallel #2246 branch is
//   converting the other eleven `tests/guards` files, so whoever merges
//   second re-measures on the merged tree rather than keeping this figure.
// 1190 -> 1189 (2026-10-01, T06 of #3003): -1 net, and the arithmetic is worth
//   recording because this ratchet fired on a branch whose only test additions
//   assert on rendered DOM. Adding `TYPE_TO_AUTOCOMPLETE` to `ui/input.tsx` put
//   a SECOND `email: "email"` in the file, which turned
//   `mobile-touch-targets:71` into a needle either map satisfies — exactly the
//   "fires on a diff that changes no test" case this file's header describes.
//   Adding `aria-pressed={isPasswordVisible}` took `/isPasswordVisible/` in
//   `epic55-form-primitives:129` from four places to five. Both were fixed at
//   the assertion: the first read is now bound to `TYPE_TO_INPUTMODE`
//   (-1 here, and it leaves the population), the second needle is now the
//   destructuring pattern (-1 here and -1 from the 5+ count, which lands it
//   back on its own ceiling). Net -1.
// 1190 -> 1188 (2026-10-01, #3050, the T03 overlay work): -2 net, and the
//   arithmetic is +1 then -3 rather than a tidy drain, which is the part worth
//   recording. The +1 was NOT a test edit: `popover.tsx` grew a
//   `const MENU_ITEM = '[role="menuitem"],…'` selector for the new roving-focus
//   handler, and that string was a second textual home for the `role="menuitem"`
//   attribute on `Popover.Item` — so `sheet-popover.test.ts`'s needle for that
//   attribute went 1 -> 2 and the attribute itself became deletable with the
//   guard still green. This is the `VendorEvidenceBundleItem` mechanism named at
//   the top of this file, reached from the SOURCE side. Fixed in the source: the
//   selector now uses unquoted CSS attribute values, which are valid and are not
//   the attribute's own text.
//
//   The -3: `preventDefaultClose` reached FIVE occurrences in `modal.tsx` once
//   Modal.Confirm began passing it while its action is in flight, and two tests
//   (`modal-primitive`, `responsive-modal-sheet`) asserted the bare word while
//   being NAMED for the Escape/backdrop guard specifically. Both now pin
//   `if (preventDefaultClose && !dragged) return;`, which is unique and is the
//   thing each test claims. That is -2 here and -2 in the 5+ bucket, which is
//   why HIGHLY_AMBIGUOUS_NEEDLE_BASELINE below is unchanged rather than raised.
//
//   RE-MEASURE BEFORE MERGE. Concurrent branches move this number and two
//   branches lowering the same line to different values merge without a
//   conflict.
//
//
// 1189 (2026-10-01, #3049): -1. `dashboard-compute-render-gap` asserted
//   `expect(LOADING).toMatch(/DashboardSkeleton/)` over the whole of the
//   dashboard's `loading.tsx`, where the bare name matched twice (the import
//   and the JSX). The name alone had also stopped being the claim once the
//   shell moved to a route-local module — both arrangements satisfy it — so
//   the needle is now the import PATH, which matches once and says which one
//   shipped. One site, one position, one off the baseline.
//
// 1190 -> 1186, the FOUR-WAY total (2026-10-01, T05 landing last of #3003's
//   primitive tasks). The two notes above are the reductions themselves; this
//   is the arithmetic the merges owe, and it is worth one block rather than a
//   trail of superseded ones. T06 bound two needles (-1 net), #3049 bound the
//   dashboard loading needle (-1), #3050 bound three more (-2). Every set is
//   DISJOINT, so each branch's own constant understated the tree by exactly the
//   others' reductions: T06 shipped 1189, this branch measured 1188 against it,
//   #3050 measured 1187, and the final tree is 1186.
//
//   Four branches lowered one line and NO pair of them agreed, which is why
//   `DRIFT_ALLOWANCE` being 0 earns its keep: every intermediate value was
//   correct when measured and wrong once a sibling landed, and the sentinel
//   caught all three hand-offs instead of letting the surplus sit as headroom.
//   I dropped the two intermediate merge notes rather than keep them: a note
//   reading `1189 -> 1188` above a constant of 1186 misinforms a reader, and
//   the per-branch notes already say which needles moved and why.
// 1186 -> 1184 (2026-10-02, #3084): -2, both in `cva-primitives.test.ts`. That
// file's "uses semantic tokens for primary variant" asserted `/--brand-default/`
// and `/--brand-emphasis/` against the whole of `button-variants.ts`. Writing
// the Still Surface tile classes out literally — so Tailwind can actually see
// them — raised each token's code-only occurrence count past
// `HIGH_MULTIPLICITY`, and this ratchet fired on a diff that did not touch the
// test. It was right to: a bare token name asserts "this string appears
// somewhere", which is weaker than what the test means. Both needles now pin a
// construct (`"bg-[var(--brand-emphasis)]"` and the brand-ramp gradient), which
// retires them from the ambiguous set entirely rather than merely from the
// five-plus one.
// 1186 -> 1178 (2026-10-02, #3079, the phase 4 xyflow deletion): -8 net, and
//   the arithmetic is worth recording because it moved in both directions.
//
//   DOWN: deleting the xyflow canvas removed twelve test files whose subjects no
//   longer exist, and those carried ambiguous needles with them. Re-pointing the
//   surviving guards off a 2500-line component and onto focused modules removed
//   more: a needle that matched four places in `PersistedProcessCanvas.tsx`
//   often matches once in the module that now owns the thing.
//
//   UP, then fixed rather than absorbed: my own re-points added five. Asserting
//   a kind union as five bare `/['"]png['"]/` needles is a text search written
//   as an assertion, which is precisely what this class counts; one needle
//   naming `type TldrawExportKind = …` says the same thing unambiguously.
//
//   Two 5+ needles were narrowed in the same diff rather than raising
//   HIGHLY_AMBIGUOUS_NEEDLE_BASELINE, following the #3050 precedent above:
//   `/onEnterGroup/` (8 sites — prop, destructure, ref, effect, handler) now
//   names the prop declaration, and `/continue;/` (7 sites — every loop guard in
//   `canvas-auto-layout.ts`) now names the annotation condition the test is
//   titled for. The second was not this diff's regression; it is a one-line fix
//   in a file this diff rewrites.
//
//   RE-MEASURE BEFORE MERGE — concurrent branches move this number and two
//   branches lowering the same line to different values merge without conflict.
//   RE-SEATED 1178 -> 1177 in the same diff: masking three guards at the read
//   seam (Class A, below) removed one more ambiguous needle as a side effect —
//   a satisfying position that was inside a COMMENT stops being one once the
//   comments are masked. Worth naming because it is the two ratchets agreeing:
//   the Class A fix is also a Class D improvement.
//
//   MERGE RESOLUTION (#3079 x #3084). Both branches lowered this line from
//   1186, each measured against a base that did not contain the other: #3084
//   to 1184 by pinning two `cva-primitives` needles to constructs, this one
//   to 1177. Neither number is right for the union, and the sum is not
//   either — the two sets could overlap. Re-MEASURED on the merged tree, per
//   the "RE-SEATED ON THE MERGED TREE" rule the entries above keep repeating,
//   and both histories are kept because both are true.
//   The measurement: **1175**, below BOTH branch values. The two sets were
//   therefore largely disjoint — had they overlapped completely the union would
//   have measured 1177, and had they been fully independent, 1175 is what
//   1186 − 2 − 9 gives. Which is the arithmetic working out, not a coincidence
//   worth trusting next time: measure, do not subtract.
//
//   RE-SEATED 1175 -> 1174 (theme stored only on choice). The pre-paint theme
//   script moved from `layout.tsx` into `src/lib/theme-constants.ts`, and
//   `theme-flash-init`'s script needles moved to the module that now owns it.
//   With the script's text gone from the layout, one whole-file needle there
//   stops matching more than once. Measured on the branch, not subtracted.
//
//   MERGED WITH Step 5a, which independently narrowed four whole-schema
//   `toContain` needles and three bare-identifier ones (1175 -> 1168 on its
//   own branch). Both narrowings are in this tree, so the live count is below
//   either branch's figure and neither 1174 nor 1168 is correct for the union.
//   RE-MEASURED on the merged tree at 1167, per this file's own rule — "Each
//   branch carries its OWN live count rather than a projected total, which is the
//   only arithmetic that is safe in either merge order."
//
//   The arithmetic would have agreed here (1175 - 7 - 1 = 1167), and that is
//   precisely why the rule is to measure: the two deltas happened to be
//   independent this time, and nothing in the numbers says whether they overlap.
//   Same standing as the 2026-09-06 entry below — the arithmetic predicted it, the
//   measurement is what makes it true.
//
//   RE-SEATED 1167 -> 1166 (#3356, the per-worker DB reaper). Not a narrowing
//   anyone set out to do: the reap passes `workerDbs` to the selector, which
//   took `per-worker-db-naming`'s `toMatch(/workerDbs/)` from 4 satisfying
//   positions to 5 and tripped the HIGH_MULTIPLICITY arm. Reading that test
//   showed the needle had been a tautology for months — it is named "the
//   marker carries the names globalSetup created" and matched the
//   declaration, the push, the log and the marker alike, so deleting
//   `workerDbs` from the marker left four survivors satisfying it. Pinned to
//   the marker assignment, which drops it out of the ambiguous set too.
//   Measured on this branch at **1166**, not subtracted.
//
//   RE-SEATED 1166 -> 1192 (#3309, scope-aware constant resolution).
//
//   UPWARD, which this file's entries otherwise never are, and the reason is
//   that the INSTRUMENT changed rather than the tree. Class D resolved a
//   whole-file read's path through a FLAT file-wide index of `const` names,
//   so a local literal was handed out as the value of any same-named
//   parameter elsewhere in the file — inventing a subject for reads that have
//   none, and refusing reads it should have resolved. `foldString` now
//   consults lexical scope (`resolveBinding`) before that index.
//
//   Measured over all 2625 test files, both ways:
//
//       flat index   reads 5903   unanalysable 1441   ambiguous 1166   5+ 165
//       lexical      reads 5945   unanalysable 1401   ambiguous 1192   5+ 169
//
//   So 42 more reads are analysed, 40 fewer are blind, and the 26 ambiguous
//   needles that appear are PRE-EXISTING ones those blind reads were hiding —
//   0 sites stopped being reported, and all 26 fall in exactly two files
//   (`rbac-guardrails.test.ts` 22, `tenant-dek-rotation-fallback.test.ts` 4).
//   They are tracked for narrowing in #3364.
//
//   The alternative to re-seating up was leaving the detector resolving paths
//   by name collision so the number stayed low, which is the gate-narrow-
//   enough-to-always-pass failure this suite exists to prevent.
//
//   RE-SEATED 1192 -> 1188 (#3364, four of the twenty-six #3309 exposed).
//   `tenant-dek-rotation-fallback.test.ts`: the DEK-pair fields bounded to
//   `interfaceBodyOf(src, 'TenantDekPair')` so they stop also matching a local
//   `let` of the same shape; `resolveTenantDekPair(` split into its
//   declaration and its awaited call, which names both things the test is for;
//   and the rotation route's permission asserted per exported handler, so the
//   claim "both are gated" is what is actually checked. Measured on this
//   branch at **1188**, slack 4, which is the four sites and nothing else.
//   The remaining 22 are in `rbac-guardrails.test.ts` and stay on #3364.
//
//   RE-SEATED 1188 -> 1166 (#3364 complete — the remaining 22, in
//   `rbac-guardrails.test.ts`). The shape was almost always the same: a needle
//   naming an IDENTIFIER where the test named a CONSTRUCT, so
//   `/RequirePermission/` matched the import, the opening tag and the closing
//   tag indifferently — 17 times in the audit-pack page. `<RequirePermission`
//   with the resource and action in ONE needle also asserts something the two
//   separate needles never did: that the pair is on a RequirePermission
//   element at all.
//
//   Where a file genuinely has several identical wrapped controls — three
//   share, four manage, three report exports, two framework installs, two nav
//   permission reads — the assertion COUNTS them instead. That is the stronger
//   claim: a `toMatch` cannot tell "all four wrapped" from "three wrapped and
//   one bare", which is the regression that matters.
//
//   1166 is where this line stood BEFORE #3309. That change raised it to 1192
//   by making 42 previously-blind reads analysable and exposing 26
//   pre-existing ambiguous needles; #3364 narrowed all 26. So the detector
//   improvement is fully paid for: same ceiling, 42 more reads analysed, 40
//   fewer blind spots.
//
//   1166 -> 1165 (2026-10-11). `merge-queue-trigger-coverage`'s "the header
//   documents the lean set" read the WHOLE of ci.yml for a needle its own name
//   scopes to the header, so any job's inline `── Merge-queue lean set: SKIP ──`
//   banner satisfied it — deleting the header summary outright would have kept it
//   green. Narrowed to the header slice, which takes it from five satisfying
//   positions to one and so leaves both this class and
//   HIGHLY_AMBIGUOUS_NEEDLE_BASELINE below. Re-seated in the same diff, as the
//   sentinel requires: a baseline above the live count is headroom a future
//   regression spends with a green build.
//
//   The trigger was adding a job to ci.yml, which pushed that needle from four
//   occurrences to five and tripped the 5+ ceiling. Worth recording because the
//   ratchet did not merely object to a number — it named the assertion, and the
//   assertion was genuinely wrong about its own subject.
//
//   1165 -> 1164 (2026-10-14, projectZ #336). `filter-foundation`'s check that
//   AnimatedSizeContainer uses the shared useResizeObserver matched any
//   `from './hooks'` in the file; it now names the hook's own module, which
//   only that import satisfies.
//
//   1164 -> 1163 (2026-10-19, #3686). Adding the scanner image's Trivy gate
//   to ci.yml gave `security-gate-strictness`'s `exit-code: "1"` needle a
//   second position, so deleting the application image's exit code would have
//   left it green on the scanner's. Both of that test's ci.yml needles,
//   severity and exit code, are now asserted inside each gate's own step,
//   which takes the new site back out and the severity one (two positions
//   before this diff) with it.
// 1163 -> 1162 on 2026-10-21 (#3882). Re-seated in the same diff that earned
// it, as the drift sentinel requires: tolerated slack is 0, because a baseline
// above the live count is headroom a future regression can spend on a green
// build.
//
// The improvement: `tests/guards/assistant-ai.test.ts` asserted the assistant's
// propose path with `toMatch(/kind: 'FINDING'/)` and `toMatch(/kind: 'RISK'/)`
// over the whole usecase file. Those needles matched the two keyword branches
// AND every other `kind:` in the file. #3882 removed the branches and re-aimed
// the guard at the mechanism that now carries the property — `readOnly: false`,
// `set.proposals()` and `proposalOutcomeMessage(proposals)` — each of which
// names one site.
// 1162 -> 1161 on 2026-10-25 (#4129). The audit-cycle form's picker dropped
// its hard-coded ISO 27001 / NIS2 seed options, so `/ISO\/IEC 27001:2022/` in
// `tests/unit/epic55-framework-picker-migration.test.ts` no longer had the
// seed's copy of the label beside the page's FW_META one. That test's seed
// pins are gone with the seeds; it now names the in-use read once.
// 1161 -> 1160 on 2026-10-25 (#4279). `tests/unit/policies-list-shell-adoption.test.ts`
// pinned the Policies Version cell with
// `/p\.currentVersion\?\.versionNumber\s*\?\?\s*p\.lifecycleVersion/`, which
// matched both the sort accessor and the column accessor. That fallback was
// the bug (every never-published policy read "v1"); its replacement needle,
// `accessorFn: (p) => displayedVersionNumber(p)`, names the column alone.
//
// 1160 -> 1147 on 2026-10-26. `infra/alerts/rules.yml` and
// `infra/dashboards/` were deleted (nothing ever loaded them), and with them
// the whole-file assertions over them in `observability-infra`,
// `epic19-coherence` and the two `oi-3-*` guards: thirteen ambiguous needles.
// Measured.
//
// 1147 -> 1139 on 2026-10-27. `control-exception-api`'s route assertions were
// re-pinned while #4387 gave those routes a `requirePermission`: four bare
// `'parseJsonBody'` and four bare schema names became four needles naming the
// CALL (`await parseJsonBody(req, ApproveExceptionSchema)`), and the
// five-route `getTenantCtx` loop became one assertion naming its call. Eight
// ambiguous needles fewer. Measured.
//
// 1139 -> 1138 on 2026-10-29. The evidence retention notifications stopped
// borrowing the tenant's OWNER as the reminder's author (#4400), which removed
// the `tenantMembership.findFirst` that looked them up. `retention-hardening`'s
// `toContain('findFirst')` now has one position, the duplicate-task check it
// names. No test changed. Measured.
//
// 1137 -> 1135 on 2026-11-08. The risk templates left prisma/seed.ts for
// fixtures, and the LINDDUN and OWASP-privacy guards stopped asserting whole-file
// needles over the seed (`toContain('privacyRiskTemplates')` among them); they
// read the delivered set as data. Measured.
//
// 1135 -> 1133 on 2026-11-10 (#5022). scripts/worker.ts and scripts/scheduler.ts
// stopped building their own pino logger, whose `process.env.NODE_ENV !==
// 'production'` line was a second match for the encryption-key guard's
// `/NODE_ENV.*['"]production['"]/` in each file. The fail-fast check is now the
// only line that satisfies it. No test changed. Measured.
//
// 1133 -> 1132 on 2026-11-11 (web-bot-auth Phase 1). src/env.ts gained two
// refined variables, which took the encryption-key guard's whole-file
// `toMatch(/\.superRefine\(/)` from four positions to five. It now asks for the
// ONE `superRefine` call carrying the DATA_ENCRYPTION_KEY production refusal
// (`allCallExpressionsOf` + `toHaveLength(1)`), which binds where the regex
// never did. Measured.
//
// 1131 -> 1128 on 2026-11-13 (#5117, #5103). Three automation guards stopped
// asking a whole file for a bare name. VR-10 asked the governance builder for
// `/subFlowGroupId/` — the field #5117 removed from it because nothing writes
// it; it now asks for the `.targetGroupId;` read the edges come from. VR-7 and
// the Epic 7 chain guard asked their dispatchers for `/parentExecutionId/`,
// which the claim-before-act change (#5103) took to nine positions in each;
// they now ask for the execution row's `triggeredBy: …, parentExecutionId,`
// pair, the one place lineage is written. Measured.
//
// 1127 -> 1126 on 2026-11-14 (#5308). The connection-pooling guard asked
// `.env.example` for `toContain('5434')`, which the comment above the URL also
// satisfied. It now reads the DIRECT_DATABASE_URL line's port and compares it
// with the port docker-compose.yml publishes, which moved to 5436. Measured.
//
// 1126 -> 1122 on 2026-11-19. The process-map snapshot guard
// (p5a-snapshots-table-sidebar) read all of processes.prisma for the
// ProcessMapSnapshot model's columns, unique and cascade, and adding the
// ProcessNodeRisk / ProcessNodeAsset models carrying the same `processMap`
// relation and `createdAt` pushed its cascade needle to six places. Its
// assertions now read the model's own braces (`braceBlockAfter`). Measured.
// 1122 -> 1120 on 2026-11-20 (#5772). The Nucleo set was replaced by the
// lucide-backed `glyphs` set, and `rq4-2-arrow-left-icon` lost the two
// needles the old inline SVG repeated (`currentColor` three times,
// `strokeWidth="1.5"` twice) for assertions naming the one lucide element.
// Measured.
// 1120 -> 1119 on 2026-11-23 (#5823). `rq4-back-link-fixes` stopped reading
// the section map out of BackAffordance's source; the map moved to
// `canonical-parents.ts` and is asserted as data. Measured.
// 1119 -> 1100 on 2026-11-28 (#5996). The weekly compliance digest's wording
// moved to the message files when every email began following the
// workspace's language, and `compliance-digest.test.ts` stopped reading the
// job's source for labels and field names ("Risks", "risksOpen" eleven
// times, "Evidence" five). Its email-content tests render the email and
// assert on what a reader sees. Measured.
// 1100 -> 1099 on 2026-11-28 (#5996). The risk-report renderer words its
// bad-year register through one `tailAle` helper (English keeps the shared
// formatter, other languages word the numbers themselves), so
// `rq3-4-tail-language`'s `/formatTailAwareAle\(/` now names its one call
// instead of two. Measured.
// 1097 -> 1096 on 2026-12-19 (Inflect Business P11.3a). The event dispatcher
// reads `payload.targetRuleId` once, through `ruleIdRestriction`, so
// `automation-epic6-executions`'s `/payload\.targetRuleId/` names its one
// read instead of two. Measured.
// 1096 -> 1094 on 2026-12-22. `jwt-membership-bound` names the write that sets each
// truncation flag instead of the flag's name anywhere in the file. Measured.
// 1094 -> 1093 on 2026-12-23. `epic55-user-combobox` no longer names the
// people picker's own prefix check, which matched at its declaration and its
// call; a rendered test asserts what the picker shows instead. Measured.
// 1093 -> 1091 on 2026-12-22. The asset and risk usecases ask their domain's own
// assert, so `bulk-asset` and `risk-quantitative-analytics` read it in the named
// function's body instead of anywhere in the file. Measured.
// 1091 -> 1090 on 2026-12-22. `audit-s5-readiness-scoring` reads the scoring call
// in the body of `computeReadiness` instead of anywhere in the file. Measured.
// 1090 -> 1087 on 2026-12-22. The two integration sign-in suites name the calls the
// callbacks make instead of the old cookie, which stood in each file many times. Measured.
// 1087 -> 1085 (2026-12-24, Islestone module A9c): -2. A third startup check in
// `src/instrumentation.ts` (inbound email's credentials) gave a bare
// `/process\.exit\(1\)/` its fifth match there. The two tests that say the
// process exits when REDIS_URL is unset now read that check's own block; with
// the exit removed from it, both failed, which neither did before.
// 1085 -> 1084 on 2026-12-26. The upload tests that read the virus check in the
// evidence usecase went with the check. Measured.
// 1085 -> 1083 on 2026-12-26. Two source files name a storage call once now that
// their reads go through one helper, so its needle has one match. Measured.
// 1083 -> 1081 on 2026-12-26. The ZIP import's source scans went with the code they
// read; what they held is asserted by running it. Measured.
// 1085 -> 1084 on 2026-12-25. `vendor-audit` reads `frozenAt` in the body of
// `VendorEvidenceBundle` instead of anywhere in the schema. Measured.
// 1080 -> 1075 on 2026-12-27 (#6855). A dialog and a sheet write their title in
// one place, `OverlayTitle`, so `modal-primitive`, `responsive-modal-sheet` and
// `sheet-popover` find `<Dialog.Title` and `<Drawer.Title` there once. Measured.
// 1075 -> 1074 on 2027-01-01. The filter picker no longer offers to ask an
// assistant, which nothing used, and the source read for it left too. Measured.
// 1074 -> 1072 on 2027-01-01. Two source files nothing imported were removed,
// and the guard reads that named them went with them. Measured.
// 1072 -> 1044 on 2026-12-31. The filter picker and its pills were written anew.
// What they do is asserted by rendering them, and the source reads went. Measured.
// 1056 -> 1046 the same day: the source scan of the combobox went with the code it
// read; what it held is asserted by opening the picker. Measured.
const AMBIGUOUS_NEEDLE_BASELINE = 1044;

// 1303 (2026-09-21, #2246 batch 7 merge): +1, and a RISE here is a finding, so
// here is the finding. It is the measured COST of fixing a prose-satisfied
// assertion rather than drift.
//
// `p1-optimistic-concurrency` locks a COMMENT's phrasing ("comment no longer
// says the field is unused"). Batch 6 moved that test onto a raw twin because
// over comment-masked source its positive half could never match and its
// negative half passed unconditionally. The twin is a SECOND whole-file read of
// the same file, and `/optimistic-concurrency/` is not a unique needle in it —
// so the population this ratchet counts grew by exactly one.
//
// Narrowing it was considered and rejected: the assertion's subject IS the
// docblock, so a whole-file read is what it means. Paying +1 here to convert a
// silently-dead assertion into a live one is the better side of the trade, and
// naming it is how the next reader can disagree. Shared state with every open
// PR: re-measure on the merged tree.
// 237 (2026-09-18, #2622): −1 on the merge, for the same reason and by the same
// method as the 1420 above — re-measured on the merged tree, not carried over
// from either branch. It surfaced only after the other end was re-seated,
// because the drift sentinel reports one end at a time.
// 230 (2026-09-19): −7 from the same #2246 Class A batch that took the
// baseline above 1419 -> 1365 — a needle whose five-plus satisfying positions
// were partly comment occurrences drops below the high-multiplicity threshold
// once the read is masked. It surfaced only after the other end was re-seated,
// because the drift sentinel reports one end at a time. Shared state with
// every open PR: re-measure on the merged tree.
// 226 (2026-09-20): −4 from the second #2246 Class A batch, by the same
// mechanism as the −7 above — a needle whose five-plus satisfying positions
// were partly comment occurrences drops below the high-multiplicity threshold
// once the read is masked. It surfaced only after the other end was re-seated,
// because the drift sentinel reports one end at a time. Shared state with
// every open PR: re-measure on the merged tree.
// 218 (2026-09-20): −8 from the THIRD #2246 Class A batch (six `.sql` seams
// via `sqlCodeOf` + 16 TypeScript seams), by the same mechanism again.
// MEASURED PER HALF, because the two ends of this batch behave differently
// and the guess would have been backwards: the six `.sql` conversions move
// this number by ZERO (226 -> 226) while moving `AMBIGUOUS` by −9, and all
// −8 here come from the TypeScript half. A migration's `--` comments repeat
// a name once or twice, which is enough to push a needle off UNIQUE but not
// off the five-plus threshold; a `.tsx` docblock listing props and mounts is
// what carries a needle over five. Shared state with every open PR:
// re-measure on the merged tree.
// 202 -> 201: extracting `recordStep` into `drivers/step-recorder.ts` moved
// its assertions' subject out of a 900-line file and into an 80-line one, so a
// needle that previously matched in several places now matches in one. The
// drift sentinel requires the freed slack to be spent in the same diff —
// a baseline above the live count is headroom the next regression can use.
// 201 -> 200 (2026-09-23, #2246 Class A batch 5): one site with five or more
// satisfying positions left with the eight converted read seams in
// `tests/guardrails/`. Narrowing a read removes its needles from this
// population wholesale, which is why a batch that converts eight files moves
// this number by one and `AMBIGUOUS_NEEDLE_BASELINE` by five — the two counts
// are over the same sites but with different thresholds.
// 200 -> 193 (2026-09-23, #2246 Class A batch 6): -7 with the six narrowed
// markdown guards. The ratio inverts against batch 5 — that batch moved this
// by 1 and the ambiguous count by 5; this one moves it by 7 against 18 —
// because a RUNBOOK is the shape that produces high-multiplicity needles.
// `docs/deployment.md` names HPA or an `autoscaling.*Replicas` key in 13
// places and `helm rollback` in 6, so binding those assertions to
// `### Scaling` and `### Rollback via helm rollback` retires several
// five-plus-multiplicity sites at once.
// 193 -> 180 (2026-09-23, #2246 Class A, the ten mixed-target `tests/guards`
// files): -13 against -40 ambiguous, a ratio close to batch 6's and for the
// same reason — two of the six converted guards read operational RUNBOOKS
// (`docs/incident-response.md`, `docs/slos.md`), and a runbook repeats its
// own vocabulary in every playbook. `--namespace inflect-production` at 20
// and `Rollback` at 22 are both five-plus sites that the Rollback playbook's
// own bounds retire outright.
// 168 -> 167 (2026-10-02, #3079, the phase 4 xyflow deletion): -1 net, from
//   +1 then -2 rather than a tidy drain.
//
//   The +1 arrived with the deletion and I could not name it: none of the
//   needles in the twenty re-pointed guards matches 5+ places, measured
//   directly. The likeliest cause is a needle now measured against a smaller
//   module than the 2500-line component it used to read — but "likeliest" is not
//   a measurement, and it is recorded as unidentified rather than dressed up.
//
//   The -2 is named and deliberate, taken instead of raising this line (the
//   #3050 precedent above):
//     • `/onEnterGroup/` matched EIGHT sites in `TldrawProcessCanvas.tsx` — the
//       prop, its destructure, the ref, the refreshing effect and the handler.
//       It now names the prop declaration.
//     • `/continue;/` matched SEVEN in `canvas-auto-layout.ts`, i.e. every loop
//       guard in the module, while the test is titled for the ANNOTATION skip
//       specifically. It now names `if (kind === "annotation") continue;`. Not
//       this diff's regression; a one-line fix in a file it rewrites anyway.
//
//   Re-seated DOWNWARD in the same diff, which is what the sentinel below
//   demands of an improvement: 167 is the live count, not 168 with a point of
//   headroom a future regression could spend on a green build.
// HELD at 167 through #3164, which first appeared to require a rise.
//
//   That diff adds two `where: { deletedAt: null }` clauses to
//   `compliance-digest.ts`, which pushed one needle in
//   `tests/unit/compliance-digest.test.ts` from four satisfying positions to
//   six: `expect(content).toContain(': null')`, under a test named "null deltas
//   when no prior snapshot". The four it was written for are the delta
//   ternaries' fallback arms; the two it acquired are query filters that have
//   nothing to do with deltas.
//
//   The needle was the defect, not the count. At six positions it would have
//   stayed green with every delta fallback deleted, so long as one
//   `deletedAt: null` survived anywhere in the file — a text search wearing an
//   assertion's clothes. Narrowed to `/^\s+: null,$/m`, which matches a line
//   whose entire content is the ternary arm and cannot be satisfied by a
//   `: null` sitting inside an object literal. Verified by mutation: replacing
//   the arms with `: 0` reddens that test.
//
//   Found by bisection, which is what the sentinel above asks for: a temporary
//   probe over this file's own `report()` on both the branch and a tree with
//   only `compliance-digest.ts` reverted, diffed by needle. 29 sites either
//   side; exactly one count moved.
//
//   RE-SEATED 165 -> 169 (#3309). Same instrument change as
//   AMBIGUOUS_NEEDLE_BASELINE above; the four are in the same two files.
//
//   AND BACK, 169 -> 165 (#3364). Those four were the same `rbac-guardrails`
//   needles — `/RequirePermission/` alone occurred 17 times in the audit-pack
//   page — so narrowing them returns this line to exactly where it stood
//   before #3309, as does the ambiguous baseline above.
//
//   165 -> 159 (2026-10-26). Six of the thirteen needles that left with
//   `infra/alerts/rules.yml` and `infra/dashboards/` (see the ambiguous
//   baseline above) had five or more satisfying positions. Measured.
//
//   159 -> 158 (2026-10-27). #4387's UI half re-bounded
//   `control-task-create-modal`'s window on the ELEMENT's own end instead of a
//   fixed 400 characters, which also narrowed its needle from one satisfied in
//   several places to one satisfied in the panel's props alone. Measured.
// 157 -> 156 (2026-11-08): `toContain('privacyRiskTemplates')` over prisma/seed.ts,
// retired when the risk templates moved to fixtures. Measured.
// 156 -> 155 (2026-11-13): the Epic 7 chain guard's `/parentExecutionId/` over
// rule-chain-dispatch.ts (five positions on main, nine after #5103), narrowed
// to the execution row's lineage write — see the ambiguous baseline. Measured.
// 154 -> 153 on 2026-11-19: the same p5a narrowing, whose `createdAt` needle
// had sat at eight positions in processes.prisma. Measured.
// 152 -> 145 on 2026-11-28 (#5996): seven of the compliance-digest needles
// that left with its source reads (see the ambiguous baseline) had five or
// more satisfying positions. Measured.
// 144 -> 143 (2026-12-22): the SharePoint guard's `/clientState/` over the
// webhook route went from seven positions to three when the route began to
// parse a notification with a schema. Measured.
// 143 -> 142 on 2026-12-22: the `bulk-asset` needle above had seven satisfying
// positions. Measured.
// 142 -> 141 on 2026-12-26. One of the ZIP import's source scans, as above. Measured.
// 141 -> 140 on 2027-01-01. The same one, which had eight. Measured.
// 140 -> 138 on 2026-12-31. Two of the filter picker's, as above. Measured.
const HIGHLY_AMBIGUOUS_NEEDLE_BASELINE = 138;

/**
 * RAISED 1444 -> 1449 on 2026-09-06, and the reason is recorded because a rise
 * here is a finding rather than a formality.
 *
 * The catalogue-guard sweep repointed 68 assertions off `prisma/seed.ts`
 * source and onto structured data. Net effect on this file's other numbers:
 * 44 fewer whole-file reads, 24 fewer ambiguous needles, 6 fewer interior
 * spans — four baselines came DOWN in the same diff.
 *
 * The five that arrived are all of one shape:
 *
 *     for (const code of packTemplateCodes) expect(code).toMatch(/^SDLC-/);
 *
 * A loop variable over an array. The analyser tries to resolve the binding to
 * a file read, cannot, and books it as `binding-not-resolvable` — but there is
 * no file behind it and therefore no ambiguous-needle risk to hide. The
 * correct bucket would be the uncapped `not-a-file-read`; teaching the
 * analyser that distinction touches every file in the population, so it is not
 * done here as a side effect of a test sweep.
 *
 * What was NOT done: contorting those assertions into a shape the detector
 * likes. `expect(c).toMatch(/^CIS-/)` over each pack code is the right
 * assertion, and a guard that makes tests worse to keep its own number down
 * has stopped being a guard.
 */
/**
 * Sites this detector could NOT analyse, having established they read a file.
 *
 * THE DENOMINATOR IS PART OF THE RESULT. A detector that silently drops what
 * it cannot resolve reports full coverage of the subset it happens to
 * understand — the same defect one level up. So the skips are counted, named
 * by reason, and capped.
 *
 * Today: 1447. By reason —
 *   · `path-not-constant` 913 — the read's path does not constant-fold,
 *     usually because it comes from a loop variable or a `describe.each` row.
 *   · `needle-not-literal` 212 — the matcher argument is neither a string
 *     literal nor a regex literal.
 *   · `needle-carries-span` 120 — the regex holds an unbounded `[\s\S]*`
 *     span. A greedy span collapses every candidate into one match, so a
 *     count would be meaningless. Those sites are Class C's population, and
 *     `assertion-span-reach-ratchet.test.ts` caps them.
 *   · `binding-not-resolvable` 97 — the subject identifier is shadowed or
 *     declared twice in one scope.
 *   · `content-transformed` 73 — the subject IS a whole-file read, wearing
 *     a transform the analyser cannot follow: `src.toLowerCase()`,
 *     `SECTION_SRC.trimStart()`. A comment mask is no longer one of them.
 *   · `needle-interpolated` 31 — a template literal needle, i.e. the
 *     `describe.each` shape the issue calls the worst case. Being unable to
 *     see it is the honest position, and capping it is what stops the blind
 *     spot growing.
 *   · `file-not-found` 1 — a read of a path that is not on disk.
 *
 * `not-a-file-read` is NOT counted here. It is the ordinary case — most
 * `expect(...).toContain(...)` in the suite asserts on a runtime value, which
 * this class says nothing about.
 *
 * THAT EXCLUSION WAS THE HOLE, AND `content-transformed` IS THE PATCH.
 * `not-a-file-read` is both excluded from this total and UNCAPPED, which is
 * right for a runtime value and catastrophic for a whole-file read the
 * analyser merely failed to recognise: such a site leaves the population
 * entirely and the only counter that moves is one nothing checks. Measured —
 * four assertions planted as `readPrismaSchema().trim()`,
 * `String(readPrismaSchema())`, `schema.trim()` and a template interpolating
 * the schema moved NO ceiling at all. Green.
 *
 * And the bucket built for exactly that case was dead code. `content-
 * transformed` was in the skip-reason union, was zeroed in the empty record,
 * was summed into this total, and was named in the prose as one of "the skips
 * that matter" — and `resolveSubject` never returned it. Declared, summed,
 * documented, unreachable: an assertion that cannot fail, inside the detector
 * built to find assertions that cannot fail. Live sites were already sitting
 * in the hole, among them
 * `tests/guards/hris-status-rule-single-owner.test.ts:48`, whose subject is
 * `codeOnly(fs.readFileSync(...))`.
 *
 * Worth being precise about what the hole did and did not do, because it
 * bears on how much of the design was already load-bearing: moving an
 * EXISTING ambiguous site into the hatch would drop `ambiguous` below its
 * baseline and turn the drift sentinel red at allowance 0. What the hatch
 * swallowed silently was a NEW assertion landing straight into it — which is
 * exactly what the four plants were.
 *
 * History — only edit DOWNWARD.
 *   • 1392 (2026-09-02): seated with the ratchet.
 *   • 1565 (2026-09-03): +175 for the `content-transformed` reclassification,
 *     −2 from the rebase described above. Every one of the 175 is a
 *     whole-file read that used to leave the population as
 *     `not-a-file-read`. The number rose because the blind spot was always
 *     this size; only its accounting changed.
 *   • 1447 (2026-09-03, #2246 Class A): −118, and this one is a genuine
 *     shrink of the blind spot rather than a re-label. The analyser now
 *     follows a comment mask (`codeOf(readFileSync(…))`, inline or hoisted
 *     into the read helper), so 102 sites left `content-transformed` — a
 *     CAPPED skip — and became analysed. Had the mask NOT been taught to the
 *     analyser, the 88-file Class A conversion would have pushed this ceiling
 *     UP by roughly that much: the fix for one defect class paying a ceiling
 *     to the detector for the other. `path-not-constant` rose 901 → 913 in
 *     the same pass, because a masked read whose path comes from a loop now
 *     gets far enough to be classified by its PATH instead of dropping out
 *     one step earlier.
 */
// 1447 → 1448 (2026-09-09): ONE read, named here so it is not mistaken for a
// wave. `tests/rendered/agent-detail-kill-switch.test.tsx` reads
// `src/lib/agentic/kill-switch.ts` to assert that the drill-canary id the
// client duplicates still equals the server's `KILL_SWITCH_DRILL_AGENT_ID` —
// the client cannot import it, because that module reaches Prisma and would
// pull it into a browser bundle, so the literal is duplicated by design and
// this is the only thing holding the two copies together. Rename the
// server-side one alone and the banner's canary filter silently stops matching,
// which brings back a permanent false alarm on every tenant.
//
// It lands in `path-not-constant`, which already holds 911 reads of the exact
// same `path.join(__dirname, …)` shape, so it adds nothing new to hide behind.
// Note this baseline was LOWERED 1449 → 1447 earlier today when the tree
// improved; it is still below where it started.
//
// 1448 → 1455 (2026-09-19, #2287): +7, and it is the 1447-entry's own
// paragraph happening a second time in a second language — read that one
// first. `sqlCodeOf` joins `codeOf` in `SOURCE_BLOCKS_MASKERS`, so the
// analyser now follows a SQL comment mask the way it already follows a
// TypeScript one, and seven assertions in
// `tests/guards/audit-immutability-guardrails.test.ts` that read the live
// `audit_log_immutable_guard` migration stopped dropping out one step early.
//
// MEASURED, ALL THREE STATES, because the direction is the whole question:
//
//                                   not-a-file-read   path-not-constant   total
//   base (c3e0df141)                          5351                 911    1448
//   mask the reads, analyser untaught         5356                 906    1443
//   mask the reads, analyser taught           5344                 918    1455
//
// The middle row is why this rises instead of falling. Leaving `sqlCodeOf`
// unregistered scores FIVE BETTER — and every one of those five is a read
// this detector could previously classify and now cannot, sliding out of the
// capped bucket into the uncapped one. Re-seating DOWN to 1443 would have
// been recording a coverage regression as an improvement, which is the
// "counting its own blind spot" failure this file's header names. The seven
// that arrive were never analysed either: they hid behind a local
// `raw.replace(/^[^\S\n]*--.*$/gm, '')` in `not-a-file-read`, where nothing
// caps them. They are the same `path.join(migrationDir, <runtime>, …)` shape
// the 911 already hold, and the hidden total fell 5351 → 5344 in the same
// diff.
//
// NOT a licence to widen. The two needle ceilings and
// RAW_ASSERTING_FILE_BASELINE were re-measured unchanged on this diff (`.sql`
// is excluded from Class A by extension, so masking a migration moves nothing
// there). The way to bring this seven back down is a constant read path for
// those two tests, which is a real change to how they resolve "the migration
// that is actually running" and is not smuggled in here.
//
//   THE PARENTHETICAL ABOVE IS HISTORY, NOT THE CURRENT RULE. `.sql` joined
//   `LEXABLE_EXTENSIONS` on 2026-09-20 (#2644), so masking a migration DOES
//   move `RAW_ASSERTING_FILE_BASELINE` now — with `sqlCodeOf`, which is the
//   only masker that lexes one. The measurement above still stands as what
//   was true on its own diff; it is annotated rather than rewritten because
//   deleting a measurement because the world moved is how a history entry
//   stops being evidence. The three ceilings in THIS file were re-measured
//   across the gate opening and none of them moved — `LEXABLE_EXTENSIONS`
//   has no importer outside the Class A pair, and Class D holds no extension
//   filter at all.
// 1454 (2026-09-19): −1, and the one site is nameable. The #2246 Class A
// batch retargeted `ai-aisvs-hardening-coverage`'s AISVS C5.2.1 assertion
// from `expect(gate).toMatch(/default-deny/i)` onto
// `functionBodyOf(gate, 'checkFeatureGate')`, a narrowed subject that leaves
// the whole-file population altogether.
//
// The bucket it left is `path-not-constant` (918 → 917), NOT
// `needle-not-literal`. An earlier version of this note said the flag on
// `/default-deny/i` made the needle unrecoverable; that is wrong and worth
// correcting in place, because this comment is what the next person
// re-derives the ceiling from. `recoverNeedle` builds
// `new RegExp(pattern, flags.replace(/[gy]/g, '') + 'g')`
// (tests/helpers/assertion-reach.ts:1778) — it strips only the positional
// flags and KEEPS `i`, so a flagged regex is a perfectly recoverable
// literal. What made the site unanalysable was its READ PATH:
// `read(`${AI}/feature-gate.ts`)` is a template literal, so the subject
// could not be resolved to a constant path.
// 1454 (2026-09-20): UNCHANGED by the second #2246 Class A batch, and that
// is worth a line because the FIRST batch moved it. Masking at the read seam
// is invisible to the skip buckets — a masked read still resolves to content.
// The only retarget in this batch that could have moved a bucket is
// `dashboard-widgets`, which replaced an inline
// `fs.readFileSync(path.join(UI_DIR, file), 'utf-8')` with a `readWidget(file)`
// helper: both are keyed by a variable, so both sit in `path-not-constant`,
// measured at 917 before and 917 after. Left where it is rather than touched.
// 2026-09-21: 1454 -> 1453. The run-driver extraction re-pointed
// `agentic-engine-coverage`'s "never writes a business entity" check at BOTH
// halves of the engine, and did it from ONE assertion site over a loop rather
// than two `expect(...).not.toMatch(entityMutators)` calls. That needle is a
// variable, so every such site is un-analysable; collapsing two potential
// sites into one net-removed a blind spot rather than adding one.
// 2026-09-21: 1453 -> 1454, and it is a WIDENING, not a regression — the only
// upward move in this number's history that ADDS sightlines. Class A batch 13
// converted `still-surface-button-material`'s `read`/`code` helpers from
// FUNCTION DECLARATIONS to arrow consts, because `assertion-reach` follows the
// `const read = (p) => …` shape (:1164) and does not resolve a delegating
// function declaration. Measured on that file alone, before and after:
//     not-a-file-read     34 -> 4
//     needle-not-literal   0 -> 1
// Thirty reads the detector could not see became visible. Twenty-nine are
// fully analysable; ONE carries a computed needle — the `for (const key of
// ['xs','sm','md','lg'])` loop asserting `new RegExp(`${key}: CONTROL_RUNG`)`
// — and a computed needle is un-analysable by construction. So the blind-spot
// count rises by one while the analysed population rises by twenty-nine.
// Unrolling that loop to four literal needles would take it back to 1453; it
// is left alone because the loop is the clearer test, and because pretending
// the site is analysable when it is not is the failure this number exists to
// prevent.
// 1460 -> 1457 (2026-09-23, #2246 Class A batch 5): −3, and the round trip it
// took to get there is the part worth keeping. The batch narrows six markdown
// read seams to the region each test names; three of those narrowings were
// first written as one-argument helpers — `headingLines(md)` — and that
// spelling took this number UP, 1460 -> 1467. `assertion-reach.ts` tells a
// narrowing from a mask by ARITY (:1605): `f(<content>)` with one argument is
// the shape of a wrapper (`codeOnly(src)`) and resolves `content-transformed`,
// a CAPPED skip, while a second argument is the shape of an extraction
// (`declarationOf(src, 'x')`) and is out of scope because narrowing is the fix
// these ratchets ask for. A one-argument narrowing is therefore indistinguish-
// able from a mask, and the detector errs toward the capped bucket on purpose.
// `headingLines(md, 2)` states the heading LEVEL the assertions actually mean
// and reads correctly to the analyser at the same time. Taking the advice must
// not redden a ceiling — that is the failure mode where a guard teaches people
// to route around it — but the remedy is to say what you mean, not to raise
// the cap.
//
// 1457 -> 1455 (2026-09-23, #2246 Class A batch 6): -2, and the DIRECTION is
// the evidence. The arity rule above predicts that a two-argument narrowing
// leaves this number alone (out of scope) while a one-argument one raises it
// (`content-transformed`, a capped skip). Batch 6 added a two-argument
// `mdSection(md, heading)` / `headingLines(md, level)` at nineteen seams, and
// `content-transformed` did not move — it fell, because two of the narrowed
// sites carried an interior span and were `needle-carries-span` skips against
// the whole document. So the same edit that took 18 off the ambiguous count
// took 2 off the SKIPPED count rather than adding to it, which is what a
// narrowing is supposed to look like from here. A rise would have meant the
// helper was reading as a mask.
//
// 1455 -> 1445 (2026-09-23, #2246 Class A, the ten mixed-target `tests/guards`
// files): -10, and the direction is again the evidence that the helper read
// as a NARROWING and not as a mask. Every new seam is two-argument
// (`mdSection(read(DOC), '6. Rollback')`, `headingLines(read(SLO_DOC), 2)`),
// so the arity rule puts them out of scope rather than into
// `content-transformed`. The fall comes from three places, all of them sites
// LEAVING a skip bucket: `needle-carries-span` on the severity-table and
// Rollback assertions, and two hand-rolled narrowings that were
// `content-transformed` and are now real extractions —
// `src.split('## SLO Summary Table')[1]`, which had no end bound and ran
// 15842 characters to EOF where the section is 800, and a `.toLowerCase()`
// over a whole 702-line runbook that is now over one playbook.
/**
 * RAISED 1443 -> 1445 on 2026-10-02 (#3079, the phase 4 xyflow deletion), and
 * recorded as a finding because a rise here is one.
 *
 * ── The cause is architectural, not an assertion getting lazier ──────
 *
 * The deletion removed a 2500-line component that held every process-canvas
 * write path inline. Twenty guards read it. The migration had deliberately
 * split that component into focused modules, so re-pointing each guard means
 * reading TWO to FOUR files where it used to read one:
 *
 *   p1-optimistic-concurrency   1 -> 3   (save module / container / workspace)
 *   p4a-auto-layout-dagre       1 -> 3   (host / command builder / workspace)
 *   p2a-control-picker-on-edge  1 -> 4   (binding / serialiser / adapter / host)
 *
 * Each added read is a legitimate whole-file read of a constant path. The
 * analyser follows them; what it cannot do is bind every needle to a construct,
 * and the +4 is that residue.
 *
 * ── What was done first, so the rise is the remainder and not the reflex ──
 *
 * Measured at +5 before any fix, and brought to +4 by converting the shapes the
 * analyser genuinely cannot follow:
 *
 *   • `const x = () => read("p")` -> `const x = read("p")` in four guards. A
 *     read behind an arrow is `binding-not-resolvable`, which is a blind spot
 *     rather than a reading.
 *   • `new RegExp(`data-testid="${id}"`)` loops -> literal needles, in three
 *     guards. An interpolated needle is invisible to the ambiguity check above,
 *     so a loop is strictly worse than the three lines it saves.
 *   • five assertions bound to their construct with `functionBodyOf` /
 *     `declarationOf` — `shapesToExport`, `rasterise`, `applyLayout`,
 *     `exportTldrawCanvasAsSvg`, `onUpdate`.
 *
 * ── Net effect on this file's other numbers, in the same diff ────────
 *
 *   AMBIGUOUS_NEEDLE_BASELINE          1186 -> 1178   (-8)
 *   HIGHLY_AMBIGUOUS_NEEDLE_BASELINE   unchanged at 168, by narrowing two
 *                                      needles rather than raising it
 *
 * Three baselines moving down and one up is the same shape as the 2026-09-06
 * entry above, and for the same reason: a sweep that relocates assertions pays
 * for its own residue elsewhere.
 *
 * ── RE-MEASURED at 1445, and the reason is a lesson about WHEN ──────
 *
 * This said 1447, measured on the merged tree. Then CI's shard 2/4 found a
 * suite reading the deleted canvas by PATH STRING rather than by import, and
 * re-pointing it to construct-bound reads (`use-tldraw-canvas-autosave` and
 * `tldraw-save` instead of one whole-file read of a 2,504-line component) paid
 * down two more. 1447 became stale slack the sentinel correctly refused.
 *
 * The entries above all say "RE-MEASURE BEFORE MERGE" about concurrent
 * branches. This is the same rule at a finer grain: before merge means after
 * the LAST edit, not after the merge commit. Measuring once and then continuing
 * to edit leaves a number that was true and no longer is.
 *
 * ── 1445 -> 1444 at #3046 step 3a, and the ordering note ────────────
 *
 * The sentinel below refused 1445 as unspent slack: measured `live count: 1444`
 * on this branch with `main` merged. Step 3a made ONE read analysable rather
 * than adding any — `ui-hooks-barrel` and `epic60-ratchet` both had their barrel
 * read rewritten from `path.join(<variable dir>, 'index.ts')` to
 * `path.join(ROOT, '<literal path>')` while being taught to scan two roots, and
 * a constant path is what the analyser follows.
 *
 * ORDERING, because a sibling branch moves this same line in the opposite
 * direction. #3204's guard adds exactly one un-analysable read, so that branch
 * sets 1446 against its own live count. The two deltas are +1 and -1, so
 * whichever merges SECOND will find the sentinel firing and must re-measure —
 * the convergent value is 1445. Each branch carries its OWN live count rather
 * than a projected total, which is the only arithmetic that is safe in either
 * merge order.
 *
 * ── 1442 -> 1441 on 2026-10-08 (Step 5a), paid rather than raised ────
 *
 * Step 5a rewrote four structural assertions in
 * `tests/integration/access-review-api.test.ts` because the routes changed
 * shape — `withValidatedBody` became `parseJsonBody` inside a
 * `requirePermission` handler, and the inline `assertCanRead` became an audited
 * route gate. The first draft asserted the new shape with regexes carrying
 * spans (`requirePermission<[^>]*>\(\s*'access_reviews\.view'`), which pushed
 * this count UP by two: a span lands in `needle-carries-span` and is a blind
 * spot, which is the opposite of what those assertions were for.
 *
 * Replaced with LITERAL needles, each verified to occur exactly once in the
 * file it reads — the permission key itself (`'access_reviews.create'`) and the
 * parse call with its schema (`parseJsonBody(req, SubmitDecisionSchema)`).
 * Pairing each route with the key it must carry is also the stronger claim: a
 * single alternation over the four keys would have been satisfied by the WRONG
 * key, and a create gated on `.view` is exactly the mistake rule ordering in
 * `ROUTE_PERMISSIONS` can make.
 *
 * Net −1 rather than ±0 because one pre-existing span needle in that file went
 * with them. 1441 is this branch's OWN live count, per the merge-order rule
 * stated below — not a projection.
 *
 * ── 1444 -> 1445, the second mover, resolved by MEASUREMENT ──────────
 *
 * #3204's guard (`runner-ships-no-dangling-workspace-link`) adds exactly one
 * un-analysable read. Both that branch and step 3a edited this line from 1445 —
 * one up, one down — so git refused to guess and raised a conflict. That refusal
 * is the feature.
 *
 * 1445 is CONFIRMED by running the ratchet on the merged tree, not derived from
 * +1 and -1: the arithmetic predicted it, the measurement is what makes it true,
 * and the sentinel below fails either way round if it is wrong.
 *
 * It is not paid down by the FIX_ADVICE route, because that would cost the
 * assertion its subject. The guard must distinguish "the link is removed BEFORE
 * the runner stage" from "a removal sitting inside it" — the runner copies
 * `node_modules` from the builder, so a late removal is inert — which means
 * slicing the Dockerfile into stages. It also masks `#` comments, and that is
 * load-bearing: the first draft was satisfied by a COMMENT containing
 * `rm -rf node_modules/@inflect` and passed on a tree with the removal deleted.
 * Teaching `tests/helpers/assertion-reach.ts` to follow a sliced subject is the
 * standing alternative and would LOWER this ceiling.
 */
//
//   RE-SEATED 1441 -> 1401 (#3309), DOWNWARD: 40 reads the flat index
//   could not resolve are now resolved lexically, so they are no longer
//   blind spots. The same change that raised the two ceilings above
//   lowered this one, and that is the trade it makes.
/**
 * LOWERED 1402 -> 1401 on 2026-10-18 (#3699): `role-zod-enums` stopped
 * asserting `toMatch` on a whole-file read built through `path.join` (it now
 * computes booleans over the file and compares them with `toEqual`), so one
 * un-analysable read left the population.
 *
 * RAISED 1401 -> 1402 on 2026-10-17 (#3650), by exactly one.
 *
 * Four guards landed, three of which are repo-wide scans: they walk
 * `repoFiles({ under: 'src' })` and read each file, so their path is built in a
 * loop and lands in `path-not-constant` — the category this ratchet's own
 * message names as un-analysable. The fix it suggests, "read the file through a
 * constant path", is not available to a guard whose whole job is "no file under
 * src/ does X"; the fourth guard (`identity-joiner-pass-stays-pure`) does have a
 * single subject and does use a constant path.
 *
 * Why one and not four: most of what those three assert is over a COMPUTED
 * ARRAY — the call sites found, the definitions parsed — not over file text, so
 * only one assertion per-se reads a whole file in a way this detector counts.
 * That the overshoot is one rather than four is itself the evidence that the
 * scanning shape was kept narrow.
 *
 * Raised rather than suppressed, and by the measured amount rather than a round
 * number, so the next raise is as visible as this one.
 *
 * RAISED 1401 -> 1404 on 2026-10-20, by THREE, for the two guards #3801 and
 * #3800 added. Both are repo-wide scanners, which is the shape this detector
 * cannot read by nature: the path handed to `readFileSync` comes out of
 * `repoFiles()` and is a variable, so every such assertion lands in
 * `path-not-constant` however it is written.
 *
 * Three rather than two because `reset-tables-covers-fixture-written-orphans`
 * reads two populations — the Prisma schema files and the test tree — against
 * one for the other guard.
 *
 * Raised by the measured amount rather than a round number, so the next raise
 * is as visible as this one.
 *
 * RAISED 1404 -> 1405 on 2026-10-21, by ONE, for #3863's addition to
 * `flue-model-output-has-one-destination.test.ts`: the assertion that pins
 * every READER of `AiDecisionLog.outputSummary`.
 *
 * Why it cannot be written analysably. The value of that assertion is that the
 * reader set is DERIVED FROM THE TREE — a hand-written list would pass while a
 * new reader of the Art 12 summary sat beside it unnoticed, which is the exact
 * failure the guard exists to prevent. Deriving it means enumerating files and
 * reading each, so the path is a loop variable and lands in
 * `path-not-constant` however it is written.
 *
 * One and not two: the same block's other assertions are over text read through
 * the file's own CONSTANT path (`read(A2A_INBOUND)`), which the analyser
 * follows. Only the enumeration is blind, and that the overshoot is one is the
 * evidence the scanning shape was kept to the single assertion that needs it.
 *
 * Measured on this branch, not estimated: the detector reported `current: 1405`
 * against the 1404 ceiling.
 */
/*
    1405 -> 1408 for the two OpenShell test files (#3937, #3936).

    Both carry assertions whose NEEDLE this detector cannot resolve to a
    literal, and in both cases that is the better test rather than a shortcut.

    `openshell-source.test.ts` holds the reader to reporting no policy content,
    using marker strings centralised in one `MARKERS` object — so the fixture
    that SERVES a marker and the assertion that denies it in the report cannot
    drift apart. Reading them as `MARKERS.credValue` and as a loop variable is
    what makes them non-literal.

    `scanner-never-reads-credential-values.test.ts` asserts that no file in the
    scanner package names `ProviderClient` or any gateway RPC returning
    credential material. The symbols are one declared list driven through
    `it.each`, so the needle is a loop variable.

    Inlining literals in either would satisfy this detector and make the tests
    worse: each symbol would appear twice with nothing holding the copies equal,
    which is the defect `a-needle-loses-the-thread-at-a-rename` describes,
    traded for a count.

    MEASURED, not incremented: main sits at 1405 and is green there, this tree
    measures 1408, and the figure is the measurement rather than a guess at how
    many each file adds. One assertion that WAS removable went in the same work
    rather than here — a `not.toContain(host)` on a digest, below a
    `toMatch(/^sha256:[0-9a-f]{64}$/)` that already made it impossible to fail.

    1408 -> 1402 (2026-10-25): `k8s-runbook-coverage.test.ts` was deleted with
    the Kubernetes runbook it pinned in `docs/deployment.md`, a cluster that
    never existed. Its six section-bound reads go with it. Measured.

    1402 -> 1386 (2026-10-26): `infra/alerts/rules.yml` and `infra/dashboards/`
    were deleted, and with them sixteen assertions in `observability-infra`,
    `epic19-coherence` and the `oi-3-*` guards that the analyser could not
    resolve: values parsed out of the JSON and YAML, and reads sliced between
    two `- alert:` markers. Measured.

    1386 -> 1388 (2026-10-27): the D4 split block in
    `agent-action-receipt.test.ts` (#3967) adds four assertions that are not
    whole-file reads — an import-reach check, two parsed-endpoint checks and a
    directory-completeness check — so `not-a-file-read` grows by two. Measured:
    main is green at 1386, this tree measures 1388.

    WORTH RECORDING WHY IT IS NOT A READ. The property is that an OpenShell
    module reaches no MCP surface, and the first three attempts asserted it over
    source text. A NEGATIVE whole-file assertion has to mask comments — this
    directory's docblocks discuss MCP precisely because it is absent — and
    masking is what Class D scores as `content-transformed`. So Class A requires
    the masking Class D penalises, and the figure moved 1386 -> 1388 -> 1390 ->
    1391 across constant paths and `it.each` before the shape changed.

    Importing the modules and inspecting what came with them needs no read, no
    needle and no mask, and it catches a TRANSITIVE import that no scan of those
    three files would. That is the same trade the note above this one makes:
    the better test, at the cost of a count.
*/
// 1388 -> 1387 on 2026-10-27. #4387's route gates collapsed
// `control-exception-api`'s five-route `getTenantCtx` loop into one assertion
// naming the call, so one whole-file read over an un-analysable slice is gone.
// Measured.
// 1387 -> 1370 on 2026-10-31 (#4659). The positional comment strips moved onto
// `codeOf`, and `assertion-reach.ts` now follows a local helper whose body is an
// imported `source-blocks` masker (`(s) => codeOf(s)`), so 17 reads it could not
// follow are analysed. Without that second half the same migration measured
// 1418: the old `.replace().replace()` chains had sat in the uncapped
// `not-a-file-read` bucket. Measured.
// 1370 -> 1367 on 2026-11-15 (scanent #26). The in-repo harness scanner and its
// suites were deleted, and three unanalysable whole-file reads went with them.
// Measured.
// 1367 -> 1366 on 2026-11-23 (#5821). The guards this diff re-pointed when the
// Toaster left `providers.tsx` and the hamburger's class became the shared
// `NAV_BAR_ICON_BUTTON_CLASS` (bottom-right-corner, r14-mobile-parity) dropped
// one un-analysable whole-file read between them. Measured.
// 1366 -> 1365 on 2026-11-23 (#5828). core-shortcuts' call-site check reads
// every description through the catalog now, so its literal-description arm
// (an unresolvable template needle) is gone. Measured.
// 1365 -> 1364 on 2026-12-13 (Inflect Business P01.4). The organization
// sidebar's workspace switcher was replaced by the module switcher, and the
// structural test's switcher block went with it, taking one un-analysable
// whole-file read. Measured.
// 1364 -> 1357 on 2026-12-22. Four un-analysable whole-file reads went with the
// route that served a file by its storage key, and three in
// `evidence-review-authz` became `functionBodyOf` reads. Measured.
// The ZIP import's source scans, as above. Measured on 2026-12-26.
// 1355 -> 1354 on 2026-12-27 (#6731). `p2-tests-ui-hardening` reads the
// unlinking of evidence in its own handler's block. Measured.
// 1348 -> 1341 on 2026-12-31. Two of the filter picker's reads, as above. Measured.
// 1352 -> 1347 the same day: the same scan of the combobox. Measured.
const UNANALYSABLE_READ_BASELINE = 1341;

/**
 * Floor on the share of whole-file reads whose needle is recovered.
 *
 * Not redundant with the skip ceiling: a ceiling on skips can be satisfied by
 * DELETING assertions, a floor on the ratio only by keeping the analyser able
 * to read what the suite writes.
 */
const MIN_ANALYSED_SHARE = 0.9;

/**
 * How far the baseline may sit above the live count before the sentinel
 * reports it as unseated.
 *
 * ZERO, and that is a deliberate departure from the older ratchets in this
 * repo, which carry allowances of 2 to 10. Those count occurrences of a token
 * in ~1,500 UI files, where ordinary work moves the number incidentally and a
 * small tolerance keeps the guard quiet. This number moves only when somebody
 * writes or deletes an assertion of a specific shape — never incidentally.
 * So an allowance would not be buying quiet, it would be buying exactly the
 * headroom the sentinel exists to remove: a baseline sitting N above the tree
 * lets the next N regressions land green.
 *
 * Cost of zero: a PR that removes one of these must lower the baseline by one
 * in the same diff. That is the point — it is what makes each reduction
 * visible rather than absorbed.
 */
const DRIFT_ALLOWANCE = 0;

let cached: ClassDReport | null = null;
function report(): ClassDReport {
    if (cached === null) cached = analyseClassD(testFilesUnder(['tests']));
    return cached;
}

/**
 * A sample of the population, LOWEST multiplicity first.
 *
 * Ascending, and that is the whole point of the function. When this ratchet
 * fires, the site that moved has just crossed the threshold, so it sits at
 * EXACTLY `min` — 2 for the headline ceiling, 5 for the sharp one. Sorted
 * descending, the twenty rows are the twenty worst standing offenders, none
 * of which the diff touched: appending a single COMMENT mentioning
 * `MAX_STEPS` to `src/lib/agentic/workflow-types.ts` turned this red with
 * `delta: +1` and a list headed by `/OWASP/ ×54`, while the actual culprit
 * (`agentic-engine-coverage.test.ts`, freshly at 2) appeared nowhere.
 * That citation carried a line number and the line moved: it was :56 when
 * written, :59 on main before this batch, and :64 after the language split
 * added a `readSql` seam above it. Dropped rather than re-pinned — the file
 * and the needle identify the site, and a number that rots every time an
 * unrelated line is inserted above teaches a reader to distrust the note.
 *
 * Firing on a diff that touches no test is correct here and is the point of
 * the class — a source change had just hollowed out an existing guard.
 * Shipping that finding without a path to the site is not.
 */
function sample(r: ClassDReport, min: number, limit: number): string {
    return [...r.ambiguous]
        .filter((a) => a.occurrences >= min)
        .sort(
            (a, b) =>
                a.occurrences - b.occurrences ||
                a.site.file.localeCompare(b.site.file) ||
                a.site.line - b.site.line,
        )
        .slice(0, limit)
        .map(
            (a) =>
                `  ${a.site.file}:${a.site.line}  x${a.occurrences}  ` +
                `${a.site.matcher}(${a.needle.slice(0, 70)})  reads ${a.readLabel}`,
        )
        .join('\n');
}

const FIX_ADVICE = [
    `Fix, in preference order:`,
    `  1. Narrow the READ to the construct the test names. From`,
    `     tests/helpers/source-blocks.ts:`,
    `       braceBlockAfter(schema, 'model Thing \\\\{')`,
    `       declarationOf / functionBodyOf / interfaceBodyOf / callExpressionOf`,
    `     then assert inside that block.`,
    `  2. Narrow the NEEDLE so nothing else can satisfy it — include the`,
    `     trailing brace, the type, the surrounding punctuation.`,
    `  3. Assert the COUNT where the count is the claim: a test named for one`,
    `     model can require exactly one occurrence instead of at least one.`,
    ``,
    `  If the diff genuinely removed ambiguous assertions net-net, lower the`,
    `  baseline in this file in the same PR with a one-line History entry.`,
    `  The baseline only ever moves down.`,
].join('\n');

describe('Class D — needles that match more than the thing they name', () => {
    it(`ambiguous whole-file needles stay at or below ${AMBIGUOUS_NEEDLE_BASELINE}`, () => {
        const r = report();
        const count = r.ambiguous.length;
        if (count > AMBIGUOUS_NEEDLE_BASELINE) {
            throw new Error(
                [
                    `Whole-file assertions with a non-unique needle regressed.`,
                    ``,
                    `  current  : ${count}`,
                    `  ceiling  : ${AMBIGUOUS_NEEDLE_BASELINE}`,
                    `  delta    : +${count - AMBIGUOUS_NEEDLE_BASELINE}`,
                    `  measured over ${r.filesExamined} test files, ${r.wholeFileReads} whole-file reads`,
                    ``,
                    `Why this matters:`,
                    `  The named thing can be deleted and a survivor satisfies the`,
                    `  assertion. Proved three times on this repo, all three leaving`,
                    `  their suites fully green.`,
                    ``,
                    `  Note this can fire on a diff that changes no test at all: adding`,
                    `  a second declaration to a source file is what turned`,
                    `  .toContain('model VendorEvidenceBundle') into a tautology.`,
                    ``,
                    `Sites at the threshold — a newly-crossed one is at exactly 2,`,
                    `so if this fired on your diff, look here first:`,
                    sample(r, 2, 20),
                    ``,
                    FIX_ADVICE,
                ].join('\n'),
            );
        }
    });

    it(`needles with ${HIGH_MULTIPLICITY}+ satisfying positions stay at or below ${HIGHLY_AMBIGUOUS_NEEDLE_BASELINE}`, () => {
        const r = report();
        const count = r.ambiguous.filter((a) => a.occurrences >= HIGH_MULTIPLICITY).length;
        if (count > HIGHLY_AMBIGUOUS_NEEDLE_BASELINE) {
            throw new Error(
                [
                    `Assertions whose needle matches ${HIGH_MULTIPLICITY}+ places regressed.`,
                    ``,
                    `  current  : ${count}`,
                    `  ceiling  : ${HIGHLY_AMBIGUOUS_NEEDLE_BASELINE}`,
                    ``,
                    `At this multiplicity the needle is not naming anything. Two`,
                    `occurrences can be a judgement call; five is a text search that`,
                    `happens to be written as an assertion.`,
                    ``,
                    `Sites at the threshold — a newly-crossed one is at exactly`,
                    `${HIGH_MULTIPLICITY}, so if this fired on your diff, look here first:`,
                    sample(r, HIGH_MULTIPLICITY, 20),
                    ``,
                    FIX_ADVICE,
                ].join('\n'),
            );
        }
    });

    it(`un-analysable whole-file reads stay at or below ${UNANALYSABLE_READ_BASELINE}`, () => {
        const r = report();
        if (r.skippedTotal > UNANALYSABLE_READ_BASELINE) {
            throw new Error(
                [
                    `The share of whole-file assertions this detector cannot read grew.`,
                    ``,
                    `  current       : ${r.skippedTotal}`,
                    `  ceiling       : ${UNANALYSABLE_READ_BASELINE}`,
                    `  subject skips : ${JSON.stringify(r.subjectSkips)}`,
                    `  needle skips  : ${JSON.stringify(r.needleSkips)}`,
                    ``,
                    `A skipped assertion is a blind spot, and the un-analysable set is`,
                    `where an ambiguous needle can hide: build the path in a loop or`,
                    `the needle in a template and the ratchet above stops seeing it.`,
                    `Growth here is a finding in its own right.`,
                    ``,
                    `Fix:`,
                    `  Read the file through a constant path and match a literal`,
                    `  needle, both of which the analyser follows. Teaching`,
                    `  tests/helpers/assertion-reach.ts a new shape is the`,
                    `  alternative, and lowers this ceiling in the same diff.`,
                ].join('\n'),
            );
        }
    });

    it('reports its own denominator: every site lands in exactly one bucket', () => {
        const r = report();
        const subjectSkipTotal = Object.values(r.subjectSkips).reduce((a, b) => a + b, 0);
        const needleSkipTotal = Object.values(r.needleSkips).reduce((a, b) => a + b, 0);
        // No third bucket anywhere. If these disagree, sites are being dropped
        // between collection and classification — the exact way a detector
        // comes to report coverage of a subset it never names.
        expect(r.wholeFileReads + subjectSkipTotal).toBe(r.sites);
        expect(r.analysed + needleSkipTotal).toBe(r.wholeFileReads);
        expect(r.skippedTotal).toBe(
            subjectSkipTotal - r.subjectSkips['not-a-file-read'] + needleSkipTotal,
        );
        expect(r.filesExamined).toBeGreaterThan(1500);
        expect(r.analysed / r.wholeFileReads).toBeGreaterThanOrEqual(MIN_ANALYSED_SHARE);
    });

    it('baselines have not drifted above the live counts (drift sentinel)', () => {
        const r = report();
        const high = r.ambiguous.filter((a) => a.occurrences >= HIGH_MULTIPLICITY).length;

        // Positive controls against the real counters. A sentinel that never
        // fired is indistinguishable from one that cannot fire.
        for (const [name, count] of [
            ['AMBIGUOUS_NEEDLE_BASELINE', r.ambiguous.length],
            ['HIGHLY_AMBIGUOUS_NEEDLE_BASELINE', high],
            ['UNANALYSABLE_READ_BASELINE', r.skippedTotal],
        ] as const) {
            expect(
                ratchetSlackFailure({
                    constantName: name,
                    baseline: count + DRIFT_ALLOWANCE + 1, // one past the allowance
                    count,
                    allowance: DRIFT_ALLOWANCE,
                }),
            ).not.toBeNull();
        }

        assertRatchetSlack({
            constantName: 'AMBIGUOUS_NEEDLE_BASELINE',
            baseline: AMBIGUOUS_NEEDLE_BASELINE,
            count: r.ambiguous.length,
            allowance: DRIFT_ALLOWANCE,
            what: 'whole-file `toMatch`/`toContain` sites whose needle matches more than once',
        });
        assertRatchetSlack({
            constantName: 'HIGHLY_AMBIGUOUS_NEEDLE_BASELINE',
            baseline: HIGHLY_AMBIGUOUS_NEEDLE_BASELINE,
            count: high,
            allowance: DRIFT_ALLOWANCE,
            what: `whole-file needles with ${HIGH_MULTIPLICITY}+ satisfying positions`,
        });
        assertRatchetSlack({
            constantName: 'UNANALYSABLE_READ_BASELINE',
            baseline: UNANALYSABLE_READ_BASELINE,
            count: r.skippedTotal,
            allowance: DRIFT_ALLOWANCE,
            what: 'whole-file reads whose subject or needle could not be resolved',
        });
    });

    // ── ALL FIVE hand-proved instances, by name ──
    //
    // Not a re-derivation of the population — a check that the detector still
    // sees the sites a human found by hand. If a refactor of the analyser
    // quietly stops resolving `const schema = read(…)` inside an `it` block,
    // the counts above stay plausible and only this test says so. That makes
    // these the detector's only positive control, which is why all five are
    // here: the header prose above named five, three were asserted, and a
    // summary of this work claimed all five were. Two of them —
    // `audit-s5:22` and `vendor-audit:124` — were resting on the aggregate
    // alone, which is the thing the aggregate cannot tell you.
    describe('the instances #2246 proved by hand', () => {
        const at = (file: string, line: number) =>
            report().ambiguous.find(
                (a) => a.site.file.endsWith(file) && a.site.line === line,
            );

        // Lines 30/31, not 24/25 and not the original 21/22. Two seam edits
        // above the assertions have pushed them down: the #2246 Class A
        // conversion added the `codeOf` import and the read-seam comment
        // (+3), and the #2644 language split added the `readSqlAbs` reader
        // and its docblock (+6). The OCCURRENCE counts are unchanged through
        // both — all three `frameworkKey String` and both
        // `auditCycleId String?` are real fields in audit-workflow.prisma,
        // none of them in a comment, and neither edit touched the `.prisma`
        // read these two assertions bind to.
        //
        // A rotted line number here proves the CITATION moved, not the
        // claim. Re-derive it by running this suite and reading the
        // reported site, rather than adding the diff's line count by hand.
        it('audit-s5-readiness-scoring.test.ts:30 — frameworkKey is in three models', () => {
            expect(at('audit-s5-readiness-scoring.test.ts', 30)?.occurrences).toBe(3);
        });

        it('audit-s5-readiness-scoring.test.ts:31 — auditCycleId is in two', () => {
            expect(at('audit-s5-readiness-scoring.test.ts', 31)?.occurrences).toBe(2);
        });

        // Was :18; the #2246 batch-11 conversion inserted the masker header
        // above it and the assertion moved to :30. The CITATION rotted, the
        // claim did not — re-derived against the file rather than dropped.
        // 15 -> 16: #2713 added `IdentityDepartmentGroupRule`, whose
        // `@@index([tenantId])` is the sixteenth. The pin's POINT is that this
        // number grows — the needle names one model and matches every model
        // with that index — so a new model moving it is the guard working, not
        // drift. Re-derived against the schema, not incremented on faith.
        // 16 -> 17: `UserPasskey`, the same way.
        it('entra-ei2-group-mapping.test.ts:30 — @@index([tenantId]) is satisfied by seventeen models', () => {
            expect(at('entra-ei2-group-mapping.test.ts', 30)?.occurrences).toBe(17);
        });

        it('vendor-audit.test.ts:112 — a `.toContain`, the matcher the class hid behind', () => {
            const hit = at('vendor-audit.test.ts', 112);
            expect(hit?.site.matcher).toBe('toContain');
            expect(hit?.occurrences).toBe(2);
        });

        // P25 bound `vendor-audit.test.ts:124` (frozenAt) to its own model: P18 and
        // P25 had taken the needle from two matches to five in the joined schema.
        it('vendor-audit.test.ts:124 — the frozenAt assertion is bound to its model', () => {
            expect(at('vendor-audit.test.ts', 124)).toBeUndefined();
        });
    });

    // ── The detector fires on planted needles, and only on the right shapes ──
    //
    // Synthetic files written OUTSIDE the repo tree on purpose: a fixture
    // under `tests/` would be visible to `repoFiles()` and would move the very
    // counts this file seats.
    describe('detector proof', () => {
        let dir: string;
        let data: string;
        /** Same needle twice in raw text; ONCE outside comments. */
        let commented: string;

        beforeAll(() => {
            dir = fs.mkdtempSync(path.join(os.tmpdir(), 'class-d-proof-'));
            commented = path.join(dir, 'commented.prisma');
            fs.writeFileSync(
                commented,
                [
                    '// model Bundle — renamed from the old spelling, see #1.',
                    'model Bundle {',
                    '  frozenAt DateTime?',
                    '}',
                ].join('\n'),
                'utf8',
            );
            data = path.join(dir, 'schema.prisma');
            fs.writeFileSync(
                data,
                [
                    'model Bundle {',
                    '  frozenAt DateTime?',
                    '}',
                    '',
                    'model BundleItem {',
                    '  frozenAt DateTime?',
                    '}',
                    '',
                    'model Other {',
                    '  soleField String',
                    '}',
                ].join('\n'),
                'utf8',
            );
        });
        afterAll(() => {
            fs.rmSync(dir, { recursive: true, force: true });
        });

        const write = (name: string, lines: readonly string[]): string => {
            const abs = path.join(dir, name);
            fs.writeFileSync(abs, lines.join('\n'), 'utf8');
            return abs;
        };

        it('flags a `.toContain` whose needle occurs twice', () => {
            const abs = write('contain.test.ts', [
                "const src = fs.readFileSync('" + data + "', 'utf8');",
                "it('a', () => {",
                "    expect(src).toContain('model Bundle');",
                '});',
            ]);
            const r = analyseClassD([abs]);
            expect(r.wholeFileReads).toBe(1);
            expect(r.analysed).toBe(1);
            expect(r.ambiguous).toHaveLength(1);
            expect(r.ambiguous[0].occurrences).toBe(2);
            expect(r.ambiguous[0].site.matcher).toBe('toContain');
        });

        it('flags a `.toMatch` whose regex has two satisfying positions', () => {
            const abs = write('match.test.ts', [
                "const src = fs.readFileSync('" + data + "', 'utf8');",
                "it('a', () => {",
                '    expect(src).toMatch(/frozenAt\\s+DateTime\\?/);',
                '});',
            ]);
            const r = analyseClassD([abs]);
            expect(r.ambiguous).toHaveLength(1);
            expect(r.ambiguous[0].occurrences).toBe(2);
            expect(r.ambiguous[0].site.matcher).toBe('toMatch');
        });

        it('does NOT flag a needle with exactly one satisfying position', () => {
            const abs = write('unique.test.ts', [
                "const src = fs.readFileSync('" + data + "', 'utf8');",
                "it('a', () => {",
                "    expect(src).toContain('model Bundle {');",
                "    expect(src).toContain('soleField');",
                '});',
            ]);
            const r = analyseClassD([abs]);
            expect(r.analysed).toBe(2);
            expect(r.ambiguous).toHaveLength(0);
        });

        it('does not fold a PARAMETER to a same-named literal elsewhere in the file (#3309)', () => {
            // The defect: a flat file-wide index of `const` names handed out
            // the local literal below as the value of the loop/parameter
            // `file` used by the read above it, attributing a read to a file
            // it never touches. The ratchet then failed naming a line the
            // diff had not touched.
            const abs = write('name-collision.test.ts', [
                "const readAt = (file: string) => fs.readFileSync(file, 'utf8');",
                "it('reads whatever it is handed', () => {",
                "    for (const file of ['" + commented + "']) {",
                "        expect(readAt(file)).toContain('model Bundle');",
                '    }',
                '});',
                "it('declares a colliding constant', () => {",
                "    const file = '" + data + "';",
                "    expect(fs.readFileSync(file, 'utf8')).toContain('model Bundle');",
                '});',
            ]);
            const r = analyseClassD([abs]);
            // ONE read is analysable — the `const file = …` one. The loop
            // variable is not a constant and must stay unanalysable rather
            // than borrowing the other test's literal. Resolving by name
            // collision makes this 2, and the second one ambiguous.
            expect(r.wholeFileReads).toBe(1);
            expect(r.ambiguous).toHaveLength(1);
            expect(r.ambiguous[0].site.line).toBe(9);
        });

        it('lets a reader ARGUMENT outrank both lexical scope and the flat index', () => {
            // The precedence that the first attempt at #3309 got wrong, and
            // the error was silent and large: consulting lexical scope before
            // the substituted argument refuses every `read('x')` in the repo,
            // measured at 6020 unanalysable reads against a ceiling of 1441.
            //
            // Here `rel` is three things at once — a module const, the
            // reader's parameter, and the argument at the call site. Only the
            // argument is the answer.
            const abs = write('arg-outranks.test.ts', [
                "const rel = '" + commented + "';",
                "const read = (rel: string) => fs.readFileSync(rel, 'utf8');",
                "it('a', () => {",
                "    expect(read('" + data + "')).toContain('model Bundle');",
                '});',
                'void rel;',
            ]);
            const r = analyseClassD([abs]);
            expect(r.wholeFileReads).toBe(1);
            // `data` has `model Bundle` twice; `commented` has it once outside
            // comments. So the occurrence count says WHICH file was read.
            expect(r.ambiguous).toHaveLength(1);
            expect(r.ambiguous[0].occurrences).toBe(2);
        });

        it('resolves the per-test `const schema = read(…)` idiom, not just module scope', () => {
            const abs = write('per-test-binding.test.ts', [
                "const read = (p: string) => fs.readFileSync(p, 'utf8');",
                "it('a', () => {",
                "    const schema = read('" + data + "');",
                "    expect(schema).toContain('model Bundle');",
                '});',
                "it('b', () => {",
                "    const schema = read('" + data + "');",
                "    expect(schema).toContain('frozenAt');",
                '});',
            ]);
            const r = analyseClassD([abs]);
            // Both `it` blocks bind the SAME name in DIFFERENT scopes. A flat
            // file index calls that ambiguous and drops both — and the site it
            // drops in the real tree is entra-ei2-group-mapping.test.ts:18.
            expect(r.wholeFileReads).toBe(2);
            expect(r.ambiguous).toHaveLength(2);
        });

        it('counts what it cannot resolve as skipped, never as clean', () => {
            const abs = write('opaque.test.ts', [
                "const read = (p: string) => fs.readFileSync(p, 'utf8');",
                'for (const f of FILES) {',
                "    it('a', () => {",
                '        const src = read(f);',
                "        expect(src).toContain('model Bundle');",
                '    });',
                '}',
                "it('b', () => {",
                "    const src = read('" + data + "');",
                '    expect(src).toContain(`model ${name}`);',
                '    expect(src).toMatch(/model Bundle[\\s\\S]*frozenAt/);',
                '});',
            ]);
            const r = analyseClassD([abs]);
            expect(r.ambiguous).toHaveLength(0);
            expect(r.subjectSkips['path-not-constant']).toBe(1);
            expect(r.needleSkips['needle-interpolated']).toBe(1);
            expect(r.needleSkips['needle-carries-span']).toBe(1);
            expect(r.skippedTotal).toBe(3);
        });

        it('treats an assertion on a runtime value as out of scope, not as clean', () => {
            const abs = write('runtime.test.ts', [
                "it('a', () => {",
                "    expect(result.items).toContain('model Bundle');",
                '});',
            ]);
            const r = analyseClassD([abs]);
            expect(r.sites).toBe(1);
            expect(r.wholeFileReads).toBe(0);
            expect(r.subjectSkips['not-a-file-read']).toBe(1);
            // Out of scope is not the same as analysed-and-clean: it must not
            // count toward the ratcheted skip total either.
            expect(r.skippedTotal).toBe(0);
        });

        it('a whole-file read wearing a no-op transform is CAPPED, not out of scope', () => {
            const abs = write('wrapped.test.ts', [
                "const read = (p: string) => fs.readFileSync(p, 'utf8');",
                "it('a', () => {",
                "    const schema = read('" + data + "');",
                "    expect(read('" + data + "').trim()).toContain('model Bundle');",
                "    expect(String(read('" + data + "'))).toContain('model Bundle');",
                "    expect(schema.trim()).toContain('model Bundle');",
                '    expect(`${schema}`).toContain(\'model Bundle\');',
                "    expect(codeOnly(read('" + data + "'))).toContain('model Bundle');",
                '});',
            ]);
            const r = analyseClassD([abs]);
            // Every one of these is the whole file. Before the fix all five
            // resolved to `not-a-file-read` — excluded from `skippedTotal`,
            // and therefore uncapped: five new ambiguous assertions could
            // land green. Four of the five are the reviewer's own plants.
            expect(r.sites).toBe(5);
            expect(r.subjectSkips['content-transformed']).toBe(5);
            expect(r.subjectSkips['not-a-file-read']).toBe(0);
            expect(r.skippedTotal).toBe(5);
        });


        // ── comment-masking wrappers: followed, not skipped ──
        //
        // These are the shape the #2246 Class A remediation writes, and they
        // must not cost a ceiling. `codeOf(readFileSync(…))` — inline, or
        // hoisted into the read helper so every call site inherits it — is
        // still THE WHOLE FILE. Classifying it as a transform the analyser
        // cannot follow would mean each converted read pushed the capped
        // `content-transformed` bucket up, i.e. the fix for one defect class
        // paying a ceiling to the detector for the other. Worse for the
        // read-seam form, which the reader index did not recognise at all:
        // those sites landed in `not-a-file-read`, which is uncapped, and
        // left the population without moving any number.
        //
        // Following them is also strictly MORE accurate, which is the reason
        // it is not a loosening: a needle whose extra matches were all inside
        // comments was never ambiguous. The second case below is the
        // discriminating one — the same needle against the same file, in the
        // same test file: ambiguous read raw, unique read masked.
        const IMPORT_CODE_OF = "import { codeOf } from '../helpers/source-blocks';";

        it('follows `codeOf(readFileSync(…))` at the assertion', () => {
            const abs = write('mask-inline.test.ts', [
                IMPORT_CODE_OF,
                "it('a', () => {",
                "    expect(codeOf(fs.readFileSync('" + commented + "', 'utf8')))",
                "        .toContain('model Bundle');",
                '});',
            ]);
            const r = analyseClassD([abs]);
            expect(r.wholeFileReads).toBe(1);
            expect(r.analysed).toBe(1);
            expect(r.subjectSkips['content-transformed']).toBe(0);
            expect(r.subjectSkips['not-a-file-read']).toBe(0);
            expect(r.skippedTotal).toBe(0);
        });

        it('counts against the MASKED text, so a comment cannot make a needle ambiguous', () => {
            const abs = write('mask-counts.test.ts', [
                IMPORT_CODE_OF,
                "it('raw', () => {",
                "    expect(fs.readFileSync('" + commented + "', 'utf8')).toContain('model Bundle');",
                '});',
                "it('masked', () => {",
                "    expect(codeOf(fs.readFileSync('" + commented + "', 'utf8')))",
                "        .toContain('model Bundle');",
                '});',
            ]);
            const r = analyseClassD([abs]);
            // Both are whole-file reads of the same file with the same needle.
            expect(r.analysed).toBe(2);
            // 'model Bundle' appears twice in the bytes on disk — once in a
            // comment, once as the model. Only the RAW read is ambiguous.
            expect(r.ambiguous).toHaveLength(1);
            expect(r.ambiguous[0].occurrences).toBe(2);
            // Line 3 is the RAW read; the masked one on line 6 is clean. The
            // line is asserted because "one of the two is ambiguous" would be
            // satisfied by the mask being applied to the wrong one.
            expect(r.ambiguous[0].site.line).toBe(3);
        });

        it('follows a mask applied at the READ SEAM, where the repo puts it', () => {
            const abs = write('mask-reader.test.ts', [
                IMPORT_CODE_OF,
                "const read = (p: string) => codeOf(fs.readFileSync(p, 'utf8'));",
                "it('a', () => {",
                "    expect(read('" + commented + "')).toContain('model Bundle');",
                '});',
            ]);
            const r = analyseClassD([abs]);
            // Before the reader index modelled a mask, `unwrapReadFileSync`
            // saw a call to `codeOf` and refused the helper — so this site
            // was `not-a-file-read`: out of the population, uncapped, silent.
            expect(r.wholeFileReads).toBe(1);
            expect(r.subjectSkips['not-a-file-read']).toBe(0);
            expect(r.ambiguous).toHaveLength(0);
        });

        it('follows a reader that delegates to a sibling reader, masking only one', () => {
            const abs = write('mask-delegating.test.ts', [
                IMPORT_CODE_OF,
                'const read = (rel: string) => codeOf(readRaw(rel));',
                "const readRaw = (rel: string) => fs.readFileSync(rel, 'utf8');",
                "it('masked', () => {",
                "    expect(read('" + commented + "')).toContain('model Bundle');",
                '});',
                "it('raw', () => {",
                "    expect(readRaw('" + commented + "')).toContain('model Bundle');",
                '});',
            ]);
            const r = analyseClassD([abs]);
            // `read` is declared ABOVE the helper it delegates to, so a single
            // top-down pass cannot resolve it — and the two must not be
            // conflated: one masks, the other does not.
            expect(r.wholeFileReads).toBe(2);
            expect(r.ambiguous).toHaveLength(1);
            expect(r.ambiguous[0].occurrences).toBe(2);
            // Line 8 is the unmasked `readRaw` call, not the masked `read`.
            expect(r.ambiguous[0].site.line).toBe(8);
        });

        it('rebuilds a LOCAL `.replace()` stripper from its own source', () => {
            const abs = write('mask-local.test.ts', [
                "const codeOnly = (s: string) =>",
                "    s.replace(/\\/\\*[\\s\\S]*?\\*\\//g, '').replace(/\\/\\/[^\\n]*/g, '');",
                "it('a', () => {",
                "    expect(codeOnly(fs.readFileSync('" + commented + "', 'utf8')))",
                "        .toContain('model Bundle');",
                '});',
            ]);
            const r = analyseClassD([abs]);
            // The ~30 hand-rolled strippers under `tests/` do not agree with
            // each other, so the mask is taken from the DEFINITION, never
            // from the name. Applied here, it blanks the comment and the
            // needle is unique.
            expect(r.wholeFileReads).toBe(1);
            expect(r.ambiguous).toHaveLength(0);
        });

        it('does NOT guess from the name: an unimported `codeOf` stays capped', () => {
            const abs = write('mask-unbound.test.ts', [
                "it('a', () => {",
                "    expect(codeOf(fs.readFileSync('" + commented + "', 'utf8')))",
                "        .toContain('model Bundle');",
                '});',
            ]);
            const r = analyseClassD([abs]);
            // Nothing in this file says what `codeOf` is. Applying the shared
            // mask on the strength of the identifier would be measuring text
            // no assertion ran against — the detector committing the defect
            // it exists to find.
            expect(r.wholeFileReads).toBe(0);
            expect(r.subjectSkips['content-transformed']).toBe(1);
            expect(r.skippedTotal).toBe(1);
        });

        it('a transform it cannot rebuild is still `content-transformed`', () => {
            const abs = write('mask-opaque.test.ts', [
                IMPORT_CODE_OF,
                "const lines = (s: string) => s.split('\\n').filter(Boolean).join('|');",
                "it('a', () => {",
                "    expect(parse(fs.readFileSync('" + commented + "', 'utf8')))",
                "        .toContain('model Bundle');",
                "    expect(lines(fs.readFileSync('" + commented + "', 'utf8')))",
                "        .toContain('model Bundle');",
                '});',
            ]);
            const r = analyseClassD([abs]);
            // The point of the two cases: `parse` is not a masker at all, and
            // `lines` IS masker-SHAPED but is not a `.replace()` chain. Both
            // stay in the capped bucket — the skip was narrowed, not disabled.
            expect(r.wholeFileReads).toBe(0);
            expect(r.subjectSkips['content-transformed']).toBe(2);
            expect(r.skippedTotal).toBe(2);
        });

        it('a NARROWED read stays out of scope — narrowing is the fix, not a blind spot', () => {
            const abs = write('narrowed.test.ts', [
                "const read = (p: string) => fs.readFileSync(p, 'utf8');",
                "it('a', () => {",
                "    const schema = read('" + data + "');",
                "    expect(declarationOf(schema, 'Bundle')).toContain('frozenAt');",
                "    expect(schema.slice(0, 40)).toContain('frozenAt');",
                '});',
            ]);
            const r = analyseClassD([abs]);
            // If these counted, "narrow the read to the construct the test
            // names" — advice this very file prints on failure — would push
            // the skip ceiling red. A guard that goes red when you take its
            // advice is a guard people learn to route around.
            expect(r.subjectSkips['content-transformed']).toBe(0);
            expect(r.subjectSkips['not-a-file-read']).toBe(2);
            expect(r.skippedTotal).toBe(0);
        });
    });
});
