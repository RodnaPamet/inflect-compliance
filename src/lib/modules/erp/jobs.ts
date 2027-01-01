/**
 * ERP's background jobs, as the executor registry runs them (Inflect
 * Business). The registry imports this file (a seam in
 * `eslint-rules/module-boundaries.js`); the dependency points from the
 * platform's job runner to the module, never back. Every job here is named
 * `erp-…`, so the registry asks whether the workspace still holds ERP before
 * it runs one.
 */
import type { ModuleEventJobPayload } from '@/app-layer/automation/module-outbox';
import type { ErpAuthorityCheckRun } from '@/app-layer/usecases/erp/cutover/authority-check';
import type { ErpUnconfirmedWatchRun } from '@/app-layer/usecases/erp/cutover/effect-watch';
import type { ErpRequestAnswerOutcome } from '@/app-layer/usecases/erp/request-answers';

/** Answer one CRM invoice request with the invoice ERP issued for it (`erp-crm-request-answer`). */
export async function runErpCrmRequestAnswer(payload: ModuleEventJobPayload): Promise<ErpRequestAnswerOutcome> {
    const { answerCrmInvoiceRequest } = await import('@/app-layer/usecases/erp/request-answers');
    return answerCrmInvoiceRequest(payload);
}

/** One published event, or one workspace's daily look (`erp-unconfirmed-effect-watch`). */
export async function runErpUnconfirmedEffectWatch(payload: ModuleEventJobPayload | { tenantId: string }): Promise<ErpUnconfirmedWatchRun> {
    const { applyErpEffectUnconfirmed, watchUnconfirmedErpEffects } = await import('@/app-layer/usecases/erp/cutover/effect-watch');
    return 'outboxEventId' in payload ? applyErpEffectUnconfirmed(payload) : watchUnconfirmedErpEffects(payload.tenantId);
}

/** Compare who should act with what is in force and still open (`erp-authority-check`). */
export async function runErpAuthorityCheck(payload: ModuleEventJobPayload): Promise<ErpAuthorityCheckRun> {
    const { applyErpAuthorityChanged } = await import('@/app-layer/usecases/erp/cutover/authority-check');
    return applyErpAuthorityChanged(payload);
}
