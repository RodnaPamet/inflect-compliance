# 2026-12-05 — SOC 1 report coverage of the financial year (#6017, ISA 402)

**Commit:** see the pull request "Part of #6017: SOC 1 report coverage of the financial year".

## Design

ISA 402 has a user auditor ask whether a service organisation's SOC 1 Type 2
report, extended by bridge letters, covers the client's financial year up to its
year end. The vendor monitor now asks it.

```
Tenant.financialYearEnd{Month,Day} ─┐
                                    ├─► evaluateReportCoverage (pure) ─┬─► monitor run: REPORT_COVERAGE_GAP event (+ finding, opt-in)
VendorDocument (SOC1_*, BRIDGE_LETTER)│                                 └─► posture read: reportCoverage → panel row
  validFrom/validTo, else latest     ─┘
  extraction's audit period
```

- **Year end**: two nullable `Tenant` columns, both or neither, a real month and
  a day that exists every year (CHECK `Tenant_financial_year_end_valid`). One
  writer, `usecases/financial-year-end.ts`, under `admin.manage`, audited on
  change; set on the Admin page (`FinancialYearEndSetting`).
- **Report period**: the add-document form asks for it for SOC 1, SOC 2 and
  bridge letters (`REPORT_PERIOD_DOCUMENT_TYPES`); `addVendorDocument` refuses an
  unparseable date or a start after the end. The monitor reads typed dates
  first and falls back to the latest non-failed extraction.
- **Rule**: `services/vendor-monitoring/report-coverage.ts`, pure, with no clock
  of its own; the run and the posture read both call it.
- **Signal 4** of `runVendorMonitor`, under `checkAttestation`.

## Decisions

- **No year end is "not measured", never 31 December.** Assuming a year end
  would raise or clear gaps for a year the workspace never named.
- **Applicable only to a vendor with a SOC 1 report or bridge letter.** Without
  that, every vendor would carry a HIGH "no Type 2" finding, including those
  nobody relies on for financial reporting. A SOC 2 alone does not make the
  check apply, and never extends a SOC 1.
- **The year judged is the last completed one**: the year an auditor audits. A
  year end on today's date counts as completed.
- **A report with no period counts for nothing** and is counted on the panel. A
  Type 1 never counts: it describes design on one date.
- **A bridge letter extends only from where coverage ends**: it must start no
  later than the day after (or name no start). A letter after a break extends
  nothing, because the break is the gap.
- **Three months is calendar months**, measured back from the year end, clamped
  to the month's last day. A gap ending exactly on that day is `GAP` (MEDIUM).
- **The CHECK names both columns NOT NULL in its second branch.** A CHECK passes
  when it evaluates to NULL, so without them a month with a NULL day was
  accepted. The integration test found this before the migration shipped.
- **One finding per vendor per year, one event per distinct gap.** The event's
  fingerprint carries the grade and the covered date, so a new report or bridge
  letter that changes the gap records a new event; the finding's `sourceRef`
  carries only the vendor and the year end, so it is raised once. Nothing closes
  it automatically, as with the other monitor findings: a person closes it once
  the bridge letter is in.
- **No reassessment, no notification.** A coverage gap is a question for the
  audit file, not a change in the vendor's security posture; it rides the
  timeline and, when opted in, a finding.
