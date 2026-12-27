# 2026-12-22: Corporate tax return and SAF-T filings (Inflect Business P19)

**Commit:** see the pull request that adds this note.

## Design

Inflect prepares the annual return's figures and the SAF-T file from closed
books, has another person approve the exact bytes, and records what a person did
with them at НАП. Inflect itself sends nothing.

```
ErpFilingScope   does this company file it, from when: stated by one, decided by another
   ▼
P18's frozen close (a locked month or year) + tax facts, entries, SAF-T profile and codes
   ▼
ErpFilingPacket  BUILDING → DRAFT → PENDING_APPROVAL → APPROVED
   │               built in bounded steps; one sourceHash, one contentHash, one packetHash
   │               any moved source → INVALIDATED;  a person may close it → WITHDRAWN
   ▼
ErpFilingAttempt READY → DISPATCHING → RECEIVED → ACCEPTED | REJECTED
                   DISPATCHING → UNKNOWN (never repeated);  → NOT_SENT on evidence
   ▼
ErpFilingObligation  the P14 register keeps the filing, its first handoff and number
```

**Packets.** One engine (`usecases/erp/filing/packets.ts`) serves both filings.
A service gives it a build step, a source hash and its own refusals. A packet is
frozen once built. `contentHash` covers the contract, service, period, content
and the hash of every file. `packetHash` adds the sources, the rules' version
and hash, the findings and the accepted warnings. The sources are hashed again
at each build step, at submission, approval, attempt and handoff. A change
closes the packet as INVALIDATED, commits that, and then answers 409.

**Approval.** It names the content hash and every warning by code. No blocker
may stand. The latest accountant's review of the exact rules (version and hash)
must be an approval. The approver is not the preparer, the submitter, or
anybody whose statement the packet repeats, unless the workspace OWNER allowed
one person for this book. Then the record is marked `approvedAlone` for good.

**Attempts.** The handoff is committed as DISPATCHING before anything leaves.
The person takes the file to НАП's portal, signs it there with their own
signature, and records what the portal said. A receipt is an incoming number and
no more: acceptance is a separate step that needs НАП's notice and its hash. An
attempt with no answer after 24 hours reads UNKNOWN and holds the filing until
somebody records, with evidence, what the portal shows.

**Corporate tax** (`lib/erp/cit`). A dated ruleset per tax year and one pure
computation over the rows of form 1010. Rows come from the frozen close, the
asset register, and entries a person states with a reference and a hash of the
proof. An estimate works from December's frozen close and names the tax entry
that closing needs; it books nothing. A packet needs the year locked, and the
tax in the books must equal the tax due. The result is a working schedule as
JSON and CSV. It is not НАП's own form file.

**SAF-T** (`lib/erp/saft`). A monthly file, an annual file for fixed assets and
an on-demand file for stock, in format 1.0.3. The build reads twice. The first
pass finds gaps and ties each section to the frozen close, sales documents,
bills, the VAT return and the asset register, and nothing is written while a
blocker stands. The second writes the file in bounded pieces. The last step
joins them and runs a separate validator, which shares no code with the exporter
and checks the file against the published schema and our own list of rules.

**Calendar.** `/erp/filings` shows VAT, VIES, corporate tax and SAF-T in one
list with deadlines, positions and the next step. Periods nobody has decided on
are listed too.

## Tables and lock order

`erp-filing.prisma`, one migration, eleven tables. Every write takes the book's
lock first (`erp-book:<id>`, `lockTaxBook`). `app_user` has no DELETE on any of
them, and the tenant purge keeps them with the book.

| Table | Holds |
|---|---|
| `ErpFilingScope`, `ErpFilingApproverSetting` | whether a filing applies; whether one person may approve |
| `ErpCitYear`, `ErpCitEntry` | a tax year's stated facts; adjustments, losses and advances |
| `ErpSaftProfile`, `ErpSaftParty`, `ErpSaftMapping` | company details, partner details, НАП codes |
| `ErpFilingPacket`, `ErpFilingPacketPart` | a prepared filing and its bytes |
| `ErpFilingAttempt`, `ErpFilingAttemptEvent` | one submission and each step of it |

Encrypted: `citExplanation`, `saftProfileJson`, `saftPartyJson`,
`filingPartBase64`.

## API

Under `/api/t/:slug/erp/filings`: `calendar`, `scope`, `approver-setting`,
`rules`, `packets`, `attempts`, `corporate-tax` and `saft`. Every write is a
person's, never a key's. The keys are in the `erp_accounting` domain: preparing
takes `accounting_manage`; approving, reviewing the rules and deciding a position
take `accounting_approve`; stating a position and every submission step take
`filings_manage`.

## Files

| Where | Role |
|---|---|
| `src/lib/erp/filing/` | states, calendar, scope rules, the two brakes |
| `src/lib/erp/cit/`, `src/lib/erp/saft/` | the tax rules and computation; the exporter |
| `src/lib/erp/saft/schema/`, `src/lib/erp/saft/validator/` | the published schema with its provenance; the independent checker |
| `src/app-layer/usecases/erp/{filing,cit,saft}/` | packets, attempts, register, builds |
| `src/app/t/[tenantSlug]/(app)/erp/filings/` | calendar, corporate tax and SAF-T screens |

## Decisions

- **U11 and U17 stay open, and the code says so.** `SAFT_VALIDATOR_STATUS` is
  `UNRESOLVED`: a file may be prepared, checked, approved and downloaded for
  НАП's test service, and its handoff is refused. `ERP_FILING_DISPATCH_ACTIVE`
  is false, so every handoff is refused, and `approvedTransportFor` answers
  `null` for every service. A pass of our validator is not НАП's acceptance.
- **Each service has its own adapter.** VAT, corporate tax and SAF-T have
  separate channels at НАП. Evidence about one is not evidence about another.
- **Unknown is never repeated.** A second request could file twice. A mistyped
  receipt is withdrawn with evidence, and its number stays in the history.
- **No signing key, PIN or portal password** is asked for or stored. A person
  records hashes of the signed file, the timestamp and the notice.
- **Rules propose, people decide.** The cohort rules suggest whether SAF-T
  applies. One person states it with proof, another decides. Only an adviser's
  opinion may stand against the rules.
- **The frozen close is the only source of figures.** Accounts are classified
  from the frozen month's own lines, not from today's chart.
- **A later correction is a new revision.** Until the deadline it replaces the
  earlier one. The annual return has one correction by 30 September. After that
  the packet holds the figures for a written notice, and no attempt is made
  from it. The basis is worked out again at approval, attempt and handoff.
- **The schema's bytes are never edited.** The published file has one malformed
  namespace declaration. It is repaired in memory, after the hash is checked.
- **A finding stores a code and a place, never the text it found.** The file
  names people, and findings are read more widely than the file.
- **The one-person setting is separate** from VAT's and from the close's.

## Assumed, for an accountant to confirm

All three tax rulesets and the SAF-T rules are `NOT_REVIEWED`, so no packet is
approved until an accountant's review of the exact rules is recorded.

1. The 2026 annual form is not published. Its handoff is refused
   (`ERP_CIT_FORM_NOT_PUBLISHED`), and the 2025 row numbers are from a secondary
   source.
2. The rows for provisions, unused leave, donations and other impairments.
3. A loss that was not elected in the first profitable year is lost.
4. SAF-T cohorts 2 to 5 rest on secondary sources. Cohort 1 is confirmed.
5. The first-year free correction of a monthly SAF-T file is given for every
   month of 2026 to 2030 when a correction is prepared. A rejection's own
   deadline uses the cohort year in the position decision.
6. The asset register charges tax depreciation in the month of a disposal. Our
   reading of the law is that the month carries none. The return warns
   (`CIT_DISPOSAL_MONTH_CHARGED`) and does not change the figure.
7. The register's cap for a car is 25%. The 50% for an electric car from 2026
   is in the tax ruleset, and the register still refuses it.
8. The 2027 excess-profit levy is not computed.

## Not built

- Any transmission to НАП, and НАП's own import file for the annual return.
- The on-demand SAF-T file for stock, refused (`ERP_SAFT_STOCK_SOURCE_MISSING`)
  until a reconciled stock source exists.
- Forms 1020 and 1050, and the taxes on expenses beside the return.

## Risk assessment

**Class: SIGNIFICANT** (a migration). The tables are new and empty on arrival.
The migration also touches the P14 register: corporate tax and SAF-T filings
follow a scope decision, and НАП's incoming numbers stay unique across VAT and
these filings. What to watch: attempts that read UNKNOWN, and packets
INVALIDATED again and again for one period.

## Rollback

- **Stop preparing and approving:** set `ERP_TAX_PACKAGES_ACTIVE` to false. VAT
  packages pause with it. Recording an outcome goes on.
- **Stop handoffs:** already stopped. `ERP_FILING_DISPATCH_ACTIVE` in
  `src/lib/erp/filing/brake.ts` stays false.
- **The code:** redeploy the earlier image. The tables stay, as records to keep.
