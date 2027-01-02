/**
 * An admin server page's RENDER refuses before it reads.
 *
 * The admin layout is a client component, so it cannot keep a server page's
 * props out of the RSC payload: whatever a server page passes to its client
 * island reaches the browser, under an "Access denied" screen or not. The fix
 * is a server gate at each page (`gateAdminPage`). This file calls each page
 * the way Next does and asserts, for every gated admin page:
 *
 *   · a READER's render returns the admin forbidden page (the layout's own
 *     title and message) and NO data read is started — every usecase the pages
 *     call and the Prisma client two of them use directly are spies;
 *   · an ADMIN's render reads and returns the page.
 *
 * The audit log is the one page an AUDITOR's render reads (owner decision
 * 2026-10-29); every other gated page refuses an AUDITOR — but the legacy
 * reconciliation queue, which a holder of `identity_reconciliation.view` opens
 * (owner decisions 2026-11-15, #5695): OWNER, ADMIN and AUDITOR.
 *
 * The structural rule (gate first, own route, from the real module) is
 * `tests/guardrails/admin-layout-guard.test.ts`; who each row admits is
 * `tests/unit/admin-page-requirements.test.ts`.
 */
import { makeRequestContext } from '../helpers/make-context';
import type { RequestContext } from '@/app-layer/types';

// ─── Mocks, all declared before the page modules are imported ──────────────

/** The session → context boundary: each test IS the principal it names. */
let currentCtx: RequestContext;
const getTenantCtxMock = jest.fn(async (_params: { tenantSlug: string }) => currentCtx);
jest.mock('@/app-layer/context', () => ({
    __esModule: true,
    getTenantCtx: (params: { tenantSlug: string }) => getTenantCtxMock(params),
}));

/**
 * The RBAC and billing pages used to resolve the caller themselves, through
 * `auth()` and `resolveTenantContext`, with no permission check. Both are
 * mocked to admit the session, so a page that goes back to that shape fails
 * this file on its assertions rather than on importing NextAuth.
 */
jest.mock('@/auth', () => ({
    __esModule: true,
    auth: async () => ({ user: { id: currentCtx.userId } }),
}));
/** The membership a refusal is worded by, for a page of a module that may only be read. */
let currentMembership: unknown;
jest.mock('@/lib/tenant-context', () => ({
    __esModule: true,
    resolveTenantContext: async () => ({
        tenant: { id: currentCtx.tenantId, slug: 'acme', name: 'Acme' },
        role: currentCtx.role,
        membership: currentMembership,
    }),
}));

/** `next-intl/server` is ESM; resolve against the real catalogue. */
jest.mock('next-intl/server', () => {
    const lookup = (bag: unknown, key: string): unknown =>
        key
            .split('.')
            .reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), bag);
    return {
        __esModule: true,
        getTranslations: async (ns: string) => {
            const en = require('../../messages/en.json') as Record<string, unknown>;
            const bag = lookup(en, ns);
            const t = (key: string, values: Record<string, string> = {}) => {
                const v = lookup(bag, key);
                return typeof v === 'string' ? v.replace(/\{(\w+)\}/g, (whole, name: string) => values[name] ?? whole) : key;
            };
            t.rich = (key: string) => t(key);
            return t;
        },
    };
});

/** Every data read the gated pages make. */
const reads = {
    listEmployees: jest.fn(async () => ({ employees: [], truncated: false, total: 0 })),
    listDevices: jest.fn(async () => []),
    listTrainingAssignments: jest.fn(async () => ({
        rows: [] as unknown[],
        nextCursor: null as string | null,
        total: 0,
        filters: { q: '', statuses: [] as string[] },
    })),
    listAuditLogPage: jest.fn(async (_ctx: unknown, _input: unknown) => ({
        rows: [] as unknown[],
        nextCursor: null as string | null,
    })),
    listDsarRequests: jest.fn(async () => []),
    listExternalAuditors: jest.fn(async () => ({
        auditors: [] as unknown[],
        cycles: [] as unknown[],
        template: { scopeMode: 'WORKSPACE', expiryDays: 90, areas: [] as unknown[], saved: false },
    })),
    getTrustCenter: jest.fn(async () => null),
    getAgentVisitSummary: jest.fn(async () => ({ days: 30, totalVisits: 0, operators: [], moreOperators: 0, otherVisits: 0 })),
    listAgentCredentials: jest.fn(async () => ({ credentials: [], truncated: false })),
    getPrivacyPosture: jest.fn(async () => {
        throw new Error('not rendered in this file');
    }),
    getRiskMatrixConfig: jest.fn(async () => ({})),
    listRiskLevelsInUse: jest.fn(async () => []),
    readSandboxRuntimeDeclaration: jest.fn(() => ({
        configured: false,
        configDigest: null,
        reachableVersion: null,
        channels: [],
        appliedAt: null,
    })),
    readSandboxExecutionPlatformEnabled: jest.fn(() => false),
    tenantFindUnique: jest.fn(async () => ({ name: 'Acme' })),
    membershipFindMany: jest.fn(async () => []),
    billingAccountFindUnique: jest.fn(async () => null),
    billingEventFindMany: jest.fn(async () => []),
    listCrmPipelines: jest.fn(async () => []),
    listCrmProducts: jest.fn(async () => ({ products: [], nextCursor: null })),
    getCrmQuoteSettings: jest.fn(async () => ({
        seller: { legalName: '', address: null, companyNumber: null, vatNumber: null, contactEmail: null, contactPhone: null },
        sellerComplete: false,
        defaultValidityDays: 30,
        defaultTaxRateBp: 2000,
        defaultTaxRatePercent: '20',
        approvalDiscountBp: 1000,
        approvalDiscountPercent: '10',
        approvalForCustomLines: true,
        version: 1,
        updatedAt: new Date('2026-12-01T00:00:00Z'),
    })),
    getCrmOrderSettings: jest.fn(async () => ({ orderPolicy: 'DIRECT', version: 1, updatedAt: new Date('2026-12-01T00:00:00Z'), openOrders: 2 })),
    getErpCorrectionApproval: jest.fn(async () => ({ required: false, turnedOnByUserId: null, turnedOnAt: null, approvers: 2, approversWanted: 3 })),
    getErpBankApprovalSetting: jest.fn(async () => ({ onePersonMayDecide: true, version: 2, changedByUserId: 'u1', changedAt: new Date(0) })),
    listCrmAccountingConnections: jest.fn(async (_ctx: unknown, _opts?: { includeDisabled?: boolean }) => ({ connections: [] })),
    listCrmChannelConnections: jest.fn(async (_ctx: unknown, _opts?: { includeRevoked?: boolean }) => ({ connections: [], truncated: false })),
    listCrmBookingSchedules: jest.fn(async (_ctx: unknown, _opts?: { includeInactive?: boolean }) => ({ items: [] })),
    listCrmStockConnections: jest.fn(async () => ({ connections: [], offeredProviders: [] })),
    listCrmDeliveryNoteTemplates: jest.fn(async (_ctx: unknown) => ({ templates: [] })),
    listCrmAutomationRules: jest.fn(async (_ctx: unknown, _opts?: { includeArchived?: boolean }) => ({ rules: [] })),
    listCrmRuleTemplatesForWorkspace: jest.fn(async (_ctx: unknown) => ({ templates: [] })),
    listCrmDepartedOwners: jest.fn(async (_ctx: unknown) => ({ owners: [], truncated: false })),
    agentProfilesOn: jest.fn(async (_slug: string | undefined) => true),
    getAgentBuilder: jest.fn(async (_ctx: unknown) => ({ tools: [], templates: [], agents: [], truncated: false })),
    getWorkloadToday: jest.fn(async (_ctx: unknown) => '2026-12-22'),
    readNotesVault: jest.fn(async (): Promise<unknown> => ({ search: { searchable: false, why: 'NOTES_NOT_MEASURED' }, vault: null })),
};

jest.mock('@/app-layer/usecases/erp/correction-approval', () => ({ __esModule: true, getErpCorrectionApproval: () => reads.getErpCorrectionApproval() }));
jest.mock('@/app-layer/usecases/erp/bank-approval-setting', () => ({ __esModule: true, getErpBankApprovalSetting: () => reads.getErpBankApprovalSetting() }));
jest.mock('@/app-layer/usecases/personnel', () => ({ __esModule: true, listEmployees: () => reads.listEmployees() }));
jest.mock('@/app-layer/usecases/device', () => ({ __esModule: true, listDevices: () => reads.listDevices() }));
jest.mock('@/app-layer/usecases/training', () => ({
    __esModule: true,
    listTrainingAssignments: () => reads.listTrainingAssignments(),
}));
jest.mock('@/app-layer/usecases/auditLog', () => ({
    __esModule: true,
    listAuditLogPage: (ctx: unknown, input: unknown) => reads.listAuditLogPage(ctx, input),
}));
jest.mock('@/app-layer/usecases/dsar-register', () => ({
    __esModule: true,
    listDsarRequests: () => reads.listDsarRequests(),
}));
jest.mock('@/app-layer/usecases/external-auditors', () => ({
    __esModule: true,
    listExternalAuditors: () => reads.listExternalAuditors(),
}));
jest.mock('@/app-layer/usecases/trust-center', () => ({
    __esModule: true,
    getTrustCenter: () => reads.getTrustCenter(),
    getAgentVisitSummary: () => reads.getAgentVisitSummary(),
}));
jest.mock('@/app-layer/usecases/api-keys', () => ({
    __esModule: true,
    listAgentCredentials: () => reads.listAgentCredentials(),
}));
// CRM's section of the admin console (P04.2c): the pipelines read.
jest.mock('@/app-layer/usecases/crm/pipelines', () => ({
    __esModule: true,
    listCrmPipelines: () => reads.listCrmPipelines(),
}));
// The product catalogue and the quote settings (P06.3d).
jest.mock('@/app-layer/usecases/crm/products', () => ({
    __esModule: true,
    listCrmProducts: () => reads.listCrmProducts(),
}));
// The accounting connections (P07.2b).
jest.mock('@/app-layer/usecases/crm/accounting-connections', () => ({
    __esModule: true,
    listCrmAccountingConnections: (ctx: unknown, opts?: { includeDisabled?: boolean }) => reads.listCrmAccountingConnections(ctx, opts),
}));
// The mailbox and calendar connections (P08.1b).
jest.mock('@/app-layer/usecases/crm/channel-connections', () => ({
    __esModule: true,
    listCrmChannelConnections: (ctx: unknown, opts?: { includeRevoked?: boolean }) => reads.listCrmChannelConnections(ctx, opts),
}));
// The booking schedules (P08.3c).
jest.mock('@/app-layer/usecases/crm/booking-schedules', () => ({
    __esModule: true,
    listCrmBookingSchedules: (ctx: unknown, opts?: { includeInactive?: boolean }) => reads.listCrmBookingSchedules(ctx, opts),
}));
jest.mock('@/app-layer/usecases/crm/quote-settings', () => ({
    __esModule: true,
    getCrmQuoteSettings: () => reads.getCrmQuoteSettings(),
}));
// The order policy (P10.1b).
jest.mock('@/app-layer/usecases/crm/stock-connections', () => ({
    __esModule: true,
    listCrmStockConnections: () => reads.listCrmStockConnections(),
}));
// The delivery-note templates (P10.3b).
jest.mock('@/app-layer/usecases/crm/delivery-note-templates', () => ({
    __esModule: true,
    listCrmDeliveryNoteTemplates: (ctx: unknown) => reads.listCrmDeliveryNoteTemplates(ctx),
}));
// The idle-deal rules (P11.3a2).
jest.mock('@/app-layer/usecases/crm/automation-rules', () => ({
    __esModule: true,
    listCrmAutomationRules: (ctx: unknown, opts?: { includeArchived?: boolean }) => reads.listCrmAutomationRules(ctx, opts),
}));
jest.mock('@/app/t/[tenantSlug]/(app)/admin/crm/automation-rules/AutomationRulesClient', () => ({
    __esModule: true,
    AutomationRulesClient: function AutomationRulesClient() {
        return null;
    },
}));
// The organization's rule templates, applied here (P11.3b2).
jest.mock('@/app-layer/usecases/crm/rule-template-apply', () => ({
    __esModule: true,
    listCrmRuleTemplatesForWorkspace: (ctx: unknown) => reads.listCrmRuleTemplatesForWorkspace(ctx),
}));
jest.mock('@/app/t/[tenantSlug]/(app)/admin/crm/rule-templates/RuleTemplatesClient', () => ({
    __esModule: true,
    RuleTemplatesClient: function RuleTemplatesClient() {
        return null;
    },
}));
// Handing over a departed owner's private records (owner decision, 2027-01-01).
jest.mock('@/app-layer/usecases/crm/record-handover', () => ({
    __esModule: true,
    listCrmDepartedOwners: (ctx: unknown) => reads.listCrmDepartedOwners(ctx),
}));
jest.mock('@/app/t/[tenantSlug]/(app)/admin/crm/record-handover/RecordHandoverClient', () => ({
    __esModule: true,
    RecordHandoverClient: function RecordHandoverClient() {
        return null;
    },
}));
// The agent builder (P11.3c2b): the profile switch, then the builder's list.
jest.mock('@/app-layer/usecases/agent-profiles', () => ({
    __esModule: true,
    agentProfilesOn: (slug: string | undefined) => reads.agentProfilesOn(slug),
}));
jest.mock('@/app-layer/usecases/agent-builder', () => ({
    __esModule: true,
    getAgentBuilder: (ctx: unknown) => reads.getAgentBuilder(ctx),
}));
jest.mock('@/app/t/[tenantSlug]/(app)/admin/agent-builder/AgentBuilderClient', () => ({
    __esModule: true,
    AgentBuilderClient: function AgentBuilderClient() {
        return null;
    },
}));
jest.mock('@/app-layer/usecases/crm/orders', () => ({
    __esModule: true,
    getCrmOrderSettings: () => reads.getCrmOrderSettings(),
}));
jest.mock('@/app-layer/usecases/pm/workload', () => ({
    __esModule: true,
    getWorkloadToday: (ctx: unknown) => reads.getWorkloadToday(ctx),
}));
jest.mock('@/app-layer/usecases/privacy-posture', () => ({
    __esModule: true,
    getPrivacyPosture: () => reads.getPrivacyPosture(),
}));
jest.mock('@/app-layer/usecases/risk-matrix-config', () => ({
    __esModule: true,
    getRiskMatrixConfig: () => reads.getRiskMatrixConfig(),
    listRiskLevelsInUse: () => reads.listRiskLevelsInUse(),
}));
jest.mock('@/app-layer/usecases/sandbox-runtime-config', () => ({
    __esModule: true,
    readSandboxRuntimeDeclaration: () => reads.readSandboxRuntimeDeclaration(),
    readSandboxExecutionPlatformEnabled: () => reads.readSandboxExecutionPlatformEnabled(),
}));
// The hub's workspace-language toggle (#5932, #5965) reads the stored language for an
// `admin.manage` holder; it has its own tests, so it is stubbed here.
jest.mock('@/app-layer/usecases/workspace-language', () => ({
    __esModule: true,
    getWorkspaceLanguage: async () => ({ defaultLocale: 'en' }),
}));
jest.mock('@/app-layer/usecases/notes-vault', () => ({ __esModule: true, readNotesVault: () => reads.readNotesVault() }));
// The financial year end setting beside it (#6017) likewise.
jest.mock('@/app-layer/usecases/financial-year-end', () => ({
    __esModule: true,
    getFinancialYearEnd: async () => ({ financialYearEnd: null }),
}));
jest.mock('@/lib/prisma', () => ({
    __esModule: true,
    default: {
        tenant: { findUnique: () => reads.tenantFindUnique() },
        tenantMembership: { findMany: () => reads.membershipFindMany() },
        billingAccount: { findUnique: () => reads.billingAccountFindUnique() },
        billingEvent: { findMany: () => reads.billingEventFindMany() },
    },
}));

import { ForbiddenPage } from '@/components/ForbiddenPage';
import { PageHeader } from '@/components/layout/PageHeader';
import en from '../../messages/en.json';
// The queue's client component is the page's whole body; a stub keeps this
// node-environment file off its UI graph. The page under test is the gate.
jest.mock('@/app/t/[tenantSlug]/(app)/admin/integrations/[connectionId]/reconciliation/ReconciliationQueueClient', () => ({
    __esModule: true,
    ReconciliationQueueClient: function ReconciliationQueueClient() {
        return null;
    },
}));
// The pipeline settings page's client island is its whole body; stubbed as
// the reconciliation queue's is, so the gate is what this file reads.
jest.mock('@/app/t/[tenantSlug]/(app)/admin/crm/PipelineSettingsClient', () => ({
    __esModule: true,
    PipelineSettingsClient: function PipelineSettingsClient() {
        return null;
    },
}));
jest.mock('@/app/t/[tenantSlug]/(app)/admin/crm/products/ProductsClient', () => ({
    __esModule: true,
    ProductsClient: function ProductsClient() {
        return null;
    },
}));
jest.mock('@/app/t/[tenantSlug]/(app)/admin/crm/accounting/AccountingConnectionsClient', () => ({
    __esModule: true,
    AccountingConnectionsClient: function AccountingConnectionsClient() {
        return null;
    },
}));
jest.mock('@/app/t/[tenantSlug]/(app)/admin/crm/channels/ChannelConnectionsClient', () => ({
    __esModule: true,
    ChannelConnectionsClient: function ChannelConnectionsClient() {
        return null;
    },
}));
jest.mock('@/app/t/[tenantSlug]/(app)/admin/crm/booking-schedules/BookingSchedulesClient', () => ({
    __esModule: true,
    BookingSchedulesClient: function BookingSchedulesClient() {
        return null;
    },
}));
jest.mock('@/app/t/[tenantSlug]/(app)/admin/crm/quote-settings/QuoteSettingsClient', () => ({
    __esModule: true,
    QuoteSettingsClient: function QuoteSettingsClient() {
        return null;
    },
}));
jest.mock('@/app/t/[tenantSlug]/(app)/admin/erp/CorrectionApprovalClient', () => ({
    __esModule: true,
    CorrectionApprovalClient: function CorrectionApprovalClient() {
        return null;
    },
}));
jest.mock('@/app/t/[tenantSlug]/(app)/admin/erp/BankMatchApprovalCard', () => ({
    __esModule: true,
    BankMatchApprovalCard: function BankMatchApprovalCard() {
        return null;
    },
}));
jest.mock('@/app/t/[tenantSlug]/(app)/admin/crm/order-settings/OrderSettingsClient', () => ({
    __esModule: true,
    OrderSettingsClient: function OrderSettingsClient() {
        return null;
    },
}));
jest.mock('@/app/t/[tenantSlug]/(app)/admin/crm/stock/StockConnectionsClient', () => ({
    __esModule: true,
    StockConnectionsClient: function StockConnectionsClient() {
        return null;
    },
}));
jest.mock('@/app/t/[tenantSlug]/(app)/admin/crm/delivery-notes/DeliveryNoteTemplatesClient', () => ({
    __esModule: true,
    DeliveryNoteTemplatesClient: function DeliveryNoteTemplatesClient() {
        return null;
    },
}));
import CrmPipelineSettingsPage from '@/app/t/[tenantSlug]/(app)/admin/crm/page';
import CrmProductSettingsPage from '@/app/t/[tenantSlug]/(app)/admin/crm/products/page';
import CrmQuoteSettingsPage from '@/app/t/[tenantSlug]/(app)/admin/crm/quote-settings/page';
import CrmOrderSettingsPage from '@/app/t/[tenantSlug]/(app)/admin/crm/order-settings/page';
import { OrderSettingsClient } from '@/app/t/[tenantSlug]/(app)/admin/crm/order-settings/OrderSettingsClient';
import CrmStockSettingsPage from '@/app/t/[tenantSlug]/(app)/admin/crm/stock/page';
import CrmDeliveryNoteSettingsPage from '@/app/t/[tenantSlug]/(app)/admin/crm/delivery-notes/page';
import { DeliveryNoteTemplatesClient } from '@/app/t/[tenantSlug]/(app)/admin/crm/delivery-notes/DeliveryNoteTemplatesClient';
import CrmAccountingSettingsPage from '@/app/t/[tenantSlug]/(app)/admin/crm/accounting/page';
import CrmChannelSettingsPage from '@/app/t/[tenantSlug]/(app)/admin/crm/channels/page';
import CrmBookingScheduleSettingsPage from '@/app/t/[tenantSlug]/(app)/admin/crm/booking-schedules/page';
import CrmAutomationRulesPage from '@/app/t/[tenantSlug]/(app)/admin/crm/automation-rules/page';
import { AutomationRulesClient } from '@/app/t/[tenantSlug]/(app)/admin/crm/automation-rules/AutomationRulesClient';
import ErpApprovalsPage from '@/app/t/[tenantSlug]/(app)/admin/erp/page';
import { BankMatchApprovalCard } from '@/app/t/[tenantSlug]/(app)/admin/erp/BankMatchApprovalCard';
import { CorrectionApprovalClient } from '@/app/t/[tenantSlug]/(app)/admin/erp/CorrectionApprovalClient';
import CrmRuleTemplatesPage from '@/app/t/[tenantSlug]/(app)/admin/crm/rule-templates/page';
import { RuleTemplatesClient } from '@/app/t/[tenantSlug]/(app)/admin/crm/rule-templates/RuleTemplatesClient';
import CrmRecordHandoverPage from '@/app/t/[tenantSlug]/(app)/admin/crm/record-handover/page';
import { RecordHandoverClient } from '@/app/t/[tenantSlug]/(app)/admin/crm/record-handover/RecordHandoverClient';
import AgentBuilderPage from '@/app/t/[tenantSlug]/(app)/admin/agent-builder/page';
import { AgentBuilderClient } from '@/app/t/[tenantSlug]/(app)/admin/agent-builder/AgentBuilderClient';
import PmSettingsPage from '@/app/t/[tenantSlug]/(app)/admin/pm/page';
import PmTeamsSettingsPage from '@/app/t/[tenantSlug]/(app)/admin/pm/teams/page';
import PmTeamWorkflowSettingsPage from '@/app/t/[tenantSlug]/(app)/admin/pm/teams/[teamId]/page';
import PmTypesSettingsPage from '@/app/t/[tenantSlug]/(app)/admin/pm/work-item-types/page';
import PmTypeFieldsSettingsPage from '@/app/t/[tenantSlug]/(app)/admin/pm/work-item-types/[typeId]/page';
import PmTypeReviewStepsSettingsPage from '@/app/t/[tenantSlug]/(app)/admin/pm/work-item-types/[typeId]/review-steps/page';
import PmLabelsSettingsPage from '@/app/t/[tenantSlug]/(app)/admin/pm/labels/page';
import PmProjectsSettingsPage from '@/app/t/[tenantSlug]/(app)/admin/pm/projects/page';
import PmProjectTemplatesSettingsPage from '@/app/t/[tenantSlug]/(app)/admin/pm/project-templates/page';
import PmIntakeSettingsPage from '@/app/t/[tenantSlug]/(app)/admin/pm/intake/page';
import PmCalendarSyncSettingsPage from '@/app/t/[tenantSlug]/(app)/admin/pm/calendar-sync/page';
import PmChatSettingsPage from '@/app/t/[tenantSlug]/(app)/admin/pm/chat/page';
import PmTimeTrackingSettingsPage from '@/app/t/[tenantSlug]/(app)/admin/pm/time-tracking/page';
import PmAiUsePage from '@/app/t/[tenantSlug]/(app)/admin/pm/ai-use/page';
import PmFileSettingsPage from '@/app/t/[tenantSlug]/(app)/admin/pm/files/page';
import PmFirmsSettingsPage from '@/app/t/[tenantSlug]/(app)/admin/pm/firms/page';
import PmGuestsSettingsPage from '@/app/t/[tenantSlug]/(app)/admin/pm/guests/page';
import PmPublicLinksSettingsPage from '@/app/t/[tenantSlug]/(app)/admin/pm/public-links/page';
import PmWebhooksSettingsPage from '@/app/t/[tenantSlug]/(app)/admin/pm/webhooks/page';
import PmWebhookDeliveriesPage from '@/app/t/[tenantSlug]/(app)/admin/pm/webhooks/[webhookId]/page';
import PmImportSettingsPage from '@/app/t/[tenantSlug]/(app)/admin/pm/import/page';
import PmImportPage from '@/app/t/[tenantSlug]/(app)/admin/pm/import/[importId]/page';
import PmExportSettingsPage from '@/app/t/[tenantSlug]/(app)/admin/pm/export/page';
import PmElectricalDesignSettingsPage from '@/app/t/[tenantSlug]/(app)/admin/pm/electrical-design/page';
import PmElectricalEquipmentSettingsPage from '@/app/t/[tenantSlug]/(app)/admin/pm/electrical-equipment/page';
import PmWorkloadSettingsPage from '@/app/t/[tenantSlug]/(app)/admin/pm/workload/page';
import PmRecipientListsSettingsPage from '@/app/t/[tenantSlug]/(app)/admin/pm/recipient-lists/page';
import PmWorkingCalendarsSettingsPage from '@/app/t/[tenantSlug]/(app)/admin/pm/working-calendars/page';
import PmTeamWorkingCalendarSettingsPage from '@/app/t/[tenantSlug]/(app)/admin/pm/working-calendars/[teamId]/page';
import { pmPermissionsForRole } from '@/lib/modules/pm/contract/roles';
import ReconciliationPage from '@/app/t/[tenantSlug]/(app)/admin/integrations/[connectionId]/reconciliation/page';
import { ReconciliationQueueClient } from '@/app/t/[tenantSlug]/(app)/admin/integrations/[connectionId]/reconciliation/ReconciliationQueueClient';
import { getPermissionsForRole, permissionsForMembership, withHeldModules } from '@/lib/permissions';
import AdminPage from '@/app/t/[tenantSlug]/(app)/admin/page';
import AuditLogPage from '@/app/t/[tenantSlug]/(app)/admin/audit-log/page';
import { AuditLogClient } from '@/app/t/[tenantSlug]/(app)/admin/audit-log/AuditLogClient';
import BillingPage from '@/app/t/[tenantSlug]/(app)/admin/billing/page';
import DevicesPage from '@/app/t/[tenantSlug]/(app)/admin/devices/page';
import DsarPage from '@/app/t/[tenantSlug]/(app)/admin/dsar-requests/page';
import ExternalAuditorsPage from '@/app/t/[tenantSlug]/(app)/admin/external-auditors/page';
import McpPage from '@/app/t/[tenantSlug]/(app)/admin/mcp/page';
import PersonnelPage from '@/app/t/[tenantSlug]/(app)/admin/personnel/page';
import NotesVaultPage from '@/app/t/[tenantSlug]/(app)/admin/notes-vault/page';
import PrivacyPage from '@/app/t/[tenantSlug]/(app)/admin/privacy/page';
import RbacPage from '@/app/t/[tenantSlug]/(app)/admin/rbac/page';
import RiskMatrixPage from '@/app/t/[tenantSlug]/(app)/admin/risk-matrix/page';
import SandboxRuntimePage from '@/app/t/[tenantSlug]/(app)/admin/sandbox-runtime/page';
import TrainingPage from '@/app/t/[tenantSlug]/(app)/admin/training/page';
import TrustCenterPage from '@/app/t/[tenantSlug]/(app)/admin/trust-center/page';
import VendorReviewsPage from '@/app/t/[tenantSlug]/(app)/admin/vendor-assessment-reviews/page';
import VendorReviewPage from '@/app/t/[tenantSlug]/(app)/admin/vendor-assessment-reviews/[assessmentId]/page';
import VendorTemplatesPage from '@/app/t/[tenantSlug]/(app)/admin/vendor-templates/page';
import VendorTemplatePage from '@/app/t/[tenantSlug]/(app)/admin/vendor-templates/[templateId]/page';
import { ADMIN_PAGE_REQUIREMENTS } from '@/app/t/[tenantSlug]/(app)/admin/_lib/admin-page-requirements';

type Element = { type: unknown; props: Record<string, unknown> };
type PageFn = (args: {
    params: Promise<Record<string, string>>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) => Promise<Element>;

/** Every gated page, keyed by its route; the last test pins it to the table. */
const PAGES: Record<string, unknown> = {
    '/admin': AdminPage,
    '/admin/audit-log': AuditLogPage,
    '/admin/billing': BillingPage,
    '/admin/crm': CrmPipelineSettingsPage,
    '/admin/crm/products': CrmProductSettingsPage,
    '/admin/crm/quote-settings': CrmQuoteSettingsPage,
    '/admin/crm/order-settings': CrmOrderSettingsPage,
    '/admin/crm/stock': CrmStockSettingsPage,
    '/admin/crm/delivery-notes': CrmDeliveryNoteSettingsPage,
    '/admin/crm/accounting': CrmAccountingSettingsPage,
    '/admin/crm/channels': CrmChannelSettingsPage,
    '/admin/crm/booking-schedules': CrmBookingScheduleSettingsPage,
    '/admin/crm/automation-rules': CrmAutomationRulesPage,
    '/admin/agent-builder': AgentBuilderPage,
    '/admin/crm/rule-templates': CrmRuleTemplatesPage,
    '/admin/crm/record-handover': CrmRecordHandoverPage,
    '/admin/erp': ErpApprovalsPage,
    '/admin/devices': DevicesPage,
    '/admin/integrations/[connectionId]/reconciliation': ReconciliationPage,
    '/admin/dsar-requests': DsarPage,
    '/admin/external-auditors': ExternalAuditorsPage,
    '/admin/mcp': McpPage,
    '/admin/personnel': PersonnelPage,
    '/admin/pm': PmSettingsPage,
    '/admin/pm/teams': PmTeamsSettingsPage,
    '/admin/pm/teams/[teamId]': PmTeamWorkflowSettingsPage,
    '/admin/pm/work-item-types': PmTypesSettingsPage,
    '/admin/pm/work-item-types/[typeId]': PmTypeFieldsSettingsPage,
    '/admin/pm/work-item-types/[typeId]/review-steps': PmTypeReviewStepsSettingsPage,
    '/admin/pm/labels': PmLabelsSettingsPage,
    '/admin/pm/projects': PmProjectsSettingsPage,
    '/admin/pm/project-templates': PmProjectTemplatesSettingsPage,
    '/admin/pm/intake': PmIntakeSettingsPage,
    '/admin/pm/recipient-lists': PmRecipientListsSettingsPage,
    '/admin/pm/calendar-sync': PmCalendarSyncSettingsPage,
    '/admin/pm/chat': PmChatSettingsPage,
    '/admin/pm/time-tracking': PmTimeTrackingSettingsPage,
    '/admin/pm/working-calendars': PmWorkingCalendarsSettingsPage,
    '/admin/pm/working-calendars/[teamId]': PmTeamWorkingCalendarSettingsPage,
    '/admin/pm/workload': PmWorkloadSettingsPage,
    '/admin/pm/files': PmFileSettingsPage,
    '/admin/pm/ai-use': PmAiUsePage,
    '/admin/pm/firms': PmFirmsSettingsPage,
    '/admin/pm/guests': PmGuestsSettingsPage,
    '/admin/pm/public-links': PmPublicLinksSettingsPage,
    '/admin/pm/webhooks': PmWebhooksSettingsPage,
    '/admin/pm/webhooks/[webhookId]': PmWebhookDeliveriesPage,
    '/admin/pm/import': PmImportSettingsPage,
    '/admin/pm/import/[importId]': PmImportPage,
    '/admin/pm/export': PmExportSettingsPage,
    '/admin/pm/electrical-design': PmElectricalDesignSettingsPage,
    '/admin/pm/electrical-equipment': PmElectricalEquipmentSettingsPage,
    '/admin/notes-vault': NotesVaultPage,
    '/admin/privacy': PrivacyPage,
    '/admin/rbac': RbacPage,
    '/admin/risk-matrix': RiskMatrixPage,
    '/admin/sandbox-runtime': SandboxRuntimePage,
    '/admin/training': TrainingPage,
    '/admin/trust-center': TrustCenterPage,
    '/admin/vendor-assessment-reviews': VendorReviewsPage,
    '/admin/vendor-assessment-reviews/[assessmentId]': VendorReviewPage,
    '/admin/vendor-templates': VendorTemplatesPage,
    '/admin/vendor-templates/[templateId]': VendorTemplatePage,
};

async function render(
    route: string,
    role: string,
    searchParams?: Record<string, string | string[] | undefined>,
): Promise<Element> {
    // A built-in membership: its own role is the role the edge reads (#4581 B).
    currentCtx = makeRequestContext(role, { tenantSlug: 'acme', membershipRole: role as RequestContext['role'] });
    const params = Promise.resolve({ tenantSlug: 'acme', assessmentId: 'a-1', templateId: 't-1', connectionId: 'c-1', teamId: 'team-1' });
    // Next hands every page `searchParams`; the personnel page reads it, and
    // the audit log reads its cursor from it.
    return (PAGES[route] as PageFn)({ params, searchParams: Promise.resolve(searchParams ?? {}) });
}

/** The first element of `type` in a rendered element tree. */
function find(el: unknown, type: unknown): Element | null {
    if (!el || typeof el !== 'object') return null;
    if (Array.isArray(el)) {
        for (const child of el) {
            const hit = find(child, type);
            if (hit) return hit;
        }
        return null;
    }
    const node = el as Element;
    if (node.type === type) return node;
    return find(node.props?.children, type);
}

function readsStarted(): string[] {
    return Object.entries(reads)
        .filter(([, spy]) => spy.mock.calls.length > 0)
        .map(([name]) => name);
}

function expectAdminForbidden(el: Element): void {
    expect(el.type).toBe(ForbiddenPage);
    expect(el.props).toEqual({ title: en.admin.forbidden.title, message: en.admin.forbidden.message });
}

beforeEach(() => {
    for (const spy of Object.values(reads)) spy.mockClear();
    getTenantCtxMock.mockClear();
});

const RECON = '/admin/integrations/[connectionId]/reconciliation';

describe('a READER is refused by every gated admin page before any read', () => {
    test.each(Object.keys(PAGES))('%s', async (route) => {
        const el = await render(route, 'READER');
        expectAdminForbidden(el);
        expect(readsStarted()).toEqual([]);
        // The gate resolved the caller from the URL's tenant, and only that.
        expect(getTenantCtxMock).toHaveBeenCalledWith({ tenantSlug: 'acme' });
    });
});

describe('reconciliation queue — the view key opens it (#5695, owner decisions 2026-11-15)', () => {
    test.each(['EDITOR', 'READER', 'AI_ADMIN'])('an %s, who does not hold the key, gets the forbidden page', async (role) => {
        expectAdminForbidden(await render(RECON, role));
        expect(readsStarted()).toEqual([]);
    });

    test.each(['OWNER', 'ADMIN', 'AUDITOR'])(
        'an %s, who holds identity_reconciliation.view, gets the queue and nothing is read on the server',
        async (role) => {
            const el = await render(RECON, role);
            expect(el.type).toBe(ReconciliationQueueClient);
            expect(readsStarted()).toEqual([]);
            expect(getTenantCtxMock).toHaveBeenCalledWith({ tenantSlug: 'acme' });
        },
    );

    test('a member whose custom role withholds the view key gets the forbidden page', async () => {
        currentCtx = makeRequestContext('AUDITOR', {
            tenantSlug: 'acme',
            membershipRole: 'AUDITOR',
            appPermissions: { ...getPermissionsForRole('AUDITOR'), identity_reconciliation: { view: false, confirm: false } },
        });
        const el = await (ReconciliationPage as unknown as PageFn)({
            params: Promise.resolve({ tenantSlug: 'acme', connectionId: 'c-1' }),
            searchParams: Promise.resolve({}),
        });
        expectAdminForbidden(el);
        expect(readsStarted()).toEqual([]);
    });
});

describe('personnel — the roster', () => {
    test('a READER gets the forbidden page and the roster is never read', async () => {
        expectAdminForbidden(await render('/admin/personnel', 'READER'));
        expect(reads.listEmployees).not.toHaveBeenCalled();
    });

    test('an AUDITOR is refused too: no admin.view', async () => {
        expectAdminForbidden(await render('/admin/personnel', 'AUDITOR'));
        expect(reads.listEmployees).not.toHaveBeenCalled();
    });

    test.each(['ADMIN', 'OWNER'])('an %s reads the roster and gets the page', async (role) => {
        const el = await render('/admin/personnel', role);
        expect(el.type).not.toBe(ForbiddenPage);
        expect(reads.listEmployees).toHaveBeenCalledTimes(1);
        expect(el.props.tenantSlug).toBe('acme');
    });
});

describe('rbac — every member with email and role', () => {
    test('a READER gets the forbidden page and no membership is read', async () => {
        expectAdminForbidden(await render('/admin/rbac', 'READER'));
        expect(reads.membershipFindMany).not.toHaveBeenCalled();
        expect(reads.tenantFindUnique).not.toHaveBeenCalled();
    });

    test('an ADMIN reads the member list and gets the page', async () => {
        const el = await render('/admin/rbac', 'ADMIN');
        expect(el.type).not.toBe(ForbiddenPage);
        expect(reads.membershipFindMany).toHaveBeenCalledTimes(1);
    });
});

describe('audit log — the owner decision of 2026-10-29', () => {
    test.each(['READER', 'EDITOR', 'AI_ADMIN'])('a %s gets the forbidden page and the log is never read', async (role) => {
        expectAdminForbidden(await render('/admin/audit-log', role));
        expect(reads.listAuditLogPage).not.toHaveBeenCalled();
    });

    test.each(['AUDITOR', 'ADMIN', 'OWNER'])('an %s reads the log', async (role) => {
        const el = await render('/admin/audit-log', role);
        expect(el.type).not.toBe(ForbiddenPage);
        expect(reads.listAuditLogPage).toHaveBeenCalledTimes(1);
    });
});

describe('audit log — the header names only pages the reader can open', () => {
    const crumbs = async (role: string) => {
        const header = find(await render('/admin/audit-log', role), PageHeader);
        expect(header).not.toBeNull();
        return (header!.props.breadcrumbs as Array<{ label: string; href?: string }>).map((c) => c.href ?? null);
    };

    test('an AUDITOR, who cannot open the admin landing, is not offered it', async () => {
        expect(await crumbs('AUDITOR')).toEqual(['/t/acme/dashboard', null]);
    });

    test.each(['ADMIN', 'OWNER'])('an %s keeps the Admin crumb', async (role) => {
        expect(await crumbs(role)).toEqual(['/t/acme/dashboard', '/t/acme/admin', null]);
    });
});

describe('audit log — paged, so an entry older than one page can be reached', () => {
    const client = async (searchParams?: Record<string, string | string[] | undefined>) => {
        const el = find(await render('/admin/audit-log', 'AUDITOR', searchParams), AuditLogClient);
        expect(el).not.toBeNull();
        return el!.props as { olderHref: string | null; newestHref: string | null };
    };

    test('the first page links to the older page exactly when the read says one exists', async () => {
        reads.listAuditLogPage.mockResolvedValueOnce({ rows: [], nextCursor: 'c 2' });
        expect(await client()).toMatchObject({ olderHref: '/t/acme/admin/audit-log?cursor=c%202', newestHref: null });
        expect(reads.listAuditLogPage).toHaveBeenLastCalledWith(expect.anything(), { cursor: null });

        reads.listAuditLogPage.mockResolvedValueOnce({ rows: [], nextCursor: null });
        expect(await client()).toMatchObject({ olderHref: null, newestHref: null });
    });

    test('a later page reads from its cursor and links back to the newest', async () => {
        reads.listAuditLogPage.mockResolvedValueOnce({ rows: [], nextCursor: null });
        expect(await client({ cursor: 'c-2' })).toMatchObject({ olderHref: null, newestHref: '/t/acme/admin/audit-log' });
        expect(reads.listAuditLogPage).toHaveBeenLastCalledWith(expect.anything(), { cursor: 'c-2' });
    });

    test.each([[''], [['a', 'b']]])('a cursor of %j reads the newest page', async (cursor) => {
        await client({ cursor });
        expect(reads.listAuditLogPage).toHaveBeenLastCalledWith(expect.anything(), { cursor: null });
    });

    test('each row reaches the client as the table shows it: the sentence or summary, never the request JSON', async () => {
        const at = new Date('2026-10-29T12:00:00.000Z');
        reads.listAuditLogPage.mockResolvedValueOnce({
            rows: [
                { id: 'a', createdAt: at, action: 'RISK_CREATED', entity: 'Risk', details: 'Created risk\n\nContext: {"requestId":"r-1"}', detailsJson: null, user: { name: 'Ivo' }, person: null, agent: null },
                { id: 'b', createdAt: at, action: 'INTEGRATION_CONNECTION_UPDATED', entity: 'IntegrationConnection', details: 'Context: {"requestId":"r-2"}', detailsJson: { summary: 'Updated integration: Jira' }, user: null, person: null, agent: null },
                // #5950: the person a row names by id, as the read resolved it,
                // and the bare id once that person no longer exists.
                { id: 'c', createdAt: at, action: 'MEMBER_REMOVED', entity: 'TenantMembership', details: 'Removed member', detailsJson: { targetUserId: 'u-1' }, user: { name: 'Ivo' }, person: { id: 'u-1', label: 'Alice Example' }, agent: null },
                { id: 'd', createdAt: at, action: 'MEMBER_REMOVED', entity: 'TenantMembership', details: 'Removed member', detailsJson: { targetUserId: 'u-gone' }, user: { name: 'Ivo' }, person: { id: 'u-gone', label: null }, agent: null },
                // A change that an agent made with nobody approving it names both.
                { id: 'e', createdAt: at, action: 'PM_COMMENT_CREATED', entity: 'PmComment', details: 'Wrote a comment', detailsJson: null, user: { name: 'Ivo' }, person: null, agent: { approved: false, name: 'Drafter' } },
            ],
            nextCursor: null,
        });
        const el = find(await render('/admin/audit-log', 'AUDITOR'), AuditLogClient);
        expect(el!.props.auditLog).toEqual([
            { id: 'a', createdAt: at.toISOString(), action: 'RISK_CREATED', entity: 'Risk', details: 'Created risk', userName: 'Ivo', person: null },
            { id: 'b', createdAt: at.toISOString(), action: 'INTEGRATION_CONNECTION_UPDATED', entity: 'IntegrationConnection', details: 'Updated integration: Jira', userName: null, person: null },
            { id: 'c', createdAt: at.toISOString(), action: 'MEMBER_REMOVED', entity: 'TenantMembership', details: 'Removed member', userName: 'Ivo', person: 'Alice Example' },
            { id: 'd', createdAt: at.toISOString(), action: 'MEMBER_REMOVED', entity: 'TenantMembership', details: 'Removed member', userName: 'Ivo', person: 'u-gone' },
            { id: 'e', createdAt: at.toISOString(), action: 'PM_COMMENT_CREATED', entity: 'PmComment', details: 'Wrote a comment', userName: 'Drafter (agent) for Ivo, without an approval', person: null },
        ]);
    });

    test('a failed read is an error, never an empty log', async () => {
        reads.listAuditLogPage.mockRejectedValueOnce(new Error('database unavailable'));
        await expect(render('/admin/audit-log', 'ADMIN')).rejects.toThrow('database unavailable');
    });
});

describe("the PM module's settings — its own Admins' (Islestone module A4a, decision 822)", () => {
    const PM_PAGES = ['/admin/pm', '/admin/pm/teams', '/admin/pm/teams/[teamId]', '/admin/pm/work-item-types', '/admin/pm/work-item-types/[typeId]', '/admin/pm/work-item-types/[typeId]/review-steps', '/admin/pm/labels', '/admin/pm/projects', '/admin/pm/project-templates', '/admin/pm/intake', '/admin/pm/recipient-lists', '/admin/pm/calendar-sync', '/admin/pm/chat', '/admin/pm/time-tracking', '/admin/pm/working-calendars', '/admin/pm/working-calendars/[teamId]', '/admin/pm/workload', '/admin/pm/files', '/admin/pm/ai-use', '/admin/pm/firms', '/admin/pm/guests', '/admin/pm/public-links', '/admin/pm/webhooks', '/admin/pm/webhooks/[webhookId]', '/admin/pm/import', '/admin/pm/import/[importId]', '/admin/pm/electrical-design', '/admin/pm/electrical-equipment'] as const;
    /** A built-in membership holding `moduleRole` in the PM module. */
    const withPmRole = (role: string, moduleRole: 'OWNER' | 'ADMIN' | 'MEMBER' | null) =>
        makeRequestContext(role, {
            tenantSlug: 'acme',
            membershipRole: role as RequestContext['role'],
            appPermissions: { ...getPermissionsForRole(role as never), ...pmPermissionsForRole(moduleRole) },
        });
    const renderAs = (route: (typeof PM_PAGES)[number] | '/admin/pm/export', ctx: RequestContext) => {
        currentCtx = ctx;
        return (PAGES[route] as PageFn)({
            params: Promise.resolve({ tenantSlug: 'acme', teamId: 'team-1', typeId: 'type-1', webhookId: 'webhook-1', importId: 'import-1' }),
            searchParams: Promise.resolve({}),
        });
    };

    test.each(PM_PAGES.flatMap((route) => ['READER', 'EDITOR', 'AUDITOR'].map((role) => [route, role] as const)))(
        '%s: a %s membership holding the module\'s ADMIN role gets the page, with the writes it may make',
        async (route, role) => {
            const el = await renderAs(route, withPmRole(role, 'ADMIN'));
            expect(el.type).not.toBe(ForbiddenPage);
            if (route === '/admin/pm/intake') {
                expect(el.props.affordances).toEqual({ view: true, triage: true, createItems: true, manage: true });
            } else if (route === '/admin/pm/recipient-lists') {
                // The workspace's lists, changed under `pm_admin.manage` (A12g2).
                expect(el.props).toMatchObject({ project: null, canManage: true });
            } else if (route === '/admin/pm/calendar-sync') {
                // `pm_integrations.manage` is the module's; Admin, Integrations is Platform's administrators' (A18c). Closed until the deployment opens it.
                expect(el.props).toMatchObject({ canManage: true, open: false, integrations: false });
            } else if (route === '/admin/pm/chat') {
                // `pm_integrations.manage`, and a signed-in person (A38d). Closed until the deployment opens Slack.
                expect(el.props).toMatchObject({ canManage: true, open: false, outcome: null });
            } else if (route === '/admin/pm/files') {
                // The limits and the switch are `pm_admin.manage` (A31c). Closed until the deployment opens attachments.
                expect(el.props).toMatchObject({ canManage: true, open: false });
            } else if (route === '/admin/pm/public-links' || route === '/admin/pm/guests') {
                // Whether the person may turn them on comes with the settings (8.4e, 8.4g). Open but in production, where a deployment says so.
                expect(el.props).toMatchObject({ open: true });
            } else if (route === '/admin/pm/firms') {
                // Whether the person may change them comes with the list (8.4h).
                expect(el.props).toEqual({ back: { smart: true } });
            } else if (route === '/admin/pm/ai-use') {
                // Read and never changed (8.1c).
                expect(el.props).toEqual({ back: { smart: true } });
            } else if (route === '/admin/pm/webhooks') {
                // `pm_integrations.manage`, which the module's Admins hold (A37d).
                expect(el.props).toMatchObject({ canManage: true });
            } else if (route === '/admin/pm/webhooks/[webhookId]') {
                expect(el.props).toMatchObject({ canManage: true, webhookId: 'webhook-1' });
            } else if (route === '/admin/pm/import') {
                // Running an import is `pm_admin.manage` and a person's (A39b). Closed until the deployment opens imports.
                expect(el.props).toMatchObject({ canImport: true, open: false });
            } else if (route === '/admin/pm/import/[importId]') {
                // What may be done to the import is asked where it is read (A39b).
                expect(el.props).toMatchObject({ importId: 'import-1', open: false });
            } else if (route === '/admin/pm/electrical-design' || route === '/admin/pm/electrical-equipment') {
                // Turning it on and off (A34e), and the library's changes (A34c), are `pm_admin.manage`.
                expect(el.props.canManage).toBe(true);
            } else if (route === '/admin/pm/time-tracking') {
                // The rates' section is `pm_time.rates`, which the module's Admins hold (A20c).
                expect(el.props.rates).toBe(true);
            } else if (route === '/admin/pm/workload') {
                // The default, anyone's capacity and time off: `pm_workload.manage`, which the module's Admins hold (A21c).
                expect(el.props).toMatchObject({ affordances: { view: true, recordOwnTimeOff: true, manage: true }, today: '2026-12-22' });
            } else if (route === '/admin/pm/project-templates') {
                expect(el.props.templates).toEqual({ manageItemTemplates: true, useProjectTemplates: true, manageProjectTemplates: true });
            } else {
                expect(el.props.affordances).toEqual({ manageWorkConfig: true, createProject: true, editProject: true, archiveProject: true, manageCustomFields: true });
            }
            if (route === '/admin/pm/projects') expect(el.props.rates).toBe(true);
            if (route === '/admin/pm/projects') expect(el.props.templates).toEqual({ manageItemTemplates: true, useProjectTemplates: true, manageProjectTemplates: true });
            // Workload's calendar opens on today in the workspace's zone, the one thing read on the server.
            expect(readsStarted()).toEqual(route === '/admin/pm/workload' ? ['getWorkloadToday'] : []);
        },
    );

    test.each(PM_PAGES.flatMap((route) => ['OWNER', 'ADMIN'].map((role) => [route, role] as const)))(
        "%s: an inflect %s whose module role is MEMBER is refused: the module's role decides, never inflect's",
        async (route, role) => {
            expectAdminForbidden(await renderAs(route, withPmRole(role, 'MEMBER')));
            expect(readsStarted()).toEqual([]);
        },
    );

    test.each(PM_PAGES)('%s: a confined membership is refused even holding the key', async (route) => {
        expectAdminForbidden(await renderAs(route, withPmRole('CLIENT', 'ADMIN')));
        expectAdminForbidden(await renderAs(route, withPmRole('EXTERNAL_AUDITOR', 'ADMIN')));
    });

    // On a key of its own, `pm.export` (8.3a): a private project is in the files, so the module's Admins do not hold it.
    test.each(['READER', 'EDITOR', 'AUDITOR'])("/admin/pm/export: a %s membership opens it holding the module's OWNER role, and not holding ADMIN", async (role) => {
        const el = await renderAs('/admin/pm/export', withPmRole(role, 'OWNER'));
        expect(el.type).not.toBe(ForbiddenPage);
        // Closed until the deployment lets exports out.
        expect(el.props).toMatchObject({ open: false });
        expectAdminForbidden(await renderAs('/admin/pm/export', withPmRole(role, 'ADMIN')));
        expectAdminForbidden(await renderAs('/admin/pm/export', withPmRole('CLIENT', 'OWNER')));
        expect(readsStarted()).toEqual([]);
    });

    test('/admin/pm/export, while the module may only be read: says that, to whoever the page is for, and to nobody else', async () => {
        const lapsed = (role: string, moduleRole: 'OWNER' | 'ADMIN' | 'MEMBER' | null) => {
            const ctx = withPmRole(role, moduleRole);
            currentMembership = { role, customRole: null, moduleRoles: moduleRole ? [{ module: 'PM', role: moduleRole }] : [] };
            return { ...ctx, moduleRoles: { PM: moduleRole }, heldModules: ['PM'], readOnlyModules: ['PM'], appPermissions: withHeldModules(ctx.appPermissions, ['PM'], ['PM']) } as RequestContext;
        };
        const el = await renderAs('/admin/pm/export', lapsed('READER', 'OWNER'));
        expect(el.type).toBe(ForbiddenPage);
        expect(el.props).toEqual({ title: 'Closed for now', message: 'Islestone can be read but not changed for now, and this page needs more than that. It opens again once the module is back in full use.' });
        expectAdminForbidden(await renderAs('/admin/pm/export', lapsed('CLIENT', 'OWNER')));
        // The page is the module's Owner's: for these it does not open again.
        for (const moduleRole of ['ADMIN', 'MEMBER', null] as const) expectAdminForbidden(await renderAs('/admin/pm/export', lapsed('READER', moduleRole)));
        // The settings that are only read stay open.
        expect((await renderAs('/admin/pm/teams', lapsed('READER', 'OWNER'))).type).not.toBe(ForbiddenPage);
        expect(readsStarted()).toEqual([]);
    });

    test.each(['/admin/pm/teams/[teamId]', '/admin/pm/working-calendars/[teamId]'] as const)('%s: a team\'s page names the team in the URL', async (route) => {
        const el = await renderAs(route, withPmRole('READER', 'ADMIN'));
        expect(el.props.teamId).toBe('team-1');
    });

    test.each(['/admin/pm/work-item-types/[typeId]', '/admin/pm/work-item-types/[typeId]/review-steps'] as const)("%s: a type's page names the type in the URL", async (route) => {
        const el = await renderAs(route, withPmRole('READER', 'ADMIN'));
        expect(el.props.typeId).toBe('type-1');
    });
});

describe('CRM pipeline stages — the sales manager key (P04.2c)', () => {
    test.each(['EDITOR', 'AUDITOR', 'AI_ADMIN'])('a %s gets the forbidden page and no pipeline is read', async (role) => {
        expectAdminForbidden(await render('/admin/crm', role));
        expect(reads.listCrmPipelines).not.toHaveBeenCalled();
    });

    test('an ADMIN whose custom role withholds crm.team_manage gets the forbidden page', async () => {
        const base = getPermissionsForRole('ADMIN');
        currentCtx = makeRequestContext('ADMIN', {
            tenantSlug: 'acme',
            membershipRole: 'ADMIN',
            appPermissions: { ...base, crm: { ...base.crm, team_manage: false } },
        });
        const el = await (CrmPipelineSettingsPage as unknown as PageFn)({
            params: Promise.resolve({ tenantSlug: 'acme' }),
            searchParams: Promise.resolve({}),
        });
        expectAdminForbidden(el);
        expect(reads.listCrmPipelines).not.toHaveBeenCalled();
    });

    test.each(['ADMIN', 'OWNER'])('an %s reads the pipelines once and gets the page', async (role) => {
        const el = await render('/admin/crm', role);
        expect(el.type).not.toBe(ForbiddenPage);
        expect(reads.listCrmPipelines).toHaveBeenCalledTimes(1);
    });
});

describe('the settings of CRM and ERP, while the module may only be read', () => {
    /** An ADMIN of a workspace whose plan has lapsed, by the built-in role or by a custom role that leaves `without` out. */
    const lapsed = (without?: { domain: 'crm' | 'erp_accounting' | 'admin'; key: string }) => {
        const own = getPermissionsForRole('ADMIN') as unknown as Record<string, Record<string, boolean>>;
        const permissionsJson = without ? { ...own, [without.domain]: { ...own[without.domain], [without.key]: false } } : null;
        currentMembership = { role: 'ADMIN', customRole: permissionsJson && { baseRole: 'ADMIN', permissionsJson }, moduleRoles: [], restrictedAccess: [] };
        const held = ['CRM', 'ERP'] as const;
        const set = permissionsForMembership(currentMembership as Parameters<typeof permissionsForMembership>[0]);
        return makeRequestContext('ADMIN', { tenantSlug: 'acme', membershipRole: 'ADMIN', heldModules: [...held], readOnlyModules: [...held], appPermissions: withHeldModules(set, held, held) });
    };
    const renderAs = (route: string, ctx: RequestContext) => {
        currentCtx = ctx;
        return (PAGES[route] as PageFn)({ params: Promise.resolve({ tenantSlug: 'acme' }), searchParams: Promise.resolve({}) });
    };

    test.each([
        ['/admin/crm', 'CRM', { domain: 'crm', key: 'team_manage' }],
        ['/admin/crm/accounting', 'CRM', { domain: 'crm', key: 'finance_review' }],
        ['/admin/erp', 'ERP', { domain: 'erp_accounting', key: 'accounting_approve' }],
    ] as const)('%s: says that %s opens again only to somebody whose role opens the page then', async (route, name, withheld) => {
        const el = await renderAs(route, lapsed());
        expect(el.props).toEqual({ title: 'Closed for now', message: `${name} can be read but not changed for now, and this page needs more than that. It opens again once the module is back in full use.` });
        // Their custom role withholds what the page asks: it stays closed to them with a plan too.
        expectAdminForbidden(await renderAs(route, lapsed(withheld)));
        expectAdminForbidden(await renderAs(route, lapsed({ domain: 'admin', key: 'view' })));
        expect(readsStarted()).toEqual([]);
    });
});

describe('CRM products and quote settings — the sales manager key (P06.3d)', () => {
    const CRM_SETTINGS_PAGES = ['/admin/crm/products', '/admin/crm/quote-settings', '/admin/crm/order-settings', '/admin/crm/stock'] as const;

    test.each(CRM_SETTINGS_PAGES.flatMap((route) => ['EDITOR', 'AUDITOR', 'AI_ADMIN'].map((role) => [route, role])))(
        '%s: a %s gets the forbidden page and nothing is read',
        async (route, role) => {
            expectAdminForbidden(await render(route, role));
            expect(readsStarted()).toEqual([]);
        },
    );

    test.each(['ADMIN', 'OWNER'])('an %s reads the catalogue and the default tax rate, and gets the page', async (role) => {
        const el = await render('/admin/crm/products', role, { retired: 'include', q: ' Survey ' });
        expect(el.type).not.toBe(ForbiddenPage);
        expect(el.props.initialPath).toBe('/crm/products?includeRetired=true&q=Survey&limit=100');
        expect(el.props.initialFilters).toEqual({ retired: 'include', q: 'Survey' });
        expect(el.props.defaultTaxRatePercent).toBe('20');
        expect(reads.listCrmProducts).toHaveBeenCalledTimes(1);
    });

    test.each(['ADMIN', 'OWNER'])('an %s reads the quote settings once and gets the page', async (role) => {
        const el = await render('/admin/crm/quote-settings', role);
        expect(el.type).not.toBe(ForbiddenPage);
        expect(reads.getCrmQuoteSettings).toHaveBeenCalledTimes(1);
    });

    test.each(['ADMIN', 'OWNER'])('an %s reads the order policy once and gets the page with its open orders', async (role) => {
        const el = await render('/admin/crm/order-settings', role);
        expect(el.type).not.toBe(ForbiddenPage);
        expect(reads.getCrmOrderSettings).toHaveBeenCalledTimes(1);
        const client = find(el, OrderSettingsClient);
        expect(client?.props.initial).toEqual({ orderPolicy: 'DIRECT', version: 1, updatedAt: '2026-12-01T00:00:00.000Z', openOrders: 2 });
        expect(client?.props.ordersHref).toBe('/t/acme/crm/orders');
    });

    test.each(['ADMIN', 'OWNER'])('an %s reads the stock connections once and gets the page', async (role) => {
        const el = await render('/admin/crm/stock', role);
        expect(el.type).not.toBe(ForbiddenPage);
        expect(reads.listCrmStockConnections).toHaveBeenCalledTimes(1);
    });
});

describe('ERP approvals — the approver key (P16.H, P20)', () => {
    test.each(['EDITOR', 'AUDITOR', 'AI_ADMIN'])('a %s gets the forbidden page and nothing is read', async (role) => {
        expectAdminForbidden(await render('/admin/erp', role));
        expect(readsStarted()).toEqual([]);
    });

    test('an ADMIN whose custom role withholds erp_accounting.accounting_approve gets the forbidden page', async () => {
        const base = getPermissionsForRole('ADMIN');
        currentCtx = makeRequestContext('ADMIN', {
            tenantSlug: 'acme',
            membershipRole: 'ADMIN',
            appPermissions: { ...base, erp_accounting: { ...base.erp_accounting, accounting_approve: false } },
        });
        const el = await (ErpApprovalsPage as unknown as PageFn)({
            params: Promise.resolve({ tenantSlug: 'acme' }),
            searchParams: Promise.resolve({}),
        });
        expectAdminForbidden(el);
        expect(reads.getErpCorrectionApproval).not.toHaveBeenCalled();
        expect(reads.getErpBankApprovalSetting).not.toHaveBeenCalled();
    });

    test.each(['ADMIN', 'OWNER'])('an %s reads each setting once and gets both on the page', async (role) => {
        const el = await render('/admin/erp', role);
        expect(el.type).not.toBe(ForbiddenPage);
        expect(reads.getErpCorrectionApproval).toHaveBeenCalledTimes(1);
        expect(find(el, CorrectionApprovalClient)?.props.initial).toEqual({ required: false, turnedOnAt: null, approvers: 2, approversWanted: 3 });
        expect(reads.getErpBankApprovalSetting).toHaveBeenCalledTimes(1);
        // Only what the card shows: who changed it stays on the server.
        expect(find(el, BankMatchApprovalCard)?.props.initial).toEqual({ onePersonMayDecide: true, version: 2 });
    });
});

describe('CRM accounting connections — the finance key (P07.2b)', () => {
    test.each(['EDITOR', 'AUDITOR', 'AI_ADMIN'])('a %s gets the forbidden page and nothing is read', async (role) => {
        expectAdminForbidden(await render('/admin/crm/accounting', role));
        expect(readsStarted()).toEqual([]);
    });

    test('an ADMIN whose custom role withholds crm.finance_review gets the forbidden page', async () => {
        const base = getPermissionsForRole('ADMIN');
        currentCtx = makeRequestContext('ADMIN', {
            tenantSlug: 'acme',
            membershipRole: 'ADMIN',
            appPermissions: { ...base, crm: { ...base.crm, finance_review: false } },
        });
        const el = await (CrmAccountingSettingsPage as unknown as PageFn)({
            params: Promise.resolve({ tenantSlug: 'acme' }),
            searchParams: Promise.resolve({}),
        });
        expectAdminForbidden(el);
        expect(reads.listCrmAccountingConnections).not.toHaveBeenCalled();
    });

    test.each(['ADMIN', 'OWNER'])('an %s reads every connection, stopped ones too, and gets the page', async (role) => {
        const el = await render('/admin/crm/accounting', role);
        expect(el.type).not.toBe(ForbiddenPage);
        expect(reads.listCrmAccountingConnections).toHaveBeenCalledTimes(1);
        expect(reads.listCrmAccountingConnections.mock.calls[0][1]).toEqual({ includeDisabled: true });
    });
});

describe('CRM mailbox and calendar connections — the sales manager key (P08.1b)', () => {
    test.each(['EDITOR', 'AUDITOR', 'AI_ADMIN'])('a %s gets the forbidden page and nothing is read', async (role) => {
        expectAdminForbidden(await render('/admin/crm/channels', role));
        expect(readsStarted()).toEqual([]);
    });

    test('an ADMIN whose custom role withholds crm.team_manage gets the forbidden page', async () => {
        const base = getPermissionsForRole('ADMIN');
        currentCtx = makeRequestContext('ADMIN', {
            tenantSlug: 'acme',
            membershipRole: 'ADMIN',
            appPermissions: { ...base, crm: { ...base.crm, team_manage: false } },
        });
        const el = await (CrmChannelSettingsPage as unknown as PageFn)({
            params: Promise.resolve({ tenantSlug: 'acme' }),
            searchParams: Promise.resolve({}),
        });
        expectAdminForbidden(el);
        expect(reads.listCrmChannelConnections).not.toHaveBeenCalled();
    });

    test.each(['ADMIN', 'OWNER'])('an %s reads every connection, revoked ones too, and gets the page', async (role) => {
        const el = await render('/admin/crm/channels', role);
        expect(el.type).not.toBe(ForbiddenPage);
        expect(reads.listCrmChannelConnections).toHaveBeenCalledTimes(1);
        expect(reads.listCrmChannelConnections.mock.calls[0][1]).toEqual({ includeRevoked: true });
    });
});

describe('CRM booking schedules — the sales manager key (P08.3c)', () => {
    test.each(['EDITOR', 'AUDITOR', 'AI_ADMIN'])('a %s gets the forbidden page and nothing is read', async (role) => {
        expectAdminForbidden(await render('/admin/crm/booking-schedules', role));
        expect(readsStarted()).toEqual([]);
    });

    test('an ADMIN whose custom role withholds crm.team_manage gets the forbidden page', async () => {
        const base = getPermissionsForRole('ADMIN');
        currentCtx = makeRequestContext('ADMIN', {
            tenantSlug: 'acme',
            membershipRole: 'ADMIN',
            appPermissions: { ...base, crm: { ...base.crm, team_manage: false } },
        });
        const el = await (CrmBookingScheduleSettingsPage as unknown as PageFn)({
            params: Promise.resolve({ tenantSlug: 'acme' }),
            searchParams: Promise.resolve({}),
        });
        expectAdminForbidden(el);
        expect(reads.listCrmBookingSchedules).not.toHaveBeenCalled();
    });

    test.each(['ADMIN', 'OWNER'])('an %s reads every schedule, paused and archived ones too, and the live calendars', async (role) => {
        const el = await render('/admin/crm/booking-schedules', role);
        expect(el.type).not.toBe(ForbiddenPage);
        expect(reads.listCrmBookingSchedules).toHaveBeenCalledTimes(1);
        expect(reads.listCrmBookingSchedules.mock.calls[0][1]).toEqual({ includeInactive: true });
        expect(reads.listCrmChannelConnections.mock.calls[0][1]).toEqual({ includeRevoked: false });
    });
});

describe('CRM delivery-note templates — the sales manager key (P10.3b)', () => {
    test.each(['EDITOR', 'AUDITOR', 'AI_ADMIN'])('a %s gets the forbidden page and nothing is read', async (role) => {
        expectAdminForbidden(await render('/admin/crm/delivery-notes', role));
        expect(readsStarted()).toEqual([]);
    });

    test('an ADMIN whose custom role withholds crm.team_manage gets the forbidden page', async () => {
        const base = getPermissionsForRole('ADMIN');
        currentCtx = makeRequestContext('ADMIN', {
            tenantSlug: 'acme',
            membershipRole: 'ADMIN',
            appPermissions: { ...base, crm: { ...base.crm, team_manage: false } },
        });
        const el = await (CrmDeliveryNoteSettingsPage as unknown as PageFn)({
            params: Promise.resolve({ tenantSlug: 'acme' }),
            searchParams: Promise.resolve({}),
        });
        expectAdminForbidden(el);
        expect(reads.listCrmDeliveryNoteTemplates).not.toHaveBeenCalled();
    });

    test.each(['ADMIN', 'OWNER'])('an %s reads the templates once and gets the page', async (role) => {
        const el = await render('/admin/crm/delivery-notes', role);
        expect(el.type).not.toBe(ForbiddenPage);
        expect(reads.listCrmDeliveryNoteTemplates).toHaveBeenCalledTimes(1);
        expect(find(el, DeliveryNoteTemplatesClient)?.props.initial).toEqual({ templates: [] });
    });
});

describe('CRM rules — the sales manager key (P11.3a2)', () => {
    test.each(['EDITOR', 'AUDITOR', 'AI_ADMIN'])('a %s gets the forbidden page and nothing is read', async (role) => {
        expectAdminForbidden(await render('/admin/crm/automation-rules', role));
        expect(readsStarted()).toEqual([]);
    });

    test('an ADMIN whose custom role withholds crm.team_manage gets the forbidden page', async () => {
        const base = getPermissionsForRole('ADMIN');
        currentCtx = makeRequestContext('ADMIN', {
            tenantSlug: 'acme',
            membershipRole: 'ADMIN',
            appPermissions: { ...base, crm: { ...base.crm, team_manage: false } },
        });
        const el = await (CrmAutomationRulesPage as unknown as PageFn)({
            params: Promise.resolve({ tenantSlug: 'acme' }),
            searchParams: Promise.resolve({}),
        });
        expectAdminForbidden(el);
        expect(reads.listCrmAutomationRules).not.toHaveBeenCalled();
    });

    test.each(['ADMIN', 'OWNER'])('an %s reads every rule, archived ones too, and the pipelines', async (role) => {
        const el = await render('/admin/crm/automation-rules', role);
        expect(el.type).not.toBe(ForbiddenPage);
        expect(reads.listCrmAutomationRules).toHaveBeenCalledTimes(1);
        expect(reads.listCrmAutomationRules.mock.calls[0][1]).toEqual({ includeArchived: true });
        expect(reads.listCrmPipelines).toHaveBeenCalledTimes(1);
        expect(find(el, AutomationRulesClient)?.props.initial).toEqual({ rules: [] });
    });
});

describe('agent builder — the register key, behind the profile switch (P11.3c2b)', () => {
    test.each(['EDITOR', 'AUDITOR', 'AI_ADMIN'])('a %s gets the forbidden page and nothing is read', async (role) => {
        expectAdminForbidden(await render('/admin/agent-builder', role));
        expect(readsStarted()).toEqual([]);
    });

    test('an ADMIN whose custom role withholds admin.agent_registry gets the forbidden page', async () => {
        const base = getPermissionsForRole('ADMIN');
        currentCtx = makeRequestContext('ADMIN', {
            tenantSlug: 'acme',
            membershipRole: 'ADMIN',
            appPermissions: { ...base, admin: { ...base.admin, agent_registry: false } },
        });
        const el = await (AgentBuilderPage as unknown as PageFn)({
            params: Promise.resolve({ tenantSlug: 'acme' }),
            searchParams: Promise.resolve({}),
        });
        expectAdminForbidden(el);
        expect(readsStarted()).toEqual([]);
    });

    test('with agent profiles off for the workspace the page is not found, and the builder is not read', async () => {
        reads.agentProfilesOn.mockResolvedValueOnce(false);
        await expect(render('/admin/agent-builder', 'OWNER')).rejects.toThrow();
        expect(reads.agentProfilesOn).toHaveBeenCalledWith('acme');
        expect(reads.getAgentBuilder).not.toHaveBeenCalled();
    });

    test.each(['ADMIN', 'OWNER'])('an %s reads the builder once and gets the page', async (role) => {
        const el = await render('/admin/agent-builder', role);
        expect(el.type).not.toBe(ForbiddenPage);
        expect(reads.getAgentBuilder).toHaveBeenCalledTimes(1);
        expect(find(el, AgentBuilderClient)?.props.initial).toEqual({ tools: [], templates: [], agents: [], truncated: false });
    });
});

describe('CRM rule templates — the sales manager key (P11.3b2)', () => {
    test.each(['EDITOR', 'AUDITOR', 'AI_ADMIN'])('a %s gets the forbidden page and nothing is read', async (role) => {
        expectAdminForbidden(await render('/admin/crm/rule-templates', role));
        expect(readsStarted()).toEqual([]);
    });

    test('an ADMIN whose custom role withholds crm.team_manage gets the forbidden page', async () => {
        const base = getPermissionsForRole('ADMIN');
        currentCtx = makeRequestContext('ADMIN', {
            tenantSlug: 'acme',
            membershipRole: 'ADMIN',
            appPermissions: { ...base, crm: { ...base.crm, team_manage: false } },
        });
        const el = await (CrmRuleTemplatesPage as unknown as PageFn)({
            params: Promise.resolve({ tenantSlug: 'acme' }),
            searchParams: Promise.resolve({}),
        });
        expectAdminForbidden(el);
        expect(reads.listCrmRuleTemplatesForWorkspace).not.toHaveBeenCalled();
    });

    test.each(['ADMIN', 'OWNER'])('an %s reads the templates once and gets the page', async (role) => {
        const el = await render('/admin/crm/rule-templates', role);
        expect(el.type).not.toBe(ForbiddenPage);
        expect(reads.listCrmRuleTemplatesForWorkspace).toHaveBeenCalledTimes(1);
        expect(find(el, RuleTemplatesClient)?.props.initial).toEqual({ templates: [] });
    });
});

describe('CRM record handover — the sales manager key (owner decision, 2027-01-01)', () => {
    test.each(['EDITOR', 'AUDITOR', 'AI_ADMIN'])('a %s gets the forbidden page and nothing is read', async (role) => {
        expectAdminForbidden(await render('/admin/crm/record-handover', role));
        expect(readsStarted()).toEqual([]);
    });

    test('an ADMIN whose custom role withholds crm.team_manage gets the forbidden page', async () => {
        const base = getPermissionsForRole('ADMIN');
        currentCtx = makeRequestContext('ADMIN', {
            tenantSlug: 'acme',
            membershipRole: 'ADMIN',
            appPermissions: { ...base, crm: { ...base.crm, team_manage: false } },
        });
        const el = await (CrmRecordHandoverPage as unknown as PageFn)({
            params: Promise.resolve({ tenantSlug: 'acme' }),
            searchParams: Promise.resolve({}),
        });
        expectAdminForbidden(el);
        expect(reads.listCrmDepartedOwners).not.toHaveBeenCalled();
    });

    test.each(['ADMIN', 'OWNER'])('an %s reads the former owners once and gets the page', async (role) => {
        const el = await render('/admin/crm/record-handover', role);
        expect(el.type).not.toBe(ForbiddenPage);
        expect(reads.listCrmDepartedOwners).toHaveBeenCalledTimes(1);
        expect(find(el, RecordHandoverClient)?.props.initial).toEqual({ owners: [], truncated: false });
    });
});

describe('the gated pages here are the gated pages there', () => {
    test('PAGES covers every row of ADMIN_PAGE_REQUIREMENTS', () => {
        expect(Object.keys(PAGES).sort()).toEqual(Object.keys(ADMIN_PAGE_REQUIREMENTS).sort());
    });
});

describe('the admin index offers Modules to Owners only (#4819)', () => {
    /** Whether any element in the tree carries this `id` prop. */
    function hasId(el: unknown, id: string): boolean {
        if (!el || typeof el !== 'object') return false;
        if (Array.isArray(el)) return el.some((child) => hasId(child, id));
        const node = el as Element;
        if (node.props?.id === id) return true;
        return hasId(node.props?.children, id);
    }

    test('an OWNER sees the Modules button', async () => {
        const el = await render('/admin', 'OWNER');
        expect(hasId(el, 'modules-pill-btn')).toBe(true);
        expect(hasId(el, 'ai-features-pill-btn')).toBe(true);
    });

    test('an ADMIN does not: the page behind it is Owner-only', async () => {
        const el = await render('/admin', 'ADMIN');
        expect(hasId(el, 'modules-pill-btn')).toBe(false);
        // The rest of the index is unchanged for an Admin.
        expect(hasId(el, 'ai-features-pill-btn')).toBe(true);
        expect(hasId(el, 'billing-pill-btn')).toBe(true);
    });
});

describe('the admin index offers the Sandbox runtime page (#4813)', () => {
    /** The element in the tree that carries this `id` prop, if any. */
    function byId(el: unknown, id: string): { props: Record<string, unknown> } | null {
        if (!el || typeof el !== 'object') return null;
        if (Array.isArray(el)) {
            for (const child of el) {
                const hit = byId(child, id);
                if (hit) return hit;
            }
            return null;
        }
        const node = el as { props?: Record<string, unknown> };
        if (node.props?.id === id) return node as { props: Record<string, unknown> };
        return byId(node.props?.children, id);
    }

    test.each(['ADMIN', 'OWNER'])('an %s gets a button for it, which opens it', async (role) => {
        const el = await render('/admin', role);
        const pill = byId(el, 'sandbox-runtime-pill-btn');
        expect(pill).not.toBeNull();
        expect(String(pill!.props.href)).toMatch(/\/admin\/sandbox-runtime$/);
    });
});

describe('the notes vault, and the way to it', () => {
    /** The ids of the landing page's buttons. */
    const ids = (el: unknown): unknown[] => {
        if (!el || typeof el !== 'object') return [];
        if (Array.isArray(el)) return el.flatMap(ids);
        const { props } = el as Element;
        return props ? [props.id, ...ids(props.children)] : [];
    };
    const closed = { searchable: false, why: 'NOTES_NOT_MEASURED' };

    test.each([
        ['search does not cover notes and there is no vault', { search: closed, vault: null }, false],
        ['search covers notes', { search: { searchable: true }, vault: null }, true],
        ['there is a vault nobody can search', { search: closed, vault: { notes: 3 } }, true],
    ])('%s: the button is offered = %s', async (_when, view, offered) => {
        reads.readNotesVault.mockResolvedValueOnce(view);
        expect(ids(await render('/admin', 'ADMIN')).includes('notes-vault-pill-btn')).toBe(offered);
    });

    test('an ADMIN gets the page with what the vault holds, dates as text', async () => {
        const finishedAt = new Date('2026-12-20T10:00:00Z');
        reads.readNotesVault.mockResolvedValueOnce({ search: closed, vault: { lastImport: { finishedAt, choice: null } } });
        const el = await render('/admin/notes-vault', 'ADMIN');
        expect(el.props.initial).toEqual({ search: closed, vault: { lastImport: { finishedAt: finishedAt.toISOString(), choice: null } } });
    });

    test('admin.view without admin.manage reads no vault, on the page or on the landing page', async () => {
        const set = getPermissionsForRole('ADMIN');
        const ctx = makeRequestContext('ADMIN', {
            tenantSlug: 'acme',
            membershipRole: 'ADMIN',
            appPermissions: { ...set, admin: { ...set.admin, manage: false } },
        });
        const args = { params: Promise.resolve({ tenantSlug: 'acme' }), searchParams: Promise.resolve({}) };
        currentCtx = ctx;
        expectAdminForbidden(await (PAGES['/admin/notes-vault'] as PageFn)(args));
        currentCtx = ctx;
        expect(ids(await (PAGES['/admin'] as PageFn)(args))).not.toContain('notes-vault-pill-btn');
        expect(reads.readNotesVault).not.toHaveBeenCalled();
    });
});
