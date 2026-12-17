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
