# 2026-12-18 — CRM marketing audience (Inflect Business P09.1a)

**Commit:** see the pull request for P09.1a.

## Design

```
marketer (crm.campaigns_manage, a person) ─► crm/marketing/lists
    CrmMarketingList: one purpose code (never `*`), channel EMAIL, frozen
        │
        ├─ subscriptions/consented ─► every address whose LATEST consent fact
        │      for the purpose is a grant, matched to exactly one TEAM person
        │      ─► CrmListSubscription (source CONSENT, basis = the grant,
        │         its form@version as policyVersion, when)
        ├─ subscriptions (by person id) ─► MANUAL, no basis; another member's
        │      private person NOT_FOUND, the caller's own RESTRICTED
        ├─ segments ─► CrmSegment: strict rules (languages, account statuses,
        │      subscribed between), validated on save and on every read
        └─ audience ─► decideAudienceInTx (read, never stored)
               ACTIVE subscriptions ─► segment ─► per address, one batched read each:
                   latest consent fact for the purpose (or a `*` withdrawal)
                   latest suppression
               ─► decideAudience (pure): RESTRICTED, NO_ADDRESS,
                  DUPLICATE_ADDRESS, SUPPRESSED, NO_CONSENT_RECORDED,
                  WITHDRAWN_FOR_PURPOSE, WITHDRAWN_FROM_EVERY_PURPOSE, else ELIGIBLE
               ─► counts by reason + a page of the eligible, masked address only

any CRM reader ─► suppressions (record a stop; a repeat replays)
crm.team_manage person ─► suppressions/:id/lift (only the latest stop, named)
marketer ─► campaigns: DRAFT naming a list (+ one of its segments)
```

The audience of a campaign is the audience of its list narrowed by its
segment, decided at the moment it is read. P09.2 freezes it into recipient
rows; P09.1a stores nothing about who would be reached.

## Files

| File | Role |
|---|---|
| `prisma/schema/crm-marketing.prisma` | The five models |
| `prisma/migrations/20261218160000_crm_marketing_audience/` | Tables, CHECKs, RLS, written-once and version triggers, no DELETE for `app_user` |
| `src/lib/crm/marketing-audience.ts` | Pure rules: segment parsing, the decision order, counts, the masked hint |
| `src/app-layer/usecases/crm/marketing-audience.ts` | The batched fact reads and the audience read |
| `src/app-layer/usecases/crm/marketing-lists.ts` | Lists and subscriptions |
| `src/app-layer/usecases/crm/marketing-segments.ts` | Segments |
| `src/app-layer/usecases/crm/marketing-suppressions.ts` | Recording, lifting, checking and listing suppressions |
| `src/app-layer/usecases/crm/marketing-campaigns.ts` | Draft campaigns |
| `src/app-layer/usecases/crm/policy.ts` | `assertCrmMarketer`, `assertMayLiftSuppression`, `assertCrmSuppressionReader` |
| `src/app/api/t/[tenantSlug]/crm/marketing/**` | Fourteen route files, each a literal `requirePermission` |
| `src/lib/permissions.ts` | `crm.campaigns_manage` (OWNER, ADMIN) |

## Decisions

- **The audience is decided, not stored.** A stored eligibility flag is a
  snapshot the next withdrawal makes wrong, and CRM.md says the latest
  suppression overrides any snapshot. Reading it again each time costs two
  batched queries per audience, bounded by `CRM_AUDIENCE_MAX` (5,000); more
  is refused rather than decided over part of the list.
- **Unknown is out.** An address with no consent fact for the purpose is
  `NO_CONSENT_RECORDED`, never eligible. A grant for another purpose is not
  a grant for this one; a withdrawal from every purpose (`*`) is a
  withdrawal from this one.
- **The order of reasons is fixed** so that the count for each reason means
  one thing: a private person is RESTRICTED before anything about their
  address is looked at, and an address two people share is excluded for both
  before consent is read, because a grant cannot say which of them gave it.
- **A reviewer sees counts and reasons, and only the eligible by name.** An
  excluded person is a number. The eligible are shown with a name and the
  address's first character and domain; the full address is never returned.
  Adding another member's private person answers NOT_FOUND, so the add
  route cannot be used to learn that a private record exists.
- **Suppression is its own history, not a consent withdrawal.** A
  suppression stops every message to an address whatever the purpose
  (undeliverable, a complaint, a request). Any CRM reader may record one,
  because stopping mail should never wait for a manager; lifting one is a
  sales manager's act in person, names the stop it lifts, and is refused
  when a newer fact exists. The latest fact wins at the same instant a stop
  outranks a lift. A later consent grant never lifts a stop.
- **Preparing marketing is its own key.** `crm.campaigns_manage` is OWNER and
  ADMIN by default and in no API-key scope; a seller cannot see lists or
  audiences. A marketer approving their own send is a P09.2 rule.
- **A subscription keeps its basis.** Added from consent, it records the
  grant's id, the form and version that collected it (`policyVersion`), when
  it was given and the hash of the words. Added by hand, it records none, and
  the audience still decides it from the consent history.
- **An import reversal keeps a person who is on any list**, so a reversal
  never removes somebody a marketer relied on.
- **Suppressions are classed as PII subject data**, like the consent history:
  a keyed hash and a masked hint per address, purged with the workspace.
- **Channel is e-mail only** in this release; a list, a suppression or a
  campaign naming another channel is refused by name.
