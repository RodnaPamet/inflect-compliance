/**
 * RQ4-1 — Page/subpage segregation source of truth.
 *
 * Every tenant-scoped route is classified as either:
 *
 *   - MAIN     — a top-level sidebar destination. NO back affordance.
 *   - SUBPAGE  — every other route. MUST mount a back affordance.
 *
 * This file is the single structural fact every later RQ4 ratchet reads
 * from. When a new route lands under `src/app/t/[tenantSlug]/(app)/`, it
 * MUST be added here — RQ4-1's ratchet (`tests/guards/rq4-1-page-segregation.test.ts`)
 * walks the filesystem and fails CI if a `page.tsx` exists that this file
 * does not classify.
 *
 * Routes are stored without the `/t/[tenantSlug]` prefix — they're written
 * as the user sees them in the address bar (e.g. `/risks`, `/risks/[riskId]`).
 * Dynamic segments use the Next.js `[param]` form verbatim so the file is
 * grep-able against the route tree.
 */

export type RouteClass = 'main' | 'subpage' | 'unknown';

/**
 * Subpages that intentionally DO NOT render `<BackAffordance>`.
 *
 *   - **Redirect shims** (`/controls/new`, `/risks/new`, `/issues/*`) —
 *     these files only call `redirect()`; there's no UI to attach the
 *     affordance to.
 *   - **Auth + onboarding flow pages** (`/auth/mfa`, `/onboarding`) —
 *     a back affordance would let the user bypass a required gating
 *     step. Wrong affordance for the page's job.
 *   - **Print views** (`/reports/soa/print`) — print CSS hides nav chrome
 *     anyway, and the print page has its own minimal frame.
 *
 * The RQ4-10 cohort-sweep ratchet reads this list and exempts every
 * entry from the positive-coverage assertion. Add an entry HERE with a
 * comment naming the reason; never silently strip a BackAffordance
 * import from a page.
 */
/**
 * MAIN pages on which `<BackAffordance noFallback />` is intentionally
 * mounted. The OB-H invariant "no MAIN page renders an IA-canonical
 * back fallback" still holds — these pages mount the affordance in
 * `noFallback` mode, which returns null when there's no in-tab
 * referrer. The user only ever sees a back link when they actually
 * arrived from somewhere in the app.
 *
 * Use this for top-level destinations that are routinely deep-linked
 * from other sections (e.g. `/clauses` reached from a framework's page and
 * `/findings` from `/audits`). The cohort sweep ratchet checks for `noFallback` on
 * every entry here.
 */
export const REFERRER_ONLY_BACK_MAIN_PAGES: readonly string[] = [
    '/clauses',   // linked from the ISO 27001 framework page (#4738)
    '/findings',  // deep-linked from /audits (Internal Audit)
] as const;

export const BACK_AFFORDANCE_EXEMPT_SUBPAGES: readonly string[] = [
    '/admin/agents',                  // redirect shim → /agents
    '/admin/agents/[agentId]',        // redirect shim → /agents/[agentId]
    '/admin/agents/review-quality',   // redirect shim → /agents/review-quality
    '/admin/mcp/agent-receipts',      // redirect shim → /agents/receipts
    '/admin/mcp/quarantine',          // redirect shim → /agents/quarantine
    '/agent-proposals',               // redirect shim → /agents/proposals
    '/agent-runs',                    // redirect shim → /agents/runs
    '/assets/new',            // redirect shim → /assets?create=1
    '/audits/new',            // redirect shim → /audits?create=1
    '/audits/readiness',      // redirect shim → /audits/cycles (unified list)
    '/auth/mfa',              // auth flow — back would bypass MFA challenge
    '/controls/new',          // redirect shim → /controls?create=1
    '/issues/[issueId]',      // legacy redirect → /tasks/[taskId]
    '/issues/dashboard',      // legacy redirect → /tasks (dashboard retired, TP-7)
    '/issues/new',            // legacy redirect → /tasks/new
    '/onboarding',            // forced flow — back would skip a required step
    '/policies/new',          // redirect shim → /policies?create=1
    '/policies/templates',    // redirect shim → /policies?create=1&template=1
    '/reports/soa/print',     // print view, chrome-less by design
    '/risks/new',             // redirect shim → /risks?create=1
    '/tasks/dashboard',       // redirect shim → /tasks (dashboard merged into list, TP-7)
    '/tasks/new',             // redirect shim → /tasks?create=1
    // R3-P3 — parent navigation is PageBreadcrumbs (Dashboard › Tests › …)
    // plus the shared TestsSubNav spine, the richer form PageHeader itself
    // prefers over a one-tap back affordance.
    '/tests/due',
    '/tests/dashboard',
    '/vendors/new',           // redirect shim → /vendors?create=1
] as const;

/**
 * Subpages that still need `<BackAffordance>` mounted in their page tree.
 *
 * These pages don't use `<EntityDetailLayout>` (so RQ4-5/6/7/8's
 * one-line `back={{ smart: true }}` doesn't apply) and don't yet use
 * `<PageHeader>` (so the foundations PR's seam doesn't reach them).
 * Each one needs a manual edit: add the BackAffordance import + mount
 * the component above the page title.
 *
 * The RQ4-10 cohort sweep ratchet treats this list as a temporary
 * waiver — entries here pass the positive-coverage assertion, but the
 * ratchet enforces that the list NEVER GROWS. The list is expected to
 * shrink to `[]` over follow-up PRs; the structural invariant
 * (mount on every subpage) is the long-term shape.
 *
 * To migrate a page off this list:
 *   1. Add `import { BackAffordance } from '@/components/nav/BackAffordance';`
 *   2. Render `<BackAffordance />` as the first child of the page's
 *      outermost wrapper, above the title.
 *   3. Remove the entry from this list — CI confirms the mount.
 */
export const BACK_AFFORDANCE_COHORT_TODO: readonly string[] = [
] as const;

/**
 * Top-level sidebar destinations. These pages are reached from the primary
 * navigation; they have no parent within the tenant scope. The back
 * affordance is forbidden here.
 */
export const MAIN_PAGES: readonly string[] = [
    // #3870 — ASK. A sidebar destination with NO parent inside the tenant
    // scope, which is this list's definition. The absent parent is deliberate
    // rather than missing: `/agents` is admin-gated, so a breadcrumb there
    // would hand a reader-level page's own audience a link that forbids them.
    '/agents/ask',
    // `/access-reviews` was here and is now a SUBPAGE of `/tests` (#3252). All
    // three clauses of the docstring above were false for it: it has not been in
    // the sidebar since #1538 removed it deliberately, its only link in the whole
    // UI is a button on `/tests`, and forbidding the back affordance is what left
    // a user who arrived that way with no way out — on mobile, no way at all.
    // Reclassifying makes the guard-enforced claim true rather than relaxing the
    // claim to fit; see `canonical-parents.ts` for the parent entry.
    '/admin',
    // AGENTIC UI 1/4 (#2421) — the agent register is a sidebar destination
    // now, so it is MAIN and must NOT render a back affordance. It used to be
    // `/admin/agents`, a SUBPAGE, and carried `back={{ smart: true }}`; both
    // moved in the same diff.
    '/agents',
    '/assets',
    '/audits',
    '/calendar',
    '/clauses',
    '/controls',
    '/coverage',
    // Inflect Business P01 — the module homes and their first slices. Each is
    // a destination of the module rail, which stands in the sidebar's place
    // while a module is open, and the rail has no parent inside the tenant
    // scope: the switcher, not a back link, is the way out of a module.
    '/crm',
    '/crm/accounts',
    '/crm/deals',
    '/crm/inbox',
    '/crm/bookings',
    '/crm/leads',
    '/crm/orders',
    '/crm/reports',
    '/crm/search',
    '/crm/tasks',
    '/dashboard',
    '/erp',
    // P18: fixed assets, the month close and the annual statements.
    '/erp/assets',
    '/erp/close',
    '/erp/financial-statements',
    // P35: the five steps that close a tax year.
    '/erp/year-end',
    // P19: the tax filing calendar, its decisions and its submissions.
    '/erp/deadlines',
    '/erp/filings',
    '/erp/mandates',
    // P20.3c: the bank of a book, a rail destination.
    '/erp/bank',
    // P25.2c: stock and the clerk's warehouse page, rail destinations.
    '/erp/inventory',
    // P15.3b: the general ledger and its journals, rail destinations.
    '/erp/journals',
    '/erp/ledger',
    // P26: what the stock is worth, and its check against the ledger with the Audit export.
    '/erp/stock-reconciliation',
    '/erp/stock-value',
    '/erp/tax',
    // The invoices, the bills, whom they are from and for, and the books' set-up.
    '/erp/invoices',
    '/erp/bills',
    '/erp/customers',
    '/erp/suppliers',
    // P31: who owes the company what, and the reminders a person reads first.
    '/erp/receivables',
    '/erp/books',
    // P25.3d2: the direct sales orders, a rail destination.
    '/erp/sales-orders',
    '/erp/warehouse',
    // P25.3d1: purchasing has a rail row of its own.
    '/erp/purchasing',
    // P22: the employment register, attendance, and leave. P23: payroll, and
    // each person's own payslips.
    '/erp/hr',
    '/erp/hr/attendance',
    // P24: sick notes and benefit applications.
    '/erp/hr/benefits',
    '/erp/hr/payroll',
    '/erp/hr/payroll/own',
    '/erp/hr/team',
    // P21: the payment batches and the cash forecast of a book, rail destinations.
    '/erp/payments',
    '/erp/cash',
    // P27: the move from the former system to ERP, a rail destination.
    '/erp/cutover',
    '/evidence',
    '/findings',
    '/framework-updates',
    '/issues',
    '/notifications',
    // The Islestone module's home (module map, F1) and its rail's work items
    // and projects (A3), saved views (A5c4), cycles (A6c), forms (A8c), intake (A8d), the Inbox (A12f), the goals (A16d) and the workload (A21c), rail destinations as above.
    '/pm',
    '/pm/analytics',
    '/pm/automations',
    '/pm/checklists',
    '/pm/cycles',
    '/pm/forms',
    '/pm/inbox',
    '/pm/intake',
    '/pm/pages',
    '/pm/projects',
    '/pm/roadmap',
    '/pm/search',
    '/pm/time',
    '/pm/views',
    '/pm/work-items',
    '/pm/workload',
    '/policies',
    '/processes',
    '/reports',
    '/risks',
    '/tasks',
    '/tests',
    '/vendors',
] as const;

/**
 * Every other tenant-scoped route. The back affordance is required here
 * (unless listed in `BACK_AFFORDANCE_EXEMPT_SUBPAGES`).
 *
 * Dynamic segments are written as `[param]` and matched literally — the
 * `classifyRoute` helper normalises a runtime pathname to the same form
 * before lookup.
 */
export const SUBPAGES: readonly string[] = [
    // Access reviews. The LIST is a subpage too (#3252) — reached only from the
    // button on `/tests`, never from the sidebar.
    '/access-reviews',
    '/access-reviews/[reviewId]',

    // Company papers (Inflect Business P38): reached from the Tasks page's
    // Views menu and from each paper's task, never from the sidebar.
    '/company-papers',

    // Admin subpages
    // `/admin/agents*` are REDIRECT SHIMS now (#2427/#2428) — the real pages
    // live under `/agents`. Classified so the RQ4-1 ratchet can see them; back
    // affordance exempted below, as for every other redirect shim.
    '/admin/agents',
    '/admin/agents/[agentId]',
    '/admin/agents/review-quality',
    // The Step 4b reconciliation queue. A SUBPAGE, not MAIN: it is reached only
    // from the connection it belongs to, never from the sidebar — a queue is
    // meaningless without the connection and the run that produced it.
    '/admin/integrations/[connectionId]/reconciliation',
    '/admin/api-keys',
    '/admin/audit-log',
    '/admin/billing',
    '/admin/devices',
    '/admin/dsar-requests',
    '/admin/external-auditors',
    '/admin/entra',
    '/admin/identity-joiner-passes',
    '/admin/identity-leaver-passes',
    '/admin/identity-write-journal',
    // #2861 — reached from the external-tools page for one connection, never
    // from the nav. The sibling of identity-write-policy below it, for the
    // third-party-system authority rather than the directory one.
    '/admin/external-write-policy/[connectionId]',
    '/admin/identity-write-policy',
    '/admin/ai-features',
    // P11.3c2b: the agent builder, reached from AI features (U25).
    '/admin/agent-builder',
    '/admin/modules',
    '/admin/notes-vault',
    '/admin/integrations',
    '/admin/integrations/sharepoint-health',
    '/admin/integrations/[connectionId]',
    '/admin/integrations/identity-accounts',
    '/admin/mcp',
    // Redirect shims — the pages moved to /agents/receipts and
    // /agents/quarantine (#2437).
    '/admin/mcp/agent-receipts',
    '/admin/mcp/quarantine',
    // P04.2c: CRM's section of the admin console (behind the module gate).
    '/admin/crm',
    // P06.3d: its product catalogue and quote settings.
    '/admin/crm/products',
    '/admin/crm/quote-settings',
    // P07.2b: its accounting connections.
    '/admin/crm/accounting',
    // P08.1b: its mailbox and calendar connections.
    '/admin/crm/channels',
    // P08.3c: its booking schedules.
    '/admin/crm/booking-schedules',
    '/admin/crm/automation-rules',
    '/admin/crm/rule-templates',
    // P10.1b: its order policy.
    '/admin/crm/order-settings',
    // P10.2b: its stock system.
    '/admin/crm/stock',
    // P10.3b: its delivery-note templates.
    '/admin/crm/delivery-notes',
    // Audit round 2: a former member's private records, handed over.
    '/admin/crm/record-handover',
    // Islestone module A4a: the PM module's section (decision 822).
    '/admin/pm',
    '/admin/pm/teams',
    '/admin/pm/teams/[teamId]',
    '/admin/pm/work-item-types',
    '/admin/pm/work-item-types/[typeId]',
    // Islestone module A13d4: a type's default review steps.
    '/admin/pm/work-item-types/[typeId]/review-steps',
    '/admin/pm/labels',
    '/admin/pm/projects',
    '/admin/pm/project-templates',
    '/admin/pm/intake',
    '/admin/pm/recipient-lists',
    '/admin/pm/calendar-sync',
    '/admin/pm/chat',
    '/admin/pm/time-tracking',
    '/admin/pm/working-calendars',
    '/admin/pm/working-calendars/[teamId]',
    '/admin/pm/workload',
    '/admin/pm/files',
    '/admin/pm/ai-use',
    '/admin/pm/firms',
    '/admin/pm/guests',
    '/admin/pm/public-links',
    '/admin/pm/webhooks',
    '/admin/pm/webhooks/[webhookId]',
    '/admin/pm/import',
    '/admin/pm/import/[importId]',
    '/admin/pm/export',
    '/admin/pm/electrical-design',
    '/admin/pm/electrical-equipment',
    // P16.H: ERP's section of the admin console (behind the module gate).
    '/admin/erp',
    '/admin/members',
    '/admin/notifications',
    '/admin/personnel',
    '/admin/rbac',
    '/admin/privacy',
    '/admin/risk-appetite',
    '/admin/risk-matrix',
    '/admin/roles',
    '/admin/sandbox-runtime',
    '/admin/scim',
    '/admin/security',
    '/admin/sso',
    '/admin/training',
    '/admin/trust-center',
    '/admin/vendor-assessment-reviews',
    '/admin/vendor-assessment-reviews/[assessmentId]',
    '/admin/vendor-templates',
    '/admin/vendor-templates/[templateId]',

    // Agent — every one of the five hangs off the /agents register and is
    // reached from its ViewsMenu (#2436). The two flat legacy paths are
    // redirect shims (#2437).
    '/agent-proposals',
    '/agent-runs',
    '/agents/[agentId]',
    // Added when the RQ4-1 ratchet stopped accepting a WILDCARD match. Both
    // are real Phase 1 pages, both were reachable and shipped, and neither was
    // ever listed: `/agents/decisions` and `/agents/reports` matched
    // `/agents/[agentId]` because `matchesPattern` skips `[param]` segments,
    // so the completeness scan classified them and nobody added an entry.
    '/agents/decisions',
    '/agents/external-tools',
    // #3124 — reached from the external-tools page for one connection, never
    // from the nav. The sibling of `/admin/external-write-policy` above: a
    // parameter set is scoped to a TOOL ON A CONNECTION, and the catalogue is
    // where an operator already has that connection selected.
    '/agents/parameter-sets',
    '/agents/compose',
    // #3679 — A2A peers and one peer, reached from the agents Views menu and
    // from the list's rows.
    '/agents/peers',
    '/agents/peers/[peerId]',
    // Agent memory, Step 9 — what each agent remembers, reached from the
    // agents Views menu.
    '/agents/memory',
    // #3807 — the owner-orphan pass, reached from the agents Views menu.
    '/agents/owner-orphan-pass',
    // #3807 — the pilot auditor's set-up, reached from the agents Views menu.
    '/agents/audit-pilot',
    '/agents/proposals',
    '/agents/quarantine',
    '/agents/receipts',
    '/agents/reports',
    '/agents/review-quality',
    '/agents/runs',
    '/agents/runs/[runId]',

    // Assets
    '/assets/[id]',
    '/assets/import',
    '/assets/new',

    // Audits
    '/audits/auditors',
    '/audits/business-continuity',
    '/audits/business-continuity/[id]',
    '/audits/cycles',
    '/audits/cycles/[cycleId]',
    '/audits/cycles/[cycleId]/readiness',
    '/audits/nis2-gap',
    '/audits/nis2-gap/respond/[assignmentId]',
    '/audits/nis2-gap/external', // #6287 — external (evidence-based) NIS2 assessments
    '/audits/nis2-gap/external/[assessmentId]', // #6287 — one external assessment

    '/audits/new',
    '/audits/packs/[packId]',
    '/audits/readiness',
    '/audits/workpaper-reviews', // #3677 — internal audit's sampled-workpaper queue
    '/audits/workpapers', // #6034 — the auditor agent's workpapers
    '/audits/workpapers/[workpaperId]', // #6034 — one workpaper
    '/audits/requests', // #6039 — evidence requests
    '/audits/requests/[requestId]', // #6039 — one evidence request
    '/audits/requests/import', // #6039 — import evidence requests from a CSV
    '/audits/requests/new', // Infleqt Audit 4Uc — a new evidence request, on its own page
    '/audits/requests/[requestId]/edit', // Infleqt Audit 4Uc — editing one, on the same page
    '/audits/datasets', // Infleqt Audit 6b — client data imported for an audit
    '/audits/datasets/new', // 6b — importing one of the client's files
    '/audits/datasets/[datasetId]', // 6b — one import
    '/audits/inventory', // Infleqt Audit 7a — the items of a client's stock list
    '/audits/inventory/counts', // Infleqt Audit 7b — the auditor's own test counts
    '/audits/inventory/counts/new', // 7b — beginning one
    '/audits/inventory/counts/[countId]', // 7b — one test count
    '/audits/inventory/counts/[countId]/enter', // 7b — counting, on a phone or from paper
    '/audits/inventory/valuation', // Infleqt Audit 7c — cost against what the goods can be sold for
    '/audits/inventory/valuation/new', // 7c — making one
    '/audits/inventory/valuation/[runId]', // 7c — one valuation
    '/audits/inventory/ageing', // Infleqt Audit 7d — slow-moving and obsolete stock
    '/audits/inventory/ageing/new', // 7d — making one
    '/audits/inventory/ageing/[runId]', // 7d — one ageing
    '/audits/inventory/comparison', // Infleqt Audit 7e — counts on another day
    '/audits/inventory/comparison/new', // 7e — making one
    '/audits/inventory/comparison/[runId]', // 7e — one comparison
    '/audits/inventory/cut-off', // 7e — the cut-off tests
    '/audits/inventory/cut-off/new', // 7e — making one
    '/audits/inventory/cut-off/[testId]', // 7e — one cut-off test
    '/audits/profitability', // Infleqt Audit 8a — margin per product and period
    '/audits/profitability/new', // 8a — making one
    '/audits/profitability/[runId]', // 8a — one margin

    // Auth (in-app)
    '/auth/mfa',

    // Controls
    '/controls/[controlId]',
    '/controls/[controlId]/tests/[planId]',
    '/controls/dashboard',
    '/controls/new',
    '/controls/sankey',
    '/controls/templates',

    // CRM (Inflect Business P03.2b): a lead, an account and a person each
    // open from a CRM list or another CRM record, never from the rail.
    '/crm/accounts/[accountId]',
    '/crm/imports',
    '/crm/imports/[importId]',
    '/crm/leads/[leadId]',
    '/crm/people/[personId]',
    // P20.3c: a bank account opens from the bank overview, never from the rail.
    '/erp/bank/accounts/[bankAccountId]',
    // P15.3b: a journal opens from the journal list or a line's trace, an
    // account's ledger from the trial balance; neither from the rail.
    '/erp/journals/[journalId]',
    '/erp/ledger/accounts/[accountId]',
    // P25.3d2: the month's deliveries and the outlets open from the orders list.
    '/erp/sales-orders/deliveries',
    '/erp/sales-orders/outlets',
    // P25.3d1: the other purchasing pages open from the order list's links.
    '/erp/purchasing/bill-matches',
    '/erp/purchasing/reorder',
    '/erp/purchasing/reorder/rules',
    '/erp/purchasing/supplier-terms',
    // P20.3: the bank's transactions and matches open from the bank overview.
    '/erp/bank/transactions',
    '/erp/bank/matches',
    '/erp/tax/packages/[packageId]',
    // An invoice and a bill open from their lists; the protocols beside the bills.
    '/erp/invoices/[invoiceId]',
    '/erp/bills/[billId]',
    '/erp/bills/protocols',
    '/erp/assets/[assetId]',
    '/erp/close/[runId]',
    '/erp/financial-statements/[setId]',
    '/erp/filings/packets/[packetId]',
    '/erp/filings/saft',
    // P19: the year's corporate tax opens from the filing register's own tabs.
    '/erp/filings/corporate-tax',
    // P21: a batch opens from the payment list, the payees, amounts and limits
    // beside it; the boxes, vouchers and counts open from the cash forecast.
    '/erp/payments/[batchId]',
    '/erp/payments/amounts',
    '/erp/payments/limits',
    '/erp/payments/payees',
    '/erp/cash/boxes',
    '/erp/cash/counts',
    '/erp/cash/vouchers',
    // P27: one move; the records brought over and the trial month open from it.
    '/erp/cutover/[cutoverId]',
    '/erp/migration',
    '/erp/migration/[packId]',
    '/erp/parallel',
    '/erp/parallel/[runId]',
    // P06.3c: a quote opens from its deal, never from the rail.
    '/crm/quotes/[quoteId]',
    // Islestone module A3: a PM project's work items open from the module's
    // Projects page, never from the rail.
    '/pm/projects/[projectKey]',
    // Islestone module A23d: a saved PM dashboard opens from Analytics.
    '/pm/analytics/dashboards/[dashboardId]',
    // Islestone module A6c: a PM cycle's page opens from the Cycles page.
    '/pm/cycles/[cycleId]',
    // Islestone module A8c: a PM form's page opens from the Forms page.
    '/pm/forms/[formId]',
    // Islestone module A12e: a person's own notification preferences, from the
    // digest's email and the Inbox (A12f).
    '/pm/inbox/notification-preferences',
    // Islestone module A38d: a person's linked accounts, from those preferences and
    // from Slack.
    '/pm/inbox/linked-accounts',
    // Islestone module A20c: tabs of the Time entry.
    '/pm/time/timesheets',
    '/pm/time/totals',
    // Islestone module A8d: a PM project's Intake opens from settings → Intake.
    '/pm/projects/[projectKey]/intake',
    // Islestone module A7b: a PM project's milestones open from its page, a
    // milestone's page from them.
    '/pm/projects/[projectKey]/milestones',
    '/pm/projects/[projectKey]/milestones/[milestoneId]',
    // Islestone module A12g2: a PM project's recipient lists open from its page.
    '/pm/projects/[projectKey]/recipient-lists',
    // Islestone module 8.4d: who can see it.
    '/pm/projects/[projectKey]/people',
    // Islestone module 7.4a: and its status.
    '/pm/projects/[projectKey]/status',
    // Islestone module 7.4b: its status reports open from its status, one report from their list.
    '/pm/projects/[projectKey]/status/reports',
    '/pm/projects/[projectKey]/status/reports/[reportId]',
    // Islestone module A33c: a checklist opens from the Checklists page or a
    // project's, a record from their Records tab; a project's from its page.
    '/pm/automations/analytics',
    '/pm/automations/executions',
    '/pm/checklists/[checklistId]',
    '/pm/checklists/new',
    '/pm/checklists/records',
    '/pm/checklists/records/[recordId]',
    '/pm/projects/[projectKey]/checklists',
    '/pm/projects/[projectKey]/checklists/new',
    '/pm/projects/[projectKey]/checklists/records',
    // Islestone module A24: a PM project's pages open from its page, a page from
    // either tree, and a page's versions (A27b) and print view
    // (A27c) from the page.
    '/pm/projects/[projectKey]/pages',
    '/pm/pages/[pageId]',
    '/pm/pages/[pageId]/print',
    '/pm/pages/[pageId]/versions',
    // Islestone module A16d: the PM initiatives, from the goals' tabs; a goal's
    // and an initiative's page, from the lists or an item's breadcrumb.
    '/pm/roadmap/goals',
    '/pm/roadmap/goals/[goalId]',
    '/pm/roadmap/initiatives',
    '/pm/roadmap/initiatives/[initiativeId]',
    // A PM work item's page, from a list's sheet or another item.
    '/pm/work-items/[workItemKey]',
    // P22.1: one employment, opened from the register.
    '/erp/hr/[employmentId]',
    // P23: one pay run, opened from payroll.
    '/erp/hr/payroll/[runId]',
    // P24: declarations 1 and 6 open from payroll; one benefit document and
    // the mandates of its signers open from the documents.
    '/erp/hr/declarations',
    '/erp/hr/declarations/[declarationId]',
    '/erp/hr/declarations/month',
    '/erp/hr/benefits/[documentId]',
    '/erp/hr/benefits/log',
    '/erp/hr/benefits/mandates',
    // P06.3d: the finance queue opens from the CRM home, for finance reviewers.
    '/crm/finance',
    // P07.2b: finance's accounting links open from the finance queue.
    '/crm/finance/accounting',
    // P10.3b: fulfilment opens from the CRM home, for fulfilment operators
    // and sales managers.
    '/crm/fulfilment',
    // P09.1b: marketing opens from the CRM home, for marketers and sales
    // managers; a list opens from marketing.
    '/crm/marketing',
    '/crm/marketing/lists/[listId]',
    '/crm/marketing/campaigns/[campaignId]',

    // Incidents (NIS2 Article 23) — subpage of Internal Audit
    '/incidents',
    '/incidents/[incidentId]',

    // Frameworks — subpages of Internal Audit
    '/frameworks',
    '/frameworks/[frameworkKey]',
    '/frameworks/[frameworkKey]/diff',
    '/frameworks/[frameworkKey]/readiness',
    '/frameworks/[frameworkKey]/self-assessment',
    '/frameworks/[frameworkKey]/install',
    '/frameworks/[frameworkKey]/templates',

    // Issues
    '/issues/[issueId]',
    '/issues/dashboard',
    '/issues/new',

    // Onboarding
    '/onboarding',

    // Policies
    '/policies/[policyId]',
    '/policies/new',
    '/policies/templates',

    // Processes
    '/processes/governance',
    // One agent, read-only, on the process canvas (Phase 2 of
    // docs/ai-architecture/langflow.md). Reached from the agent's own page.
    '/processes/agents/[agentId]',
    // The same agent's flow editor (Phases 3 and 4). Reached from the canvas view.
    '/processes/agents/[agentId]/flow',

    // Reports
    '/reports/soa',
    '/reports/soa/print',

    // Risks
    '/risks/[riskId]',
    '/risks/ai',
    '/risks/ai-systems',
    '/risks/ai-systems/[systemId]',
    '/risks/board',
    '/risks/correlations',
    '/risks/dashboard',
    '/risks/hierarchy',
    '/risks/information-registry',
    '/risks/import',
    '/risks/kri',
    '/risks/loss-events',
    '/risks/new',
    '/risks/reports',
    '/risks/scenarios',

    // Security (self-service)
    // One person's own page, opened from the assistant's window.
    '/my-assistant',
    '/security/mfa',

    // Security posture — reached from Risks (vulnerabilities) / the
    // Internal Audit "Scans" link (security-testing) + entity detail
    // surfaces, not the sidebar.
    '/security-testing',
    '/vulnerabilities',

    // Tasks
    '/tasks/[taskId]',
    '/tasks/dashboard',
    '/tasks/new',

    // Tests
    '/tests/dashboard',
    '/tests/due',
    '/tests/plans/[planId]',
    '/tests/runs/[runId]',

    // Vendors
    '/vendors/[vendorId]',
    '/vendors/dashboard',
    '/vendors/new',
] as const;

interface RoutePattern {
    pattern: string;
    segments: readonly string[];
}

const isDynamicSegment = (seg: string): boolean =>
    seg.startsWith('[') && seg.endsWith(']');

const segmentsOf = (path: string): string[] => path.split('/').filter(Boolean);

let patternsByLength: ReadonlyMap<number, readonly RoutePattern[]> | undefined;

/**
 * Every pattern, by its number of segments, built once. A path only matches a
 * pattern of its own length. Within one length, the pattern with FEWER
 * `[param]` segments comes first, so a literal route (`/agents/parameter-sets`)
 * wins over a dynamic sibling that also matches it (`/agents/[agentId]`).
 * Declaration order used to decide, and resolved `/agents/parameter-sets` to
 * the agent detail page, so its Back link skipped External tools (#5316).
 *
 * Built once because it sorts every route the product has: done on each call,
 * it made one guard take three and a half minutes of the Ratchets job.
 */
function routePatterns(): ReadonlyMap<number, readonly RoutePattern[]> {
    if (patternsByLength) return patternsByLength;
    const byLength = new Map<number, RoutePattern[]>();
    for (const pattern of [...MAIN_PAGES, ...SUBPAGES]) {
        const segments = segmentsOf(pattern);
        const group = byLength.get(segments.length);
        if (group) group.push({ pattern, segments });
        else byLength.set(segments.length, [{ pattern, segments }]);
    }
    const dynamicSegments = (p: RoutePattern): number =>
        p.segments.filter(isDynamicSegment).length;
    for (const group of byLength.values()) {
        group.sort((a, b) => dynamicSegments(a) - dynamicSegments(b));
    }
    patternsByLength = byLength;
    return byLength;
}

/**
 * Normalise a runtime pathname (with the tenant prefix and concrete dynamic
 * segment values) to the canonical form used in `MAIN_PAGES` / `SUBPAGES`.
 *
 *   /t/acme/risks/abc-123  →  /risks/[riskId]
 *   /t/acme/dashboard      →  /dashboard
 *
 * Returns the stripped path on a match, `null` if it doesn't fit the
 * tenant-scoped shape.
 */
export function normalizePathname(pathname: string): string | null {
    const stripped = pathname.replace(/^\/t\/[^/]+/, '');
    if (!stripped.startsWith('/')) return null;

    const segments = segmentsOf(stripped);
    const candidates = routePatterns().get(segments.length) ?? [];
    const match = candidates.find((candidate) =>
        candidate.segments.every((seg, i) => isDynamicSegment(seg) || seg === segments[i]),
    );
    return match?.pattern ?? null;
}

/**
 * Classify a runtime pathname. Returns:
 *   - 'main'     — the route is in `MAIN_PAGES` (no back affordance)
 *   - 'subpage'  — the route is in `SUBPAGES` (back affordance required)
 *   - 'unknown'  — the route is outside the tenant scope or not classified
 */
export function classifyRoute(pathname: string): RouteClass {
    const normalized = normalizePathname(pathname);
    if (!normalized) return 'unknown';
    if ((MAIN_PAGES as readonly string[]).includes(normalized)) return 'main';
    if ((SUBPAGES as readonly string[]).includes(normalized)) return 'subpage';
    return 'unknown';
}
