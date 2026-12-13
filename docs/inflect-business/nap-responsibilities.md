# НАП responsibilities and submission claims

> **Status: living design** — P00's НАП check: who is responsible for what in a
> Bulgarian filing, and how strong the evidence is for each direct-submission
> claim. Nothing here contacts a live service or holds a signing credential,
> and every direct channel is off. See "Current state (true today)" and
> "Roadmap (future direction)".

НАП is Bulgaria's National Revenue Agency. Inflect holds no НАП connection,
credential or filing code today.

## Current state (true today)

### Four responsibilities, kept apart

One person or company can hold several of these, but Inflect records each
separately, because each one carries its own authority, evidence and failure.

| Responsibility | Who it is | What Inflect records | What Inflect never does |
|---|---|---|---|
| **Taxpayer** | The legal entity the obligation belongs to (its ЕИК). One per workspace (one legal entity per workspace). | Entity identifier, the obligations that apply to it, periods, due dates | Infer an obligation from an invoice alone |
| **Issuer** | Whoever issues a legal sales document (invoice, fiscal receipt, credit note) and allocates its number. Until the P27 cutover this is the external issuer or accountant. | The issuer of each document and its series, so one number has one issuer | Allocate a real fiscal or invoice number in a rehearsal, or switch issuer after a timeout |
| **Filer** | The person authorized to submit for the taxpayer: the taxpayer's representative or an accountant holding a mandate, signing with a qualified electronic signature (КЕП). | Representative, service, taxpayer scope, channel, expiry, a reference to the secret, last check | Hold the signer's private key, PIN or portal password; let an application role stand in for a mandate |
| **Outlet** | Where a sale happens for fiscal purposes: a shop, an e-shop, a till or a device, with its payment rail and delivery method. | Outlet, payment mechanism, delivery, receipt responsibility, shop identifier | Treat settlement as fiscal evidence, or enable a sales channel before its regime is classified |

An application role (OWNER, ADMIN, a bookkeeper) is none of these. A filer's
authority is the agency's mandate, checked at signing and again immediately
before dispatch.

### Direct submission claims, classified by evidence

| Claim | Evidence | Class | Direct activation |
|---|---|---|---|
| НАП offers system-to-system API access, with an API key requested under КЕП, shown once and valid at most 365 days | Agency API page (E32) | **Officially stated**; contract not verified | OFF |
| Д1 (service №340) and Д6 (service №1937) can be filed by API | Agency API page (E32) | **Officially listed**; transport contract, codes, testing route and result lookup not verified | OFF |
| VAT returns and registers can be filed directly | A third party's product page only | **Third-party claim**; not established for Inflect | OFF |
| Employment records (ЕТЗ) can be filed directly | A third party's product page; the agency API page names older employment events only | **Unknown**: the current ЕТЗ interface is not established | OFF |
| SAF-T has an API | The agency's SAF-T format annex | **Officially specified**; contract, envelope and activation not verified | OFF |
| A commercial invoice establishes fiscal treatment | Agency sale-documents guidance (E35) says receipt duties vary by payment mechanism and exception | **Refuted** as a general rule | Not applicable |

Every row stays OFF until an authorized representative has verified test
evidence for that service and the recovery drill has been run. A public
listing supports planning only.

## Roadmap (future direction)

| Phase | Builds | Gate |
|---|---|---|
| P14 | The filing register, access enrolment and rotation (references only, secrets in a vault) | Request, expiry and revocation drill with fixtures |
| P16, P25 | Outlet classification before any sales channel | Reviewed sales examples, or the channel stays blocked |
| P17, P19, P22, P24 | Prepared packets for VAT, annual tax, SAF-T, ЕТЗ, Д1 and Д6 | Per-service readiness checklist in the planning pack, all OFF until signed off |
| P27 | Deadline rehearsal with an API timeout and a lost mandate | No repeat submission until the first outcome is known |
