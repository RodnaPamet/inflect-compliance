/**
 * A workspace's use of its organization's CRM rule templates (Inflect
 * Business P11.3b).
 *
 * The organization's administrators write templates (`rule-templates.ts`);
 * each workspace previews one against its own rule, applies it to itself and
 * can roll the application back, here, in its own context. Every act is a
 * sales manager's of THIS workspace (`crm.team_manage`, a person, never a
 * key), and reads only this workspace's rules and its own organization's
 * templates, so applying a template copies no record, person, pipeline or
 * credential between workspaces.
 *
 * A workspace's acts on one template form a numbered history
 * (`CrmRuleTemplateApplication.sequence`): the latest act says which rule the
 * template is linked to and which template values the rule's fields were last
 * set to (its baseline). The merge (`src/lib/crm/rule-templates.ts`) takes a
 * template value only for a field the workspace never changed, so a local
 * override survives every apply and every rollback:
 *
 *   - APPLY with no live link makes a new, PAUSED rule (this manager its
 *     author); with a link it updates the rule where the workspace never
 *     changed it; the version applied last again writes nothing.
 *   - ROLLBACK undoes the latest act: back to the previous act's values, or,
 *     when it undoes the act that made the rule, archives the rule (the
 *     workspace never changed it) or only ends the link (it did).
 *
 * Each act names the latest act the manager read (`expectedApplicationId`,
 * 409 `CRM_STALE_VERSION` otherwise) and a command id: the same command again
 * answers the act it wrote. Acts on one template in one workspace take turns
 * under an advisory lock, then the rule's row lock.
 */
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, runInTenantReadContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { ConflictError, notFound } from '@/lib/errors/types';
import {
    CRM_TEMPLATE_FIELDS,
    mergeTemplateValues,
    parseTemplateValues,
    planTemplateRollback,
    type CrmRuleTemplateValues,
    type CrmTemplateField,
    type CrmTemplateFieldChange,
    CRM_RULE_TEMPLATES_MAX,
} from '@/lib/crm/rule-templates';
import {
    changeCrmRuleInTx,
    crmRuleNameHeldInTx,
    crmRuleStateOf,
    insertCrmRuleInTx,
    lockCrmRuleInTx,
    readCrmRuleInTx,
    setCrmRuleStatusInTx,
    type CrmRuleRow,
} from './automation-rules';
import { assertCrmAutomationManager, isRecordId } from './policy';
import { isUniqueViolation } from './records';
import { templateCommandIdOf, valuesOfVersion, type CrmRuleTemplateStatus } from './rule-templates';

/** How many of a workspace's acts on one template its page reads. */
export const CRM_RULE_TEMPLATE_APPLICATION_HISTORY = 50;

export type CrmTemplateApplicationKind = 'APPLY' | 'ROLLBACK';
export type CrmTemplateApplicationOutcome = 'CREATED' | 'UPDATED' | 'UNCHANGED' | 'REVERTED' | 'ARCHIVED' | 'UNLINKED';

function templateNotFound() {
    return notFound('Template not found.', { reason: 'CRM_RULE_TEMPLATE_NOT_FOUND' });
}

function versionNotFound() {
    return notFound('That version of the template does not exist.', { reason: 'CRM_RULE_TEMPLATE_VERSION_NOT_FOUND' });
}

function commandReused(): ConflictError {
    return new ConflictError('That command id was used for another command.', { reason: 'CRM_RULE_TEMPLATE_COMMAND_REUSED' });
}

function nameTaken(): ConflictError {
    return new ConflictError('Another automation rule already has that name.', { reason: 'CRM_AUTOMATION_RULE_NAME_TAKEN' });
}

// ─── Reads ──────────────────────────────────────────────────────────

const applicationSelect = {
    id: true,
    templateId: true,
    sequence: true,
    templateVersion: true,
    kind: true,
    outcome: true,
    automationRuleId: true,
    fromRuleRevision: true,
    toRuleRevision: true,
    baselineJson: true,
    previousApplicationId: true,
    undoesApplicationId: true,
    changedJson: true,
    keptLocalJson: true,
    commandId: true,
    actorUserId: true,
    createdAt: true,
} as const satisfies Prisma.CrmRuleTemplateApplicationSelect;

type ApplicationRow = Prisma.CrmRuleTemplateApplicationGetPayload<{ select: typeof applicationSelect }>;

export interface CrmTemplateApplicationView {
    id: string;
    sequence: number;
    kind: CrmTemplateApplicationKind;
    outcome: CrmTemplateApplicationOutcome;
    /** The version applied (an APPLY), or the version in force after a rollback. */
    templateVersion: number;
    automationRuleId: string;
    fromRuleRevision: number | null;
    toRuleRevision: number;
    /** Whether the rule is still linked to the template after this act. */
    linked: boolean;
    changed: CrmTemplateField[];
    keptLocal: CrmTemplateField[];
    undoesApplicationId: string | null;
    actorUserId: string;
    createdAt: Date;
}

function fieldList(raw: Prisma.JsonValue): CrmTemplateField[] {
    if (!Array.isArray(raw)) return [];
    return raw.filter((f): f is CrmTemplateField => typeof f === 'string' && (CRM_TEMPLATE_FIELDS as readonly string[]).includes(f));
}

function outcomeOf(value: string): CrmTemplateApplicationOutcome {
    const outcomes: readonly CrmTemplateApplicationOutcome[] = ['CREATED', 'UPDATED', 'UNCHANGED', 'REVERTED', 'ARCHIVED', 'UNLINKED'];
    return (outcomes as readonly string[]).includes(value) ? (value as CrmTemplateApplicationOutcome) : 'UNCHANGED';
}

function applicationView(row: ApplicationRow): CrmTemplateApplicationView {
    return {
        id: row.id,
        sequence: row.sequence,
        kind: row.kind === 'ROLLBACK' ? 'ROLLBACK' : 'APPLY',
        outcome: outcomeOf(row.outcome),
        templateVersion: row.templateVersion,
        automationRuleId: row.automationRuleId,
        fromRuleRevision: row.fromRuleRevision,
        toRuleRevision: row.toRuleRevision,
        linked: row.baselineJson !== null,
        changed: fieldList(row.changedJson),
        keptLocal: fieldList(row.keptLocalJson),
        undoesApplicationId: row.undoesApplicationId,
        actorUserId: row.actorUserId,
        createdAt: row.createdAt,
    };
}

/** The workspace's own organization, or null for a workspace outside one (it has no templates). */
async function organizationOf(db: PrismaTx, ctx: RequestContext): Promise<string | null> {
    const tenant = await db.tenant.findUnique({ where: { id: ctx.tenantId }, select: { organizationId: true } });
    return tenant?.organizationId ?? null;
}

const templateSelect = {
    id: true,
    label: true,
    status: true,
    latestVersion: true,
    updatedAt: true,
    versions: {
        select: { version: true, ruleLabel: true, idleDays: true, cooldownDays: true, dailyLimit: true, taskTitle: true, taskDueInDays: true },
        orderBy: { version: 'desc' },
        take: 1,
    },
} as const satisfies Prisma.CrmRuleTemplateSelect;

type TemplateRow = Prisma.CrmRuleTemplateGetPayload<{ select: typeof templateSelect }>;

async function readTemplate(db: PrismaTx, ctx: RequestContext, templateId: string): Promise<TemplateRow> {
    if (!isRecordId(templateId)) throw templateNotFound();
    const organizationId = await organizationOf(db, ctx);
    if (!organizationId) throw templateNotFound();
    const row = await db.crmRuleTemplate.findFirst({ where: { id: templateId, organizationId }, select: templateSelect });
    if (!row) throw templateNotFound();
    return row;
}

async function readVersionValues(db: PrismaTx, templateId: string, version: number): Promise<CrmRuleTemplateValues> {
    if (!Number.isInteger(version) || version < 1) throw versionNotFound();
    const row = await db.crmRuleTemplateVersion.findFirst({
        where: { templateId, version },
        select: { ruleLabel: true, idleDays: true, cooldownDays: true, dailyLimit: true, taskTitle: true, taskDueInDays: true },
    });
    if (!row) throw versionNotFound();
    return valuesOfVersion(row);
}

async function latestApplication(db: PrismaTx, ctx: RequestContext, templateId: string): Promise<ApplicationRow | null> {
    return db.crmRuleTemplateApplication.findFirst({
        where: { tenantId: ctx.tenantId, templateId },
        select: applicationSelect,
        orderBy: { sequence: 'desc' },
    });
}

/** A template as this workspace sees it: its newest values and where this workspace stands with it. */
export interface CrmWorkspaceTemplateView {
    id: string;
    label: string;
    status: CrmRuleTemplateStatus;
    latestVersion: number;
    current: CrmRuleTemplateValues;
    updatedAt: Date;
    /** This workspace's latest act on it, or null when it never applied it. */
    latest: CrmTemplateApplicationView | null;
}

/**
 * The organization's templates, as this workspace sees them. A retired
 * template is listed only while this workspace's rule is still linked to it,
 * so it can still be rolled back.
 */
export async function listCrmRuleTemplatesForWorkspace(ctx: RequestContext): Promise<{ templates: CrmWorkspaceTemplateView[] }> {
    await assertCrmAutomationManager(ctx);
    return runInTenantReadContext(ctx, async (db) => {
        const organizationId = await organizationOf(db, ctx);
        if (!organizationId) return { templates: [] };
        const rows = await db.crmRuleTemplate.findMany({
            where: { organizationId },
            select: templateSelect,
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: CRM_RULE_TEMPLATES_MAX * 4,
        });
        if (rows.length === 0) return { templates: [] };
        // One latest act per template: Postgres picks it, so no history is read beyond its last row.
        const latest = await db.$queryRaw<Array<{ id: string }>>`
            SELECT DISTINCT ON ("templateId") "id"
              FROM "CrmRuleTemplateApplication"
             WHERE "tenantId" = ${ctx.tenantId}
               AND "templateId" = ANY(${rows.map((r) => r.id)}::text[])
             ORDER BY "templateId", "sequence" DESC`;
        const acts =
            latest.length === 0
                ? []
                : await db.crmRuleTemplateApplication.findMany({
                      where: { tenantId: ctx.tenantId, id: { in: latest.map((l) => l.id) } },
                      select: applicationSelect,
                      take: latest.length,
                  });
        const byTemplate = new Map(acts.map((a) => [a.templateId, a]));
        const templates: CrmWorkspaceTemplateView[] = [];
        for (const row of rows) {
            const version = row.versions[0];
            if (!version) continue;
            const act = byTemplate.get(row.id) ?? null;
            const status: CrmRuleTemplateStatus = row.status === 'RETIRED' ? 'RETIRED' : 'ACTIVE';
            if (status === 'RETIRED' && !(act && act.baselineJson !== null)) continue;
            templates.push({
                id: row.id,
                label: row.label,
                status,
                latestVersion: row.latestVersion,
                current: valuesOfVersion(version),
                updatedAt: row.updatedAt,
                latest: act ? applicationView(act) : null,
            });
        }
        return { templates };
    });
}

/** This workspace's acts on one template, newest first. */
export async function listCrmRuleTemplateApplications(
    ctx: RequestContext,
    templateId: string,
): Promise<{ applications: CrmTemplateApplicationView[] }> {
    await assertCrmAutomationManager(ctx);
    return runInTenantReadContext(ctx, async (db) => {
        const template = await readTemplate(db, ctx, templateId);
        const rows = await db.crmRuleTemplateApplication.findMany({
            where: { tenantId: ctx.tenantId, templateId: template.id },
            select: applicationSelect,
            orderBy: { sequence: 'desc' },
            take: CRM_RULE_TEMPLATE_APPLICATION_HISTORY,
        });
        return { applications: rows.map(applicationView) };
    });
}

// ─── Planning ───────────────────────────────────────────────────────

/** The rule's values as the merge reads them. */
function ruleValuesOf(row: CrmRuleRow): CrmRuleTemplateValues {
    const state = crmRuleStateOf(row);
    return {
        label: state.label,
        idleDays: state.config.idleDays,
        cooldownDays: state.config.cooldownDays,
        dailyLimit: state.config.dailyLimit,
        taskTitle: state.config.taskTitle,
        taskDueInDays: state.config.taskDueInDays,
    };
}

/** The rule the latest act links, or null when the link ended or its rule was archived. */
async function linkedRule(
    db: PrismaTx,
    ctx: RequestContext,
    latest: ApplicationRow | null,
    lock: boolean,
): Promise<{ row: CrmRuleRow; baseline: CrmRuleTemplateValues } | null> {
    if (!latest) return null;
    const baseline = parseTemplateValues(latest.baselineJson);
    if (!baseline) return null;
    const row = lock ? await lockCrmRuleInTx(db, ctx, latest.automationRuleId) : await readCrmRuleInTx(db, ctx, latest.automationRuleId);
    if (crmRuleStateOf(row).archived) return null;
    return { row, baseline };
}

export type CrmTemplateApplyPlanKind = 'CREATE' | 'UPDATE' | 'UNCHANGED' | 'ALREADY_APPLIED';

/** What applying a version would do here, decided as the apply decides it. */
export interface CrmTemplateApplyPlan {
    templateId: string;
    version: number;
    kind: CrmTemplateApplyPlanKind;
    /** The rule it changes, or null when it makes one. */
    ruleId: string | null;
    /** The rule's values after the apply (for CREATE, the new rule's). */
    next: CrmRuleTemplateValues;
    /** Every field the template and the rule disagree on (none for CREATE). */
    fields: CrmTemplateFieldChange[];
    changed: CrmTemplateField[];
    keptLocal: CrmTemplateField[];
    /** The name is held by another live rule here: the apply would be refused. */
    nameTaken: boolean;
    /** The template is retired: the apply would be refused. */
    retired: boolean;
    /** The act this plan follows; the apply names it. */
    expectedApplicationId: string | null;
}

async function planApply(
    db: PrismaTx,
    ctx: RequestContext,
    template: TemplateRow,
    version: number,
    latest: ApplicationRow | null,
    lock: boolean,
): Promise<{ plan: CrmTemplateApplyPlan; link: { row: CrmRuleRow; baseline: CrmRuleTemplateValues } | null }> {
    const incoming = await readVersionValues(db, template.id, version);
    const link = await linkedRule(db, ctx, latest, lock);
    const base = {
        templateId: template.id,
        version,
        retired: template.status !== 'ACTIVE',
        expectedApplicationId: latest?.id ?? null,
    };
    if (!link) {
        return {
            plan: {
                ...base,
                kind: 'CREATE',
                ruleId: null,
                next: incoming,
                fields: [],
                changed: [],
                keptLocal: [],
                nameTaken: await crmRuleNameHeldInTx(db, ctx, incoming.label, null),
            },
            link: null,
        };
    }
    const current = ruleValuesOf(link.row);
    if (latest && latest.templateVersion === version) {
        return {
            plan: { ...base, kind: 'ALREADY_APPLIED', ruleId: link.row.id, next: current, fields: [], changed: [], keptLocal: [], nameTaken: false },
            link,
        };
    }
    const merge = mergeTemplateValues(link.baseline, current, incoming);
    const relabelled = merge.next.label !== current.label;
    return {
        plan: {
            ...base,
            kind: merge.changed.length > 0 ? 'UPDATE' : 'UNCHANGED',
            ruleId: link.row.id,
            next: merge.next,
            fields: merge.fields,
            changed: merge.changed,
            keptLocal: merge.keptLocal,
            nameTaken: relabelled ? await crmRuleNameHeldInTx(db, ctx, merge.next.label, link.row.id) : false,
        },
        link,
    };
}

/** Preview applying `version` (the newest when absent) here. Reads only. */
export async function previewCrmRuleTemplateApply(
    ctx: RequestContext,
    templateId: string,
    version?: number,
): Promise<CrmTemplateApplyPlan> {
    await assertCrmAutomationManager(ctx);
    return runInTenantReadContext(ctx, async (db) => {
        const template = await readTemplate(db, ctx, templateId);
        const latest = await latestApplication(db, ctx, template.id);
        const { plan } = await planApply(db, ctx, template, version ?? template.latestVersion, latest, false);
        return plan;
    });
}

export type CrmTemplateRollbackPlanKind = 'REVERT' | 'ARCHIVE' | 'UNLINK';

/** What rolling back this workspace's latest act would do, decided as the rollback decides it. */
export interface CrmTemplateRollbackPlan {
    templateId: string;
    kind: CrmTemplateRollbackPlanKind;
    ruleId: string;
    /** The version in force after it (REVERT), or null when the link ends. */
    restoresVersion: number | null;
    fields: CrmTemplateFieldChange[];
    changed: CrmTemplateField[];
    keptLocal: CrmTemplateField[];
    nameTaken: boolean;
    expectedApplicationId: string;
}

function nothingToRollBack(): ConflictError {
    return new ConflictError('There is nothing of this template to roll back here.', { reason: 'CRM_RULE_TEMPLATE_NOTHING_TO_ROLL_BACK' });
}

async function planRollback(
    db: PrismaTx,
    ctx: RequestContext,
    templateId: string,
    latest: ApplicationRow | null,
    lock: boolean,
): Promise<{ plan: CrmTemplateRollbackPlan; latest: ApplicationRow; row: CrmRuleRow; target: ApplicationRow | null; merge: ReturnType<typeof mergeTemplateValues> | null }> {
    if (!latest) throw nothingToRollBack();
    const baseline = parseTemplateValues(latest.baselineJson);
    if (!baseline) throw nothingToRollBack();
    const row = lock ? await lockCrmRuleInTx(db, ctx, latest.automationRuleId) : await readCrmRuleInTx(db, ctx, latest.automationRuleId);
    if (crmRuleStateOf(row).archived) {
        throw new ConflictError('This rule is archived and cannot change.', { reason: 'CRM_AUTOMATION_RULE_ARCHIVED' });
    }
    const target = latest.previousApplicationId
        ? await db.crmRuleTemplateApplication.findFirst({
              where: { tenantId: ctx.tenantId, id: latest.previousApplicationId },
              select: applicationSelect,
          })
        : null;
    const previous = target ? parseTemplateValues(target.baselineJson) : null;
    const current = ruleValuesOf(row);
    const pipelineScoped = crmRuleStateOf(row).config.pipelineId !== null;
    const decided = planTemplateRollback(baseline, previous, current, pipelineScoped);
    const merge = decided.merge;
    const relabelled = merge !== null && merge.next.label !== current.label;
    return {
        plan: {
            templateId,
            kind: decided.kind,
            ruleId: row.id,
            restoresVersion: decided.kind === 'REVERT' && target ? target.templateVersion : null,
            fields: merge?.fields ?? [],
            changed: merge?.changed ?? [],
            keptLocal: decided.keptLocal,
            nameTaken: relabelled && merge ? await crmRuleNameHeldInTx(db, ctx, merge.next.label, row.id) : false,
            expectedApplicationId: latest.id,
        },
        latest,
        row,
        target: decided.kind === 'REVERT' ? target : null,
        merge,
    };
}

/** Preview rolling back this workspace's latest act on the template. Reads only. */
export async function previewCrmRuleTemplateRollback(ctx: RequestContext, templateId: string): Promise<CrmTemplateRollbackPlan> {
    await assertCrmAutomationManager(ctx);
    return runInTenantReadContext(ctx, async (db) => {
        const template = await readTemplate(db, ctx, templateId);
        const latest = await latestApplication(db, ctx, template.id);
        const { plan } = await planRollback(db, ctx, template.id, latest, false);
        return plan;
    });
}

// ─── Acts ───────────────────────────────────────────────────────────

export interface CrmTemplateApplyInput {
    version: number;
    /** The latest act the manager read (null for none): another is 409 `CRM_STALE_VERSION`. */
    expectedApplicationId: string | null;
    commandId: string;
}

export interface CrmTemplateRollbackInput {
    expectedApplicationId: string;
    commandId: string;
}

export interface CrmTemplateActResult {
    /** The act written, or null when applying the version applied last wrote nothing. */
    application: CrmTemplateApplicationView | null;
    ruleId: string;
    replayed: boolean;
}

async function lockTemplateHere(db: PrismaTx, ctx: RequestContext, templateId: string): Promise<void> {
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`crm-rule-template:${ctx.tenantId}:${templateId}`}))`;
}

function staleAct(currentApplicationId: string | null): ConflictError {
    return new ConflictError('This template was applied or rolled back here meanwhile. Reload it and try again.', {
        reason: 'CRM_STALE_VERSION',
        entity: 'CrmRuleTemplateApplication',
        currentApplicationId,
    });
}

async function replayOf(
    db: PrismaTx,
    ctx: RequestContext,
    commandId: string,
    expect: { templateId: string; kind: CrmTemplateApplicationKind; version?: number },
): Promise<ApplicationRow | null> {
    const earlier = await db.crmRuleTemplateApplication.findFirst({
        where: { tenantId: ctx.tenantId, commandId },
        select: applicationSelect,
    });
    if (!earlier) return null;
    const same =
        earlier.actorUserId === ctx.userId &&
        earlier.templateId === expect.templateId &&
        earlier.kind === expect.kind &&
        (expect.version === undefined || earlier.templateVersion === expect.version);
    if (!same) throw commandReused();
    return earlier;
}

/** The act's id, chosen first so the rule's own audit rows can name the act that caused them. */
function newApplicationId(): string {
    return randomUUID();
}

/**
 * Apply a version of the template here: make a paused rule (no live link),
 * update the linked rule where this workspace never changed it, or record that
 * the rule already agrees. The version applied last again writes nothing.
 */
export async function applyCrmRuleTemplate(
    ctx: RequestContext,
    templateId: string,
    input: CrmTemplateApplyInput,
): Promise<CrmTemplateActResult> {
    await assertCrmAutomationManager(ctx);
    const commandId = templateCommandIdOf(input.commandId);
    if (input.expectedApplicationId !== null && !isRecordId(input.expectedApplicationId)) throw staleAct(null);
    try {
        return await runInTenantContext(ctx, async (db) => {
            const template = await readTemplate(db, ctx, templateId);
            await lockTemplateHere(db, ctx, template.id);
            const replay = await replayOf(db, ctx, commandId, { templateId: template.id, kind: 'APPLY', version: input.version });
            if (replay) return { application: applicationView(replay), ruleId: replay.automationRuleId, replayed: true };
            const latest = await latestApplication(db, ctx, template.id);
            if ((latest?.id ?? null) !== input.expectedApplicationId) throw staleAct(latest?.id ?? null);
            if (template.status !== 'ACTIVE') {
                throw new ConflictError('This template is retired and is applied nowhere new.', { reason: 'CRM_RULE_TEMPLATE_RETIRED' });
            }
            const { plan, link } = await planApply(db, ctx, template, input.version, latest, true);
            if (plan.kind === 'ALREADY_APPLIED' && link) {
                return { application: null, ruleId: link.row.id, replayed: false };
            }
            if (plan.nameTaken) throw nameTaken();
            const applicationId = newApplicationId();
            const cause = { templateId: template.id, applicationId };
            const sequence = (latest?.sequence ?? 0) + 1;
            let ruleId: string;
            let fromRuleRevision: number | null;
            let toRuleRevision: number;
            let outcome: CrmTemplateApplicationOutcome;
            if (!link) {
                const made = await insertCrmRuleInTx(db, ctx, {
                    label: plan.next.label,
                    config: {
                        ruleKind: 'IDLE_DEAL_FOLLOW_UP',
                        idleDays: plan.next.idleDays,
                        cooldownDays: plan.next.cooldownDays,
                        dailyLimit: plan.next.dailyLimit,
                        pipelineId: null,
                        taskTitle: plan.next.taskTitle,
                        taskDueInDays: plan.next.taskDueInDays,
                    },
                    enabled: false,
                    cause,
                });
                ruleId = made.ruleId;
                fromRuleRevision = null;
                toRuleRevision = made.revision;
                outcome = 'CREATED';
            } else {
                const state = crmRuleStateOf(link.row);
                ruleId = link.row.id;
                fromRuleRevision = state.revision;
                if (plan.kind === 'UPDATE') {
                    const result = await changeCrmRuleInTx(db, ctx, link.row, {
                        label: plan.next.label,
                        config: {
                            ...state.config,
                            idleDays: plan.next.idleDays,
                            cooldownDays: plan.next.cooldownDays,
                            dailyLimit: plan.next.dailyLimit,
                            taskTitle: plan.next.taskTitle,
                            taskDueInDays: plan.next.taskDueInDays,
                        },
                        cause,
                    });
                    toRuleRevision = result.toRevision;
                    outcome = 'UPDATED';
                } else {
                    toRuleRevision = state.revision;
                    outcome = 'UNCHANGED';
                }
            }
            const incoming = await readVersionValues(db, template.id, input.version);
            const written = await db.crmRuleTemplateApplication.create({
                data: {
                    id: applicationId,
                    tenantId: ctx.tenantId,
                    templateId: template.id,
                    sequence,
                    templateVersion: input.version,
                    kind: 'APPLY',
                    outcome,
                    automationRuleId: ruleId,
                    fromRuleRevision,
                    toRuleRevision,
                    baselineJson: incoming as unknown as Prisma.InputJsonValue,
                    previousApplicationId: link ? (latest?.id ?? null) : null,
                    undoesApplicationId: null,
                    changedJson: plan.changed,
                    keptLocalJson: plan.keptLocal,
                    commandId,
                    actorUserId: ctx.userId as string,
                },
                select: applicationSelect,
            });
            await logEvent(db, ctx, {
                action: 'CRM_RULE_TEMPLATE_APPLIED',
                entityType: 'CrmRuleTemplateApplication',
                entityId: written.id,
                details: 'CRM rule template applied',
                detailsJson: {
                    category: 'custom',
                    event: 'crm_rule_template_applied',
                    templateId: template.id,
                    templateVersion: input.version,
                    outcome,
                    automationRuleId: ruleId,
                    changed: plan.changed,
                    keptLocal: plan.keptLocal,
                },
            });
            return { application: applicationView(written), ruleId, replayed: false };
        });
    } catch (err) {
        if (isUniqueViolation(err)) throw staleAct(null);
        throw err;
    }
}

/**
 * Roll back this workspace's latest act on the template: back to the act
 * before it where this workspace never changed a field, or, undoing the act
 * that made the rule, archive it (never changed here) or end only the link.
 * A retired template can still be rolled back.
 */
export async function rollbackCrmRuleTemplate(
    ctx: RequestContext,
    templateId: string,
    input: CrmTemplateRollbackInput,
): Promise<CrmTemplateActResult> {
    await assertCrmAutomationManager(ctx);
    const commandId = templateCommandIdOf(input.commandId);
    if (!isRecordId(input.expectedApplicationId)) throw staleAct(null);
    try {
        return await runInTenantContext(ctx, async (db) => {
            const template = await readTemplate(db, ctx, templateId);
            await lockTemplateHere(db, ctx, template.id);
            const replay = await replayOf(db, ctx, commandId, { templateId: template.id, kind: 'ROLLBACK' });
            if (replay) return { application: applicationView(replay), ruleId: replay.automationRuleId, replayed: true };
            const current = await latestApplication(db, ctx, template.id);
            if ((current?.id ?? null) !== input.expectedApplicationId) throw staleAct(current?.id ?? null);
            const decided = await planRollback(db, ctx, template.id, current, true);
            const { plan, latest, row, target, merge } = decided;
            if (plan.nameTaken) throw nameTaken();
            const applicationId = newApplicationId();
            const cause = { templateId: template.id, applicationId };
            const state = crmRuleStateOf(row);
            let toRuleRevision = state.revision;
            let outcome: CrmTemplateApplicationOutcome;
            if (plan.kind === 'REVERT') {
                outcome = 'REVERTED';
                if (merge && merge.changed.length > 0) {
                    const result = await changeCrmRuleInTx(db, ctx, row, {
                        label: merge.next.label,
                        config: {
                            ...state.config,
                            idleDays: merge.next.idleDays,
                            cooldownDays: merge.next.cooldownDays,
                            dailyLimit: merge.next.dailyLimit,
                            taskTitle: merge.next.taskTitle,
                            taskDueInDays: merge.next.taskDueInDays,
                        },
                        cause,
                    });
                    toRuleRevision = result.toRevision;
                }
            } else if (plan.kind === 'ARCHIVE') {
                outcome = 'ARCHIVED';
                await setCrmRuleStatusInTx(db, ctx, row, 'ARCHIVED', cause);
            } else {
                outcome = 'UNLINKED';
            }
            const written = await db.crmRuleTemplateApplication.create({
                data: {
                    id: applicationId,
                    tenantId: ctx.tenantId,
                    templateId: template.id,
                    sequence: latest.sequence + 1,
                    templateVersion: target ? target.templateVersion : latest.templateVersion,
                    kind: 'ROLLBACK',
                    outcome,
                    automationRuleId: row.id,
                    fromRuleRevision: state.revision,
                    toRuleRevision,
                    baselineJson: target ? (target.baselineJson as Prisma.InputJsonValue) : undefined,
                    previousApplicationId: target ? target.previousApplicationId : null,
                    undoesApplicationId: latest.id,
                    changedJson: plan.changed,
                    keptLocalJson: plan.keptLocal,
                    commandId,
                    actorUserId: ctx.userId as string,
                },
                select: applicationSelect,
            });
            await logEvent(db, ctx, {
                action: 'CRM_RULE_TEMPLATE_ROLLED_BACK',
                entityType: 'CrmRuleTemplateApplication',
                entityId: written.id,
                details: 'CRM rule template rolled back',
                detailsJson: {
                    category: 'custom',
                    event: 'crm_rule_template_rolled_back',
                    templateId: template.id,
                    undoesApplicationId: latest.id,
                    outcome,
                    automationRuleId: row.id,
                    changed: plan.changed,
                    keptLocal: plan.keptLocal,
                },
            });
            return { application: applicationView(written), ruleId: row.id, replayed: false };
        });
    } catch (err) {
        if (isUniqueViolation(err)) throw staleAct(null);
        throw err;
    }
}
