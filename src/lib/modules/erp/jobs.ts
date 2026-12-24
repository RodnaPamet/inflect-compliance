/**
 * ERP's background jobs, as the executor registry runs them (Inflect
 * Business). The registry imports this file (a seam in
 * `eslint-rules/module-boundaries.js`); the dependency points from the
 * platform's job runner to the module, never back. Every job here is named
 * `erp-…`, so the registry asks whether the workspace still holds ERP before
 * it runs one.
 */
import type { ModuleEventJobPayload } from '@/app-layer/automation/module-outbox';
import type { ErpRequestAnswerOutcome } from '@/app-layer/usecases/erp/request-answers';

/** Answer one CRM invoice request with the invoice ERP issued for it (`erp-crm-request-answer`). */
export async function runErpCrmRequestAnswer(payload: ModuleEventJobPayload): Promise<ErpRequestAnswerOutcome> {
    const { answerCrmInvoiceRequest } = await import('@/app-layer/usecases/erp/request-answers');
    return answerCrmInvoiceRequest(payload);
}
