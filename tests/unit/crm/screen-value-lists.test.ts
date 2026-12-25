/**
 * The CRM screens' lists of statuses, visibilities and disqualify reasons
 * (Inflect Business P03.2b) are the server's, value for value, so no screen
 * offers a value the API refuses, or leaves one out. The screens keep their
 * own copies because a client module may not import the usecases.
 */
import { CrmAccountStatus, CrmDealLostReason, CrmLeadStatus, CrmRecordVisibility, CrmStageKind } from '@prisma/client';
import { CRM_DISQUALIFY_REASONS, CRM_OPEN_LEAD_STATUSES } from '@/app-layer/usecases/crm/leads';
import {
    CRM_ACCOUNT_STATUSES,
    CRM_DISQUALIFY_REASON_VALUES,
    CRM_LEAD_STATUSES,
    type CrmVisibilityValue,
} from '@/app/t/[tenantSlug]/(app)/crm/_shared/crm-ui';
import { CRM_DEAL_LOST_REASONS } from '@/app-layer/usecases/crm/deal-moves';
import { CRM_DEAL_LOST_REASONS as SCREEN_LOST_REASONS, STAGE_KIND_VARIANT } from '@/app/t/[tenantSlug]/(app)/crm/deals/deal-ui';
import { CRM_TASK_STATUSES } from '@/app-layer/usecases/crm/tasks';
import { CRM_TASK_VIEW_VALUES } from '@/app-layer/schemas/crm/task.schemas';
import { TASK_BOARD_COLUMNS, TASK_STATUS_VARIANT, TASK_WHEN_VALUES } from '@/app/t/[tenantSlug]/(app)/crm/tasks/task-ui';
import { CrmQuoteRevisionStatus } from '@prisma/client';
import { QUOTE_ACCEPTANCE_METHODS, QUOTE_DECLINE_REASONS, QUOTE_RETURN_REASONS } from '@/lib/crm/quote-approval';
import { CRM_QUOTE_PRESENTATION_CHANNELS } from '@/app-layer/usecases/crm/quote-presentations';
import { CRM_QUOTE_DOCUMENT_LOCALE_VALUES } from '@/app-layer/schemas/crm/quote.schemas';
import {
    QUOTE_ACCEPTANCE_METHOD_VALUES,
    QUOTE_DECLINE_REASON_VALUES,
    QUOTE_DOCUMENT_LOCALES,
    QUOTE_PRESENTATION_CHANNEL_VALUES,
    QUOTE_RETURN_REASON_VALUES,
    QUOTE_STATUSES,
    QUOTE_STATUS_VARIANT,
} from '@/app/t/[tenantSlug]/(app)/crm/quotes/quote-ui';
import { CRM_INVOICE_INTENT_HOLD_REASONS } from '@/app-layer/usecases/crm/invoice-intents';
import { CrmMailReplyStatus, CrmMailThreadStatus } from '@prisma/client';
import { CRM_MAIL_THREAD_VIEWS } from '@/app-layer/usecases/crm/mail-threads';
import { CrmBookingScheduleStatus, CrmBookingStatus } from '@prisma/client';
import { CrmOrderPolicy, CrmSalesOrderStatus } from '@prisma/client';
import {
    CRM_ORDER_CANCEL_REASON_VALUES,
    CRM_ORDER_CONFIRMATION_CHANNEL_VALUES,
    CRM_ORDER_POLICY_VALUES,
} from '@/app-layer/schemas/crm/order.schemas';
import { CRM_ORDER_NOTE_MAX, CRM_ORDER_REFERENCE_MAX } from '@/app-layer/usecases/crm/orders';
import {
    ORDER_CANCEL_REASON_VALUES,
    ORDER_CHANNEL_VALUES,
    ORDER_NOTE_MAX,
    ORDER_REFERENCE_MAX,
    ORDER_STATUS_VALUES,
    ORDER_STATUS_VARIANT,
} from '@/app/t/[tenantSlug]/(app)/crm/orders/order-ui';
import { ORDER_POLICY_VALUES } from '@/app/t/[tenantSlug]/(app)/admin/crm/order-settings/order-settings-ui';
import { CrmStockProvider } from '@prisma/client';
import { CRM_STOCK_LABEL_MAX, CRM_STOCK_READ_OUTCOMES } from '@/app-layer/usecases/crm/stock-connections';
import { CRM_STOCK_LINE_STATES } from '@/lib/crm/stock/availability';
import { CRM_STOCK_PROVIDERS, CRM_STOCK_PROVIDER_NOT_BUILT } from '@/lib/crm/stock/contract';
import { CRM_STOCK_REFUSAL_REASONS } from '@/lib/crm/stock/movements';
import { STOCK_LINE_STATE_VARIANT } from '@/lib/crm/stock/screens';
import { STOCK_REFRESH_OUTCOME_VALUES } from '@/app/t/[tenantSlug]/(app)/crm/orders/order-ui';
import { STOCK_LABEL_MAX, STOCK_PROVIDER_VALUES } from '@/app/t/[tenantSlug]/(app)/admin/crm/stock/stock-settings-ui';
import enMessages from '../../../messages/en.json';
import bgMessages from '../../../messages/bg.json';
import { CRM_BOOKING_CANCEL_REASONS, CRM_BOOKING_OUTCOMES } from '@/app-layer/usecases/crm/bookings';
import { CRM_BOOKING_SCHEDULE_LABEL_MAX, CRM_BOOKING_SCHEDULE_NUMBERS } from '@/app-layer/usecases/crm/booking-schedules';
import { CRM_BOOKING_STATUS_VALUES } from '@/app-layer/schemas/crm/booking.schemas';
import { BOOKING_CLOSED_DATES_MAX, BOOKING_WEEKLY_WINDOWS_MAX } from '@/lib/crm/booking-slots';
import {
    CrmCampaignStatus,
    CrmMarketingRecordStatus,
    CrmSubscriptionSource,
    CrmSubscriptionStatus,
    CrmSuppressionKind,
    CrmSuppressionSource,
} from '@prisma/client';
import { CRM_SUPPRESSION_CODES, CRM_SUPPRESSION_LIFT_CODES, CRM_SUPPRESSION_MANUAL_CODES } from '@/lib/crm/marketing-audience';
import { CRM_CAMPAIGN_CANCEL_CODES, CRM_CAMPAIGN_PAUSE_CODES, CRM_CAMPAIGN_RETURN_CODES } from '@/lib/crm/campaign-lifecycle';
import { CRM_CAMPAIGN_LANGUAGES } from '@/lib/crm/campaign-template';
import {
    CAMPAIGN_CANCEL_CODES,
    CAMPAIGN_LANGUAGES,
    CAMPAIGN_PAUSE_CODES,
    CAMPAIGN_RETURN_CODES,
    CAMPAIGN_STATUS_VALUES,
    CAMPAIGN_STATUS_VARIANT,
    CRM_ACCOUNT_STATUSES as SCREEN_SEGMENT_ACCOUNT_STATUSES,
    MARKETING_RECORD_STATUS_VALUES,
    RECORD_STATUS_VARIANT,
    SUBSCRIPTION_SOURCE_VALUES,
    SUBSCRIPTION_STATUS_VALUES,
    SUPPRESSION_KIND_VALUES,
    SUPPRESSION_KIND_VARIANT,
    SUPPRESSION_LIFT_CODES,
    SUPPRESSION_MANUAL_CODES,
    SUPPRESSION_SOURCE_VALUES,
} from '@/app/t/[tenantSlug]/(app)/crm/marketing/marketing-ui';
import {
    BOOKING_CANCEL_REASONS,
    BOOKING_OUTCOMES,
    BOOKING_STATUS_VALUES,
    BOOKING_STATUS_VARIANT,
} from '@/app/t/[tenantSlug]/(app)/crm/bookings/bookings-ui';
import {
    CLOSED_DATES_MAX,
    SCHEDULE_LABEL_MAX,
    SCHEDULE_NUMBERS,
    SCHEDULE_STATUS_VARIANT,
    WEEKLY_WINDOWS_MAX,
} from '@/app/t/[tenantSlug]/(app)/admin/crm/booking-schedules/booking-schedule-ui';
import { CRM_MAIL_REPLY_OUTCOME_CODES } from '@/app-layer/usecases/crm/mail-replies';
import {
    CRM_MAIL_REPLY_OUTCOME_VALUES,
    INBOX_VIEW_VALUES,
    MAIL_REPLY_STATUS_VARIANT,
    MAIL_THREAD_STATUS_VARIANT,
} from '@/app/t/[tenantSlug]/(app)/crm/inbox/inbox-ui';
import { CRM_INVOICE_INTENT_HOLD_REASON_VALUES, CRM_INVOICE_INTENT_STATUS_VALUES } from '@/app-layer/schemas/crm/invoice-intent.schemas';
import {
    CONFIRM_REASON_VALUES,
    DISMISS_REASON_VALUES,
    HANDOFF_EXCLUSION_VALUES,
    INTENT_HOLD_REASON_VALUES,
    INTENT_STATUS_VALUES,
    INTENT_STATUS_VARIANT,
    LINK_STATE_VALUES,
    LINK_STATE_VARIANT,
    REVIEW_REASON_VALUES,
} from '@/app/t/[tenantSlug]/(app)/crm/finance/finance-ui';
import { CrmInvoiceLinkState } from '@prisma/client';
import { CRM_INVOICE_HANDOFF_EXCLUSIONS } from '@/app-layer/usecases/crm/invoice-handoffs';
import {
    CRM_INVOICE_CONFIRM_REASONS,
    CRM_INVOICE_DISMISS_REASONS,
    CRM_INVOICE_REVIEW_REASONS,
} from '@/app-layer/usecases/crm/invoice-links';

import { DELIVERY_TEMPLATE_LABEL_MAX, FULFILMENT_STATUS_VALUES } from '@/lib/crm/delivery-note/screens';
import { CRM_CONFIRMED_ORDER_STATUSES } from '@/app-layer/usecases/crm/order-policy';
import { CRM_DELIVERY_TEMPLATE_LABEL_MAX } from '@/app-layer/usecases/crm/delivery-note-templates';

describe("the CRM screens' value lists are the server's", () => {
    it('account statuses', () => {
        expect([...CRM_ACCOUNT_STATUSES]).toEqual(Object.values(CrmAccountStatus));
    });

    it('lead statuses', () => {
        expect([...CRM_LEAD_STATUSES]).toEqual(Object.values(CrmLeadStatus));
    });

    it('visibilities', () => {
        const visibilities: readonly CrmVisibilityValue[] = ['TEAM', 'PRIVATE'];
        expect([...visibilities]).toEqual(Object.values(CrmRecordVisibility));
    });

    it('disqualify reasons', () => {
        expect([...CRM_DISQUALIFY_REASON_VALUES]).toEqual([...CRM_DISQUALIFY_REASONS]);
    });

    it('deal lost reasons (P04.3)', () => {
        expect([...SCREEN_LOST_REASONS]).toEqual([...CRM_DEAL_LOST_REASONS]);
        expect([...SCREEN_LOST_REASONS]).toEqual(Object.values(CrmDealLostReason));
    });

    it('stage kinds (P04.3)', () => {
        expect(Object.keys(STAGE_KIND_VARIANT).sort()).toEqual(Object.values(CrmStageKind).sort());
    });

    it('task statuses and list views (P05.2)', () => {
        expect(Object.keys(TASK_STATUS_VARIANT).sort()).toEqual([...CRM_TASK_STATUSES].sort());
        // The board's columns are every status but cancelled, in working order.
        expect([...TASK_BOARD_COLUMNS]).toEqual(CRM_TASK_STATUSES.filter((s) => s !== 'CANCELLED'));
        for (const view of TASK_WHEN_VALUES) expect(CRM_TASK_VIEW_VALUES).toContain(view);
    });

    it('quote statuses, reasons, acceptance methods, channels and languages (P06.3c)', () => {
        expect([...QUOTE_STATUSES]).toEqual(Object.values(CrmQuoteRevisionStatus));
        expect(Object.keys(QUOTE_STATUS_VARIANT).sort()).toEqual(Object.values(CrmQuoteRevisionStatus).sort());
        expect([...QUOTE_RETURN_REASON_VALUES]).toEqual([...QUOTE_RETURN_REASONS]);
        expect([...QUOTE_DECLINE_REASON_VALUES]).toEqual([...QUOTE_DECLINE_REASONS]);
        expect([...QUOTE_ACCEPTANCE_METHOD_VALUES]).toEqual([...QUOTE_ACCEPTANCE_METHODS]);
        expect([...QUOTE_PRESENTATION_CHANNEL_VALUES]).toEqual([...CRM_QUOTE_PRESENTATION_CHANNELS]);
        expect([...QUOTE_DOCUMENT_LOCALES]).toEqual([...CRM_QUOTE_DOCUMENT_LOCALE_VALUES]);
    });

    it('finance queue statuses and hold reasons (P06.3d)', () => {
        expect([...INTENT_STATUS_VALUES]).toEqual([...CRM_INVOICE_INTENT_STATUS_VALUES]);
        expect(Object.keys(INTENT_STATUS_VARIANT).sort()).toEqual([...CRM_INVOICE_INTENT_STATUS_VALUES].sort());
        expect([...INTENT_HOLD_REASON_VALUES]).toEqual([...CRM_INVOICE_INTENT_HOLD_REASONS]);
        expect([...INTENT_HOLD_REASON_VALUES]).toEqual([...CRM_INVOICE_INTENT_HOLD_REASON_VALUES]);
    });

    it('handoff exclusions, invoice number states and review reasons (P07.1b)', () => {
        expect([...HANDOFF_EXCLUSION_VALUES]).toEqual([...CRM_INVOICE_HANDOFF_EXCLUSIONS]);
        expect([...LINK_STATE_VALUES]).toEqual(Object.values(CrmInvoiceLinkState));
        expect(Object.keys(LINK_STATE_VARIANT).sort()).toEqual(Object.values(CrmInvoiceLinkState).sort());
        expect([...REVIEW_REASON_VALUES]).toEqual([...CRM_INVOICE_REVIEW_REASONS]);
        expect([...CONFIRM_REASON_VALUES]).toEqual([...CRM_INVOICE_CONFIRM_REASONS]);
        expect([...DISMISS_REASON_VALUES]).toEqual([...CRM_INVOICE_DISMISS_REASONS]);
    });

    it('inbox views, conversation and reply statuses and reply outcomes (P08.2b)', () => {
        expect([...INBOX_VIEW_VALUES]).toEqual([...CRM_MAIL_THREAD_VIEWS]);
        expect(Object.keys(MAIL_THREAD_STATUS_VARIANT).sort()).toEqual(Object.values(CrmMailThreadStatus).sort());
        expect(Object.keys(MAIL_REPLY_STATUS_VARIANT).sort()).toEqual(Object.values(CrmMailReplyStatus).sort());
        expect([...CRM_MAIL_REPLY_OUTCOME_VALUES]).toEqual([...CRM_MAIL_REPLY_OUTCOME_CODES]);
    });

    it('booking statuses, cancel reasons and outcomes, and a schedule\'s bounds (P08.3c)', () => {
        expect([...BOOKING_STATUS_VALUES]).toEqual([...CRM_BOOKING_STATUS_VALUES]);
        expect([...BOOKING_STATUS_VALUES].sort()).toEqual(Object.values(CrmBookingStatus).sort());
        expect(Object.keys(BOOKING_STATUS_VARIANT).sort()).toEqual(Object.values(CrmBookingStatus).sort());
        expect([...BOOKING_CANCEL_REASONS]).toEqual([...CRM_BOOKING_CANCEL_REASONS]);
        expect([...BOOKING_OUTCOMES]).toEqual([...CRM_BOOKING_OUTCOMES]);
        expect(Object.keys(SCHEDULE_STATUS_VARIANT).sort()).toEqual(Object.values(CrmBookingScheduleStatus).sort());
        expect(SCHEDULE_NUMBERS).toEqual(CRM_BOOKING_SCHEDULE_NUMBERS);
        expect(SCHEDULE_LABEL_MAX).toBe(CRM_BOOKING_SCHEDULE_LABEL_MAX);
        expect(WEEKLY_WINDOWS_MAX).toBe(BOOKING_WEEKLY_WINDOWS_MAX);
        expect(CLOSED_DATES_MAX).toBe(BOOKING_CLOSED_DATES_MAX);
    });

    it('"open" leads are the new and the qualified, both lead statuses', () => {
        expect([...CRM_OPEN_LEAD_STATUSES].sort()).toEqual(['NEW', 'QUALIFIED']);
        for (const s of CRM_OPEN_LEAD_STATUSES) expect(CRM_LEAD_STATUSES).toContain(s);
    });

    it('marketing statuses, sources and suppression codes (P09.1b)', () => {
        expect([...MARKETING_RECORD_STATUS_VALUES].sort()).toEqual(Object.values(CrmMarketingRecordStatus).sort());
        expect(Object.keys(RECORD_STATUS_VARIANT).sort()).toEqual(Object.values(CrmMarketingRecordStatus).sort());
        expect([...SUBSCRIPTION_STATUS_VALUES].sort()).toEqual(Object.values(CrmSubscriptionStatus).sort());
        expect([...SUBSCRIPTION_SOURCE_VALUES].sort()).toEqual(Object.values(CrmSubscriptionSource).sort());
        expect([...CAMPAIGN_STATUS_VALUES].sort()).toEqual(Object.values(CrmCampaignStatus).sort());
        expect(Object.keys(CAMPAIGN_STATUS_VARIANT).sort()).toEqual(Object.values(CrmCampaignStatus).sort());
        expect([...SUPPRESSION_KIND_VALUES].sort()).toEqual(Object.values(CrmSuppressionKind).sort());
        expect(Object.keys(SUPPRESSION_KIND_VARIANT).sort()).toEqual(Object.values(CrmSuppressionKind).sort());
        expect([...SUPPRESSION_SOURCE_VALUES].sort()).toEqual(Object.values(CrmSuppressionSource).sort());
        expect([...SUPPRESSION_MANUAL_CODES]).toEqual([...CRM_SUPPRESSION_MANUAL_CODES]);
        expect([...SUPPRESSION_LIFT_CODES]).toEqual([...CRM_SUPPRESSION_LIFT_CODES]);
        for (const code of SUPPRESSION_MANUAL_CODES) expect(CRM_SUPPRESSION_CODES).toContain(code);
        expect([...SCREEN_SEGMENT_ACCOUNT_STATUSES].sort()).toEqual(Object.values(CrmAccountStatus).sort());
    });

    it('a campaign\'s return, cancel and pause codes and its languages (P09.2b)', () => {
        expect([...CAMPAIGN_RETURN_CODES]).toEqual([...CRM_CAMPAIGN_RETURN_CODES]);
        expect([...CAMPAIGN_CANCEL_CODES]).toEqual([...CRM_CAMPAIGN_CANCEL_CODES]);
        expect([...CAMPAIGN_PAUSE_CODES]).toEqual([...CRM_CAMPAIGN_PAUSE_CODES]);
        expect([...CAMPAIGN_LANGUAGES]).toEqual([...CRM_CAMPAIGN_LANGUAGES]);
    });

    it('sales order statuses, confirmation channels, cancel reasons, policies and limits (P10.1b)', () => {
        expect([...ORDER_STATUS_VALUES].sort()).toEqual(Object.values(CrmSalesOrderStatus).sort());
        expect(Object.keys(ORDER_STATUS_VARIANT).sort()).toEqual(Object.values(CrmSalesOrderStatus).sort());
        expect([...ORDER_CHANNEL_VALUES]).toEqual([...CRM_ORDER_CONFIRMATION_CHANNEL_VALUES]);
        expect([...ORDER_CANCEL_REASON_VALUES]).toEqual([...CRM_ORDER_CANCEL_REASON_VALUES]);
        expect([...ORDER_POLICY_VALUES]).toEqual([...CRM_ORDER_POLICY_VALUES]);
        expect([...ORDER_POLICY_VALUES].sort()).toEqual(Object.values(CrmOrderPolicy).sort());
        expect(ORDER_REFERENCE_MAX).toBe(CRM_ORDER_REFERENCE_MAX);
        expect(ORDER_NOTE_MAX).toBe(CRM_ORDER_NOTE_MAX);
    });

    it('stock providers, the label limit, line states, refresh outcomes and movement refusals (P10.2b)', () => {
        // The page offers every provider a connection may be made to. The database already knows one
        // more, whose reader is not built yet, and the page does not offer it.
        expect([...STOCK_PROVIDER_VALUES]).toEqual([...CRM_STOCK_PROVIDERS]);
        expect([...STOCK_PROVIDER_VALUES, CRM_STOCK_PROVIDER_NOT_BUILT].sort()).toEqual(Object.values(CrmStockProvider).sort());
        expect(STOCK_LABEL_MAX).toBe(CRM_STOCK_LABEL_MAX);
        expect(Object.keys(STOCK_LINE_STATE_VARIANT).sort()).toEqual([...CRM_STOCK_LINE_STATES].sort());
        expect([...STOCK_REFRESH_OUTCOME_VALUES]).toEqual([...CRM_STOCK_READ_OUTCOMES, 'NO_CONNECTION', 'CONNECTION_STOPPED']);
        // Every refusal the mirror records is worded on the order sheet, in both languages.
        for (const catalogue of [enMessages, bgMessages]) {
            const refusals = catalogue.modules.crm.orders.fulfilment.refusal as Record<string, string>;
            expect(Object.keys(refusals).sort()).toEqual([...CRM_STOCK_REFUSAL_REASONS].sort());
            const outcomes = catalogue.modules.crm.orders.fulfilment.refresh.outcome as Record<string, string>;
            expect(Object.keys(outcomes).sort()).toEqual([...STOCK_REFRESH_OUTCOME_VALUES].sort());
        }
    });

    it('the fulfilment statuses and the template name limit (P10.3b)', () => {
        expect([...FULFILMENT_STATUS_VALUES]).toEqual([...CRM_CONFIRMED_ORDER_STATUSES]);
        expect(DELIVERY_TEMPLATE_LABEL_MAX).toBe(CRM_DELIVERY_TEMPLATE_LABEL_MAX);
        // Every status the filter offers is worded, in both languages.
        for (const catalogue of [enMessages, bgMessages]) {
            const statuses = catalogue.modules.crm.orders.status as Record<string, string>;
            for (const status of FULFILMENT_STATUS_VALUES) expect(typeof statuses[status]).toBe('string');
        }
    });
});
