/**
 * List-page-shell coverage ratchet.
 *
 * Phase 3 of the list-page-shell work. Every page under
 * `src/app/t/[tenantSlug]/(app)/**` that imports `DataTable` falls
 * into one of three buckets:
 *
 *   1. **Migrated** — wraps the page in `<ListPageShell>` so the
 *      table card is viewport-clamped and only the table body
 *      scrolls. This is the canonical pattern for list pages.
 *
 *   2. **Exempt** — explicitly listed in `EXEMPTIONS` below with a
 *      one-line written reason. Use this for pages that legitimately
 *      need natural document scroll (multi-table dashboards, detail
 *      pages with inline sub-tables, wizards, etc.).
 *
 *   3. **Neither** — fails this test. Either wrap in
 *      `<ListPageShell>` (the default for any new list page), or
 *      add to `EXEMPTIONS` with a concrete reason.
 *
 * The ratchet matters because the new layout is opt-in: a future
 * contributor who copy-pastes an existing list page can quietly
 * skip the wrapper and the regression (whole-page scroll, header
 * scrolling out of view) returns silently. CI catches it.
 *
 * To MIGRATE a previously-exempt page: remove the entry from
 * EXEMPTIONS, wrap the page in `<ListPageShell>`, and add `fillBody`
 * to the page's primary `<DataTable>`.
 *
 * To EXEMPT a new file: add an entry to EXEMPTIONS with a short
 * comment explaining why the page genuinely doesn't fit the
 * single-primary-table shape (multi-card dashboard, detail-page
 * sub-table, wizard, etc.).
 */

import * as fs from 'fs';
import * as path from 'path';
import { codeOf } from '../helpers/source-blocks';

const APP_ROOT = path.resolve(
    __dirname,
    '../../src/app/t/[tenantSlug]/(app)',
);

/**
 * Files that import `DataTable` but are intentionally NOT wrapped in
 * `<ListPageShell>`. Each entry is a path relative to APP_ROOT and
 * carries a one-line reason. Audit the list when adding entries —
 * the cost of the layout primitive is tiny; the benefit of
 * consistency is large.
 */
const EXEMPTIONS: Record<string, string> = {
    // A sub-table inside a CONNECTION DETAIL page, not a list page. CLAUDE.md
    // names this case explicitly: "Sub-tables nested inside a detail tab —
    // <DataTable> directly is the right primitive there". Viewport-clamping it
    // would fight the sections above and below it (the drift notice, the status
    // value-map editor, the entitlement layout picker and the save button), all of
    // which must stay reachable while the column list scrolls naturally.
    'admin/integrations/[connectionId]/LegacyAccessMappingCard.tsx':
        'detail-page sub-table — column mapping sits between a drift notice, a value-map editor and a save action',
    // P22.3 — one month's hours, inside the month's own section of the attendance page.
    'erp/hr/attendance/OvertimePeopleTable.tsx': 'sub-table — a month\'s overtime above the year\'s limit and book',
    'erp/hr/attendance/OvertimeYear.tsx': 'sub-table — the year\'s book of overtime under its totals',
    'erp/hr/attendance/MonthLinesTable.tsx': 'sub-table — a month\'s lines under its blockers and its approval',
    // P23 — the people of one pay run, a tab of its detail page.
    'erp/hr/payroll/[runId]/PeoplePanel.tsx': 'detail-page sub-table — one pay run\'s people, a tab under its totals',
    // P32.3 — the people of a year, between the year's notices and what the employer owes.
    'erp/hr/payroll/year/YearView.tsx': 'sub-table — a year\'s people above its duties and its statements, one view of the payroll page',
    // P24 — the people a declaration names, and a month's standing person by person.
    'erp/hr/declarations/[declarationId]/RecordsPanel.tsx': 'detail-page sub-table — one declaration\'s records, a tab',
    'erp/hr/declarations/month/MonthPeople.tsx': 'sub-table — a month\'s people under its totals and its check',
    // #3672 — the same detail page, a second card. Four short sub-tables (the
    // passport's pinned tools, granted agents, pairings and parameter sets)
    // between its field grid and its findings list; none is a list page.
    'admin/integrations/[connectionId]/IntegrationPassportCard.tsx':
        'detail-page sub-tables — four passport fields between a field grid and an open-findings list',

    // #3687 — the harness tab of the multi-section /agents/reports dashboard.
    // Each table sits between sibling cards (scanner sections, acceptances,
    // the shadow list, the scan history), so clamping any one of them to the
    // viewport would fight the cards above and below it.
    'agents/reports/harness/MatrixGrid.tsx':
        'sub-table inside the multi-section /agents/reports dashboard (harness tab) — sibling cards above and below; not a viewport-clamped list page',
    'agents/reports/harness/ShadowList.tsx':
        'sub-table inside the multi-section /agents/reports dashboard (harness tab) — sibling cards above and below; not a viewport-clamped list page',
    'agents/reports/harness/ScanHistory.tsx':
        'sub-table inside the multi-section /agents/reports dashboard (harness tab) — sibling cards above and below; not a viewport-clamped list page',
    // #3679 — the A2A peer detail page's two tab sub-tables (kill history,
    // signed messages). The page is an <EntityDetailLayout>; the list page,
    // /agents/peers, is an <EntityListPage> and needs no entry.
    'agents/peers/[peerId]/PeerDetailClient.tsx':
        'detail-page tab sub-tables (kill history, signed messages) inside <EntityDetailLayout> — not a viewport-clamped list page',
    'agents/reports/integrations/IntegrationsSection.tsx':
        'sub-table inside the multi-section /agents/reports dashboard (Integrations tab) — one card per scanner with its coverage above; not a viewport-clamped list page',
    'agents/reports/agent-surface/AgentSurfaceTab.tsx':
        'sub-table inside the multi-section /agents/reports dashboard (Agent surface tab) — one card per scanner with the servers it read above; not a viewport-clamped list page',
    'agents/reports/probes/ProbesTab.tsx':
        'sub-tables inside the multi-section /agents/reports dashboard (Probes tab) — one card per prober with its recent runs and open findings; not a viewport-clamped list page',
    'agents/reports/probes/ProberKeysCard.tsx':
        'sub-table inside the multi-section /agents/reports dashboard (Probes tab) — the prober-key register below the runs; not a viewport-clamped list page',
    'agents/reports/probes/ApproverKeysCard.tsx':
        'sub-table inside the multi-section /agents/reports dashboard (Probes tab) — the approver-key register, an owner-only card below the runs; not a viewport-clamped list page',
    'agents/reports/harness/ScannerKeysCard.tsx':
        'sub-table inside the multi-section /agents/reports dashboard (harness tab) — the scanner-key register, the last card below the scan history; not a viewport-clamped list page',

    'frameworks/[frameworkKey]/readiness/Nis2ReadinessClient.tsx':
        'multi-section readiness view (KPIs + trend chart + domain + gap tables) — not a single viewport-clamped list',
    'audits/nis2-gap/Nis2GapLifecycleClient.tsx':
        'multi-section NIS2 gap-lifecycle view (KPIs + trend + radar + run-history + gap + propose-review) — not a single viewport-clamped list',
    // Multi-section dashboard with KPI strip + summary bar + two
    // side-by-side gap tables. Viewport-clamping would compress the
    // whole grid awkwardly. Natural scroll is the right shape.
    'coverage/CoverageClient.tsx':
        'multi-card dashboard (KPIs + summary + two gap tables)',

    // Two stacked tables (active / revoked). A single fillBody
    // would force one of them to overflow internally while the
    // other stays static — confusing UX.
    'admin/api-keys/page.tsx':
        'multi-table page (active + revoked stacked)',

    // Same shape as api-keys: members + pending-invites tables
    // stacked. Viewport-clamping a stacked-table layout would
    // force the bottom table to scroll while the top stays
    // static — unhelpful UX.
    'admin/members/page.tsx':
        'multi-table page (members + pending invites stacked)',
    // Infleqt Audit 2c: a section stacked on that same page, not a page.
    'admin/members/ClientPeopleSection.tsx':
        'sub-table section of the members page (Client people + their invitations, stacked)',

    // Tabbed admin settings page. The "stats" tab shows a fixed
    // 3-row table that doesn't need internal scroll; the "settings"
    // tab is a form. Neither benefits from viewport-clamping.
    'admin/notifications/page.tsx':
        'tabbed admin settings (form + 3-row stats table)',

    // Header + message banner + webhook URL info card +
    // connections list card. The connections list is one section
    // among several; viewport-clamping would consume space the
    // banner / info-card content needs.
    'admin/integrations/page.tsx':
        'multi-section admin page',
    'admin/integrations/[connectionId]/page.tsx':
        'admin sub-page — per-connection outcome view (header + sync action + one table), not a viewport-clamped list',
    // NOT "bounded per-tenant" — that claim was wrong here for the same reason
    // it was wrong in filter-toolbar-coverage (#2418): the route caps at 500
    // and a sync stores up to 5000 per connection. The exemption stands on its
    // real grounds, which are about LAYOUT: the page is a header + breadcrumbs
    // + filter toolbar + standing truncation notice above one table, so
    // clamping the table to the viewport would fight the notices above it.
    'admin/integrations/identity-accounts/page.tsx':
        'admin sub-page — header + filter toolbar + standing cap notice above one table, not a viewport-clamped list',
    'admin/identity-joiner-passes/JoinerPassesClient.tsx':
        'master/detail report — passes table plus the selected pass’s decisions table; clamping either would scroll one while the other stayed still',
    'admin/identity-joiner-passes/DepartmentMapSection.tsx':
        'card section at the foot of the (exempt) joiner pass report — a short rules table inside a card, not a viewport-clamped list',
    'admin/identity-write-journal/JournalClient.tsx':
        'master/detail report — backlog table, history table, and the selected row’s captured state; clamping any one of the three would scroll it while the others stayed still',
    'admin/identity-leaver-passes/LeaverPassesClient.tsx':
        'master/detail report — passes table plus the selected pass’s decisions table; clamping either would scroll one while the other stayed still',

    // GAP-3 — freshness sub-panel embedded inside the (exempt)
    // integrations page. Parent decides layout; this file just renders
    // a per-connection health table given data.
    'admin/integrations/ConnectionHealthPanel.tsx':
        'sub-panel of the multi-section admin/integrations page',

    // Sub-component embedded inside the billing page. Parent
    // decides layout; this file just renders a table given data.
    'admin/billing/BillingEventLog.tsx':
        'sub-component (parent owns layout)',

    // R10-PR1 — sub-component embedded inside the RBAC page (which is
    // a multi-section dashboard: members + permission matrix). Parent
    // owns layout.
    'admin/rbac/MembersTable.tsx':
        'sub-component (parent owns layout — members + matrix dashboard)',

    // R10-PR2 — detail page (EntityDetailLayout). The DataTable is
    // the roster sub-table inside the detail body; the page itself
    // is not a list page.
    'access-reviews/[reviewId]/AccessReviewDetailClient.tsx':
        'detail page — DataTable is the inner roster sub-table',

    // R11-PR7 — vendor detail page now mounts DataTable for the
    // documents sub-table. Detail page (EntityDetailLayout).
    'vendors/[vendorId]/page.tsx':
        'detail page — DataTable is the inner documents sub-table (R11-PR7)',
    // #6287 — one external NIS2 assessment's files.
    'audits/nis2-gap/external/[assessmentId]/ExternalAssessmentDetailClient.tsx':
        'detail page — DataTable is the inner files sub-table (#6287)',
    // #6288 — the evaluation tab of one external NIS2 assessment.
    'audits/nis2-gap/external/[assessmentId]/ExternalEvaluationPanel.tsx':
        'detail-page tab — DataTable is the inner evaluation sub-table (#6288)',
    // #6017 — the vendor detail page's Client controls tab.
    'vendors/[vendorId]/_components/VendorClientControlsPanel.tsx':
        'detail page — DataTable is the inner client-side controls sub-table (#6017)',
    // Inflect Business P03.2b — a CRM account's People tab.
    'crm/accounts/[accountId]/AccountProfileClient.tsx':
        'detail page — DataTable is the inner people sub-table of one CRM account',
    // Inflect Business P03.3c — a CRM import's Rows and Kept tabs.
    'crm/imports/[importId]/ImportRowsPanel.tsx':
        'detail page — DataTable is the inner rows sub-table of one CRM import',
    'crm/imports/[importId]/ImportKeptPanel.tsx':
        'detail page — DataTable is the inner kept-records sub-table of one CRM import reversal',
    // Inflect Business P20.3c — the tables of one ERP bank account.
    'erp/bank/accounts/[bankAccountId]/BankAccountTables.tsx':
        'detail page — each DataTable is an inner sub-table of one ERP bank account',
    // Inflect Business P21.4 — the payments of one ERP batch.
    'erp/payments/[batchId]/LinesPanel.tsx':
        'detail page — DataTable is the inner payments sub-table of one ERP payment batch',
    // Inflect Business P21.4 — the cash forecast, one card per currency.
    'erp/cash/ForecastTables.tsx':
        'dashboard — the holdings and the days ahead of one currency, two sub-tables of the cash forecast',
    // Inflect Business P15.3b — one ERP journal's lines; one account's ledger.
    'erp/journals/[journalId]/JournalLinesTable.tsx':
        'detail page — DataTable is the inner lines sub-table of one ERP journal',
    'erp/ledger/accounts/[accountId]/AccountLedgerTable.tsx':
        "detail page — DataTable is the inner posted-lines sub-table of one ERP account's ledger",
    // Inflect Business P18 — the tables inside an asset, a close and a statement set.
    'erp/assets/BatchSheet.tsx':
        'sheet — DataTable is an inner sub-table: the lines of one depreciation batch',
    'erp/assets/[assetId]/AssetSchedule.tsx':
        'detail page — DataTable is an inner sub-table: the months of one component\'s depreciation',
    'erp/migration/[packId]/PackRows.tsx':
        'detail page — DataTable is an inner sub-table: the rows of one set of records',
    'erp/parallel/[runId]/DifferencesTable.tsx':
        'detail page — DataTable is an inner sub-table: the differences of one trial month',
    'erp/parallel/[runId]/FiguresSheet.tsx':
        'sheet — DataTable is an inner sub-table: one comparison line by line',
    'erp/close/[runId]/RunEntries.tsx':
        'detail page — DataTable is an inner sub-table: the closing entries of one month',
    'erp/close/[runId]/SnapshotSheet.tsx':
        'sheet — DataTable is an inner sub-table: the frozen trial balance of one close',
    'erp/financial-statements/[setId]/BridgePanel.tsx':
        'detail page — DataTable is an inner sub-table: the bridge of one year\'s prior figures',
    'erp/financial-statements/[setId]/ChecksPanel.tsx':
        'detail page — DataTable is an inner sub-table: the accounts no statement line takes',
    'erp/financial-statements/[setId]/DifferencesPanel.tsx':
        'detail page — DataTable is an inner sub-table: what one statement revision changed',
    'erp/financial-statements/[setId]/EquityTable.tsx':
        'detail page — DataTable is an inner sub-table: the changes in equity of one statement set',
    'erp/financial-statements/[setId]/StatementTable.tsx':
        'detail page — DataTable is an inner sub-table: the lines of one statement',
    // Inflect Business P26 — the tables of the stock check's month view.
    'erp/stock-reconciliation/ItemsTable.tsx':
        "one view of three behind the page's own tabs — DataTable is a section of the month's check, under its headline",
    'erp/stock-reconciliation/MonthTables.tsx':
        "one view of three behind the page's own tabs — short DataTables (accounts, waiting documents), sections of the month's check",
    // Inflect Business P06.3c — the lines of one CRM quote revision.
    'crm/quotes/QuoteLinesTable.tsx':
        'detail page — DataTable is the inner lines sub-table of one CRM quote revision',
    // Inflect Business P11.2 — the records behind one CRM sales figure.
    'crm/reports/MetricRecords.tsx':
        'dashboard — DataTable is the drill-down sub-table of one CRM sales figure',

    // Asset 360° detail page mounts DataTable for the Vulnerabilities
    // sub-tab. Detail page (EntityDetailLayout), not a list page.
    'assets/[id]/page.tsx':
        'detail page — DataTable is the inner Vulnerabilities sub-table',

    // R11-PR6 — control detail page now mounts DataTable for the
    // tasks sub-table. Detail page (EntityDetailLayout), not a list
    // page.
    'controls/[controlId]/page.tsx':
        'detail page — DataTable is the inner tasks sub-table (R11-PR6)',

    // R10-PR3 follow-up — control detail page evidence + mappings
    // sub-tables migrated off raw <table> to DataTable. Detail-page
    // sub-tables; the page itself is not a list page.
    'controls/[controlId]/_tabs/ControlMappingsTab.tsx':
        'detail page sub-table — framework mappings for one control (R10-PR3 follow-up)',
    'controls/[controlId]/_tabs/ControlChecksTab.tsx':
        'detail page sub-table — automated-check history for one control (PR-1)',

    // R11-PR8 — task detail page mounts DataTable for the links
    // sub-table. Detail page (EntityDetailLayout).
    'tasks/[taskId]/page.tsx':
        'detail page — DataTable is the inner links sub-table (R11-PR8)',

    // Browse-and-install template picker — multi-section browser,
    // not a list page in the perf-complaint sense.
    'controls/templates/page.tsx':
        'install-from-templates browser (multi-section)',

    // Risk import wizard. Result table appears mid-flow inside a
    // wizard step; not a primary list-page experience.
    'risks/import/page.tsx':
        'import wizard flow',

    // Asset import wizard. Result table appears mid-flow inside a
    // wizard step; not a primary list-page experience.
    'assets/import/page.tsx':
        'import wizard flow',

    // Evidence request import (#6039). The preview table sits between the
    // format card and the result; not a primary list-page experience.
    'audits/requests/import/ImportRequestsClient.tsx':
        'import wizard flow',

    // Infleqt Audit 6b — client data. The import page is a long form with ten
    // sample rows in it; the page of one import is a detail page with a table
    // of its rows or of its refused rows among other sections.
    'audits/datasets/new/SampleSection.tsx':
        'import form, a section of it',
    'audits/datasets/[datasetId]/RefusedRows.tsx':
        'detail-page section',
    'audits/datasets/[datasetId]/CompletePanel.tsx':
        'detail-page section',
    // Infleqt Audit 7b — one test count: two tabs of its page.
    'audits/inventory/counts/[countId]/LinesPanel.tsx':
        'detail-page section',
    'audits/inventory/counts/[countId]/DrawPanel.tsx':
        'detail-page section',
    'audits/inventory/counts/[countId]/results/ResultLines.tsx':
        'detail-page section',
    'audits/inventory/counts/[countId]/results/SampleSays.tsx':
        'detail-page section',
    // Infleqt Audit 7c — one valuation: its items.
    'audits/inventory/valuation/[runId]/ResultRows.tsx':
        'detail-page section',
    'audits/inventory/ageing/[runId]/AgeingRows.tsx':
        'detail-page section',
    // Infleqt Audit 8a — one margin: its periods, groups and products.
    'audits/profitability/[runId]/MarginClient.tsx':
        'detail-page section',
    // Infleqt Audit 8b — one margin: its exceptions.
    'audits/profitability/[runId]/MarginExceptions.tsx':
        'detail-page section',
    // Infleqt Audit 8c — one margin: its listed products, of all the sales or of one group, and one group opened.
    'audits/profitability/[runId]/MarginParts.tsx':
        'detail-page section',
    'audits/profitability/[runId]/MarginTrends.tsx':
        'detail-page section',
    // Infleqt Audit 8d — one margin beside an earlier year's.
    'audits/profitability/[runId]/MarginCompare.tsx':
        'detail-page section',
    'audits/inventory/comparison/[runId]/ComparisonRows.tsx':
        'detail-page section',
    'audits/inventory/cut-off/[testId]/CutoffClient.tsx':
        'detail-page section',

    // Epic 66 — frameworks client island that owns the table/cards
    // view toggle. Cards mode is a responsive grid (no clamping
    // needed); table mode delegates fillBody to the inner
    // <DataTable>. Wrapping the toggle outer in <ListPageShell>
    // would compress the toggle chrome unnaturally in cards view.
    'frameworks/FrameworksClient.tsx':
        'Epic 66 toggle — cards = grid (no clamp), table = inner fillBody',
};

// Accept either the raw `ListPageShell` primitive or the `EntityListPage`
// composition (which wraps `ListPageShell` internally — see
// `src/components/layout/EntityListPage.tsx`). Both satisfy the
// viewport-clamped scroll contract this ratchet exists to enforce.
// Only the ESCAPE half reads comment-masked source, and the asymmetry is
// deliberate (#4356). The two directions fail differently: a pattern that
// matches a COMMENT and pulls a page INTO scope produces a false alarm, which
// reddens CI and gets fixed by whoever sees it. One that matches a comment and
// lets a page OUT is silent forever, and nobody chose it. So the escape is
// hardened and the in-scope read is left alone rather than changed for
// symmetry's sake.
const SHELL_IMPORT_RE =
    /['"]@\/components\/layout\/(ListPageShell|EntityListPage)['"]/;
const DATATABLE_IMPORT_RE = /from\s+['"]@\/components\/ui\/table[^'"]*['"]/;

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

interface Finding {
    relPath: string;
    importsDataTable: boolean;
    importsListPageShell: boolean;
    referencesDataTable: boolean;
}

function audit(): Finding[] {
    return walk(APP_ROOT).map((file) => {
        const content = fs.readFileSync(file, 'utf-8');
        return {
            relPath: path
                .relative(APP_ROOT, file)
                .split(path.sep)
                .join('/'),
            importsDataTable: DATATABLE_IMPORT_RE.test(content),
            // The escape hatch, so it reads code and not prose — see the note
            // on SHELL_IMPORT_RE above.
            importsListPageShell: SHELL_IMPORT_RE.test(codeOf(content)),
            referencesDataTable: /\bDataTable\b/.test(content),
        };
    });
}

describe('list-page-shell coverage ratchet', () => {
    const findings = audit();

    test('every DataTable consumer is wrapped, exempt, or only re-exports', () => {
        const violators: string[] = [];
        for (const f of findings) {
            if (!f.importsDataTable) continue;
            if (!f.referencesDataTable) continue;
            if (f.importsListPageShell) continue;
            if (EXEMPTIONS[f.relPath]) continue;
            violators.push(f.relPath);
        }
        if (violators.length > 0) {
            throw new Error(
                `${violators.length} app page(s) import DataTable without wrapping in ListPageShell:\n  ` +
                    violators.join('\n  ') +
                    '\n\nFix options:\n' +
                    '  • Wrap the page in <ListPageShell> (see Risks/Controls/Tasks for the canonical pattern)\n' +
                    '    and add `fillBody` to the primary DataTable.\n' +
                    '  • OR add the file path to EXEMPTIONS in this test with a one-line reason.\n',
            );
        }
    });

    test('no exempt entry has a stale path (file moved/deleted)', () => {
        const stale: string[] = [];
        for (const exemptPath of Object.keys(EXEMPTIONS)) {
            const abs = path.join(APP_ROOT, exemptPath);
            if (!fs.existsSync(abs)) {
                stale.push(exemptPath);
            }
        }
        if (stale.length > 0) {
            throw new Error(
                `EXEMPTIONS contains ${stale.length} stale path(s) — file no longer exists:\n  ` +
                    stale.join('\n  ') +
                    '\n\nRemove these entries; the underlying file was moved or deleted.',
            );
        }
    });

    test('coverage floor is met (defence against the audit collapsing to zero)', () => {
        const migrated = findings.filter(
            (f) => f.importsDataTable && f.importsListPageShell,
        );
        // Snapshot after Epic 48 admin/roles migration — 13 list
        // pages migrated (the regex now also recognises
        // `EntityListPage`, the unified shell that wraps
        // `ListPageShell` internally). The floor stops a future PR
        // from quietly removing the shell from one of them without
        // bumping this number in the same diff (which forces a code
        // review conversation).
        expect(migrated.length).toBeGreaterThanOrEqual(13);
    });
});
