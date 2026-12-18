# 2026-12-18 — CRM campaign preparation (Inflect Business P09.2a)

**Commit:** see the pull request for P09.2a.

## Design

```
marketer (crm.campaigns_manage, a person)
  ├─ revisions ─► CrmCampaignRevision n: subject + body in bg and en
  │      (encrypted), the merge and link fields checked, an optional
  │      published form + the page it is on, an optional review page;
  │      contentHash over all of it; written once; a revision while the
  │      campaign is READY / PENDING_APPROVAL / APPROVED withdraws its
  │      approval and moves it back to READY (decision REVISE)
  ├─ preview ─► the revision rendered for a fixed sample person, per language
  ├─ freeze ─► decideAudienceInTx once more, every candidate written as a
  │      CrmCampaignRecipient with its decision; counts and an audience hash
  │      on the campaign; DRAFT → READY (decision FREEZE)
  ├─ test-sends ─► the revision rendered for the marketer, submitted to the
  │      simulated sink (CrmMarketingSinkMessage), recorded as a
  │      CrmCampaignTestSend; one per language before SUBMIT
  └─ decisions: SUBMIT (READY → PENDING_APPROVAL), WITHDRAW, ARCHIVE
approver (crm.campaigns_approve, a person, OWNER/ADMIN by default)
  └─ decisions: APPROVE (binds revision hash + audience hash), RETURN (code),
     CANCEL (code)
```

A campaign's status moves only by a `CrmCampaignDecision` naming the move,
the revision and its content hash, and the frozen audience's hash. Nothing in
P09.2a sends a message to anybody but the marketer's own test send, and that
goes to a sink inside Inflect. Dispatch, its recheck of consent and
suppressions at send time, pausing and the restore hold are P09.2a2.

## Files

| File | Role |
|---|---|
| `prisma/schema/crm-marketing.prisma`, `enums.prisma` | Revisions, decisions, test sends, recipients, sink messages; campaign columns for the message, audience and approval |
| `prisma/migrations/20261218170000_crm_campaign_kinds/` | The new enum values, in their own migration |
| `prisma/migrations/20261218170100_crm_campaigns/` | Tables, CHECKs, RLS, the guards described below, no UPDATE or DELETE for `app_user` on what is written once |
| `src/lib/crm/campaign-template.ts` | Merge and link fields, checking, rendering, the preview sample |
| `src/lib/crm/campaign-lifecycle.ts` | Statuses, steps, who may take each, what blocks a submission |
| `src/app-layer/usecases/crm/campaign-revisions.ts` | Revise, preview, test send |
| `src/app-layer/usecases/crm/campaign-decisions.ts` | Freeze, decide, the detail read, the frozen recipient list |
| `src/app-layer/usecases/crm/marketing-sink.ts` | The simulated sink, keyed by delivery key |
| `src/app-layer/usecases/crm/policy.ts` | `assertCrmCampaignReader`, `assertMayApproveCampaign`, `assertMayCancelCampaign` |
| `src/app/api/t/[tenantSlug]/crm/marketing/campaigns/[campaignId]/{detail,revisions,preview,test-sends,freeze,decisions,recipients}` | Seven routes, each a literal `requirePermission` |
| `src/lib/permissions.ts` | `crm.campaigns_approve` (OWNER, ADMIN; no API-key scope) |

## Decisions

- **Approval is another person's.** The approver is never the author of the
  current revision, the person who froze the audience or the person who
  submitted it, asked by the usecase (403 `CRM_CAMPAIGN_SELF_APPROVAL`, an
  `AUTHZ_DENIED` row) and again by the decision trigger. CRM.md's marketer
  "cannot approve own bulk send"; an OWNER who wrote the message is no
  exception. An approval binds the revision's content hash and the audience
  hash, and a new revision withdraws it in the same write.
- **The audience is frozen once, with everybody in it.** Every candidate is a
  recipient row with its decision (ELIGIBLE or the excluded reason), so the
  frozen ten rows reconcile with the counts and with what dispatch will later
  send. A recipient keeps the address's hash, never the address: the address
  is read from the person when the message is sent, and an address changed
  since is a change dispatch will see. A freeze with nobody eligible is
  refused and writes nothing. A person added to the list, or a stop recorded,
  after the freeze leaves the frozen audience as it was; P09.2a2 rechecks
  every ELIGIBLE recipient's consent and suppression when it sends.
- **Readers and approvers reach the campaign under `crm.view`.** An approver
  need not be a marketer, so the campaign reads and the decisions route take
  the module's read key, and the usecase asks the real rule: a marketer or an
  approver, in person (`assertCrmCampaignReader`). Writes to the message and
  the audience stay `crm.campaigns_manage`.
- **A test send is required in both languages.** The plan asks for approval
  after a test send; the campaign carries both languages, so a submission
  needs a test send of each, of the current revision (trigger). A test send
  goes to the marketer's own address and only to the sink.
- **The sink is the only destination.** U06 (the mail provider) is open, and
  the pack keeps real delivery off. `CrmMarketingSinkMessage` keeps the
  delivery key, the rendered hash, the language and who it was for (a test
  user, or a recipient's contact hash), never the message or the address. A
  delivery key is unique, so the same submission twice is one message.
- **Merge fields have fallbacks; links are the system's.** `{{first_name}}`,
  `{{full_name}}` and `{{account_name}}` take an optional fallback and are
  rendered as text. `{{unsubscribe_link}}` is required in every body and is
  written by the system; `{{form_link}}` and `{{review_link}}` need their page
  named on the revision, so the message never carries an address the
  marketer typed into the body.
- **The form's page is supplied, not derived.** Inflect publishes a form's
  intake API, not a page; the marketer names the https page the form is on.
  There is no review-request model in Inflect, so a review link is a page
  the marketer names too. Both are assumptions P09.H records.
- **Decision codes are closed lists.** RETURN takes CONTENT_CHANGES,
  TEST_SEND_PROBLEM or OTHER; CANCEL takes NO_LONGER_NEEDED, CONTENT_ERROR,
  AUDIENCE_ERROR or OTHER. A free-text note is not kept: a reason that matters
  is said to the marketer, and a decision row is evidence that outlives it.
