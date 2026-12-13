# Inflect Business journeys

> **Status: living design** — P00.2's comparison of the two published sales
> journeys, and the standalone CRM journeys used as acceptance references. No
> CRM or ERP journey is built. See "Current state (true today)" for what the
> evidence shows, and "Roadmap (future direction)" for where each journey
> lands.

## Current state (true today)

### Two published versions of lead to invoice

Two public references describe the journey a Bulgarian small business expects.
They disagree on one step.

| | Short demo (E01) | Product guide (E04) |
|---|---|---|
| Source | Public interactive demo at nula.bg/smart-crm | Official product article, section 12 |
| Steps | Lead → Customer → Offer → Invoice | Lead → Customer → Offer → **Order confirmation** → Invoice |
| What was observed | The €4,800 amount carried through all four steps; the customer showed an identifier, the offer a template, the invoice an accounting entry | The guide states the order step in prose |
| What was not tested | Posting, persistence, signed-in role views | Whether the order is mandatory or optional |

The demo also showed a five-column deal board whose totals stayed consistent
when a deal moved (E02), and menus listing offers, orders, stock documents,
tasks, mail and calendar, campaigns, templates and lists (E03). These are a
vendor's examples, not a contract for Inflect.

### Two questions stay open

| Id | Question | Owner and phase | Fallback until answered |
|---|---|---|---|
| U01 | Which views and actions does a signed-in role have? | Product, P00 | Keep the reference labelled public. Ship only permissions Inflect defines itself. |
| U02 | Is a sales order mandatory before invoicing? | Finance, P06 | Offer a manual handoff and require finance review. Block any automatic bypass. |

U01 is P00's own question. It cannot be closed from public material: it needs
a redacted signed-in walkthrough (menu, contact detail, quote actions, plan
settings) recorded with the role and the disabled controls. It stays open, and
nothing in P00 depends on its answer because every permission is defined
afresh.

### What the plan assumes about the business

- One legal entity per workspace, with its own identifier, series and books.
- Bulgarian and English, from the same message files as the rest of Inflect.
- EUR as the functional currency.
- External books until a reconciled P27 cutover: before then an offer or
  direct sale ends at an external issuer or accountant, whose number and
  status stay authoritative.

## The standalone CRM journeys (E29)

groovy.one's agency CRM roadmap (pinned at `8e8b5da`, unchanged at the time of
writing) is an independent product. Its non-video workflows are acceptance
references for Inflect's CRM; its code, data and release cycle stay separate,
and nothing is copied from it.

| groovy.one phase | Journey | Inflect Business phase | Acceptance reference |
|---|---|---|---|
| P00, UI01, P01, F01 | Shell, themes, tenant switcher, scoped grants | P00–P02 | Revoke one assignment; the other stays usable on desktop and phone |
| P02 | People, companies, consent, imports | P03 | Replaying an intake gives one owner, one lead, an unchanged consent record |
| P03 | Opportunity board and daily work | P04–P05 | Keyboard and pointer moves record the same transition |
| P04 | Versioned lead forms and assignment | P03 | A repeat submission does not create a second lead |
| P05, P06 | Shared inbox, availability and booking | P08 | Two racing bookings resolve to one; private messages stay private after a revocation |
| P07–P09 | Versioned automations, client templates, reporting | P11, P13 | Reapplying a template keeps local changes or reports a conflict |
| P10 | Migration and integration API | P03, P13 | Counts, owners and amounts reconcile across repeat imports |
| P11 | Forms, campaign email, feedback, consent | P03, P09 | Opt-outs and feedback are tracked by campaign |
| P12 | Quotes, invoices and collection | P06–P07, P14–P16, P20–P21 | An external issuer until P27; a duplicate payment notice cannot settle twice |
| P13–P14 | Plans, seats, branding, release | P12–P13, P27 | Tenant branding cannot change authentication, sender ownership or another tenant |
| P15 | Optional inbox AI drafts | P08 follow-on | Visible-thread context only, human acceptance, no automatic send |

### Excluded: video creation (E30)

groovy.one's V01 and V02 phases, and the video-only steps of its other phases
(for example P09's live-video canary), belong to groovy.one. Inflect Business carries none of them:

- video generation and its provider adapters and accounts;
- credit quotes, reservations and settlement;
- render jobs and their polling;
- the media library, creative review and approvals;
- publishing generated video to channels.

Ordinary campaigns, email templates and document attachments stay in scope.
The P00 review checks that no route, job, environment variable, dependency or
migration for any of the above enters this repository.

## Roadmap (future direction)

| Journey | Lands in | First proof |
|---|---|---|
| Lead → customer → offer → external invoice | P03–P07, P13 | CRM-only release with external books |
| Offer → order → invoice (if U02 says the order is required) | P06 | Finance review of an approved test flow |
| Direct sale, receipt, settlement, close without CRM | P14–P21, P27 | ERP-only release with CRM off |
| Accepted offer handed to ERP once | P10, P13 | Intent contract tests with each grant revoked |
