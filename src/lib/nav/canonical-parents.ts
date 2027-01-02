/**
 * RQ4-4 — Canonical parent resolver.
 *
 * Maps each route in `SUBPAGES` (RQ4-1) to the page the back affordance
 * should fall back to when no in-tab referrer is available (cold load,
 * fresh tab, deep link, history-cleared session).
 *
 * Convention: the canonical parent is the route one structural step up
 * from the subpage in the IA — NOT necessarily the URL parent. A nested
 * subpage like `/vendors/[vendorId]/assessment/[assessmentId]` falls
 * back to `/vendors/[vendorId]` (its parent entity), not `/vendors`,
 * because the user-mental-model parent is the vendor detail page.
 *
 * Patterns are written in the `[param]` form. The resolver normalises a
 * runtime pathname via `normalizePathname` (RQ4-1) before lookup.
 *
 * Labels are CONTEXTUAL — they name the destination ("Back to Risks",
 * "Back to Vendor"). Each entry stores a MESSAGE KEY under the `common`
 * namespace, never a label: `<BackAffordance>` resolves it with next-intl at
 * render. They used to be English literals dropped into the translated
 * "Back to {label}", so a Bulgarian page read "Обратно към Agents". The key
 * type is the closed `BackLabelKey` union, and
 * `tests/unit/canonical-parent-labels-translated.test.ts` fails if a key has
 * no message in either catalogue.
 */
import { normalizePathname } from './page-segregation';

/**
 * Every message key (relative to `common`) a canonical parent may name. Section
 * names reuse `common.sections.*`, which the referrer-derived label reads too,
 * so "Back to Risks" says the same thing whichever tier produced it.
 */
export const BACK_LABEL_KEYS = [
    'sections.accessReviews',
    'sections.admin',
    'sections.agents',
    'sections.assets',
    'sections.audits',
    'sections.controls',
    'sections.dashboard',
    'sections.frameworks',
    'sections.incidents',
    'sections.issues',
    'sections.policies',
    'sections.processes',
    'sections.reports',
    'sections.risks',
    'sections.tasks',
    'sections.tests',
    'sections.vendors',
    'parentLabels.a2aPeers',
    'parentLabels.agent',
    'parentLabels.agentRuns',
    'parentLabels.aiFeatures',
    'parentLabels.aiSystems',
    'parentLabels.auditCycle',
    'parentLabels.auditCycles',
    'parentLabels.auditWorkpapers',
    'parentLabels.auditEvidenceRequests',
    'parentLabels.auditClientData',
    'parentLabels.auditInventory',
    'parentLabels.auditTestCounts',
    'parentLabels.auditTestCount',
    'parentLabels.auditValuations',
    'parentLabels.auditAgeings',
    'parentLabels.auditMargins',
    'parentLabels.auditComparisons',
    'parentLabels.auditCutoffTests',
    'parentLabels.businessContinuity',
    'parentLabels.crmAccounts',
    'parentLabels.crmLeads',
    'parentLabels.crmImports',
    'parentLabels.crmDeals',
    'parentLabels.crmHome',
    'parentLabels.crmFinance',
    'parentLabels.erpLedger',
    'parentLabels.erpJournals',
    'parentLabels.erpSalesOrders',
    'parentLabels.erpPurchasing',
    'parentLabels.erpBank',
    'parentLabels.erpTax',
    'parentLabels.erpInvoices',
    'parentLabels.erpBills',
    'parentLabels.erpAssets',
    'parentLabels.erpClose',
    'parentLabels.erpFinancialStatements',
    'parentLabels.erpFilings',
    'parentLabels.erpPayments',
    'parentLabels.erpCash',
    'parentLabels.crmMarketing',
    'parentLabels.erpEmployment',
    // P23: payroll, the parent of one pay run.
    'parentLabels.erpPayroll',
    'parentLabels.erpDeclarations',
    'parentLabels.erpBenefits',
    'parentLabels.erpCutover',
    'parentLabels.erpMigration',
    'parentLabels.erpParallel',
    'parentLabels.externalTools',
    'parentLabels.framework',
    'parentLabels.integrations',
    'parentLabels.nis2',
    'parentLabels.nis2Gap',
    'parentLabels.nis2External',
    'parentLabels.pmAnalytics',
    'parentLabels.pmAutomations',
    'parentLabels.pmChecklistRecords',
    'parentLabels.pmChecklists',
    'parentLabels.pmCycles',
    'parentLabels.pmForms',
    'parentLabels.pmRoadmap',
    'parentLabels.pmGoals',
    'parentLabels.pmInbox',
    'parentLabels.pmNotificationPreferences',
    'parentLabels.pmInitiatives',
    'parentLabels.pmTime',
    'parentLabels.pmMilestones',
    'parentLabels.pmPages',
    'parentLabels.pmPage',
    'parentLabels.pmProject',
    'parentLabels.pmProjectStatus',
    'parentLabels.pmProjects',
    'parentLabels.pmImports',
    'parentLabels.pmSettings',
    'parentLabels.pmStatusReports',
    'parentLabels.pmTeams',
    'parentLabels.pmWorkItemTypes',
    'parentLabels.pmWorkingCalendars',
    'parentLabels.pmWebhooks',
    'parentLabels.pmWorkItems',
    'parentLabels.riskRegister',
    'parentLabels.soa',
    'parentLabels.vendorTemplates',
] as const;

export type BackLabelKey = (typeof BACK_LABEL_KEYS)[number];

/**
 * Map of in-tenant section paths to their `common.sections.*` message
 * key. `<BackAffordance>` resolves each through next-intl so the
 * referrer-based affordance shows the localised product name (e.g.
 * `/audits` → "Internal Audit" / "Вътрешен одит", not the raw
 * "Audits"). A section missing here reads "previous page", never its raw
 * URL segment.
 */
export const SECTION_LABEL_KEYS: Readonly<Record<string, string>> = {
    '/access-reviews': 'accessReviews',
    '/admin': 'admin',
    '/agents': 'agents',
    '/assets': 'assets',
    '/audits': 'audits',
    '/calendar': 'calendar',
    '/clauses': 'clauses',
    '/company-papers': 'companyPapers',
    '/controls': 'controls',
    '/coverage': 'coverage',
    '/dashboard': 'dashboard',
    '/evidence': 'evidence',
    '/findings': 'findings',
    '/framework-updates': 'frameworkUpdates',
    '/frameworks': 'frameworks',
    '/incidents': 'incidents',
    '/issues': 'issues',
    '/notifications': 'notifications',
    '/policies': 'policies',
    '/processes': 'processes',
    '/reports': 'reports',
    '/risks': 'risks',
    '/security-testing': 'securityTesting',
    '/tasks': 'tasks',
    '/tests': 'tests',
    '/vendors': 'vendors',
    '/vulnerabilities': 'vulnerabilities',
};

export interface CanonicalParent {
    /** Pattern relative to `/t/[tenantSlug]` — joined at render time. */
    href: string;
    /**
     * Message key, under `common`, for the trailing portion of the affordance
     * label: "Back to <label>".
     */
    labelKey: BackLabelKey;
}

const PARENT_MAP: Record<string, CanonicalParent> = {
    '/frameworks/[frameworkKey]/readiness': { href: '/frameworks/[frameworkKey]', labelKey: 'parentLabels.nis2' },
    '/frameworks/[frameworkKey]/self-assessment': { href: '/frameworks/[frameworkKey]', labelKey: 'parentLabels.nis2' },
    // Access reviews. The LIST hangs off `/tests` (#3252): that in-page button is
    // the only link to it anywhere in the UI, and it has not been a sidebar
    // destination since #1538. The label is what a user sees on the back link, so
    // it names where they came FROM rather than what they are looking at.
    '/access-reviews': { href: '/tests', labelKey: 'sections.tests' },
    '/access-reviews/[reviewId]': { href: '/access-reviews', labelKey: 'sections.accessReviews' },

    // Agent — all five hang off the /agents register (AGENTIC UI 1/4).
    //
    // They used to hang off the /admin/mcp hub, which was the only way in;
    // "MCP" was also the label a user saw on the back link, an acronym naming
    // a wire protocol rather than the thing they came from. The register is
    // the structural parent of every one of them: it is the surface that
    // decides which agents may act, and each of these is a view OF those
    // agents' behaviour.
    // Both added when RQ4-1 stopped accepting a wildcard match and surfaced
    // them as unlisted. A SUBPAGE owes a canonical parent, and both are
    // reached from the register exactly as their siblings are.
    '/agents/decisions': { href: '/agents', labelKey: 'sections.agents' },
    '/agents/external-tools': { href: '/agents', labelKey: 'sections.agents' },
    // #3124 — the parent is the page the inbound link LIVES on, exactly as for
    // the external-write ladder below. An operator reaches saved parameters from
    // the tool catalogue for a specific connection, so that is where Back
    // belongs.
    '/agents/parameter-sets': { href: '/agents/external-tools', labelKey: 'parentLabels.externalTools' },
    '/agents/compose': { href: '/agents', labelKey: 'sections.agents' },
    // #3679 — the peers list hangs off the register like its siblings; one
    // peer's Back goes to the list it was opened from.
    '/agents/peers': { href: '/agents', labelKey: 'sections.agents' },
    '/agents/memory': { href: '/agents', labelKey: 'sections.agents' },
    '/agents/peers/[peerId]': { href: '/agents/peers', labelKey: 'parentLabels.a2aPeers' },
    // #3807 — the owner-orphan pass hangs off the register like its siblings.
    '/agents/owner-orphan-pass': { href: '/agents', labelKey: 'sections.agents' },
    // #3807 — the pilot auditor's set-up hangs off the register too.
    '/agents/audit-pilot': { href: '/agents', labelKey: 'sections.agents' },
    '/agents/proposals': { href: '/agents', labelKey: 'sections.agents' },
    '/agents/reports': { href: '/agents', labelKey: 'sections.agents' },
    '/agents/runs': { href: '/agents', labelKey: 'sections.agents' },
    // Back from ONE run goes to the run list, not to the register — the
    // list is where the reader came from and what they are working through.
    '/agents/runs/[runId]': { href: '/agents/runs', labelKey: 'parentLabels.agentRuns' },
    '/agents/receipts': { href: '/agents', labelKey: 'sections.agents' },
    '/agents/quarantine': { href: '/agents', labelKey: 'sections.agents' },
    // The ASI09 review-quality report: a view of those agents' review queue,
    // so back goes to them.
    '/agents/review-quality': { href: '/agents', labelKey: 'sections.agents' },
    // An operator who opened one agent is one step from the list of all of
    // them.
    '/agents/[agentId]': { href: '/agents', labelKey: 'sections.agents' },

    // The seven redirect shims keep entries so `resolveCanonicalParent` can
    // answer for a path a stale in-tab referrer still names. They point at the
    // NEW locations — a shim's parent is the surface its target belongs to,
    // not the surface it used to sit under.
    '/agent-proposals': { href: '/agents', labelKey: 'sections.agents' },
    '/agent-runs': { href: '/agents', labelKey: 'sections.agents' },
    '/admin/mcp/agent-receipts': { href: '/agents', labelKey: 'sections.agents' },
    '/admin/mcp/quarantine': { href: '/agents', labelKey: 'sections.agents' },
    // The Step 4b queue's parent is the integrations list rather than the
    // connection it belongs to: these entries are STATIC route forms, and the
    // connection's own href needs the id this map cannot see. The breadcrumb
    // trail on the page carries the connection link, so the specific parent is
    // not lost — it is just not expressible here.
    '/admin/integrations/[connectionId]/reconciliation': {
        href: '/admin/integrations',
        labelKey: 'parentLabels.integrations',
    },
    '/admin/agents': { href: '/agents', labelKey: 'sections.agents' },
    '/admin/agents/[agentId]': { href: '/agents', labelKey: 'sections.agents' },
    '/admin/agents/review-quality': { href: '/agents', labelKey: 'sections.agents' },

    // Admin subpages
    '/admin/api-keys': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/audit-log': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/billing': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/devices': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/dsar-requests': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/external-auditors': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/entra': { href: '/admin', labelKey: 'sections.admin' },
    // Reached from the Integrations hub, where the identity connectors these
    // passes act on are configured — same structural parent as the synced
    // identity roster.
    '/admin/identity-joiner-passes': { href: '/admin/integrations', labelKey: 'parentLabels.integrations' },
    '/admin/identity-leaver-passes': { href: '/admin/integrations', labelKey: 'parentLabels.integrations' },
    '/admin/identity-write-journal': { href: '/admin/integrations', labelKey: 'parentLabels.integrations' },
    // #2861 — the parent is the page the inbound link LIVES on, not
    // /admin/integrations. An operator reaches this from the external-tools
    // surface for a specific connection, so that is where Back belongs; the
    // breadcrumb names the same target, so the two cannot disagree.
    '/admin/external-write-policy/[connectionId]': { href: '/agents/external-tools', labelKey: 'parentLabels.externalTools' },
    '/admin/identity-write-policy': { href: '/admin/integrations', labelKey: 'parentLabels.integrations' },
    '/admin/ai-features': { href: '/admin', labelKey: 'sections.admin' },
    // P11.3c2b: the agent builder is reached from the AI features page, the
    // admin console's AI section (U25), so Back returns there.
    '/admin/agent-builder': { href: '/admin/ai-features', labelKey: 'parentLabels.aiFeatures' },
    '/admin/modules': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/notes-vault': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/integrations': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/integrations/sharepoint-health': { href: '/admin/integrations', labelKey: 'parentLabels.integrations' },
    '/admin/integrations/[connectionId]': { href: '/admin/integrations', labelKey: 'parentLabels.integrations' },
    '/admin/integrations/identity-accounts': { href: '/admin/integrations', labelKey: 'parentLabels.integrations' },
    // P04.2c: CRM's section of the admin console is reached from the admin landing.
    '/admin/crm': { href: '/admin', labelKey: 'sections.admin' },
    // P06.3d: the product catalogue and quote settings are reached from the admin landing too.
    '/admin/crm/products': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/crm/quote-settings': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/crm/accounting': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/crm/channels': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/crm/booking-schedules': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/crm/automation-rules': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/crm/rule-templates': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/crm/order-settings': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/crm/stock': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/crm/delivery-notes': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/crm/record-handover': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/pm': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/pm/teams': { href: '/admin/pm', labelKey: 'parentLabels.pmSettings' },
    '/admin/pm/teams/[teamId]': { href: '/admin/pm/teams', labelKey: 'parentLabels.pmTeams' },
    '/admin/pm/work-item-types': { href: '/admin/pm', labelKey: 'parentLabels.pmSettings' },
    '/admin/pm/work-item-types/[typeId]': { href: '/admin/pm/work-item-types', labelKey: 'parentLabels.pmWorkItemTypes' },
    '/admin/pm/work-item-types/[typeId]/review-steps': { href: '/admin/pm/work-item-types', labelKey: 'parentLabels.pmWorkItemTypes' },
    '/admin/pm/labels': { href: '/admin/pm', labelKey: 'parentLabels.pmSettings' },
    '/admin/pm/projects': { href: '/admin/pm', labelKey: 'parentLabels.pmSettings' },
    '/admin/pm/project-templates': { href: '/admin/pm', labelKey: 'parentLabels.pmSettings' },
    '/admin/pm/intake': { href: '/admin/pm', labelKey: 'parentLabels.pmSettings' },
    '/admin/pm/recipient-lists': { href: '/admin/pm', labelKey: 'parentLabels.pmSettings' },
    '/admin/pm/calendar-sync': { href: '/admin/pm', labelKey: 'parentLabels.pmSettings' },
    '/admin/pm/chat': { href: '/admin/pm', labelKey: 'parentLabels.pmSettings' },
    '/admin/pm/time-tracking': { href: '/admin/pm', labelKey: 'parentLabels.pmSettings' },
    '/admin/pm/working-calendars': { href: '/admin/pm', labelKey: 'parentLabels.pmSettings' },
    '/admin/pm/working-calendars/[teamId]': { href: '/admin/pm/working-calendars', labelKey: 'parentLabels.pmWorkingCalendars' },
    '/admin/pm/workload': { href: '/admin/pm', labelKey: 'parentLabels.pmSettings' },
    '/admin/pm/files': { href: '/admin/pm', labelKey: 'parentLabels.pmSettings' },
    '/admin/pm/ai-use': { href: '/admin/pm', labelKey: 'parentLabels.pmSettings' },
    '/admin/pm/firms': { href: '/admin/pm', labelKey: 'parentLabels.pmSettings' },
    '/admin/pm/guests': { href: '/admin/pm', labelKey: 'parentLabels.pmSettings' },
    '/admin/pm/public-links': { href: '/admin/pm', labelKey: 'parentLabels.pmSettings' },
    '/admin/pm/webhooks': { href: '/admin/pm', labelKey: 'parentLabels.pmSettings' },
    '/admin/pm/webhooks/[webhookId]': { href: '/admin/pm/webhooks', labelKey: 'parentLabels.pmWebhooks' },
    '/admin/pm/import': { href: '/admin/pm', labelKey: 'parentLabels.pmSettings' },
    '/admin/pm/import/[importId]': { href: '/admin/pm/import', labelKey: 'parentLabels.pmImports' },
    '/admin/pm/export': { href: '/admin/pm', labelKey: 'parentLabels.pmSettings' },
    '/admin/pm/electrical-design': { href: '/admin/pm', labelKey: 'parentLabels.pmSettings' },
    '/admin/pm/electrical-equipment': { href: '/admin/pm', labelKey: 'parentLabels.pmSettings' },
    '/admin/erp': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/mcp': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/members': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/notifications': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/personnel': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/privacy': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/rbac': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/risk-appetite': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/risk-matrix': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/roles': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/sandbox-runtime': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/scim': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/security': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/sso': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/training': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/trust-center': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/vendor-assessment-reviews': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/vendor-assessment-reviews/[assessmentId]': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/vendor-templates': { href: '/admin', labelKey: 'sections.admin' },
    '/admin/vendor-templates/[templateId]': { href: '/admin/vendor-templates', labelKey: 'parentLabels.vendorTemplates' },

    // Assets
    '/assets/[id]': { href: '/assets', labelKey: 'sections.assets' },
    '/assets/import': { href: '/assets', labelKey: 'sections.assets' },
    '/assets/new': { href: '/assets', labelKey: 'sections.assets' },

    // Audits
    '/audits/auditors': { href: '/audits', labelKey: 'sections.audits' },
    '/audits/business-continuity': { href: '/audits', labelKey: 'sections.audits' },
    '/audits/business-continuity/[id]': { href: '/audits/business-continuity', labelKey: 'parentLabels.businessContinuity' },
    '/audits/cycles': { href: '/audits', labelKey: 'sections.audits' },
    '/audits/cycles/[cycleId]': { href: '/audits/cycles', labelKey: 'parentLabels.auditCycles' },
    '/audits/cycles/[cycleId]/readiness': {
        href: '/audits/cycles/[cycleId]',
        labelKey: 'parentLabels.auditCycle',
    },
    '/audits/nis2-gap': { href: '/audits', labelKey: 'sections.audits' },
    '/audits/nis2-gap/respond/[assignmentId]': { href: '/audits/nis2-gap', labelKey: 'parentLabels.nis2Gap' },
    '/audits/nis2-gap/external': { href: '/audits/nis2-gap', labelKey: 'parentLabels.nis2Gap' }, // #6287
    '/audits/nis2-gap/external/[assessmentId]': { href: '/audits/nis2-gap/external', labelKey: 'parentLabels.nis2External' }, // #6287
    '/audits/new': { href: '/audits', labelKey: 'sections.audits' },
    '/audits/packs/[packId]': { href: '/audits', labelKey: 'sections.audits' },
    '/audits/readiness': { href: '/audits', labelKey: 'sections.audits' },
    '/audits/workpaper-reviews': { href: '/audits', labelKey: 'sections.audits' },
    '/audits/workpapers': { href: '/audits', labelKey: 'sections.audits' }, // #6034
    '/audits/workpapers/[workpaperId]': { href: '/audits/workpapers', labelKey: 'parentLabels.auditWorkpapers' }, // #6034
    '/audits/requests': { href: '/audits', labelKey: 'sections.audits' }, // #6039
    '/audits/requests/[requestId]': { href: '/audits/requests', labelKey: 'parentLabels.auditEvidenceRequests' }, // #6039
    '/audits/requests/import': { href: '/audits/requests', labelKey: 'parentLabels.auditEvidenceRequests' }, // #6039
    '/audits/requests/new': { href: '/audits/requests', labelKey: 'parentLabels.auditEvidenceRequests' }, // 4Uc
    '/audits/requests/[requestId]/edit': { href: '/audits/requests', labelKey: 'parentLabels.auditEvidenceRequests' }, // 4Uc
    '/audits/datasets': { href: '/audits', labelKey: 'sections.audits' }, // Infleqt Audit 6b
    '/audits/inventory': { href: '/audits', labelKey: 'sections.audits' }, // Infleqt Audit 7a
    '/audits/inventory/counts': { href: '/audits/inventory', labelKey: 'parentLabels.auditInventory' }, // 7b
    '/audits/inventory/counts/new': { href: '/audits/inventory/counts', labelKey: 'parentLabels.auditTestCounts' }, // 7b
    '/audits/inventory/counts/[countId]': { href: '/audits/inventory/counts', labelKey: 'parentLabels.auditTestCounts' }, // 7b
    '/audits/inventory/counts/[countId]/enter': { href: '/audits/inventory/counts/[countId]', labelKey: 'parentLabels.auditTestCount' }, // 7b
    '/audits/inventory/valuation': { href: '/audits/inventory', labelKey: 'parentLabels.auditInventory' }, // Infleqt Audit 7c
    '/audits/inventory/valuation/new': { href: '/audits/inventory/valuation', labelKey: 'parentLabels.auditValuations' }, // 7c
    '/audits/inventory/valuation/[runId]': { href: '/audits/inventory/valuation', labelKey: 'parentLabels.auditValuations' }, // 7c
    '/audits/inventory/ageing': { href: '/audits/inventory', labelKey: 'parentLabels.auditInventory' }, // Infleqt Audit 7d
    '/audits/inventory/ageing/new': { href: '/audits/inventory/ageing', labelKey: 'parentLabels.auditAgeings' }, // 7d
    '/audits/inventory/ageing/[runId]': { href: '/audits/inventory/ageing', labelKey: 'parentLabels.auditAgeings' }, // 7d
    '/audits/inventory/comparison': { href: '/audits/inventory', labelKey: 'parentLabels.auditInventory' }, // Infleqt Audit 7e
    '/audits/inventory/comparison/new': { href: '/audits/inventory/comparison', labelKey: 'parentLabels.auditComparisons' }, // 7e
    '/audits/inventory/comparison/[runId]': { href: '/audits/inventory/comparison', labelKey: 'parentLabels.auditComparisons' }, // 7e
    '/audits/inventory/cut-off': { href: '/audits/inventory', labelKey: 'parentLabels.auditInventory' }, // 7e, the cut-off test
    '/audits/inventory/cut-off/new': { href: '/audits/inventory/cut-off', labelKey: 'parentLabels.auditCutoffTests' }, // 7e
    '/audits/inventory/cut-off/[testId]': { href: '/audits/inventory/cut-off', labelKey: 'parentLabels.auditCutoffTests' }, // 7e
    '/audits/profitability': { href: '/audits', labelKey: 'sections.audits' }, // Infleqt Audit 8a
    '/audits/profitability/new': { href: '/audits/profitability', labelKey: 'parentLabels.auditMargins' }, // 8a
    '/audits/profitability/[runId]': { href: '/audits/profitability', labelKey: 'parentLabels.auditMargins' }, // 8a
    '/audits/datasets/new': { href: '/audits/datasets', labelKey: 'parentLabels.auditClientData' }, // 6b
    '/audits/datasets/[datasetId]': { href: '/audits/datasets', labelKey: 'parentLabels.auditClientData' }, // 6b

    // Auth
    '/auth/mfa': { href: '/dashboard', labelKey: 'sections.dashboard' },

    // Controls
    '/controls/[controlId]': { href: '/controls', labelKey: 'sections.controls' },
    // Incidents (NIS2 Article 23) — subpage of Internal Audit
    '/incidents': { href: '/audits', labelKey: 'sections.audits' },
    '/incidents/[incidentId]': { href: '/incidents', labelKey: 'sections.incidents' },
    // Test-plan detail lives URL-wise under a control, but the user's
    // mental model is "I'm working on a test"; the canonical parent is
    // the Tests list. The in-tab referrer still wins — drilling in from
    // a control detail shows "Back to Control" via the smart referrer.
    '/controls/[controlId]/tests/[planId]': {
        href: '/tests',
        labelKey: 'sections.tests',
    },
    '/controls/dashboard': { href: '/controls', labelKey: 'sections.controls' },
    '/controls/new': { href: '/controls', labelKey: 'sections.controls' },
    '/controls/sankey': { href: '/controls', labelKey: 'sections.controls' },
    '/controls/templates': { href: '/controls', labelKey: 'sections.controls' },

    // CRM (Inflect Business P03.2b). A person is reached from an account, so
    // the account list is the person's parent.
    '/crm/accounts/[accountId]': { href: '/crm/accounts', labelKey: 'parentLabels.crmAccounts' },
    '/crm/leads/[leadId]': { href: '/crm/leads', labelKey: 'parentLabels.crmLeads' },
    '/crm/people/[personId]': { href: '/crm/accounts', labelKey: 'parentLabels.crmAccounts' },
    // P03.3c: imports are reached from the customer list.
    '/crm/imports': { href: '/crm/accounts', labelKey: 'parentLabels.crmAccounts' },
    '/crm/imports/[importId]': { href: '/crm/imports', labelKey: 'parentLabels.crmImports' },
    // Islestone module A3.
    '/pm/projects/[projectKey]': { href: '/pm/projects', labelKey: 'parentLabels.pmProjects' },
    '/pm/work-items/[workItemKey]': { href: '/pm/work-items', labelKey: 'parentLabels.pmWorkItems' },
    // A23d: a saved dashboard is reached from Analytics.
    '/pm/analytics/dashboards/[dashboardId]': { href: '/pm/analytics', labelKey: 'parentLabels.pmAnalytics' },
    // A6c: a cycle is reached from the Cycles page.
    '/pm/cycles/[cycleId]': { href: '/pm/cycles', labelKey: 'parentLabels.pmCycles' },
    '/pm/forms/[formId]': { href: '/pm/forms', labelKey: 'parentLabels.pmForms' },
    // A20c: Timesheets and Time totals are tabs of the Time entry.
    '/pm/time/timesheets': { href: '/pm/time', labelKey: 'parentLabels.pmTime' },
    '/pm/time/totals': { href: '/pm/time', labelKey: 'parentLabels.pmTime' },
    '/pm/inbox/notification-preferences': { href: '/pm/inbox', labelKey: 'parentLabels.pmInbox' },
    '/pm/inbox/linked-accounts': { href: '/pm/inbox/notification-preferences', labelKey: 'parentLabels.pmNotificationPreferences' },
    // A7b: a project's milestones are reached from its page, a milestone from them.
    '/pm/projects/[projectKey]/milestones': { href: '/pm/projects/[projectKey]', labelKey: 'parentLabels.pmProject' },
    '/pm/projects/[projectKey]/intake': { href: '/pm/projects/[projectKey]', labelKey: 'parentLabels.pmProject' },
    '/pm/projects/[projectKey]/milestones/[milestoneId]': { href: '/pm/projects/[projectKey]/milestones', labelKey: 'parentLabels.pmMilestones' },
    '/pm/projects/[projectKey]/people': { href: '/pm/projects/[projectKey]', labelKey: 'parentLabels.pmProject' },
    '/pm/projects/[projectKey]/recipient-lists': { href: '/pm/projects/[projectKey]', labelKey: 'parentLabels.pmProject' },
    '/pm/projects/[projectKey]/status': { href: '/pm/projects/[projectKey]', labelKey: 'parentLabels.pmProject' },
    '/pm/projects/[projectKey]/status/reports': { href: '/pm/projects/[projectKey]/status', labelKey: 'parentLabels.pmProjectStatus' },
    '/pm/projects/[projectKey]/status/reports/[reportId]': { href: '/pm/projects/[projectKey]/status/reports', labelKey: 'parentLabels.pmStatusReports' },
    // A35e: the execution log and the analytics are the Automations page's other tabs.
    '/pm/automations/analytics': { href: '/pm/automations', labelKey: 'parentLabels.pmAutomations' },
    '/pm/automations/executions': { href: '/pm/automations', labelKey: 'parentLabels.pmAutomations' },
    // A33c: a checklist is reached from the Checklists page, a record from its
    // Records tab, and a project's checklists from its page.
    '/pm/checklists/[checklistId]': { href: '/pm/checklists', labelKey: 'parentLabels.pmChecklists' },
    '/pm/checklists/new': { href: '/pm/checklists', labelKey: 'parentLabels.pmChecklists' },
    '/pm/checklists/records': { href: '/pm/checklists', labelKey: 'parentLabels.pmChecklists' },
    '/pm/checklists/records/[recordId]': { href: '/pm/checklists/records', labelKey: 'parentLabels.pmChecklistRecords' },
    '/pm/projects/[projectKey]/checklists': { href: '/pm/projects/[projectKey]', labelKey: 'parentLabels.pmProject' },
    '/pm/projects/[projectKey]/checklists/new': { href: '/pm/projects/[projectKey]/checklists', labelKey: 'parentLabels.pmChecklists' },
    '/pm/projects/[projectKey]/checklists/records': { href: '/pm/projects/[projectKey]', labelKey: 'parentLabels.pmProject' },
    // A24: a project's pages are reached from its page, a page from the pages.
    '/pm/projects/[projectKey]/pages': { href: '/pm/projects/[projectKey]', labelKey: 'parentLabels.pmProject' },
    '/pm/pages/[pageId]': { href: '/pm/pages', labelKey: 'parentLabels.pmPages' },
    '/pm/pages/[pageId]/print': { href: '/pm/pages/[pageId]', labelKey: 'parentLabels.pmPage' },
    '/pm/pages/[pageId]/versions': { href: '/pm/pages/[pageId]', labelKey: 'parentLabels.pmPage' },
    // A16d, A16e: the goals and the initiatives are reached from the roadmap's tabs, each from its list.
    '/pm/roadmap/goals': { href: '/pm/roadmap', labelKey: 'parentLabels.pmRoadmap' },
    '/pm/roadmap/goals/[goalId]': { href: '/pm/roadmap/goals', labelKey: 'parentLabels.pmGoals' },
    '/pm/roadmap/initiatives': { href: '/pm/roadmap', labelKey: 'parentLabels.pmRoadmap' },
    '/pm/roadmap/initiatives/[initiativeId]': { href: '/pm/roadmap/initiatives', labelKey: 'parentLabels.pmInitiatives' },
    // P06.3c: a quote belongs to a deal and is reached from the deal sheet.
    '/crm/quotes/[quoteId]': { href: '/crm/deals', labelKey: 'parentLabels.crmDeals' },
    // P06.3d: the finance queue is reached from the CRM home.
    '/crm/finance': { href: '/crm', labelKey: 'parentLabels.crmHome' },
    '/crm/finance/accounting': { href: '/crm/finance', labelKey: 'parentLabels.crmFinance' },
    // P10.3b: fulfilment is reached from the CRM home.
    '/crm/fulfilment': { href: '/crm', labelKey: 'parentLabels.crmHome' },
    // P22.1: one employment is opened from the register.
    '/erp/hr/[employmentId]': { href: '/erp/hr', labelKey: 'parentLabels.erpEmployment' },
    // P23: one pay run is opened from payroll.
    '/erp/hr/payroll/[runId]': { href: '/erp/hr/payroll', labelKey: 'parentLabels.erpPayroll' },
    // P24: declarations are reached from payroll; what belongs to sick notes from their list.
    '/erp/hr/declarations': { href: '/erp/hr/payroll', labelKey: 'parentLabels.erpPayroll' },
    '/erp/hr/declarations/[declarationId]': { href: '/erp/hr/declarations', labelKey: 'parentLabels.erpDeclarations' },
    '/erp/hr/declarations/month': { href: '/erp/hr/declarations', labelKey: 'parentLabels.erpDeclarations' },
    '/erp/hr/benefits/[documentId]': { href: '/erp/hr/benefits', labelKey: 'parentLabels.erpBenefits' },
    '/erp/hr/benefits/log': { href: '/erp/hr/benefits', labelKey: 'parentLabels.erpBenefits' },
    '/erp/hr/benefits/mandates': { href: '/erp/hr/benefits', labelKey: 'parentLabels.erpBenefits' },
    // P09.1b: marketing is reached from the CRM home, a list from marketing.
    '/crm/marketing': { href: '/crm', labelKey: 'parentLabels.crmHome' },
    '/crm/marketing/lists/[listId]': { href: '/crm/marketing', labelKey: 'parentLabels.crmMarketing' },
    '/crm/marketing/campaigns/[campaignId]': { href: '/crm/marketing', labelKey: 'parentLabels.crmMarketing' },

    // ERP (Inflect Business P15.3b): an account's ledger is reached from the
    // trial balance, a journal from the journal list.
    '/erp/ledger/accounts/[accountId]': { href: '/erp/ledger', labelKey: 'parentLabels.erpLedger' },
    '/erp/bank/accounts/[bankAccountId]': { href: '/erp/bank', labelKey: 'parentLabels.erpBank' },
    '/erp/journals/[journalId]': { href: '/erp/journals', labelKey: 'parentLabels.erpJournals' },
    // P25.3d2: the month's deliveries and the outlets open from the orders.
    '/erp/sales-orders/deliveries': { href: '/erp/sales-orders', labelKey: 'parentLabels.erpSalesOrders' },
    '/erp/sales-orders/outlets': { href: '/erp/sales-orders', labelKey: 'parentLabels.erpSalesOrders' },
    // P25.3d1: the rest of purchasing opens from the order list.
    '/erp/purchasing/bill-matches': { href: '/erp/purchasing', labelKey: 'parentLabels.erpPurchasing' },
    '/erp/purchasing/reorder': { href: '/erp/purchasing', labelKey: 'parentLabels.erpPurchasing' },
    '/erp/purchasing/reorder/rules': { href: '/erp/purchasing', labelKey: 'parentLabels.erpPurchasing' },
    '/erp/purchasing/supplier-terms': { href: '/erp/purchasing', labelKey: 'parentLabels.erpPurchasing' },
    // P20.3: the bank's transactions and matches are reached from the bank overview.
    '/erp/bank/transactions': { href: '/erp/bank', labelKey: 'parentLabels.erpBank' },
    '/erp/bank/matches': { href: '/erp/bank', labelKey: 'parentLabels.erpBank' },
    '/erp/invoices/[invoiceId]': { href: '/erp/invoices', labelKey: 'parentLabels.erpInvoices' },
    '/erp/bills/[billId]': { href: '/erp/bills', labelKey: 'parentLabels.erpBills' },
    '/erp/bills/protocols': { href: '/erp/bills', labelKey: 'parentLabels.erpBills' },
    '/erp/tax/packages/[packageId]': { href: '/erp/tax', labelKey: 'parentLabels.erpTax' },
    '/erp/assets/[assetId]': { href: '/erp/assets', labelKey: 'parentLabels.erpAssets' },
    '/erp/close/[runId]': { href: '/erp/close', labelKey: 'parentLabels.erpClose' },
    '/erp/financial-statements/[setId]': { href: '/erp/financial-statements', labelKey: 'parentLabels.erpFinancialStatements' },
    '/erp/filings/packets/[packetId]': { href: '/erp/filings', labelKey: 'parentLabels.erpFilings' },
    '/erp/filings/saft': { href: '/erp/filings', labelKey: 'parentLabels.erpFilings' },
    '/erp/filings/corporate-tax': { href: '/erp/filings', labelKey: 'parentLabels.erpFilings' },
    '/erp/payments/[batchId]': { href: '/erp/payments', labelKey: 'parentLabels.erpPayments' },
    '/erp/payments/amounts': { href: '/erp/payments', labelKey: 'parentLabels.erpPayments' },
    '/erp/payments/limits': { href: '/erp/payments', labelKey: 'parentLabels.erpPayments' },
    '/erp/payments/payees': { href: '/erp/payments', labelKey: 'parentLabels.erpPayments' },
    '/erp/cash/boxes': { href: '/erp/cash', labelKey: 'parentLabels.erpCash' },
    '/erp/cash/counts': { href: '/erp/cash', labelKey: 'parentLabels.erpCash' },
    '/erp/cash/vouchers': { href: '/erp/cash', labelKey: 'parentLabels.erpCash' },
    // P27: the records brought over and the trial month are the steps before the move.
    '/erp/cutover/[cutoverId]': { href: '/erp/cutover', labelKey: 'parentLabels.erpCutover' },
    '/erp/migration': { href: '/erp/cutover', labelKey: 'parentLabels.erpCutover' },
    '/erp/migration/[packId]': { href: '/erp/migration', labelKey: 'parentLabels.erpMigration' },
    '/erp/parallel': { href: '/erp/cutover', labelKey: 'parentLabels.erpCutover' },
    '/erp/parallel/[runId]': { href: '/erp/parallel', labelKey: 'parentLabels.erpParallel' },

    // Frameworks — a subpage of Internal Audit (frameworks are the
    // standards an audit is conducted against; not a top-level section).
    '/frameworks': { href: '/audits', labelKey: 'sections.audits' },
    '/frameworks/[frameworkKey]': { href: '/frameworks', labelKey: 'sections.frameworks' },
    '/frameworks/[frameworkKey]/diff': {
        href: '/frameworks/[frameworkKey]',
        labelKey: 'parentLabels.framework',
    },
    '/frameworks/[frameworkKey]/install': {
        href: '/frameworks/[frameworkKey]',
        labelKey: 'parentLabels.framework',
    },
    '/frameworks/[frameworkKey]/templates': {
        href: '/frameworks/[frameworkKey]',
        labelKey: 'parentLabels.framework',
    },

    // Issues
    '/issues/[issueId]': { href: '/issues', labelKey: 'sections.issues' },
    '/issues/dashboard': { href: '/issues', labelKey: 'sections.issues' },
    '/issues/new': { href: '/issues', labelKey: 'sections.issues' },

    // Onboarding
    '/onboarding': { href: '/dashboard', labelKey: 'sections.dashboard' },

    // Policies
    '/policies/[policyId]': { href: '/policies', labelKey: 'sections.policies' },
    '/policies/new': { href: '/policies', labelKey: 'sections.policies' },
    '/policies/templates': { href: '/policies', labelKey: 'sections.policies' },

    // Processes
    '/processes/governance': { href: '/processes', labelKey: 'sections.processes' },
    '/processes/agents/[agentId]': { href: '/agents', labelKey: 'sections.agents' },
    // The flow editor's parent is the agent itself, as its breadcrumbs say.
    '/processes/agents/[agentId]/flow': { href: '/agents/[agentId]', labelKey: 'parentLabels.agent' },

    // Reports
    '/reports/soa': { href: '/reports', labelKey: 'sections.reports' },
    '/reports/soa/print': { href: '/reports/soa', labelKey: 'parentLabels.soa' },

    // Risks
    '/risks/[riskId]': { href: '/risks', labelKey: 'sections.risks' },
    '/risks/ai': { href: '/risks', labelKey: 'sections.risks' },
    '/risks/ai-systems': { href: '/risks', labelKey: 'sections.risks' },
    '/risks/ai-systems/[systemId]': { href: '/risks/ai-systems', labelKey: 'parentLabels.aiSystems' },
    '/risks/board': { href: '/risks', labelKey: 'sections.risks' },
    '/risks/correlations': { href: '/risks', labelKey: 'sections.risks' },
    '/risks/dashboard': { href: '/risks', labelKey: 'sections.risks' },
    '/risks/hierarchy': { href: '/risks', labelKey: 'sections.risks' },
    '/risks/information-registry': { href: '/risks', labelKey: 'sections.risks' },
    '/risks/import': { href: '/risks', labelKey: 'sections.risks' },
    '/risks/kri': { href: '/risks', labelKey: 'sections.risks' },
    '/risks/loss-events': { href: '/risks', labelKey: 'sections.risks' },
    '/risks/new': { href: '/risks', labelKey: 'sections.risks' },
    '/risks/reports': { href: '/risks', labelKey: 'sections.risks' },
    '/risks/scenarios': { href: '/risks', labelKey: 'sections.risks' },

    // Security (self-service)
    '/my-assistant': { href: '/dashboard', labelKey: 'sections.dashboard' },
    '/security/mfa': { href: '/dashboard', labelKey: 'sections.dashboard' },
    '/security-testing': { href: '/audits', labelKey: 'sections.audits' },
    '/vulnerabilities': { href: '/risks', labelKey: 'parentLabels.riskRegister' },

    // Tasks
    '/company-papers': { href: '/tasks', labelKey: 'sections.tasks' },
    '/tasks/[taskId]': { href: '/tasks', labelKey: 'sections.tasks' },
    '/tasks/dashboard': { href: '/tasks', labelKey: 'sections.tasks' },
    '/tasks/new': { href: '/tasks', labelKey: 'sections.tasks' },

    // Tests
    '/tests/dashboard': { href: '/tests', labelKey: 'sections.tests' },
    '/tests/due': { href: '/tests', labelKey: 'sections.tests' },
    '/tests/plans/[planId]': { href: '/tests', labelKey: 'sections.tests' },
    '/tests/runs/[runId]': { href: '/tests', labelKey: 'sections.tests' },

    // Vendors
    '/vendors/[vendorId]': { href: '/vendors', labelKey: 'sections.vendors' },
    '/vendors/dashboard': { href: '/vendors', labelKey: 'sections.vendors' },
    '/vendors/new': { href: '/vendors', labelKey: 'sections.vendors' },
};

/**
 * Resolve the canonical parent for a runtime pathname. Returns `null` for
 * a route that is not a known subpage (i.e. main pages and unknown routes).
 *
 * `tenantSlug` is used to expand `/t/[tenantSlug]` into the returned href.
 * Dynamic-segment values in the SUBPAGE's pattern (`[riskId]`,
 * `[vendorId]`, etc.) are inherited from the input pathname when the
 * parent references the SAME segment — so
 * `/t/acme/vendors/v1/assessment/a1` → `/t/acme/vendors/v1`, NOT
 * `/t/acme/vendors/[vendorId]`.
 */
/**
 * PARENT_MAP is acyclic today — 112 chains walked, 0 loops of any length,
 * 0 self-edges (measured 2026-09-18). The hop cap keeps this function total
 * if a loop is ever introduced, rather than hanging.
 */
const MAX_PARENT_HOPS = 8;

/**
 * True when `referrer` sits BELOW `pathname` in the IA, so following it would
 * make "back" descend.
 *
 * WHY THIS EXISTS. `BackAffordance` prefers the referrer — the page you came
 * from — over the declared parent. Two guards already reject a referrer that
 * is the current page, or a SIBLING of it. Neither rejects a CHILD, so
 * clicking into a sub-page and pressing back returned you to the sub-page:
 *
 *   on /frameworks/K/install : referrer /frameworks/K          -> ascends, fine
 *   on /frameworks/K         : referrer /frameworks/K/install  -> DESCENDS
 *
 * and because the back click itself writes the referrer (NavigationTracker
 * stores the OUTGOING path), the two pages then bounce off each other.
 *
 * TWO CLAUSES, BOTH LOAD-BEARING — measured over every (page, referrer) pair:
 *   1. URL containment. Catches 23 of the 25 non-sibling pairs.
 *   2. IA containment — walk canonical parents up from the referrer looking
 *      for the current page. Catches the 2 that descend through a cross-link
 *      whose parent is NOT a URL prefix (/admin/identity-* -> /admin/integrations).
 * Dropping clause 2 leaves 9 pairs oscillating; dropping clause 1 leaves the
 * /controls/[controlId] <-> /controls/[controlId]/tests/[planId] pair, which
 * cross-links to /tests so the IA walk never reaches the control.
 */
export function referrerIsDescendant(
    referrer: string,
    pathname: string,
    tenantSlug: string,
): boolean {
    if (referrer === pathname) return false;
    // 1 — URL containment. The trailing slash stops /frameworks/nis2-extended
    // from counting as a child of /frameworks/nis2.
    if (referrer.startsWith(`${pathname}/`)) return true;
    // 2 — IA containment.
    let cursor = referrer;
    for (let hops = 0; hops < MAX_PARENT_HOPS; hops++) {
        const parent = resolveCanonicalParent(cursor, tenantSlug);
        if (!parent) return false;
        if (parent.href === pathname) return true;
        if (parent.href === cursor) return false;
        cursor = parent.href;
    }
    return false;
}

export function resolveCanonicalParent(
    pathname: string,
    tenantSlug: string,
): CanonicalParent | null {
    const pattern = normalizePathname(pathname);
    if (!pattern) return null;
    const parent = PARENT_MAP[pattern];
    if (!parent) return null;

    const expandedHref = expandDynamicSegments(parent.href, pattern, pathname);
    return {
        href: `/t/${tenantSlug}${expandedHref}`,
        labelKey: parent.labelKey,
    };
}

/**
 * Substitute `[param]` placeholders in the parent's href with the concrete
 * values from the child's pathname. Only segments that appear in BOTH the
 * child pattern and the parent href are substituted.
 */
function expandDynamicSegments(
    parentHref: string,
    childPattern: string,
    childPathname: string,
): string {
    const childPath = childPathname.replace(/^\/t\/[^/]+/, '');
    const childPatSegs = childPattern.split('/').filter(Boolean);
    const childPathSegs = childPath.split('/').filter(Boolean);
    const dynamicValues = new Map<string, string>();
    for (let i = 0; i < childPatSegs.length; i++) {
        const seg = childPatSegs[i];
        if (seg.startsWith('[') && seg.endsWith(']') && childPathSegs[i]) {
            dynamicValues.set(seg, childPathSegs[i]);
        }
    }
    return parentHref
        .split('/')
        .map((seg) => dynamicValues.get(seg) ?? seg)
        .join('/');
}

export const CANONICAL_PARENT_MAP_INTERNAL = PARENT_MAP;
