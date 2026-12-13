# 2026-12-13 — Inflect Business P03.1a: CRM accounts, people, leads and conversion

**Commit:** see the pull request for P03.1a.

## Design

P03 converts a prospect into a customer once, keeping the people, source,
owner, notes and history. This first part is the data model, the permissions
and the usecases, proved against the real database. It adds no route or page:
the P01 preview keeps serving the CRM pages until P03.2 replaces it.

```
CrmLead ──convert──▶ CrmAccount ◀──CrmAccountPerson──▶ CrmPerson
   │                     │                                 │
   └────────────── CrmTimelineEvent (append-only) ─────────┘
                         │
                    CrmIdentifier (company number / VAT, verified or claimed)
```

- Every table has a composite `(tenantId, id)` key and composite tenant
  foreign keys, so a row can only point at a row of its own workspace. Tenant
  isolation and CRM's RESTRICTIVE `module_visibility` policy apply to all six.
- `crmGate` asks the module gate (404 `MODULE_NOT_GRANTED`), then `assertCrm`
  one key of the `crm` domain, which `withHeldModules` already masks where CRM
  is not held. A WHO refusal writes `AUTHZ_DENIED`.
- Conversion: the lead is claimed by an `updateMany` that bumps its version
  and moves it to CONVERTED. Only the claimer goes on to create or link the
  account and person; a replay, or the loser of a race, re-reads the lead and
  returns the first result. The database backs it: the lead's conversion
  columns are final once set (trigger), and one `LEAD_CONVERTED` timeline row
  per lead (partial unique index).
- Company identifiers are normalised per jurisdiction (prefix stripped,
  separators removed). A verified one is unique per workspace, kind and
  jurisdiction (partial unique index); two workspaces may each hold the same
  company. Converting a lead whose number another account holds verified is
  refused, naming the account only if the caller can see it.
- Suggestions: verified company number first, then name similarity
  (Jaro-Winkler over `nameKey`, at least 0.85, from at most 200 candidates),
  then same address and same phone. Only records the caller can see are read.

## Files

| File | Role |
|---|---|
| `prisma/schema/crm.prisma`, `enums.prisma`, `auth.prisma` | The six models, their enums, the Tenant back-relations |
| `prisma/migrations/20261213180000_crm_accounts_people_leads/` | Tables, invariants (CHECKs, partial uniques, triggers), grants, row policies |
| `src/lib/permissions.ts`, `src/lib/modules/crm/manifest.ts` | The `crm` domain and its keys per role |
| `src/lib/security/encrypted-fields.ts` | Contact details and notes encrypted |
| `src/lib/security/person-columns.ts` | Names and contact columns kept out of the audit diff |
| `src/lib/crm/normalize.ts` | Name keys, jurisdictions, identifiers, address and phone lookup forms |
| `src/app-layer/usecases/crm/` | policy, records (shared helpers), leads, accounts, people, timeline |
| `tests/integration/crm-records.test.ts` | The conversion gate, isolation and the hardening cases |
| `tests/unit/crm/` | Normalisation, policy and record helpers |

## Decisions

- **Column names keep clear of the encryption manifest.** A manifest field
  name is encrypted on every model outside the manifest. Listing `email`,
  `phone` or `message` would have encrypted `User.email`,
  `TenantInvite.email` and `Notification.message`, so the columns are
  `emailAddress`, `phoneNumber` and `enquiry`.
- **CRM's lookup hashes have their own domain** (`crm:email:` / `crm:phone:`).
  A CRM hash never equals `User.emailHash`, so a customer's address can never
  be matched against a member's sign-in.
- **A shared mailbox is never one person.** The same address on two people is
  a suggestion, never a merge or a unique key.
- **Names fold accents on Latin letters only.** `Й` and `Ё` are letters of
  their own in Bulgarian and Russian; folding them would match different
  names.
- **The conversion foreign keys are NO ACTION, not RESTRICT.** Both tables
  cascade from Tenant, and RESTRICT is checked before the cascade reaches the
  lead, which would fail a tenant purge.
- **A private record is the keeper's alone.** It is never in another person's
  list, profile or suggestion, and only its owner changes it. Naming someone
  else as owner takes `crm.team_manage` and an active member.
- **The account and company names are person columns.** A customer is often a
  sole trader trading under their own name, and the audit trail is immutable,
  so the value stays out of the diff.
- **The timeline is append-only.** The one admitted update is a key-rotation
  sweep re-wrapping a note (`v1:`/`v2:` ciphertext to `v2:`), and `app_user`
  holds no DELETE.
