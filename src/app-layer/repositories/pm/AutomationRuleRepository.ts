/**
 * Automation rules (Islestone module A35b; Islestone's
 * `AutomationRuleRepository.ts`, sub-phase 5.1a, same licensor): what the
 * engine reads and its own bookkeeping. Every query names the workspace on top
 * of row-level security. `actionConfigJson` is decrypted by the
 * field-encryption extension, so it is read as JSON text.
 *
 * The engine's bookkeeping (the count of failures in a row, when it last ran)
 * raises no version; a hold does, since a person must see it.
 */
import type { AutomationRuleHold, Prisma } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { recordNotice } from '@/lib/pm/live/collector';

type Ctx = Pick<RequestContext, 'tenantId'>;

const engineRuleSelect = {
    id: true,
    projectId: true,
    name: true,
    status: true,
    heldAt: true,
    triggerEvent: true,
    triggerFilterJson: true,
    conditionJson: true,
    actionType: true,
    actionConfigJson: true,
    nextRuleId: true,
    elseRuleId: true,
    nextRuleDelayMinutes: true,
    version: true,
} satisfies Prisma.PmAutomationRuleSelect;

/** A rule as the engine reads it. */
export type EngineRule = Prisma.PmAutomationRuleGetPayload<{ select: typeof engineRuleSelect }>;

export class AutomationRuleRepository {
    static async getById(db: PrismaTx, ctx: Ctx, id: string): Promise<EngineRule | null> {
        return db.pmAutomationRule.findFirst({ where: { id, tenantId: ctx.tenantId }, select: engineRuleSelect });
    }

    /**
     * The rules an event may run: On, not on hold, of the event's trigger, and
     * the workspace's own or of the event's project (Islestone's decision
     * 616), the most urgent first. On `(tenantId, triggerEvent, status)`; at
     * most `take`.
     */
    static async listForEvent(db: PrismaTx, ctx: Ctx, triggerEvent: string, projectId: string | null, take: number): Promise<EngineRule[]> {
        return db.pmAutomationRule.findMany({
            where: {
                tenantId: ctx.tenantId,
                triggerEvent,
                status: 'ENABLED',
                heldAt: null,
                deletedAt: null,
                OR: [{ projectId: null }, ...(projectId ? [{ projectId }] : [])],
            },
            orderBy: [{ priority: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }],
            take,
            select: engineRuleSelect,
        });
    }

    /** The names of the live rules a person made, the oldest first, at most `take` (its decision 631). */
    static async liveNamesMadeBy(db: PrismaTx, ctx: Ctx, userId: string, take: number): Promise<string[]> {
        const rows = await db.pmAutomationRule.findMany({
            where: { tenantId: ctx.tenantId, createdByUserId: userId, deletedAt: null },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take,
            select: { name: true },
        });
        return rows.map((r) => r.name);
    }

    /** After an execution (its decision 623): a success ends the row of failures, a failure adds one. Answers the count. */
    static async recordOutcome(db: PrismaTx, ctx: Ctx, id: string, failed: boolean, at: Date): Promise<number> {
        const rows = await db.$queryRaw<Array<{ failures: number }>>`
            UPDATE "pm"."PmAutomationRule"
               SET "consecutiveFailures" = CASE WHEN ${failed} THEN "consecutiveFailures" + 1 ELSE 0 END, "lastExecutedAt" = ${at}
             WHERE "id" = ${id} AND "tenantId" = ${ctx.tenantId}
            RETURNING "consecutiveFailures" AS "failures"`;
        return rows[0]?.failures ?? 0;
    }

    /** Put a rule on hold, once, while it is On. Answers whether this call did, so it is told once. */
    static async hold(db: PrismaTx, ctx: Ctx, rule: Pick<EngineRule, 'id' | 'projectId'>, reason: AutomationRuleHold, at: Date): Promise<boolean> {
        const { count } = await db.pmAutomationRule.updateMany({
            where: { id: rule.id, tenantId: ctx.tenantId, status: 'ENABLED', heldAt: null, deletedAt: null },
            data: { heldAt: at, holdReason: reason, version: { increment: 1 } },
        });
        if (count > 0) recordNotice(db, ctx.tenantId, { kind: 'automationRule', id: rule.id, ...(rule.projectId ? { projectId: rule.projectId } : {}) });
        return count > 0;
    }
}
