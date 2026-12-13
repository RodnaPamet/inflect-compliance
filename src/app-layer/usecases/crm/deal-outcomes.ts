/**
 * CRM's consumer of its own deal-stage events (Inflect Business P04.1).
 *
 * A move writes its stage change, its audit row and a `ModuleOutboxEvent` in
 * one transaction (`deal-moves.ts`); the outbox dispatcher publishes the event
 * to `crm-deal-stage-changed` while the workspace holds CRM, and this applies
 * it once.
 *
 * What it does, and no more: when the deal is in its pipeline's WON outcome
 * at the time the event is applied, a PROSPECT account becomes a CUSTOMER,
 * with a timeline entry and an audit row. It never demotes (a reopened deal
 * leaves the account a customer), and it never moves an INACTIVE account,
 * which is a person's decision. A move never creates an invoice: nothing here
 * reaches ERP or any other module.
 *
 * The event is stamped consumed in the same transaction as the effect, so a
 * retried or duplicated job applies it once (`consumeModuleEventInTx`).
 */
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { consumeModuleEventInTx, type ModuleEventJobPayload } from '@/app-layer/automation/module-outbox';
import { logEvent } from '@/app-layer/events/audit';
import { runInTenantContext } from '@/lib/db-context';
import { appendTimeline } from './records';
import { CRM_DEAL_STAGE_CHANGED_JOB } from './pipelines';

export type CrmDealStageChangedOutcome =
    /** Already applied, not published, held back, or not this workspace's: nothing done. */
    | 'ALREADY_CONSUMED'
    /** The event names something other than a stage change of this workspace. */
    | 'NOT_A_STAGE_CHANGE'
    /** The deal is not in its WON outcome now, or its account is not a prospect. */
    | 'NO_CHANGE'
    /** A prospect became a customer. */
    | 'ACCOUNT_BECAME_CUSTOMER';

export async function applyCrmDealStageChanged(payload: ModuleEventJobPayload): Promise<CrmDealStageChangedOutcome> {
    const ctx = await buildTenantSystemJobContext({
        tenantId: payload.tenantId,
        job: CRM_DEAL_STAGE_CHANGED_JOB,
        discriminator: payload.outboxEventId,
    });
    return runInTenantContext(ctx, async (db) => {
        if (!(await consumeModuleEventInTx(db, ctx, payload.outboxEventId))) return 'ALREADY_CONSUMED';
        if (payload.entityType !== 'CrmStageChange') return 'NOT_A_STAGE_CHANGE';

        const change = await db.crmStageChange.findFirst({
            where: { tenantId: ctx.tenantId, id: payload.entityId },
            select: {
                id: true,
                deal: {
                    select: {
                        id: true,
                        stage: { select: { kind: true } },
                        account: { select: { id: true, status: true } },
                    },
                },
            },
        });
        if (!change) return 'NOT_A_STAGE_CHANGE';
        const { deal } = change;
        // The deal as it is NOW: a deal reopened before the event was applied
        // does not make a customer.
        if (deal.stage.kind !== 'WON' || deal.account.status !== 'PROSPECT') return 'NO_CHANGE';

        const promoted = await db.crmAccount.updateMany({
            where: { tenantId: ctx.tenantId, id: deal.account.id, status: 'PROSPECT' },
            data: { status: 'CUSTOMER', version: { increment: 1 } },
        });
        if (promoted.count !== 1) return 'NO_CHANGE';

        await appendTimeline(db, ctx, {
            kind: 'ACCOUNT_BECAME_CUSTOMER',
            accountId: deal.account.id,
            data: { dealId: deal.id, changeId: change.id },
        });
        await logEvent(db, ctx, {
            action: 'CRM_ACCOUNT_BECAME_CUSTOMER',
            entityType: 'CrmAccount',
            entityId: deal.account.id,
            details: 'Account became a customer when a deal was won',
            detailsJson: {
                category: 'custom',
                event: 'crm_account_became_customer',
                dealId: deal.id,
                changeId: change.id,
                outboxEventId: payload.outboxEventId,
            },
        });
        return 'ACCOUNT_BECAME_CUSTOMER';
    });
}
