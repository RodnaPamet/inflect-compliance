/**
 * Guardrail: design system anti-drift.
 *
 * Prevents raw Tailwind color utilities from creeping back into pages
 * that have been migrated to the semantic token system. Also detects
 * duplicate button/badge component implementations.
 *
 * Two modes:
 * 1. Migrated pages: strict — no raw slate/gray/neutral color classes allowed
 * 2. All new pages: advisory — should use semantic tokens from the start
 */
import * as fs from 'fs';
import * as path from 'path';

import { codeOf } from '../helpers/source-blocks';

const TENANT_ROUTES_DIR = path.resolve(__dirname, '../../src/app/t/[tenantSlug]/(app)');
const COMPONENTS_DIR = path.resolve(__dirname, '../../src/components');

/**
 * Pages fully migrated to the design system in Epic 51.
 * These pages must NOT regress to raw color utilities.
 */
const MIGRATED_PAGES = [
    // Optional product modules (#2964). Design-system-native from birth:
    // semantic spacing and content tokens only, Heading / Button /
    // StatusBadge / InlineNotice primitives, no raw palette greys. Listed so
    // the two assertions below actually RUN against it, rather than counted
    // as debt it never incurred.
    'admin/modules/page.tsx',
    'admin/notes-vault/NotesVaultClient.tsx',
    'admin/notes-vault/page.tsx',
    // The PM module's home (Islestone; module map, F1). Token-clean from the
    // start: DashboardLayout and the semantic content tokens only. Promoted on
    // landing rather than parked in the unmigrated tally.
    'pm/page.tsx',
    // #3870 — the asking surface, design-system-native from birth: semantic
    // content/spacing tokens only, Heading / Button / Textarea / StatusBadge /
    // EmptyState primitives, no raw palette greys. Listed so the two
    // assertions below RUN against it rather than counting it as debt it never
    // incurred — which is what this file asks for instead of bumping the floor.
    // Relative to TENANT_ROUTES_DIR, like every entry here — not to src/app.
    'agents/ask/page.tsx',
    'agents/ask/AskClient.tsx',
    // One agent on the process canvas, read-only (Phase 2 of
    // docs/ai-architecture/langflow.md). Native from birth: EntityDetailLayout,
    // StatusBadge, InlineNotice, Accordion, semantic tokens only.
    'processes/agents/[agentId]/page.tsx',
    'processes/agents/[agentId]/AgentCanvasClient.tsx',
    // The same agent's flow editor (Phases 3 and 4). Native from birth:
    // EntityDetailLayout, InlineNotice, semantic tokens only; the editor it
    // mounts uses Heading / Button / Combobox / FormField / StatusBadge.
    'processes/agents/[agentId]/flow/page.tsx',
    'processes/agents/[agentId]/flow/AgentFlowClient.tsx',
    'admin/modules/ModulesClient.tsx',
    // Inflect Business P01 — the CRM and ERP homes and their first slices,
    // design-system-native from birth: semantic tokens only; DashboardLayout /
    // EntityListPage / KpiCard / MetricCard / StatusBadge / EmptyState / Sheet
    // primitives, no raw palette greys, no legacy btn/badge classes. Promoted on
    // landing rather than counted as debt they never incurred.
    'crm/page.tsx',
    'crm/CrmOverview.tsx',
    // Islestone module A3 — the PM module's list pages, on EntityListPage from
    // birth (their components live in src/components/pm/).
    'pm/work-items/page.tsx',
    'pm/projects/page.tsx',
    'pm/projects/[projectKey]/page.tsx',
    'pm/projects/[projectKey]/loading.tsx',
    'pm/work-items/[workItemKey]/page.tsx',
    'pm/work-items/[workItemKey]/loading.tsx',
    'pm/views/page.tsx',
    // A6c: the Cycles pages (components in src/components/pm/cycles/).
    'pm/cycles/page.tsx',
    'pm/cycles/[cycleId]/page.tsx',
    'pm/cycles/[cycleId]/loading.tsx',
    // A8c: the Forms pages (components in src/components/pm/intake/).
    'pm/forms/page.tsx',
    'pm/forms/[formId]/page.tsx',
    'pm/forms/[formId]/loading.tsx',
    // A8d: the Intake pages (components in src/components/pm/intake/).
    'pm/intake/page.tsx',
    'pm/projects/[projectKey]/intake/page.tsx',
    'pm/projects/[projectKey]/intake/loading.tsx',
    // A7b: the milestone pages (components in src/components/pm/milestones/).
    'pm/projects/[projectKey]/milestones/page.tsx',
    'pm/projects/[projectKey]/milestones/loading.tsx',
    'pm/projects/[projectKey]/milestones/[milestoneId]/page.tsx',
    'pm/projects/[projectKey]/milestones/[milestoneId]/loading.tsx',
    // A19d: My time (components in src/components/pm/time/).
    'pm/time/page.tsx',
    'pm/time/loading.tsx',
    // A20c: Timesheets, Time totals and their settings.
    'pm/time/timesheets/page.tsx',
    'pm/time/timesheets/loading.tsx',
    'pm/time/totals/page.tsx',
    'pm/time/totals/loading.tsx',
    'admin/pm/time-tracking/page.tsx',
    // A31c: the storage used, the limits and the switch.
    'admin/pm/files/page.tsx',
    // 8.1c: how much AI the module used, month by month.
    'admin/pm/ai-use/page.tsx',
    // 8.4e: public links, their switch and the list of them.
    'admin/pm/public-links/page.tsx',
    // 8.4h: the firms people come from.
    'admin/pm/firms/page.tsx',
    // 8.4g: whether the workspace has guests, and what they may be given.
    'admin/pm/guests/page.tsx',
    // A37d: the webhooks and one webhook's delivery log.
    'admin/pm/webhooks/page.tsx',
    'admin/pm/webhooks/[webhookId]/page.tsx',
    'admin/pm/webhooks/[webhookId]/loading.tsx',
    // A39b: the imports, and one import's mapping, check, progress and outcome.
    'admin/pm/import/page.tsx',
    'admin/pm/import/[importId]/page.tsx',
    'admin/pm/import/[importId]/loading.tsx',
    // 8.3a: the export of all project data, asked for and fetched.
    'admin/pm/export/page.tsx',
    // A34e: electrical design's one switch.
    'admin/pm/electrical-design/page.tsx',
    // A34c: the equipment library, its form and its CSV import.
    'admin/pm/electrical-equipment/page.tsx',
    // A18c: calendar sync's switch.
    'admin/pm/calendar-sync/page.tsx',
    // A38d: the connected Slack workspaces, and a person's linked accounts
    // (components in src/components/pm/chat/).
    'admin/pm/chat/page.tsx',
    'pm/inbox/linked-accounts/page.tsx',
    'pm/inbox/linked-accounts/loading.tsx',
    // A12e, A12f: the Inbox and the person's own notification preferences
    // (components in src/components/pm/inbox/).
    'pm/inbox/page.tsx',
    'pm/inbox/loading.tsx',
    'pm/inbox/notification-preferences/page.tsx',
    'pm/inbox/notification-preferences/loading.tsx',
    // A22c: Analytics (components in src/components/pm/analytics/).
    'pm/analytics/page.tsx',
    'pm/analytics/loading.tsx',
    // A21c: Workload and its settings (components in src/components/pm/workload/ and settings/).
    'pm/workload/page.tsx',
    'pm/workload/loading.tsx',
    'admin/pm/workload/page.tsx',
    // A23d: a saved dashboard (components in src/components/pm/analytics/dashboard/).
    'pm/analytics/dashboards/[dashboardId]/page.tsx',
    'pm/analytics/dashboards/[dashboardId]/loading.tsx',
    // A16d, A16e: the roadmap, the goals and the initiatives (components in src/components/pm/goals/).
    'pm/roadmap/page.tsx',
    'pm/roadmap/loading.tsx',
    'pm/roadmap/goals/page.tsx',
    'pm/roadmap/goals/loading.tsx',
    'pm/roadmap/goals/[goalId]/page.tsx',
    'pm/roadmap/goals/[goalId]/loading.tsx',
    'pm/roadmap/initiatives/page.tsx',
    'pm/roadmap/initiatives/loading.tsx',
    'pm/roadmap/initiatives/[initiativeId]/page.tsx',
    'pm/roadmap/initiatives/[initiativeId]/loading.tsx',
    // A11c: search (the results are src/components/pm/search/PmSearchView.tsx).
    'pm/search/page.tsx',
    'pm/search/loading.tsx',
    // A24: the page trees and a page (components in src/components/pm/pages/).
    'pm/pages/page.tsx',
    'pm/pages/loading.tsx',
    'pm/pages/[pageId]/page.tsx',
    'pm/pages/[pageId]/loading.tsx',
    // A27b, A27c: a page's versions and print view (components in src/components/pm/pages/).
    'pm/pages/[pageId]/print/page.tsx',
    'pm/pages/[pageId]/print/loading.tsx',
    'pm/pages/[pageId]/versions/page.tsx',
    'pm/pages/[pageId]/versions/loading.tsx',
    // A35e: the automations (components in src/components/pm/automations/).
    'pm/automations/page.tsx',
    'pm/automations/loading.tsx',
    'pm/automations/executions/page.tsx',
    'pm/automations/executions/loading.tsx',
    'pm/automations/analytics/page.tsx',
    'pm/automations/analytics/loading.tsx',
    // A33c: the checklists and their records (components in src/components/pm/checklists/).
    'pm/checklists/page.tsx',
    'pm/checklists/loading.tsx',
    'pm/checklists/[checklistId]/page.tsx',
    'pm/checklists/[checklistId]/loading.tsx',
    'pm/checklists/new/page.tsx',
    'pm/checklists/new/loading.tsx',
    'pm/checklists/records/page.tsx',
    'pm/checklists/records/loading.tsx',
    'pm/checklists/records/[recordId]/page.tsx',
    'pm/checklists/records/[recordId]/loading.tsx',
    'pm/projects/[projectKey]/checklists/page.tsx',
    'pm/projects/[projectKey]/checklists/loading.tsx',
    'pm/projects/[projectKey]/checklists/new/page.tsx',
    'pm/projects/[projectKey]/checklists/new/loading.tsx',
    'pm/projects/[projectKey]/checklists/records/page.tsx',
    'pm/projects/[projectKey]/checklists/records/loading.tsx',
    // Islestone module A12g2 — a project's recipient lists.
    'pm/projects/[projectKey]/recipient-lists/page.tsx',
    'pm/projects/[projectKey]/recipient-lists/loading.tsx',
    // Islestone module 8.4d: who can see a project.
    'pm/projects/[projectKey]/people/page.tsx',
    // Islestone module 7.4a: a project's status.
    'pm/projects/[projectKey]/status/page.tsx',
    'pm/projects/[projectKey]/status/loading.tsx',
    // Islestone module 7.4b: its status reports.
    'pm/projects/[projectKey]/status/reports/page.tsx',
    'pm/projects/[projectKey]/status/reports/loading.tsx',
    'pm/projects/[projectKey]/status/reports/[reportId]/page.tsx',
    'pm/projects/[projectKey]/status/reports/[reportId]/loading.tsx',
    'pm/projects/[projectKey]/pages/page.tsx',
    'pm/projects/[projectKey]/pages/loading.tsx',
    // Islestone module A4a — the PM module's settings section, on
    // EntityListPage and PageHeader from birth (components in
    // src/components/pm/settings/).
    'admin/pm/layout.tsx',
    'admin/pm/page.tsx',
    'admin/pm/teams/page.tsx',
    'admin/pm/teams/[teamId]/page.tsx',
    'admin/pm/teams/[teamId]/loading.tsx',
    'admin/pm/work-item-types/page.tsx',
    // Islestone module A10b — a type's fields.
    'admin/pm/work-item-types/[typeId]/page.tsx',
    'admin/pm/work-item-types/[typeId]/loading.tsx',
    // Islestone module A13d4 — a type's review steps, on EntityListPage.
    'admin/pm/work-item-types/[typeId]/review-steps/page.tsx',
    'admin/pm/work-item-types/[typeId]/review-steps/loading.tsx',
    'admin/pm/labels/page.tsx',
    'admin/pm/projects/page.tsx',
    'admin/pm/project-templates/page.tsx',
    'admin/pm/intake/page.tsx',
    // Islestone module A12g2 — the workspace's recipient lists.
    'admin/pm/recipient-lists/page.tsx',
    'admin/pm/working-calendars/page.tsx',
    'admin/pm/working-calendars/[teamId]/page.tsx',
    'admin/pm/working-calendars/[teamId]/loading.tsx',
    'crm/accounts/page.tsx',
    'crm/accounts/AccountsClient.tsx',
    // P03.2b — CRM's real screens: the lead inbox and lead page, the account
    // and person profiles, search, and their dialogs and shared panels.
    'crm/_shared/LoadMoreFooter.tsx',
    'crm/_shared/TimelinePanel.tsx',
    'crm/accounts/AccountFormModal.tsx',
    'crm/accounts/[accountId]/AccountProfileClient.tsx',
    'crm/accounts/[accountId]/loading.tsx',
    'crm/accounts/[accountId]/page.tsx',
    'crm/leads/LeadsClient.tsx',
    'crm/leads/NewLeadModal.tsx',
    'crm/leads/[leadId]/ConvertLeadModal.tsx',
    'crm/leads/[leadId]/DisqualifyLeadModal.tsx',
    'crm/leads/[leadId]/LeadDetailClient.tsx',
    'crm/leads/[leadId]/loading.tsx',
    'crm/leads/[leadId]/page.tsx',
    'crm/leads/page.tsx',
    'crm/people/PersonFormModal.tsx',
    'crm/people/[personId]/PersonProfileClient.tsx',
    'crm/people/[personId]/loading.tsx',
    'crm/people/[personId]/page.tsx',
    'crm/search/CrmSearchClient.tsx',
    'crm/search/page.tsx',
    // P03.3c — CRM's import screens.
    // P04.2c — CRM's section of the admin console, native from birth.
    'admin/crm/layout.tsx',
    'admin/crm/page.tsx',
    'admin/crm/PipelineSettingsClient.tsx',
    'admin/crm/SettingsNameModal.tsx',
    'admin/crm/RetireStageModal.tsx',
    'admin/crm/pipeline-settings-ui.ts',
    'admin/crm/products/page.tsx',
    'admin/crm/products/ProductsClient.tsx',
    'admin/crm/products/ProductFormModal.tsx',
    'admin/crm/products/filter-defs.ts',
    'admin/crm/products/product-settings-ui.ts',
    'admin/crm/quote-settings/page.tsx',
    'admin/crm/quote-settings/QuoteSettingsClient.tsx',
    'admin/crm/quote-settings/quote-settings-ui.ts',
    'admin/crm/order-settings/page.tsx',
    'admin/crm/order-settings/OrderSettingsClient.tsx',
    'admin/crm/order-settings/order-settings-ui.ts',
    'admin/crm/record-handover/page.tsx',
    'admin/crm/record-handover/RecordHandoverClient.tsx',
    'admin/crm/accounting/page.tsx',
    'admin/crm/accounting/AccountingConnectionsClient.tsx',
    'admin/crm/accounting/AddConnectionModal.tsx',
    'admin/crm/accounting/ConnectionSheet.tsx',
    'admin/crm/accounting/accounting-settings-ui.ts',
    'admin/crm/channels/page.tsx',
    'admin/crm/channels/ChannelConnectionsClient.tsx',
    'admin/crm/channels/AddChannelModal.tsx',
    'admin/crm/channels/ChannelSheet.tsx',
    'admin/crm/channels/RevokeChannelDialog.tsx',
    'admin/crm/channels/channel-settings-ui.ts',
    // P08.3c — CRM's booking schedules, their form and the archive dialog.
    'admin/crm/booking-schedules/page.tsx',
    'admin/crm/booking-schedules/BookingSchedulesClient.tsx',
    'admin/crm/booking-schedules/ScheduleFormModal.tsx',
    'admin/crm/booking-schedules/WeeklyHoursField.tsx',
    'admin/crm/booking-schedules/ClosedDatesField.tsx',
    'admin/crm/booking-schedules/ArchiveScheduleDialog.tsx',
    'admin/crm/booking-schedules/booking-schedule-ui.ts',
    'admin/crm/automation-rules/page.tsx',
    'admin/crm/automation-rules/AutomationRulesClient.tsx',
    'admin/crm/automation-rules/RuleFormModal.tsx',
    'admin/crm/automation-rules/RulePreview.tsx',
    'admin/crm/automation-rules/RuleSheet.tsx',
    'admin/crm/automation-rules/ArchiveRuleDialog.tsx',
    'admin/crm/automation-rules/automation-rule-ui.ts',
    'admin/crm/rule-templates/page.tsx',
    'admin/crm/rule-templates/RuleTemplatesClient.tsx',
    'admin/crm/rule-templates/TemplateSheet.tsx',
    'admin/crm/rule-templates/rule-template-ui.ts',
    // P11.3c2b: the agent builder (U25) and its entry on AI features.
    'admin/agent-builder/page.tsx',
    'admin/agent-builder/AgentBuilderClient.tsx',
    'admin/agent-builder/BehaviourFormModal.tsx',
    'admin/agent-builder/BuilderAgentSheet.tsx',
    'admin/agent-builder/BuilderRiskSection.tsx',
    'admin/agent-builder/RejectVersionModal.tsx',
    'admin/agent-builder/agent-builder-ui.ts',
    'admin/ai-features/AgentBuilderSection.tsx',
    'admin/crm/stock/page.tsx',
    'admin/crm/stock/StockConnectionsClient.tsx',
    'admin/crm/stock/AddStockConnectionModal.tsx',
    'admin/crm/stock/StockConnectionSheet.tsx',
    'admin/crm/stock/LinkProductModal.tsx',
    'admin/crm/stock/UnlinkProductDialog.tsx',
    'admin/crm/stock/stock-settings-ui.ts',
    // P10.3b — the delivery-note templates, their sheet and dialogs.
    'admin/crm/delivery-notes/page.tsx',
    'admin/crm/delivery-notes/DeliveryNoteTemplatesClient.tsx',
    'admin/crm/delivery-notes/DeliveryNoteTemplateSheet.tsx',
    'admin/crm/delivery-notes/TemplateDefinitionModal.tsx',
    'admin/crm/delivery-notes/TemplateFieldsEditor.tsx',
    'admin/crm/delivery-notes/ArchiveTemplateDialog.tsx',
    // P16.H: ERP's section of the admin console, native from birth.
    'admin/erp/layout.tsx',
    'admin/erp/page.tsx',
    'admin/erp/BankMatchApprovalCard.tsx',
    'admin/erp/CorrectionApprovalClient.tsx',
    'admin/erp/correction-approval-ui.ts',
    'crm/imports/import-ui.ts',
    'crm/imports/page.tsx',
    'crm/imports/ImportsClient.tsx',
    'crm/imports/NewImportModal.tsx',
    'crm/imports/[importId]/page.tsx',
    'crm/imports/[importId]/loading.tsx',
    'crm/imports/[importId]/ImportDetailClient.tsx',
    'crm/imports/[importId]/ImportMappingPanel.tsx',
    'crm/imports/[importId]/ImportRowsPanel.tsx',
    'crm/imports/[importId]/ImportDecisionModal.tsx',
    'crm/imports/[importId]/ImportKeptPanel.tsx',
    'crm/imports/[importId]/ReverseImportDialog.tsx',
    'crm/deals/page.tsx',
    'crm/deals/DealsClient.tsx',
    'crm/deals/DealBoard.tsx',
    'crm/deals/DealSheet.tsx',
    'crm/deals/DealFormModal.tsx',
    'crm/deals/MoveDealModal.tsx',
    'crm/deals/PipelineTotals.tsx',
    'crm/deals/deal-ui.ts',
    'crm/deals/filter-defs.ts',
    'crm/deals/use-deal-moves.ts',
    'crm/deals/use-scroll-memory.ts',
    'crm/accounts/[accountId]/AccountDealsPanel.tsx',
    // P05.2 — CRM's task screens and the account's next task.
    'crm/accounts/[accountId]/AccountNextTask.tsx',
    'crm/tasks/page.tsx',
    'crm/tasks/TasksClient.tsx',
    'crm/tasks/TaskBoard.tsx',
    'crm/tasks/TaskSheet.tsx',
    'crm/tasks/TaskFormModal.tsx',
    'crm/tasks/TaskDue.tsx',
    'crm/tasks/task-ui.ts',
    'crm/tasks/use-task-commands.ts',
    // P06.3c — the quote page, its dialogs and the deal sheet's quotes.
    'crm/quotes/quote-ui.ts',
    'crm/quotes/QuoteTermsModal.tsx',
    'crm/quotes/QuoteDecisionModal.tsx',
    'crm/quotes/QuoteLinkModal.tsx',
    'crm/quotes/RevokeQuoteLinkDialog.tsx',
    'crm/quotes/QuotePresentationModal.tsx',
    'crm/quotes/QuoteLinesTable.tsx',
    'crm/quotes/[quoteId]/page.tsx',
    'crm/quotes/[quoteId]/loading.tsx',
    'crm/quotes/[quoteId]/QuoteClient.tsx',
    'crm/quotes/[quoteId]/QuoteOfferPanel.tsx',
    'crm/quotes/[quoteId]/QuoteDocumentPanel.tsx',
    'crm/quotes/[quoteId]/QuotePresentationsPanel.tsx',
    'crm/quotes/[quoteId]/QuoteHistoryPanel.tsx',
    'crm/deals/DealQuotes.tsx',
    // P06.3d — the finance queue, its sheet and its two dialogs.
    'crm/finance/page.tsx',
    'crm/finance/FinanceQueueClient.tsx',
    'crm/finance/IntentSheet.tsx',
    'crm/finance/HoldIntentModal.tsx',
    'crm/finance/ReleaseIntentModal.tsx',
    'crm/finance/HandoffModal.tsx',
    'crm/finance/HandoffsSheet.tsx',
    'crm/finance/ReferenceModal.tsx',
    'crm/finance/ReviewDecisionModal.tsx',
    'crm/finance/IssueInvoiceModal.tsx',
    'crm/finance/ReconcileAttemptModal.tsx',
    'crm/finance/BalanceCheckModal.tsx',
    'crm/finance/InvoiceFactModal.tsx',
    'crm/finance/InvoiceAttempts.tsx',
    'crm/finance/InvoiceStanding.tsx',
    'crm/finance/finance-ui.ts',
    'crm/finance/filter-defs.ts',
    'crm/finance/accounting/page.tsx',
    'crm/finance/accounting/AccountingLinksClient.tsx',
    'crm/finance/accounting/LinkRecordModal.tsx',
    'crm/finance/accounting/UnlinkRecordDialog.tsx',
    'crm/finance/accounting/accounting-links-ui.ts',
    // P10.1b — the sales orders, their sheet and dialogs.
    // Inflect Business P38 — the company papers list.
    'company-papers/page.tsx',
    'company-papers/CompanyPapersClient.tsx',
    'company-papers/PaperSheet.tsx',
    'company-papers/StandingModal.tsx',
    'company-papers/StartPapersModal.tsx',
    'tasks/[taskId]/CompanyPaperNotice.tsx',
    'crm/orders/page.tsx',
    'crm/orders/OrdersClient.tsx',
    'crm/orders/OrderSheet.tsx',
    'crm/orders/OpenOrderModal.tsx',
    'crm/orders/ConfirmOrderModal.tsx',
    'crm/orders/CancelOrderModal.tsx',
    'crm/orders/order-ui.ts',
    'crm/orders/filter-defs.ts',
    'crm/orders/FulfilmentPanel.tsx',
    'crm/orders/DeliveryNotesList.tsx',
    // P10.3b — fulfilment, its order sheet and the delivery-note dialog.
    'crm/fulfilment/page.tsx',
    'crm/fulfilment/FulfilmentClient.tsx',
    'crm/fulfilment/FulfilmentOrderSheet.tsx',
    'crm/fulfilment/IssueDeliveryNoteModal.tsx',
    'crm/fulfilment/filter-defs.ts',
    // P11.2 — CRM's sales report: its figures, filters and drill-down.
    'crm/reports/page.tsx',
    'crm/reports/ReportsClient.tsx',
    'crm/reports/ReportFilters.tsx',
    'crm/reports/MetricCards.tsx',
    'crm/reports/MetricRecords.tsx',
    'crm/reports/report-ui.ts',
    // P08.2b — CRM's inbox, its conversation sheet, the reply box and its dialogs.
    'crm/inbox/page.tsx',
    'crm/inbox/InboxClient.tsx',
    'crm/inbox/ThreadSheet.tsx',
    'crm/inbox/ReplyComposer.tsx',
    'crm/inbox/LinkThreadModal.tsx',
    'crm/inbox/UnlinkThreadDialog.tsx',
    'crm/inbox/CancelReplyDialog.tsx',
    'crm/inbox/ResolveReplyModal.tsx',
    'crm/inbox/inbox-ui.ts',
    'crm/inbox/filter-defs.ts',
    'crm/inbox/use-thread-commands.ts',
    // P08.3c — CRM's bookings, the hold dialog, the booking sheet and its dialogs.
    'crm/bookings/page.tsx',
    'crm/bookings/BookingsClient.tsx',
    'crm/bookings/BookTimeModal.tsx',
    'crm/bookings/BookingSheet.tsx',
    'crm/bookings/CancelBookingModal.tsx',
    'crm/bookings/CustomerLinks.tsx',
    'crm/bookings/bookings-ui.ts',
    'crm/bookings/filter-defs.ts',
    // P09.1b — CRM marketing: the hub's three views, a list's page and every dialog;
    // P09.2b — a campaign's page, its panels and dialogs, and the dispatch hold.
    'crm/marketing/ArchiveCampaignDialog.tsx',
    'crm/marketing/AudienceSummary.tsx',
    'crm/marketing/CampaignsView.tsx',
    'crm/marketing/DispatchHoldBanner.tsx',
    'crm/marketing/LiftSuppressionModal.tsx',
    'crm/marketing/ListsView.tsx',
    'crm/marketing/MarketingClient.tsx',
    'crm/marketing/NewCampaignModal.tsx',
    'crm/marketing/NewListModal.tsx',
    'crm/marketing/RecordSuppressionModal.tsx',
    'crm/marketing/ReleaseHoldModal.tsx',
    'crm/marketing/SuppressionsView.tsx',
    'crm/marketing/campaigns/[campaignId]/CampaignActions.tsx',
    'crm/marketing/campaigns/[campaignId]/CampaignAudiencePanel.tsx',
    'crm/marketing/campaigns/[campaignId]/CampaignClient.tsx',
    'crm/marketing/campaigns/[campaignId]/CampaignFigure.tsx',
    'crm/marketing/campaigns/[campaignId]/CampaignHistoryPanel.tsx',
    'crm/marketing/campaigns/[campaignId]/CampaignMessageModal.tsx',
    'crm/marketing/campaigns/[campaignId]/CampaignMessagePanel.tsx',
    'crm/marketing/campaigns/[campaignId]/CampaignResultsPanel.tsx',
    'crm/marketing/campaigns/[campaignId]/CampaignSendingPanel.tsx',
    'crm/marketing/campaigns/[campaignId]/CampaignStepModal.tsx',
    'crm/marketing/campaigns/[campaignId]/EditCampaignModal.tsx',
    'crm/marketing/campaigns/[campaignId]/loading.tsx',
    'crm/marketing/campaigns/[campaignId]/page.tsx',
    'crm/marketing/lists/[listId]/AddConsentedModal.tsx',
    'crm/marketing/lists/[listId]/AddPeopleModal.tsx',
    'crm/marketing/lists/[listId]/ArchiveListDialog.tsx',
    'crm/marketing/lists/[listId]/ArchiveSegmentDialog.tsx',
    'crm/marketing/lists/[listId]/AudienceTab.tsx',
    'crm/marketing/lists/[listId]/EditListModal.tsx',
    'crm/marketing/lists/[listId]/ListDetailClient.tsx',
    'crm/marketing/lists/[listId]/MembersTab.tsx',
    'crm/marketing/lists/[listId]/SegmentModal.tsx',
    'crm/marketing/lists/[listId]/SegmentsTab.tsx',
    'crm/marketing/lists/[listId]/loading.tsx',
    'crm/marketing/lists/[listId]/page.tsx',
    'crm/marketing/marketing-ui.ts',
    'crm/marketing/page.tsx',
    'crm/marketing/use-marketing.ts',
    'erp/page.tsx',
    'erp/ErpOverview.tsx',
    // Inflect Business P15.3b — the ledger screens: trial balance, journals,
    // one journal with its line trace, one account's ledger.
    'erp/ledger/page.tsx',
    'erp/ledger/LedgerClient.tsx',
    'erp/ledger/filter-defs.ts',
    'erp/ledger/accounts/[accountId]/page.tsx',
    'erp/ledger/accounts/[accountId]/loading.tsx',
    'erp/ledger/accounts/[accountId]/AccountLedgerClient.tsx',
    'erp/ledger/accounts/[accountId]/AccountLedgerTable.tsx',
    'erp/journals/page.tsx',
    'erp/journals/JournalsClient.tsx',
    'erp/journals/JournalEntryModal.tsx',
    'erp/journals/filter-defs.ts',
    'erp/journals/[journalId]/page.tsx',
    'erp/journals/[journalId]/loading.tsx',
    'erp/journals/[journalId]/JournalClient.tsx',
    'erp/journals/[journalId]/JournalLinesTable.tsx',
    'erp/journals/[journalId]/JournalSourcePanel.tsx',
    'erp/journals/[journalId]/LineTraceSheet.tsx',
    'erp/journals/[journalId]/JournalStepModal.tsx',
    'erp/journals/[journalId]/ReverseJournalModal.tsx',
    // Inflect Business P25.3d2 — the sales order screens: the orders list and
    // sheet, the month's deliveries, the outlets.
    'erp/sales-orders/CancelOrderModal.tsx',
    'erp/sales-orders/CloseOrderModal.tsx',
    'erp/sales-orders/ConfirmOrderModal.tsx',
    'erp/sales-orders/ConfirmRuleModal.tsx',
    'erp/sales-orders/HeldStockModal.tsx',
    'erp/sales-orders/OutcomeModal.tsx',
    'erp/sales-orders/PlaceFields.tsx',
    'erp/sales-orders/RecordPicker.tsx',
    'erp/sales-orders/ReserveModal.tsx',
    'erp/sales-orders/ReturnModal.tsx',
    'erp/sales-orders/SalesOrderFormModal.tsx',
    'erp/sales-orders/SalesOrderLineFields.tsx',
    'erp/sales-orders/SalesOrderLines.tsx',
    'erp/sales-orders/SalesOrderMovements.tsx',
    'erp/sales-orders/SalesOrderSheet.tsx',
    'erp/sales-orders/SalesOrdersClient.tsx',
    'erp/sales-orders/deliveries/DeliveriesClient.tsx',
    'erp/sales-orders/deliveries/page.tsx',
    'erp/sales-orders/filter-defs.ts',
    'erp/sales-orders/outlets/OutletModal.tsx',
    'erp/sales-orders/outlets/OutletsClient.tsx',
    'erp/sales-orders/outlets/page.tsx',
    'erp/sales-orders/page.tsx',
    'erp/sales-orders/sales-orders-ui.ts',
    'erp/sales-orders/use-order-act.ts',
    'erp/sales-orders/use-filter-defs.ts',
    // P25.2c: stock, the clerk's warehouse page and what they share.
    'erp/_shared/ActModal.tsx',
    'erp/_shared/ItemPicker.tsx',
    'erp/_shared/LoadMoreFooter.tsx',
    'erp/_shared/RecordSheet.tsx',
    'erp/_shared/SelectField.tsx',
    'erp/_shared/StockLineEditor.tsx',
    'erp/_shared/stock-types.ts',
    'erp/_shared/use-erp-list.ts',
    'erp/_shared/use-erp-ui.ts',
    'erp/inventory/BinModal.tsx',
    'erp/inventory/CorrectionModal.tsx',
    'erp/inventory/CorrectionSheet.tsx',
    'erp/inventory/CorrectionsView.tsx',
    'erp/inventory/DecisionButtons.tsx',
    'erp/inventory/DecisionModal.tsx',
    'erp/inventory/ExceptionSheet.tsx',
    'erp/inventory/ExceptionsView.tsx',
    'erp/inventory/InventoryClient.tsx',
    'erp/inventory/ItemBarcodeModal.tsx',
    'erp/inventory/ItemRuleModal.tsx',
    'erp/inventory/ItemSheet.tsx',
    'erp/inventory/ItemStockSheet.tsx',
    'erp/inventory/ItemUnitModal.tsx',
    'erp/inventory/ItemsView.tsx',
    'erp/inventory/MovementSheet.tsx',
    'erp/inventory/MovementsView.tsx',
    'erp/inventory/OpeningModal.tsx',
    'erp/inventory/OpeningSection.tsx',
    'erp/inventory/PreparedLines.tsx',
    'erp/inventory/RecoverySection.tsx',
    'erp/inventory/ReportMissingModal.tsx',
    'erp/inventory/ResolveExceptionModal.tsx',
    'erp/inventory/ReverseMovementModal.tsx',
    'erp/inventory/StockView.tsx',
    'erp/inventory/TransferSheet.tsx',
    'erp/inventory/TransfersView.tsx',
    'erp/inventory/WarehouseActModal.tsx',
    'erp/inventory/WarehouseModal.tsx',
    'erp/inventory/WarehouseSheet.tsx',
    'erp/inventory/WarehousesView.tsx',
    'erp/inventory/filter-defs.ts',
    'erp/inventory/page.tsx',
    'erp/inventory/use-inventory-list.ts',
    'erp/inventory/view-props.ts',
    'erp/inventory/writer-text.ts',
    'erp/warehouse/DiscardWorkDialog.tsx',
    'erp/warehouse/DocumentField.tsx',
    'erp/warehouse/EntryCard.tsx',
    'erp/warehouse/FindPanel.tsx',
    'erp/warehouse/HeldStockList.tsx',
    'erp/warehouse/PickPanel.tsx',
    'erp/warehouse/ReceivePanel.tsx',
    'erp/warehouse/ScanField.tsx',
    'erp/warehouse/TransferPanel.tsx',
    'erp/warehouse/WarehouseWorkClient.tsx',
    'erp/warehouse/WorkBench.tsx',
    'erp/warehouse/find-code.ts',
    'erp/warehouse/page.tsx',
    'erp/warehouse/use-held-stock.ts',
    'erp/warehouse/use-work-session.ts',
    'erp/warehouse/use-work-submit.ts',
    'erp/warehouse/work-types.ts',
    // P25.3d1: purchasing.
    'erp/purchasing/ApproveOrderModal.tsx',
    'erp/purchasing/GoodsModal.tsx',
    'erp/purchasing/OrderLineEditor.tsx',
    'erp/purchasing/PurchaseOrderModal.tsx',
    'erp/purchasing/PurchaseOrderSheet.tsx',
    'erp/purchasing/PurchaseOrdersClient.tsx',
    'erp/purchasing/SubmitOrderModal.tsx',
    'erp/purchasing/_shared/ItemPicker.tsx',
    'erp/purchasing/_shared/LoadMoreFooter.tsx',
    'erp/purchasing/_shared/Picker.tsx',
    'erp/purchasing/_shared/PurchasingNav.tsx',
    'erp/purchasing/_shared/ReasonModal.tsx',
    'erp/purchasing/_shared/search-params.ts',
    'erp/purchasing/_shared/use-erp-list.ts',
    'erp/purchasing/_shared/use-purchasing-ui.ts',
    'erp/purchasing/_shared/use-supplier-terms.ts',
    'erp/purchasing/bill-matches/BillMatchSheet.tsx',
    'erp/purchasing/bill-matches/BillMatchesClient.tsx',
    'erp/purchasing/bill-matches/MatchBillModal.tsx',
    'erp/purchasing/bill-matches/TolerancesModal.tsx',
    'erp/purchasing/bill-matches/page.tsx',
    'erp/purchasing/filter-defs.ts',
    'erp/purchasing/page.tsx',
    'erp/purchasing/reorder/AskProposalsModal.tsx',
    'erp/purchasing/reorder/OrderProposalModal.tsx',
    'erp/purchasing/reorder/ReorderProposalSheet.tsx',
    'erp/purchasing/reorder/ReorderProposalsClient.tsx',
    'erp/purchasing/reorder/page.tsx',
    'erp/purchasing/reorder/rules/ReorderRuleModal.tsx',
    'erp/purchasing/reorder/rules/ReorderRulesClient.tsx',
    'erp/purchasing/reorder/rules/page.tsx',
    'erp/purchasing/supplier-terms/SupplierTermModal.tsx',
    'erp/purchasing/supplier-terms/SupplierTermsClient.tsx',
    'erp/purchasing/supplier-terms/page.tsx',
    // Inflect Business P20.3c — the bank overview and one bank account.
    'erp/bank/page.tsx',
    'erp/bank/BankNav.tsx',
    'erp/bank/BankOverviewClient.tsx',
    'erp/bank/ConnectBankAccountModal.tsx',
    'erp/bank/filter-defs.ts',
    'erp/bank/accounts/[bankAccountId]/page.tsx',
    'erp/bank/accounts/[bankAccountId]/loading.tsx',
    'erp/bank/accounts/[bankAccountId]/BankAccountClient.tsx',
    'erp/bank/accounts/[bankAccountId]/BankAccountTables.tsx',
    'erp/bank/accounts/[bankAccountId]/ReconciliationPanel.tsx',
    'erp/bank/accounts/[bankAccountId]/StatementsPanel.tsx',
    'erp/bank/accounts/[bankAccountId]/ImportStatementModal.tsx',
    'erp/bank/accounts/[bankAccountId]/MappingProfileModal.tsx',
    'erp/bank/accounts/[bankAccountId]/ReviewPanel.tsx',
    'erp/bank/accounts/[bankAccountId]/FeedPanel.tsx',
    'erp/bank/accounts/[bankAccountId]/ConnectFeedModal.tsx',
    'erp/bank/accounts/[bankAccountId]/RevokeFeedDialog.tsx',
    // Inflect Business P20.3 — the bank's transactions and matches.
    'erp/bank/use-bank-work.ts',
    'erp/bank/transactions/page.tsx',
    'erp/bank/transactions/BankTransactionsClient.tsx',
    'erp/bank/transactions/TransactionSheet.tsx',
    'erp/bank/transactions/SuggestionCard.tsx',
    'erp/bank/transactions/HandMatchModal.tsx',
    'erp/bank/transactions/filter-defs.ts',
    'erp/bank/matches/page.tsx',
    'erp/bank/matches/BankMatchesClient.tsx',
    'erp/bank/matches/MatchSheet.tsx',
    'erp/bank/matches/MatchDecisionModal.tsx',
    'erp/bank/matches/filter-defs.ts',
    'erp/tax/page.tsx',
    'erp/tax/ProtocolFields.tsx',
    // The books' set-up, invoices, supplier bills, protocols, customers and suppliers.
    'erp/_parties/AddRegistrationModal.tsx',
    'erp/_parties/EndRegistrationModal.tsx',
    'erp/_parties/PartiesClient.tsx',
    'erp/_parties/PartiesPage.tsx',
    'erp/_parties/PartyAddressModal.tsx',
    'erp/_parties/PartyEditModal.tsx',
    'erp/_parties/PartyFields.tsx',
    'erp/_parties/PartyFormModal.tsx',
    'erp/_parties/PartySheet.tsx',
    'erp/_parties/PartyStatusModal.tsx',
    'erp/_parties/filter-defs.ts',
    'erp/_parties/use-filter-defs.ts',
    'erp/_parties/use-party-act.ts',
    'erp/bills/BillsClient.tsx',
    'erp/bills/CaptureBillModal.tsx',
    'erp/bills/NoBookPage.tsx',
    'erp/bills/[billId]/BillAmounts.tsx',
    'erp/bills/[billId]/BillClient.tsx',
    'erp/bills/[billId]/BillFacts.tsx',
    'erp/bills/[billId]/BillFilePanel.tsx',
    'erp/bills/[billId]/BillProtocolSection.tsx',
    'erp/bills/[billId]/BillReviewForm.tsx',
    'erp/bills/[billId]/IssueProtocolModal.tsx',
    'erp/bills/[billId]/PostBillModal.tsx',
    'erp/bills/[billId]/RejectBillModal.tsx',
    'erp/bills/[billId]/loading.tsx',
    'erp/bills/[billId]/page.tsx',
    'erp/bills/_protocol/ProtocolPanel.tsx',
    'erp/bills/_protocol/VoidProtocolModal.tsx',
    'erp/bills/filter-defs.ts',
    'erp/bills/page.tsx',
    'erp/bills/protocols/ProtocolSheet.tsx',
    'erp/bills/protocols/ProtocolsClient.tsx',
    'erp/bills/protocols/page.tsx',
    'erp/bills/refusals.ts',
    'erp/bills/use-filter-defs.ts',
    'erp/customers/page.tsx',
    'erp/invoices/CustomerPicker.tsx',
    'erp/invoices/DocumentReview.tsx',
    'erp/invoices/InvoiceFormModal.tsx',
    'erp/invoices/InvoiceTotals.tsx',
    'erp/invoices/InvoicesClient.tsx',
    'erp/invoices/LineFields.tsx',
    'erp/invoices/LinesEditor.tsx',
    'erp/invoices/RefusalHelp.tsx',
    'erp/invoices/[invoiceId]/InvoiceClient.tsx',
    'erp/invoices/[invoiceId]/NoteFormModal.tsx',
    'erp/invoices/[invoiceId]/PostInvoiceModal.tsx',
    'erp/invoices/[invoiceId]/VoidInvoiceModal.tsx',
    'erp/invoices/[invoiceId]/loading.tsx',
    'erp/invoices/[invoiceId]/page.tsx',
    'erp/invoices/filter-defs.ts',
    'erp/invoices/form-parts.tsx',
    'erp/invoices/page.tsx',
    'erp/invoices/use-filter-defs.ts',
    'erp/invoices/use-issue-act.ts',
    'erp/books/AuthorityRows.tsx',
    'erp/books/BookModal.tsx',
    'erp/books/IssuerRouteModal.tsx',
    'erp/books/NapActivateModal.tsx',
    'erp/books/NapCheckModal.tsx',
    'erp/books/NapRequestModal.tsx',
    'erp/books/NapRevokeModal.tsx',
    'erp/books/OpenMonthModal.tsx',
    'erp/books/OpeningLines.tsx',
    'erp/books/OpeningModal.tsx',
    'erp/books/PolicyDecisionModal.tsx',
    'erp/books/PolicyModal.tsx',
    'erp/books/PolicyStep.tsx',
    'erp/books/SetupClient.tsx',
    'erp/books/SetupSteps.tsx',
    'erp/books/StarterChartModal.tsx',
    'erp/books/StepSection.tsx',
    'erp/books/fields.tsx',
    'erp/books/filter-defs.ts',
    'erp/books/page.tsx',
    'erp/books/policy-facts.ts',
    'erp/books/use-field-refusal.ts',
    'erp/books/use-setup-reads.ts',
    'erp/suppliers/page.tsx',
    'erp/_shared/use-doc-act.ts',
    'erp/tax/ClassifyModal.tsx',
    'erp/tax/CoefficientModal.tsx',
    'erp/tax/DecisionsView.tsx',
    'erp/tax/DocumentsView.tsx',
    'erp/tax/EntryDecisionModal.tsx',
    'erp/tax/EntrySheet.tsx',
    'erp/tax/FilerModal.tsx',
    'erp/tax/GenerateModal.tsx',
    'erp/tax/LeaveOutModal.tsx',
    'erp/tax/ManualRecordModal.tsx',
    'erp/tax/ReturnsView.tsx',
    'erp/tax/RulesReviewModal.tsx',
    'erp/tax/SetupView.tsx',
    'erp/tax/TaxClient.tsx',
    'erp/tax/TaxFormModal.tsx',
    'erp/tax/TaxStatusStrip.tsx',
    'erp/tax/fields.tsx',
    'erp/tax/filter-defs.ts',
    'erp/tax/use-tax-pages.ts',
    'erp/tax/use-tax-send.ts',
    'erp/tax/packages/[packageId]/page.tsx',
    'erp/tax/packages/[packageId]/AnswerFields.tsx',
    'erp/tax/packages/[packageId]/BoxSheet.tsx',
    'erp/tax/packages/[packageId]/PackageBoxes.tsx',
    'erp/tax/packages/[packageId]/PackageBridge.tsx',
    'erp/tax/packages/[packageId]/PackageClient.tsx',
    'erp/tax/packages/[packageId]/PackageFiles.tsx',
    'erp/tax/packages/[packageId]/PackageFindings.tsx',
    'erp/tax/packages/[packageId]/PackageHistory.tsx',
    'erp/tax/packages/[packageId]/PackageStepModal.tsx',
    'erp/tax/packages/[packageId]/ProcessingDecisionModal.tsx',
    'erp/tax/packages/[packageId]/ReceiptModal.tsx',
    'erp/tax/packages/[packageId]/SignoffModal.tsx',
    'erp/tax/packages/[packageId]/WithdrawModal.tsx',
    'erp/tax/packages/[packageId]/loading.tsx',
    'erp/tax/packages/[packageId]/use-document-names.ts',
    // Inflect Business P22: employment records, attendance and team leave;
    // P23: payroll.
    'erp/hr/ContractTermsFields.tsx',
    'erp/hr/DayField.tsx',
    'erp/hr/DeadlineCell.tsx',
    'erp/hr/EmploymentFormModal.tsx',
    'erp/hr/Facts.tsx',
    'erp/hr/HrDialog.tsx',
    'erp/hr/HrRegisterClient.tsx',
    'erp/hr/StatutoryFields.tsx',
    'erp/hr/[employmentId]/ContractChangeModal.tsx',
    'erp/hr/[employmentId]/ContractsPanel.tsx',
    'erp/hr/[employmentId]/EmploymentActModals.tsx',
    'erp/hr/[employmentId]/EmploymentClient.tsx',
    'erp/hr/[employmentId]/PayPanel.tsx',
    'erp/hr/[employmentId]/PayrollDetailsModals.tsx',
    'erp/hr/[employmentId]/PayrollDetailsSection.tsx',
    'erp/hr/[employmentId]/PreparedRecordModal.tsx',
    'erp/hr/[employmentId]/RegisterPanel.tsx',
    'erp/hr/[employmentId]/StepsPanel.tsx',
    'erp/hr/[employmentId]/SubmissionStepModal.tsx',
    'erp/hr/[employmentId]/page.tsx',
    'erp/hr/_time/BalanceFigures.tsx',
    'erp/hr/_time/TimeBits.tsx',
    'erp/hr/attendance/AbsenceSheet.tsx',
    'erp/hr/attendance/AbsencesPanel.tsx',
    'erp/hr/attendance/AttendanceClient.tsx',
    'erp/hr/attendance/LeavePanel.tsx',
    'erp/hr/attendance/MedicalPanel.tsx',
    'erp/hr/attendance/MonthLinesTable.tsx',
    'erp/hr/attendance/MonthsPanel.tsx',
    'erp/hr/attendance/PlanShiftsModal.tsx',
    'erp/hr/attendance/RecordAbsenceModal.tsx',
    'erp/hr/attendance/RecordShiftModal.tsx',
    'erp/hr/attendance/ReopenMonthModal.tsx',
    'erp/hr/attendance/ShiftSheet.tsx',
    'erp/hr/attendance/ShiftsPanel.tsx',
    'erp/hr/attendance/page.tsx',
    'erp/hr/page.tsx',
    'erp/hr/payroll/AmountRows.tsx',
    'erp/hr/payroll/PayrollClient.tsx',
    'erp/hr/payroll/PayslipBody.tsx',
    'erp/hr/payroll/PreparePayRunModal.tsx',
    'erp/hr/payroll/RunsView.tsx',
    'erp/hr/payroll/[runId]/ApproveModal.tsx',
    'erp/hr/payroll/[runId]/ChangesPanel.tsx',
    'erp/hr/payroll/[runId]/ChecksPanel.tsx',
    'erp/hr/payroll/[runId]/LeftOutList.tsx',
    'erp/hr/payroll/[runId]/OverviewPanel.tsx',
    'erp/hr/payroll/[runId]/PayRunClient.tsx',
    'erp/hr/payroll/[runId]/PaymentPanel.tsx',
    'erp/hr/payroll/[runId]/PayslipSheet.tsx',
    'erp/hr/payroll/[runId]/PeoplePanel.tsx',
    'erp/hr/payroll/[runId]/RunStepModals.tsx',
    'erp/hr/payroll/[runId]/page.tsx',
    'erp/hr/payroll/own/OwnPayslipsClient.tsx',
    'erp/hr/payroll/own/page.tsx',
    'erp/hr/payroll/page.tsx',
    'erp/hr/payroll/setup/AccountsPanel.tsx',
    'erp/hr/payroll/setup/EmployerPanel.tsx',
    'erp/hr/payroll/setup/ProposeProfileModal.tsx',
    'erp/hr/payroll/setup/RulesPanel.tsx',
    // P24: the declarations, the sick notes and the salary payments, on tokens and primitives from birth.
    'erp/hr/OfficialFiles.tsx',
    'erp/hr/RegisterTermsFields.tsx',
    'erp/hr/[employmentId]/PrepareRecordModal.tsx',
    'erp/hr/[employmentId]/RegisterFilePanel.tsx',
    'erp/hr/attendance/LeaveStatements.tsx',
    'erp/hr/attendance/OvertimeModals.tsx',
    'erp/hr/attendance/OvertimePanel.tsx',
    'erp/hr/attendance/OvertimePeopleTable.tsx',
    'erp/hr/attendance/OvertimeSheet.tsx',
    'erp/hr/attendance/OvertimeYear.tsx',
    'erp/hr/benefits/ApplicationFields.tsx',
    'erp/hr/benefits/[documentId]/CertificateFilePanel.tsx',
    'erp/hr/benefits/[documentId]/ChangeModals.tsx',
    'erp/hr/benefits/[documentId]/ChangesSection.tsx',
    'erp/hr/benefits/log/PaperLogClient.tsx',
    'erp/hr/benefits/log/page.tsx',
    'erp/hr/payroll/year/SettleYearModal.tsx',
    'erp/hr/payroll/year/YearPerson.tsx',
    'erp/hr/payroll/year/YearStatements.tsx',
    'erp/hr/payroll/year/YearSteps.tsx',
    'erp/hr/payroll/year/YearView.tsx',
    'erp/hr/benefits/BenefitsClient.tsx',
    'erp/hr/benefits/DocumentFields.tsx',
    'erp/hr/benefits/DocumentModal.tsx',
    'erp/hr/benefits/[documentId]/BenefitDetailsModal.tsx',
    'erp/hr/benefits/[documentId]/CertificateCard.tsx',
    'erp/hr/benefits/[documentId]/CertificateContentSheet.tsx',
    'erp/hr/benefits/[documentId]/CertificateStepModals.tsx',
    'erp/hr/benefits/[documentId]/CertificatesSection.tsx',
    'erp/hr/benefits/[documentId]/DocumentClient.tsx',
    'erp/hr/benefits/[documentId]/DocumentFacts.tsx',
    'erp/hr/benefits/[documentId]/DocumentStepModals.tsx',
    'erp/hr/benefits/[documentId]/MissingPoints.tsx',
    'erp/hr/benefits/[documentId]/PrepareCertificateModal.tsx',
    'erp/hr/benefits/[documentId]/page.tsx',
    'erp/hr/benefits/_filing/AttemptCard.tsx',
    'erp/hr/benefits/_filing/AttemptOpenModals.tsx',
    'erp/hr/benefits/_filing/AttemptStepModal.tsx',
    'erp/hr/benefits/_filing/AttemptsPanel.tsx',
    'erp/hr/benefits/_filing/EvidenceField.tsx',
    'erp/hr/benefits/_filing/ProtocolModal.tsx',
    'erp/hr/benefits/fields.tsx',
    'erp/hr/benefits/mandates/MandateModal.tsx',
    'erp/hr/benefits/mandates/MandateSheet.tsx',
    'erp/hr/benefits/mandates/MandatesClient.tsx',
    'erp/hr/benefits/mandates/page.tsx',
    'erp/hr/benefits/page.tsx',
    'erp/hr/declarations/BookChoice.tsx',
    'erp/hr/declarations/DeclarationsClient.tsx',
    'erp/hr/declarations/EmployerModal.tsx',
    'erp/hr/declarations/PrepareDeclarationModal.tsx',
    'erp/hr/declarations/[declarationId]/AttemptCard.tsx',
    'erp/hr/declarations/[declarationId]/AttemptOwnerModal.tsx',
    'erp/hr/declarations/[declarationId]/AttemptStepModal.tsx',
    'erp/hr/declarations/[declarationId]/CodesText.tsx',
    'erp/hr/declarations/[declarationId]/ColumnsPanel.tsx',
    'erp/hr/declarations/[declarationId]/DecisionModal.tsx',
    'erp/hr/declarations/[declarationId]/DeclarationClient.tsx',
    'erp/hr/declarations/[declarationId]/FilingPanel.tsx',
    'erp/hr/declarations/[declarationId]/HandoffModal.tsx',
    'erp/hr/declarations/[declarationId]/NamePartsModal.tsx',
    'erp/hr/declarations/[declarationId]/OverviewPanel.tsx',
    'erp/hr/declarations/[declarationId]/PaymentsPanel.tsx',
    'erp/hr/declarations/[declarationId]/PrepareFilingModal.tsx',
    'erp/hr/declarations/[declarationId]/ProposePaymentsModal.tsx',
    'erp/hr/declarations/[declarationId]/ProtocolModal.tsx',
    'erp/hr/declarations/[declarationId]/ReceiptModal.tsx',
    'erp/hr/declarations/[declarationId]/RecordSheet.tsx',
    'erp/hr/declarations/[declarationId]/RecordsPanel.tsx',
    'erp/hr/declarations/[declarationId]/StepModals.tsx',
    'erp/hr/declarations/[declarationId]/page.tsx',
    'erp/hr/declarations/month/DisputePanel.tsx',
    'erp/hr/declarations/month/MonthClient.tsx',
    'erp/hr/declarations/month/MonthPeople.tsx',
    'erp/hr/declarations/month/page.tsx',
    'erp/hr/declarations/page.tsx',
    'erp/hr/payroll/PayrollNav.tsx',
    'erp/hr/payroll/[runId]/Acknowledge.tsx',
    'erp/hr/payroll/[runId]/RegisterPaymentsModal.tsx',
    'erp/hr/payroll/[runId]/SalaryPaymentsPanel.tsx',
    'erp/hr/payroll/[runId]/WithdrawModal.tsx',
    'erp/hr/team/RequestLeaveModal.tsx',
    'erp/hr/team/TeamClient.tsx',
    'erp/hr/team/page.tsx',
    'erp/assets/page.tsx',
    'erp/assets/AssetFormModal.tsx',
    'erp/assets/AssetsClient.tsx',
    'erp/assets/AssetsStrip.tsx',
    'erp/assets/BatchSheet.tsx',
    'erp/assets/ClassModal.tsx',
    'erp/assets/ClassesView.tsx',
    'erp/assets/CloseModal.tsx',
    'erp/assets/ComponentFields.tsx',
    'erp/assets/DepreciationView.tsx',
    'erp/assets/ExportLink.tsx',
    'erp/assets/MovementsView.tsx',
    'erp/assets/NewAssetModal.tsx',
    'erp/assets/PrepareBatchModal.tsx',
    'erp/assets/RegisterView.tsx',
    'erp/assets/ShareFields.tsx',
    'erp/assets/SourceFields.tsx',
    'erp/assets/StepModal.tsx',
    'erp/assets/fields.tsx',
    'erp/assets/filter-defs.ts',
    'erp/assets/use-asset-pages.ts',
    'erp/assets/use-asset-pickers.ts',
    'erp/assets/use-asset-send.ts',
    'erp/assets/[assetId]/page.tsx',
    'erp/assets/[assetId]/AssetChanges.tsx',
    'erp/assets/[assetId]/AssetClient.tsx',
    'erp/assets/[assetId]/AssetFacts.tsx',
    'erp/assets/[assetId]/AssetSchedule.tsx',
    'erp/assets/[assetId]/AssetShares.tsx',
    'erp/assets/[assetId]/ChangeModal.tsx',
    'erp/assets/[assetId]/Facts.tsx',
    'erp/assets/[assetId]/loading.tsx',
    // P27: records brought over, the trial month and the move, on tokens and primitives from birth.
    'erp/_shared/ErpStandingBanner.tsx',
    'erp/mandates/MandatesClient.tsx',
    'erp/mandates/page.tsx',
    'erp/deadlines/DeadlinesClient.tsx',
    'erp/deadlines/DutySheet.tsx',
    'erp/deadlines/NoteEventModal.tsx',
    'erp/deadlines/RecordDutyModal.tsx',
    'erp/deadlines/page.tsx',
    'erp/receivables/AgingTotals.tsx',
    'erp/receivables/InterestBreakdown.tsx',
    'erp/receivables/RaiseDisputeModal.tsx',
    'erp/receivables/RatesSheet.tsx',
    'erp/receivables/ReceivableSheet.tsx',
    'erp/receivables/ReceivablesClient.tsx',
    'erp/receivables/RecordRateModal.tsx',
    'erp/receivables/ResolveDisputeModal.tsx',
    'erp/receivables/ReviewRemindersModal.tsx',
    'erp/receivables/StatementModal.tsx',
    'erp/receivables/page.tsx',
    'erp/_parties/VatCheckModal.tsx',
    'erp/_parties/VatChecks.tsx',
    'erp/_shared/VatCheckLine.tsx',
    'erp/_shared/RateProposal.tsx',
    'erp/cutover/CutoverClient.tsx',
    'erp/cutover/LostEffectSheet.tsx',
    'erp/cutover/MoveView.tsx',
    'erp/cutover/PlanModal.tsx',
    'erp/cutover/ReadinessView.tsx',
    'erp/cutover/RecordAgainModal.tsx',
    'erp/cutover/RecordLostModal.tsx',
    'erp/cutover/RestoreView.tsx',
    'erp/cutover/UnconfirmedView.tsx',
    'erp/cutover/[cutoverId]/AnswerModal.tsx',
    'erp/cutover/[cutoverId]/CutoverAreas.tsx',
    'erp/cutover/[cutoverId]/CutoverChecklist.tsx',
    'erp/cutover/[cutoverId]/CutoverDetailClient.tsx',
    'erp/cutover/[cutoverId]/CutoverFigures.tsx',
    'erp/cutover/[cutoverId]/CutoverSignatures.tsx',
    'erp/cutover/[cutoverId]/CutoverStepModal.tsx',
    'erp/cutover/[cutoverId]/page.tsx',
    'erp/cutover/page.tsx',
    'erp/migration/CreatePackModal.tsx',
    'erp/migration/MigrationClient.tsx',
    'erp/migration/[packId]/DecisionModals.tsx',
    'erp/migration/[packId]/LoadModal.tsx',
    'erp/migration/[packId]/PackClient.tsx',
    'erp/migration/[packId]/PackOverview.tsx',
    'erp/migration/[packId]/PackReading.tsx',
    'erp/migration/[packId]/PackRows.tsx',
    'erp/migration/[packId]/SetAsideModal.tsx',
    'erp/migration/[packId]/SignModal.tsx',
    'erp/migration/[packId]/UploadModal.tsx',
    'erp/migration/[packId]/page.tsx',
    'erp/migration/page.tsx',
    'erp/parallel/CertificatesView.tsx',
    'erp/parallel/ExerciseModal.tsx',
    'erp/parallel/ExerciseSheet.tsx',
    'erp/parallel/ExercisesView.tsx',
    'erp/parallel/OpenRunModal.tsx',
    'erp/parallel/ParallelClient.tsx',
    'erp/parallel/ReferenceField.tsx',
    'erp/parallel/RehearsalCard.tsx',
    'erp/parallel/ReviewExerciseModal.tsx',
    'erp/parallel/TakeCertificateModal.tsx',
    'erp/parallel/TrialMonthsView.tsx',
    'erp/parallel/[runId]/CheckList.tsx',
    'erp/parallel/[runId]/CheckModal.tsx',
    'erp/parallel/[runId]/DifferencesTable.tsx',
    'erp/parallel/[runId]/ExplainModal.tsx',
    'erp/parallel/[runId]/FiguresSheet.tsx',
    'erp/parallel/[runId]/ParallelRunClient.tsx',
    'erp/parallel/[runId]/RunStepModals.tsx',
    'erp/parallel/[runId]/page.tsx',
    'erp/parallel/page.tsx',
    'erp/close/page.tsx',
    'erp/close/CloseClient.tsx',
    'erp/close/CloseFormModal.tsx',
    'erp/close/CloseStatusStrip.tsx',
    'erp/close/DecisionModal.tsx',
    'erp/close/MonthsView.tsx',
    'erp/close/ReopenModal.tsx',
    'erp/close/ReopeningSheet.tsx',
    'erp/close/ReopeningsView.tsx',
    'erp/close/StartCloseModal.tsx',
    'erp/close/fields.tsx',
    'erp/close/filter-defs.ts',
    'erp/close/use-close-send.ts',
    'erp/close/use-people.ts',
    'erp/close/[runId]/page.tsx',
    'erp/close/[runId]/BlockerList.tsx',
    'erp/close/[runId]/EntryLinesEditor.tsx',
    'erp/close/[runId]/EntrySheet.tsx',
    'erp/close/[runId]/ExplainedList.tsx',
    'erp/close/[runId]/FigureList.tsx',
    'erp/close/[runId]/ImportModal.tsx',
    'erp/close/[runId]/ProposeEntryModal.tsx',
    'erp/close/[runId]/RemeasurementFields.tsx',
    'erp/close/[runId]/RunBalances.tsx',
    'erp/close/[runId]/RunChecklist.tsx',
    'erp/close/[runId]/RunClient.tsx',
    'erp/close/[runId]/RunEntries.tsx',
    'erp/close/[runId]/RunSnapshots.tsx',
    'erp/close/[runId]/RunStepModal.tsx',
    'erp/close/[runId]/SnapshotSheet.tsx',
    'erp/close/[runId]/loading.tsx',
    'erp/close/[runId]/use-close-accounts.ts',
    'erp/filings/page.tsx',
    'erp/filings/CalendarView.tsx',
    'erp/filings/CitFactsFields.tsx',
    'erp/filings/DecisionsView.tsx',
    'erp/filings/FilingApproverCard.tsx',
    'erp/filings/FilingApproverModal.tsx',
    'erp/filings/FilingRulesCard.tsx',
    'erp/filings/FilingRulesModal.tsx',
    'erp/filings/FilingsClient.tsx',
    'erp/filings/FilingsNav.tsx',
    'erp/filings/FilingsStrip.tsx',
    'erp/filings/HashField.tsx',
    'erp/filings/SaftFactsFields.tsx',
    'erp/filings/ScopeAnswer.tsx',
    'erp/filings/ScopeDecisionModal.tsx',
    'erp/filings/ScopeModal.tsx',
    'erp/filings/ScopeSheet.tsx',
    'erp/filings/SetupSection.tsx',
    'erp/filings/SetupView.tsx',
    'erp/filings/SubmissionsView.tsx',
    'erp/filings/filter-defs.ts',
    'erp/filings/use-filing-send.ts',
    'erp/filings/use-filing-words.ts',
    'erp/filings/packets/BuildProgress.tsx',
    'erp/filings/packets/PacketPanel.tsx',
    'erp/filings/packets/use-packet-build.ts',
    'erp/filings/packets/[packetId]/page.tsx',
    'erp/filings/packets/[packetId]/AttemptAnswerModal.tsx',
    'erp/filings/packets/[packetId]/AttemptCard.tsx',
    'erp/filings/packets/[packetId]/AttemptEvents.tsx',
    'erp/filings/packets/[packetId]/AttemptOwnerModal.tsx',
    'erp/filings/packets/[packetId]/AttemptPrepareModal.tsx',
    'erp/filings/packets/[packetId]/AttemptStepModal.tsx',
    'erp/filings/packets/[packetId]/OwnerField.tsx',
    'erp/filings/packets/[packetId]/PacketApproveModal.tsx',
    'erp/filings/packets/[packetId]/PacketClient.tsx',
    'erp/filings/packets/[packetId]/PacketContent.tsx',
    'erp/filings/packets/[packetId]/PacketCorrectModal.tsx',
    'erp/filings/packets/[packetId]/PacketFiles.tsx',
    'erp/filings/packets/[packetId]/PacketFindings.tsx',
    'erp/filings/packets/[packetId]/PacketHistory.tsx',
    'erp/filings/packets/[packetId]/PacketStepModal.tsx',
    'erp/filings/packets/[packetId]/PacketSubmissions.tsx',
    'erp/filings/packets/[packetId]/loading.tsx',
    'erp/filings/corporate-tax/page.tsx',
    'erp/filings/corporate-tax/CompanyModal.tsx',
    'erp/filings/corporate-tax/CompanySection.tsx',
    'erp/filings/corporate-tax/ExpenseTaxes.tsx',
    'erp/year-end/ActivityFiguresModal.tsx',
    'erp/year-end/ActivityNumberModal.tsx',
    'erp/year-end/ActivitySection.tsx',
    'erp/year-end/ActivitySheet.tsx',
    'erp/year-end/InventoryModal.tsx',
    'erp/year-end/InventorySection.tsx',
    'erp/year-end/OwnerDecisionModal.tsx',
    'erp/year-end/OwnerDecisionSection.tsx',
    'erp/year-end/PublishSection.tsx',
    'erp/year-end/ReturnSection.tsx',
    'erp/year-end/StepModal.tsx',
    'erp/year-end/StepSection.tsx',
    'erp/year-end/StepsStrip.tsx',
    'erp/year-end/YearEndClient.tsx',
    'erp/year-end/YearEndDialogs.tsx',
    'erp/year-end/page.tsx',
    'erp/filings/corporate-tax/AmountsView.tsx',
    'erp/filings/corporate-tax/CitAdvances.tsx',
    'erp/filings/corporate-tax/CitFindings.tsx',
    'erp/filings/corporate-tax/CitFormModal.tsx',
    'erp/filings/corporate-tax/CitLosses.tsx',
    'erp/filings/corporate-tax/CitPacketContent.tsx',
    'erp/filings/corporate-tax/CitRows.tsx',
    'erp/filings/corporate-tax/CitStrip.tsx',
    'erp/filings/corporate-tax/ComputationView.tsx',
    'erp/filings/corporate-tax/CorporateTaxClient.tsx',
    'erp/filings/corporate-tax/EntryModal.tsx',
    'erp/filings/corporate-tax/EntrySection.tsx',
    'erp/filings/corporate-tax/EstimatePanel.tsx',
    'erp/filings/corporate-tax/FactsModal.tsx',
    'erp/filings/corporate-tax/FactsView.tsx',
    'erp/filings/corporate-tax/NextStep.tsx',
    'erp/filings/corporate-tax/RulesNote.tsx',
    'erp/filings/corporate-tax/StepAction.tsx',
    'erp/filings/corporate-tax/facts-form.ts',
    'erp/filings/corporate-tax/fields.tsx',
    'erp/filings/corporate-tax/filter-defs.ts',
    'erp/filings/corporate-tax/use-cit-dialog.ts',
    'erp/filings/corporate-tax/use-cit-people.ts',
    'erp/filings/corporate-tax/use-cit-send.ts',
    'erp/filings/corporate-tax/use-row-label.ts',
    'erp/financial-statements/page.tsx',
    'erp/financial-statements/ComparativeFigures.tsx',
    'erp/financial-statements/ComparativeModal.tsx',
    'erp/financial-statements/ComparativesView.tsx',
    'erp/financial-statements/MappingModal.tsx',
    'erp/financial-statements/MappingsView.tsx',
    'erp/financial-statements/PrepareModal.tsx',
    'erp/financial-statements/ProfileModal.tsx',
    'erp/financial-statements/ProfilesView.tsx',
    'erp/financial-statements/ProposalCard.tsx',
    'erp/financial-statements/ReadinessStrip.tsx',
    'erp/financial-statements/SetsView.tsx',
    'erp/financial-statements/StatementFormModal.tsx',
    'erp/financial-statements/StatementsClient.tsx',
    'erp/financial-statements/StepModal.tsx',
    'erp/financial-statements/fields.tsx',
    'erp/financial-statements/filter-defs.ts',
    'erp/financial-statements/use-statement-dialog.ts',
    'erp/financial-statements/use-statement-send.ts',
    'erp/financial-statements/[setId]/page.tsx',
    'erp/financial-statements/[setId]/BridgePanel.tsx',
    'erp/financial-statements/[setId]/ChecksPanel.tsx',
    'erp/financial-statements/[setId]/DifferencesPanel.tsx',
    'erp/financial-statements/[setId]/EquityTable.tsx',
    'erp/financial-statements/[setId]/FiledModal.tsx',
    'erp/financial-statements/[setId]/LineEntries.tsx',
    'erp/financial-statements/[setId]/LineSheet.tsx',
    'erp/financial-statements/[setId]/PublicationModal.tsx',
    'erp/financial-statements/[setId]/SetClient.tsx',
    'erp/financial-statements/[setId]/SetNotices.tsx',
    'erp/financial-statements/[setId]/SignatureModal.tsx',
    'erp/financial-statements/[setId]/SigningPanel.tsx',
    'erp/financial-statements/[setId]/StatementTable.tsx',
    'erp/financial-statements/[setId]/StatementsPanel.tsx',
    'erp/financial-statements/[setId]/loading.tsx',
    'erp/financial-statements/[setId]/set-ui.ts',
    'erp/filings/saft/page.tsx',
    'erp/filings/saft/AddressFields.tsx',
    'erp/filings/saft/ApplySuggestionsModal.tsx',
    'erp/filings/saft/CodeChoice.tsx',
    'erp/filings/saft/CodeModal.tsx',
    'erp/filings/saft/CodesView.tsx',
    'erp/filings/saft/CompanyGroupFields.tsx',
    'erp/filings/saft/CompanyModal.tsx',
    'erp/filings/saft/CompanyView.tsx',
    'erp/filings/saft/FileView.tsx',
    'erp/filings/saft/GapList.tsx',
    'erp/filings/saft/PartiesView.tsx',
    'erp/filings/saft/PartyModal.tsx',
    'erp/filings/saft/SaftClient.tsx',
    'erp/filings/saft/SaftFormModal.tsx',
    'erp/filings/saft/SaftPacketContent.tsx',
    'erp/filings/saft/fields.tsx',
    'erp/filings/saft/filter-defs.ts',
    'erp/filings/saft/packet-content.ts',
    'erp/filings/saft/use-code-words.ts',
    'erp/filings/saft/use-saft-dialog.ts',
    'erp/filings/saft/use-saft-pages.ts',
    'erp/filings/saft/use-saft-send.ts',
    'erp/filings/saft/use-vat-words.ts',
    // Inflect Business P21.4 — payment batches, amounts to pay, payees and limits.
    'erp/payments/BatchFormModal.tsx',
    'erp/payments/PaymentBatchesClient.tsx',
    'erp/payments/PaymentsNav.tsx',
    'erp/payments/[batchId]/ApproveBatchModal.tsx',
    'erp/payments/[batchId]/CancelBatchModal.tsx',
    'erp/payments/[batchId]/Facts.tsx',
    'erp/payments/[batchId]/HistoryPanel.tsx',
    'erp/payments/[batchId]/LineSheet.tsx',
    'erp/payments/[batchId]/LinesPanel.tsx',
    'erp/payments/[batchId]/NoticeModal.tsx',
    'erp/payments/[batchId]/PaymentBatchClient.tsx',
    'erp/payments/[batchId]/ReleaseBatchModal.tsx',
    'erp/payments/[batchId]/ReturnBatchModal.tsx',
    'erp/payments/[batchId]/SentPanel.tsx',
    'erp/payments/[batchId]/SettlementModal.tsx',
    'erp/payments/[batchId]/StepDialog.tsx',
    'erp/payments/[batchId]/SubmitBatchModal.tsx',
    'erp/payments/[batchId]/loading.tsx',
    'erp/payments/[batchId]/page.tsx',
    'erp/payments/amounts/AddAmountModal.tsx',
    'erp/payments/amounts/AmountSheet.tsx',
    'erp/payments/amounts/AmountsClient.tsx',
    'erp/payments/amounts/NapPaymentPanel.tsx',
    'erp/payments/amounts/PrepareFromReturnModal.tsx',
    'erp/payments/amounts/filter-defs.ts',
    'erp/payments/amounts/page.tsx',
    'erp/payments/filter-defs.ts',
    'erp/payments/limits/LimitSheet.tsx',
    'erp/payments/limits/LimitsClient.tsx',
    'erp/payments/limits/ProposeLimitModal.tsx',
    'erp/payments/limits/filter-defs.ts',
    'erp/payments/limits/page.tsx',
    'erp/payments/page.tsx',
    'erp/payments/payees/AddPayeeModal.tsx',
    'erp/payments/payees/PayeeSheet.tsx',
    'erp/payments/payees/PayeeStepModal.tsx',
    'erp/payments/payees/PayeesClient.tsx',
    'erp/payments/payees/SheetField.tsx',
    'erp/payments/payees/StepModal.tsx',
    'erp/payments/payees/filter-defs.ts',
    'erp/payments/payees/page.tsx',
    'erp/payments/payees/use-whole-list.ts',
    // Inflect Business P21.4 — the cash forecast, cash boxes, vouchers and counts.
    'erp/cash/CashForecastClient.tsx',
    'erp/cash/CashNav.tsx',
    'erp/cash/CurrencyForecastCard.tsx',
    'erp/cash/ForecastTables.tsx',
    'erp/cash/boxes/BoxSheet.tsx',
    'erp/cash/boxes/BoxStepModal.tsx',
    'erp/cash/boxes/CashBoxesClient.tsx',
    'erp/cash/boxes/OpenCashBoxModal.tsx',
    'erp/cash/boxes/filter-defs.ts',
    'erp/cash/boxes/page.tsx',
    'erp/cash/cash-parts.tsx',
    'erp/cash/counts/CashCountsClient.tsx',
    'erp/cash/counts/CountSheet.tsx',
    'erp/cash/counts/RecordCountModal.tsx',
    'erp/cash/counts/ReviewCountModal.tsx',
    'erp/cash/counts/filter-defs.ts',
    'erp/cash/counts/page.tsx',
    'erp/cash/page.tsx',
    'erp/cash/vouchers/CashVouchersClient.tsx',
    'erp/cash/vouchers/VoucherDecisionModal.tsx',
    'erp/cash/vouchers/VoucherModal.tsx',
    'erp/cash/vouchers/VoucherSheet.tsx',
    'erp/cash/vouchers/filter-defs.ts',
    'erp/cash/vouchers/page.tsx',
    // The value of the stock (Inflect Business P26).
    'erp/stock-value/page.tsx',
    'erp/stock-value/ApproveModal.tsx',
    'erp/stock-value/AssignWarehouseModal.tsx',
    'erp/stock-value/ChangeSheet.tsx',
    'erp/stock-value/ChangesView.tsx',
    'erp/stock-value/ClassItemsModal.tsx',
    'erp/stock-value/CostClassModal.tsx',
    'erp/stock-value/EvidenceFields.tsx',
    'erp/stock-value/LateCostModal.tsx',
    'erp/stock-value/NewChangeModal.tsx',
    'erp/stock-value/PolicyModal.tsx',
    'erp/stock-value/PolicySheet.tsx',
    'erp/stock-value/RejectModal.tsx',
    'erp/stock-value/SettlementModal.tsx',
    'erp/stock-value/SetupView.tsx',
    'erp/stock-value/StateCostModal.tsx',
    'erp/stock-value/StockValueClient.tsx',
    'erp/stock-value/StockValueNotice.tsx',
    'erp/stock-value/StockValueStrip.tsx',
    'erp/stock-value/StopClassModal.tsx',
    'erp/stock-value/ValueFormModal.tsx',
    'erp/stock-value/ValueSheet.tsx',
    'erp/stock-value/ValuesView.tsx',
    'erp/stock-value/WaitingView.tsx',
    'erp/stock-value/WriteChangeModal.tsx',
    'erp/stock-value/filter-defs.ts',
    'erp/stock-value/use-costing-run.ts',
    'erp/stock-value/use-value-lists.ts',
    'erp/stock-value/use-value-pages.ts',
    'erp/stock-value/use-value-send.ts',
    'erp/stock-reconciliation/page.tsx',
    'erp/stock-reconciliation/ApproveExportModal.tsx',
    'erp/stock-reconciliation/BilledView.tsx',
    'erp/stock-reconciliation/CheckFormModal.tsx',
    'erp/stock-reconciliation/CloseExportModal.tsx',
    'erp/stock-reconciliation/CreateExportModal.tsx',
    'erp/stock-reconciliation/ExportChanges.tsx',
    'erp/stock-reconciliation/ExportFiles.tsx',
    'erp/stock-reconciliation/ExportSheet.tsx',
    'erp/stock-reconciliation/ExportsView.tsx',
    'erp/stock-reconciliation/ItemSheet.tsx',
    'erp/stock-reconciliation/ItemsTable.tsx',
    'erp/stock-reconciliation/MonthTables.tsx',
    'erp/stock-reconciliation/MonthView.tsx',
    'erp/stock-reconciliation/StockCheckClient.tsx',
    'erp/stock-reconciliation/filter-defs.ts',
    'erp/stock-reconciliation/use-check-send.ts',
    'erp/stock-reconciliation/use-export-build.ts',
    'erp/stock-reconciliation/use-export-pages.ts',
    // Identity write journal (#2877 f52) — the surface for what a disable
    // replaced and which writes never settled. Design-system-native from
    // birth: semantic tokens only (content/surface/space), Card / Heading /
    // DataTable / StatusBadge / InlineNotice / CopyText primitives, no raw
    // colours and no legacy btn or badge classes. Listed so the two
    // assertions below actually run against it, rather than counted as debt
    // it does not carry.
    // Joiner pass report (#2881 f12) — design-system-native from birth:
    // semantic tokens only, Card / Heading / DataTable / StatusBadge /
    // InlineNotice primitives, no raw colours or legacy classes. Listed so
    // the two assertions below run against it.
    'admin/identity-joiner-passes/page.tsx',
    'admin/identity-joiner-passes/JoinerPassesClient.tsx',
    'admin/identity-write-journal/page.tsx',
    'admin/identity-write-journal/JournalClient.tsx',
    // readiness-reconcile — the audit-hub readiness overview; design-system-
    // native from birth (semantic tokens + Card/KPIStat/StatusBadge/PageHeader/
    // InfoTooltip primitives only, no raw colours or legacy btn/badge).
    'audits/readiness/ReadinessOverviewClient.tsx',
    // ASI09 review-quality report — the per-reviewer approval-behaviour surface.
    // Design-system-native from birth: semantic tokens only, PageHeader /
    // StatusBadge / InlineNotice / Heading primitives, no raw colour utilities
    // and no legacy btn/badge classes.
    // Moved from admin/agents/review-quality by AGENTIC UI 1/4 (#2428).
    // #3301 — PROMOTED ON LANDING, which is this ratchet's own stated path
    // forward for a new page: built from the design system throughout
    // (PageHeader, Card, Combobox, FormField, Input, Button, EmptyState,
    // InlineNotice) with semantic tokens only, so parking it in the
    // unmigrated tally would raise a shared ceiling to accommodate a file
    // that has nothing to migrate.
    'agents/compose/page.tsx',
    'agents/compose/ComposeClient.tsx',
    // #3677 — internal audit's review of the auditor's sampled workpapers.
    // PROMOTED ON LANDING, as #3301 did above: built from the design system
    // throughout (EntityListPage, Sheet, FormField, RadioGroup, Combobox,
    // StatusBadge, InlineNotice, EmptyState) with semantic tokens only, so it
    // has nothing to migrate and does not raise the shared ceiling.
    // #6044 — the External auditors pane. PROMOTED ON LANDING: EntityListPage,
    // Modal, Sheet, ConfirmDialog, FormField, Checkbox, RadioGroup, Combobox,
    // DatePicker, NumberStepper, StatusBadge, InlineNotice, Card and semantic
    // tokens only, so it has nothing to migrate and does not raise the ceiling.
    'admin/external-auditors/page.tsx',
    'admin/external-auditors/ExternalAuditorsClient.tsx',
    'audits/workpaper-reviews/page.tsx',
    'audits/workpaper-reviews/WorkpaperReviewsClient.tsx',
    // #6034 — the auditor agent's workpapers, list and one. PROMOTED ON
    // LANDING, as the review queue above was: EntityListPage /
    // EntityDetailLayout / MetaStrip / StatusBadge / InlineNotice /
    // EmptyState and the shared WorkpaperRecord, semantic tokens only.
    'audits/workpapers/page.tsx',
    'audits/workpapers/WorkpapersClient.tsx',
    'audits/workpapers/[workpaperId]/page.tsx',
    'audits/workpapers/[workpaperId]/WorkpaperDetailClient.tsx',
    'audits/workpapers/[workpaperId]/loading.tsx',
    // #6287 — external NIS2 assessments, list and one. PROMOTED ON LANDING, as
    // the workpaper pages were: EntityListPage / EntityDetailLayout / MetaStrip
    // / StatusBadge / InlineNotice / EmptyState / FileDropzone / DataTable and
    // the shared Modal and FormField, semantic tokens only.
    'audits/nis2-gap/external/page.tsx',
    'audits/nis2-gap/external/ExternalAssessmentsClient.tsx',
    'audits/nis2-gap/external/[assessmentId]/page.tsx',
    'audits/nis2-gap/external/[assessmentId]/ExternalAssessmentDetailClient.tsx',
    'audits/nis2-gap/external/[assessmentId]/ExternalEvaluationPanel.tsx',
    'audits/nis2-gap/external/[assessmentId]/loading.tsx',
    // #6039 — evidence requests, list and one. PROMOTED ON LANDING, as the
    // workpaper pages were: EntityListPage / EntityDetailLayout / MetaStrip /
    // StatusBadge / InlineNotice / EmptyState, the shared Modal, FormField and
    // pickers, semantic tokens only.
    'audits/requests/page.tsx',
    'audits/requests/RequestsClient.tsx',
    'audits/requests/[requestId]/page.tsx',
    'audits/requests/[requestId]/RequestDetailClient.tsx',
    'audits/requests/[requestId]/loading.tsx',
    'audits/requests/import/page.tsx',
    'audits/requests/import/ImportRequestsClient.tsx',
    // Infleqt Audit 4Uc — the request form's page, for creating and editing.
    'audits/requests/new/page.tsx',
    'audits/requests/[requestId]/edit/page.tsx',
    // Infleqt Audit 6b — client data: the list, the import and one of them.
    // PROMOTED ON LANDING: shared shells, pickers and DataTable, semantic
    // tokens only.
    'audits/inventory/page.tsx',
    'audits/inventory/InventoryClient.tsx',
    // Infleqt Audit 7b — the test counts. PROMOTED ON LANDING.
    'audits/inventory/counts/page.tsx',
    'audits/inventory/counts/CountsClient.tsx',
    'audits/inventory/counts/new/page.tsx',
    'audits/inventory/counts/new/NewCountClient.tsx',
    'audits/inventory/counts/[countId]/page.tsx',
    'audits/inventory/counts/[countId]/CountDetailClient.tsx',
    'audits/inventory/counts/[countId]/LinesPanel.tsx',
    'audits/inventory/counts/[countId]/PlacesPanel.tsx',
    'audits/inventory/counts/[countId]/DrawPanel.tsx',
    'audits/inventory/counts/[countId]/SetAsideModal.tsx',
    'audits/inventory/counts/[countId]/enter/page.tsx',
    'audits/inventory/counts/[countId]/enter/CountEnterClient.tsx',
    'audits/inventory/counts/[countId]/enter/LineCard.tsx',
    'audits/inventory/counts/[countId]/enter/EntryForm.tsx',
    'audits/inventory/counts/[countId]/enter/KeptNumber.tsx',
    'audits/inventory/counts/[countId]/enter/FoundHere.tsx',
    'audits/inventory/counts/[countId]/results/Attachments.tsx',
    'audits/inventory/counts/[countId]/results/ConclusionSection.tsx',
    'audits/inventory/counts/[countId]/results/DecisionForm.tsx',
    'audits/inventory/counts/[countId]/results/ExportCount.tsx',
    'audits/inventory/counts/[countId]/results/LineSheet.tsx',
    'audits/inventory/counts/[countId]/results/ResultLines.tsx',
    'audits/inventory/counts/[countId]/results/ResultsPanel.tsx',
    'audits/inventory/counts/[countId]/results/SampleSays.tsx',
    // Infleqt Audit 7c — the valuation: the list, the form and one of them.
    // PROMOTED ON LANDING, for the same reasons.
    'audits/inventory/valuation/page.tsx',
    'audits/inventory/valuation/ValuationsClient.tsx',
    'audits/inventory/valuation/new/page.tsx',
    'audits/inventory/valuation/new/NewValuationClient.tsx',
    'audits/inventory/valuation/new/Choices.tsx',
    'audits/inventory/valuation/[runId]/page.tsx',
    'audits/inventory/valuation/[runId]/ValuationClient.tsx',
    'audits/inventory/valuation/[runId]/Found.tsx',
    'audits/inventory/valuation/[runId]/HowMade.tsx',
    'audits/inventory/valuation/[runId]/ResultRows.tsx',
    'audits/inventory/valuation/[runId]/ItemSheet.tsx',
    'audits/inventory/valuation/[runId]/Working.tsx',
    'audits/inventory/valuation/[runId]/DecisionForm.tsx',
    'audits/inventory/valuation/[runId]/ConclusionSection.tsx',
    'audits/inventory/valuation/[runId]/OtherValuations.tsx',
    'audits/inventory/valuation/[runId]/SetAsideModal.tsx',
    'audits/inventory/valuation/[runId]/ExportValuation.tsx',
    // Infleqt Audit 7d — the ageing: the list, the form and one of them.
    // PROMOTED ON LANDING, for the same reasons.
    'audits/inventory/ageing/page.tsx',
    'audits/inventory/ageing/AgeingsClient.tsx',
    'audits/inventory/ageing/new/page.tsx',
    'audits/inventory/ageing/new/NewAgeingClient.tsx',
    'audits/inventory/ageing/[runId]/page.tsx',
    'audits/inventory/ageing/[runId]/AgeingClient.tsx',
    'audits/inventory/ageing/[runId]/AgeingRows.tsx',
    'audits/inventory/ageing/[runId]/AgeingItem.tsx',
    'audits/inventory/ageing/[runId]/AgeingConclusion.tsx',
    'audits/inventory/ageing/[runId]/AgeingAside.tsx',
    // Infleqt Audit 7e — counts brought to another day: the list, the form and one of them.
    // PROMOTED ON LANDING, for the same reasons.
    'audits/inventory/comparison/page.tsx',
    'audits/inventory/comparison/ComparisonsClient.tsx',
    'audits/inventory/comparison/new/page.tsx',
    'audits/inventory/comparison/new/NewComparisonClient.tsx',
    'audits/inventory/comparison/[runId]/page.tsx',
    'audits/inventory/comparison/[runId]/ComparisonClient.tsx',
    'audits/inventory/comparison/[runId]/ComparisonRows.tsx',
    'audits/inventory/comparison/[runId]/ComparisonLine.tsx',
    'audits/inventory/comparison/[runId]/ComparisonConclusion.tsx',
    // Infleqt Audit 8a — margin per product and period: the list, the form and one of them.
    // PROMOTED ON LANDING, for the same reasons.
    'audits/profitability/page.tsx',
    'audits/profitability/MarginsClient.tsx',
    'audits/profitability/new/page.tsx',
    'audits/profitability/new/NewMarginClient.tsx',
    'audits/profitability/[runId]/page.tsx',
    'audits/profitability/[runId]/MarginClient.tsx',
    'audits/inventory/comparison/[runId]/ComparisonAside.tsx',
    'audits/inventory/comparison/[runId]/ComparisonSays.tsx',
    'audits/inventory/cut-off/page.tsx',
    'audits/inventory/cut-off/CutoffTestsClient.tsx',
    'audits/inventory/cut-off/new/page.tsx',
    'audits/inventory/cut-off/new/NewCutoffClient.tsx',
    'audits/inventory/cut-off/[testId]/page.tsx',
    'audits/inventory/cut-off/[testId]/CutoffClient.tsx',
    'audits/inventory/cut-off/[testId]/CutoffDocumentSheet.tsx',
    'audits/inventory/cut-off/[testId]/CutoffConclusion.tsx',
    'audits/inventory/cut-off/[testId]/CutoffAside.tsx',
    'audits/datasets/page.tsx',
    'audits/datasets/DatasetsClient.tsx',
    'audits/datasets/new/page.tsx',
    'audits/datasets/new/ChooseFileClient.tsx',
    'audits/datasets/new/ImportDataClient.tsx',
    'audits/datasets/new/FileSection.tsx',
    'audits/datasets/new/WhatSection.tsx',
    'audits/datasets/new/ColumnsSection.tsx',
    'audits/datasets/new/ReadingSection.tsx',
    'audits/datasets/new/SampleSection.tsx',
    'audits/datasets/[datasetId]/page.tsx',
    'audits/datasets/[datasetId]/DatasetDetailClient.tsx',
    'agents/review-quality/page.tsx',
    // Asset CSV import wizard; design-system-native from birth
    // (semantic tokens + Card/Button/DataTable/StatusBadge only).
    'assets/import/page.tsx',
    // EI-1 — Entra provider wizard; design-system-native from birth
    // (Input / FormField / ToggleGroup / Card + semantic tokens only).
    'admin/entra/page.tsx',
    // JML write ladder — the OWNER-only control deciding whether the product may
    // write to a customer's directory. Design-system-native from birth (semantic
    // content-*/bg-*/border-* only; Card + StatusBadge + InlineNotice +
    // ConfirmDialog + PageBreadcrumbs primitives, no legacy btn/badge). Promoted
    // on arrival rather than parked in the unmigrated tally, which is what the
    // ceiling comment asks for and keeps these two files under the raw-colour
    // assertion below instead of merely counted.
    'admin/identity-write-policy/page.tsx',
    // Step 4b legacy reconciliation queue; design-system-native from birth
    // (ListPageShell + DataTable + StatusBadge + InlineNotice + Sheet +
    // PageBreadcrumbs + BackAffordance primitives, semantic content-* tokens
    // only, no raw colours and no legacy btn/badge). Promoted on landing rather
    // than parked in the unmigrated tally, which is what the ceiling comment
    // asks for.
    'admin/integrations/[connectionId]/reconciliation/page.tsx',
    // #5695 split the queue into a server gate (page.tsx) and this client
    // component, which carries everything the comment above describes.
    'admin/integrations/[connectionId]/reconciliation/ReconciliationQueueClient.tsx',
    'admin/identity-write-policy/WriteLadderClient.tsx',
    // SP-5 — SharePoint sync-health dashboard; semantic tokens + KPIStat only.
    'admin/integrations/sharepoint-health/page.tsx',
    // RQ-2 — risk appetite config; semantic tokens + Card/Input/Textarea only.
    'admin/risk-appetite/page.tsx',
    // RQ-4 — risk scenarios; semantic tokens + Card/Input/Button/StatusBadge only.
    'risks/scenarios/page.tsx',
    // RQ-5 — risk hierarchy; semantic tokens + Card/Button/Input/ProgressBar only.
    'risks/hierarchy/page.tsx',
    // RQ-6 — KRI dashboard; semantic tokens + Card/Button/Input/StatusBadge only.
    'risks/kri/page.tsx',
    // RQ-8 — correlation matrix; semantic tokens + Card/Button/Input + heat bands.
    'risks/correlations/page.tsx',
    // RQ-10 — reports; semantic tokens + Card/Button/StatusBadge only.
    'risks/reports/page.tsx',
    // EU AI Act — AI-System Registry; semantic tokens + EntityListPage /
    // PageHeader / Card / Button / StatusBadge only (no raw colours / .btn / .badge).
    'admin/devices/page.tsx',
    'admin/devices/DevicesClient.tsx',
    'admin/training/page.tsx',
    'admin/training/TrainingClient.tsx',
    'admin/personnel/page.tsx',
    'admin/personnel/PersonnelClient.tsx',
    'risks/ai-systems/page.tsx',
    'risks/ai-systems/AiSystemsClient.tsx',
    'risks/ai-systems/[systemId]/page.tsx',
    'risks/ai-systems/[systemId]/AiSystemDetailClient.tsx',
    // DORA Art. 28(3) — Register of Information; the AI-System Registry's
    // sibling shelf and built the same way (semantic tokens +
    // EntityListPage / StatusBadge / EmptyState / InfoTooltip only, no raw
    // colours or legacy btn/badge). Promoted on arrival rather than added
    // to the unmigrated tally — the ratchet's stated path forward.
    'risks/information-registry/page.tsx',
    'risks/information-registry/InformationRegistryClient.tsx',
    'dashboard/page.tsx',
    // Epic 69 split the dashboard into a thin server shell + a
    // `'use client'` component owning the card composition. Both
    // sides of the split clean on the design-system checks.
    'dashboard/DashboardClient.tsx',
    'vendors/VendorsClient.tsx',
    'risks/[riskId]/page.tsx',
    'admin/members/page.tsx',
    // MCP admin hub — token-clean from the start (semantic tokens +
    // PageHeader/Link/glyph icons only; no raw color utilities, no
    // legacy btn/badge CSS). Promoted on landing rather than parked in
    // the unmigrated tally.
    'admin/mcp/page.tsx',
    // Agent-action receipts view — token-clean from the start (semantic
    // tokens + PageHeader/StatusBadge/glyph icons only; no raw color
    // utilities, no legacy btn/badge CSS). Promoted on landing.
    // Moved from admin/mcp/agent-receipts by AGENTIC UI 1/4 (#2437).
    'agents/receipts/page.tsx',
    // Second migration pass — Epic 51 finishing guide. A page is only
    // added here once it is clean on ALL three checks: raw color
    // utilities, legacy `.btn btn-*`, and legacy `.badge badge-*`.
    // Pages that have had their raw colors migrated but still use
    // legacy button/badge CSS are tracked by the raw-color ratchet
    // instead (`tests/guardrails/raw-color-ratchet.test.ts`) — they
    // get promoted here when the component migration also lands.
    'clauses/loading.tsx',
    // NIS2 self-assessment surfaces — token-clean from the start
    // (semantic tokens + KPIStat/StatusBadge/DataTable/Button/Accordion/
    // RadioGroup only; no raw color utilities, no legacy btn/badge CSS).
    // Promoted on landing rather than parked in the unmigrated tally.
    'frameworks/[frameworkKey]/readiness/page.tsx',
    'frameworks/[frameworkKey]/readiness/Nis2ReadinessClient.tsx',
    'frameworks/[frameworkKey]/self-assessment/page.tsx',
    'frameworks/[frameworkKey]/self-assessment/Nis2SelfAssessmentResume.tsx',
    // NIS2 Article 23 incident-response surfaces — token-clean from the
    // start (semantic tokens + EntityListPage/EntityDetailLayout/
    // StatusBadge/KpiFilterCard/Modal/FormField only; no raw color
    // utilities, no legacy btn/badge CSS). Promoted on landing rather
    // than parked in the unmigrated tally.
    'incidents/page.tsx',
    'incidents/IncidentsClient.tsx',
    'incidents/[incidentId]/page.tsx',
    // Quarantine triage — what the agentic output guard refused, and the
    // content it was asked to write. Token-clean from the start (semantic
    // content-*/bg-*/border-* only; EntityListPage + DataTable + EmptyState +
    // InlineNotice + Sheet + CopyText + Heading primitives, glyph icons, no
    // legacy btn/badge/glass-card). Promoted on landing rather than parked in
    // the unmigrated tally.
    // Moved from admin/mcp/quarantine by AGENTIC UI 1/4 (#2437).
    'agents/quarantine/page.tsx',
    'agents/quarantine/QuarantineClient.tsx',
    // Agent detail — the first UI for the policy card, tool pins, ASI coverage
    // and the circuit breaker. Token-clean from the start (semantic
    // content-*/bg-*/border-* only; EntityDetailLayout + MetaStrip +
    // StatusBadge + skeleton primitives, no raw color utilities, no legacy
    // btn/badge/glass-card). Promoted on landing rather than parked in the
    // unmigrated tally.
    // Moved from admin/agents/[agentId] by AGENTIC UI 1/4 (#2422).
    'agents/[agentId]/page.tsx',
    'agents/[agentId]/AgentDetailClient.tsx',
    'agents/[agentId]/loading.tsx',
    // One person's own page for the assistant: semantic tokens and shared
    // primitives only, listed on landing.
    'my-assistant/page.tsx',
    'my-assistant/MyAssistantClient.tsx',
    'my-assistant/ChatsSection.tsx',
    'my-assistant/InstructionsSection.tsx',
    'my-assistant/MemorySection.tsx',
    'my-assistant/AddMemoriesDialog.tsx',
    'my-assistant/EditMemoryDialog.tsx',
    'my-assistant/OwnSwitch.tsx',
    // AGENTIC UI 1/4 — the register itself, moved out of /admin and reshaped
    // into a standard list page (#2421). Token-clean: semantic
    // content-*/bg-*/border-* only; EntityListPage + DataTable + KpiFilterCard
    // + InlineNotice + StatusBadge + EmptyState + ViewsMenu primitives, glyph
    // icons, no legacy btn/badge/glass-card.
    //
    // It was in the UNMIGRATED tally at `admin/agents/*` (the +2 at 137) and is
    // promoted here rather than re-listed there, which is the direction of
    // travel the ceiling comment asks for. The two files therefore LEAVE the
    // tally, and the seven redirect shims below take their place — so the
    // ceiling does not move in either direction.
    'agents/page.tsx',
    'agents/AgentsClient.tsx',
    // #3807 — the owner-orphan pass page. Token-clean from the start (semantic
    // content-*/bg-*/border-* only; Card + StatusBadge + InlineNotice +
    // ConfirmDialog + PageBreadcrumbs + the shared LadderRungCard, no legacy
    // btn/badge/glass-card). Promoted on landing rather than parked in the
    // unmigrated tally.
    'agents/owner-orphan-pass/page.tsx',
    'agents/owner-orphan-pass/OwnerOrphanPassClient.tsx',
    // #3807 — the audit pilot set-up page. Token-clean from the start (Card +
    // StatusBadge + InlineNotice + ConfirmDialog + PageBreadcrumbs, semantic
    // tokens only).
    'agents/audit-pilot/page.tsx',
    'agents/audit-pilot/AuditPilotClient.tsx',
    // The five surfaces' shared ViewsMenu. Not a page.tsx / *Client.tsx, so it
    // was never in the tally; listed so the anti-drift checks read it.
    'agents/AgentsViewsMenu.tsx',
    // Proposals + runs, moved from the two flat /agent-* routes (#2437). Both
    // were already in the tally at their old paths; the move is lateral.
    'agents/proposals/page.tsx',
    'agents/proposals/AgentProposalsClient.tsx',
    'agents/runs/page.tsx',
    'agents/runs/AgentRunsClient.tsx',
    // #3124 — saved parameters for an external tool, and the four-eyes approval
    // a change to one needs. PROMOTED ON LANDING rather than parked in the
    // unmigrated tally, which is the ratchet's own stated path forward and the
    // honest answer here: the two files are design-system-native from birth
    // (semantic content-*/bg-*/border-* tokens only; PageHeader + Card +
    // Combobox + FormField + Input + Textarea + Button + StatusBadge +
    // InlineNotice + EmptyState primitives, no raw palette greys, no legacy
    // btn/badge/glass-card), so the three assertions above hold by construction.
    // Listing them also keeps the shared unmigrated ceiling where it is, which
    // matters while several branches are open against it.
    'agents/parameter-sets/page.tsx',
    'agents/parameter-sets/ParameterSetsClient.tsx',
    // #3679 — A2A peers and one peer. PROMOTED ON LANDING for the reason the
    // parameter-sets entry gives: design-system-native from birth (semantic
    // tokens only; EntityListPage + EntityDetailLayout + Card + DataTable +
    // StatusBadge + MetaStrip + Modal + ConfirmDialog + CopyText + FormField +
    // Combobox + NumberStepper + InlineNotice primitives, no raw palette greys,
    // no legacy btn/badge/glass-card).
    'agents/peers/page.tsx',
    'agents/peers/PeersClient.tsx',
    'agents/peers/[peerId]/page.tsx',
    'agents/peers/[peerId]/PeerDetailClient.tsx',
    // Agent memory, Step 9 — the Memory page. Promoted on landing for the same
    // reason: semantic tokens only; EntityListPage + DataTable + StatusBadge +
    // Sheet + ShadedRow + Modal + FormField + InlineNotice primitives, no raw
    // palette greys, no legacy btn/badge/glass-card.
    'agents/memory/page.tsx',
    'agents/memory/MemoryClient.tsx',
    // ── The seven redirect shims (#2427/#2428/#2437) ───────────────────────
    //
    // Listed as MIGRATED rather than counted as unmigrated, and that is not a
    // dodge: each is a `redirect()` one-liner with no JSX, no className and no
    // UI at all, so it satisfies all three anti-drift checks by construction
    // rather than by judgement. Counting them would mean raising the
    // unmigrated ceiling by seven to accommodate files that cannot drift.
    'admin/agents/page.tsx',
    'admin/agents/[agentId]/page.tsx',
    'admin/agents/review-quality/page.tsx',
    'admin/mcp/agent-receipts/page.tsx',
    'admin/mcp/quarantine/page.tsx',
    'agent-proposals/page.tsx',
    'agent-runs/page.tsx',
];

const RAW_COLOR_RE = /\b(?:text|bg|border)-(?:slate|gray|neutral|zinc)-\d{2,3}\b/g;

const LEGACY_BTN_RE = /className="btn btn-/g;
const LEGACY_BADGE_RE = /className="badge badge-|className=\{`badge \$/g;

/**
 * Comments are MASKED at the read seam (#2246) so every check below reads
 * CODE. `codeOf` preserves offsets and newlines, so the per-line violation
 * report keeps its line numbers; it supersedes (and is stricter than) the
 * hand-rolled `startsWith('//')` line skip in the raw-colour scan, which
 * never saw a trailing or block comment.
 */
function readFile(...segments: string[]): string {
    return codeOf(fs.readFileSync(path.join(TENANT_ROUTES_DIR, ...segments), 'utf-8'));
}

describe('Migrated page anti-drift', () => {
    it.each(MIGRATED_PAGES)('%s uses no raw Tailwind color utilities', (rel) => {
        const src = readFile(rel);
        const lines = src.split('\n');
        const violations: string[] = [];

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (line.trim().startsWith('//') || line.trim().startsWith('*') || line.trim().startsWith('import')) continue;
            // Data-viz segment colors (progress bars, charts) are intentional literal values
            if (/color:\s*['"]bg-/.test(line)) continue;

            for (const m of line.matchAll(RAW_COLOR_RE)) {
                violations.push(`  Line ${i + 1}: "${m[0]}" — use semantic token instead`);
            }
        }

        expect(violations).toEqual([]);
    });

    it.each(MIGRATED_PAGES)('%s uses no legacy .btn CSS classes', (rel) => {
        const src = readFile(rel);
        expect(src).not.toMatch(LEGACY_BTN_RE);
    });

    it.each(MIGRATED_PAGES)('%s uses no legacy .badge CSS classes', (rel) => {
        const src = readFile(rel);
        expect(src).not.toMatch(LEGACY_BADGE_RE);
    });
});

describe('Duplicate implementation detector', () => {
    function findComponentFiles(dir: string, acc: string[] = []): string[] {
        if (!fs.existsSync(dir)) return acc;
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) findComponentFiles(full, acc);
            else if (entry.name.endsWith('.tsx')) acc.push(full);
        }
        return acc;
    }

    const componentFiles = findComponentFiles(COMPONENTS_DIR);

    it('only one Button component exists (packages/ui/src/components/ui/button.tsx)', () => {
        const buttonFiles = componentFiles.filter(f => {
            const base = path.basename(f).toLowerCase();
            return (base === 'button.tsx' || base === 'btn.tsx' || base === 'appbutton.tsx')
                && !f.includes('node_modules');
        });
        const rel = buttonFiles.map(f => path.relative(COMPONENTS_DIR, f).replace(/\\/g, '/'));
        expect(rel).toEqual(['ui/button.tsx']);
    });

    it('only one StatusBadge component exists (src/components/ui/status-badge.tsx)', () => {
        const badgeFiles = componentFiles.filter(f => {
            const base = path.basename(f).toLowerCase();
            return (base === 'status-badge.tsx' || base === 'statusbadge.tsx')
                && !f.includes('node_modules');
        });
        const rel = badgeFiles.map(f => path.relative(COMPONENTS_DIR, f).replace(/\\/g, '/'));
        expect(rel).toEqual(['ui/status-badge.tsx']);
    });

    it('only one EmptyState component exists (packages/ui/src/components/ui/empty-state.tsx)', () => {
        const emptyFiles = componentFiles.filter(f => {
            const base = path.basename(f).toLowerCase();
            return (base === 'empty-state.tsx' || base === 'emptystate.tsx')
                && !f.includes('node_modules');
        });
        const rel = emptyFiles.map(f => path.relative(COMPONENTS_DIR, f).replace(/\\/g, '/'));
        expect(rel).toEqual(['ui/empty-state.tsx']);
    });

    it('no parallel CVA button definitions outside ui/button.tsx', () => {
        const violations: string[] = [];
        for (const f of componentFiles) {
            if (f.endsWith('button.tsx') && f.includes(path.join('ui', 'button.tsx'))) continue;
            const content = codeOf(fs.readFileSync(f, 'utf-8'));
            if (/\bcva\b.*variant/.test(content) && /button/i.test(path.basename(f))) {
                violations.push(path.relative(COMPONENTS_DIR, f).replace(/\\/g, '/'));
            }
        }
        expect(violations).toEqual([]);
    });
});

describe('New page token discipline', () => {
    function findPageFiles(dir: string, acc: string[] = []): string[] {
        if (!fs.existsSync(dir)) return acc;
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) findPageFiles(full, acc);
            else if (entry.name === 'page.tsx' || entry.name.endsWith('Client.tsx') || entry.name.endsWith('Browser.tsx')) {
                acc.push(full);
            }
        }
        return acc;
    }

    const allPages = findPageFiles(TENANT_ROUTES_DIR);
    const migratedSet = new Set(MIGRATED_PAGES);

    const unmigrated = allPages.filter(f => {
        const rel = path.relative(TENANT_ROUTES_DIR, f).replace(/\\/g, '/');
        return !migratedSet.has(rel);
    });

    it('tracks unmigrated page count (should decrease over time)', () => {
        // Cap history:
        //   - 85: pre-Epic-49 baseline.
        //   - 87 (+2): Epic 49 added /calendar/page.tsx +
        //     /calendar/CalendarClient.tsx. The original reason recorded here
        //     was "both leaning on legacy `btn btn-*` + `glass-card` classes
        //     for header chrome" — that is NO LONGER TRUE (verified 2026-08-12:
        //     zero occurrences in either file). They still count because this
        //     check is an ALLOWLIST — `allPages` minus `MIGRATED_PAGES` — so a
        //     page counts until someone asserts it meets the full migration
        //     bar, not merely that it dropped two class names. Reclaiming the
        //     2 means adding them to MIGRATED_PAGES, which is a judgement
        //     about the whole page and belongs to whoever makes it.
        //   - 88 (+1): Epic 66 added the frameworks client island
        //     `frameworks/FrameworksClient.tsx` for the table/cards
        //     view toggle. Uses one `glass-card` class for the empty
        //     state — bounded follow-up to migrate alongside the
        //     other Epic 66 polish surfaces.
        //   - 92 (+4): Epic G-3 added the vendor-questionnaire
        //     builder admin surface — admin/vendor-templates/page.tsx,
        //     VendorTemplatesIndexClient.tsx, [templateId]/page.tsx,
        //     and [templateId]/VendorTemplateBuilderClient.tsx. Uses
        //     `glass-card` + a small set of legacy `btn` / `badge`
        //     classes that match the rest of the admin surface.
        //     Bounded follow-up to migrate alongside the other admin
        //     pages.
        //   - 94 (+2): Epic G-3 prompt 7 added the reviewer page —
        //     admin/vendor-assessment-reviews/[assessmentId]/page.tsx
        //     + VendorAssessmentReviewClient.tsx. Same `glass-card`
        //     + legacy `btn` / `badge` shape as the rest of the
        //     admin surface; bounded follow-up.
        //   - 98 (+4): Epic G-4 added the access-reviews surface —
        //     access-reviews/page.tsx + AccessReviewsClient.tsx +
        //     access-reviews/[reviewId]/page.tsx +
        //     AccessReviewDetailClient.tsx. The pages already use
        //     token classes (text-content-*, bg-bg-*, ProgressBar,
        //     StatusBadge) so they don't actually trip the
        //     raw-color/btn/badge checks — they're listed in the
        //     unmigrated tally only because they aren't yet in
        //     `MIGRATED_PAGES` (promotion is a separate landing).
        //     Bounded follow-up promotes them.
        //   - 99 (+1): R13-PR10 — audit log split out of the admin
        //     landing into its own page (admin/audit-log/page.tsx +
        //     AuditLogClient.tsx). The new page uses
        //     PageHeader / ListPageShell / DataTable directly so it
        //     doesn't trip the raw-color/btn/badge checks; it's in
        //     the unmigrated tally only because the surface is new
        //     and not yet listed in MIGRATED_PAGES. Bounded follow-up
        //     promotes it.
        //   - 101 (+2): R25 — Processes canvas (processes/page.tsx +
        //     ProcessesClient.tsx). The pages use WorkspaceShell +
        //     ProcessCanvas; token-only classes throughout. Listed
        //     in the unmigrated tally only because the surface is
        //     new and not yet promoted to MIGRATED_PAGES. The
        //     promotion is a separate landing per the documented
        //     convention.
        //   - 103 (+2): Modal-form follow-up — assets/new/page.tsx +
        //     audits/new/page.tsx redirect shims for the create-flow
        //     modal migrations. Each is a one-liner
        //     `redirect(`/t/${tenantSlug}/<entity>?create=1`)` —
        //     no UI classes at all, but Next requires a page.tsx at
        //     the segment. Listed in the unmigrated tally only
        //     because the surfaces are new and not yet promoted to
        //     MIGRATED_PAGES; promotion is a separate landing.
        //   - 104 (+1): VR-10 — processes/governance/page.tsx, the
        //     cross-map governance graph. Token-clean (no raw colour
        //     utilities — uses content-*/border-*/bg-* tokens + health
        //     ring tokens); in the unmigrated tally only because the
        //     surface is new and not yet promoted to MIGRATED_PAGES.
        //   - 105 (+1): RQ3-6 — risks/loss-events/page.tsx, the
        //     loss-event register (predicted-vs-actual). Token-clean
        //     (content-*/bg-*/border-* semantic tokens only; bars via
        //     <ProgressBar>, date via <DatePicker>); in the unmigrated
        //     tally only because the surface is new and not yet
        //     promoted to MIGRATED_PAGES.
        //   - 106 (+1): RQ3-10 — risks/board/page.tsx, the new
        //     board-altitude view. Token-clean (semantic tokens only,
        //     reuses <Card>/<KPIStat>/<StatusBadge>/<DashboardLayout>);
        //     in the unmigrated tally only because the surface is new
        //     and not yet promoted to MIGRATED_PAGES.
        //   - 108 (+2): #1309 NVD CVE feature — vulnerabilities/page.tsx
        //     + vulnerabilities/VulnerabilitiesClient.tsx. New surfaces
        //     (built on EntityListPage + FilterToolbar + DataTable) in
        //     the unmigrated tally only because they aren't yet promoted
        //     to MIGRATED_PAGES; a #1309 follow-up.
        //   - 110 (+2): Trust Center compose — admin/trust-center/page.tsx
        //     + admin/trust-center/TrustCenterAdminClient.tsx. New admin
        //     surfaces (semantic tokens only; PageBreadcrumbs +
        //     BackAffordance + ConfirmDialog primitives) in the unmigrated
        //     tally only because they aren't yet promoted to
        //     MIGRATED_PAGES; a trust-center follow-up.
        //   - 112 (+2): security-testing — security-testing/page.tsx +
        //     security-testing/SecurityTestingClient.tsx. New SARIF
        //     scanner-findings surfaces (built on EntityListPage +
        //     FilterToolbar + DataTable, semantic tokens only; sibling of
        //     the vulnerabilities page) in the unmigrated tally only
        //     because they aren't yet promoted to MIGRATED_PAGES.
        //   - 116 (+4): business-continuity (BIA) — business-continuity/
        //     page.tsx + BusinessContinuityClient.tsx + [id]/page.tsx +
        //     [id]/BiaDetailClient.tsx. New continuity surfaces (built on
        //     EntityListPage + EntityDetailLayout + FilterToolbar + DataTable,
        //     semantic tokens only; sibling of the vulnerabilities page) in
        //     the unmigrated tally only because they aren't yet promoted to
        //     MIGRATED_PAGES.
        //   - 118 (+2): Epic MCP Phase 3 — agent-proposals/page.tsx +
        //     agent-proposals/AgentProposalsClient.tsx. The MCP
        //     propose-not-commit review queue (semantic tokens only;
        //     PageHeader + cardVariants + StatusBadge + formatDateTime
        //     primitives) in the unmigrated tally only because it isn't
        //     yet promoted to MIGRATED_PAGES.
        //   - 120 (+2): Epic Agentic 1A — agent-runs/page.tsx +
        //     agent-runs/AgentRunsClient.tsx. The agentic workflow-run
        //     observability queue (semantic tokens only; PageHeader +
        //     cardVariants + StatusBadge + formatDateTime primitives) in
        //     the unmigrated tally only because it isn't yet promoted to
        //     MIGRATED_PAGES.
        //   - 122 (+2): Epic Regwatch 2A — framework-updates/page.tsx +
        //     framework-updates/FrameworkUpdatesClient.tsx. The
        //     framework-version delta-gap review queue (semantic tokens
        //     only; PageHeader + cardVariants + StatusBadge + formatDateTime
        //     primitives) in the unmigrated tally only because it isn't yet
        //     promoted to MIGRATED_PAGES.
        //   - 124 (+2): NIS2 gap-lifecycle — audits/nis2-gap/page.tsx +
        //     audits/nis2-gap/Nis2GapLifecycleClient.tsx. The gap-assessment
        //     lifecycle surface (semantic tokens only; PageHeader + KPIStat +
        //     charts + StatusBadge primitives) in the unmigrated tally only
        //     because it isn't yet promoted to MIGRATED_PAGES.
        //   - 126 (+2): NIS2 gap delegation (Prompt 2) — audits/nis2-gap/respond/
        //     [assignmentId]/page.tsx + RespondClient.tsx. The assignee answer
        //     surface (semantic tokens only; PageHeader + RadioGroup + StatusBadge
        //     primitives) in the unmigrated tally until promoted to MIGRATED_PAGES.
        //   - 128 (+2): P1 connector parity — admin/integrations/[connectionId]/page.tsx
        //     (per-connection outcome view) + admin/integrations/identity-accounts/page.tsx
        //     (synced-identity roster). Both semantic tokens only (Card + DataTable +
        //     StatusBadge + PageBreadcrumbs primitives) in the unmigrated tally until
        //     promoted to MIGRATED_PAGES.
        //   - 129 (+1): Auditor accounts (Prompt 2) — audits/auditors/page.tsx.
        //     The tenant-side named-auditor management surface (semantic tokens
        //     only; PageBreadcrumbs + cardVariants + StatusBadge + Modal +
        //     Combobox + FormField primitives) in the unmigrated tally until
        //     promoted to MIGRATED_PAGES.
        //   - 130 (+1): G-3 single-lifecycle (roadmap 1/3) — the reviews queue
        //     index admin/vendor-assessment-reviews/page.tsx +
        //     VendorAssessmentReviewsQueueClient.tsx (semantic tokens only;
        //     ListPageShell + DataTable + StatusBadge + formatDate primitives)
        //     in the unmigrated tally until promoted to MIGRATED_PAGES. Net +1:
        //     the same PR deleted the legacy World-A responder page.
        //   - 131 (+1): Privacy posture — admin/privacy/page.tsx, the
        //     read-only privacy & data-protection surface. Token-clean
        //     (semantic content-*/bg-*/border-* only; Card + StatusBadge +
        //     InlineNotice + Heading primitives, glyph icons, no legacy
        //     `btn`/`badge`/`glass-card`); in the unmigrated tally only
        //     because the surface is new and not yet promoted to
        //     MIGRATED_PAGES.
        //   - 133 (+2): DSAR manual register — admin/dsar-requests/page.tsx
        //     + DsarRegisterClient.tsx, the GDPR Art.15/17 rights-request
        //     log. Token-clean (semantic tokens only; ListPageShell +
        //     DataTable + StatusBadge + InlineNotice + glyph icons, no
        //     legacy btn/badge/glass-card); in the unmigrated tally only
        //     because the surface is new and not yet promoted to
        //     MIGRATED_PAGES.
        //   - 135 (+2): JML leaver rails — admin/identity-leaver-passes/
        //     page.tsx + LeaverPassesClient.tsx, the OWNER-only read surface
        //     for the dry-run leaver-pass record. Token-clean (semantic
        //     content-*/bg-* only; Card + DataTable + StatusBadge +
        //     InlineNotice + EmptyState + PageBreadcrumbs primitives, no
        //     legacy btn/badge/glass-card); in the unmigrated tally only
        //     because the surface is new and not yet promoted to
        //     MIGRATED_PAGES.
        //   - 137 (+2): Agent register — admin/agents/page.tsx +
        //     AgentsClient.tsx, the record of which autonomous agents may act
        //     inside the tenant. Token-clean (semantic content-*/bg-*/border-*
        //     only; EntityListPage + DataTable + StatusBadge + EmptyState +
        //     InfoTooltip primitives, glyph icons, no legacy
        //     btn/badge/glass-card); in the unmigrated tally only because the
        //     surface is new and not yet promoted to MIGRATED_PAGES. The
        //     NewAgentModal beside them is a modal, not a page, so it is
        //     outside this tally.
        //   - 139 (+2): External tools — agents/external-tools/page.tsx +
        //     ExternalToolsClient.tsx, the operator surface for approving an
        //     external tool's manifest and granting it to an agent. It exists
        //     because #2921 shipped that API with no human surface at all, so
        //     the only way to approve anything was a hand-written fetch in a
        //     browser console. Token-clean (semantic content-*/bg-*/border-*
        //     only; PageHeader + FormField + Combobox + StatusBadge +
        //     EmptyState + cardVariants primitives, no legacy
        //     btn/badge/glass-card); in the unmigrated tally only because the
        //     surface is new and not yet promoted to MIGRATED_PAGES.
        //   - 141 (+2): External write policy —
        //     admin/external-write-policy/[connectionId]/page.tsx +
        //     ExternalWriteLadderClient.tsx, the operator surface for the
        //     external-write ladder (#2861). It exists for the same reason the
        //     two above it do: the route shipped with the storage and nothing
        //     in the product called it, so the rung could only be set by a
        //     hand-made request from an OWNER session — which is how the
        //     identity ladder spent months unable to START its own mandated
        //     observation window. Token-clean (semantic content-*/bg-*/border-*
        //     only; Card + StatusBadge + InlineNotice + Button + ConfirmDialog
        //     + PageBreadcrumbs + BackAffordance primitives, no legacy
        //     btn/badge/glass-card); in the unmigrated tally only because the
        //     surface is new and not yet promoted to MIGRATED_PAGES.
        //   - 143 (+2): AI feature switches — admin/ai-features/page.tsx +
        //     AiFeaturesClient.tsx, the OWNER-only surface where the four AI
        //     flags are flipped. It exists because the three per-feature flags
        //     and the master switch were env-only, so turning AI off for one
        //     workspace meant a deploy for all of them — and because the
        //     launcher bug (#3909) showed what happens when a control renders
        //     from one predicate while the request behind it is refused by
        //     another: this page's rows say WHICH layer stopped a feature.
        //     Token-clean (semantic content-*/bg-*/border-* only; Heading +
        //     Button + StatusBadge + InlineNotice + ErrorState +
        //     PageBreadcrumbs + BackAffordance primitives, no legacy
        //     btn/badge/glass-card); in the unmigrated tally only because the
        //     surface is new and not yet promoted to MIGRATED_PAGES.
        //   - 145 (+2): Sandbox runtime declarations (#3995) —
        //     admin/sandbox-runtime/page.tsx + SandboxRuntimeClient.tsx, the
        //     read-only surface listing the four channels a sandbox runtime can
        //     report on, the two enforcement values a committed policy must
        //     carry, and the sandboxed-execution switch. It exists because the
        //     runtime reads its configuration once at startup and exposes NO
        //     configuration read API, so without this page the only record of
        //     what a deploy declared is the deploy itself — and the fourth
        //     channel (OCSF over OTLP) has no Helm chart key at all, so an
        //     operator auditing the chart would conclude it does not exist.
        //     Token-clean (semantic content-*/border-* only; Heading +
        //     StatusBadge + InlineNotice + PageBreadcrumbs + BackAffordance
        //     primitives, no legacy btn/badge/glass-card); in the unmigrated
        //     tally only because the surface is new and not yet promoted to
        //     MIGRATED_PAGES, which this file's convention makes a separate
        //     landing. The figure is the LIVE count measured after the two
        //     files existed (145), not 143 plus arithmetic.
        // Each increment names the epic + page + reason; promotion
        // to MIGRATED_PAGES is the path forward, never silent
        // floor-bumping.
        expect(unmigrated.length).toBeLessThanOrEqual(145);
    });

    it('migrated page count is at least 4', () => {
        const existing = MIGRATED_PAGES.filter(rel => {
            try { readFile(rel); return true; } catch { return false; }
        });
        expect(existing.length).toBeGreaterThanOrEqual(4);
    });
});
