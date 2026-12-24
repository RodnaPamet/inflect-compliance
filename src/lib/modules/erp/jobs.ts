/**
 * ERP's background jobs, as the executor registry reaches them (Inflect
 * Business P27). A seam in `eslint-rules/module-boundaries.js`: the registry
 * imports this file, and nothing else of ERP's. The registry has already asked
 * that the workspace holds ERP before either runs.
 */
import type { ModuleEventJobPayload } from '@/app-layer/automation/module-outbox';
import type { ErpAuthorityCheckRun } from '@/app-layer/usecases/erp/cutover/authority-check';
import type { ErpUnconfirmedWatchRun } from '@/app-layer/usecases/erp/cutover/effect-watch';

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
