/**
 * CRM's background jobs, as the executor registry runs them (Inflect Business
 * P04.1). The registry imports this file (a seam in
 * `eslint-rules/module-boundaries.js`) and wraps each entry in its own result
 * shape; the dependency points from the platform's job runner to the module,
 * never back. Every job here is named `crm-…`, so the registry asks whether
 * the workspace still holds CRM before it runs one.
 */
import type { ModuleEventJobPayload } from '@/app-layer/automation/module-outbox';
import type { CrmDealStageChangedOutcome } from '@/app-layer/usecases/crm/deal-outcomes';
import type { CrmChannelSyncJobOutcome } from '@/app-layer/usecases/crm/channel-sync-job';
import type { CrmMailReplySendOutcome } from '@/app-layer/usecases/crm/mail-replies';
import type { CrmCampaignDispatchRun } from '@/app-layer/usecases/crm/campaign-dispatch';
import type { CrmOptOutPushOutcome } from '@/app-layer/usecases/crm/marketing-optout-push';
import type { CrmSinkEventsRun } from '@/app-layer/usecases/crm/campaign-outcomes';
import type { CrmAutomationSweepOutcome } from '@/app-layer/usecases/crm/automation-sweep';
import type { CrmInvoiceIssuedOutcome } from '@/app-layer/usecases/crm/invoice-issued';
import type { CrmInvoiceIssued } from './contract/invoice-issued';

/** Apply one published deal-stage event (`crm-deal-stage-changed`). */
export async function runCrmDealStageChanged(payload: ModuleEventJobPayload): Promise<CrmDealStageChangedOutcome> {
    const { applyCrmDealStageChanged } = await import('@/app-layer/usecases/crm/deal-outcomes');
    return applyCrmDealStageChanged(payload);
}

/**
 * Read one connection, as one published request asks (`crm-channel-sync`): a
 * mailbox into CRM's inbox (P08.2), a calendar's busy times into CRM (P08.3).
 */
export async function runCrmChannelSync(payload: ModuleEventJobPayload): Promise<CrmChannelSyncJobOutcome> {
    const { applyCrmChannelSync } = await import('@/app-layer/usecases/crm/channel-sync-job');
    return applyCrmChannelSync(payload);
}

/** Send one queued inbox reply, as one published event asks (`crm-mail-reply-send`, P08.2). */
export async function runCrmMailReplySend(payload: ModuleEventJobPayload): Promise<CrmMailReplySendOutcome> {
    const { applyCrmMailReplySend } = await import('@/app-layer/usecases/crm/mail-replies');
    return applyCrmMailReplySend(payload);
}

/** Send one batch of a sending campaign to the marketing sink (`crm-campaign-dispatch`, P09.2a2). */
export async function runCrmCampaignDispatch(payload: ModuleEventJobPayload): Promise<CrmCampaignDispatchRun> {
    const { applyCrmCampaignDispatch } = await import('@/app-layer/usecases/crm/campaign-dispatch');
    return applyCrmCampaignDispatch(payload);
}

/** Tell the marketing sink about one opt-out, lift or grant (`crm-marketing-optout-push`, P09.2a2). */
export async function runCrmMarketingOptOutPush(payload: ModuleEventJobPayload): Promise<{ outcome: CrmOptOutPushOutcome; pushed: number }> {
    const { applyCrmMarketingOptOutPush } = await import('@/app-layer/usecases/crm/marketing-optout-push');
    return applyCrmMarketingOptOutPush(payload);
}

/** Record what the marketing sink reported about the messages it accepted (`crm-marketing-sink-events`, P09.3a). */
export async function runCrmMarketingSinkEvents(payload: ModuleEventJobPayload): Promise<CrmSinkEventsRun> {
    const { applyCrmMarketingSinkEvents } = await import('@/app-layer/usecases/crm/campaign-outcomes');
    return applyCrmMarketingSinkEvents(payload);
}

/** Sweep one workspace's enabled CRM rules (`crm-automation-sweep`, P11.3a). */
export async function runCrmAutomationSweep(payload: { tenantId: string }): Promise<CrmAutomationSweepOutcome> {
    const { sweepCrmAutomationRules } = await import('@/app-layer/usecases/crm/automation-sweep');
    return sweepCrmAutomationRules(payload.tenantId);
}

/** Record the invoice an issuing module answered a CRM invoice request with (`crm-invoice-issued`). */
export async function runCrmInvoiceIssued(message: CrmInvoiceIssued): Promise<CrmInvoiceIssuedOutcome> {
    const { applyCrmInvoiceIssued } = await import('@/app-layer/usecases/crm/invoice-issued');
    return applyCrmInvoiceIssued(message);
}
