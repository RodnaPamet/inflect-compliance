/**
 * Roadmap-7 PR-4 — FilterToolbar coverage ratchet.
 *
 * Heavy entity-level list pages — Risks, Vendors, Audits, Frameworks
 * (templates), Tasks, Evidence, Controls — wear `<FilterToolbar>` so
 * search, faceted filters, view-toggle, and primary action sit in
 * the same order, with the same spacing, on every page. New pages
 * mounting `<DataTable>` should reach for `<FilterToolbar>` before
 * inventing their own toolbar chrome.
 *
 * The ratchet enforces that any file mounting `<DataTable>` either
 * also mounts `<FilterToolbar>` OR appears in EXEMPTIONS with a
 * written reason describing why the page legitimately doesn't need
 * faceted filters. Today's exemption list captures the empirical
 * pattern after surveying production: cross-tenant read-only
 * aggregation tables, admin sub-pages with one fixed entity-type
 * and inline controls, wizards, dashboard composites, and detail-
 * tab sub-tables.
 *
 * The direction of travel: this list shrinks as pages organically
 * gain faceted filtering. New pages added to the codebase should
 * either mount FilterToolbar or land in this list with reasoning —
 * never bypass silently.
 */
import * as fs from "fs";
import * as path from "path";

import { codeOf } from "../helpers/source-blocks";

const ROOT = path.resolve(__dirname, "../..");
const SCAN_DIR = "src/app";

const EXEMPT_DIR_NAMES = new Set<string>([
    "node_modules",
    "__tests__",
    "__mocks__",
]);
const EXEMPT_FILE_PATTERNS: RegExp[] = [
    /\.test\.tsx?$/,
    /\.spec\.tsx?$/,
    /\.stories\.tsx?$/,
];

/**
 * Files mounting `<DataTable>` without `<FilterToolbar>`. Each entry
 * documents the structural reason the page doesn't need (or doesn't
 * yet have) faceted filters. PRs that ADD a new entry must carry a
 * non-trivial reason in this map; the ratchet validates the reason
 * length to stop hand-waved exemptions.
 */
const EXEMPTIONS: Record<string, string> = {
    "src/app/t/[tenantSlug]/(app)/admin/integrations/[connectionId]/LegacyAccessMappingCard.tsx":
        "a column-mapping editor on a connection detail page: a fixed, short list of columns the far end declares, not a filterable or user-configurable dataset",
    "src/app/t/[tenantSlug]/(app)/admin/integrations/[connectionId]/IntegrationPassportCard.tsx":
        "the integration passport of ONE connection on its detail page: four sub-tables that are fields of one record (pinned tools, granted agents, pairings, parameter sets), each short and read whole, not a filterable dataset",

    "src/app/t/[tenantSlug]/(app)/admin/vendor-assessment-reviews/VendorAssessmentReviewsQueueClient.tsx":
        "Cross-vendor review queue — an admin aggregation of submitted/reviewed/closed assessments across all vendors, ordered by review priority; inline status is the only facet and the set is bounded, so it uses sort + row click-through rather than the faceted FilterToolbar.",
    "src/app/org/[orgSlug]/(app)/FirmDashboardClient.tsx":
        "Firm dashboard composite (Infleqt Audit 4b) — totals above one row per client, a cross-tenant read-only aggregation already narrowed to the clients the reader may see and ordered most overdue first; there is nothing to facet.",
    "src/app/org/[orgSlug]/(app)/initiatives/InitiativesClient.tsx":
        "Org-level portfolio programme list — cross-tenant initiative records with sort + row click-through, no per-tenant faceted filters at the portfolio tier.",
    "src/app/org/[orgSlug]/(app)/initiatives/[initiativeId]/InitiativeDetailClient.tsx":
        "Detail-page linked-work sub-table — not a filterable list surface; the parent detail owns the chrome.",
    "src/app/t/[tenantSlug]/(app)/frameworks/[frameworkKey]/readiness/Nis2ReadinessClient.tsx":
        "NIS2 readiness results view — derived score + prioritized gap tables (sorted by priority); not a faceted-filter list surface.",
    "src/app/t/[tenantSlug]/(app)/assets/[id]/page.tsx":
        "Detail-page Vulnerabilities sub-table (asset 360° view) — the CVE list for one asset; EntityDetailLayout owns the chrome, not a faceted-filter list surface.",
    "src/app/t/[tenantSlug]/(app)/audits/nis2-gap/Nis2GapLifecycleClient.tsx":
        "NIS2 gap-lifecycle surface — run-history + prioritized-gap sub-tables on a multi-section detail view (KPIs + trend + radar + propose-not-commit review); not a faceted-filter list.",
    "src/app/t/[tenantSlug]/(app)/admin/identity-joiner-passes/JoinerPassesClient.tsx":
        "Joiner pass report — a master/detail pair (the passes a tenant has run, capped by the read, plus the selected pass’s per-starter decisions). The whole point is reading every pass in the seven-day window, so a facet that hides one is a facet that hides evidence; the list is already bounded and ordered most-recent-first.",
    "src/app/t/[tenantSlug]/(app)/admin/identity-joiner-passes/DepartmentMapSection.tsx":
        "The joiner's department map — one rule per department and the fallback group, a short configuration list an owner reads whole before widening the ladder. A facet that hid a department would hide the rule a new starter is placed by.",
    "src/app/t/[tenantSlug]/(app)/admin/identity-write-journal/JournalClient.tsx":
        "Identity write journal — an unsettled backlog above a bounded history. The backlog is the section that asks somebody to act and is short by construction (only writes that never reported an outcome reach it); faceting it would let an operator hide the very rows that need looking at. The history is capped at 100 by the read and ordered most-recent-first, and the endpoint already takes a provider scope for the one narrowing that makes sense.",
    "src/app/t/[tenantSlug]/(app)/admin/identity-leaver-passes/LeaverPassesClient.tsx":
        "Dry-run leaver-pass report — a master/detail pair (the passes a tenant has run, capped at 100 by the read, plus the selected pass's decisions). The whole point is reading every pass in the seven-day window, so a facet that hides one is a facet that hides evidence; the list is already bounded and ordered most-recent-first.",
    // ── Cross-tenant read-only aggregation views (org-level) ──
    // These render a portfolio of tenant-scoped data without the
    // per-tenant filtering surface that FilterToolbar provides.
    // Sort + cursor pagination is the entire interaction surface.
    "src/app/org/[orgSlug]/(app)/audit/AuditLogTable.tsx":
        "Org-level audit log — a chronological, server-paged, append-only view with load-more and ONE server-side action filter (a Combobox passing the API's `action`, #4849). Faceted client-side filtering does not fit a log read page by page.",
    "src/app/org/[orgSlug]/(app)/controls/ControlsTable.tsx":
        "Org-level non-performing controls digest — fixed scope (status != IMPLEMENTED) + sort, no per-tenant facets.",
    "src/app/org/[orgSlug]/(app)/evidence/EvidenceTable.tsx":
        "Org-level overdue-evidence digest — fixed scope (review past due) + sort, no per-tenant facets.",
    "src/app/org/[orgSlug]/(app)/members/MembersTable.tsx":
        "Org-level membership list — small aggregate with sort, faceted filtering not yet a need at this scale.",
    "src/app/org/[orgSlug]/(app)/risks/RisksTable.tsx":
        "Org-level critical-risk digest — fixed scope (severity >= HIGH) + sort.",
    "src/app/org/[orgSlug]/(app)/tenants/TenantsTable.tsx":
        "Org-level tenant health roll-up — fixed scope, no faceted filtering at portfolio tier.",
    "src/app/org/[orgSlug]/(app)/tenants/ClientsTable.tsx":
        "An audit firm's client list (Infleqt Audit 1a) — the TenantsTable's sibling at the same tier: one fixed scope, newest first, no facets to filter on.",

    // ── Admin sub-pages with one fixed entity-type ──
    // Each surface owns a small fixed entity list with inline
    // controls (toggle / revoke / archive) baked into the page chrome.
    // FilterToolbar is overkill — the entity volume sits in the
    // dozens, not the thousands.
    // R13-PR10 — audit log moved out of the admin landing into
    // its own `/admin/audit-log` page; AdminClient.tsx was
    // deleted. The exemption follows the audit log to the new
    // sub-component.
    "src/app/t/[tenantSlug]/(app)/admin/audit-log/AuditLogClient.tsx":
        "Chronological audit log bound to one tenant — not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/admin/api-keys/page.tsx":
        "API keys admin — small fixed list (typical: <20) with inline create + revoke controls.",
    "src/app/t/[tenantSlug]/(app)/admin/billing/BillingEventLog.tsx":
        "Detail-tab sub-table inside the billing page — chronological event log with fixed scope.",
    "src/app/t/[tenantSlug]/(app)/admin/integrations/ConnectionHealthPanel.tsx":
        "GAP-3 freshness sub-panel inside the (exempt) integrations page — read-only per-connection health table, no faceting.",
    "src/app/t/[tenantSlug]/(app)/admin/rbac/MembersTable.tsx":
        "Members sub-table on the RBAC admin dashboard — fixed list of tenant memberships with no faceting (members admin owns the writes; RBAC is read-only matrix).",
    "src/app/t/[tenantSlug]/(app)/access-reviews/[reviewId]/AccessReviewDetailClient.tsx":
        "Detail-page roster sub-table — fixed scope (decisions in this campaign) with inline per-row decision controls; not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/audits/nis2-gap/external/[assessmentId]/ExternalAssessmentDetailClient.tsx":
        "Detail-page files sub-table (#6287) — fixed scope (the files of one external NIS2 assessment, at most 500); not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/audits/nis2-gap/external/[assessmentId]/ExternalEvaluationPanel.tsx":
        "Detail-page evaluation sub-table (#6288) — fixed scope (one run's draft verdicts, one per gap question, at most 200); not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/vendors/[vendorId]/_components/VendorClientControlsPanel.tsx":
        "Detail-page client-side controls sub-table (#6017) — fixed scope (the controls one vendor's SOC report relies on the client for, at most 200); not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/vendors/[vendorId]/page.tsx":
        "Detail-page documents sub-table (R11-PR7) — fixed scope (documents attached to this one vendor); not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/crm/accounts/[accountId]/AccountProfileClient.tsx":
        "Detail-page People sub-table (Inflect Business P03.2b) — fixed scope (the people linked to one CRM account, at most 200); not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/crm/imports/[importId]/ImportRowsPanel.tsx":
        "Detail-page rows sub-table of one CRM import (Inflect Business P03.3c) — one status filter read by the server; not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/crm/imports/[importId]/ImportKeptPanel.tsx":
        "Detail-page sub-table (Inflect Business P03.3c) — the records one CRM import reversal kept; fixed scope, not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/crm/reports/MetricRecords.tsx":
        "Dashboard drill-down sub-table (Inflect Business P11.2) — the records one CRM sales figure counts, read under the report's own filters above it; not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/erp/bank/accounts/[bankAccountId]/BankAccountTables.tsx":
        "Detail-page sub-tables (Inflect Business P20.3c) — fixed scope (one ERP bank account's statements, outstanding items and checkpoints, in the server's order); not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/erp/payments/[batchId]/LinesPanel.tsx":
        "Detail-page payments sub-table (Inflect Business P21.4) — fixed scope (the payments of one ERP batch, at most 200, in their order in the batch); not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/erp/cash/ForecastTables.tsx":
        "Dashboard sub-tables (Inflect Business P21.4) — fixed scope (one currency's holdings, and its days ahead in date order with a running balance, which a filter would break); not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/erp/journals/[journalId]/JournalLinesTable.tsx":
        "Detail-page lines sub-table (Inflect Business P15.3b) — fixed scope (the lines of one ERP journal, at most 200, in line order); not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/erp/ledger/accounts/[accountId]/AccountLedgerTable.tsx":
        "Detail-page ledger sub-table (Inflect Business P15.3b) — fixed scope (one account's posted lines in the window the URL names, in ledger order with a running balance, which a filter would break); not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/erp/assets/BatchSheet.tsx":
        "Side-sheet sub-table (Inflect Business P18) — fixed scope (the lines of one ERP depreciation batch, read whole for the month beside the list); not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/erp/assets/[assetId]/AssetSchedule.tsx":
        "Detail-page sub-table (Inflect Business P18) — fixed scope (one component's posted and coming months, in month order); not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/erp/migration/[packId]/PackRows.tsx":
        "Detail-page sub-table (Inflect Business P27) — the rows of one set of records, narrowed by its own kind and state choices beside the table.",
    "src/app/t/[tenantSlug]/(app)/erp/parallel/[runId]/DifferencesTable.tsx":
        "Detail-page sub-table (Inflect Business P27) — fixed scope (the differences of one trial month, all of which need an answer); not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/erp/parallel/[runId]/FiguresSheet.tsx":
        "Side-sheet sub-table (Inflect Business P27) — fixed scope (the lines of one comparison, the two sides beside each other); not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/erp/close/[runId]/RunEntries.tsx":
        "Detail-page sub-table (Inflect Business P18) — fixed scope (the closing entries of one ERP month close, a handful each, newest first); not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/erp/close/[runId]/SnapshotSheet.tsx":
        "Side-sheet sub-table (Inflect Business P18) — fixed scope (the trial balance one ERP close froze, in account order); not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/erp/financial-statements/[setId]/BridgePanel.tsx":
        "Detail-page sub-table (Inflect Business P18) — fixed scope (each line's way from the figure filed to the figure shown, in statement order); not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/erp/financial-statements/[setId]/ChecksPanel.tsx":
        "Detail-page sub-table (Inflect Business P18) — fixed scope (the accounts of one ERP statement set that no line takes); not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/erp/financial-statements/[setId]/DifferencesPanel.tsx":
        "Detail-page sub-table (Inflect Business P18) — fixed scope (the lines one ERP statement revision changed, in statement order); not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/erp/financial-statements/[setId]/EquityTable.tsx":
        "Detail-page sub-table (Inflect Business P18) — fixed scope (the rows of one ERP statement of changes in equity, in the layout's order); not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/erp/financial-statements/[setId]/StatementTable.tsx":
        "Detail-page sub-table (Inflect Business P18) — fixed scope (the lines of one ERP statement, in the layout's order, which a filter would break); not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/erp/stock-reconciliation/ItemsTable.tsx":
        "Section of the ERP stock check (Inflect Business P26) — every item of the month and account the page's own filters above name; a filter of its own would narrow what the headline counts.",
    "src/app/t/[tenantSlug]/(app)/erp/stock-reconciliation/MonthTables.tsx":
        "Section of the ERP stock check (Inflect Business P26) — one row per stock account and the few documents still waiting, for the month the page's own filters above name; not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/crm/quotes/QuoteLinesTable.tsx":
        "Detail-page lines sub-table (Inflect Business P06.3c) — fixed scope (the stored lines of one quote revision, at most 100, in the order they were priced); not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/erp/hr/attendance/MonthLinesTable.tsx":
        "Attendance month sub-table (Inflect Business P22.3) — fixed scope (the lines of one month's payroll preview, read whole before approval); not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/erp/hr/attendance/OvertimePeopleTable.tsx":
        "Attendance month sub-table (Inflect Business P32.4) — fixed scope (everybody with overtime in one month, answered for before approval); not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/erp/hr/attendance/OvertimeYear.tsx":
        "Overtime book sub-table (Inflect Business P32.4) — fixed scope (everybody's overtime of one year, which the labour inspectorate's report needs whole); not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/erp/hr/payroll/[runId]/PeoplePanel.tsx":
        "Detail-page sub-table (Inflect Business P23) — fixed scope (the people of one pay run, whose totals above cover all of them); not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/erp/hr/declarations/[declarationId]/RecordsPanel.tsx":
        "Detail-page sub-table (Inflect Business P24) — fixed scope (the records of one declaration, whose totals cover all of them); not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/erp/hr/payroll/year/YearView.tsx":
        "Year sub-table (Inflect Business P32.3) — fixed scope (everybody paid in one year, whom the yearly statement needs whole); not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/erp/hr/declarations/month/MonthPeople.tsx":
        "Month sub-table (Inflect Business P24) — fixed scope (the people of one month, compared whole with payroll above); not a faceted-filter surface.",
    // B4 (2026-06-07): the controls DETAIL page no longer has a DataTable —
    // the legacy 'Control tasks' sub-table was removed when the Tasks tab
    // was aligned to Asset/Risk (a single LinkedTasksPanel). It's no longer
    // a DataTable surface, so it drops out of this exemption list.
    "src/components/controls-shared/EvidenceSubTable.tsx":
        "Detail-page evidence sub-table (R10-PR3 follow-up) — fixed scope (evidence links + direct evidence for this one control) with per-row unlink action; not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/controls/[controlId]/_tabs/ControlMappingsTab.tsx":
        "Detail-page mappings sub-table (R10-PR3 follow-up) — fixed scope (framework mappings for this one control) with per-row unmap action; not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/controls/[controlId]/_tabs/ControlChecksTab.tsx":
        "Detail-page automated-checks history sub-table (PR-1) — fixed scope (IntegrationExecution rows for this one control); not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/tasks/[taskId]/page.tsx":
        "Detail-page links sub-table (R11-PR8) — fixed scope (cross-links from this one task); not a faceted-filter surface.",
    "src/app/t/[tenantSlug]/(app)/admin/integrations/page.tsx":
        "Integrations admin — small fixed catalogue with inline toggle controls.",
    "src/app/t/[tenantSlug]/(app)/admin/integrations/[connectionId]/page.tsx":
        "Integrations admin sub-page — one connection's check-run history with an inline Sync-now control; not a faceted surface.",
    // The synced-identity roster was exempt here on the grounds that it is
    // "bounded per-tenant". It is not: a directory sync stores up to 5000
    // accounts per connection and the roster route caps its response at 500,
    // which is why that page has rendered a truncation warning since #2412.
    // The two claims could not both be true, and the cap was the one backed by
    // code. #2418 gave the route server-side search + a provider facet and the
    // page a real <FilterToolbar>, so the entry is gone rather than reworded.
    "src/app/t/[tenantSlug]/(app)/admin/members/page.tsx":
        "Members admin — single tenant's roster with inline role + invite controls; faceting belongs to the org-level view.",
    "src/app/t/[tenantSlug]/(app)/admin/members/ClientPeopleSection.tsx":
        "Sub-table — the Client people section stacked on the Members page (Infleqt Audit 2c): a client company's few people, with an inline level control.",
    "src/app/t/[tenantSlug]/(app)/admin/notifications/page.tsx":
        "Notifications admin — small fixed channel list with inline rule controls.",
    "src/app/t/[tenantSlug]/(app)/admin/roles/page.tsx":
        "Custom roles admin — small fixed list with inline create + permission controls.",

    // ── Section dashboards / composite pages ──
    // #3687 — the harness tab of /agents/reports. The page's own contract is
    // "IT HAS NO FILTERS": each table is a fixed artefact (the same rows render
    // the same way every visit), and the tab is a stack of sibling cards, so a
    // toolbar on any one of them would filter evidence out of a report.
    "src/app/t/[tenantSlug]/(app)/agents/reports/harness/MatrixGrid.tsx":
        "Harness matrix sub-table inside the multi-section /agents/reports dashboard — one fixed column per ladder criterion over a scanner's latest scan, worst rung first; a facet that hid a row would hide an agent below its bar from the report.",
    "src/app/t/[tenantSlug]/(app)/agents/reports/harness/ShadowList.tsx":
        "Shadow-agent sub-table inside the multi-section /agents/reports dashboard — the agents no register row answers for, bounded by the read and ordered by last seen; faceting it would let the report under-state the shadow population.",
    "src/app/t/[tenantSlug]/(app)/agents/reports/harness/ScanHistory.tsx":
        "Scan-history sub-table inside the multi-section /agents/reports dashboard — the newest scans in a fixed window with their sources and completeness, read in full; not a faceted-filter list surface.",
    // #3679 — the A2A peer detail page's tab sub-tables.
    "src/app/t/[tenantSlug]/(app)/agents/peers/[peerId]/PeerDetailClient.tsx":
        "Detail-tab sub-tables inside the A2A peer's <EntityDetailLayout> — its kill history and its signed messages, newest first and bounded by the read; a facet that hid a message would hide a receipt that does not verify.",
    "src/app/t/[tenantSlug]/(app)/agents/reports/integrations/IntegrationsSection.tsx":
        "Third-party application sub-table inside the multi-section /agents/reports dashboard (Integrations tab) — one card per scanner's latest scan, coverage above it, rows worst first; a facet that hid a row would hide an application holding a high grant from the report.",
    "src/app/t/[tenantSlug]/(app)/agents/reports/agent-surface/AgentSurfaceTab.tsx":
        "Agent-surface rules sub-table inside the multi-section /agents/reports dashboard (Agent surface tab) — one card per scanner's latest scan, the servers it read above, open findings most severe first; a facet that hid a row would hide a finding from the report.",
    "src/app/t/[tenantSlug]/(app)/agents/reports/probes/ProbesTab.tsx":
        "Probe-run sub-tables inside the multi-section /agents/reports dashboard (Probes tab) — one card per prober, its ten most recent runs and its open findings most severe first; a facet that hid a run would hide an agent that acted from the report.",
    "src/app/t/[tenantSlug]/(app)/agents/reports/probes/ProberKeysCard.tsx":
        "Prober-key register sub-table inside the multi-section /agents/reports dashboard — the handful of keys a tenant trusts to sign probe reports, with inline register and revoke; a small fixed list, not a faceted-filter list surface.",
    "src/app/t/[tenantSlug]/(app)/agents/reports/probes/ApproverKeysCard.tsx":
        "Approver-key register sub-table inside the multi-section /agents/reports dashboard — the handful of keys an owner trusts to approve engagements, with inline register and revoke; a small fixed list, not a faceted-filter list surface.",
    "src/app/t/[tenantSlug]/(app)/agents/reports/harness/ScannerKeysCard.tsx":
        "Scanner-key register sub-table inside the multi-section /agents/reports dashboard — the handful of keys a tenant trusts, with inline register and revoke; a small fixed list, not a faceted-filter list surface.",
    // Pages composed of multiple cards + sub-tables, where the page
    // body is itself the navigation/filter surface. FilterToolbar
    // would compete with the page's existing composition.
    "src/app/t/[tenantSlug]/(app)/access-reviews/AccessReviewsClient.tsx":
        "Multi-section dashboard — review cycle list lives inside a tabbed dashboard composition with per-tab filtering.",
    "src/app/t/[tenantSlug]/(app)/coverage/CoverageClient.tsx":
        "Multi-section coverage dashboard — already in the Epic 52 EXEMPTIONS list for ListPageShell; same shape applies here.",
    // FindingsClient left this list in #4461: it mounts a FilterToolbar with a
    // server-side status facet.
    "src/app/t/[tenantSlug]/(app)/frameworks/FrameworksClient.tsx":
        "Framework picker — small fixed catalogue of installable frameworks; tile + status surface, not a filter-driven list.",
    // ── Wizards / multi-step flows ──
    "src/app/t/[tenantSlug]/(app)/audits/requests/import/ImportRequestsClient.tsx":
        "Evidence request import (#6039) — choose audit, choose file, preview, import; the preview is the file's first rows, not a browse surface.",
    "src/app/t/[tenantSlug]/(app)/audits/datasets/new/SampleSection.tsx":
        "Import of a client file (Infleqt Audit 6b) — its first ten rows as they will be read; not a browse surface.",
    "src/app/t/[tenantSlug]/(app)/audits/datasets/[datasetId]/RefusedRows.tsx":
        "One refused import (Infleqt Audit 6b) — the kinds of mistake above it are the way in, and the whole list is a download.",
    "src/app/t/[tenantSlug]/(app)/audits/datasets/[datasetId]/CompletePanel.tsx":
        "One import (Infleqt Audit 6b) — its rows in the file's order, a page at a time, to check them against the file.",
    "src/app/t/[tenantSlug]/(app)/audits/inventory/counts/[countId]/LinesPanel.tsx":
        "One test count (Infleqt Audit 7b) — its own lines, at most a thousand, with the ones to count or all of them as two tabs above the table.",
    "src/app/t/[tenantSlug]/(app)/audits/inventory/counts/[countId]/DrawPanel.tsx":
        "One test count (Infleqt Audit 7b) — the lines its draw took, in the order it took them, as evidence of the draw.",
    "src/app/t/[tenantSlug]/(app)/audits/inventory/counts/[countId]/results/ResultLines.tsx":
        "One test count (Infleqt Audit 7b-2) — its own lines, at most a thousand, with one choice above the table: which of them ask for something.",
    "src/app/t/[tenantSlug]/(app)/audits/inventory/counts/[countId]/results/SampleSays.tsx":
        "One test count (Infleqt Audit 7b-2) — five fixed figures, before and after the auditor's decisions.",
    "src/app/t/[tenantSlug]/(app)/audits/inventory/valuation/[runId]/ResultRows.tsx":
        "One valuation (Infleqt Audit 7c) — the items it lists, the largest first, with one choice above the table: what was found of them.",
    "src/app/t/[tenantSlug]/(app)/audits/profitability/[runId]/MarginClient.tsx":
        "One margin (Infleqt Audit 8a) — its periods, its product groups and its products with the largest revenue, sections of its page, not a browse surface.",
    "src/app/t/[tenantSlug]/(app)/audits/profitability/[runId]/MarginExceptions.tsx":
        "One margin's exceptions (Infleqt Audit 8b) — the products one exception lists, the largest shortfall first, with one choice above the table: which exception.",
    "src/app/t/[tenantSlug]/(app)/audits/profitability/[runId]/MarginParts.tsx":
        "One margin's listed products (Infleqt Audit 8a, 8c) — of the whole run or of one product group, the largest revenue first, read a page at a time.",
    "src/app/t/[tenantSlug]/(app)/audits/profitability/[runId]/MarginTrends.tsx":
        "One product group of a margin opened (Infleqt Audit 8c) — its periods, oldest first, as the run stored them.",
    "src/app/t/[tenantSlug]/(app)/audits/profitability/[runId]/MarginCompare.tsx":
        "One margin beside an earlier year's (Infleqt Audit 8d) — its groups and products of both years, with one choice above the products: which of them.",
    "src/app/t/[tenantSlug]/(app)/audits/inventory/ageing/[runId]/AgeingRows.tsx":
        "One ageing (Infleqt Audit 7d) — the items it lists, the largest first, with one choice above the table: what was found of them.",
    "src/app/t/[tenantSlug]/(app)/audits/inventory/cut-off/[testId]/CutoffClient.tsx":
        "One cut-off test (Infleqt Audit 7e) — the documents of its window, nearest to the period end first, read in pages; a section of its page, not a browse surface.",
    "src/app/t/[tenantSlug]/(app)/audits/inventory/comparison/[runId]/ComparisonRows.tsx":
        "One comparison (Infleqt Audit 7e) — the lines of a count, the largest difference first, with one choice above the table: what was found of them.",
    "src/app/t/[tenantSlug]/(app)/risks/import/page.tsx":
        "Risk import wizard — staged workflow, each step has its own controls; not an ongoing browse surface.",
    "src/app/t/[tenantSlug]/(app)/assets/import/page.tsx":
        "Asset import wizard — staged workflow, each step has its own controls; not an ongoing browse surface.",

    // ── Templates / sub-resource lists ──
    "src/app/t/[tenantSlug]/(app)/controls/templates/page.tsx":
        "Control template catalogue — small fixed catalogue browsed by section; faceting not yet a need.",

    // ── Tests / planning surfaces ──
    // tests/page.tsx now carries a real FilterToolbar (Status / Last
    // Result / Frequency / Due + search), so it is no longer exempt.
};

function isExempt(rel: string): boolean {
    const segments = rel.split(path.sep);
    if (segments.some((s) => EXEMPT_DIR_NAMES.has(s))) return true;
    if (EXEMPT_FILE_PATTERNS.some((rx) => rx.test(rel))) return true;
    return false;
}

function walk(dir: string): string[] {
    const out: string[] = [];
    if (!fs.existsSync(dir)) return out;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        const rel = path.relative(ROOT, full);
        if (isExempt(rel)) continue;
        if (entry.isDirectory()) out.push(...walk(full));
        else if (/\.tsx$/.test(entry.name)) out.push(full);
    }
    return out;
}

interface Violation {
    file: string;
}

describe("FilterToolbar coverage", () => {
    it("every file mounting <DataTable> either mounts <FilterToolbar> or is in EXEMPTIONS", () => {
        const violations: Violation[] = [];
        for (const file of walk(path.join(ROOT, SCAN_DIR))) {
            // CODE, NOT PROSE, and a MOUNT, not a mention (#4356).
            //
            // This read used to be `/FilterToolbar/.test(content)` — a bare
            // substring over the raw file — so an IMPORT line satisfied it, and
            // so would a comment arguing the page should not use the toolbar.
            // The test's own name says "mounting".
            //
            // Found by mutation: deleting the `<FilterToolbar>` mount from a
            // page left this green, because the import stayed. That is the
            // whole of the defect.
            //
            // CORRECTION, because the original version of this comment got the
            // consequence wrong and shipped. It said
            // `controls/templates/page.tsx` and `admin/members/page.tsx` were
            // "exempt invisibly without appearing in EXEMPTIONS". They are both
            // IN `EXEMPTIONS` (above), each with a written reason, and that is
            // what passes them — the `rel in EXEMPTIONS` check three lines
            // down, not their incidental mention of the toolbar. Nobody was
            // exempt invisibly. The bad read was real; the pages named as its
            // victims were not.
            //
            // `<EntityListPage>` counts because it mounts the toolbar itself —
            // the same alternative `list-page-shell-coverage` accepts.
            const code = codeOf(fs.readFileSync(file, "utf8"));
            if (!/<DataTable\b/.test(code)) continue;
            if (/<FilterToolbar\b/.test(code) || /<EntityListPage\b/.test(code)) continue;
            const rel = path.relative(ROOT, file);
            if (rel in EXEMPTIONS) continue;
            violations.push({ file: rel });
        }
        if (violations.length > 0) {
            const sample = violations
                .slice(0, 15)
                .map((v) => `  ${v.file}`)
                .join("\n");
            throw new Error(
                `Found ${violations.length} file(s) mounting <DataTable> without <FilterToolbar>. Either wire the page through <FilterToolbar> + <FilterProvider> for a consistent toolbar shape, OR add the file to EXEMPTIONS with a written structural reason (cross-tenant aggregation, admin sub-page with inline controls, dashboard composite, wizard, sub-table — see existing entries for the vocabulary).\n\nFirst ${Math.min(15, violations.length)} offender(s):\n${sample}`,
            );
        }
        expect(violations).toHaveLength(0);
    });

    it("EXEMPTIONS entries point at real files", () => {
        for (const exemptPath of Object.keys(EXEMPTIONS)) {
            const full = path.join(ROOT, exemptPath);
            if (!fs.existsSync(full)) {
                throw new Error(
                    `EXEMPTIONS contains a path that no longer exists: ${exemptPath}. Drop the entry — the ratchet only enforces real files.`,
                );
            }
            // The file must still mount DataTable, otherwise the
            // exemption is stale (the file was refactored, etc.).
            //
            // On CODE, for the same reason as the scan above (#4356): a
            // commented-out `<DataTable>` would keep an exemption alive for a
            // page that no longer has a table to exempt. Measured free when
            // tightened — no exempt file's `<DataTable>` lives only in a
            // comment.
            expect(codeOf(fs.readFileSync(full, "utf8"))).toMatch(/<DataTable\b/);
        }
    });

    it("EXEMPTIONS entries each have a non-trivial reason", () => {
        for (const [, reason] of Object.entries(EXEMPTIONS)) {
            // 40+ chars rules out hand-waves; force a real
            // sentence about the structural shape.
            expect(reason.length).toBeGreaterThan(40);
        }
    });
});
