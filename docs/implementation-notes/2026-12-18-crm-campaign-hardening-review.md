# 2026-12-18 — CRM marketing campaign hardening review (Inflect Business P09.H)

**Commit:** see the pull request that adds this note.

## Design

P09.H asks for an independent check of P09.1 to P09.3 (marketing lists,
subscriptions, segments and suppressions; campaign revisions, test sends, the
frozen audience and approval; dispatch through the simulated mail sink; the
sink's delivery events and the campaign report) and an attempt to disprove its
release gate: of ten frozen recipients with two suppressions and a later
withdrawal, exactly seven remain eligible, the sink sees at most seven unique
sends, no withdrawn address and no duplicate, and the report reconciles to the
frozen ten. Its challenge is "a restored queue ignores opt-outs": freeze ten,
exclude two, withdraw one more, restore a backup from before the withdrawal and
resume against the sink.

`tests/integration/crm-campaign-review.test.ts` runs it through the real
usecases, routes, the module outbox dispatcher and the executor registry, with
row-level security live, on three workspaces: ALONE (an explicit organization
granted CRM only, so GRC, Audit and ERP are off), SWITCHED (the same
organization, a workspace that opts out and back in) and LEGACY (an
organization never granted CRM). The sink is the simulated one kept in the
database (`CrmMarketingSink*`); no mail is sent to anybody (U06). A restore is
simulated by copying the workspace's CRM rows aside and writing them back over
the live ones, the sink's own tables untouched, as a provider's record would be.

| Check | Where | What holds |
| --- | --- | --- |
| The gate | ALONE | ten people on a list, 1 and 2 suppressed, frozen: 8 eligible; the last eligible withdraws after the freeze (7 eligible, the list audience says so); the first batch of 3 goes out; the backup is taken; the sink reports a hard bounce and a delivery, two runs read them at once and each is recorded once, and the bounce replayed stops nobody twice; the next batch goes out and the sink now holds the withdrawal and the bounce's stop; CRM is restored from before both, so it has forgotten them; the sink refuses both addresses (`WITHDRAWN_AT_PROVIDER`, `SUPPRESSED_AT_PROVIDER`); the restored queue reads the sink back, writes both stops back under their own ids (`PROVIDER_RECORD`), records the three messages it forgot as reconciled deliveries and HOLDS (`WORKSPACE_HELD`); RESUME is 409 `CRM_MARKETING_DISPATCH_HELD`; a manager releases, a marketer resumes, the queue completes; the forgotten events are recorded again (`ALREADY_STOPPED`, `RECORDED`, `ALREADY_STOPPED`). Seven sends, seven addresses, seven keys, none to 1, 2 or the leaver; eight deliveries, the leaver's SKIPPED `WITHDRAWN_FOR_PURPOSE`; each key is the workspace, campaign, recipient and revision digest; the sink's keys equal the accepted ones; the report's buckets are excluded 2, awaiting a result 5, delivered 1, failed 1, not sent 1, adding up to the frozen ten (`reconciles`), naming nobody; the campaign is SENT; the frozen decisions are unchanged; the last dispatch event run again is `ALREADY_CONSUMED` |
| Cancellation against the queue | ALONE | one queued batch delivered twice while a person cancels (a stale version, if the batch moved the campaign first, is cancelled again at the version read): CANCELLED, no claim left SUBMITTING, every skipped claim `CAMPAIGN_CANCELLED`, at most four sends, each address and key once, and every message the sink holds is an ACCEPTED delivery; nothing more is sent |
| The brake | ALONE | `CRM_CAMPAIGN_DISPATCH_ACTIVE` off mid-send pauses at once (`DISPATCH_STOPPED`); the suppression is still in force, RESUME is 409 `CRM_CAMPAIGN_DISPATCH_STOPPED`, a revision is 409 `CRM_CAMPAIGN_CONTENT_LOCKED`; brake back on and resumed: three sends, the first once, never the suppressed address |
| A changed draft | ALONE | revising an APPROVED campaign returns it to READY with no approved revision; START is 409 `CRM_CAMPAIGN_STEP_NOT_ALLOWED`; nothing is queued or sent |
| Reimport keeps exclusions | ALONE | the gate's ten re-imported from a CSV with an opt-out column marking one delivered address: all ten matched, none created; no consent granted; one withdrawal from every purpose (`IMPORTED_OPT_OUT`); 1, 2 and the bounced address still suppressed, the leaver still withdrawn; the sink hears the new withdrawal; the list now reads five eligible (3 suppressed, 1 withdrawn for the purpose, 1 from every purpose) and a campaign frozen over it decides the same; a column that reads as consent is 400 `CRM_IMPORT_CONSENT_COLUMN`; reversing the import keeps its withdrawal (`keptSuppression: 1`) |
| Tenant boundaries | ALONE, SWITCHED, LEGACY | as `app_user` bound to SWITCHED (holding CRM) or LEGACY, each of the 16 P09 tables shows none of ALONE's rows, and ALONE sees its own in all 16; SWITCHED's marketer gets 404 for ALONE's campaign, list, segment, report, recipients, a lift and a pause, and ALONE's stopped address reads not suppressed there; ALONE's dispatch event run under SWITCHED is `ALREADY_CONSUMED`; SWITCHED cannot report events on ALONE's sink message |
| Every stop reaches the sink | source | the six files that write a stop or a withdrawal are named; five queue the sink push in their own transaction; dispatch writes back only what the sink already holds, and calls `pushOwedOptOuts` before each batch |
| No video | repository | no package, no CRM-owned file by path or content (over 300), no CRM migration (over 10), no CRM page, route, admin page or job, no environment variable (server or client) and no CRM message in English or Bulgarian names a video service or format; the marketing jobs are exactly dispatch, opt-out push and sink events |
| CRM alone, a workspace key | ALONE | the context holds CRM only; GRC controls and audits are 404; ERP jobs are not admitted; the walk covers all 24 marketing templates the manifest names and the disk holds (32 route methods): 29 are 403 `CRM_MARKETING_NEEDS_A_PERSON` (campaigns, lists, segments, subscriptions, the hold and its release, the list of stops), a lift is 403 `CRM_SUPPRESSION_LIFT_NEEDS_A_PERSON`, recording a stop is 201 and checking an address 200; CRM search answers the key |
| CRM not held | LEGACY | all 32 marketing route methods, CRM search, the import rejects export and the handoff download are 404 with a key; 36 P09 usecases (search, both exports and the consent withdrawal among them) refuse a real and a forged context with `MODULE_NOT_GRANTED`; no P09 row; the three marketing jobs pause `MODULE_NOT_HELD`, and with no workspace `NO_TENANT` |
| Switched off mid-campaign | SWITCHED | the regression test below |

## Findings

**One defect, fixed: a stop CRM could not push was lost by a restore, and the
address was mailed.** Every e-mail stop queues a `crm-marketing-optout-push`
event in its own transaction, and the job tells the sink, so the sink keeps the
stops a restore of CRM loses. But a push whose job never ran was never retried:
an event held back by the outbox dispatcher while CRM was switched off for the
workspace (`MODULE_NOT_HELD`, final), one published and then paused by the
executor registry for the same reason (a paused job is not retried), or one
lost with its queue. The stop stayed in CRM alone. Restoring CRM from before
the stop then removed it from both, the read-back found nothing to give back,
and the next batch mailed the address that had asked to be left alone. The
suite's last case reproduces it: a campaign sending two of four, a backup, a
stop whose push is published and one whose push is not, CRM switched off (both
pushes paused or held back, the dispatch batch paused) and on again, the stop
honoured by the next batch, then a restore from the backup. Without the fix the
address is mailed; with it, it is not.

`pushOwedOptOuts` (`marketing-optout-push.ts`) now reads every e-mail
suppression or consent fact of the workspace (a stop or its lift, a withdrawal
or a grant) that the sink does not hold, oldest first, and records it in the
sink by fact id, as the push job does; dispatch calls it before every batch,
after the brake and before the read-back. At most `CRM_OWED_PUSH_RUN_MAX` (200)
a run; more waiting, the run pushes them, queues the next run and sends nothing
(`STOPS_PENDING`). The sink's entry is unique per fact, so a push that later
runs too writes nothing twice.

Checked and not a defect: an import cannot grant or lift, only withdraw, and a
reversal keeps what it withdrew; a key can record a stop and check an address,
never lift one, release a hold or touch a campaign or list; a changed draft
loses its approval; a cancellation racing the queue leaves no message without
an accepted delivery.

## Files

| File | Role |
| --- | --- |
| `tests/integration/crm-campaign-review.test.ts` | The review suite above, including the regression test for "a restored queue ignores opt-outs" |
| `src/app-layer/usecases/crm/marketing-optout-push.ts` | `pushOwedOptOuts`, `CRM_OWED_PUSH_RUN_MAX`: hands the sink every stop it has not heard |
| `src/app-layer/usecases/crm/campaign-dispatch.ts` | Calls it before every batch; `STOPS_PENDING` |
| `CLAUDE.md` | The dispatch paragraph names owed pushes |

## Decisions

- **Mutation-checked.** With the call to `pushOwedOptOuts` removed, the
  switched-off case fails, and with its outcome assertions also removed it
  fails on the send itself: the restored workspace mails the address that
  opted out (four sends of four, the stopped one among them).
- **Owed, not republished, and read from the facts.** A held-back event is
  final by the outbox's rule (whether its effect happened is the consumer's
  to say), and a paused job is not retried. Rather than republish either,
  dispatch reads what the sink does not hold and writes it there itself,
  because the sink is the record a restore cannot reach. The first version
  read the unconsumed push events by SQL, which
  `tests/guards/module-outbox-single-write-seam.test.ts` refuses (no raw SQL
  outside the dispatcher names the outbox); reading the facts instead also
  covers a push whose event is gone. The owed event stays unconsumed; it is
  harmless, and its own job, if it ever runs, finds the entry and writes
  nothing.
- **Before each batch, not on a timer.** A stop is owed only until the
  workspace's next campaign batch or its own job, whichever runs first.
  Nothing is mailed in between, because nothing is mailed except by a batch.
- **The gate is a fact about the audience, not the sink's count.** The seven
  are the frozen ten less two suppressed and one withdrawn; the bounced
  address is one of the seven, sent before it bounced. The report puts each
  of the ten in exactly one bucket.
- **Scope.** The P09 range adds no package, no application, no video file and
  no organization grant or opt-out writer; its ownership-map rows are CRM's
  (`crm-marketing.prisma`, three `crm-` jobs, the `crm/marketing/` routes and
  pages). The module-boundary lint, the module guardrails and the edition
  route walk pass.
- **Residual risks, for the owner.** Only the simulated sink exists; a real
  provider is a new sub-processor (U06), and its event semantics (ordering,
  retries, suppression lists of its own) are unproven. A stop owed to the sink
  reaches it at its own job or at the workspace's next campaign batch; a
  restore of CRM from before the stop, taken before either runs, still loses
  it, and only the restore's own procedure (hold all dispatch until the sink
  is reconciled) covers that window. A campaign whose batch was paused while
  CRM was switched off stays SENDING with nothing queued once CRM returns, and
  sends nothing until a person pauses and resumes it. No open or click is
  recorded, by decision.
- **Verdict BLOCKED on production proof only.** Every local check passes. CRM
  is not switched on for any production workspace and no real mail provider is
  connected, so the proof by direct URL, API key and a real provider waits for
  the rollout, which stays off.
