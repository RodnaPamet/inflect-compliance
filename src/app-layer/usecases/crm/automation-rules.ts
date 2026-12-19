/**
 * CRM's automation rules (Inflect Business P11.3a): the idle-deal rule, made,
 * changed, paused and previewed by a sales manager.
 *
 * A CRM rule IS a Platform `AutomationRule` (`sourceModule = CRM`, trigger
 * `CRM_DEAL_IDLE`, action `CREATE_TASK`, action configuration
 * `{ module: 'CRM', kind: 'IDLE_DEAL_FOLLOW_UP' }`), so it fires through the
 * one automation backbone: CRM's sweep emits the event, the event dispatcher
 * claims an execution per rule, and the executor hands the rule to CRM's
 * declared action (`automation-firings.ts`). This file is the only writer of
 * CRM's rules; the generic automation surface refuses CRM's event and never
 * lists a module's rule.
 *
 * What the backbone does not know is kept by CRM: each change is a new
 * REVISION (written once, `revision = previous + 1` by trigger), and the
 * rule's events name the revision they were emitted under, so an event
 * emitted before a change creates nothing after it. The rule's trigger,
 * action, action configuration and author are frozen by the database
 * (`automation_rule_module_guard`); the label, the status and the revisions
 * are what a manager changes.
 *
 * Who: a person holding `crm.team_manage` (never a key), for every act here.
 * A rule ACTS AS ITS AUTHOR whenever it fires: it sees only the deals its
 * author may see, and it stops (`AUTHOR_NOT_AUTHORISED`) once its author
 * leaves or loses the key. Another manager pauses it or makes a new one.
 */
import { createHash } from 'node:crypto';
import { Prisma, type AutomationRuleStatus } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, runInTenantReadContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { canonicalJson } from '@/lib/canonical-json';
import { singleLineText } from '@/lib/crm/invoice-reference';
import {
    CRM_DEAL_IDLE_EVENT,
    CRM_RULE_ACTION_CONFIG,
    CRM_RULE_DEFAULTS,
    CRM_RULE_LABEL_MAX,
    CRM_RULE_NUMBERS,
    CRM_RULE_TASK_TITLE_MAX,
    crmRuleHashInput,
    crmArchivedRuleName,
    crmRuleLabel,
    crmRuleName,
    decideIdleDeal,
    idleCutoff,
    limitWindowStart,
    ruleNumberWithin,
    type CrmAutomationRuleStatus,
    type CrmIdleDealRuleConfig,
    type CrmRuleNumber,
    type IdleDealDecision,
} from '@/lib/crm/automation-rules';
import { resolveMemberContextWithReason } from '@/app-layer/context-system';
import { assertCrmAutomationManager, holdsCrmKey, isRecordId, visibleDealWhere } from './policy';
import { isUniqueViolation } from './records';

/** The most CRM rules a workspace keeps that are not archived. */
export const CRM_AUTOMATION_RULES_MAX = 20;
/** The most idle deals one run of the sweep, or one preview, reads for a rule. */
export const CRM_AUTOMATION_READ_MAX = 500;
/** How much history a rule's page reads. */
export const CRM_AUTOMATION_HISTORY = { revisions: 50, runs: 20, firings: 50 } as const;

/** A rule's status as a manager reads it. */
function statusOf(status: AutomationRuleStatus): CrmAutomationRuleStatus {
    if (status === 'ENABLED') return 'ENABLED';
    if (status === 'ARCHIVED') return 'ARCHIVED';
    return 'PAUSED';
}

function storedStatus(status: CrmAutomationRuleStatus): AutomationRuleStatus {
    return status === 'PAUSED' ? 'DISABLED' : status;
}

/** The SHA-256 of a configuration's canonical form, as lowercase hex. */
export function crmRuleConfigHash(config: CrmIdleDealRuleConfig): string {
    return createHash('sha256').update(canonicalJson(crmRuleHashInput(config)), 'utf8').digest('hex');
}

// ─── Input ──────────────────────────────────────────────────────────

/** A configuration as a manager states it; a missing number keeps the current one (or the default). */
export interface CrmAutomationRuleConfigInput {
    idleDays?: number;
    cooldownDays?: number;
    dailyLimit?: number;
    pipelineId?: string | null;
    taskTitle?: string;
    taskDueInDays?: number;
}

export interface CrmAutomationRuleCreateInput extends CrmAutomationRuleConfigInput {
    label: string;
    taskTitle: string;
    /** Whether it fires from the next sweep; a new rule is paused unless this is true. */
    enabled?: boolean;
}

export interface CrmAutomationRuleReviseInput extends CrmAutomationRuleConfigInput {
    /** The revision the manager read: a change on another revision is 409 `CRM_STALE_VERSION`. */
    expectedRevision: number;
    label?: string;
}

function ruleLabel(value: string | null | undefined): string {
    const label = singleLineText(value);
    if (!label) throw badRequest('A rule needs a name.', { reason: 'CRM_AUTOMATION_RULE_LABEL_REQUIRED' });
    if (label.length > CRM_RULE_LABEL_MAX) {
        throw badRequest('The name is too long.', { reason: 'CRM_AUTOMATION_RULE_LABEL_TOO_LONG', max: CRM_RULE_LABEL_MAX });
    }
    return label;
}

function ruleTaskTitle(value: string | null | undefined): string {
    const title = singleLineText(value);
    if (!title) throw badRequest('A follow-up needs a title.', { reason: 'CRM_AUTOMATION_TASK_TITLE_REQUIRED' });
    if (title.length > CRM_RULE_TASK_TITLE_MAX) {
        throw badRequest('The title is too long.', { reason: 'CRM_AUTOMATION_TASK_TITLE_TOO_LONG', max: CRM_RULE_TASK_TITLE_MAX });
    }
    return title;
}

function ruleNumber(field: CrmRuleNumber, value: number | undefined, fallback: number): number {
    const chosen = value === undefined ? fallback : value;
    if (!ruleNumberWithin(field, chosen)) {
        const { min, max } = CRM_RULE_NUMBERS[field];
        throw badRequest('That number is outside what the rule allows.', { reason: 'CRM_AUTOMATION_RULE_NUMBER', field, min, max });
    }
    return chosen;
}

/** A whole configuration: the input over `base` (the revision in force), else over the defaults. */
export function crmRuleConfigFrom(input: CrmAutomationRuleConfigInput, base: CrmIdleDealRuleConfig | null): CrmIdleDealRuleConfig {
    const fallback = base ?? { ...CRM_RULE_DEFAULTS, pipelineId: null, taskTitle: '' };
    const pipelineId = input.pipelineId === undefined ? fallback.pipelineId : input.pipelineId;
    if (pipelineId !== null && !isRecordId(pipelineId)) {
        throw notFound('Pipeline not found.', { reason: 'CRM_PIPELINE_NOT_FOUND' });
    }
    return {
        ruleKind: 'IDLE_DEAL_FOLLOW_UP',
        idleDays: ruleNumber('idleDays', input.idleDays, fallback.idleDays),
        cooldownDays: ruleNumber('cooldownDays', input.cooldownDays, fallback.cooldownDays),
        dailyLimit: ruleNumber('dailyLimit', input.dailyLimit, fallback.dailyLimit),
        pipelineId,
        taskTitle: ruleTaskTitle(input.taskTitle === undefined ? fallback.taskTitle : input.taskTitle),
        taskDueInDays: ruleNumber('taskDueInDays', input.taskDueInDays, fallback.taskDueInDays),
    };
}

async function assertPipeline(db: PrismaTx, ctx: RequestContext, pipelineId: string | null): Promise<void> {
    if (pipelineId === null) return;
    const pipeline = await db.crmPipeline.findFirst({ where: { id: pipelineId, tenantId: ctx.tenantId }, select: { id: true } });
    if (!pipeline) throw notFound('Pipeline not found.', { reason: 'CRM_PIPELINE_NOT_FOUND' });
}

// ─── Reads ──────────────────────────────────────────────────────────

const revisionSelect = {
    id: true,
    revision: true,
    ruleKind: true,
    idleDays: true,
    cooldownDays: true,
    dailyLimit: true,
    pipelineId: true,
    taskTitle: true,
    taskDueInDays: true,
    configHash: true,
    createdByUserId: true,
    createdAt: true,
} as const satisfies Prisma.CrmAutomationRuleRevisionSelect;

type RevisionRow = Prisma.CrmAutomationRuleRevisionGetPayload<{ select: typeof revisionSelect }>;

/** A revision's configuration, as the pure rules read it. */
export function configOfRevision(row: Pick<RevisionRow, 'idleDays' | 'cooldownDays' | 'dailyLimit' | 'pipelineId' | 'taskTitle' | 'taskDueInDays'>): CrmIdleDealRuleConfig {
    return {
        ruleKind: 'IDLE_DEAL_FOLLOW_UP',
        idleDays: row.idleDays,
        cooldownDays: row.cooldownDays,
        dailyLimit: row.dailyLimit,
        pipelineId: row.pipelineId,
        taskTitle: row.taskTitle,
        taskDueInDays: row.taskDueInDays,
    };
}

export interface CrmAutomationRevisionView {
    id: string;
    revision: number;
    config: CrmIdleDealRuleConfig;
    configHash: string;
    createdByUserId: string;
    createdAt: Date;
}

function revisionView(row: RevisionRow): CrmAutomationRevisionView {
    return {
        id: row.id,
        revision: row.revision,
        config: configOfRevision(row),
        configHash: row.configHash,
        createdByUserId: row.createdByUserId,
        createdAt: row.createdAt,
    };
}

const ruleSelect = {
    id: true,
    name: true,
    status: true,
    createdByUserId: true,
    executionCount: true,
    lastTriggeredAt: true,
    createdAt: true,
    updatedAt: true,
    deletedAt: true,
    crmRevisions: { select: revisionSelect, orderBy: { revision: 'desc' }, take: 1 },
} as const satisfies Prisma.AutomationRuleSelect;

type RuleRow = Prisma.AutomationRuleGetPayload<{ select: typeof ruleSelect }>;

export interface CrmAutomationRuleView {
    id: string;
    label: string;
    status: CrmAutomationRuleStatus;
    /** The person the rule acts as whenever it fires (frozen). */
    authorUserId: string | null;
    current: CrmAutomationRevisionView;
    executionCount: number;
    lastTriggeredAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
}

function ruleView(row: RuleRow): CrmAutomationRuleView {
    const latest = row.crmRevisions[0];
    // Every CRM rule is written with its first revision in one transaction.
    if (!latest) throw notFound('Rule not found.', { reason: 'CRM_AUTOMATION_RULE_NOT_FOUND' });
    return {
        id: row.id,
        label: crmRuleLabel(row.name),
        status: statusOf(row.status),
        authorUserId: row.createdByUserId,
        current: revisionView(latest),
        executionCount: row.executionCount,
        lastTriggeredAt: row.lastTriggeredAt,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
    };
}

/** The rule's own where: a CRM rule of this workspace. */
function crmRuleWhere(ctx: RequestContext, ruleId?: string): Prisma.AutomationRuleWhereInput {
    return { tenantId: ctx.tenantId, sourceModule: 'CRM', ...(ruleId ? { id: ruleId } : {}) };
}

/** One CRM rule of this workspace, archived or not, as `lockCrmRuleInTx` reads it but unlocked. */
export async function readCrmRuleInTx(db: PrismaTx, ctx: RequestContext, ruleId: string): Promise<RuleRow> {
    if (!isRecordId(ruleId)) throw notFound('Rule not found.', { reason: 'CRM_AUTOMATION_RULE_NOT_FOUND' });
    const row = await db.automationRule.findFirst({ where: crmRuleWhere(ctx, ruleId), select: ruleSelect });
    if (!row) throw notFound('Rule not found.', { reason: 'CRM_AUTOMATION_RULE_NOT_FOUND' });
    return row;
}

/** Every CRM rule, archived ones only when asked. */
export async function listCrmAutomationRules(
    ctx: RequestContext,
    options: { includeArchived?: boolean } = {},
): Promise<{ rules: CrmAutomationRuleView[] }> {
    await assertCrmAutomationManager(ctx);
    const rows = await runInTenantReadContext(ctx, (db) =>
        db.automationRule.findMany({
            where: { ...crmRuleWhere(ctx), ...(options.includeArchived ? {} : { deletedAt: null }) },
            select: ruleSelect,
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: CRM_AUTOMATION_RULES_MAX * 5,
        }),
    );
    return { rules: rows.map(ruleView) };
}

export interface CrmAutomationRunView {
    id: string;
    revision: number;
    outcome: string;
    dealsConsidered: number;
    eventsEmitted: number;
    heldByLimit: number;
    truncated: boolean;
    startedAt: Date;
    finishedAt: Date;
}

export interface CrmAutomationFiringView {
    id: string;
    revisionId: string;
    dealId: string;
    idleSince: Date;
    executionId: string | null;
    createdTaskId: string;
    createdAt: Date;
}

export interface CrmAutomationRuleDetail extends CrmAutomationRuleView {
    revisions: CrmAutomationRevisionView[];
    runs: CrmAutomationRunView[];
    firings: CrmAutomationFiringView[];
    /** Whether the author may still make the rule fire: an ACTIVE member holding `crm.team_manage`. */
    authorMayFire: boolean;
}

/** Whether a rule's author still has the standing the rule acts with. */
export async function readCrmRuleAuthor(
    tenantId: string,
    authorUserId: string | null,
    ruleId: string,
    job: string,
): Promise<RequestContext | null> {
    if (!authorUserId) return null;
    const resolved = await resolveMemberContextWithReason({ tenantId, userId: authorUserId, job, discriminator: ruleId });
    if (!resolved.ok) return null;
    if (!(resolved.ctx.heldModules ?? []).includes('CRM')) return null;
    return holdsCrmKey(resolved.ctx, 'team_manage') ? resolved.ctx : null;
}

/** One rule with its revisions, its latest runs and firings, and whether its author still stands. */
export async function getCrmAutomationRule(ctx: RequestContext, ruleId: string): Promise<CrmAutomationRuleDetail> {
    await assertCrmAutomationManager(ctx, isRecordId(ruleId) ? ruleId : '-');
    const detail = await runInTenantReadContext(ctx, async (db) => {
        const row = await readCrmRuleInTx(db, ctx, ruleId);
        const [revisions, runs, firings] = await Promise.all([
            db.crmAutomationRuleRevision.findMany({
                where: { tenantId: ctx.tenantId, automationRuleId: row.id },
                select: revisionSelect,
                orderBy: { revision: 'desc' },
                take: CRM_AUTOMATION_HISTORY.revisions,
            }),
            db.crmAutomationRun.findMany({
                where: { tenantId: ctx.tenantId, automationRuleId: row.id },
                select: {
                    id: true,
                    revision: true,
                    outcome: true,
                    dealsConsidered: true,
                    eventsEmitted: true,
                    heldByLimit: true,
                    truncated: true,
                    startedAt: true,
                    finishedAt: true,
                },
                orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
                take: CRM_AUTOMATION_HISTORY.runs,
            }),
            db.crmAutomationFiring.findMany({
                where: { tenantId: ctx.tenantId, automationRuleId: row.id },
                select: { id: true, revisionId: true, dealId: true, idleSince: true, executionId: true, createdTaskId: true, createdAt: true },
                orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
                take: CRM_AUTOMATION_HISTORY.firings,
            }),
        ]);
        return { row, revisions, runs, firings };
    });
    const author = await readCrmRuleAuthor(ctx.tenantId, detail.row.createdByUserId, detail.row.id, 'crm-automation-rule-read');
    return {
        ...ruleView(detail.row),
        revisions: detail.revisions.map(revisionView),
        runs: detail.runs,
        firings: detail.firings,
        authorMayFire: author !== null,
    };
}

// ─── Writes ─────────────────────────────────────────────────────────

function nameTaken(): ConflictError {
    return new ConflictError('Another automation rule already has that name.', { reason: 'CRM_AUTOMATION_RULE_NAME_TAKEN' });
}

/**
 * A rule of this workspace (CRM's or not, in any state: the name is unique per
 * workspace) other than `exceptId` that already has the name. An archived CRM
 * rule was renamed by its id, so its label is free (`crmArchivedRuleName`).
 */
export async function crmRuleNameHeldInTx(db: PrismaTx, ctx: RequestContext, label: string, exceptId?: string | null): Promise<boolean> {
    const taken = await db.automationRule.findFirst({
        where: {
            tenantId: ctx.tenantId,
            name: crmRuleName(label),
            ...(exceptId ? { NOT: { id: exceptId } } : {}),
        },
        select: { id: true },
    });
    return taken !== null;
}

/** Why a rule was written: by a manager's own command, or by applying an organization's template (P11.3b). */
export interface CrmRuleWriteCause {
    templateId: string;
    applicationId: string;
}

function causeDetails(cause: CrmRuleWriteCause | undefined): Record<string, string> {
    return cause ? { viaTemplateId: cause.templateId, viaApplicationId: cause.applicationId } : {};
}

/**
 * Make a rule and its first revision inside the caller's transaction, as
 * `ctx`'s person (its author). The caller asked `assertCrmAutomationManager`.
 */
export async function insertCrmRuleInTx(
    db: PrismaTx,
    ctx: RequestContext,
    input: { label: string; config: CrmIdleDealRuleConfig; enabled: boolean; cause?: CrmRuleWriteCause },
): Promise<{ ruleId: string; revision: number }> {
    const label = ruleLabel(input.label);
    const config = crmRuleConfigFrom(input.config, null);
    const configHash = crmRuleConfigHash(config);
    await assertPipeline(db, ctx, config.pipelineId);
    const live = await db.automationRule.count({ where: { ...crmRuleWhere(ctx), deletedAt: null } });
    if (live >= CRM_AUTOMATION_RULES_MAX) {
        throw new ConflictError('This workspace already has as many CRM rules as it may.', {
            reason: 'CRM_AUTOMATION_RULES_FULL',
            max: CRM_AUTOMATION_RULES_MAX,
        });
    }
    if (await crmRuleNameHeldInTx(db, ctx, label)) throw nameTaken();
    const rule = await db.automationRule.create({
        data: {
            tenantId: ctx.tenantId,
            name: crmRuleName(label),
            triggerEvent: CRM_DEAL_IDLE_EVENT,
            triggerFilterJson: Prisma.DbNull,
            actionType: 'CREATE_TASK',
            actionConfigJson: CRM_RULE_ACTION_CONFIG,
            status: input.enabled ? 'ENABLED' : 'DISABLED',
            scheduleConfigJson: Prisma.DbNull,
            slaBreachConfigJson: Prisma.DbNull,
            sourceModule: 'CRM',
            createdByUserId: ctx.userId,
            updatedByUserId: ctx.userId,
        },
        select: { id: true, status: true },
    });
    await db.crmAutomationRuleRevision.create({
        data: {
            tenantId: ctx.tenantId,
            automationRuleId: rule.id,
            revision: 1,
            ...config,
            configHash,
            createdByUserId: ctx.userId as string,
        },
    });
    await logEvent(db, ctx, {
        action: 'CRM_AUTOMATION_RULE_CREATED',
        entityType: 'AutomationRule',
        entityId: rule.id,
        details: 'CRM rule created',
        detailsJson: {
            category: 'custom',
            event: 'crm_automation_rule_created',
            ruleKind: config.ruleKind,
            revision: 1,
            configHash,
            status: statusOf(rule.status),
            ...causeDetails(input.cause),
        },
    });
    return { ruleId: rule.id, revision: 1 };
}

/**
 * Make a rule and its first revision, in one transaction. A new rule is
 * paused unless `enabled` is true; the manager making it is its author.
 */
export async function createCrmAutomationRule(ctx: RequestContext, input: CrmAutomationRuleCreateInput): Promise<CrmAutomationRuleDetail> {
    await assertCrmAutomationManager(ctx);
    const label = ruleLabel(input.label);
    const config = crmRuleConfigFrom(input, null);
    let ruleId: string;
    try {
        ruleId = await runInTenantContext(ctx, async (db) => {
            const made = await insertCrmRuleInTx(db, ctx, { label, config, enabled: input.enabled === true });
            return made.ruleId;
        });
    } catch (err) {
        if (isUniqueViolation(err)) throw nameTaken();
        throw err;
    }
    return getCrmAutomationRule(ctx, ruleId);
}

/** A CRM rule's row, as `lockCrmRuleInTx` reads it. */
export type CrmRuleRow = RuleRow;

/** Lock a CRM rule's row for a change, so two changes to one rule take turns. */
export async function lockCrmRuleInTx(db: PrismaTx, ctx: RequestContext, ruleId: string): Promise<CrmRuleRow> {
    if (!isRecordId(ruleId)) throw notFound('Rule not found.', { reason: 'CRM_AUTOMATION_RULE_NOT_FOUND' });
    const locked = await db.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "AutomationRule"
        WHERE "id" = ${ruleId} AND "tenantId" = ${ctx.tenantId} AND "sourceModule" = 'CRM'::"GrantedModule"
        FOR UPDATE`;
    if (locked.length === 0) throw notFound('Rule not found.', { reason: 'CRM_AUTOMATION_RULE_NOT_FOUND' });
    return readCrmRuleInTx(db, ctx, ruleId);
}

/** What a locked rule holds now: its label, status, revision in force and configuration. */
export function crmRuleStateOf(row: CrmRuleRow): {
    label: string;
    status: CrmAutomationRuleStatus;
    archived: boolean;
    revision: number;
    config: CrmIdleDealRuleConfig;
} {
    const latest = row.crmRevisions[0];
    if (!latest) throw notFound('Rule not found.', { reason: 'CRM_AUTOMATION_RULE_NOT_FOUND' });
    return {
        label: crmRuleLabel(row.name),
        status: statusOf(row.status),
        archived: row.deletedAt !== null || row.status === 'ARCHIVED',
        revision: latest.revision,
        config: configOfRevision(latest),
    };
}

function archived(): ConflictError {
    return new ConflictError('This rule is archived and cannot change.', { reason: 'CRM_AUTOMATION_RULE_ARCHIVED' });
}

/**
 * Change a locked rule inside the caller's transaction: a NEW revision when
 * the configuration changes, a new name when the label does. Nothing changed
 * writes nothing. The caller asked who may, and which revision was read.
 */
export async function changeCrmRuleInTx(
    db: PrismaTx,
    ctx: RequestContext,
    row: CrmRuleRow,
    input: { label: string; config: CrmIdleDealRuleConfig; cause?: CrmRuleWriteCause },
): Promise<{ fromRevision: number; toRevision: number; changed: boolean }> {
    const state = crmRuleStateOf(row);
    if (state.archived) throw archived();
    const latest = row.crmRevisions[0] as RevisionRow;
    const config = crmRuleConfigFrom(input.config, state.config);
    const configHash = crmRuleConfigHash(config);
    const label = ruleLabel(input.label);
    const relabelled = label !== state.label;
    const reconfigured = configHash !== latest.configHash;
    if (!relabelled && !reconfigured) return { fromRevision: latest.revision, toRevision: latest.revision, changed: false };
    if (reconfigured) await assertPipeline(db, ctx, config.pipelineId);
    if (relabelled && (await crmRuleNameHeldInTx(db, ctx, label, row.id))) throw nameTaken();
    await db.automationRule.updateMany({
        where: crmRuleWhere(ctx, row.id),
        data: { updatedByUserId: ctx.userId, ...(relabelled ? { name: crmRuleName(label) } : {}) },
    });
    const revision = reconfigured ? latest.revision + 1 : latest.revision;
    if (reconfigured) {
        await db.crmAutomationRuleRevision.create({
            data: {
                tenantId: ctx.tenantId,
                automationRuleId: row.id,
                revision,
                ...config,
                configHash,
                createdByUserId: ctx.userId as string,
            },
        });
    }
    await logEvent(db, ctx, {
        action: 'CRM_AUTOMATION_RULE_REVISED',
        entityType: 'AutomationRule',
        entityId: row.id,
        details: 'CRM rule changed',
        detailsJson: {
            category: 'custom',
            event: 'crm_automation_rule_revised',
            fromRevision: latest.revision,
            toRevision: revision,
            configHash,
            relabelled,
            ...causeDetails(input.cause),
        },
    });
    return { fromRevision: latest.revision, toRevision: revision, changed: true };
}

/**
 * Change a rule: a NEW revision when the configuration changes, a new name
 * when the label does, both named against the revision the manager read.
 * Nothing changed answers `changed: false` and writes nothing.
 */
export async function reviseCrmAutomationRule(
    ctx: RequestContext,
    ruleId: string,
    input: CrmAutomationRuleReviseInput,
): Promise<{ rule: CrmAutomationRuleDetail; changed: boolean }> {
    await assertCrmAutomationManager(ctx, isRecordId(ruleId) ? ruleId : '-');
    let changed = false;
    try {
        changed = await runInTenantContext(ctx, async (db) => {
            const row = await lockCrmRuleInTx(db, ctx, ruleId);
            const state = crmRuleStateOf(row);
            if (state.archived) throw archived();
            if (state.revision !== input.expectedRevision) {
                throw new ConflictError('This rule was changed by someone else. Reload it and try again.', {
                    reason: 'CRM_STALE_VERSION',
                    entity: 'AutomationRule',
                    currentVersion: state.revision,
                });
            }
            const config = crmRuleConfigFrom(input, state.config);
            const label = input.label === undefined ? state.label : ruleLabel(input.label);
            const result = await changeCrmRuleInTx(db, ctx, row, { label, config });
            return result.changed;
        });
    } catch (err) {
        if (isUniqueViolation(err)) throw nameTaken();
        throw err;
    }
    return { rule: await getCrmAutomationRule(ctx, ruleId), changed };
}

/**
 * Move a locked rule to `status` inside the caller's transaction. The same
 * status again changes nothing; an archived rule never moves.
 */
export async function setCrmRuleStatusInTx(
    db: PrismaTx,
    ctx: RequestContext,
    row: CrmRuleRow,
    status: CrmAutomationRuleStatus,
    cause?: CrmRuleWriteCause,
): Promise<boolean> {
    const from = statusOf(row.status);
    if (from === status) return false;
    if (from === 'ARCHIVED' || row.deletedAt) throw archived();
    await db.automationRule.updateMany({
        where: crmRuleWhere(ctx, row.id),
        data: {
            status: storedStatus(status),
            updatedByUserId: ctx.userId,
            ...(status === 'ARCHIVED'
                ? { deletedAt: new Date(), name: crmArchivedRuleName(crmRuleLabel(row.name), row.id) }
                : {}),
        },
    });
    await logEvent(db, ctx, {
        action: 'CRM_AUTOMATION_RULE_STATUS_CHANGED',
        entityType: 'AutomationRule',
        entityId: row.id,
        details: 'CRM rule status changed',
        detailsJson: {
            category: 'custom',
            event: 'crm_automation_rule_status_changed',
            fromStatus: from,
            toStatus: status,
            ...causeDetails(cause),
        },
    });
    return true;
}

/**
 * Turn a rule on, pause it, or archive it (final). Pausing stops it at the
 * next sweep, and an event already queued finds it paused and creates
 * nothing. The same status again changes nothing.
 */
export async function setCrmAutomationRuleStatus(
    ctx: RequestContext,
    ruleId: string,
    status: CrmAutomationRuleStatus,
): Promise<{ rule: CrmAutomationRuleDetail; changed: boolean }> {
    await assertCrmAutomationManager(ctx, isRecordId(ruleId) ? ruleId : '-');
    const changed = await runInTenantContext(ctx, async (db) => {
        const row = await lockCrmRuleInTx(db, ctx, ruleId);
        return setCrmRuleStatusInTx(db, ctx, row, status);
    });
    return { rule: await getCrmAutomationRule(ctx, ruleId), changed };
}

// ─── Planning (the sweep and the preview) ───────────────────────────

export interface IdleDealCandidate {
    dealId: string;
    title: string;
    accountId: string;
    pipelineId: string;
    ownerUserId: string | null;
    idleSince: Date;
    decision: Exclude<IdleDealDecision, 'CLOSED' | 'NOT_IN_PIPELINE' | 'NOT_IDLE_YET'>;
}

export interface IdleDealPlan {
    asOf: Date;
    idleCutoff: Date;
    /** Firings the rule may still make in the rolling day, before this plan. */
    firingsLeftToday: number;
    candidates: IdleDealCandidate[];
    /** More idle deals than one read takes; the next sweep continues. */
    truncated: boolean;
}

/**
 * Decide every idle deal the caller may see for one configuration at `now`:
 * open, in the rule's pipeline, unchanged since the idle cutoff, oldest first.
 * With a rule, its firings decide the period, the cooldown and the limit;
 * without one (a new rule's preview) nothing has fired. Reads only.
 */
export async function planIdleDealsInTx(
    db: PrismaTx,
    ctx: RequestContext,
    ruleId: string | null,
    config: CrmIdleDealRuleConfig,
    now: Date,
): Promise<IdleDealPlan> {
    const cutoff = idleCutoff(config, now);
    const deals = await db.crmDeal.findMany({
        where: {
            tenantId: ctx.tenantId,
            closedAt: null,
            updatedAt: { lte: cutoff },
            ...(config.pipelineId ? { pipelineId: config.pipelineId } : {}),
            ...visibleDealWhere(ctx),
        },
        select: { id: true, title: true, accountId: true, pipelineId: true, ownerUserId: true, updatedAt: true },
        orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
        take: CRM_AUTOMATION_READ_MAX + 1,
    });
    const truncated = deals.length > CRM_AUTOMATION_READ_MAX;
    const page = truncated ? deals.slice(0, CRM_AUTOMATION_READ_MAX) : deals;
    let firedToday = 0;
    const lastFired = new Map<string, Date>();
    const firedForPeriod = new Set<string>();
    if (ruleId && page.length > 0) {
        const ids = page.map((d) => d.id);
        const [today, latest, periods] = await Promise.all([
            db.crmAutomationFiring.count({
                where: { tenantId: ctx.tenantId, automationRuleId: ruleId, createdAt: { gt: limitWindowStart(now) } },
            }),
            db.crmAutomationFiring.groupBy({
                by: ['dealId'],
                where: { tenantId: ctx.tenantId, automationRuleId: ruleId, dealId: { in: ids } },
                _max: { createdAt: true },
            }),
            db.crmAutomationFiring.findMany({
                where: {
                    tenantId: ctx.tenantId,
                    automationRuleId: ruleId,
                    OR: page.map((d) => ({ dealId: d.id, idleSince: d.updatedAt })),
                },
                select: { dealId: true },
                take: page.length,
            }),
        ]);
        firedToday = today;
        for (const row of latest) if (row._max.createdAt) lastFired.set(row.dealId, row._max.createdAt);
        for (const row of periods) firedForPeriod.add(row.dealId);
    } else if (ruleId) {
        firedToday = await db.crmAutomationFiring.count({
            where: { tenantId: ctx.tenantId, automationRuleId: ruleId, createdAt: { gt: limitWindowStart(now) } },
        });
    }
    const firingsLeftToday = Math.max(0, config.dailyLimit - firedToday);
    let left = firingsLeftToday;
    const candidates: IdleDealCandidate[] = [];
    for (const deal of page) {
        const decision = decideIdleDeal(
            config,
            {
                closed: false,
                pipelineId: deal.pipelineId,
                idleSince: deal.updatedAt,
                firedForPeriod: firedForPeriod.has(deal.id),
                lastFiredAt: lastFired.get(deal.id) ?? null,
            },
            now,
            left,
        );
        // The read already left out closed, other-pipeline and recent deals.
        if (decision === 'CLOSED' || decision === 'NOT_IN_PIPELINE' || decision === 'NOT_IDLE_YET') continue;
        if (decision === 'FIRE') left -= 1;
        candidates.push({
            dealId: deal.id,
            title: deal.title,
            accountId: deal.accountId,
            pipelineId: deal.pipelineId,
            ownerUserId: deal.ownerUserId,
            idleSince: deal.updatedAt,
            decision,
        });
    }
    return { asOf: now, idleCutoff: cutoff, firingsLeftToday, candidates, truncated };
}

export interface CrmAutomationPreview extends IdleDealPlan {
    config: CrmIdleDealRuleConfig;
    /** The rule previewed, or null for a rule not made yet. */
    ruleId: string | null;
    /** The revision previewed over, or null. */
    revision: number | null;
    counts: Record<IdleDealCandidate['decision'], number>;
}

/**
 * What a rule would do now, written nowhere: for a new configuration, or for
 * a rule's revision in force with any changes laid over it. Read as the
 * manager asking, who is the author of a new rule; an existing rule acts as
 * its own author, so its preview may differ where the two see different deals.
 */
export async function previewCrmAutomationRule(
    ctx: RequestContext,
    input: { ruleId?: string | null; config?: CrmAutomationRuleConfigInput },
): Promise<CrmAutomationPreview> {
    await assertCrmAutomationManager(ctx, input.ruleId && isRecordId(input.ruleId) ? input.ruleId : '-');
    const now = new Date();
    return runInTenantReadContext(ctx, async (db) => {
        let base: CrmIdleDealRuleConfig | null = null;
        let revision: number | null = null;
        let ruleId: string | null = null;
        if (input.ruleId) {
            const row = await readCrmRuleInTx(db, ctx, input.ruleId);
            const latest = row.crmRevisions[0];
            if (!latest) throw notFound('Rule not found.', { reason: 'CRM_AUTOMATION_RULE_NOT_FOUND' });
            base = configOfRevision(latest);
            revision = latest.revision;
            ruleId = row.id;
        }
        const overrides = input.config ?? {};
        const config = crmRuleConfigFrom(
            base ? overrides : { ...overrides, taskTitle: overrides.taskTitle ?? 'Follow up' },
            base,
        );
        await assertPipeline(db, ctx, config.pipelineId);
        const plan = await planIdleDealsInTx(db, ctx, ruleId, config, now);
        const counts: CrmAutomationPreview['counts'] = { FIRE: 0, ALREADY_FIRED: 0, COOLDOWN: 0, LIMIT_REACHED: 0 };
        for (const c of plan.candidates) counts[c.decision] += 1;
        return { ...plan, config, ruleId, revision, counts };
    });
}
