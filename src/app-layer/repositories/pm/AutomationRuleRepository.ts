/**
 * Automation rules (Islestone modules A35b, A35d and A36a; Islestone's
 * `AutomationRuleRepository.ts`, sub-phase 5.1a, same licensor): what the
 * engine reads and its own bookkeeping, and the rules as people make and
 * change them. Every query names the workspace on top
 * of row-level security. `actionConfigJson` is decrypted by the
 * field-encryption extension, so it is read as JSON text.
 *
 * The engine's bookkeeping (the count of failures in a row, when it last ran)
 * raises no version; a hold does, since a person must see it.
 */
import type { AutomationRuleHold, PmAutomationRuleStatus, Prisma } from '@prisma/client';

import { ofVisibleProjectWhere, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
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
    asksAsUserId: true,
    nextRuleId: true,
    elseRuleId: true,
    nextRuleDelayMinutes: true,
    version: true,
    scheduleConfigJson: true,
    nextFireAt: true,
} satisfies Prisma.PmAutomationRuleSelect;

/** A rule as the engine reads it. */
export type EngineRule = Prisma.PmAutomationRuleGetPayload<{ select: typeof engineRuleSelect }>;

const ruleRowSelect = {
    ...engineRuleSelect,
    description: true,
    holdReason: true,
    timeoutMinutes: true,
    priority: true,
    consecutiveFailures: true,
    lastExecutedAt: true,
    createdByUserId: true,
    updatedByUserId: true,
    createdAt: true,
    updatedAt: true,
    deletedAt: true,
} satisfies Prisma.PmAutomationRuleSelect;

/** A rule as people read and change it. */
export type RuleRow = Prisma.PmAutomationRuleGetPayload<{ select: typeof ruleRowSelect }>;

/** What a person's save writes. */
export type RuleWrite = Pick<
    Prisma.PmAutomationRuleUncheckedCreateInput,
    'name' | 'description' | 'status' | 'triggerEvent' | 'triggerFilterJson' | 'conditionJson' | 'scheduleConfigJson' | 'nextFireAt' | 'actionType' | 'actionConfigJson' | 'asksAsUserId' | 'nextRuleId' | 'elseRuleId' | 'nextRuleDelayMinutes' | 'timeoutMinutes' | 'priority'
>;
export type RuleChange = Partial<RuleWrite> & { heldAt?: null; holdReason?: null; consecutiveFailures?: 0; deletedAt?: Date };

export interface RuleListFilters {
    status?: PmAutomationRuleStatus;
    projectId?: string;
    triggerEvent?: string;
    held?: boolean;
}

/** The chains' edges one save reads. */
const CHAIN_EDGES_READ = 2_000;
/** The notices one read of the Slack channels goes through. */
const NOTICES_READ = 2_000;

/** The content-free notice that a rule changed: the Automations page reads again. */
const noticeOf = (rule: { id: string; projectId: string | null }) => ({ kind: 'automationRule' as const, id: rule.id, ...(rule.projectId ? { projectId: rule.projectId } : {}) });

export class AutomationRuleRepository {
    static async getById(db: PrismaTx, ctx: Ctx, id: string): Promise<EngineRule | null> {
        return db.pmAutomationRule.findFirst({ where: { id, tenantId: ctx.tenantId }, select: engineRuleSelect });
    }

    /**
     * The rules an event may run: On, not on hold, of the event's trigger, and
     * the workspace's own or of the event's project (Islestone's decision
     * 616), the most urgent first. On `(tenantId, triggerEvent, status)`; at
     * most `take`. With `onlyId`, that rule if it is still one of them (A36a).
     * A private project's event (`heardByAll` false) runs its own rules alone.
     */
    static async listForEvent(db: PrismaTx, ctx: Ctx, triggerEvent: string, { projectId, heardByAll }: { projectId: string | null; heardByAll: boolean }, take: number, onlyId?: string | null): Promise<EngineRule[]> {
        return db.pmAutomationRule.findMany({
            where: {
                tenantId: ctx.tenantId,
                ...(onlyId ? { id: onlyId } : {}),
                triggerEvent,
                status: 'ENABLED',
                heldAt: null,
                deletedAt: null,
                OR: [...(heardByAll ? [{ projectId: null }] : []), ...(projectId ? [{ projectId }] : [])],
            },
            orderBy: [{ priority: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }],
            take,
            select: engineRuleSelect,
        });
    }

    /**
     * The names of the live rules a person made and that go on without them, the oldest
     * first, at most `take` (its decision 631). One whose agent works with their rights
     * does not go on: it is held, and told so, when it next runs (6.3d).
     */
    static async liveMadeBy(db: PrismaTx, ctx: Ctx, userId: string, take: number): Promise<Array<{ name: string; projectId: string | null }>> {
        return db.pmAutomationRule.findMany({
            where: { tenantId: ctx.tenantId, createdByUserId: userId, deletedAt: null, OR: [{ asksAsUserId: null }, { asksAsUserId: { not: userId } }] },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take,
            select: { name: true, projectId: true },
        });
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
        if (count > 0) recordNotice(db, ctx.tenantId, noticeOf(rule));
        return count > 0;
    }

    // ─── On a date or a schedule (A36a) ───────────────────────────────────

    /** The rules that run, of the triggers a schedule drives; the recurring ones only once their time has come. On `(tenantId, triggerEvent, status)`. */
    static async scheduled(db: PrismaTx, ctx: Ctx, triggerEvents: readonly string[], dueBy: Date | null, take: number): Promise<EngineRule[]> {
        return db.pmAutomationRule.findMany({
            where: { tenantId: ctx.tenantId, triggerEvent: { in: [...triggerEvents] }, status: 'ENABLED', heldAt: null, deletedAt: null, ...(dueBy ? { nextFireAt: { lte: dueBy } } : {}) },
            orderBy: dueBy ? [{ nextFireAt: 'asc' }, { id: 'asc' }] : [{ priority: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }],
            take,
            select: engineRuleSelect,
        });
    }

    /** Move a recurring rule on from the time read. `false` when another sweep did, or a person changed it. The engine's bookkeeping: no version. */
    static async claimFire(db: PrismaTx, ctx: Ctx, id: string, read: Date, next: Date | null): Promise<boolean> {
        const { count } = await db.pmAutomationRule.updateMany({ where: { id, tenantId: ctx.tenantId, nextFireAt: read, status: 'ENABLED', heldAt: null, deletedAt: null }, data: { nextFireAt: next } });
        return count > 0;
    }

    /** The recurring rules that are On, on hold or not, but for the one being saved; read under the workspace's rule lock. */
    static async countRecurringOn(db: PrismaTx, ctx: Ctx, exceptId: string | null): Promise<number> {
        return db.pmAutomationRule.count({ where: { tenantId: ctx.tenantId, triggerEvent: 'RULE_SCHEDULE_FIRED', status: 'ENABLED', deletedAt: null, ...(exceptId ? { id: { not: exceptId } } : {}) } });
    }

    // ─── As people make and change them (A35d) ────────────────────────────

    /** The workspace's rule lock, taken first by every save: two of them never each close half of a cycle. */
    static async lockWorkspaceRules(db: PrismaTx, ctx: Ctx): Promise<void> {
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`pm-automation-rules:${ctx.tenantId}`}, 0))`;
    }

    /** The rule's row, held for a save: the engine's own writes to it wait. */
    static async lockForWrite(db: PrismaTx, ctx: Ctx, id: string): Promise<void> {
        await db.$queryRaw`SELECT 1 FROM "pm"."PmAutomationRule" WHERE "id" = ${id} AND "tenantId" = ${ctx.tenantId} FOR UPDATE`;
    }

    /** One rule the caller sees, an archived one included (the caller decides): the workspace's, or of a project they see. */
    static async visibleRow(db: PrismaTx, ctx: Ctx, v: ProjectVisibility, id: string): Promise<RuleRow | null> {
        return db.pmAutomationRule.findFirst({ where: { id, tenantId: ctx.tenantId, ...ofVisibleProjectWhere(v) }, select: ruleRowSelect });
    }

    /** One rule whoever asks: the engine's, and a save's reading back of what it wrote. */
    static async getRow(db: PrismaTx, ctx: Ctx, id: string): Promise<RuleRow | null> {
        return db.pmAutomationRule.findFirst({ where: { id, tenantId: ctx.tenantId }, select: ruleRowSelect });
    }

    /** Those the caller sees, the newest first, at most `take`; archived ones only by their status. */
    static async list(db: PrismaTx, ctx: Ctx, v: ProjectVisibility, { held, status, ...named }: RuleListFilters, take: number): Promise<RuleRow[]> {
        return db.pmAutomationRule.findMany({
            where: { tenantId: ctx.tenantId, ...named, ...(status ? { status } : { deletedAt: null }), ...(held === undefined ? {} : { heldAt: held ? { not: null } : null }), ...ofVisibleProjectWhere(v) },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take,
            select: ruleRowSelect,
        });
    }

    /** The live rules that send a notice, as Settings reads which channels they name (A38e): whoever removes a channel is told how many name it, and which projects' only of those they see. */
    static async liveNotices(db: PrismaTx, ctx: Ctx): Promise<Array<Pick<RuleRow, 'id' | 'projectId' | 'actionType' | 'actionConfigJson'>>> {
        return db.pmAutomationRule.findMany({ where: { tenantId: ctx.tenantId, deletedAt: null, actionType: 'NOTIFY' }, orderBy: { id: 'asc' }, take: NOTICES_READ, select: { id: true, projectId: true, actionType: true, actionConfigJson: true } });
    }

    static async create(db: PrismaTx, ctx: Ctx & Pick<RequestContext, 'userId'>, data: RuleWrite & { projectId: string | null }): Promise<RuleRow> {
        const row = await db.pmAutomationRule.create({ data: { ...data, tenantId: ctx.tenantId, createdByUserId: ctx.userId, updatedByUserId: ctx.userId }, select: ruleRowSelect });
        recordNotice(db, ctx.tenantId, noticeOf(row));
        return row;
    }

    /** A change of the version read; `null` when it has moved on. */
    static async updateVersioned(db: PrismaTx, ctx: Ctx & Pick<RequestContext, 'userId'>, id: string, version: number, data: RuleChange): Promise<RuleRow | null> {
        const { count } = await db.pmAutomationRule.updateMany({ where: { id, tenantId: ctx.tenantId, version, deletedAt: null }, data: { ...data, updatedByUserId: ctx.userId, version: { increment: 1 } } });
        const row = count > 0 ? await AutomationRuleRepository.getRow(db, ctx, id) : null;
        if (row) recordNotice(db, ctx.tenantId, noticeOf(row));
        return row;
    }

    /** The live rules among `ids` the caller sees, and whose they are. */
    static async liveByIds(db: PrismaTx, ctx: Ctx, v: ProjectVisibility, ids: readonly string[]) {
        return db.pmAutomationRule.findMany({ where: { tenantId: ctx.tenantId, id: { in: [...ids] }, deletedAt: null, ...ofVisibleProjectWhere(v) }, take: ids.length, select: { id: true, projectId: true } });
    }

    /** Which rule each live rule is followed by. */
    static async chainEdges(db: PrismaTx, ctx: Ctx) {
        return db.pmAutomationRule.findMany({
            where: { tenantId: ctx.tenantId, deletedAt: null, OR: [{ nextRuleId: { not: null } }, { elseRuleId: { not: null } }] },
            orderBy: { id: 'asc' },
            take: CHAIN_EDGES_READ,
            select: { id: true, nextRuleId: true, elseRuleId: true },
        });
    }

    /** The live rules the caller sees: all, those that run, and those on hold. */
    static async counts(db: PrismaTx, ctx: Ctx, v: ProjectVisibility): Promise<{ totalRules: number; enabledRules: number; heldRules: number }> {
        const live = { tenantId: ctx.tenantId, deletedAt: null, ...ofVisibleProjectWhere(v) };
        return {
            totalRules: await db.pmAutomationRule.count({ where: live }),
            enabledRules: await db.pmAutomationRule.count({ where: { ...live, status: 'ENABLED', heldAt: null } }),
            heldRules: await db.pmAutomationRule.count({ where: { ...live, heldAt: { not: null } } }),
        };
    }

    /** The rules' names, archived ones included. An item keeps what a rule did to it when it moves on, so a rule of a project the reader does not see is left out (8.4b). */
    static async namesByIds(db: PrismaTx, ctx: Ctx, v: ProjectVisibility, ids: readonly string[]): Promise<Map<string, string>> {
        const rows = ids.length === 0 ? [] : await db.pmAutomationRule.findMany({ where: { tenantId: ctx.tenantId, id: { in: [...ids] }, ...ofVisibleProjectWhere(v) }, take: ids.length, select: { id: true, name: true } });
        return new Map(rows.map((r) => [r.id, r.name]));
    }
}
