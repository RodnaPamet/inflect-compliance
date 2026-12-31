/**
 * CRM's idle-deal rule acting (Inflect Business P11.3a): one `CRM_DEAL_IDLE`
 * event, claimed by the event dispatcher for one CRM rule, becomes at most one
 * follow-up on the shared task engine (U23).
 *
 * Reached only through the executor (`runModuleRuleAction`, which has already
 * asked that the workspace still holds CRM). Everything the sweep decided is
 * decided AGAIN here, as the rule's author, under a lock per rule, because the
 * event may be old: a replay, a second worker's copy, an event emitted before
 * the rule was paused or changed, or before the deal moved.
 *
 * In order, each a named outcome:
 * - the event names this rule (`CRM_AUTOMATION_EVENT_MISMATCH` otherwise, a failure);
 * - the brake is off (`BRAKE`);
 * - the author is still an ACTIVE member holding `crm.team_manage` in a
 *   workspace holding CRM (`AUTHOR_NOT_AUTHORISED`, a failure);
 * - the rule is still ENABLED (`PAUSED`) and the event's revision is the one
 *   in force (`REVISION_SUPERSEDED`);
 * - the deal is one the author sees (`DEAL_NOT_VISIBLE`), still open and
 *   unchanged since the event's idle period began (`NO_LONGER_IDLE`), in the
 *   rule's pipeline (`NOT_IN_PIPELINE`) and idle long enough (`NOT_IDLE_YET`);
 * - this period has not fired already (`ALREADY_FIRED`, answering the firing
 *   that exists), the deal is out of its cooldown (`COOLDOWN`), and the rule
 *   has firings left today (`LIMIT_REACHED`).
 * Only then is the follow-up created, with the firing row, in one transaction:
 * the firing's unique key (rule, deal, idle period) is what keeps one period
 * to one follow-up whatever races.
 *
 * A skip is the rule working, so it settles the execution SUCCEEDED with the
 * reason; a refusal of authority settles it FAILED. Nothing here throws to the
 * dispatcher: an unexpected error is `{ ok: false }` with its message.
 */
import type { ActionResult } from '@/app-layer/automation/action-executor';
import type { ModuleRuleActionEvent, ModuleRuleActionRule } from '@/app-layer/automation/module-actions';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { logger } from '@/lib/observability/logger';
import { CONFINED_ROLES } from '@/lib/roles';
import { localDateOf } from '@/lib/tasks/deadline';
import { nextLocalDay } from '@/lib/crm/booking-slots';
import { CRM_AUTOMATION_ACTIVE } from '@/lib/crm/automation-brake';
import {
    decideIdleDeal,
    idleDealTaskKey,
    limitWindowStart,
    parseCrmDealIdleEventData,
    type CrmDealIdleEventData,
} from '@/lib/crm/automation-rules';
import { moduleTasksChanged } from '@/app-layer/usecases/task-module';
import { seatedOf } from '@/lib/server/module-seat-people';
import { configOfRevision, readCrmRuleAuthor } from './automation-rules';
import { CRM_DEFAULT_TIME_ZONE, createCrmTaskInTx } from './tasks';
import { visibleDealWhere } from './policy';

/** Why a firing created nothing, when that is the rule working. */
export type CrmFiringSkip =
    | 'BRAKE'
    | 'PAUSED'
    | 'REVISION_SUPERSEDED'
    | 'DEAL_NOT_VISIBLE'
    | 'NO_LONGER_IDLE'
    | 'NOT_IN_PIPELINE'
    | 'NOT_IDLE_YET'
    | 'ALREADY_FIRED'
    | 'COOLDOWN'
    | 'LIMIT_REACHED';

export type CrmFiringOutcome =
    | { kind: 'FIRED'; firingId: string; taskId: string }
    | { kind: 'SKIPPED'; skip: CrmFiringSkip; firingId?: string; taskId?: string }
    | { kind: 'REFUSED'; reason: 'CRM_AUTOMATION_EVENT_MISMATCH' | 'AUTHOR_NOT_AUTHORISED' };

function resultOf(outcome: CrmFiringOutcome, data: CrmDealIdleEventData | null): ActionResult {
    const detail = {
        module: 'CRM',
        kind: 'IDLE_DEAL_FOLLOW_UP',
        dealId: data?.dealId ?? null,
        revision: data?.revision ?? null,
        runId: data?.runId ?? null,
    };
    if (outcome.kind === 'FIRED') {
        return {
            ok: true,
            summary: 'CRM follow-up created',
            detail: { ...detail, firingId: outcome.firingId, taskId: outcome.taskId },
        };
    }
    if (outcome.kind === 'SKIPPED') {
        return {
            ok: true,
            summary: `CRM rule skipped: ${outcome.skip}`,
            detail: { ...detail, skipped: outcome.skip, ...(outcome.firingId ? { firingId: outcome.firingId, taskId: outcome.taskId } : {}) },
        };
    }
    return { ok: false, summary: `${outcome.reason}: the CRM rule did not act`, detail: { ...detail, reason: outcome.reason } };
}

/** Lock one rule's firings for the rest of the transaction. */
async function lockRuleFirings(db: PrismaTx, ruleId: string): Promise<void> {
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`crm-automation-firing:${ruleId}`}))`;
}

/** The follow-up's deadline: a calendar day, `taskDueInDays` after today, in CRM's zone. */
function dueDay(now: Date, days: number): string {
    let on = localDateOf(now, CRM_DEFAULT_TIME_ZONE);
    for (let i = 0; i < days; i += 1) on = nextLocalDay(on);
    return on;
}

/** Decide and, when due, create the follow-up, as `author`, in one transaction. */
async function fireAsAuthor(
    author: RequestContext,
    ruleId: string,
    data: CrmDealIdleEventData,
    executionId: string | null,
    now: Date,
): Promise<CrmFiringOutcome> {
    return runInTenantContext(author, async (db) => {
        await lockRuleFirings(db, ruleId);
        const rule = await db.automationRule.findFirst({
            where: { id: ruleId, tenantId: author.tenantId, sourceModule: 'CRM' },
            select: {
                status: true,
                deletedAt: true,
                crmRevisions: {
                    select: {
                        id: true,
                        revision: true,
                        idleDays: true,
                        cooldownDays: true,
                        dailyLimit: true,
                        pipelineId: true,
                        taskTitle: true,
                        taskDueInDays: true,
                    },
                    orderBy: { revision: 'desc' },
                    take: 1,
                },
            },
        });
        if (!rule || rule.status !== 'ENABLED' || rule.deletedAt) return { kind: 'SKIPPED', skip: 'PAUSED' };
        const latest = rule.crmRevisions[0];
        if (!latest || latest.revision !== data.revision) return { kind: 'SKIPPED', skip: 'REVISION_SUPERSEDED' };
        const config = configOfRevision(latest);
        const deal = await db.crmDeal.findFirst({
            where: { id: data.dealId, tenantId: author.tenantId, ...visibleDealWhere(author) },
            select: {
                id: true,
                closedAt: true,
                updatedAt: true,
                pipelineId: true,
                ownerUserId: true,
                account: { select: { id: true, visibility: true, ownerUserId: true } },
            },
        });
        if (!deal) return { kind: 'SKIPPED', skip: 'DEAL_NOT_VISIBLE' };
        if (deal.closedAt || deal.updatedAt.getTime() !== data.idleSince.getTime()) return { kind: 'SKIPPED', skip: 'NO_LONGER_IDLE' };
        const existing = await db.crmAutomationFiring.findFirst({
            where: { tenantId: author.tenantId, automationRuleId: ruleId, dealId: deal.id, idleSince: data.idleSince },
            select: { id: true, createdTaskId: true },
        });
        const [last, firedToday] = await Promise.all([
            db.crmAutomationFiring.findFirst({
                where: { tenantId: author.tenantId, automationRuleId: ruleId, dealId: deal.id },
                select: { createdAt: true },
                orderBy: { createdAt: 'desc' },
            }),
            db.crmAutomationFiring.count({
                where: { tenantId: author.tenantId, automationRuleId: ruleId, createdAt: { gt: limitWindowStart(now) } },
            }),
        ]);
        const decision = decideIdleDeal(
            config,
            {
                closed: false,
                pipelineId: deal.pipelineId,
                idleSince: deal.updatedAt,
                firedForPeriod: existing !== null,
                lastFiredAt: last?.createdAt ?? null,
            },
            now,
            config.dailyLimit - firedToday,
        );
        if (decision === 'ALREADY_FIRED' && existing) {
            return { kind: 'SKIPPED', skip: 'ALREADY_FIRED', firingId: existing.id, taskId: existing.createdTaskId };
        }
        if (decision !== 'FIRE') return { kind: 'SKIPPED', skip: decision === 'CLOSED' ? 'NO_LONGER_IDLE' : decision };

        // Who the follow-up goes to: a private account's owner (its tasks are
        // only ever theirs), else the deal's owner while an ACTIVE member with a
        // seat, else nobody yet.
        let assigneeUserId: string | null = null;
        if (deal.account.visibility === 'PRIVATE') {
            assigneeUserId = deal.account.ownerUserId;
        } else if (deal.ownerUserId) {
            const member = await db.tenantMembership.findFirst({
                where: { tenantId: author.tenantId, userId: deal.ownerUserId, status: 'ACTIVE', role: { notIn: [...CONFINED_ROLES] } },
                select: { id: true },
            });
            assigneeUserId = member ? ((await seatedOf(db, author.tenantId, 'CRM', [deal.ownerUserId]))[0] ?? null) : null;
        }
        const { task } = await createCrmTaskInTx(db, author, {
            account: deal.account,
            dealId: deal.id,
            title: config.taskTitle,
            description: null,
            assigneeUserId,
            deadline: { kind: 'DATE', on: dueDay(now, config.taskDueInDays), timeZone: CRM_DEFAULT_TIME_ZONE },
            createKey: idleDealTaskKey(ruleId, deal.id, data.idleSince),
            timelineExtra: { automationRuleId: ruleId, automationRevision: latest.revision },
        });
        const firing = await db.crmAutomationFiring.create({
            data: {
                tenantId: author.tenantId,
                automationRuleId: ruleId,
                revisionId: latest.id,
                dealId: deal.id,
                idleSince: data.idleSince,
                executionId,
                createdTaskId: task.id,
            },
            select: { id: true },
        });
        await logEvent(db, author, {
            action: 'CRM_AUTOMATION_RULE_FIRED',
            entityType: 'AutomationRule',
            entityId: ruleId,
            details: 'CRM rule created a follow-up',
            detailsJson: {
                category: 'custom',
                event: 'crm_automation_rule_fired',
                firingId: firing.id,
                dealId: deal.id,
                taskId: task.id,
                revision: latest.revision,
                executionId,
                runId: data.runId,
            },
        });
        return { kind: 'FIRED', firingId: firing.id, taskId: task.id };
    });
}

/**
 * Act on one `CRM_DEAL_IDLE` event for one CRM rule. Never throws: every
 * outcome, an unexpected error included, is an action result.
 */
export async function applyCrmIdleDealFiring(
    rule: ModuleRuleActionRule,
    event: ModuleRuleActionEvent,
    now: Date = new Date(),
): Promise<ActionResult> {
    const data = parseCrmDealIdleEventData(event.data);
    try {
        if (!data || data.automationRuleId !== rule.id) {
            return resultOf({ kind: 'REFUSED', reason: 'CRM_AUTOMATION_EVENT_MISMATCH' }, data);
        }
        if (!CRM_AUTOMATION_ACTIVE) return resultOf({ kind: 'SKIPPED', skip: 'BRAKE' }, data);
        const author = await readCrmRuleAuthor(event.tenantId, rule.createdByUserId, rule.id, 'crm-automation-firing');
        if (!author) return resultOf({ kind: 'REFUSED', reason: 'AUTHOR_NOT_AUTHORISED' }, data);
        const outcome = await fireAsAuthor(author, rule.id, data, event.executionId ?? null, now);
        // The task list caches for a minute; a created follow-up moves it.
        if (outcome.kind === 'FIRED') await moduleTasksChanged(author);
        return resultOf(outcome, data);
    } catch (err) {
        // A second worker's copy of the same firing loses on the unique key
        // after the first committed: the next event (or this one, retried by
        // the next sweep) answers ALREADY_FIRED.
        const message = err instanceof Error ? err.message : String(err);
        logger.warn('crm-automation.firing_failed', {
            component: 'crm-automation',
            ruleId: rule.id,
            tenantId: event.tenantId,
            error: message,
        });
        return { ok: false, summary: `CRM rule failed: ${message.slice(0, 200)}`, detail: { module: 'CRM', dealId: data?.dealId ?? null } };
    }
}
