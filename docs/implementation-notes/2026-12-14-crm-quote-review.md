# 2026-12-14 — CRM quotes hardening review (Inflect Business P06.H)

**Commit:** see the pull request that adds this note.

## Design

P06.H asks for an independent check of P06.1 to P06.3 (quotes and their
pricing, the approval decisions, the stored offer documents and customer
links, the finance queue, and their screens) and an attempt to disprove its
release gate: two units at €2,000 net with a synthetic 20% tax are €4,800
gross on screen, in the PDF and in the handoff; only the current accepted
revision is eligible; no invoice or message is issued.

`tests/integration/crm-quote-review.test.ts` runs it through the real
usecases, routes, storage provider and job admission, on three workspaces:
ALONE (an explicit organization granted CRM only, so GRC, Audit and ERP are
off), SWITCHED (the same organization, a workspace that opts out and back in)
and LEGACY (an organization never granted CRM). The presentation brake is held
through its leaf module and the PDF renderer is wrapped to count its calls, so
the recovery and the frozen-offer checks need no edit to the code under test.

| Check | Where | What holds |
| --- | --- | --- |
| The challenge | ALONE | revision 2 (15% off) approved by a manager and presented, a tab holding it; revision 3 written and presented; both accepted at once: revision 2 refused 409 `CRM_QUOTE_NOT_CURRENT` naming revision 3, revision 3 accepted, and the stale tab refused again afterwards; one ACCEPT decision, naming revision 3's digest |
| The release gate | ALONE | the screen reads 4,000.00 / 800.00 / 4,800.00 with integrity VERIFIED; the stored Bulgarian and English offers print those amounts; offering revisions 2 and 3 to finance excludes 2 (`NOT_ACCEPTED`) and creates 3; the intent's digest and acceptance are revision 3's, both PDFs reconcile `MATCH` by SHA-256, and the handoff reads `RECONCILED`; no notification, email or outbox row |
| Two tabs, one current revision | ALONE, three rounds | one acceptance wins; the other is 409 `CRM_QUOTE_STATE`; one ACCEPT decision |
| A discount at the limit, then one cent | ALONE | €1,800 against €2,000 is exactly the 10% limit and needs no approval; €1,799.99 is a new digest, a draft, the approved revision superseded; presenting the old revision, the new one as a draft, or the new one under the old digest are each refused by name; its submission waits for a manager (`DISCOUNT_ABOVE_LIMIT`, 1,001 bp); a seller cannot approve it; a stated 10% needs no approval and 10.01% does |
| Rounding | ALONE, tax-exclusive and tax-inclusive | 1.5 × €333.33 at 20% and 3 × €19.99 at 9%: the stored totals and per-rate breakdown equal an independent pricing, the line sums and the expected cents (exclusive 559.97 / 105.40 / 665.37; inclusive 471.69 / 88.28 / 559.97); the PDF prints them and the fractional quantity; the intent carries them |
| An offer that expires during review | ALONE | a presented revision, accepted after its last valid day, is refused 409 `CRM_QUOTE_EXPIRED`, stamped EXPIRED, never accepted and excluded from finance; a new revision can be written |
| A stored offer is frozen | ALONE | after the product is renamed and repriced, the buyer renamed, the seller's address moved and the template replaced, both stored PDFs and a customer link serve the same bytes, the renderer is never asked again, the old text holds none of the new values, and the handoff still reconciles; a new draft uses the new template |
| Access after revocation | ALONE | a link reads AS its creator at every open: demoted to auditor, the link is a 404 and the creator's own read and link creation are 403; restored, the link opens again; revoked by a manager, it stays a 404 and a second revoke answers REVOKED; the offer stays readable to the team |
| Stale permissions | ALONE | an approver demoted to editor is refused the approval and the finance queue at the next request; the revision stays pending |
| Recovery, rehearsed | ALONE, brake off | presenting, accepting, logging a presentation and making a link are refused `CRM_QUOTE_PRESENTATION_PAUSED`, and the panel offers none of them; the signed-off offer reads through the page and an existing link; a faulty draft is superseded and its correction approved; an accepted error is offered to finance and held `PRICE_ERROR`, in the queue's HELD view; with the brake on, presenting and accepting work again; nothing is sent |
| The real routes | ALONE, a workspace key | a quote from draft to SUBMIT, PRESENT, ACCEPT, the document (`application/pdf`, offer, digest header) and the finance offer; the finance list and an approval with the key are 403 (a person's); a GRC route is a 404 |
| Missing grant | LEGACY | sixteen quote, finance, product, settings and admin routes are 404 with a key; eleven quote usecases refuse a real and a forged context; the public link route is a 404; nothing written |
| Switched off | SWITCHED | after the opt-out, a context built before it is refused for the quote, the document, the intent and a decision; the link, the public route and the document route are 404; a CRM job is not admitted (`MODULE_NOT_HELD`); after opting back in, everything reads unchanged and the handoff reconciles |

## Findings

No defect. The review needed no change to the code under test.

Checked and not a defect: the quote row's lock serialises every decision, so
the tab race cannot accept a superseded revision; supersession and acceptance
share that lock, so a repricing and an acceptance never both win; a stored
offer is read back and checked against its file record, never re-rendered;
the customer link resolves its creator's membership at every open; no quote
usecase enqueues a job, writes a module event or a notification, so switching
CRM off leaves nothing to run later; CRM search returns no quotes, and no
quote export exists (the only CRM export is the import rejects file, checked
in P03.H).

## Files

| File | Role |
| --- | --- |
| `tests/integration/crm-quote-review.test.ts` | The review suite above |

## Decisions

- **Mutation-checked.** Letting a discount equal to the limit require
  approval (`>=` for `>` in `quote-approval.ts`) fails the discount case;
  dropping the current-revision check in `quote-decisions.ts` fails the
  challenge (the superseded tab is then refused for its state, not as not
  current, and the case asserts the reason).
- **The suite reads PDFs as text.** `pdf-parse` (already a dependency)
  folds whitespace and non-breaking spaces, and amounts are compared through
  the document's own formatter, so a locale's grouping cannot make the check
  pass or fail by accident.
- **Expiry is forced in the database.** The test moves `validUntil` into the
  past with replication-role triggers off and recomputes the digest, the only
  way to reach a live revision past its last valid day without waiting.
- **Scope.** The P06 range adds no package, no application, no video file and
  no organization grant writer; its ownership-map rows are CRM's own admin
  section and the public link route; the module-boundary lint and the module
  guardrails pass.
- **Residual risks, for the owner.** The rounding rule
  (`HALF_UP_PER_LINE/1`) is not finance-reviewed (U05). A customer
  acceptance dated inside validity but recorded after the last valid day is
  refused as expired: the seller must write a new revision. The last valid day
  ends at midnight UTC, not in the workspace's zone. A customer link reopens
  when its creator's reach is restored, because it follows the creator.
- **Verdict BLOCKED on production proof only.** Every local check passes.
  CRM is not switched on for any production workspace, so the proof by
  direct URL and API key there waits for the rollout, which stays off.
