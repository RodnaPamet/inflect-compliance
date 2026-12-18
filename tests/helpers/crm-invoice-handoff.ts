/**
 * Hand off CRM finance entries as the finance screen does: preview the
 * selection, then commit it naming that preview (`expectedContentHash`).
 *
 * A test that proves what the commit does when the queue moved after the
 * preview calls `previewCrmInvoiceHandoff` and `commitCrmInvoiceHandoff`
 * itself, so the change falls between the two.
 */
import type { RequestContext } from '@/app-layer/types';
import {
    commitCrmInvoiceHandoff,
    previewCrmInvoiceHandoff,
    type CrmInvoiceHandoffCommitResult,
} from '@/app-layer/usecases/crm/invoice-handoffs';

export async function previewAndCommitHandoff(
    ctx: RequestContext,
    input: { intentIds: string[]; commandId: string },
): Promise<CrmInvoiceHandoffCommitResult> {
    const { contentHash } = await previewCrmInvoiceHandoff(ctx, { intentIds: input.intentIds });
    return commitCrmInvoiceHandoff(ctx, { ...input, expectedContentHash: contentHash });
}
