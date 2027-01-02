/**
 * Roadmap-9 PR-9 — primary:secondary ratio direction lock.
 *
 * Premium B2B products (Linear, Stripe, Vercel, Notion) render
 * roughly 3:1 to 4:1 secondary:primary across their app surface.
 * Primary is the rare, deliberate emphasis; secondary is the
 * everyday action tone.
 *
 * IC's ratio today after R8: 55 primary / 56 secondary in src/app
 * — close to 1:1. The R8 round dropped many primaries (Audits/
 * Evidence/Findings status flips, vendor + control form-toggles
 * before being reverted under create-button-uniformity, several
 * other targeted demotions), but the product is still loud at the
 * action layer.
 *
 * This ratchet locks the DIRECTION of travel, not the count:
 *
 *   1. Floor on the secondary:primary ratio. Today's ratio is
 *      ~1.02; the floor is 1.0 (secondary ≥ primary). The
 *      direction of travel is upward — future PRs that demote a
 *      primary to secondary push the ratio up; future PRs that
 *      promote a secondary to primary would push it back below
 *      1.0 and trip CI.
 *
 *   2. Ceiling on the absolute primary count. 55 today; budget
 *      at 56 (small headroom for legitimate new primaries that
 *      paid for themselves with a demotion in the same PR).
 *      Direction of travel — one-way down.
 *
 * The ratio assertion is the user-perceived quality lever; the
 * count ceiling is the structural ceiling. Together they make
 * "quiet by default" a one-way march without forcing per-PR
 * judgment.
 *
 * Pairs with `primary-action-budget.test.ts` (R7-PR1, per-file
 * cap) and `create-button-uniformity.test.ts` (v2-fu-2, visual
 * lock on `+ X` buttons). This ratchet sits at the round level —
 * primary-action-budget caps individual files; this caps the
 * product overall.
 */
import * as fs from "fs";
import * as path from "path";

const ROOT = path.resolve(__dirname, "../..");
const SCAN_DIR = "src/app";

const EXEMPT_DIR_NAMES = new Set<string>([
    "node_modules",
    "__tests__",
    "__mocks__",
]);
const EXEMPT_FILE_PATTERNS: RegExp[] = [
    /\.test\.tsx?$/,
    /\.spec\.tsx?$/,
    /\.stories\.tsx?$/,
];

function isExempt(rel: string): boolean {
    const segments = rel.split(path.sep);
    if (segments.some((s) => EXEMPT_DIR_NAMES.has(s))) return true;
    if (EXEMPT_FILE_PATTERNS.some((rx) => rx.test(rel))) return true;
    return false;
}

function walk(dir: string): string[] {
    const out: string[] = [];
    if (!fs.existsSync(dir)) return out;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        const rel = path.relative(ROOT, full);
        if (isExempt(rel)) continue;
        if (entry.isDirectory()) out.push(...walk(full));
        else if (/\.tsx$/.test(entry.name)) out.push(full);
    }
    return out;
}

/**
 * `<Button>`'s own default variant.
 *
 * `packages/ui/src/components/ui/button.tsx` destructures `variant = "primary"`, so
 * a `<Button>` written with NO `variant` prop renders a PRIMARY. Until
 * #2379 this counter only saw a literal `variant="primary"`, which made
 * the cheapest way to add a loud button — just write `<Button>` — the
 * one shape the ceiling could not see.
 *
 * The walker above only descends `src/app` (SCAN_DIR), so the Button
 * DEFINITION in `packages/ui/src/components/ui/button.tsx` is never read and cannot
 * be mistaken for a usage; `isExempt` keeps tests, specs, stories and
 * mocks out. Nothing under `src/app` declares its own `Button`, so
 * every `<Button` the walker sees is the shared one and this default
 * applies to all of them (verified by grep when #2379 landed).
 */
import { tallyFile, type Tally } from "../helpers/button-variant-census";

// Counts come from parsing every scanned file as TSX and walking its
// `<Button>` JSX open tags (an open tag can span several lines when props
// are split for readability, and may carry `//` comments between props).
// A `grep`-shaped audit reports a different number in BOTH directions —
// smaller, because it cannot see a default variant or a ternary branch;
// larger, because it counts `<Button>` written in prose. The parsed count
// is the authoritative one: the ratchet runs in Node, the count it sees IS
// the count.
//
// HISTORICAL, not current — the figures below are the R9-PR9 landing
// state, kept because the paragraph after them reasons from it. The live
// numbers are in the #2379 note further down: primary 173, secondary 262.
//   primary   = 112
//   secondary = 102
//   ratio     = 0.91
//
// Target ratio for premium B2B baseline: ≥ 1.0 (3:1 - 4:1 is the
// ideal). Today we're below it. The ratchet locks the current floor
// (0.91) and the direction of travel: future PRs that demote a
// primary to secondary push the ratio UP. Future PRs that promote
// a secondary to primary would push it BELOW 0.91 and trip CI.
//
// As migrations land, drop MIN_SECONDARY_TO_PRIMARY_RATIO in the
// same PR to lock the win. Same shape as
// `border-tone-budget.test.ts` (R5-PR10) — one-way down (or up,
// for ratios).
//
// #2379 (2026-09-10) — the measured ratio is now 262/173 = 1.51, well
// clear of this floor and rising; the floor itself is left at 0.9 on
// purpose. Ratcheting it in the same change that re-instrumented the
// counter would lock in a number produced by a measurement fix rather
// than by a demotion, and the two would be indistinguishable later.
//
// 2026-10-04 — 0.9 -> 1.55, finally doing what the instruction four
// paragraphs up says to do. Measured on main at the time of the change:
// primary 175, secondary 280, ratio 1.6000, over 404 scanned files.
//
// WHY NOW, when #2379 declined. #2379's objection was specific and it has
// expired: ratcheting *in the recalibration PR itself* would have locked a
// number the instrument produced rather than one a demotion earned. The
// move since then — 1.51 -> 1.60 — came from real demotions, including the
// three this guard's own sibling forced on #3124's parameter-sets page.
// That is a win, and the paragraph above says to lock a win in the PR that
// earns it. Nobody did, for three weeks.
//
// WHY 1.55 AND NOT 1.60. 1.60 is the measurement, and the sibling ceiling's
// convention since 2026-07-15 is "= measured, no headroom". Taking that here
// too would leave BOTH constants with zero slack, so one genuinely-earned
// primary would trip two guards and the author would have to touch two
// shared lines in one PR. 1.55 leaves one primary's worth of room: at 280
// secondaries the floor permits 180 primaries, against a ceiling of 175.
//
// What that buys, concretely. The floor used to permit 311 primaries — 136
// above the ceiling — so it could never fire and was decoration. It now sits
// 5 slots from binding, and it bites on a case the COUNT ceiling cannot see:
// a PR that DEMOTES secondaries (or deletes a page full of them) worsens the
// ratio while leaving the primary count untouched. The count ceiling is blind
// to that; this floor is not.
//
// It is still one-way: raise it when a demotion earns it, never lower it to
// make a PR pass.
const MIN_SECONDARY_TO_PRIMARY_RATIO = 1.55;
// Modal-form P2 (2026-05-24) — bumped 113 → 115 to absorb the
// three new modal-launch primary CTAs ("Create Policy" / "Create
// Task" / "Create Vendor" on the respective list pages). Each
// replaces a secondary Link → so the net change is +1 primary per
// site; 3 sites = +3, but two were partially offset elsewhere by
// the form-extraction cleanup that demoted some Save buttons.
// Measured post-merge count = 114; ceiling at 115 keeps one slot of
// headroom matching the previous policy.
//
// B5 (2026-05-24) — bumped 115 → 117 to absorb two new primaries
// from the evidence workflow completion: the EditEvidenceModal's
// "Save changes" form submit + the EvidenceDetailSheet's one
// earned "Approve" CTA (Submit / Re-submit / Re-certify were
// intentionally demoted to secondary so only the reviewer's
// approval moment is primary). Measured post-merge count = 116;
// ceiling at 117 keeps one slot of headroom.
//
// B8 (2026-05-24) — bumped 117 → 119 for the framework-lifecycle
// CTAs on FrameworksClient: the header "Import framework" primary
// + the explainer-modal "Import framework" primary (two distinct
// visual regions, modal-mounted on demand). Measured = 118;
// ceiling at 119 keeps one slot of headroom.
// RQ (2026-06-10) — bumped 119 → 121 for the risk-quantification
// surfaces: the KRI "Create" CTA (risks/kri) is a genuine page primary,
// matching the scenario/hierarchy create buttons. Measured = 120;
// ceiling at 121 keeps one slot of headroom.
// RQ-10 (2026-06-10) — bumped 121 → 123 for the reports surface: the
// "Generate PDF" template CTA (risks/reports) is a genuine page primary.
// Measured = 122; ceiling at 123 keeps one slot of headroom.
// RQ3-6 (2026-06-12) — bumped 123 → 125 for the loss-event register
// (risks/loss-events): the "Record" CTA is a genuine page primary,
// matching the scenario/hierarchy/KRI create buttons. The source-
// selector + Remove affordances are secondary/ghost, so the page
// adds exactly +1 primary. Measured = 124; ceiling at 125 keeps one
// slot of headroom.
//
// 2026-06-19 — bumped 125 → 127 for the editable control + task side
// panels (ControlEditPanel / TaskEditPanel). Each panel's "Save changes"
// is a genuinely-earned primary (the panel IS the edit surface now), and
// each pairs with a secondary "Cancel" + the evidence box's secondary
// "Add evidence", so the secondary:primary ratio still rises. +2 primary.
//
// 2026-06-27 — bumped 127 → 128 for the framework-aware policy-template
// confirm-and-link modal (TemplateControlSuggestModal). Its "Link N
// controls" confirm is the dialog's earned primary, paired with a ghost
// "Skip". +1 primary.
//
// 2026-06-28 — bumped 128 → 133 for the NIS2 Article 23 incident-response
// feature. Five earned primaries: the incidents-list "Incident" create
// CTA, the create-incident modal confirm, and the three incident-detail
// modal confirms (submit report, add timeline entry, confirm reportable).
// Each pairs with a secondary Cancel; the page-level mark-reportable
// trigger was kept a secondary to hold the line. +5 primary.
//
// 2026-06-29 — bumped 133 → 134 for the incident containment/forensics
// follow-up: the link-forensic-evidence modal's confirm is its earned
// primary (paired with a secondary Cancel; the page-level trigger is a
// secondary). +1 primary.
//
// 2026-06-29 — bumped 134 → 135 for the Trust Center admin compose page
// (admin/trust-center). Its "Save" is the genuine page primary CTA, paired
// with secondary "Publish…"/"Unpublish" + ghost row-remove affordances, so
// the secondary:primary ratio still rises. +1 primary.
// 2026-07-01 — bumped 135 → 137 for the Business Continuity (BIA) surfaces:
// the register's "BIA" create CTA + the NewBiaModal's "Create BIA" confirm.
// Both are genuine primary actions paired with secondary/Cancel affordances,
// so the secondary:primary ratio holds. +2 primary.
// 2026-07-01 — bumped 137 → 138 for the vendor-doc AssessmentPrefillPanel's
// "Pre-fill" CTA — the AI-extraction feature entry point, paired with
// secondary Approve + ghost Reject per proposal, so the ratio holds. +1.
// 2026-07-02 — bumped 138 → 139 for the NIS2 gap-lifecycle surface
// (audits/nis2-gap): the "Create these" apply CTA is the propose-not-commit
// review's earned primary, paired with a secondary "Re-run assessment" +
// per-item checkboxes, so the secondary:primary ratio still rises. +1.
// 2026-07-02 — bumped 139 → 140 for the NIS2 gap respond page (Prompt 2): the
// assignee's single "Submit answers" CTA is the earned primary on the answer
// form (dispatch/finalize on the owner panel are secondary). +1.
// +1 for the Epic G-3 vendor-assessment "Send assessment" modal confirm
// (see the per-file bump in primary-action-budget.test.ts).
// 2026-07-03 — bumped 141 → 142 for the EU AI Act AI-System Registry: the list
// "System" create button and the "Register & classify" modal confirm are both
// earned primaries (the detail conformity/regenerate actions stay secondary). +1.
// 2026-07-13 — bumped 143 → 144 for feat/audit-cycle-unify: the audit-surface
// "New finding" modal's "Create finding" confirm is the earned create primary,
// paired with a secondary Cancel + the secondary "Finding" trigger button on the
// detail pane, so the secondary:primary ratio still rises. +1.
// 2026-07-13 — bumped 143 → 144 for the BIA "Link a control" modal confirm: the
// earned primary on the BIA detail control-linkage confirmation surface (the
// dependency-picker Add, framework "Link control", and modal cancel are all
// secondary, so the secondary:primary ratio still rises). +1.
// 2026-07-13 — +1 more (145) when BIA landed on top of feat/audit-cycle-unify:
// both PRs each added one earned modal-confirm primary.
// 2026-07-14 — bumped 144 → 145 for feat/auditor-return-channel: the public
// shared-pack page's "Send" submit is the earned primary CTA of the auditor
// return-channel form (the only primary on that standalone page; kind/item
// selectors are ghost toggles), so the secondary:primary ratio still rises. +1.
// 2026-07-14 — +1 (146) for feat/auditor-return-channel's shared-pack "Send"
// submit (the return-channel form's only primary), on top of the BIA + audit
// modal primaries already counted.
// Prompt 2 (2026-07-14) — bumped 146 → 150 for the auditor-accounts +
// pack-lifecycle surfaces: the auditor-management page's header "Invite
// auditor" CTA + its invite-modal confirm, and the pack page's
// share-with-expiry modal confirm + add-to-pack modal confirm. Each is
// the single earned primary of a distinct visual region (page CTA / modal
// confirm) and none share a screen with another primary in the same file.
// R3-P1 (2026-07-14) — bumped 150 → 152 for the unified /tests surface: the
// global "Test plan" create CTA in the /tests header (the canonical
// entity-create primary — test plans could previously only be born inside a
// control) + the NewTestPlanModal's create-confirm primary. Each is the single
// earned primary of a distinct region (page CTA / modal confirm). +2.
// EP-1 (2026-07-14) — bumped 152 → 154 for the evidence RejectReasonModal:
// its "Reject" confirm is the earned primary of the required-reason dialog
// (paired with a secondary Cancel), shared by the list-row and detail-sheet
// reject affordances. Measured = 153; ceiling at 154 keeps one slot of
// headroom. +1 primary.
// Policy-roadmap PR-C (2026-07-15) — bumped 154 → 155 for the emergency
// publish-bypass modal ("Publish without approval" confirm) — the earned
// primary of its own dialog region. The policy detail page's promoted header
// Publish was demoted to secondary (its canonical primary lives on the version
// card), which nets the measured count to 155 (reconciling a pre-existing
// over-ceiling drift on main). Ceiling at 155 = measured, no headroom.
// PR-L (2026-07-16) — bumped 155 → 156 for the KRI edit-modal save button,
// the earned primary of its own dialog region (modal-action-order requires
// a modal's confirm action to be primary). The KRI page's create button stays
// its canonical page primary; the edit-modal save is the +1.
// Agent detail page (2026-09-09) — bumped 156 → 158 for the two modal
// confirms on the new /admin/agents/[agentId] tabs: the policy-card version
// save and the risk-assessment "complete" commit. Each is the earned primary
// of its own dialog region, and modal-action-order REQUIRES a modal's last
// footer button to be primary or destructive — neither action is destructive
// (one writes a new card version, the other scores an assessment), so primary
// is the only variant both guards accept. The other four tabs were demoted to
// secondary rather than bumping this further: a control inside a tab panel is
// not the page's primary action. Measured = 158, ceiling = 158, no headroom.
//
// #2379 (2026-09-10) — 158 → 173. THIS IS A MEASUREMENT CHANGE, NOT A
// BUDGET INCREASE. Every entry above bought its bump with a new button;
// this one bought nothing. Not one primary was added to the product.
// The tree is byte-for-byte the same tree that measured 158 the day
// before — the counter simply stopped being blind to two shapes it had
// never been able to see:
//
//   +5   `<Button>` with NO `variant` prop. `button.tsx` defaults
//        `variant = "primary"`, so these have rendered primary since the
//        day they were written; the old literal-only regex saw nothing.
//        All five are on the access-reviews surface.
//   +10  `variant={cond ? … : …}` ternaries with a `primary` branch, of
//        14 ternaries in `src/app`. A ternary now contributes BOTH
//        branches (see `possibleVariants`), so these also add +12 to the
//        secondary side.
//
//   old counter (literal `variant="primary"` only) → 158
//   new counter (default + ternaries, TSX-parsed open tags) → 173
//
// ROUND-2 CORRECTION, same day, before this ever merged. The first cut of
// the new counter was a hand-rolled tag scanner, and its `<Button\b`
// opener ran over raw file text — so a `<Button>` written in a COMMENT or
// a STRING counted as a site. That inflated the secondary side by exactly
// one: `src/app/login/page.tsx:210` documents the OAuth buttons in a JSX
// comment that quotes `<Button variant="secondary">`. The counter is now
// the TypeScript parser, where a mention in prose is structurally not a
// site. Primary is UNCHANGED at 173 (no phantom landed on that side);
// secondary is 262, not the 263 first reported — and the pre-#2379 251
// carried the same phantom, so only 250 of those were ever real.
//
// The 15 is the size of the blind spot, measured, not the size of any
// regression. Read it as the instrument being recalibrated, NOT as 15
// slots of headroom: the ceiling is at 173 = measured, no headroom, and
// the direction of travel is unchanged and still one-way down. The next
// genuinely-earned primary bumps this by hand with a written reason,
// exactly like every entry above. (That sentence has since been read as
// AVAILABILITY — see the 2026-10-04 note at the constant for what a bump
// actually costs.)
// 2026-09-11 — AGENTIC UI 2/4 (#2447): 173 -> 174, ONE genuinely-earned primary.
//
// The amend dialog's save. Not a style preference and not a new page-defining
// action: `modal-action-order` requires a Modal's LAST action to be primary or
// destructive, so the hand learns one direction across every dialog — and
// amending a registered agent is plainly not destructive. Primary is the only
// value that satisfies the other ratchet, so this one yields by one slot.
//
// Everything else 2/4 added was demoted instead, and those demotions are the
// reason this is +1 and not +3: the enforcement card's action button and its
// modal confirm are both ternaries, and `primary-secondary-ratio` counts EVERY
// branch a ternary can render — so two apparent controls were four countable
// primaries before they were demoted to ghost/secondary/destructive.
// 2026-09-27 — #2861 external-write ladder UI: 174 -> 175, ONE genuinely-earned
// primary.
//
// The widen control on the external-write ladder. It is the page's single
// defining action — the whole surface exists to move one connection up a rung —
// and the two alternatives both cost more than the slot does.
//
// Demoting it to secondary puts it beside the NARROW button, which is already
// secondary, so the affirmative act and its reverse become visually identical on
// a page whose entire job is telling them apart. Demoting NARROW to ghost to
// restore the contrast is worse still: narrowing is the emergency stop, and
// making the stop the quietest thing on the page inverts exactly the hierarchy
// the ladder's design argues for.
//
// It also matches the directory equivalent. `WriteLadderClient`'s widen is
// primary, and two ladders that do the same thing to different systems should not
// look different — a reader who learns one should not have to relearn the other.
//
// Nothing else this PR adds is primary: the narrow control is secondary, the
// inbound link renders through `buttonVariants({ variant: 'secondary' })`, and
// the confirm dialog's action comes from `ConfirmDialog` rather than a Button
// this file declares. So this is +1, not +2.
// 2026-10-04 — THE CEILING IS NOT A QUEUE, AND A BUMP IS NOT FREE.
//
// 175 stays. What changes is the wording, because the old sentence further up
// ("the next genuinely-earned primary bumps this by hand with a written
// reason") reads as availability, and it was read that way: #3124 designed
// three earned primaries for the parameter-sets page — the baseline form's
// create, the propose form's submit, the pending card's approve, one per
// region — and all three were demoted to secondary on the follow-up, because
// main measures exactly 175 and had no slot to give. That page now renders
// ZERO primaries and its own comment records which one it should have been
// (`Approve <digest>`, the four-eyes commit).
//
// So, explicitly: a written reason is NECESSARY AND NOT SUFFICIENT. This line
// moves only in a PR that also pays for it, by demoting an equivalent primary
// elsewhere, re-measured at merge time so the total is unchanged. There is no
// headroom to spend and there has not been since 2026-07-15.
//
// Where the payment can come from, measured 2026-10-04: 117 of 404 files hold
// at least one primary — 87 hold exactly one (a page's sole CTA, not
// available), 18 hold two, and twelve hold three or more, 52 primaries
// between them. Those twelve are the only realistic source.
//
// If that trade is ever judged wrong — if the product genuinely needs more
// loud actions than 175 — that is a deliberate raise with a ratio behind it,
// not an increment. Note the guard's own docstring names 3:1-4:1 as the
// target, which at 280 secondaries would cap primaries at 93; the product is
// at 175. The aspiration and the enforced number have been different for a
// long time, and this comment is not the place that gets reconciled.
//
// 2026-10-17 — #3687 harness tab: 175 stays, PAID FOR rather than raised.
// The tab adds two primaries `modal-action-order` requires — the owner's
// accept-shortfall confirm and the register-scanner-key submit, the LAST
// action of their dialogs, neither destructive — and they are bought by two
// demotions of disclosure toggles that shared a region with their own form's
// primary submit: `ControlMappingsTab`'s "map requirement" toggle and the test
// run page's evidence show/hide toggle (which reads "Cancel" while open). The
// card trigger that opens the key dialog was written primary and is secondary
// instead — a card action inside a tab, the agent-detail-tabs precedent above.
// Net change to the measured total: zero.
//
// 2026-10-18 — #3712 intake and classify forms: 175 stays, PAID FOR. Two
// primaries `modal-action-order` requires — the Register dialog's submit on the
// harness tab and the Classify dialog's submit on the AI-system page — bought by
// two demotions of disclosure toggles on screen with their own form's primary
// submit: the vendor Documents tab's "add document" and the task Links tab's
// "add link" (the vendor Links tab's toggle was demoted the same way for
// #3301). The Classify trigger is a card action and is secondary. Net: zero.
//
// 2026-10-18 — #3680 tenant-authored skills: 175 stays, PAID FOR. The one
// primary the step adds is the skill editor's save, the LAST action of its
// dialog, which `modal-action-order` requires. It was first bought with the
// vendor documents toggle, which #3712 spent first, so it is bought instead by
// the task detail page's Watch toggle, which rendered primary while the user
// was not watching and is now secondary in both states: a personal
// notification preference is not the task's primary action, and its label and
// `aria-pressed` carry the state. The workspace section's new-skill trigger
// and the review sheet's approve and submit are secondary: a card action
// inside a tab, and a four-eyes approve, as the parameter-sets page's is. Net
// change: zero, re-measured at 175 on this branch rebased onto main.
//
// 2026-10-20 — #3807 scanner-estate form: 175 stays, PAID FOR. The estate
// dialog's submit is the LAST action of its dialog, which `modal-action-order`
// requires, and it is bought by the vendor Assessments tab's "Send assessment"
// trigger, which only opens a dialog whose own submit is that region's primary
// (the #3687 key-dialog trigger precedent). The card's Estate trigger and each
// estate's Edit are secondary. Net change: zero.
//
// 2026-10-20 — #3807 owner-orphan pass page: 175 -> 174, A RELOCATION, NOT A
// DEMOTION. The identity ladder's rung controls moved out of
// `WriteLadderClient.tsx` into `src/components/admin/LadderRungCard.tsx`, so
// the orphan-pass page can render the same control instead of declaring a
// second one (`route-import-boundaries` sends shared code to src/components).
// This counter scans `src/app`, so the ladder's widen primary — still rendered,
// on both ladder pages — left its sight. The ceiling follows the measurement
// down rather than leaving a slot that was never paid for: the next primary
// still pays with a demotion.
//
// 2026-10-29 — #4459 Frameworks list: 174 -> 173, A DELETION. The
// Create-framework explainer modal was removed, and with it the "Import
// framework" primary in its footer. The ceiling follows the measurement down;
// the freed slot is not banked.
// 2026-10-29 — #4461 findings panel: 173 stays, PAID FOR. The panel's edit
// form saves from its `Sheet.Actions`, whose LAST button `modal-action-order`
// requires to be primary, and it is bought by the Statement of Applicability's
// per-row "map control" button, a row action that R7-PR1's demotion of row
// actions had missed. The panel's Edit trigger is secondary. Net change: zero.
// 2026-10-31 — #4689 invite page: 173 stays, PAID FOR. The invite page's
// "Accept invitation" was a hand-rolled brand-filled <button> this counter
// could not see; on the Button primitive it is counted, and it is the page's
// one action. It is bought by the AI risk suggestions page's per-row Accept
// toggle, which rendered primary once a row was accepted: a row action (the
// R7-PR1 rule), whose accepted state its success fill already carries. The
// sign-in link beside it renders through `buttonVariants` and the new
// /invite/result page's one link is secondary. Net change: zero.
// 2026-10-31 — #4727 audit cycle page: 173 stays, PAID FOR. The new edit
// dialog saves the cycle's name and period from its LAST action, which
// `modal-action-order` requires to be primary. It is bought by the policy
// page's per-approval Approve, a row action in the approval list and a
// four-eyes approve (the parameter-sets precedent above). The cycle page's
// Edit trigger is secondary. Net change: zero.
// 2026-11-01 — #4853 org invite page: 173 stays, PAID FOR. The org invite
// page's "Accept invitation" was a hand-rolled brand-filled <button> this
// counter could not see; on the Button primitive (OrgInviteAcceptButton) it is
// counted, and it is the page's one action, as on the workspace invite page.
// It is bought by the policy page's per-version Publish, a row action in the
// version list (the R7-PR1 rule; the per-approval Approve on the same page was
// demoted for #4727). The new "Sign out and use another account" is secondary.
// Net change: zero.
// 2026-11-01 — #4852 initiative page: 173 stays, PAID FOR. The page gained an
// Edit sheet and a Link work dialog, and `modal-action-order` requires each
// one's LAST action to be primary: two primaries. They are bought by two row
// actions (the R7-PR1 rule): the framework template library's per-row Install,
// one per uninstalled template, and the AI risk suggestions page's per-row
// "Save & accept", shown while that row is edited (its Accept toggle was
// demoted for #4689). The page's Edit and Link work triggers are secondary.
// Net change: zero.
// 2026-11-20 — #5333 spending authority card: 173 stays, PAID FOR. The
// envelope dialog on an agent's page declares or narrows from its LAST action,
// which `modal-action-order` requires to be primary. It is bought by the policy
// page's next-review-date inline Save, an xs field-level edit beside its own
// Cancel: a row-action-sized commit, not the page's primary action (the R7-PR1
// rule). The card's Declare, Review, Narrow and Declare again are secondary
// and Withdraw is destructive. Net change: zero.
// 2026-11-25 — probe key registers (active flavour, step 8b): 173 stays.
// The prober-key and approver-key cards on the Probes tab register through the
// harness tab's scanner-key dialog, made one dialog for all three registers
// (`agents/reports/keys/RegisterSigningKeyModal.tsx`), so its one primary — the
// submit `modal-action-order` requires — is the same one. The cards' Register
// and Revoke buttons are secondary. Net change: zero.
// 2026-12-01 — #6039 evidence request screens: 173 stays, PAID FOR. Two
// primaries `modal-action-order` requires: the request form's last action
// (Request when creating, Save when editing — one button) and the shared
// `RequestDialog`'s last action, which serves both the "email the people
// asked?" question and the return/reopen reason. The request's action bar,
// the pane's Request button and Save as draft are secondary. Bought, by the
// owner's choice (2026-12-01), with two inline submits: the control Mappings
// tab's "Map" and the loss-event register's "Record", each an inline add
// inside a section rather than a dialog or page action. Net change: zero.
// 2026-12-03 — #6044 External auditors pane: 173 stays, PAID FOR. The
// invitation dialog sends from its LAST action, which `modal-action-order`
// requires to be primary. It is bought by the risk reports page's per-template
// "Generate PDF", one per template card beside its PPTX and CSV siblings: a row
// action (the R7-PR1 rule). The pane's header button, the grant sheet's Save
// and the default's Save are secondary. Net change: zero.
// 2026-12-10 — #6287 external NIS2 assessments: 173 stays, PAID FOR. The new-
// assessment dialog creates from its LAST action, which `modal-action-order`
// requires to be primary. It is bought by the vendor Bundles tab's "Create
// bundle", an inline add inside a section (the #6039 precedent). The list
// page's header trigger only opens that dialog and is secondary (the #3687
// key-dialog trigger precedent). Net change: zero.
// 2026-12-11 — Infleqt Audit 1d copy-forward: 173 stays, PAID FOR. The copy
// dialog's LAST action (Copy, and Done once it has copied: one button) is the
// primary `modal-action-order` requires. It is bought by the vendor
// Subprocessors tab's inline "Add", an add inside a section (the #6039 and
// #6287 precedent). The panel's "Copy from a prior audit" trigger only opens
// the dialog and is ghost. Net change: zero.
// 2026-12-11 — Infleqt Audit 2c Client people: 173 stays, PAID FOR. The client
// invitation dialog sends from its LAST action, the primary `modal-action-order`
// requires. It is bought by the vendor assessment review's "Prefill" in the
// prefill panel, a helper inside a section of a page whose own primary is the
// review's decision. The section's "Client" trigger only opens the dialog and
// is secondary (the #3687 key-dialog trigger precedent). Net change: zero.
// 2026-12-13 — Inflect Business P02.1c restricted access: 173 stays, PAID FOR.
// The members page's payroll, bank and treasury dialog saves from its LAST
// action, the primary `modal-action-order` requires. It is bought by the vendor
// Links tab's inline "Link" submit, an add inside a section (the #6039 and
// #6287 precedent). The cell's "Change" trigger only opens the dialog and is
// secondary. Net change: zero.
// 2026-12-13 — Inflect Business P03.2b CRM screens: 173 stays, PAID FOR. Four
// dialogs save from their LAST action, the primary `modal-action-order`
// requires: the new-lead form, the conversion, the account form (adding and
// changing one account: one dialog, one button) and the person form (adding
// and changing: one dialog, one button). They are bought by four inline
// submits, each an add inside a section (the #6039 and #6287 precedent): the
// vendor template builder's "Add section" and its question form's submit, the
// test run's evidence "Link" and the task page's comment "Post". The lists'
// "Lead" and "Account" triggers and the lead page's "Convert" only open their
// dialogs and are secondary (the #3687 key-dialog trigger precedent). Net
// change: zero.
// 2026-12-13 — Inflect Business P03.3c CRM import screens: 173 -> 176, three
// genuinely-earned primaries. Two dialogs save from their LAST action, the
// primary `modal-action-order` requires: the upload ("Read the file") and the
// identity decision on a flagged row ("Save decision"). The third is the
// import page's one act, "Commit", shown only while there is something to
// commit. The columns panel's "Check the rows" is an inline section submit and
// secondary (the #6039 and #6287 precedent), and the list's "Import" trigger
// only opens its dialog and is secondary (the #3687 precedent).
// 2026-12-13 — Inflect Business P04.2c CRM pipeline stage settings: 176 ->
// 177, one genuinely-earned primary. Adding a pipeline, adding a stage and
// renaming a stage each ask only for a name, so one dialog serves the three
// and saves from its LAST action, the primary `modal-action-order` requires.
// The retire dialog's last action is destructive, not primary. The page's
// "Pipeline" and each card's "Stage" triggers only open the dialog and are
// secondary (the #3687 precedent).
// 2026-12-13 — Inflect Business P04.3 CRM deal board and list: 177 -> 179,
// two genuinely-earned primaries, each the LAST action of its dialog as
// `modal-action-order` requires: the move dialog's "Move" (asked only when a
// move needs a lost reason or a note) and the deal form's "Save". The page's
// and the account tab's "Deal" triggers only open the form and are secondary
// (the #3687 precedent); the card's Move menu, the sheet's Move, Edit and
// Correct, and the move notice's "Retry" are secondary.
// 2026-12-13 — Inflect Business P05.2 CRM task screens: 179 -> 180, one
// genuinely-earned primary, the new-task dialog's "Add task", the LAST action
// `modal-action-order` requires. The task page's and the account card's
// "Task" triggers only open the dialog and are secondary (the #3687
// precedent); the board cards' and the sheet's task commands (start,
// complete, reopen, cancel, assign to me) are secondary.
// 2026-12-14 — Inflect Business P06.3c CRM quote screens: 180 -> 184, four
// genuinely-earned primaries, each the LAST action of its dialog as
// `modal-action-order` requires: the quote form's "Create quote" / "Save
// revision", the decision dialog's confirm (return, decline, acceptance),
// the customer-link dialog's "Make link" (then "Done", the same button), and
// the presentation dialog's "Log presentation". The deal sheet's "Quote"
// trigger and the quote page's Revise, Present, Customer link, Return, Accept
// and Decline only open a dialog and are secondary (the #3687 precedent);
// Submit, Approve, Offer to finance and Revoke are secondary.
// 2026-12-14 — Inflect Business P06.3d CRM finance queue: 184 -> 186, two
// genuinely-earned primaries, each the LAST action of its dialog as
// `modal-action-order` requires: the hold dialog's "Hold quote" and the
// release dialog's "Release quote". The sheet's Hold and Release only open a
// dialog and are secondary (the #3687 precedent).
// 2026-12-14 — Inflect Business P06.3d CRM product catalogue and quote
// settings in the admin console: 186 -> 188, two genuinely-earned primaries:
// the product dialog's "Save" (the LAST action of its dialog) and the quote
// settings form's "Save". The catalogue's "Product" trigger only opens the
// dialog and is secondary, as CRM's other create triggers are.
// 2026-12-17 — Infleqt Audit 3d, the all-requests list's Request button:
// 188 -> 189, one genuinely-earned primary, the audit chooser's "Continue",
// the LAST action of its dialog as `modal-action-order` requires. The list's
// "Request" trigger only opens the dialog and is secondary (the #3687
// precedent).
// 2026-12-14 — Inflect Business P07.1b CRM finance handoff: 189 -> 192, three
// genuinely-earned primaries, each the LAST action of its dialog as
// `modal-action-order` requires: the hand-off dialog's "Create handoff" (then
// "Done", the same button), the attach dialog's "Attach invoice" and the review
// dialog's "Record decision". The queue's "Hand off" and "Handoffs" and the
// sheet's Attach and Decide only open a dialog or a sheet and are secondary
// (the #3687 precedent).
// 2026-12-14 — Inflect Business P07.2b CRM accounting connections and links:
// 192 -> 194, two genuinely-earned primaries, each the LAST action of its
// dialog: the add-connection dialog's "Add connection" and the link dialog's
// "Link record". The page triggers ("Connection", "Link"), the book's
// per-row Link and the sheet's check, rename and stop buttons only open a
// dialog or make one reversible change and are secondary or ghost.
// 2026-12-14 — Inflect Business P07.3c CRM finance issuing and invoice
// standing: 194 -> 198, four genuinely-earned primaries, each the LAST action
// of its dialog: the issue dialog's "Issue invoice" (then "Send again", the
// same button), the reconcile dialog's "Reconcile", the balance dialog's
// "Record check" / "Record correction" and the fact dialog's "Record fact" /
// "Retract fact". The sheet's Issue, Reconcile, Read balance, Record balance
// and Record fact, and the history rows' Correct and Retract, only open a
// dialog or read the book and are secondary or ghost.
// 2026-12-17 — Inflect Business P08.1b CRM mailbox and calendar connections:
// 198 -> 199, one genuinely-earned primary, the LAST action of its dialog: the
// add-connection dialog's "Connect". The page's "Connection" trigger and the
// sheet's pause, check, save-people, rename and revoke buttons only open a
// dialog or make one reversible change and are secondary or ghost.
// 2026-12-17 — Inflect Business P08.2b CRM inbox: 199 -> 202, three
// genuinely-earned primaries: the reply box's "Send reply" (the one action of the
// conversation's composer, which queues the reply for the outbox), the link
// dialog's "Link" and the record-outcome dialog's "Record", each the LAST
// action of its dialog. The sheet's take, leave, share, close, reopen, link,
// unlink, discard and record buttons only open a dialog or make one
// reversible, version-checked change and are secondary or ghost.
// 2026-12-18 — Inflect Business P08.3c CRM bookings: 202 -> 204, two
// genuinely-earned primaries, each the LAST action of its dialog: the booking
// schedule form's "Save" / "Add schedule" and the hold dialog's "Hold time"
// (which turns into its "Done" once the customer's link is shown, in the same
// button). The list's "Booking" and "Schedule" triggers, the slot buttons, the
// sheet's new-links, outcome and cancel buttons and the schedule's pause,
// resume and archive only open a dialog or a confirmation and are secondary or
// ghost; the outcome and new-links confirmations and the archive use the shared
// confirm dialog, and cancelling a booking ends in a destructive button.
// 2026-12-18 — Inflect Business P08.3d CRM booking link page: 204 -> 206,
// two genuinely-earned primaries, each the one act of a customer's link: the
// confirm link's "Confirm meeting" and the reschedule link's "Move meeting"
// (in its own file, under the slot list). The cancel link's one act is a
// destructive button, and the week, reload and slot buttons are ghost or
// secondary.
// 2026-12-18 — Inflect Business P09.1b CRM marketing audience pages: 206 ->
// 215, nine genuinely-earned primaries, each the LAST action of its dialog:
// "Create list", "Save changes" on a list, "Create segment" / "Save changes"
// on a segment (one button), "Add N people", the consented add's "Add them"
// (which turns into its "Done" once the counts are shown, in the same button),
// "Create campaign", the campaign sheet's "Save changes", "Stop address" and
// "Lift stop". The views' "List", "Campaign", "Address", "Segment" and "People"
// triggers, the members' "Take off", the segments' "Edit" and the list's
// "Edit" / "Archive" only open a dialog or a confirmation and are secondary or
// ghost; every archive uses the shared confirm dialog.
// 2026-12-18 — Inflect Business P09.2b CRM campaign page: 215 -> 219. The
// campaign sheet's "Save changes" is gone with the sheet (-1), and five
// primaries are earned (+5): the campaign header's ONE next step (Approve,
// Submit, Freeze audience, Start sending or Resume sending, whichever the
// server offers first; every other step is secondary), "Save message" in the
// message editor, "Save changes" in the rename dialog, the step dialog's
// confirmation (a cancellation renders it destructive, so it counts once
// here), and "Release hold". Edit, Archive, the test sends, the language
// switch and "Load more" are secondary or ghost.
// 2026-12-18 — Inflect Business P10.1b CRM order screens: 219 -> 222, three
// genuinely-earned primaries, each the LAST action of its form: "Open order"
// in the open-order dialog, "Record confirmation" in the confirm dialog and
// "Save" on the order policy page. The quote page's "Open sales order", the
// sheet's "Record confirmation", "Hand to finance" and "Cancel order"
// triggers are secondary, and cancelling ends in a destructive button.
// 2026-12-18 — Infleqt Audit 4Ul request restrictions: 222 -> 223. One
// primary is earned: "Save" in the restrictions dialog on the firm's request
// page, its one commit. "Change", which only opens it, and "Cancel" are ghost.
// 2026-12-19 — Inflect Business P10.2b CRM stock screens: 223 -> 225, two
// genuinely-earned primaries, each the LAST action of its dialog: "Add" in
// the add-a-stock-system dialog and "Link" in the link-a-product dialog. The
// order sheet's "Check stock" and "Read deliveries now", the stock page's
// "Connection", "Link a product", "Unlink", "Rename", "Stop using" and "Use
// again" are secondary, and unlinking ends in a destructive button.
// 2026-12-19 — Inflect Business P10.3b CRM fulfilment and delivery-note
// screens: 225 -> 227, two genuinely-earned primaries, each the LAST action
// of its dialog: "Issue delivery note" in the issue dialog and "Save" in the
// template definition dialog (adding a template or a version). The order
// sheet's "Issue delivery note" trigger, "Preview", the templates page's
// "Template", the sheet's "New version", "Rename" and "Archive" are
// secondary; renaming reuses the shared name dialog and archiving the shared
// confirm dialog.
// 2026-12-19 — Inflect Business P11.3a2 CRM rules page: 227 -> 228. One
// primary is earned: "Save" (or "Add rule") in the rule dialog, its one
// commit. The list's "Rule" trigger, "Preview", and the rule sheet's "Edit",
// "Turn on", "Pause" and "Archive" are secondary, and archiving ends in the
// shared confirm dialog's destructive button.
// 2026-12-19 — Inflect Business P11.3b2 CRM rule-template screens:
// 228 -> 231, three genuinely-earned primaries, each the LAST action of its
// surface: "Apply version" in the workspace's template sheet, the
// organization template list's "Template" create trigger (the page's one
// header action), and "Save" in the template dialog (a new template or a new
// version). "Roll back", "New version", "Retire" and "Restore" are secondary,
// and "Roll back" acts on the plan the sheet shows above it.
// 2026-12-19 — Inflect Business P11.3c2b agent builder (U25): 231 -> 232.
// One primary is earned: "Build agent" (or "Save version") in the behaviour
// dialog, its one commit. The page's template and "Describe the job"
// triggers, the agent sheet's "Switch on", "Switch off", "Write a new
// version", "Approve", "Reject" and "Test run", and the risk section's
// answers are secondary; rejecting ends in the dialog's destructive button.
// 2026-12-20 — agent code execution Step 5, the run page: 232 -> 233. One
// primary is earned: "Ask for approval" in the attach-as-evidence dialog, its
// one commit (the dialog's last action, as modal-action-order requires). The
// code step's "Attach as evidence" trigger and the file links are secondary,
// and the dialog's cancel is ghost.
// 2026-12-21 — Infleqt Audit 4Up, find and replace: 233 -> 234. One primary
// is earned: the find and replace dialog's one action, which reads Preview,
// then Replace, then Done (one button, so one count). The audit pane's "Find
// and replace" trigger is ghost, as "Copy from a prior audit" is, and the
// dialog's cancel is ghost.
// 2026-12-19 — Inflect Business P12.3a organization modules page: 234 -> 235.
// One primary is earned: "Start trial" in the trial dialog, its one commit.
// The plan row's "Start trial" trigger is secondary, and switching a module
// off ends in the shared confirm dialog's confirm button.
// 2026-12-19 — Inflect Business P12.3a2 organization module seats: 235 -> 236.
// One primary is earned: "Give seat" in the seat dialog, its one commit. The
// module's "Seat" trigger and each seat's "Release" are secondary or ghost,
// and releasing ends in the shared confirm dialog's confirm button.
// 2026-12-19 — Inflect Business P12.3b new workspace review: 236 -> 237. One
// primary is earned: "Open workspace" on the review shown after a workspace
// is created by module, its one way on. The form it replaces on screen keeps
// its own "Create workspace"; the two are never shown together.
// 2026-12-22 — passkeys, the sign-in challenge: 237 -> 238. "Use a passkey" is
// primary only for somebody with no authenticator app, for whom the code form
// and its "Continue" are not drawn; beside the code form it is secondary. The
// census counts both branches, and one primary is ever on screen. The MFA
// page's passkey buttons are secondary and ghost.
// 2026-12-22 — Agent Pay 2.4, the agent's signing key directory: 238 -> 237.
// One primary is added: "Save directory" in the record/change dialog, its one
// commit (the dialog's last action, as modal-action-order requires). The
// section's "Record directory", "Change" and "Check now" are secondary, "Remove"
// is destructive behind the undo toast, and the dialog's cancel is ghost. Two
// are paid back: the bow-tie panel's Diagram / List switch was a pair of buttons
// whose selected side was primary, and is now the shared <ToggleGroup>.
// 2026-12-24 — agent memory, starting facts (D-MEM-12): 237 -> 239. Two
// primaries are earned: "Starting facts", the Memory page's one header action,
// and the dialog's one action, which reads Preview, then Add (one button, so one
// count). The agent sheet's "Starting facts" is secondary, and the dialog's
// "Back" and "Cancel" are ghost.
// 2026-12-22 — Inflect Business P15.3b ERP ledger screens: 239 -> 243. Four
// primaries are earned, one per commit: "Journal" on the journal list (the
// list's one create), "Save draft" in the journal entry, "Post" in the post
// confirmation (the step dialog's discard arm is destructive, not primary)
// and "Draft the reversal" in the reversal dialog. The journal page's header
// steps (Post, Discard, Reverse) are secondary; each opens its dialog.
//
// 2026-12-22 (243 -> 244): ERP's correction approval (P16.H). "Turn on" is the
// page's one act; the confirmation it opens is the shared dialog's own button.
//
// 2026-12-22 — Inflect Business P25.3d2 ERP sales order screens: 244 -> 247.
// Three surfaces, one primary each: "Sales order" on the list's header,
// "Outlet" on the outlets page's, and the confirm button of `ActDialog`, the
// one frame all eight of an order's dialogs and the outlet form share.
//
// 2026-12-22 — Inflect Business P25.2c ERP stock and warehouse screens: 247 ->
// 251. Four primaries are earned: the confirm of the one dialog shell every
// stock act uses, "Correction" and "Warehouse" (the header create of two
// views, never on screen together), and the clerk's one submit on the
// warehouse page. Every trigger in a sheet, and that page's start over, are
// secondary or ghost.
//
// 2026-12-22 — Inflect Business P25.3d1 purchasing screens: 251 -> 267.
// Sixteen primaries are earned, one per surface. Five are a list's one create
// or ask: "Order", "Bill", "Rule", "Terms" and "Check stock". Eleven are a
// dialog's one commit: save an order, submit it, approve it, move goods (one
// dialog for a receipt and a return), give a reason (one shared dialog for
// sending back, cancelling, closing, accepting, disputing and dismissing), ask
// for suggestions, order from one, save a rule, save terms, compare a bill and
// save the tolerances. Every act in a sheet's row is secondary; each opens its
// dialog.
//
// 2026-12-22 — Inflect Business P25.3e: 267 -> 266. The sales order dialogs
// use the ERP stock screens' dialog shell, so their own shell and its primary
// are gone; closing an order and the confirmation rule add none.
//
// 2026-12-22 — Inflect Business P25.3f, a bill and its supplier's open order:
// 266 -> 268. Two primaries are earned, each a dialog's one commit: say that a
// bill is not for goods on an order, and confirm somebody else's statement.
// The waiting list's own acts are secondary; each opens its dialog.
//
// 2026-12-22 — Inflect Business P22 employment records: 268 -> 278. Ten are
// earned. The commits: the shared employment dialog's submit (HrDialog, which
// every contract, statutory and register act uses), and the record-absence,
// record-shift, plan-shifts, reopen-month and request-leave dialogs, one each.
// The one act of a page: "Employment" on the register, "Leave" on the team
// page, "Record start" on an employment ready to start, and "Approve month" on
// a month with nothing in its way. The attendance tabs' "Work shift" and "Absence"
// triggers, every row act and every step are secondary or ghost.
// 2026-12-22 (254 -> 257): Inflect Business P17 VAT and VIES screens. Three
// primaries are earned: the confirm button of the one frame every tax dialog
// shares, "Record" on the documents view and "Return" on the returns view.
// Every step on a return's page is secondary and opens its dialog.
//
// 2026-12-22 — Inflect Business P18 asset, close and statement screens:
// 257 -> 270. Thirteen primaries are earned, never two on one view: the
// confirm button of the one dialog frame each of the three areas has; the
// create of each list ("Asset", "Class" and "Depreciation" in the register,
// "Close" and "Reopening" on the close page, "Statements", "Profile" and
// "Prior year" on the statements page); "Entry" on a close's entries; and the
// one next step of a statement set's page. Approve and reject are secondary
// and open their dialog.
//
// 2026-12-25 (270 -> 271): CRM's lost invoice recovery (P13 follow-up). One
// primary is earned: "Record invoice" in the recovery dialog, its one commit
// and last action. The notice's trigger that opens it is secondary, and the
// dialog's cancel is ghost.
//
// 2026-12-22 — Inflect Business P23 payroll: 271 -> 273. Two are earned: "Pay
// run" on the list of pay runs, its one create, and the one next step of a pay
// run (hand over, then approve, then enter in the ledger; never two at once).
// Every dialog commits through the shared employment dialog counted above, and
// the setup panels' and the person page's triggers are secondary.
//
// 2026-12-22 — Inflect Business P20.3c ERP bank overview and account:
// 273 -> 280. Seven primaries are earned: "Bank account" on the overview, the
// page's one create; "Statement" and "Bank feed", each the one create of its
// own tab; and the commit of each of the four dialogs (connect an account,
// check then import a file, save a reading profile, connect a feed).
// 2026-12-22 — Inflect Business P20.3d ERP bank transactions and matches:
// 280 -> 283. Three primaries are earned: "Propose match" on the first
// suggestion a person can act on (every later one is secondary), "Propose
// match" in the match-by-hand dialog, and the step dialog's confirm, its one
// commit. The match sheet's "Approve", "Reject", "Unmatch" and the two
// unmatch decisions are secondary; each opens its dialog.
// 2026-12-22 (283 -> 286): Inflect Business P19 SAF-T page. Three primaries are
// earned, one per view and never two together: the confirm button of the one
// dialog frame its forms share, entering or changing the company's details,
// and applying the suggested codes. Everything else on the page is secondary.
// 2026-12-22 (286 -> 288): Inflect Business P19 corporate tax page. Two primaries
// are earned and never on one surface: the header's one next step of the year,
// and the confirm button of the one dialog frame its forms share.
// 2026-12-22 (288 -> 291): Inflect Business P19 filings page and packet page. Three
// primaries are earned and never on one surface: stating whether a filing is
// owed (the Decisions view), the one next step of a period's packet panel, and
// the one next step in the packet page's header. Every other step is secondary.
//
// 2026-12-25 (291 -> 315): P25's twenty-four primaries, listed above, joined with
// P17 to P20, P23 and CRM's lost invoice recovery.
//
// 2026-12-22 — Inflect Business P21.4 ERP payments and cash: 315 -> 334.
// Nineteen primaries are earned. Seven are the one create of their page:
// "Payment batch", "Amount", "Payee" and "Limit" under Payments, and "Cash box",
// "Voucher" and "Count" under Cash. Twelve are the one commit of a dialog: a
// batch, an amount, a payee, a limit, a cash box, a voucher and a count; the
// step dialog of a batch (red when the step cancels it), the one a payee, an
// amount and a limit share, and a cash box's; a voucher's decision and a
// count's review. Every step a sheet offers is secondary and opens its dialog;
// a batch page's next step is the shared ActionCluster's, not counted here.
// 2026-12-23 — Inflect Business P24 payroll and benefit filings: 334 -> 340.
// Six are earned, never two on one view: the one create of each list
// ("Declaration", "Document" and "Authority"), putting an authority in force
// (the affirmative end of its sheet), the one next step in a
// declaration's header, and preparing the certificate a document asks for.
// Every dialog commits through the shared employment dialog counted above.
// 2026-12-27 — Infleqt Audit 6b client data: 316 -> 317. One primary is earned:
// "Check and import", the import form's one submit. The list's "Import data"
// and a refused import's "Change and try again" are links, each the one act of
// its page; everything else is secondary or ghost.
// 2026-12-28 — Infleqt Audit 7a inventory register: 341 -> 342. One primary is
// earned: "Save" in the window that records the balance in the accounts, its one
// commit. The page's own button that opens it is secondary, and so is every
// other act of the page.
// 2026-12-28 — My assistant: 342 -> 343. One primary is earned: "Save
// instructions", the page's one commit. Removing them is secondary.
// 2026-12-28 — Infleqt Audit 7b test counts: 343 -> 346. Three are earned, never
// two on one view: "Draw the sample", the one submit of the form that begins a
// count; "Save" on the one card a number is being typed into (secondary while
// nothing is); and "Set aside" in the window that commits it. "Count", the act of
// the count's own page, is a link; everything else is secondary or ghost.
// 2026-12-28 — My assistant, Memory: 346 -> 348. Two earned, each the one commit
// of its dialog: "Save memory", and "Check" then "Save" of a list. The page's own
// buttons that open them are secondary.
// 2026-12-29 — a passkey on the phone, by QR code: 348 -> 349. One is earned:
// "Add the passkey" or "Use the passkey", the only button of the page the phone
// opens. The button that shows the code and the number's "Confirm" are secondary.
// 2026-12-29 — Infleqt Audit 7b-2 results of a count: 349 -> 352. Three are earned,
// never two on one view: "Save the decision" on the line that is open; and, once
// nothing is left to count, "Save the conclusion" or, for the person who may review
// it, "Review". While lines wait, both are secondary to "Count".
// 2026-12-30 — Infleqt Audit 7c valuation: 352 -> 357. Five on three pages, never two on
// one view, and each the same act as on a test count: "Compare" on the form; "Save the
// decision" on the item that is open; "Save the conclusion" or, for the person who may
// review it, "Review"; and the last button of the window that sets a valuation aside,
// which `modal-action-order` asks for. "Valuation" and "Set aside" on the pages are
// secondary or links.
// 2026-12-30 — Infleqt Audit 7d ageing: 357 -> 362. The same five as the valuation's,
// for the same acts: "Make the ageing" on the form, "Save the decision" on the open
// item, "Save the conclusion" or "Review", and the last button of the set-aside window.
// 2026-12-30 — Infleqt Audit 7e count on another day: 362 -> 367. The same five again:
// "Compare" on the form, "Save the decision" on the open line, "Save the conclusion" or
// "Review", and the last button of the set-aside window.
// 2026-12-31 — Infleqt Audit 7e cut-off test: 367 -> 372. The same five once more:
// "Make the test" on the form, "Save" on the document that is open, "Save the
// conclusion" or "Review", and the last button of the set-aside window. "Add a
// document" and "Look for it" are secondary.
// 2026-12-31 — Infleqt Audit 7f follow-ups: 372 -> 373. The one window that raises a
// finding or asks the client from inventory exceptions has its own Save, the one primary act
// in it; the tables that open it add none.
// 2026-12-31 — CRM, an invoice ERP also issued: 373 -> 374. The last button of the
// window where finance says which invoice stands, which `modal-action-order` asks
// for. The button that opens it is secondary.
// 2026-12-31 — Inflect Business P26, stock value and stock check: 374 -> 380.
// Six primaries are earned, one per surface. Stock value: the changes list's
// one create, the one commit of the page's shared form dialog, and the
// approval in the sheet of a change and in the sheet of a policy. Stock check:
// "Export", the one create of the exports view, and the commit of the one
// dialog shell its acts use. "Value stock" and the setup's adds are secondary.
// 2026-12-31 — ERP's Bulgarian VAT month: 380 -> 386. The create button of the
// invoices, of the supplier bills, and of the customers and suppliers (one file for
// both), the open invoice's one next step, "Approve bill" under the review form, and
// the button of the books' set-up step a person is at. Every other step, dialog
// opener and PDF is secondary.
// 2026-12-31 — paying for modules by card (8.7b): 386 -> 387. One is earned: "Go to
// payment", the one commit of the dialog that chooses the seats. "Buy by card" and
// "Manage payment" on the page are secondary.
//
// 2026-12-31 — Inflect Business P27, the move to ERP: 387 -> 394. Seven header
// primaries are earned, one per surface: plan a move, record what a restore
// lost, the one next step of a move, bring a set of records, open a trial
// month, take its certificate, and record an exercise. Dialog commits go
// through the shared `ActModal`.
// 2027-01-01 — Infleqt Audit 8a, margin per product and period: 394 -> 396. Two are
// earned: "Work it out", the one commit of the form that makes a margin, and the
// set-aside dialog's commit, which `modal-action-order` asks for. The list's header
// button is secondary.
// 2027-01-01 — Infleqt Audit 8b, the exceptions of a margin: 396 -> 399. Three are
// earned, as an ageing's are: the save of the one decision form beside the list, and
// the conclusion's two acts, review and conclude, shown one at a time.
// 2027-01-01 — Inflect Business P31, receivables: 399 -> 400. One is earned:
// "Review reminders", the page's one header act. Its dialogs commit through the
// shared `ActModal`, and every other button of the page is secondary.
// 2027-01-01 — Inflect Business P31, mandates: 400 -> 401. One is earned: "Mandate"
// with its plus, the header act of the page that records who may file.
// 2027-01-02 — the joiner's department map (F2): 401 -> 402. One is earned: the save
// of the rule dialog. The section's Add button is secondary.
// 2027-01-01 — the company papers list (Inflect Business P38): 402 -> 404. The
// commit of each of its two dialogs: setting up the list, and recording that a
// paper does not apply. Every opener on the page is secondary or a link.
const MAX_PRIMARY_COUNT = 404;

const SCANNED_FILES = walk(path.join(ROOT, SCAN_DIR));

const tally: Tally = (() => {
    const acc: Tally = {
        primary: 0,
        secondary: 0,
        unreadable: [],
        unparsable: [],
    };
    for (const file of SCANNED_FILES) {
        tallyFile(
            path.relative(ROOT, file),
            fs.readFileSync(file, "utf8"),
            acc,
        );
    }
    return acc;
})();

describe("primary:secondary ratio direction", () => {
    it("secondary count >= primary count (premium-product baseline)", () => {
        const ratio = tally.secondary / Math.max(tally.primary, 1);
        if (ratio < MIN_SECONDARY_TO_PRIMARY_RATIO) {
            throw new Error(
                `Secondary:primary ratio is ${ratio.toFixed(2)} (secondary=${tally.secondary}, primary=${tally.primary}), below the enforced floor of ${MIN_SECONDARY_TO_PRIMARY_RATIO}. NOTE this fires on a fall in SECONDARIES as well as a rise in primaries — deleting or demoting secondary buttons worsens the ratio while leaving the primary count untouched, which the count ceiling cannot see. To pass: add back the secondary emphasis you removed, or demote a primary somewhere to secondary. The long-term target in this file's docstring is 3:1-4:1, which is well above the current floor.`,
            );
        }
        expect(ratio).toBeGreaterThanOrEqual(MIN_SECONDARY_TO_PRIMARY_RATIO);
    });

    it("absolute primary count is at or below the ceiling", () => {
        if (tally.primary > MAX_PRIMARY_COUNT) {
            throw new Error(
                `Total primary count is ${tally.primary} — ceiling is ${MAX_PRIMARY_COUNT}. Demote a primary to secondary, or — if the new primary is genuinely earned — drop the per-file budget elsewhere to compensate. Remember a <Button> with NO variant prop is a PRIMARY (button.tsx defaults to it) and a ternary counts every branch it can render.`,
            );
        }
        expect(tally.primary).toBeLessThanOrEqual(MAX_PRIMARY_COUNT);
    });

    // The counts above are only trustworthy while every variant in the
    // tree is statically readable. This assertion is what stops the
    // ratchet from being evaded by expression: `variant={v}` sourced
    // from a prop or a lookup table renders a primary the ceiling can
    // never attribute. Such a site is already counted as primary above
    // (loudest assumption), so this failing does not silently lower the
    // total — it names the site so the variant can be spelled out.
    it("every <Button> variant is statically readable", () => {
        if (tally.unreadable.length > 0) {
            throw new Error(
                `${tally.unreadable.length} <Button> site(s) have a variant this ratchet cannot resolve. Spell the variant as a string literal, or as a simple \`cond ? 'a' : 'b'\` ternary of two literals:\n  ${tally.unreadable.join("\n  ")}`,
            );
        }
        expect(tally.unreadable).toEqual([]);
        // Positive companion: the scan really did read variants, rather
        // than finding nothing and calling it clean.
        expect(tally.primary + tally.secondary).toBeGreaterThan(100);
    });

    // The parser is what makes "a `<Button>` in a comment is not a
    // button" true by construction rather than by regex. That only holds
    // for files it actually parsed: a file it choked on contributes a
    // partial tree, and Buttons that fall out of a partial tree LOWER the
    // measured total, which is the wrong direction for a ceiling. So a
    // parse diagnostic is a guard failure, not a warning.
    it("every scanned file parses as TSX, so nothing fell out of the scan", () => {
        if (tally.unparsable.length > 0) {
            throw new Error(
                `${tally.unparsable.length} scanned file(s) did not parse as TSX. A file the parser cannot read contributes a partial tree, so its <Button> sites go missing from the count — fix the syntax, or if this is valid modern syntax the pinned TypeScript cannot read, upgrade it:\n  ${tally.unparsable.join("\n  ")}`,
            );
        }
        expect(tally.unparsable).toEqual([]);
        // Positive companions, from the same scan: the walk really did
        // reach the tree and parse Buttons out of it, rather than finding
        // nothing and calling it clean. `src/app` holds 363 `.tsx` files
        // and 435 counted Button sites at #2379; these floors are slack
        // enough to survive normal churn and tight enough that an empty
        // or mis-rooted scan cannot pass.
        expect(SCANNED_FILES.length).toBeGreaterThan(300);
        expect(tally.primary + tally.secondary).toBeGreaterThan(100);
    });
});

/**
 * Regression lock for #2379.
 *
 * The defect was not a wrong number, it was a counter that could not see
 * two extremely common shapes — and nothing in the suite would have gone
 * red if someone had simplified it back to a single regex. These cases
 * run the real counter over synthetic source, so that simplification now
 * fails here instead of silently reopening the blind spot.
 *
 * The last three cases lock the OTHER direction — over-counting. The
 * first cut of this counter matched `<Button>` inside comments and
 * strings, which is why one phantom secondary shipped into the measured
 * total for a day. There was no fixture for it; now there is.
 */
describe("the counter sees the shapes #2379 was blind to", () => {
    function count(source: string): Tally {
        const acc: Tally = {
            primary: 0,
            secondary: 0,
            unreadable: [],
            unparsable: [],
        };
        tallyFile("fixture.tsx", source, acc);
        return acc;
    }

    it("counts a <Button> with no variant prop as primary", () => {
        const t = count(`<Button onClick={save}>Save</Button>`);
        expect(t.primary).toBe(1);
        // Positive companion from the same render: it is counted as
        // primary and NOT also as secondary.
        expect(t.secondary).toBe(0);
        expect(t.unreadable).toEqual([]);
    });

    it("counts both branches of a two-literal ternary variant", () => {
        const t = count(
            `<Button variant={on ? 'primary' : 'secondary'}>Toggle</Button>`,
        );
        expect(t.primary).toBe(1);
        expect(t.secondary).toBe(1);
        expect(t.unreadable).toEqual([]);
    });

    it("sees a primary in EITHER ternary branch, whatever the order", () => {
        expect(count(`<Button variant={x ? 'secondary' : 'primary'}/>`).primary)
            .toBe(1);
        expect(count(`<Button variant={x ? 'primary' : 'secondary'}/>`).primary)
            .toBe(1);
        // Positive companion: a ternary with no primary branch is not
        // counted as one.
        const ghost = count(`<Button variant={x ? 'ghost' : 'secondary'}/>`);
        expect(ghost.primary).toBe(0);
        expect(ghost.secondary).toBe(1);
    });

    it("is not fooled by a `>` inside an earlier prop expression", () => {
        // The old `[^>]*?` regex stopped at the `>` of the arrow and
        // never reached `variant`, scoring this Button as 0 primary.
        const t = count(
            `<Button onClick={() => save()} variant="primary">Go</Button>`,
        );
        expect(t.primary).toBe(1);
        expect(t.secondary).toBe(0);
    });

    it("does not read a variant out of a comment between props", () => {
        const t = count(
            [
                `<Button`,
                `    variant="secondary"`,
                "    // was `primary` until R8 demoted it",
                `    onClick={save}`,
                `>Save</Button>`,
            ].join("\n"),
        );
        expect(t.secondary).toBe(1);
        expect(t.primary).toBe(0);
    });

    it("does not cross the open tag into a nested element", () => {
        // Guards the regression the `[\s\S]*?` widening caused: the
        // outer Button must not inherit the inner one's variant.
        const t = count(
            `<Button variant="secondary"><Button variant="primary"/></Button>`,
        );
        expect(t.primary).toBe(1);
        expect(t.secondary).toBe(1);
    });

    it("reports a non-literal variant instead of passing it silently", () => {
        const t = count(`<Button variant={tone}>Go</Button>`);
        expect(t.unreadable).toHaveLength(1);
        expect(t.unreadable[0]).toContain("fixture.tsx:1");
        // Counted in the LOUD direction, so an unreadable variant can
        // never buy headroom under the ceiling.
        expect(t.primary).toBe(1);
    });

    it("matches <Button> without matching <ButtonGroup> or </Button>", () => {
        const t = count(
            `<ButtonGroup variant="primary"><Button variant="secondary"/></ButtonGroup>`,
        );
        expect(t.primary).toBe(0);
        expect(t.secondary).toBe(1);
    });

    it("a <Button> in a comment or a string is not a site", () => {
        // The bug this locks: the first cut of the #2379 counter scanned
        // for `<Button\b` in raw file text, so prose ABOUT a Button
        // counted as one. `src/app/login/page.tsx:210` really does
        // document its OAuth buttons in a JSX comment that quotes
        // `<Button variant="secondary">`, and that comment really did add
        // a phantom secondary to the measured total.

        // (a) prose only — no button is rendered anywhere here.
        const prose = count(
            [
                `/** Polish PR-4: use <Button variant="primary"> here. */`,
                `export function Note() {`,
                `    return (`,
                `        <div>`,
                "            {/* was a <Button variant={tone}> before R8 */}",
                `            <span>no buttons on this surface</span>`,
                `        </div>`,
                `    );`,
                `}`,
            ].join("\n"),
        );
        expect(prose.primary).toBe(0);
        expect(prose.secondary).toBe(0);
        // ...and the docblock's dynamic-looking `variant={tone}` must not
        // red the readability assertion either. A guard that fires on the
        // explanation teaches the next author to delete the explanation.
        expect(prose.unreadable).toEqual([]);
        expect(prose.unparsable).toEqual([]);

        // (b) a comment DIRECTLY above a real button: one site, not two.
        const commented = count(
            [
                `export function Row() {`,
                `    return (`,
                `        <div>`,
                "            {/* TODO: replace <Button with the new primitive */}",
                `            <Button variant="secondary">Save</Button>`,
                `        </div>`,
                `    );`,
                `}`,
            ].join("\n"),
        );
        expect(commented.secondary).toBe(1);
        expect(commented.primary).toBe(0);

        // (c) a string literal that happens to contain a tag.
        const stringy = count(
            `const snippet = '<Button variant="primary">Go</Button>';`,
        );
        expect(stringy.primary).toBe(0);
        expect(stringy.secondary).toBe(0);
    });

    it("does not assume a variant behind a spread prop", () => {
        // `{...props}` may carry `variant`. Reading that as "absent" —
        // and so as the primary default — would be a silent guess, and a
        // spread written AFTER a literal variant overrides it at runtime.
        const bare = count(`<Button {...props} />`);
        expect(bare.unreadable).toHaveLength(1);
        expect(bare.unreadable[0]).toContain("fixture.tsx:1");
        // Loud direction: still counted primary, so it buys no headroom.
        expect(bare.primary).toBe(1);

        const shadowed = count(`<Button variant="secondary" {...props} />`);
        expect(shadowed.unreadable).toHaveLength(1);
        expect(shadowed.primary).toBe(1);
        expect(shadowed.secondary).toBe(0);

        // A literal AFTER the spread wins, and is readable.
        const explicit = count(`<Button {...props} variant="secondary" />`);
        expect(explicit.unreadable).toEqual([]);
        expect(explicit.secondary).toBe(1);
        expect(explicit.primary).toBe(0);
    });

    it("reports source it cannot parse instead of quietly losing buttons", () => {
        // A file the parser chokes on yields a partial tree, and missing
        // buttons LOWER the count — free ceiling headroom. So an
        // unreadable file is named, and what could still be read from it
        // is counted in the loud direction.
        const broken = count(`<Button variant="primary"`);
        expect(broken.unparsable).toHaveLength(1);
        expect(broken.unparsable[0]).toContain("fixture.tsx:1");
        expect(broken.primary).toBe(1);

        // Positive companion: well-formed source of the same shape is
        // NOT reported, so this assertion is about syntax and not about
        // every fixture in the file.
        expect(count(`<Button variant="primary"/>`).unparsable).toEqual([]);
    });
});
