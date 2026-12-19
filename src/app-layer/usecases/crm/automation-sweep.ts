/**
 * CRM's idle-deal sweep (Inflect Business P11.3a): for one workspace, find the
 * deals each enabled CRM rule should follow up and emit one `CRM_DEAL_IDLE`
 * event per deal on the one automation bus. The sweep creates NOTHING itself:
 * the event dispatcher claims an execution per event and rule, and CRM's
 * declared action (`automation-firings.ts`) decides again, as the rule's
 * author, before it creates a follow-up.
 *
 * Run by the `crm-automation-sweep` job, which the Platform's
 * `module-automation-sweep-dispatch` enqueues for every workspace with an
 * enabled CRM rule; the executor registry asks that the workspace still holds
 * CRM before it runs (D16).
 *
 * Every rule considered leaves one run row (`CrmAutomationRun`), whatever the
 * outcome: SWEPT with its counts, AUTHOR_NOT_AUTHORISED when the author has
 * left or lost `crm.team_manage` (nothing is planned or emitted), BRAKE when
 * CRM's automation brake is on. Each event names the rule, the revision it was
 * planned under, the deal's idle period and the run (`runId`, the run row's
 * own id, chosen before anything is emitted), and its stable key names the
 * run, so a later sweep can retry a period whose execution failed while the
 * firing's own unique key keeps the period to one follow-up. The run row is
 * written whatever happens to the emitting, so every event's run exists
 * (P11.H: run ids reconcile with executions and firings).
 */
import { randomUUID } from 'crypto';
import type { RequestContext } from '@/app-layer/types';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { emitAutomationEvent } from '@/app-layer/automation/automation-bus';
import { runInTenantContext, runInTenantReadContext } from '@/lib/db-context';
import { logger } from '@/lib/observability/logger';
import { CRM_AUTOMATION_ACTIVE } from '@/lib/crm/automation-brake';
import { CRM_DEAL_IDLE_EVENT, idleDealStableKey } from '@/lib/crm/automation-rules';
import { CRM_AUTOMATION_RULES_MAX, configOfRevision, planIdleDealsInTx, readCrmRuleAuthor } from './automation-rules';

/** The job's name, which every context and log line of the sweep carries. */
export const CRM_AUTOMATION_SWEEP_JOB = 'crm-automation-sweep' as const;

export type CrmAutomationRunOutcome = 'SWEPT' | 'AUTHOR_NOT_AUTHORISED' | 'BRAKE';

export interface CrmAutomationRuleSweep {
    /** The run row's id, chosen before anything is emitted; every event the run emitted names it. */
    runId: string;
    ruleId: string;
    revision: number;
    outcome: CrmAutomationRunOutcome;
    dealsConsidered: number;
    eventsEmitted: number;
    heldByLimit: number;
    truncated: boolean;
}

export interface CrmAutomationSweepOutcome {
    tenantId: string;
    rules: CrmAutomationRuleSweep[];
    /** Rules that failed to sweep; each is logged and left for the next run. */
    failed: number;
    /** More enabled rules than one sweep reads (never more than the workspace may keep). */
    truncated: boolean;
}

interface SweptRule {
    id: string;
    createdByUserId: string | null;
    revision: { id: string; revision: number; idleDays: number; cooldownDays: number; dailyLimit: number; pipelineId: string | null; taskTitle: string; taskDueInDays: number } | null;
}

/** Every enabled CRM rule of the workspace, each with its revision in force. */
async function readEnabledRules(systemCtx: RequestContext): Promise<{ rules: SweptRule[]; truncated: boolean }> {
    return runInTenantReadContext(systemCtx, async (db) => {
        const rows = await db.automationRule.findMany({
            where: { tenantId: systemCtx.tenantId, sourceModule: 'CRM', status: 'ENABLED', deletedAt: null },
            select: { id: true, createdByUserId: true },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: CRM_AUTOMATION_RULES_MAX + 1,
        });
        const truncated = rows.length > CRM_AUTOMATION_RULES_MAX;
        const page = truncated ? rows.slice(0, CRM_AUTOMATION_RULES_MAX) : rows;
        if (page.length === 0) return { rules: [], truncated };
        const revisions = await db.crmAutomationRuleRevision.findMany({
            where: { tenantId: systemCtx.tenantId, automationRuleId: { in: page.map((r) => r.id) } },
            select: {
                id: true,
                automationRuleId: true,
                revision: true,
                idleDays: true,
                cooldownDays: true,
                dailyLimit: true,
                pipelineId: true,
                taskTitle: true,
                taskDueInDays: true,
            },
            orderBy: [{ automationRuleId: 'asc' }, { revision: 'desc' }],
            distinct: ['automationRuleId'],
            take: page.length,
        });
        const latest = new Map(revisions.map((r) => [r.automationRuleId, r]));
        return {
            rules: page.map((r) => ({ id: r.id, createdByUserId: r.createdByUserId, revision: latest.get(r.id) ?? null })),
            truncated,
        };
    });
}

async function recordRun(systemCtx: RequestContext, sweep: CrmAutomationRuleSweep, startedAt: Date): Promise<void> {
    await runInTenantContext(systemCtx, (db) =>
        db.crmAutomationRun.create({
            data: {
                id: sweep.runId,
                tenantId: systemCtx.tenantId,
                automationRuleId: sweep.ruleId,
                revision: sweep.revision,
                outcome: sweep.outcome,
                dealsConsidered: sweep.dealsConsidered,
                eventsEmitted: sweep.eventsEmitted,
                heldByLimit: sweep.heldByLimit,
                truncated: sweep.truncated,
                startedAt,
                // The application's clock for both ends, never the database's
                // for one of them.
                finishedAt: new Date(),
            },
            select: { id: true },
        }),
    );
}

/** Record a run that stopped part way; a failure to record is logged, never thrown over the first. */
async function recordPartialRun(systemCtx: RequestContext, progress: CrmAutomationRuleSweep, startedAt: Date): Promise<void> {
    try {
        await recordRun(systemCtx, { ...progress, truncated: true }, startedAt);
    } catch (err) {
        logger.error('crm-automation.partial_run_unrecorded', {
            component: CRM_AUTOMATION_SWEEP_JOB,
            tenantId: systemCtx.tenantId,
            ruleId: progress.ruleId,
            runId: progress.runId,
            error: err instanceof Error ? err.message : String(err),
        });
    }
}

/**
 * Sweep one rule: plan as its author, emit one event per deal due a follow-up.
 * `progress` holds what has been emitted so far, so a run that stops part way
 * still records the events it sent.
 */
async function sweepRule(
    systemCtx: RequestContext,
    rule: SweptRule & { revision: NonNullable<SweptRule['revision']> },
    now: Date,
    progress: CrmAutomationRuleSweep,
): Promise<CrmAutomationRuleSweep> {
    const { runId } = progress;
    if (!CRM_AUTOMATION_ACTIVE) return Object.assign(progress, { outcome: 'BRAKE' as const });
    const author = await readCrmRuleAuthor(systemCtx.tenantId, rule.createdByUserId, rule.id, CRM_AUTOMATION_SWEEP_JOB);
    if (!author) return Object.assign(progress, { outcome: 'AUTHOR_NOT_AUTHORISED' as const });

    const config = configOfRevision(rule.revision);
    const plan = await runInTenantReadContext(author, (db) => planIdleDealsInTx(db, author, rule.id, config, now));
    progress.dealsConsidered = plan.candidates.length;
    progress.heldByLimit = plan.candidates.filter((c) => c.decision === 'LIMIT_REACHED').length;
    progress.truncated = plan.truncated;
    // The run's id names every event's stable key, so a later run's event is
    // a new execution: a period whose earlier execution failed is retried.
    for (const candidate of plan.candidates) {
        if (candidate.decision !== 'FIRE') continue;
        await emitAutomationEvent(author, {
            event: CRM_DEAL_IDLE_EVENT,
            entityType: 'CrmDeal',
            entityId: candidate.dealId,
            actorUserId: author.userId,
            stableKey: idleDealStableKey({
                dealId: candidate.dealId,
                idleSince: candidate.idleSince,
                revision: rule.revision.revision,
                runId,
            }),
            data: {
                automationRuleId: rule.id,
                revision: rule.revision.revision,
                dealId: candidate.dealId,
                idleSince: candidate.idleSince.toISOString(),
                runId,
            },
        });
        progress.eventsEmitted += 1;
    }
    return progress;
}

/** Sweep every enabled CRM rule of one workspace. */
export async function sweepCrmAutomationRules(tenantId: string, now: Date = new Date()): Promise<CrmAutomationSweepOutcome> {
    const systemCtx = await buildTenantSystemJobContext({ tenantId, job: CRM_AUTOMATION_SWEEP_JOB });
    const outcome: CrmAutomationSweepOutcome = { tenantId, rules: [], failed: 0, truncated: false };
    // A context built for a workspace that does not hold CRM reads no CRM rule
    // (the row policy), so there is nothing to sweep.
    if (!(systemCtx.heldModules ?? []).includes('CRM')) return outcome;
    const { rules, truncated } = await readEnabledRules(systemCtx);
    outcome.truncated = truncated;
    for (const rule of rules) {
        if (!rule.revision) {
            // Every rule is written with revision 1 in its creating
            // transaction; a rule without one is not CRM's to act on.
            outcome.failed += 1;
            logger.warn('crm-automation.rule_without_revision', { component: CRM_AUTOMATION_SWEEP_JOB, tenantId, ruleId: rule.id });
            continue;
        }
        const startedAt = new Date();
        // The run's id is chosen first: every event names it, and the run row
        // is written with it whether or not the emitting finished.
        const progress: CrmAutomationRuleSweep = {
            runId: randomUUID(),
            ruleId: rule.id,
            revision: rule.revision.revision,
            outcome: 'SWEPT',
            dealsConsidered: 0,
            eventsEmitted: 0,
            heldByLimit: 0,
            truncated: false,
        };
        try {
            let sweep: CrmAutomationRuleSweep;
            try {
                sweep = await sweepRule(systemCtx, { ...rule, revision: rule.revision }, now, progress);
            } catch (err) {
                // Events already sent name this run, so the run is recorded
                // with what it sent; the rest is the next run's (truncated).
                if (progress.eventsEmitted > 0) await recordPartialRun(systemCtx, progress, startedAt);
                throw err;
            }
            await recordRun(systemCtx, sweep, startedAt);
            outcome.rules.push(sweep);
        } catch (err) {
            outcome.failed += 1;
            logger.error('crm-automation.sweep_failed', {
                component: CRM_AUTOMATION_SWEEP_JOB,
                tenantId,
                ruleId: rule.id,
                runId: progress.runId,
                eventsEmitted: progress.eventsEmitted,
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }
    return outcome;
}
