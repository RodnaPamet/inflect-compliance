# 2026-12-18 — Infleqt Audit 4Uk: a bell on one evidence request

## Design

The roadmap called 4Uk "following a request". The owner replaced that with a
plain bell switch on one request (decisions 143-147): no followers, no filter,
no count.

`AuditEvidenceRequestBell` holds one row per person per request, `bellOn`
true or false. No row is DEFAULT, so a person who never touches the switch
hears exactly what they heard before 4Uk:

| state | steps | comments | due reminders, failed release |
| --- | --- | --- | --- |
| DEFAULT (no row) | today's rules (kind's audience, decision 69's switch) | today's rules | today's rules |
| ON | every step, whatever decision 69's switch says | every comment, once out of draft | unchanged (not a step) |
| OFF | none | none | none |

Every bell writer of a request reads the same two-query helper,
`notifications/evidence-request-bells.ts`: `readRequestBellChoices` reads the
rows and keeps a choice only while its person is an ACTIVE firm member holding
`audits.view` (a Client or an External auditor never holds one), and
`applyRequestBells` removes OFF from today's audience and, for steps and
comments, adds ON, never the actor. The four readers are the step bell
(`notifyEvidenceRequestStep`), the due reminders, the failed-release bell and
`commentRecipients`.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261218220000_audit_evidence_request_bells/` | Table, unique per request and person, identity trigger, RLS |
| `src/app-layer/usecases/evidence-request-bells.ts` | The only writer: get and set the caller's own bell |
| `src/app-layer/notifications/evidence-request-bells.ts` | The readers' helper |
| `src/app/api/t/[tenantSlug]/audits/evidence-requests/[requestId]/bell/route.ts` | GET / PUT, `audits.view` |
| `src/app/t/[tenantSlug]/(app)/audits/requests/_components/RequestBell.tsx` | The header button and its menu |

## Decisions

- **DEFAULT is no row, not a stored value.** Seeding a row for the people on
  a request would turn decision 69's switch off for every request at once
  (the owner chose "as today until they choose").
- **ON reaches a comment only out of draft.** A draft tells nobody but its
  requesters, and it is read only by fieldwork, while the comment filter's read
  rule asks only `audits.view` and does not know the request's status. A
  fieldwork colleague may switch a draft's bell on; it starts ringing once the
  request is sent.
- **OFF silences the failed release too.** "Nothing from this request" is
  the rule; the scheduler who muted a request chose that.
- **The writer refuses an API key, a Client and an External auditor by
  name.** The reader drops their rows anyway, so a row written around the
  writer changes nothing.
- **A muted request still emails.** The bell is the bell: the opening email,
  the client emails and the digests are unchanged.
