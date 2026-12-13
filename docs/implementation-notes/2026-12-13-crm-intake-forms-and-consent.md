# 2026-12-13 — CRM intake forms and consent (Inflect Business P03.1b)

**Commit:** see the pull request that adds this note.

## Design

A CRM workspace publishes a versioned intake form; prospects submit it with no
session through `/api/crm-intake/<publicId>`.

```
prospect ──GET──▶ readPublishedCrmIntakeForm(publicId)   fields + consent wording only
         ──POST─▶ submitCrmIntake(publicId, body)
                   strict parse → payload hash
                   form by publicId (global client) → workspace holds CRM? else 404
                   tx in the workspace's own context:
                     lock(form, key)    replay → first result; other body → 409
                     live version == body.formVersion, else 409 (reload)
                     lock(contact hash) open lead for same address/number + name?
                       yes → ADDED_TO_OPEN_LEAD (+ ENQUIRY_RECEIVED on its timeline)
                       no  → NEW_LEAD, owner = first listed assignee able to work leads,
                             else the review queue (no owner)
                     submission row; one GRANTED consent per ticked purpose
```

Tables (`prisma/schema/crm.prisma`): `CrmIntakeForm` (title, public id, status
DRAFT/PUBLISHED/PAUSED/ARCHIVED, the published version number),
`CrmIntakeFormVersion` (fields, consent wording and its hash, source code,
assignee order; written once), `CrmIntakeSubmission` (key, payload hash,
outcome, lead; written once) and `CrmConsentEvent` (per contact point and
purpose: GRANTED from a form, or WITHDRAWN with a code; written once).

Consent eligibility is the latest fact that applies to the contact point and
purpose: a grant for the purpose, or a withdrawal from it or from every purpose
(`*`). One database read returns that fact, ordered exactly as the pure
`consentEligibility` orders (instant, then WITHDRAWN before GRANTED, then id).

## Files

| File | Role |
| --- | --- |
| `src/lib/crm/intake-definition.ts` | Form and submission schemas (strict), definition and submission problems, canonical payload for the hash |
| `src/lib/crm/consent.ts` | `consentEligibility`, withdrawal codes |
| `src/app-layer/usecases/crm/intake-forms.ts` | Create, publish (versioned, expected version), pause, archive, list, read |
| `src/app-layer/usecases/crm/intake-public.ts` | The public read and submit; the only CRM usecase on the global client |
| `src/app-layer/usecases/crm/consent.ts` | Record a withdrawal, read eligibility |
| `src/app/api/crm-intake/[publicId]/route.ts` | Public GET (manual IP limit) and POST (202, its own mutation limit) |
| `prisma/migrations/20261213190000_crm_intake_forms_and_consent/` | Tables, CHECKs, written-once triggers, RLS and CRM visibility |
| `tests/helpers/module-ownership.ts` | `moduleSelfGateOf`: a flat module route whose usecase asks the module refuses legacy profiles |

## Decisions

- **The tenant is the form's, never the request's.** The body schema is strict
  at every level, so a `tenantId`, `ownerUserId` or `source` in it is a 400,
  not an ignored field. The public id is 22 random base64url characters, so
  it is an address, not an enumerable key.
- **One 404 for every reason there is no form**: unknown id, a draft, paused
  or archived form, a workspace that does not hold CRM. The endpoint is no
  oracle for which workspaces use CRM.
- **Idempotency by key AND body.** The key alone would let a changed
  submission replay as the first; the body alone would merge two genuine
  submissions. The same key with another body is refused, never applied.
- **Deduplication needs the same contact point and the same name.** A shared
  mailbox (two people, one address) gives two leads; Cyrillic names compare
  through the same name key as P03.1a's records (`Й` and `И` stay distinct).
  A closed lead never absorbs a new enquiry.
- **Assignment is re-asked at submission.** A listed member who can no longer
  work leads is skipped; nobody able sends the lead to the review queue, and
  the lead's created event says which case applied.
- **A grant only from a form, by CHECK.** `CrmConsentEvent_grant_evidence`
  requires a GRANTED row to name the submission, the version and the hash of
  the words agreed to; an import, a seller or a merge (P03.3, P03.H) can only
  withdraw. A replay grants nothing new, so a withdrawal recorded after a
  submission survives its replay.
- **The deciding fact is read, not the history.** A capped history read would
  let enough later grants for other purposes push a `*` withdrawal out of the
  page; reading only the applicable facts, newest first, take 1, cannot.
- **The enum value is added `IF NOT EXISTS`**, so a partial failure can be
  re-run (the migration-enum-isolation guardrail).
