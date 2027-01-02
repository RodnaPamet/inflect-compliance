/**
 * Roadmap-10 PR-8 — column-visibility gear coverage ratchet.
 *
 * The gear is the user's lever for tailoring a dense list to the
 * columns they actually care about. After R10-PR6 introduced
 * `useColumnsDropdown` and R10-PR7 mounted it on the four pages
 * that lacked it, every entity list page in the product carries
 * the gear. This ratchet locks the coverage so a new entity list
 * page can't ship without one (or without an explicit exemption).
 *
 * Same EXEMPTIONS shape as the sibling ratchets
 * (`filter-toolbar-coverage`, `list-page-shell-coverage`,
 * `no-raw-tables-in-app-pages`). Three legitimate exemption shapes:
 *
 *   (a) Sub-component embedded inside a parent page — the parent
 *       owns the toolbar surface; the sub-component is the table
 *       only (e.g. `MembersTable.tsx` inside `admin/rbac/page.tsx`).
 *   (b) Multi-table dashboard — multiple stacked DataTables; a
 *       per-table gear would be more chrome than the data deserves
 *       (e.g. `admin/members`, `admin/api-keys`).
 *   (c) Findings / pages still without a toolbar — designing the
 *       toolbar is its own change; the gear lands when the toolbar
 *       does.
 *
 * The direction of travel: this list shrinks. New entity list pages
 * should reach for `useColumnsDropdown` from `@/components/ui/table`
 * and mount its `dropdown` into the toolbar's `actions` slot.
 */
import * as fs from 'fs';
import * as path from 'path';
import { codeOf } from '../helpers/source-blocks';

const ROOT = path.resolve(__dirname, '../..');
const SCAN_DIR = 'src/app/t/[tenantSlug]/(app)';

/**
 * Files mounting `<DataTable>` without `<ColumnsDropdown>` /
 * `useColumnsDropdown`. Each entry carries a category prefix and a
 * one-line reason. PRs that add a new entry must justify the
 * absence of a gear; PRs that mount a gear should REMOVE the entry.
 */
const EXEMPTIONS: Record<string, string> = {
    'admin/integrations/[connectionId]/LegacyAccessMappingCard.tsx':
        '(a) sub-component — the connection detail page owns the surface; this is a column-mapping editor over a fixed, short list of columns the far end declares, so per-column hide/show is not meaningful.',
    'admin/integrations/[connectionId]/IntegrationPassportCard.tsx':
        '(a) sub-component — the connection detail page owns the surface; the four tables are the integration passport\'s P6/P7/P9/P10 fields, each a fixed set of columns the specification defines, so hiding one would hide part of a record an OWNER reads whole.',

    'admin/vendor-assessment-reviews/VendorAssessmentReviewsQueueClient.tsx':
        '(b) results view — cross-vendor review queue with a fixed derived column set (vendor, status, score, risk, submitted); per-column hide/show not meaningful.',
    'security-testing/SecurityTestingClient.tsx':
        '(b) multi-table — the primary findings table is an EntityListPage; the secondary scan-history (ScannerRun) table is a read-only fixed-column log (outcome, source, repo, ran, via, findings); per-column hide/show not meaningful.',
    'audits/nis2-gap/Nis2GapLifecycleClient.tsx':
        '(b) results view — run-history + prioritized-gap sub-tables with fixed derived columns; per-column hide/show not meaningful.',
    'frameworks/[frameworkKey]/readiness/Nis2ReadinessClient.tsx':
        '(b) results view — fixed derived columns (domain breakdown + prioritized gaps); per-column hide/show not meaningful.',
    // ─── (a) Sub-components — parent owns the toolbar ──────────────
    // R13-PR10 — `admin/AdminClient.tsx` was deleted; audit log
    // moved to `admin/audit-log/AuditLogClient.tsx`. The new sub-
    // component is still a chronological log (no per-column
    // hide/show needed), so the exemption follows the move.
    'admin/audit-log/AuditLogClient.tsx':
        '(a) sub-component — chronological audit log; parent page owns chrome.',
    'admin/dsar-requests/DsarRegisterClient.tsx':
        '(c) admin register still without a toolbar — small rights-request queue (GDPR Art.15/17); the gear lands when a toolbar does.',
    'admin/identity-joiner-passes/JoinerPassesClient.tsx':
        '(b) multi-table — a passes list plus the selected pass’s per-starter decisions, both with fixed derived columns. Hiding the intended address would hide the one field the seven-day observation window exists to show.',
    'admin/identity-joiner-passes/DepartmentMapSection.tsx':
        '(a) sub-component — a section of the joiner passes page holding the department-to-group rules: three fixed columns (department, group, its actions), each needed to read a rule.',
    'admin/identity-write-journal/JournalClient.tsx':
        '(b) multi-table — the unsettled backlog and the history share one fixed column set, and every column is evidence: which directory, what was attempted, how it settled, and whether a human or a scheduled run did it. Hiding any of them hides the answer somebody came to the page for.',
    'admin/identity-leaver-passes/LeaverPassesClient.tsx':
        '(b) multi-table — a passes list plus the selected pass\u2019s decisions table, both with fixed derived columns an operator is meant to read in full; hiding a column here hides evidence.',
    'admin/billing/BillingEventLog.tsx':
        '(a) sub-component — billing-page event log; parent decides chrome.',
    'admin/integrations/ConnectionHealthPanel.tsx':
        '(a) sub-component — GAP-3 freshness panel inside the integrations page; parent owns chrome.',
    'admin/rbac/MembersTable.tsx':
        '(a) sub-component — RBAC members sub-table; parent dashboard owns chrome.',
    'access-reviews/[reviewId]/AccessReviewDetailClient.tsx':
        '(a) sub-component — detail-page roster sub-table; EntityDetailLayout owns chrome.',
    'vendors/[vendorId]/page.tsx':
        '(a) sub-component — vendor-detail documents sub-table (R11-PR7); EntityDetailLayout owns chrome.',
    'audits/nis2-gap/external/[assessmentId]/ExternalAssessmentDetailClient.tsx':
        '(a) sub-component — external NIS2 assessment files sub-table (#6287); EntityDetailLayout owns chrome.',
    'audits/nis2-gap/external/[assessmentId]/ExternalEvaluationPanel.tsx':
        '(a) sub-component — external NIS2 assessment evaluation sub-table (#6288); EntityDetailLayout owns chrome.',
    'vendors/[vendorId]/_components/VendorClientControlsPanel.tsx':
        '(a) sub-component — vendor-detail client-side controls sub-table (#6017); EntityDetailLayout owns chrome.',
    'crm/accounts/[accountId]/AccountProfileClient.tsx':
        '(a) sub-component — CRM account People sub-table (Inflect Business P03.2b), two columns; EntityDetailLayout owns chrome.',
    'crm/imports/[importId]/ImportRowsPanel.tsx':
        '(a) sub-component — the rows of one CRM import (Inflect Business P03.3c), five fixed columns; EntityDetailLayout owns chrome.',
    'crm/imports/[importId]/ImportKeptPanel.tsx':
        '(a) sub-component — the records a CRM import reversal kept (Inflect Business P03.3c), two columns; EntityDetailLayout owns chrome.',
    'crm/reports/MetricRecords.tsx':
        '(a) sub-component — the records one CRM sales figure counts (Inflect Business P11.2), fixed columns per figure; DashboardLayout owns chrome.',
    'erp/bank/accounts/[bankAccountId]/BankAccountTables.tsx':
        '(a) sub-component — the tables of one ERP bank account (Inflect Business P20.3c), fixed columns in the server\'s order; EntityDetailLayout owns chrome.',
    'erp/payments/[batchId]/LinesPanel.tsx':
        '(a) sub-component — the payments of one ERP batch (Inflect Business P21.4), fixed columns in the batch\'s order; EntityDetailLayout owns chrome.',
    'erp/cash/ForecastTables.tsx':
        '(b) multi-section — the holdings and the days ahead of one currency on the ERP cash forecast (Inflect Business P21.4), fixed columns; hiding one would hide part of the sum the balance is made of.',
    'erp/journals/[journalId]/JournalLinesTable.tsx':
        '(a) sub-component — the lines of one ERP journal (Inflect Business P15.3b), fixed columns in line order; EntityDetailLayout owns chrome.',
    'erp/ledger/accounts/[accountId]/AccountLedgerTable.tsx':
        '(a) sub-component — the posted lines of one ERP account (Inflect Business P15.3b), fixed columns in ledger order with the running balance; EntityDetailLayout owns chrome.',
    'erp/hr/attendance/MonthLinesTable.tsx':
        "(a) sub-component — the lines of one month's payroll preview (Inflect Business P22.3), read whole before approval, fixed columns; EntityListPage owns the page's chrome.",
    'erp/hr/attendance/OvertimePeopleTable.tsx':
        "(a) sub-component — everybody with overtime in one month (Inflect Business P32.4), fixed columns beside the month's approval.",
    'erp/hr/attendance/OvertimeYear.tsx':
        "(a) sub-component — the people of one year's overtime book (Inflect Business P32.4), fixed columns under the year's totals.",
    'erp/hr/declarations/[declarationId]/RecordsPanel.tsx':
        '(a) sub-component — the records of one declaration (Inflect Business P24), fixed columns; EntityDetailLayout owns chrome.',
    'erp/hr/payroll/year/YearView.tsx':
        '(a) sub-component — the people of one settled year (Inflect Business P32.3), four fixed columns above its duties.',
    'erp/hr/declarations/month/MonthPeople.tsx':
        '(a) sub-component — the people of one declared month (Inflect Business P24), fixed columns under the month totals.',
    'erp/assets/BatchSheet.tsx':
        '(a) sub-component — the lines of one depreciation batch (Inflect Business P18), fixed columns; the sheet owns chrome.',
    'erp/assets/[assetId]/AssetSchedule.tsx':
        '(a) sub-component — the months of one component\'s depreciation (Inflect Business P18), fixed columns; EntityDetailLayout owns chrome.',
    'erp/migration/[packId]/PackRows.tsx':
        '(a) sub-component — the rows of one set of records (Inflect Business P27), fixed columns; EntityDetailLayout owns chrome.',
    'erp/parallel/[runId]/DifferencesTable.tsx':
        '(a) sub-component — the differences of one trial month (Inflect Business P27), fixed columns; EntityDetailLayout owns chrome.',
    'erp/parallel/[runId]/FiguresSheet.tsx':
        '(a) sub-component — one comparison line by line (Inflect Business P27), fixed columns; the sheet owns chrome.',
    'erp/close/[runId]/RunEntries.tsx':
        '(a) sub-component — the closing entries of one month (Inflect Business P18), fixed columns; EntityDetailLayout owns chrome.',
    'erp/close/[runId]/SnapshotSheet.tsx':
        '(a) sub-component — the frozen trial balance of one close (Inflect Business P18), fixed columns; the sheet owns chrome.',
    'erp/financial-statements/[setId]/BridgePanel.tsx':
        '(a) sub-component — the bridge of one year\'s prior figures (Inflect Business P18), fixed columns; EntityDetailLayout owns chrome.',
    'erp/financial-statements/[setId]/ChecksPanel.tsx':
        '(a) sub-component — the accounts no statement line takes (Inflect Business P18), fixed columns; EntityDetailLayout owns chrome.',
    'erp/financial-statements/[setId]/DifferencesPanel.tsx':
        '(a) sub-component — what one statement revision changed (Inflect Business P18), fixed columns; EntityDetailLayout owns chrome.',
    'erp/financial-statements/[setId]/EquityTable.tsx':
        '(a) sub-component — the changes in equity of one statement set (Inflect Business P18), fixed columns; EntityDetailLayout owns chrome.',
    'erp/financial-statements/[setId]/StatementTable.tsx':
        '(a) sub-component — the lines of one statement (Inflect Business P18), fixed columns; EntityDetailLayout owns chrome.',
    'erp/hr/payroll/[runId]/PeoplePanel.tsx':
        '(a) sub-component — the people of one pay run (Inflect Business P23), fixed columns; EntityDetailLayout owns chrome.',
    'erp/stock-reconciliation/ItemsTable.tsx':
        "(a) sub-component — the items of one month's stock check (Inflect Business P26), fixed columns: the books' figure, the stock figure and their difference read as one line.",
    'erp/stock-reconciliation/MonthTables.tsx':
        "(a) sub-component — the accounts and waiting documents of one month's stock check (Inflect Business P26), fixed columns; the page owns chrome.",
    'crm/quotes/QuoteLinesTable.tsx':
        '(a) sub-component — the stored lines of one CRM quote revision (Inflect Business P06.3c), fixed columns in the order they were priced; EntityDetailLayout owns chrome.',
    'controls/[controlId]/page.tsx':
        '(a) sub-component — control-detail tasks sub-table (R11-PR6); EntityDetailLayout owns chrome.',
    'assets/[id]/page.tsx':
        '(a) sub-component — asset-detail Vulnerabilities sub-table (360° view); EntityDetailLayout owns chrome.',
    'controls/[controlId]/_tabs/ControlMappingsTab.tsx':
        '(a) sub-component — control-detail mappings sub-table (R10-PR3 follow-up); EntityDetailLayout owns chrome.',
    'controls/[controlId]/_tabs/ControlChecksTab.tsx':
        '(a) sub-component — control-detail automated-checks history sub-table (PR-1); EntityDetailLayout owns chrome.',
    'tasks/[taskId]/page.tsx':
        '(a) sub-component — task-detail links sub-table (R11-PR8); EntityDetailLayout owns chrome.',

    // ─── (b) Multi-table / multi-section pages ─────────────────────
    // #3687 — the harness tab's four stacked sub-tables on /agents/reports.
    'agents/reports/harness/MatrixGrid.tsx':
        '(b) multi-section — one fixed column per ladder criterion, each cell its evidence reference; hiding a criterion column would hide the evidence (or its absence) the matrix exists to show.',
    'agents/reports/harness/ShadowList.tsx':
        '(b) multi-section — fixed derived columns (discovered id, via, first/last seen, last level, why it is shadow); per-column hide/show not meaningful.',
    'agents/reports/harness/ScanHistory.tsx':
        '(b) multi-section — read-only fixed-column scan log (as of, received, scanner, version, scan, completeness, agents, sources); per-column hide/show not meaningful.',
    'agents/peers/[peerId]/PeerDetailClient.tsx':
        '(a) sub-component — two detail-tab sub-tables (kill history, signed messages) with fixed columns; the receipt column is the point of the table, so per-column hide/show is not meaningful.',
    'agents/reports/integrations/IntegrationsSection.tsx':
        '(b) multi-section — one card per scanner on the Integrations tab of /agents/reports, fixed columns (application, privilege, publisher, owners, last sign-in, open findings); hiding a column would hide a conclusion, or a "not known", the report exists to show.',
    'agents/reports/agent-surface/AgentSurfaceTab.tsx':
        '(b) multi-section — one card per scanner on the Agent surface tab of /agents/reports, fixed columns (severity, finding, where); hiding a column would hide where a rule fired, which is all the report says.',
    'agents/reports/probes/ProbesTab.tsx':
        '(b) multi-section — one card per prober on the Probes tab of /agents/reports, fixed columns (runs: started, engagement, result, verdicts, agents reached; findings: severity, finding, where); hiding a column would hide what an agent did, which is all the report says.',
    'agents/reports/probes/ProberKeysCard.tsx':
        '(b) multi-section — the prober-key register, a short fixed-column list (prober, fingerprint, added, status, revoke); per-column hide/show not meaningful.',
    'agents/reports/probes/ApproverKeysCard.tsx':
        '(b) multi-section — the approver-key register, a short fixed-column list (held by, fingerprint, added, status, revoke); per-column hide/show not meaningful.',
    'agents/reports/harness/ScannerKeysCard.tsx':
        '(b) multi-section — the scanner-key register, a short fixed-column list (scanner, fingerprint, added, status, revoke); per-column hide/show not meaningful.',
    'admin/api-keys/page.tsx':
        '(b) multi-table page — active + revoked stacked tables; a per-table gear would noise the chrome.',
    'admin/members/page.tsx':
        '(b) multi-table page — members + pending invites stacked; per-table gear unnecessary at this scale.',
    'admin/members/ClientPeopleSection.tsx':
        '(a) sub-component — the Client people section of the members page (Infleqt Audit 2c): three columns, a client company’s few people.',
    'admin/notifications/page.tsx':
        '(b) tabbed admin settings page — small fixed table + a form tab; column visibility isn\'t the user need.',
    'admin/integrations/page.tsx':
        '(b) multi-section admin page — small fixed catalogue with inline controls.',
    'admin/integrations/[connectionId]/page.tsx':
        '(b) admin sub-page — one connection’s check-run history; fixed columns, no need for a column gear.',
    'admin/integrations/identity-accounts/page.tsx':
        '(b) admin sub-page — synced-identity roster; fixed columns, no need for a column gear.',
    'admin/roles/page.tsx':
        '(b) custom roles admin — small fixed list with inline create + permission controls.',
    'coverage/CoverageClient.tsx':
        '(b) multi-card coverage dashboard — KPIs + two gap tables; per-table gear would compete with the page composition.',
    'access-reviews/AccessReviewsClient.tsx':
        '(b) multi-section dashboard — review cycle list inside a tabbed composition.',
    'reports/ReportsClient.tsx':
        '(b) reports landing — composite of discrete report tiles, not a single entity list.',
    'controls/templates/page.tsx':
        '(b) control-template catalogue — small fixed catalogue browsed by section.',
    'audits/requests/import/ImportRequestsClient.tsx':
        '(b) evidence request import (#6039) — the preview shows a file\'s first rows before importing.',
    'audits/datasets/new/SampleSection.tsx':
        '(b) import of a client file (Infleqt Audit 6b) — its first ten rows as they will be read; the columns are the ones the form maps.',
    'audits/datasets/[datasetId]/RefusedRows.tsx':
        '(b) one refused import (Infleqt Audit 6b) — four fixed columns under the kinds of mistake.',
    'audits/datasets/[datasetId]/CompletePanel.tsx':
        '(b) one import (Infleqt Audit 6b) — the rows as evidence of what was read, under its totals; the columns are the file’s own.',
    'audits/inventory/counts/[countId]/LinesPanel.tsx':
        '(b) one test count (Infleqt Audit 7b) — a section of its page; which columns there are follows from how it was drawn and from who reads it.',
    'audits/inventory/counts/[countId]/DrawPanel.tsx':
        '(b) one test count (Infleqt Audit 7b) — the lines its draw took; every column is part of how it was drawn.',
    'audits/inventory/counts/[countId]/results/ResultLines.tsx':
        '(b) one test count (Infleqt Audit 7b-2) — a section of its page; book, counted, difference and decision are read together or not at all.',
    'audits/inventory/counts/[countId]/results/SampleSays.tsx':
        '(b) one test count (Infleqt Audit 7b-2) — five figures before and after decisions.',
    'audits/inventory/valuation/[runId]/ResultRows.tsx':
        '(b) one valuation (Infleqt Audit 7c) — a section of its page; its columns follow from what was found and are read together.',
    'audits/profitability/[runId]/MarginClient.tsx':
        '(b) one margin (Infleqt Audit 8a) — its periods, groups and products; revenue, cost, margin and its rate are read together.',
    'audits/profitability/[runId]/MarginExceptions.tsx':
        '(b) one margin\'s exceptions (Infleqt Audit 8b) — the product, its revenue, what was found, the shortfall and the decision are read together.',
    'audits/profitability/[runId]/MarginParts.tsx':
        '(b) one margin\'s listed products (Infleqt Audit 8a, 8c) — the product, its revenue, cost, margin and periods are read together.',
    'audits/profitability/[runId]/MarginTrends.tsx':
        '(b) one product group\'s periods (Infleqt Audit 8c) — the period, its revenue, cost, margin and rate are read together.',
    'audits/profitability/[runId]/MarginCompare.tsx':
        '(b) one margin beside an earlier year\'s (Infleqt Audit 8d) — the product, both years and the change are read together.',
    'audits/inventory/ageing/[runId]/AgeingRows.tsx':
        '(b) one ageing (Infleqt Audit 7d) — its columns are the two dates, the age and the years of stock, read together.',
    'audits/inventory/cut-off/[testId]/CutoffClient.tsx':
        '(b) one cut-off test (Infleqt Audit 7e) — its documents, nearest to the period end first; the number, way, day, value and check are read together.',
    'audits/inventory/comparison/[runId]/ComparisonRows.tsx':
        '(b) one comparison (Infleqt Audit 7e) — its columns are the count, the movements and the list, read together as one line brought to another day.',
    'risks/import/page.tsx':
        '(b) risk import wizard — staged workflow, each step has its own controls.',
    'assets/import/page.tsx':
        '(b) asset import wizard — staged workflow, each step has its own controls.',

    // ─── (c) Toolbar pending ────────────────────────────────────────
    // (none today — Findings got the gear in R10-PR11 mounted
    // standalone above the table, like Frameworks.)
};

function walk(dir: string, results: string[] = []): string[] {
    if (!fs.existsSync(dir)) return results;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            walk(full, results);
        } else if (entry.name.endsWith('.tsx')) {
            results.push(full);
        }
    }
    return results;
}

// Match the two gear-mount idioms: the new useColumnsDropdown hook
// AND the legacy direct ColumnsDropdown component mount (some
// callers wire the dropdown manually for one-off layouts).
const GEAR_USE_RE = /\buseColumnsDropdown\b/;
const GEAR_COMPONENT_RE = /<ColumnsDropdown\b/;

describe('columns-dropdown gear coverage (R10-PR8)', () => {
    const APP_ROOT = path.resolve(ROOT, SCAN_DIR);

    test('every file mounting <DataTable> mounts the gear or is in EXEMPTIONS', () => {
        const violators: string[] = [];
        for (const file of walk(APP_ROOT)) {
            const content = fs.readFileSync(file, 'utf-8');
            if (!/<DataTable\b/.test(content)) continue;
            if (GEAR_USE_RE.test(content)) continue;
            if (GEAR_COMPONENT_RE.test(content)) continue;
            const rel = path
                .relative(APP_ROOT, file)
                .split(path.sep)
                .join('/');
            if (EXEMPTIONS[rel]) continue;
            violators.push(rel);
        }
        if (violators.length > 0) {
            throw new Error(
                `${violators.length} app page(s) mount <DataTable> without a column-visibility gear:\n  ` +
                    violators.join('\n  ') +
                    '\n\nFix options:\n' +
                    '  • Import `useColumnsDropdown` from `@/components/ui/table`, declare a\n' +
                    '    column list, and mount the returned `dropdown` into your FilterToolbar\n' +
                    '    `actions` slot (see R10-PR7 for the canonical pattern).\n' +
                    '  • OR add the file path to EXEMPTIONS in this test with a category\n' +
                    '    prefix ((a) sub-component, (b) multi-table, (c) toolbar pending)\n' +
                    '    and a one-line reason.\n',
            );
        }
    });

    test('no exempt entry has a stale path (file moved / deleted / migrated)', () => {
        const stale: string[] = [];
        for (const exemptPath of Object.keys(EXEMPTIONS)) {
            const abs = path.join(APP_ROOT, exemptPath);
            if (!fs.existsSync(abs)) {
                stale.push(`${exemptPath} (file missing)`);
                continue;
            }
            const content = fs.readFileSync(abs, 'utf-8');
            if (
                /<DataTable\b/.test(content) &&
                (GEAR_USE_RE.test(content) || GEAR_COMPONENT_RE.test(content))
            ) {
                stale.push(
                    `${exemptPath} (gear has been mounted — remove from EXEMPTIONS)`,
                );
            }
        }
        if (stale.length > 0) {
            throw new Error(
                `EXEMPTIONS contains ${stale.length} stale entry/entries:\n  ` +
                    stale.join('\n  ') +
                    '\n\nRemove these entries from the EXEMPTIONS object.',
            );
        }
    });

    test('EXEMPTIONS entries are uniquely-prefixed by category', () => {
        for (const [file, reason] of Object.entries(EXEMPTIONS)) {
            expect(reason).toMatch(/^\((a|b|c)\)\s+\S/);
            expect(file).not.toMatch(/^\//);
        }
    });
});

// R-filter-gear (2026-06-07) — the two toolbar gears (Edit filter cards +
// Toggle columns) are differentiated by icon (Settings vs Columns3) but
// share ONE primitive: <ChecklistGearButton>. This locks that delegation
// so a future PR can't fork the checklist UI back into two copies.
describe('R-filter-gear — both gears mount the shared ChecklistGearButton', () => {
    // MASKED AT THE READ SEAM — #2246 Class A. All four needles asserted
    // through this reader were measured prose-inflated: `ChecklistGearButton`,
    // `Columns3`, `Settings` and the `data-testid` pair occur in these files'
    // own comments as well as their JSX. `codeOf` keeps string literals, so
    // the `data-testid="toggle-columns-button"` assertions still bind.
    // `readRaw` keeps `messages/en.json`, which is parsed rather than
    // matched — a catalogue is not a language `codeOf` lexes.
    const readRaw = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const read = (rel: string) => codeOf(readRaw(rel));

    it('columns gear delegates to ChecklistGearButton (Columns3, toggle-columns-button)', () => {
        const src = read('src/components/ui/table/columns-dropdown.tsx');
        expect(src).toMatch(/ChecklistGearButton/);
        expect(src).toMatch(/\bColumns3\b/);
        expect(src).toMatch(/data-testid="toggle-columns-button"/);
        // i18n: title now flows through the catalog. Assert the wiring +
        // that the key still resolves to the canonical English label.
        expect(src).toMatch(/title=\{t\("table\.toggleColumns"\)\}/);
        const en = JSON.parse(readRaw('messages/en.json'));
        expect(en.common.table.toggleColumns).toBe('Toggle columns');
    });

    it('filter gear delegates to ChecklistGearButton (Settings, edit-filters-button)', () => {
        const src = read('src/components/ui/filter/edit-filters-button.tsx');
        expect(src).toMatch(/ChecklistGearButton/);
        expect(src).toMatch(/\bSettings\b/);
        expect(src).toMatch(/data-testid="edit-filters-button"/);
        // i18n: the title flows through the catalogue, mirroring the columns
        // gear asserted just above. The literal it used to pin was also the
        // WRONG NAME — the gear edits the KPI strip, not the Filter dropdown's
        // categories, on all eight list pages.
        expect(src).toMatch(/title=\{t\('table\.editKpiCards'\)\}/);
        const enCat = JSON.parse(readRaw('messages/en.json'));
        expect(enCat.common.table.editKpiCards).toBe('Edit KPI cards');
    });
});
