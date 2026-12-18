# 2026-12-18 — CRM campaign dispatch (Inflect Business P09.2a2)

**Commit:** see the pull request for P09.2a2.

## Design

```
person (marketer or approver, in person)
  └─ decisions START (APPROVED → SENDING), PAUSE (BY_PERSON), RESUME, CANCEL
       └─ one `crm-campaign-dispatch` outbox event per START, RESUME and a
          CANCEL of a sending or paused campaign, in the decision's transaction

crm-campaign-dispatch (the workspace's system principal, one batch a run)
  1. reconcileMarketingSink: read the sink's record of opt-outs back from
     CRM's cursor; a stop CRM lost is written back under its own id
     (source PROVIDER_RECORD); a message CRM has no delivery for is recorded
     as a reconciled delivery; CRM found behind the sink → HOLD
  2. paused by itself when the brake is off (DISPATCH_STOPPED), the
     workspace is held (WORKSPACE_HELD) or a linked form is no longer
     published (FORM_NOT_PUBLISHED)
  3. claim up to a batch of eligible recipients (CrmCampaignDelivery,
     SUBMITTING, deliveryKey = SHA-256 of workspace, campaign, recipient,
     revision)
  4. settle each claim in its own transaction:
       campaign FOR SHARE → delivery FOR UPDATE → sink account → address lock
       the sink holds the key already?  → ACCEPTED (never sent twice)
       recheckDelivery (person, address, list, suppression, consent) → SKIPPED
       the sink's own record stops it?  → REFUSED
       otherwise                         → handed to the sink, ACCEPTED
  5. append the next event, or COMPLETE when nothing is left

every e-mail suppression, lift, withdrawal and grant
  └─ one `crm-marketing-optout-push` event in the fact's transaction
       └─ the job tells the sink (CrmMarketingSinkEntry, numbered, once per fact)
```

The sink stands for a provider: it lives in this database, in tables a
restore of CRM's own tables does not touch, it keeps its own record of
opt-outs, and it refuses a message to an address that record stops. Nothing
reaches a mailbox: U06 (the mail provider) is open and P09 runs on its
fallback.

## Files

| File | Role |
|---|---|
| `prisma/schema/crm-marketing.prisma`, `enums.prisma`, `auth.prisma` | Deliveries, the sink's record and account, the dispatch state; the new decision kinds and suppression source |
| `prisma/migrations/20261218180000_crm_campaign_dispatch_kinds/` | The new enum values, in their own migration |
| `prisma/migrations/20261218180100_crm_campaign_dispatch/` | Tables, CHECKs, RLS, the triggers below; no DELETE for `app_user`, no UPDATE on sink entries |
| `src/lib/crm/campaign-delivery.ts` | The recheck order and the codes a delivery ends with |
| `src/lib/crm/campaign-brake.ts` | `CRM_CAMPAIGN_DISPATCH_ACTIVE`, the deployment's brake |
| `src/lib/crm/campaign-lifecycle.ts` | START, PAUSE, RESUME; what a held or braked campaign still offers |
| `src/app-layer/usecases/crm/campaign-dispatch.ts` | Reconcile, hold and release, claim, settle, the job |
| `src/app-layer/usecases/crm/marketing-optout-push.ts` | Telling the sink about opt-outs |
| `src/app-layer/usecases/crm/marketing-sink.ts` | The sink's record, its refusal, its read-back |
| `src/app-layer/usecases/crm/records.ts` | `lockCrmContactPointInTx`, the one lock every writer of an address's stops takes |
| `src/app-layer/usecases/crm/{consent,import-commit,intake-public,marketing-suppressions}.ts` | Each opt-out fact appends its push |
| `src/app-layer/usecases/crm/campaign-decisions.ts` | START, PAUSE, RESUME; the detail's delivery counts and hold |
| `src/app/api/t/[tenantSlug]/crm/marketing/dispatch-hold{,/release}` | Read the hold (`crm.view`); release it (`crm.team_manage`) |

## Decisions

- **Recheck at send, never add.** A frozen ELIGIBLE recipient is asked again
  when claimed, in a fixed order: made private, address changed, taken off
  the list, suppressed, no consent, withdrawn for the purpose, withdrawn from
  every purpose. The first answer that says no skips them with that code.
  A person added since the freeze is never a recipient.
- **One transaction per delivery, the claim first.** The claim is on record
  before the sink is asked, under a key unique per recipient and revision.
  A retry, a duplicate job or a restored queue finds the claim, asks the sink
  whether it holds the key, and never sends twice. The settle holds the
  campaign shared, so a cancellation or a pause (which take it exclusively)
  waits for the delivery in flight and the delivery for them; a cancelled
  campaign's open claims settle SKIPPED `CAMPAIGN_CANCELLED`.
- **The sink keeps its own opt-outs.** Every e-mail stop and lift CRM records
  is pushed to the sink by fact id. A provider does the same, and refuses to
  deliver to an address it holds a stop for: so a CRM restored from a backup
  that lost a withdrawal still cannot reach the address (REFUSED
  `WITHDRAWN_AT_PROVIDER`). CRM does not rely on that refusal: it reads the
  record back first.
- **A restore holds every campaign.** CRM's read-back cursor standing behind
  what the sink says CRM acknowledged, a stop the sink holds that CRM lacks,
  or a message the sink accepted that matches a recipient with no delivery,
  each mean CRM is older than the sink. The stops are written back under
  their own ids (source `PROVIDER_RECORD`, a withdrawal keeps its time), the
  messages are recorded as reconciled ACCEPTED deliveries, and the workspace
  is HELD: START and RESUME are refused (409 `CRM_MARKETING_DISPATCH_HELD`,
  and by the decision trigger), and a running campaign pauses itself
  (`WORKSPACE_HELD`). CRM.md: "After a restore hold all external dispatch
  until provider references and suppression state are reconciled."
- **A person releases the hold.** Only a sales manager (`crm.team_manage`, in
  person, never a key) releases it, naming the version of the hold they read;
  the release checks that version before its own read-back (which moves the
  version) and then that the hold is the same one (`heldAt`), and refuses
  while the read-back is incomplete (`CRM_MARKETING_HOLD_UNRECONCILED`).
  Releasing sends nothing: each held campaign was paused and a person resumes
  it.
- **Only stops are written back.** A lift or a grant the sink holds and CRM
  lacks is counted and holds the workspace, but is never recreated: only a
  person lifts a stop and only a form grants consent. A stop no longer in
  force at the sink is not written back either.
- **Unknown sink messages are reported, not held on.** A message that matches
  no recipient CRM holds is counted in the audit row and never sent again
  (the sink keeps its key); it does not hold the workspace, because nothing
  CRM could release would explain it.
- **One address lock.** Every writer of an address's stops (a suppression, a
  consent withdrawal, an import opt-out, the replay) and every delivery takes
  `lockCrmContactPointInTx` for the address, so a stop recorded during a
  delivery is either seen by its recheck or recorded after it was sent.
- **The brake.** `CRM_CAMPAIGN_DISPATCH_ACTIVE` false refuses START and RESUME
  (409 `CRM_CAMPAIGN_DISPATCH_STOPPED`) and pauses a sending campaign at its
  next batch (`DISPATCH_STOPPED`). Pausing, cancelling and reading continue.
- **The database holds the shape.** A delivery moves once from SUBMITTING to
  ACCEPTED, REFUSED or SKIPPED with a code from a closed list (CHECK and
  trigger); a sink entry is written once; the sink account's numbers and the
  dispatch state's cursor and version only move forward.

## Residual risks

- An opt-out recorded after the backup whose push had not yet reached the
  sink is lost with the restore: neither side holds it. The push is appended
  in the fact's own transaction and runs within a minute, which bounds the
  window; a real provider's unsubscribe link closes it from the other side.
- Decisions made after the backup (a pause, a cancellation) are lost with the
  restore. The hold pauses every campaign, and a person decides again.
- Only stops still in force at the sink are written back; a stop later lifted
  at the sink and lost from CRM stays lifted.
- A replayed suppression is recorded at the time of the replay; a replayed
  withdrawal keeps its original time.
- `PROVIDER_UNAVAILABLE` is a pause code no step writes yet: the synthetic
  sink is always reachable. A real provider adds it with its unknown outcome.
- The read-back moves the dispatch state's version on every run, so a person
  releasing a hold while a refused START or RESUME read the sink back gets
  409 `CRM_STALE_VERSION` and reads the hold again.
