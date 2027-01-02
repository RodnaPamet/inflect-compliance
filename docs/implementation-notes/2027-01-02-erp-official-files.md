# 2027-01-02 — The files НАП and НОИ take for payroll and benefits

**Commit:** see the pull request that adds this note.

## Design

P24 stopped at a control sheet because no layout could be checked. The
authorities' documents can be read now, so ERP writes the files themselves and a
person uploads them.

```
approved record ─► what the file states ─► missing? unfit? ─► refused, by field
                                                │
 pinned layout (hash of НАП's or НОИ's own document) ─► file ─► checked against the schema
                                                │
                 ErpOfficialFile (bytes sealed, SHA-256, once) ─► downloaded ─► a person checks, signs, uploads
                                                                                  │
                                         number, then the kept protocol ◄─────────┘  only that is acceptance
```

| File | Layout | Name |
|---|---|---|
| Declaration 1 | НАП's field table of 2021 | `EMPL2021.TXT` |
| Declaration 6 | НАП's field table of 2013 | `NRA62007.TXT` |
| Employment register | `etz_employ_restrict.xsd` of June 2026 | `ETZ<ЕИК>.XML` |
| Statement of чл. 73 ал. 6 | `dec73_6_publish.xsd` of December 2024 | `SPR73_6.xml` |
| НОИ annex 9, annex 10 | `Pril9.xsd`, `Pril10.xsd` | `Pril9_DDMMYYYY_n.xml` |

## Decisions

- **The pin is the authority's bytes, not our table.** A schema is opened only
  when its stored bytes have the pinned hash; a layout published as a Word table
  is pinned by the document and by the digest of the table read from it. One
  changed field length stops every export of that layout.
- **Nobody has loaded a file into НАП's own program yet.** It is a Windows
  program and does not run here. `acceptedBy` stays null and each screen says
  the file is for checking there first.
- **What was produced is kept, never produced again.** The file is found by a
  keyed hash of what it states, so the same approved record gives the same file.
- **A change after НОИ's acceptance is its own record and its own certificate.**
  НОИ's form has a second section for it. Rewriting the first certificate would
  have told НОИ that the employer had certified something else. The employer has
  three working days from the day it learned of it, kept as `receivedOn`.
- **The register finds a contract by five fields.** НАП's table marks the
  identifier and its kind, the day the contract was signed, its ground and the
  day of the annex as the key. So a wrong name, pay or end day is corrected with
  code 1 under the same key, and only a changed key is a deletion and a new
  record.
- **Declaration 1 names people in Cyrillic capitals**, and declaration 6 takes a
  phone of digits alone. ERP transliterates no name: it says which one is
  missing.
- **A settled year is replaced only once its money is accounted for.** The next
  settlement is refused while nobody said what became of the last difference,
  and a statement is refused when somebody moved more than the year now owes,
  because НАП refuses the whole file for it.
- **No new file where ERP is not the one that files.** Writing asks the cutover
  guard for payroll, so a restored copy, or a book whose payroll is still in the
  old program, writes none. What was written before is found and downloaded.
- **НОИ's online check is not offered.** It would send health data to a new
  outside address. ERP checks the file against the published schema here, and
  the signer can use НОИ's own page.
- **One person can write and read the НОИ file.** A certificate says what
  somebody is ill with, so its file follows the mandate's signer, as the
  certificate's content always did.

## Not covered

- НОИ: a correction or deletion of a change already filed, foreign bank
  accounts, maternity sick notes, reassignment to other work, self-insured
  people. A certificate НОИ accepted before ERP wrote files is corrected and
  followed up by hand, outside ERP.
- Employment register: a change of employer, a deletion with no new record,
  several records in one file, civil servants, business trips.
- Year end: the difference on a payslip, in the bank file, the ledger or
  declaration 6 (code 9), the account of sums paid (чл. 45 ал. 4 and 5), the
  чл. 73 ал. 1 statement, income codes 102 and 103, and the relief of чл. 22ж
  from 2027. One person whose year cannot be settled blocks the statement, and
  then the accountant prepares all of it elsewhere. A payment belongs to the
  year it was paid in. Untaxed pay with no code of its own on the form is not
  stated, and the approver is told. The 2026 papers use НАП's form of 2025, in
  euro, until one for 2026 is published.

The readings no accountant has confirmed are written beside the code that uses
them.
