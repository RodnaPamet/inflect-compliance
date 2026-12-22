/**
 * Read CRM's pilot expansion gate for one workspace (Inflect Business P13.3).
 * Reads only, counts only; run by the operator script
 * `scripts/crm-pilot-gate.ts` under the workspace's system context, never a
 * request. The rule is `evaluateCrmPilotGate` in `src/lib/crm/pilot-gate.ts`.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db-context';
import { evaluateCrmPilotGate, type CrmPilotFacts, type CrmPilotGate } from '@/lib/crm/pilot-gate';

/**
 * A finance entry with more than one financial effect: two hand-offs, two
 * invoices accepted or linked through a book, or one of each.
 */
const DUPLICATE_EFFECTS_SQL = `
SELECT count(*)::int AS "n" FROM (
  SELECT "intentId" FROM (
    SELECT "intentId" FROM "CrmInvoiceHandoffRow"
     WHERE "tenantId" = $1 AND "outcome" = 'INCLUDED' AND "intentId" IS NOT NULL
    UNION ALL
    SELECT "intentId" FROM "CrmInvoiceAttempt"
     WHERE "tenantId" = $1 AND "state" IN ('ACCEPTED', 'RESOLVED_LINKED')
  ) effects
  GROUP BY "intentId" HAVING count(*) > 1
) duplicated`;

export async function readCrmPilotGate(ctx: RequestContext, pilotStartedAt: Date | null, now = new Date()): Promise<CrmPilotGate> {
    const crmHeld = (ctx.heldModules ?? []).includes('CRM');
    const facts: CrmPilotFacts = await runInTenantContext(ctx, async (db) => {
        const [hold, duplicates, imports, channels, campaigns] = await Promise.all([
            db.moduleDispatchHold.count({ where: { tenantId: ctx.tenantId, module: 'CRM', releasedAt: null } }),
            db.$queryRawUnsafe<Array<{ n: number }>>(DUPLICATE_EFFECTS_SQL, ctx.tenantId),
            db.crmImportBatch.count({ where: { tenantId: ctx.tenantId, status: { in: ['COMMITTING', 'PAUSED'] } } }),
            db.crmChannelConnection.count({ where: { tenantId: ctx.tenantId, revokedAt: null } }),
            db.crmCampaign.count({ where: { tenantId: ctx.tenantId, status: { notIn: ['DRAFT', 'ARCHIVED', 'CANCELLED'] } } }),
        ]);
        return {
            crmHeld,
            openRestoreHold: hold > 0,
            duplicateFinancialEffects: duplicates[0]?.n ?? 0,
            unsettledImports: imports,
            liveChannelConnections: channels,
            campaignsPastDraft: campaigns,
        };
    });
    return evaluateCrmPilotGate(facts, pilotStartedAt, now);
}
