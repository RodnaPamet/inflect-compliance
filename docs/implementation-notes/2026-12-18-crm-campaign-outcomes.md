# 2026-12-18 — CRM campaign outcomes (Inflect Business P09.3a, P09.3b)

**Commit:** see the pull requests for P09.3a and P09.3b.

## Design

```
the sink (the provider's side)
  └─ reportMarketingSinkEvents: an event per accepted message
       (DELIVERED, SOFT_BOUNCE, HARD_BOUNCE, COMPLAINT, UNSUBSCRIBED)
       └─ CrmMarketingSinkEvent: the sink's own log, written once,
          stamped by the database, never restored with CRM
       └─ one `crm-marketing-sink-events` request in CRM's outbox
          (joined while an earlier request waits unpublished)

crm-marketing-sink-events (the workspace's system principal)
  └─ ingestMarketingSinkEvents: read the events CRM has not recorded
       (anti-join on the provider event id), oldest first, up to
       CRM_SINK_EVENT_RUN_MAX; each in its own transaction:
         advisory lock on the event → address lock → record once
           test send                 → TEST_SEND, nothing else
           DELIVERED / SOFT_BOUNCE   → RECORDED
           HARD_BOUNCE / COMPLAINT   → suppress (DELIVERY_EVENT), unless
                                       already stopped (ALREADY_STOPPED) or
                                       a person lifted a stop after the
                                       event (LIFTED_SINCE)
           UNSUBSCRIBED              → withdraw consent for the message's
                                       purpose at the event's time, unless
                                       already withdrawn or agreed again
                                       since (GRANTED_SINCE)
         a stop or withdrawal is audited and pushed to the sink
  └─ more left: consume the request and append the next, in one transaction

crm-campaign-dispatch, before every batch
  reconcile (a restore → HOLD) → brake, hold, form → record the sink's
  events (more than one run's worth: record them, ask again, send nothing,
  EVENTS_PENDING) → claim → settle
```

The sink stands for a mail provider. U06 (the provider) is open, so P09
runs on its fallback: every message goes to the synthetic sink in this
database, and nothing reaches a mailbox.

## Files

| File | Role |
|---|---|
| `prisma/schema/crm-marketing.prisma`, `enums.prisma`, `auth.prisma` | The sink's event log, CRM's record of each event; the event kinds and the `DELIVERY_EVENT` source |
| `prisma/migrations/20261218190000_crm_campaign_outcome_kinds/` | The new enum values, in their own migration |
| `prisma/migrations/20261218190100_crm_campaign_outcomes/` | Tables, CHECKs on the record's shape and on a delivery-event stop or withdrawal, the written-once triggers, RLS, SELECT and INSERT only for `app_user` |
| `src/lib/crm/campaign-outcomes.ts` | Pure: event kinds and effects, a delivery's outcome from its events, the report's buckets and whether they reconcile |
| `src/app-layer/usecases/crm/marketing-sink.ts` | The sink's side: emitting events, reading the events CRM has not recorded |
| `src/app-layer/usecases/crm/campaign-outcomes.ts` | Recording events and their effects, the job, the report |
| `src/app-layer/usecases/crm/campaign-dispatch.ts` | Records the sink's events before every batch |
| `src/lib/modules/crm/jobs.ts`, `src/app-layer/jobs/{executor-registry,types}.ts`, `src/lib/modules/crm/manifest.ts` | The `crm-marketing-sink-events` job |
| `src/app/api/t/[tenantSlug]/crm/marketing/campaigns/[campaignId]/report/route.ts` | The report (`crm.view`, a campaign reader) |
| `tests/integration/crm-campaign-outcomes.test.ts` | Each event once, the effects, late events, dispatch reading events first, a restore, access, isolation, the database's refusals |
| `tests/unit/crm/campaign-outcome-rules.test.ts` | The pure outcome and report rules |

## Decisions

- **The sink keeps its own event log, CRM keeps its record.** A provider's
  events survive a restore of CRM, and CRM's record does not. Two tables
  make that true here: `CrmMarketingSinkEvent` is not in what a restore of
  CRM's tables touches, so an event CRM lost in a restore is still
  unrecorded and is recorded again.
- **A stop or withdrawal takes its id from the event.** The id is derived
  from the workspace and the provider's event id. After a restore, the
  dispatch read-back writes the sink's copy of the stop back under that same
  id (`PROVIDER_RECORD`), and recording the event again finds it
  (`ALREADY_STOPPED`). Without a derived id, the restore would produce a
  second stop for the same bounce.
- **A late event never overrides a later decision.** Events arrive out of
  order and late. A bounce that happened before a person lifted the stop
  does not stop the address again; an unsubscribe that happened before the
  person agreed again does not withdraw the new agreement. The comparison is
  the event's own time against the decision's time, never arrival order.
  The withdrawal is recorded at the event's time (never in the future), so
  the latest fact by time still decides eligibility.
- **A bounce is not a withdrawal.** A hard bounce or a complaint stops the
  ADDRESS (suppression), because the address cannot or must not take mail.
  An unsubscribe withdraws CONSENT for the message's purpose only, which is
  what the person asked for; it never becomes a `*` withdrawal.
- **Dispatch records events itself, after its read-back.** The job alone
  would leave a window where a batch claims an address the sink already
  reported as bounced. The read-back comes first so that a restore is
  detected and held before anything else is written. When more events wait
  than one run records, the run records them and asks for another run
  rather than send on a partial picture.
- **Delivered is decided from events, not from an answer.** A sink's
  acceptance is ACCEPTED, not delivered. A delivery, a complaint or an
  unsubscribe shows the message arrived; a hard bounce shows it did not, and
  wins over anything else; a soft bounce alone is still awaiting a result.
- **The report is aggregates only.** Every recipient of the frozen audience
  is counted in exactly one bucket, and the report says whether the buckets
  add up to the audience. An empty audience never reconciles. It reads out
  no person's outcome, and nothing records an open or a click: individual
  tracking stays off (plan step 3).

## The results view (P09.3b)

The campaign page shows the report on its sending tab, below the sending
figures, once the audience is frozen (`CampaignResultsPanel`). Sending says
how the queue stands; results say what became of what was sent. Decisions:

- **Shown where sending is, not in a fifth tab.** A person who opens a
  campaign that is sending, paused or sent lands on that tab, so the
  outcomes are where they look; the tab count stays the number of
  deliveries.
- **The server decides whether the counts add up.** The page shows
  `reconciles` as given and never sums the buckets itself, so the page and
  the report cannot disagree. An empty audience says there is nothing to
  count rather than claiming a match.
- **Read again after every step and on request.** The panel is keyed by the
  campaign's version, so a pause, resume or cancel reads it again; outcomes
  arrive from the sink with no step taken, so a "Read again" button reads it
  on request. Nothing polls.
- **Every code has a label in both languages.** A unit test holds the
  bucket, not-sent and event-kind labels to the server's lists, so a new
  code cannot reach the page as a raw key.

## Assumptions and open dependencies

- U06 (the mail provider) is open. Each real provider's webhook format,
  signature and retry semantics are that step's work; the event kinds here
  are the subset every candidate provider reports.
- The event kinds are mapped to effects by this note's rules. A soft bounce
  repeated over days is not turned into a stop: deciding when a delay
  becomes a failure is the provider's, and is not assumed here.
