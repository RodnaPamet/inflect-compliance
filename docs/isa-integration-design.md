# International Standards on Auditing in Inflect

> **Status: living design** — how the International Standards on Auditing
> (ISAs, issued by the IAASB) reach the product, in four tracks. The **Current
> state** section is true today. The **Roadmap** section is the plan; each track
> is a sub-issue of the tracking issue, one pull request
> per step (tracking issue #6013). If the code contradicts a fact here, the code wins and the pull
> request that finds it corrects this document.

## Why the ISAs are not "a framework a tenant implements"

The ISAs bind the **auditor**, not the organisation being audited. ISA 530 tells
an auditor how to sample; it asks nothing of the client. So installing the ISAs
the way a tenant installs ISO/IEC 27001 or NIS2, as requirements its own controls
answer, would ask a tenant to implement its auditor's obligations. The ISAs reach
Inflect in four other places instead, and each is a track below:

| Track | Who it serves | What it is |
| --- | --- | --- |
| 1. Financial-audit readiness (ISA 315) | Every tenant with a financial-statement audit | An installable readiness view: what the auditor examines in the client's IT, mapped to the controls the tenant already runs |
| 2. The reliance pack (ISA 610, 500, 530, 230) | An external auditor deciding whether to rely on the auditor agent's workpapers | A section of the reliance memo and pack saying which part of a workpaper supports each evaluation |
| 3. Service organisations (ISA 402) | Every tenant whose vendors issue SOC 1 / ISAE 3402 reports | Report types and the client-side controls a report says the tenant must operate, in the vendor module |
| 4. An auditor's framework | Audit firms running engagements in Inflect | Design only, pending a product decision |

## Rules every track obeys

- **Numbers and paraphrase only** (owner decision, 2026-11-28). The ISAs are
  copyright IFAC. Inflect ships standard and paragraph numbers, short factual
  titles and its own paraphrases, exactly as the ISO/IEC 27001 and CIS libraries
  do. No requirement or application-material text is reproduced.
- **Never "conforms to".** Only an auditor applies an ISA. Product text and
  documents say a feature is "designed to support an auditor's evaluation under"
  a standard, and never that the tenant or Inflect conforms to one.
- **A readiness view is labelled as one.** Track 1's library says in its own
  description that it shows what a financial-statement auditor examines, not a
  standard the tenant complies with, and its coverage figures are read that way.
- **Mappings are guidance.** Every mapping set carries the strength vocabulary
  the library system already uses (EQUAL / SUPERSET / SUBSET / INTERSECT /
  RELATED) and our own rationale, as `docs/framework-library-system.md`
  describes.

## Current state (true today)

**Track 1 has shipped** (#6014). `src/data/libraries/isa-315-it-risk-areas.yaml`
(key `ISA315-IT-2019`) is an installable readiness view: 19 assessable areas in
four groups (the IT environment, information used in financial reporting,
general IT controls, service organisations), numbers and our own paraphrase only,
with Bulgarian text for every string (`src/data/content-i18n/bg/isa-315-it-risk-areas.json`).
Three crosswalks map it onto controls a tenant already runs:
`mappings/isa315-to-coso.yaml` (every general IT control area reaches principle
11), `isa315-to-iso27001.yaml` and `isa315-to-soc2.yaml`, graded conservatively
with no EQUAL row. It ships without a starter pack on purpose (a tenant answers
it with controls it already holds), declared bare in
`tests/guardrails/framework-starter-pack-completeness.test.ts`, and
`tests/guardrails/isa315-readiness-library.test.ts` holds its labelling, its
prose and its crosswalks.

**Track 2 has shipped** (#6016). The reliance pack's summary item carries a
`standards` block (snapshot schema version 3), built by the pure
`src/lib/agentic/audit-reliance-standards.ts`. For each of ISA 610, 500, 530
and 230 it names what the external auditor evaluates, in our own words, and the
pack fields designed to support that evaluation. It also lists the limits the
pack carries that bear on it. A unit test walks every field pointer against a
planned pack and refuses conformance wording
(`tests/unit/agentic/audit-reliance-standards.test.ts`). The pack page and the
share page render it (`RelianceSnapshotBlock`), and
`docs/agentic-audit-reliance-memo.md` describes it to the auditor. It adds no
read: the assembler already held every fact it points at.

**Track 3 has shipped** (#6017). `VendorDocumentType` carries `SOC1_TYPE1`,
`SOC1_TYPE2` and `BRIDGE_LETTER` (deploy 1, #6026), and a person can record them
(deploy 2): the API schema and `addVendorDocument` read
`RECORDABLE_VENDOR_DOCUMENT_TYPES` from `src/lib/vendor-document-types.ts`, which
includes them while `SERVICE_ORGANISATION_REPORT_TYPES_RECORDABLE` is true.
Setting it to false is the brake: new rows stop and stored ones still read.
`tests/unit/vendor-document-types.test.ts` holds the classification against the
database enum.

The client-side controls (complementary user entity controls) are recorded per
vendor in `VendorClientControl`: the report's own number, a short paraphrase
(sanitised and encrypted at rest, never pasted report text), an optional source
report of this vendor of a type in `CLIENT_CONTROL_SOURCE_DOCUMENT_TYPES` (SOC 1
Type 1 and Type 2, SOC 2; a bridge letter names none), and an optional link to
one of the workspace's own controls. The vendor page's Client controls tab
reports how many are linked to a live control; a deleted control counts as not
linked, and an empty list shows the empty state, never "covered". Writes take
`vendors.edit` (`usecases/vendor-client-controls.ts`). Deleting the control or
the report nulls only that pointer.

The report-coverage posture is the fourth signal of the vendor monitor
(`usecases/vendor-monitoring.ts`, under `checkAttestation`). The workspace's
financial year end is `Tenant.financialYearEndMonth` / `financialYearEndDay`
(both or neither, and no 29 February: CHECK `Tenant_financial_year_end_valid`),
set on the Admin page under `admin.manage` by its one writer,
`usecases/financial-year-end.ts`. A report's period is the dates typed on the
document (`validFrom` / `validTo`, asked for by the add-document form for
`REPORT_PERIOD_DOCUMENT_TYPES`), or else the latest extraction's audit period.
The pure rule `services/vendor-monitoring/report-coverage.ts` judges the last
completed financial year: a SOC 1 Type 2 whose period reaches into it, extended
by a chain of bridge letters each starting no later than the day after. A gap of
up to three months is `GAP` (MEDIUM); a longer one, or no Type 2 at all, is HIGH.
No year end set is `NOT_MEASURED`, never an assumed 31 December; a vendor with no
SOC 1 report or bridge letter is `NOT_APPLICABLE` and raises nothing. A gap
records a `REPORT_COVERAGE_GAP` posture event, and with `materializeFindings` one
finding per vendor per year (`VENDOR_REPORT_COVERAGE_GAP`); it triggers no
reassessment and no notification. The monitoring panel shows the same verdict
from the posture read.

The pieces the remaining tracks build on exist:

- **The framework library system** (`docs/framework-library-system.md`): YAML
  libraries in `src/data/libraries/`, mapping sets in
  `src/data/libraries/mappings/`, synced into every database at startup, with
  the text-hash and catalogue guardrails that hold them.
- **COSO ICF 2013 with IT general control templates**: the COSO catalogue
  fixture (`prisma/fixtures/coso-icf-2013-control-templates.json`) carries
  control templates `COSO-CA-05` to `COSO-CA-08` for access, change, operations
  and development, and `coso-to-iso27001.yaml` deliberately leaves principle 11
  thin so the detailed correspondence lives at the control level.
- **The auditor agent and its workpapers** (`docs/agentic-audit-procedures.md`):
  write-once workpapers with period, population digest, keyed sample, item
  outcomes and conclusion; internal audit's sampling review of them; and the
  reliance pack (`usecases/agent-audit-reliance.ts`) with its memo
  (`docs/agentic-audit-reliance-memo.md`).
- **Vendor documents** (`VendorDocument`, `VendorDocumentType` in
  `prisma/schema/enums.prisma`): `CONTRACT`, `SOC2`, `ISO_CERT`, `DPA`,
  `SECURITY_POLICY`, `PEN_TEST`, `OTHER`, and since #6017 the
  service-organisation report types. Each has a validity window, which for a
  report is the period it covers.
- **Audits** (`Audit`, `AuditCycle`, `AuditPack`, the auditor portal): an audit
  names the framework it assesses (`frameworkKey`); auditor accounts read packs
  shared with them. There is no engagement model for an audit firm.

## Roadmap (future direction)

### Track 1: financial-audit readiness (ISA 315), #6014 (shipped)

Shipped as described below; see Current state for what is in the repository.

ISA 315 (Revised 2019) has the auditor understand the client's IT environment,
identify the risks arising from its use of IT, and identify the general IT
controls that address them. That is what a tenant's financial auditor will test,
and tenants already ask whether their ISO or SOC 2 controls answer it.

- **A library**, `src/data/libraries/isa-315-it-risk-areas.yaml`, kind
  `INDUSTRY_STANDARD`, of roughly 12 to 15 assessable requirements, one per area
  the auditor examines: the IT environment and in-scope applications;
  information produced by the entity; access to programs and data (provisioning,
  privileged access, periodic review); program changes; IT operations (job
  scheduling, backup, incident handling); acquisition and development;
  interfaces and end-user computing; and controls operated by service
  organisations. Each carries the expected evidence and a checklist, in our own
  words.
- **Three mapping sets**: to the COSO IT general control templates, to
  ISO/IEC 27001:2022 Annex A, and to SOC 2 CC6 / CC7 / CC8. A tenant then sees
  which of its controls answer each area, and which areas none does.
- **No schema or code change.** The library sync, the text-hash guardrail and
  the catalogue-reaches-production guardrail carry it.

### Track 2: the reliance pack, #6016 (shipped)

Shipped as described below; see Current state for what is in the repository.

An external auditor deciding whether to rely on the auditor agent's workpapers
judges them against four standards. A section of the reliance memo, and a block
of the assembled pack, names for each the part of the workpaper that supports
the evaluation:

| Standard | What the auditor evaluates | What the workpaper offers |
| --- | --- | --- |
| ISA 610 | Using the work of internal audit: objectivity, competence, a systematic and disciplined approach | The auditor agent's independence rule, the owner-only procedure plans, internal audit's sampling review and its agreement rate |
| ISA 500 | Audit evidence, including information produced by the entity | The population digest, the stored hashes, and re-derivation of the population from stored rows |
| ISA 530 | Audit sampling | The keyed sampler, its seed fingerprint and epoch, and the size rule |
| ISA 230 | Audit documentation | The write-once workpaper and what it records |

The wording follows the rule above: "designed to support an auditor's
evaluation under", never "conforms to". The pack block is data the assembler
already holds; it adds no new read.

### Track 3: service organisations (ISA 402), #6017 (shipped)

Shipped as described below; see Current state for what is in the repository.

ISA 402 covers a user auditor relying on a service organisation's report
(SOC 1, or ISAE 3402 outside the US), and the controls that report says the
client must operate itself (complementary user entity controls).

- **Report types**, in two deploys because `VendorDocumentType` is a database
  enum (the rule `AI_ADMIN` followed): deploy 1 teaches every reader the new
  values (`SOC1_TYPE1`, `SOC1_TYPE2`, `BRIDGE_LETTER`) and writes none; deploy 2
  lets a person record them.
- **Client-side controls**: a per-vendor list of the controls a report names as
  the client's, each linkable to one of the tenant's own controls, so "is
  everything the service organisation relies on us for actually in place?" has
  an answer on the vendor's page.
- **Posture**: the report period's coverage and the gap to the tenant's
  financial year end feed the vendor's posture, as certificate expiry does now.

### Track 4: an auditor's framework (design only), #6018

Selling to audit firms that run engagements in Inflect is a different product:
one firm across many clients, engagement files rather than a tenant's own
controls, and the firm's own quality management standard (ISQM 1, with ISA 220
at engagement level). This track writes the design and the decisions it needs
and builds nothing until the owner chooses that direction.
