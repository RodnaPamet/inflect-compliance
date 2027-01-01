/**
 * PR-4 — `<EntityDetailLayout>` adoption ratchet.
 *
 * Locks in detail-page adoption of the canonical layout shell at
 * `src/components/layout/EntityDetailLayout.tsx`. Pages migrated in
 * PR-4 (Wave 1) MUST use the shell — listed in `ADOPTED_PAGES` below.
 * Remaining detail pages are tracked in `WAVE_2_DEFERRED` with the
 * planned follow-up PR (PR-4b) — each entry needs a written reason
 * and graduates to `ADOPTED_PAGES` when migrated.
 *
 * Why this ratchet matters:
 *   - 16 entity detail pages in the product. Before PR-4 only Controls
 *     used the shell. Each hand-rolled detail page drifted in header
 *     order, action placement, loading/error/empty handling, and tab
 *     rhythm — every detail page felt slightly different.
 *   - After PR-4 the migrated pages share one shell; future detail
 *     pages MUST adopt the shell at creation time.
 *
 * Pairs with the per-page render adoption tests (mirroring
 * `tests/rendered/control-detail-shell-adoption.test.ts`) which lock
 * the structural assertion that a specific page mounts the shell.
 */
import * as fs from "fs";
import * as path from "path";

const ROOT = path.resolve(__dirname, "../..");
const APP_ROOT = path.resolve(ROOT, "src/app/t/[tenantSlug]/(app)");

interface Adopter {
  /** Path relative to repo root. */
  page: string;
  /** Human-readable entity name. */
  entity: string;
}

/**
 * Detail pages that MUST mount `<EntityDetailLayout>`. Each entry is
 * verified by checking the file's source:
 *   1. imports `EntityDetailLayout` from `@/components/layout/EntityDetailLayout`
 *   2. references `<EntityDetailLayout` somewhere (rendered tag).
 */
const ADOPTED_PAGES: ReadonlyArray<Adopter> = [
  // Wave 1 (PR-4)
  { page: "src/app/t/[tenantSlug]/(app)/agents/runs/[runId]/AgentRunDetailClient.tsx", entity: "WorkflowRun" },
  { page: "src/app/t/[tenantSlug]/(app)/controls/[controlId]/page.tsx", entity: "Control" },
  { page: "src/app/t/[tenantSlug]/(app)/assets/[id]/page.tsx", entity: "Asset" },
  { page: "src/app/t/[tenantSlug]/(app)/frameworks/[frameworkKey]/page.tsx", entity: "Framework" },
  { page: "src/app/t/[tenantSlug]/(app)/access-reviews/[reviewId]/AccessReviewDetailClient.tsx", entity: "Access review" },
  { page: "src/app/t/[tenantSlug]/(app)/audits/cycles/[cycleId]/page.tsx", entity: "Audit cycle" },
  { page: "src/app/t/[tenantSlug]/(app)/audits/packs/[packId]/page.tsx", entity: "Audit pack" },
  // Wave 2 (PR-4b)
  { page: "src/app/t/[tenantSlug]/(app)/risks/[riskId]/page.tsx", entity: "Risk" },
  { page: "src/app/t/[tenantSlug]/(app)/tasks/[taskId]/page.tsx", entity: "Task" },
  { page: "src/app/t/[tenantSlug]/(app)/vendors/[vendorId]/page.tsx", entity: "Vendor" },
  { page: "src/app/t/[tenantSlug]/(app)/policies/[policyId]/page.tsx", entity: "Policy" },
  { page: "src/app/t/[tenantSlug]/(app)/tests/runs/[runId]/page.tsx", entity: "Test run" },
  // NIS2 Article 23 incident response
  { page: "src/app/t/[tenantSlug]/(app)/incidents/[incidentId]/page.tsx", entity: "Incident" },
  // Agent register — server page delegates to AgentDetailClient, which mounts
  // <EntityDetailLayout> (same pattern as access-reviews and BIA). This page is
  // the first UI for the policy card, tool pins, ASI coverage and the circuit
  // breaker; before it they were reachable only by API.
  { page: "src/app/t/[tenantSlug]/(app)/agents/[agentId]/AgentDetailClient.tsx", entity: "Registered agent" },
  // A2A peer (#3679) — server page delegates to PeerDetailClient, which mounts
  // <EntityDetailLayout>, the same pattern as the register's detail page.
  { page: "src/app/t/[tenantSlug]/(app)/agents/peers/[peerId]/PeerDetailClient.tsx", entity: "A2A peer" },
  // One of the auditor agent's workpapers (#6034). Server page delegates to
  // WorkpaperDetailClient, which mounts <EntityDetailLayout>.
  { page: "src/app/t/[tenantSlug]/(app)/audits/workpapers/[workpaperId]/WorkpaperDetailClient.tsx", entity: "Audit workpaper" },
  // One external NIS2 assessment (#6287). Server page delegates to the client.
  { page: "src/app/t/[tenantSlug]/(app)/audits/nis2-gap/external/[assessmentId]/ExternalAssessmentDetailClient.tsx", entity: "External NIS2 assessment" },
  // One evidence request (#6039). Server page delegates to the client.
  { page: "src/app/t/[tenantSlug]/(app)/audits/requests/[requestId]/RequestDetailClient.tsx", entity: "Evidence request" },
  // One import of a client's file (Infleqt Audit 6b). Server page delegates to the client.
  { page: "src/app/t/[tenantSlug]/(app)/audits/datasets/[datasetId]/DatasetDetailClient.tsx", entity: "Client data" },
  // One test count (Infleqt Audit 7b). Server page delegates to the client.
  { page: "src/app/t/[tenantSlug]/(app)/audits/inventory/counts/[countId]/CountDetailClient.tsx", entity: "Test count" },
  // One valuation (Infleqt Audit 7c). Server page delegates to the client.
  { page: "src/app/t/[tenantSlug]/(app)/audits/inventory/valuation/[runId]/ValuationClient.tsx", entity: "Valuation" },
  // One ageing (Infleqt Audit 7d). Server page delegates to the client.
  { page: "src/app/t/[tenantSlug]/(app)/audits/inventory/ageing/[runId]/AgeingClient.tsx", entity: "Ageing" },
  // One margin (Infleqt Audit 8a). Server page delegates to the client.
  { page: "src/app/t/[tenantSlug]/(app)/audits/profitability/[runId]/MarginClient.tsx", entity: "Margin" },
  // One count brought to another day (Infleqt Audit 7e). Server page delegates to the client.
  { page: "src/app/t/[tenantSlug]/(app)/audits/inventory/comparison/[runId]/ComparisonClient.tsx", entity: "Comparison" },
  { page: "src/app/t/[tenantSlug]/(app)/audits/inventory/cut-off/[testId]/CutoffClient.tsx", entity: "CutoffTest" },
  // Islestone module A3b — a PM work item, on EntityDetailLayout through WorkItemDetail.
  { page: "src/components/pm/work-items/WorkItemDetail.tsx", entity: "PM work item" },
  // Islestone module A24 — a PM page, on EntityDetailLayout through PageView.
  { page: "src/components/pm/pages/PageView.tsx", entity: "PM page" },
  { page: "src/components/pm/pages/versions/PageVersionsView.tsx", entity: "PM page's versions" },
  // Islestone module A16d — a PM goal and a PM initiative.
  { page: "src/components/pm/goals/GoalView.tsx", entity: "PM goal" },
  { page: "src/components/pm/goals/InitiativeView.tsx", entity: "PM initiative" },
  // Islestone module A39b and A39e — one PM import, from a file or from Jira.
  { page: "src/components/pm/import/ImportView.tsx", entity: "PM import" },
  // Inflect Business P03.2b — CRM's record pages.
  { page: "src/app/t/[tenantSlug]/(app)/crm/accounts/[accountId]/AccountProfileClient.tsx", entity: "CRM account" },
  { page: "src/app/t/[tenantSlug]/(app)/crm/leads/[leadId]/LeadDetailClient.tsx", entity: "CRM lead" },
  { page: "src/app/t/[tenantSlug]/(app)/crm/people/[personId]/PersonProfileClient.tsx", entity: "CRM person" },
  // Inflect Business P03.3c — one CRM import.
  { page: "src/app/t/[tenantSlug]/(app)/crm/imports/[importId]/ImportDetailClient.tsx", entity: "CRM import" },
  // Inflect Business P06.3c — one CRM quote.
  { page: "src/app/t/[tenantSlug]/(app)/crm/quotes/[quoteId]/QuoteClient.tsx", entity: "CRM quote" },
  // Inflect Business P20.3c — one ERP bank account.
  { page: "src/app/t/[tenantSlug]/(app)/erp/bank/accounts/[bankAccountId]/BankAccountClient.tsx", entity: "ERP bank account" },
  // Inflect Business P21.4 — one ERP payment batch.
  { page: "src/app/t/[tenantSlug]/(app)/erp/payments/[batchId]/PaymentBatchClient.tsx", entity: "ERP payment batch" },
  // Inflect Business P15.3b — one ERP journal; one ERP account's ledger.
  { page: "src/app/t/[tenantSlug]/(app)/erp/journals/[journalId]/JournalClient.tsx", entity: "ERP journal" },
  { page: "src/app/t/[tenantSlug]/(app)/erp/ledger/accounts/[accountId]/AccountLedgerClient.tsx", entity: "ERP account ledger" },
  { page: "src/app/t/[tenantSlug]/(app)/erp/tax/packages/[packageId]/PackageClient.tsx", entity: "ERP tax package" },
  // One invoice or note, and one supplier bill. Each server page delegates to its client.
  { page: "src/app/t/[tenantSlug]/(app)/erp/invoices/[invoiceId]/InvoiceClient.tsx", entity: "ERP invoice" },
  { page: "src/app/t/[tenantSlug]/(app)/erp/bills/[billId]/BillClient.tsx", entity: "ERP supplier bill" },
  // Inflect Business P22.1 — one employment. Server page delegates to the client.
  { page: "src/app/t/[tenantSlug]/(app)/erp/hr/[employmentId]/EmploymentClient.tsx", entity: "ERP employment" },
  { page: "src/app/t/[tenantSlug]/(app)/erp/assets/[assetId]/AssetClient.tsx", entity: "ERP fixed asset" },
  // Inflect Business P23 — one pay run.
  { page: "src/app/t/[tenantSlug]/(app)/erp/hr/payroll/[runId]/PayRunClient.tsx", entity: "ERP pay run" },
  // Inflect Business P24 — one payroll declaration; one sick note or benefit application.
  { page: "src/app/t/[tenantSlug]/(app)/erp/hr/declarations/[declarationId]/DeclarationClient.tsx", entity: "ERP payroll declaration" },
  { page: "src/app/t/[tenantSlug]/(app)/erp/hr/benefits/[documentId]/DocumentClient.tsx", entity: "ERP benefit document" },
  { page: "src/app/t/[tenantSlug]/(app)/erp/close/[runId]/RunClient.tsx", entity: "ERP month close" },
  { page: "src/app/t/[tenantSlug]/(app)/erp/financial-statements/[setId]/SetClient.tsx", entity: "ERP financial statements" },
  { page: "src/app/t/[tenantSlug]/(app)/erp/filings/packets/[packetId]/PacketClient.tsx", entity: "ERP filing packet" },
  // Inflect Business P27 — one move to ERP, one set of migrated records, one trial month.
  { page: "src/app/t/[tenantSlug]/(app)/erp/cutover/[cutoverId]/CutoverDetailClient.tsx", entity: "ERP cutover" },
  { page: "src/app/t/[tenantSlug]/(app)/erp/migration/[packId]/PackClient.tsx", entity: "ERP migration pack" },
  { page: "src/app/t/[tenantSlug]/(app)/erp/parallel/[runId]/ParallelRunClient.tsx", entity: "ERP parallel run" },
  // Inflect Business P09.1b — one CRM marketing list.
  { page: "src/app/t/[tenantSlug]/(app)/crm/marketing/lists/[listId]/ListDetailClient.tsx", entity: "CRM marketing list" },
  { page: "src/app/t/[tenantSlug]/(app)/crm/marketing/campaigns/[campaignId]/CampaignClient.tsx", entity: "CRM marketing campaign" },
  // One agent, read-only, on the process canvas (Phase 2 of
  // docs/ai-architecture/langflow.md). Server page delegates to
  // AgentCanvasClient, which mounts <EntityDetailLayout>.
  { page: "src/app/t/[tenantSlug]/(app)/processes/agents/[agentId]/AgentCanvasClient.tsx", entity: "Agent on the canvas" },
  // The same agent's flow editor (Phases 3 and 4 of langflow.md). Server page
  // delegates to AgentFlowClient, which mounts <EntityDetailLayout>.
  { page: "src/app/t/[tenantSlug]/(app)/processes/agents/[agentId]/flow/AgentFlowClient.tsx", entity: "Agent flow editor" },
  // Business Continuity (BIA) — server page delegates to BiaDetailClient
  // which mounts <EntityDetailLayout> (same pattern as access-reviews).
  { page: "src/app/t/[tenantSlug]/(app)/audits/business-continuity/[id]/BiaDetailClient.tsx", entity: "Business impact analysis" },
];

/**
 * Detail pages deferred for migration. PR-4b graduated all five
 * Wave-2 entries to `ADOPTED_PAGES`; the list is empty.
 *
 * If a future PR genuinely needs to defer a detail-page migration,
 * add an entry here with a written reason >= 20 chars and the
 * planned follow-up. The post-loop assertion caps the list at 5
 * entries — graduate, don't grow.
 */
const WAVE_2_DEFERRED: ReadonlyArray<{ page: string; entity: string; reason: string }> = [
  {
    page: 'src/app/t/[tenantSlug]/(app)/admin/integrations/[connectionId]/reconciliation/page.tsx',
    entity: 'legacy reconciliation queue',
    reason:
      'Not a detail page. It sits UNDER a [connectionId] route, which is what '
      + 'brings it into this guard\'s scope, but it renders a LIST — accounts '
      + 'awaiting a decision on one run — on ListPageShell + DataTable + '
      + 'FilterToolbar, which is the list-page composition rather than the '
      + 'entity-detail one. EntityDetailLayout would frame a queue as a record '
      + 'with fields, and the thing a reviewer needs is a table they can filter, '
      + 'sort and bulk-select. The surface it belongs to is the connection '
      + 'detail page, which IS adopted; this is that page\'s list.',
  },
    {
        page: 'src/app/t/[tenantSlug]/(app)/risks/ai-systems/[systemId]/page.tsx',
        entity: 'AiSystem',
        reason:
            'EU AI Act AI-system detail is a lightweight read-only classification view (PageHeader + back={smart} + a few cards + conformity-draft actions), not a tabbed entity-detail surface. Graduate to EntityDetailLayout if/when it grows tabs (evidence, activity).',
    },
    {
        page: 'src/app/t/[tenantSlug]/(app)/admin/integrations/[connectionId]/page.tsx',
        entity: 'IntegrationConnection',
        reason:
            'Admin per-connection outcome view — a header + Sync-now action + a single check-run table, not a tabbed entity-detail surface. It emulates the SharePoint health dashboard, not an EntityDetailLayout page.',
    },
];

function read(rel: string): string | null {
  const abs = path.resolve(ROOT, rel);
  if (!fs.existsSync(abs)) return null;
  return fs.readFileSync(abs, "utf8");
}

describe("EntityDetailLayout adoption — PR-4", () => {
  describe.each(ADOPTED_PAGES)(
    "$entity detail ($page)",
    ({ page, entity }) => {
      const src = read(page);

      it("file exists at the documented path", () => {
        expect(src).not.toBeNull();
      });

      it("imports EntityDetailLayout from the canonical layout module", () => {
        expect(src).toMatch(
          /import\s+\{[^}]*\bEntityDetailLayout\b[^}]*\}\s+from\s+['"]@\/components\/layout\/EntityDetailLayout['"]/,
        );
      });

      it("renders <EntityDetailLayout> at least once", () => {
        expect(src).toMatch(/<EntityDetailLayout\b/);
      });

      it("does not regress to a hand-rolled top-level header for the migrated entity", () => {
        // The pre-migration shape was a flex header with a back link
        // (`<Link className="text-content-muted hover:text-content-emphasis...">`)
        // immediately followed by an inline `<Heading level={1}>`.
        // Once migrated, the back link is the shell's `back` prop.
        // Reject any reintroduction of the hand-rolled `← Back` link
        // outside the shell prop value.
        //
        // We allow `back={{ href: ..., label: ... }}` (the shell prop)
        // but reject a literal `← ` followed by `</Link>` at the same
        // indentation as the heading — that's the old shape.
        const handRolledBack = /<Link[^>]*>\s*←\s*[^<]+<\/Link>/.test(src ?? "");
        expect({ entity, handRolledBack }).toEqual({ entity, handRolledBack: false });
      });
    },
  );

  it("Wave-2 deferred entries are real files with documented reasons", () => {
    for (const { page, reason } of WAVE_2_DEFERRED) {
      const abs = path.resolve(ROOT, page);
      expect(fs.existsSync(abs)).toBe(true);
      expect(reason.length).toBeGreaterThan(20);
    }
  });

  it("Wave-2 backlog is bounded — graduate entries to ADOPTED_PAGES, do not grow this list", () => {
    // Bumping this means we're putting MORE detail pages on the
    // hand-rolled side. Should only ever shrink.
    expect(WAVE_2_DEFERRED.length).toBeLessThanOrEqual(5);
  });

  it("every detail-page route under `src/app/t/[tenantSlug]/(app)` is either adopted or explicitly deferred", () => {
    // Walk app pages and find every `*/[*]/page.tsx` route. Each must
    // appear in ADOPTED_PAGES, WAVE_2_DEFERRED, or KNOWN_NON_DETAIL.
    const adopted = new Set(ADOPTED_PAGES.map((a) => a.page));
    // Some pages have their layout in a sibling Client component
    // (e.g. access-reviews/[reviewId]/page.tsx is a thin server shell
    // that delegates to AccessReviewDetailClient.tsx). Treat the page
    // file as covered if its directory contains any adopted file.
    const adoptedDirs = new Set<string>();
    for (const a of ADOPTED_PAGES) {
      adoptedDirs.add(path.dirname(a.page));
    }
    const deferred = new Set(WAVE_2_DEFERRED.map((d) => d.page));

    // Routes that are nested sub-pages of a parent entity (e.g. tests
    // sub-page under controls) — these have their own layout needs and
    // are not the entity's primary detail surface. Documented here so
    // the ratchet doesn't flag them.
    const KNOWN_NON_PRIMARY_DETAIL = new Set<string>([
      "src/app/t/[tenantSlug]/(app)/audits/cycles/[cycleId]/readiness/page.tsx",
      "src/app/t/[tenantSlug]/(app)/controls/[controlId]/tests/[planId]/page.tsx",
      // PR-Q — tenant-wide test-plan detail; thin wrapper around the shared
      // <TestPlanDetailView> (same non-primary sub-page as the control-scoped one).
      "src/app/t/[tenantSlug]/(app)/tests/plans/[planId]/page.tsx",
      "src/app/t/[tenantSlug]/(app)/frameworks/[frameworkKey]/diff/page.tsx",
      "src/app/t/[tenantSlug]/(app)/frameworks/[frameworkKey]/install/page.tsx",
      "src/app/t/[tenantSlug]/(app)/frameworks/[frameworkKey]/templates/page.tsx",
      // NIS2 self-assessment sub-views (not entity-detail pages — they
      // render the gap-assessment / readiness surfaces, with their own
      // back-link to the NIS2 framework detail).
      "src/app/t/[tenantSlug]/(app)/frameworks/[frameworkKey]/readiness/page.tsx",
      "src/app/t/[tenantSlug]/(app)/frameworks/[frameworkKey]/self-assessment/page.tsx",
      // NIS2 gap-assessment assignee answer page — a scoped question FORM, not
      // an entity-detail surface; carries its own PageHeader + BackAffordance.
      "src/app/t/[tenantSlug]/(app)/audits/nis2-gap/respond/[assignmentId]/page.tsx",
      // Infleqt Audit 4Uc — the evidence request's EDIT form, the same page as
      // creating one (owner decision 111); the request's detail is its parent.
      "src/app/t/[tenantSlug]/(app)/audits/requests/[requestId]/edit/page.tsx",
      // #2861 — a scoped SETTINGS surface for one MCP connection (how far an
      // agent may go when driving a write to it), not the connection's detail
      // page. Same shape as the NIS2 respond form above: its own
      // PageBreadcrumbs + BackAffordance, one Card, no tabs and no entity
      // header. It has two [param] segments only because the connection id
      // is in the path, which is what the detail-page heuristic keys on.
      "src/app/t/[tenantSlug]/(app)/admin/external-write-policy/[connectionId]/page.tsx",
      "src/app/t/[tenantSlug]/(app)/issues/[issueId]/page.tsx", // legacy redirect → /tasks/[id]
      // AGENTIC UI 1/4 (#2427) redirect shim → /agents/[agentId], which IS
      // adopted (see the registry above). Same class as the /issues shim: a
      // one-line `redirect()` that renders no detail surface at all, so there
      // is nothing for `EntityDetailLayout` to be the layout OF.
      "src/app/t/[tenantSlug]/(app)/admin/agents/[agentId]/page.tsx",
      "src/app/t/[tenantSlug]/(app)/admin/vendor-templates/[templateId]/page.tsx",
      "src/app/t/[tenantSlug]/(app)/admin/vendor-assessment-reviews/[assessmentId]/page.tsx",
      // Islestone module A3: one PM project's work items, a LIST on
      // EntityListPage that sits under [projectKey] only because the project
      // is in the path, as the reconciliation queue above sits under its
      // connection. The project's own record page arrives with the module's
      // settings.
      "src/app/t/[tenantSlug]/(app)/pm/projects/[projectKey]/page.tsx",
      // Islestone module A6c: one PM cycle's work items, the same LIST on
      // EntityListPage with the cycle's figures above, under [cycleId] only
      // because the cycle is in the path.
      "src/app/t/[tenantSlug]/(app)/pm/cycles/[cycleId]/page.tsx",
      // Islestone module A23d: one saved PM dashboard, a DashboardLayout page of
      // widgets, not a record's detail.
      "src/app/t/[tenantSlug]/(app)/pm/analytics/dashboards/[dashboardId]/page.tsx",
      // Islestone module A8c: one PM intake form, a DashboardLayout page that
      // renders the form to send a request through, not a record's detail.
      "src/app/t/[tenantSlug]/(app)/pm/forms/[formId]/page.tsx",
      // Islestone module A8d: a PM project's Intake, the requests split view
      // under [projectKey] only because the project is in the path.
      "src/app/t/[tenantSlug]/(app)/pm/projects/[projectKey]/intake/page.tsx",
      // Islestone module A7b: a PM project's milestones (a DashboardLayout
      // list, under [projectKey] only because the project is in the path) and
      // one milestone's work items, the same LIST on EntityListPage with the
      // milestone's figures above.
      "src/app/t/[tenantSlug]/(app)/pm/projects/[projectKey]/milestones/page.tsx",
      "src/app/t/[tenantSlug]/(app)/pm/projects/[projectKey]/milestones/[milestoneId]/page.tsx",
      // Islestone module A12g2: a PM project's recipient lists, a DashboardLayout
      // list, under [projectKey] only because the project is in the path.
      "src/app/t/[tenantSlug]/(app)/pm/projects/[projectKey]/recipient-lists/page.tsx",
      // Islestone module 8.4d: who can see a PM project, a list of people on a
      // DashboardLayout, likewise.
      "src/app/t/[tenantSlug]/(app)/pm/projects/[projectKey]/people/page.tsx",
      // Islestone module 7.4a: a PM project's status, figures and lists of its
      // items on a DashboardLayout, likewise.
      "src/app/t/[tenantSlug]/(app)/pm/projects/[projectKey]/status/page.tsx",
      // Islestone module 7.4b: its status reports, a list, and one report, a document
      // read from top to bottom on a DashboardLayout (one column, no tabs).
      "src/app/t/[tenantSlug]/(app)/pm/projects/[projectKey]/status/reports/page.tsx",
      "src/app/t/[tenantSlug]/(app)/pm/projects/[projectKey]/status/reports/[reportId]/page.tsx",
      // Islestone module A33c: a checklist's editor (a form on DashboardLayout) and one
      // record of it (a phone-first form on DashboardLayout: one column, no tabs), and a
      // PM project's own checklists and records, LISTS under [projectKey] only because
      // the project is in the path.
      "src/app/t/[tenantSlug]/(app)/pm/checklists/[checklistId]/page.tsx",
      "src/app/t/[tenantSlug]/(app)/pm/checklists/records/[recordId]/page.tsx",
      "src/app/t/[tenantSlug]/(app)/pm/projects/[projectKey]/checklists/page.tsx",
      "src/app/t/[tenantSlug]/(app)/pm/projects/[projectKey]/checklists/new/page.tsx",
      "src/app/t/[tenantSlug]/(app)/pm/projects/[projectKey]/checklists/records/page.tsx",
      // Islestone module A24: a PM project's page tree (a DashboardLayout list,
      // under [projectKey] only because the project is in the path), and a page's
      // route file, which renders PageView, listed as adopted above.
      "src/app/t/[tenantSlug]/(app)/pm/projects/[projectKey]/pages/page.tsx",
      "src/app/t/[tenantSlug]/(app)/pm/pages/[pageId]/page.tsx",
      // Islestone module A27c: a page's print view, a document for paper with no
      // detail chrome, as the Statement of Applicability's.
      "src/app/t/[tenantSlug]/(app)/pm/pages/[pageId]/print/page.tsx",
      // Islestone module A27b: a page's versions' route file, which renders
      // PageVersionsView, listed as adopted above.
      "src/app/t/[tenantSlug]/(app)/pm/pages/[pageId]/versions/page.tsx",
      // Islestone module A16d: a goal's and an initiative's route files, which
      // render GoalView and InitiativeView, listed as adopted above.
      "src/app/t/[tenantSlug]/(app)/pm/roadmap/goals/[goalId]/page.tsx",
      "src/app/t/[tenantSlug]/(app)/pm/roadmap/initiatives/[initiativeId]/page.tsx",
      // A PM work item's page renders WorkItemDetail, the module's component
      // (src/components/pm, the map's placement) that mounts
      // EntityDetailLayout and is listed as adopted above; the route file
      // only resolves the key.
      "src/app/t/[tenantSlug]/(app)/pm/work-items/[workItemKey]/page.tsx",
      // Islestone module A4a: a PM team's workflow, the LIST of its states on
      // EntityListPage, under [teamId] only because the team is in the path.
      "src/app/t/[tenantSlug]/(app)/admin/pm/teams/[teamId]/page.tsx",
      // Islestone module A10b: a PM type's fields, the LIST of its field rules
      // on EntityListPage, under [typeId] only because the type is in the path.
      "src/app/t/[tenantSlug]/(app)/admin/pm/work-item-types/[typeId]/page.tsx",
      // Islestone module A13d4: a PM type's review steps, the LIST of them on
      // EntityListPage, under [typeId] only because the type is in the path.
      "src/app/t/[tenantSlug]/(app)/admin/pm/work-item-types/[typeId]/review-steps/page.tsx",
      // Islestone module A14c: a team's working calendar, a settings form over
      // the team in the path, no entity of its own.
      "src/app/t/[tenantSlug]/(app)/admin/pm/working-calendars/[teamId]/page.tsx",
      // Islestone module A37d: a webhook's delivery log, the LIST of its
      // deliveries on EntityListPage, under [webhookId] only because the
      // webhook is in the path.
      "src/app/t/[tenantSlug]/(app)/admin/pm/webhooks/[webhookId]/page.tsx",
      // Islestone module A39b: one PM import's route file, which renders
      // ImportView, listed as adopted above.
      "src/app/t/[tenantSlug]/(app)/admin/pm/import/[importId]/page.tsx",
      // Infleqt Audit 7b: counting in the store, one test count's lines as cards
      // to type into. The count's own page, listed as adopted above, is beside it.
      "src/app/t/[tenantSlug]/(app)/audits/inventory/counts/[countId]/enter/page.tsx",
    ]);

    function walk(dir: string, out: string[] = []): string[] {
      if (!fs.existsSync(dir)) return out;
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full, out);
        else if (e.name === "page.tsx") out.push(full);
      }
      return out;
    }
    const allPages = walk(APP_ROOT)
      .map((abs) => path.relative(ROOT, abs))
      // Detail pages have a SECOND `[param]` segment beyond the
      // outer `[tenantSlug]`. Plain list/dashboard routes only have
      // the tenant slug — we filter those out.
      .filter((rel) => (rel.match(/\[[^\]]+\]/g) ?? []).length >= 2);

    const unknown: string[] = [];
    for (const page of allPages) {
      if (adopted.has(page)) continue;
      if (deferred.has(page)) continue;
      if (KNOWN_NON_PRIMARY_DETAIL.has(page)) continue;
      // page may be covered indirectly by a sibling Client component
      const dir = path.dirname(page);
      if (adoptedDirs.has(dir)) continue;
      unknown.push(page);
    }
    expect(unknown).toEqual([]);
  });
});
