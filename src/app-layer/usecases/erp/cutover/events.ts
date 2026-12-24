/**
 * Publishing ERP's two events (Inflect Business P27). Each is written in the
 * caller's own transaction, beside the change and its audit row.
 */
import type { RequestContext } from '@/app-layer/types';
import { appendModuleEvent } from '@/app-layer/automation/module-outbox';
import type { PrismaTx } from '@/lib/db-context';
import type { UnsettledEffectKind } from '@/lib/erp/cutover/unsettled';
import { UNSETTLED_EFFECT_ENTITY } from '@/lib/erp/cutover/watch';

export const ERP_UNCONFIRMED_EFFECT_WATCH_JOB = 'erp-unconfirmed-effect-watch' as const;
export const ERP_AUTHORITY_CHECK_JOB = 'erp-authority-check' as const;

/** Call where an outcome becomes uncertain. `id` is the record of that kind, as `readUnsettledErpEffectsInTx` names it. */
export async function appendErpEffectUnconfirmedInTx(db: PrismaTx, ctx: RequestContext, effect: { readonly kind: UnsettledEffectKind; readonly id: string }): Promise<void> {
    await appendModuleEvent(db, ctx, { owner: 'ERP', jobName: ERP_UNCONFIRMED_EFFECT_WATCH_JOB, entityType: UNSETTLED_EFFECT_ENTITY[effect.kind], entityId: effect.id });
}

/** Call where an area changes its state (`areaId`), or a book its invoice issuer (`routeId`). */
export async function appendErpAuthorityChangedInTx(db: PrismaTx, ctx: RequestContext, changed: { readonly areaId: string } | { readonly routeId: string }): Promise<void> {
    await appendModuleEvent(db, ctx, {
        owner: 'ERP', jobName: ERP_AUTHORITY_CHECK_JOB,
        ...('areaId' in changed ? { entityType: 'ErpCutoverDomain', entityId: changed.areaId } : { entityType: 'ErpIssuerRoute', entityId: changed.routeId }),
    });
}
