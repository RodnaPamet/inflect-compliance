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

/** Apply one published deal-stage event (`crm-deal-stage-changed`). */
export async function runCrmDealStageChanged(payload: ModuleEventJobPayload): Promise<CrmDealStageChangedOutcome> {
    const { applyCrmDealStageChanged } = await import('@/app-layer/usecases/crm/deal-outcomes');
    return applyCrmDealStageChanged(payload);
}
