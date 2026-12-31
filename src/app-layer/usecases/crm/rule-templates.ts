/**
 * CRM's rule templates, kept by an organization (Inflect Business P11.3b).
 *
 * An organization's administrators write rule TEMPLATES once, in the
 * organization console, and each of its workspaces applies them to itself
 * (`rule-template-apply.ts`). A template is configuration only: the rule's
 * name, its numbers and its follow-up's title (`src/lib/crm/rule-templates.ts`).
 * It names no record, person, pipeline or credential, so nothing in it can
 * reach another workspace's data, and text that looks like a secret is refused
 * before anything is written (the egress scanner's own rules).
 *
 * A template changes by a new numbered VERSION, written once; applying a newer
 * version is each workspace's own act, so no change here moves a workspace's
 * rule. Retiring a template stops new applications; a workspace that applied
 * it keeps its rule and can still roll the application back.
 *
 * Who: the organization's administrators (`canManageModules`, ORG_ADMIN and
 * ORG_OWNER) write; anybody who reads the organization's portfolio reads.
 * Both only while the organization holds CRM: elsewhere every act is a 404.
 * The context is a signed-in person's (`getOrgCtx` refuses a single-sign-on
 * session scoped to one workspace), never a key.
 *
 * Organization-scoped (the global client, keyed on the context's
 * `organizationId`): a template carries no workspace, so no tenant row policy
 * applies. Every change writes one `ORG_CRM_RULE_TEMPLATE_CHANGED` row to the
 * organization's audit trail after it commits, carrying ids, numbers and the
 * values' hash, never the text.
 */
import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import prisma from '@/lib/prisma';
import type { OrgContext } from '@/app-layer/types';
import { appendOrgAuditEntry } from '@/lib/audit/org-audit-writer';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { canonicalJson } from '@/lib/canonical-json';
import { orgHoldsModule } from '@/lib/server/org-modules.server';
import { scanEgress } from '@/app-layer/ai/guard/egress-scanner';
import { singleLineText } from '@/lib/crm/invoice-reference';
import {
    CRM_RULE_TEMPLATE_NAME_MAX,
    CRM_RULE_TEMPLATE_VERSIONS_MAX,
    CRM_RULE_TEMPLATES_MAX,
    templatePersonAddressRuleIds,
    templateValuesHashInput,
    templateValuesRefusal,
    type CrmRuleTemplateValues,
} from '@/lib/crm/rule-templates';
import { CRM_COMMAND_KEY } from './deals';
import { isRecordId } from './policy';
import { isUniqueViolation } from './records';
import { escapeLike } from '@/lib/db/like-text';

export type CrmRuleTemplateStatus = 'ACTIVE' | 'RETIRED';

/** How many of a template's versions its page reads. */
export const CRM_RULE_TEMPLATE_HISTORY = CRM_RULE_TEMPLATE_VERSIONS_MAX;

// ─── Who ────────────────────────────────────────────────────────────

function templateNotFound() {
    return notFound('Template not found.', { reason: 'CRM_RULE_TEMPLATE_NOT_FOUND' });
}

/** The organization holds CRM, or nothing here exists for it. */
async function assertOrgHoldsCrm(ctx: OrgContext): Promise<void> {
    if (!(await orgHoldsModule(ctx.organizationId, 'CRM'))) {
        throw notFound('Not found.', { reason: 'MODULE_NOT_HELD' });
    }
}

async function assertOrgReader(ctx: OrgContext): Promise<void> {
    await assertOrgHoldsCrm(ctx);
    if (!ctx.permissions.canViewPortfolio) throw forbidden('You do not have access to this organization.');
}

/** The route's `requireOrgPermission('canManageModules')` audits a refusal; this asks again for any other caller. */
async function assertOrgTemplateManager(ctx: OrgContext): Promise<void> {
    await assertOrgHoldsCrm(ctx);
    if (!ctx.permissions.canManageModules) {
        throw forbidden('Only an organization administrator can change rule templates.');
    }
}

// ─── Input ──────────────────────────────────────────────────────────

/** A command id from the body, checked. */
export function templateCommandIdOf(value: unknown, field = 'commandId'): string {
    if (typeof value !== 'string' || !CRM_COMMAND_KEY.test(value)) {
        throw badRequest('A command key is 8 to 200 letters, digits or . _ : -', { reason: 'CRM_COMMAND_ID_INVALID', field });
    }
    return value;
}

function templateName(value: string | null | undefined): string {
    const label = singleLineText(value);
    if (!label) throw badRequest('A template needs a name.', { reason: 'CRM_RULE_TEMPLATE_NAME_REQUIRED' });
    if (label.length > CRM_RULE_TEMPLATE_NAME_MAX) {
        throw badRequest('The name is too long.', { reason: 'CRM_RULE_TEMPLATE_NAME_TOO_LONG', max: CRM_RULE_TEMPLATE_NAME_MAX });
    }
    return label;
}

/** The values as a person stated them, cleaned to one line each and checked. */
export function templateValuesOf(input: CrmRuleTemplateValues): CrmRuleTemplateValues {
    const values: CrmRuleTemplateValues = {
        label: singleLineText(input.label) ?? '',
        idleDays: input.idleDays,
        cooldownDays: input.cooldownDays,
        dailyLimit: input.dailyLimit,
        taskTitle: singleLineText(input.taskTitle) ?? '',
        taskDueInDays: input.taskDueInDays,
    };
    const refusal = templateValuesRefusal(values);
    if (refusal) throw badRequest('That template is outside what a rule allows.', { ...refusal });
    return values;
}

/**
 * A template travels to every workspace of the organization, so text that
 * looks like a secret (a key, a token, a connection string) is refused by the
 * same rules that stop an agent sending one out, and a person's address (an
 * e-mail address or a telephone number) by the template's own rule, because
 * the egress rules look for no address (P11.H). Only the rule ids are
 * reported, never the text.
 */
function assertNoSecret(texts: Record<string, string>): void {
    const scan = scanEgress(texts);
    const ruleIds = [...(scan.verdict === 'clean' ? [] : scan.ruleIds), ...templatePersonAddressRuleIds(texts)];
    if (ruleIds.length > 0) {
        throw badRequest('A template cannot carry a secret, a credential or a person\u2019s address.', {
            reason: 'CRM_RULE_TEMPLATE_SECRET',
            ruleIds,
        });
    }
}

/** The SHA-256 of a version's canonical values, as lowercase hex. */
export function templateValuesHash(values: CrmRuleTemplateValues): string {
    return createHash('sha256').update(canonicalJson(templateValuesHashInput(values)), 'utf8').digest('hex');
}

// ─── Reads ──────────────────────────────────────────────────────────

const versionSelect = {
    id: true,
    version: true,
    ruleKind: true,
    ruleLabel: true,
    idleDays: true,
    cooldownDays: true,
    dailyLimit: true,
    taskTitle: true,
    taskDueInDays: true,
    valuesHash: true,
    createdByUserId: true,
    createdAt: true,
} as const satisfies Prisma.CrmRuleTemplateVersionSelect;

type VersionRow = Prisma.CrmRuleTemplateVersionGetPayload<{ select: typeof versionSelect }>;

export interface CrmRuleTemplateVersionView {
    id: string;
    version: number;
    values: CrmRuleTemplateValues;
    valuesHash: string;
    createdByUserId: string;
    createdAt: Date;
}

/** A version's values, as the pure rules read them. */
export function valuesOfVersion(row: Pick<VersionRow, 'ruleLabel' | 'idleDays' | 'cooldownDays' | 'dailyLimit' | 'taskTitle' | 'taskDueInDays'>): CrmRuleTemplateValues {
    return {
        label: row.ruleLabel,
        idleDays: row.idleDays,
        cooldownDays: row.cooldownDays,
        dailyLimit: row.dailyLimit,
        taskTitle: row.taskTitle,
        taskDueInDays: row.taskDueInDays,
    };
}

function versionView(row: VersionRow): CrmRuleTemplateVersionView {
    return {
        id: row.id,
        version: row.version,
        values: valuesOfVersion(row),
        valuesHash: row.valuesHash,
        createdByUserId: row.createdByUserId,
        createdAt: row.createdAt,
    };
}

const templateSelect = {
    id: true,
    label: true,
    status: true,
    latestVersion: true,
    createdByUserId: true,
    updatedByUserId: true,
    createdAt: true,
    updatedAt: true,
    versions: { select: versionSelect, orderBy: { version: 'desc' }, take: 1 },
} as const satisfies Prisma.CrmRuleTemplateSelect;

type TemplateRow = Prisma.CrmRuleTemplateGetPayload<{ select: typeof templateSelect }>;

export interface CrmRuleTemplateView {
    id: string;
    label: string;
    status: CrmRuleTemplateStatus;
    latestVersion: number;
    current: CrmRuleTemplateVersionView;
    createdByUserId: string;
    createdAt: Date;
    updatedAt: Date;
}

function templateView(row: TemplateRow): CrmRuleTemplateView {
    const latest = row.versions[0];
    // Every template is written with its first version in one transaction.
    if (!latest) throw templateNotFound();
    return {
        id: row.id,
        label: row.label,
        status: row.status === 'RETIRED' ? 'RETIRED' : 'ACTIVE',
        latestVersion: row.latestVersion,
        current: versionView(latest),
        createdByUserId: row.createdByUserId,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
    };
}

/** The organization's templates, retired ones only when asked, and whether the caller may change them. */
export async function listCrmRuleTemplates(
    ctx: OrgContext,
    options: { includeRetired?: boolean } = {},
): Promise<{ templates: CrmRuleTemplateView[]; canManage: boolean }> {
    await assertOrgReader(ctx);
    const rows = await prisma.crmRuleTemplate.findMany({
        where: { organizationId: ctx.organizationId, ...(options.includeRetired ? {} : { status: 'ACTIVE' }) },
        select: templateSelect,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: CRM_RULE_TEMPLATES_MAX * 4,
    });
    return { templates: rows.map(templateView), canManage: ctx.permissions.canManageModules };
}

/** Where a workspace stands with a template: the version it applied last, or that it rolled back. */
export interface CrmRuleTemplateAdoption {
    workspaceId: string;
    workspaceSlug: string;
    workspaceName: string;
    applicationId: string;
    kind: 'APPLY' | 'ROLLBACK';
    outcome: string;
    templateVersion: number;
    /** Whether the workspace's rule is still linked to the template. */
    linked: boolean;
    at: Date;
}

export interface CrmRuleTemplateDetail extends CrmRuleTemplateView {
    versions: CrmRuleTemplateVersionView[];
    /** Each of the organization's live workspaces that applied it, as of its latest act. */
    adoption: CrmRuleTemplateAdoption[];
    canManage: boolean;
}

async function readTemplate(ctx: OrgContext, templateId: string): Promise<TemplateRow> {
    if (!isRecordId(templateId)) throw templateNotFound();
    const row = await prisma.crmRuleTemplate.findFirst({
        where: { id: templateId, organizationId: ctx.organizationId },
        select: templateSelect,
    });
    if (!row) throw templateNotFound();
    return row;
}

/**
 * One template with every version and where each workspace stands with it.
 * The adoption reads only the organization's own live workspaces' latest act
 * on this template: ids, numbers and outcomes, never a rule's text.
 */
export async function getCrmRuleTemplate(ctx: OrgContext, templateId: string): Promise<CrmRuleTemplateDetail> {
    await assertOrgReader(ctx);
    const row = await readTemplate(ctx, templateId);
    const [versions, workspaces] = await Promise.all([
        prisma.crmRuleTemplateVersion.findMany({
            where: { organizationId: ctx.organizationId, templateId: row.id },
            select: versionSelect,
            orderBy: { version: 'desc' },
            take: CRM_RULE_TEMPLATE_HISTORY,
        }),
        prisma.tenant.findMany({
            where: { organizationId: ctx.organizationId, deletedAt: null },
            select: { id: true, slug: true, name: true },
            orderBy: { createdAt: 'asc' },
            take: 500,
        }),
    ]);
    const adoption: CrmRuleTemplateAdoption[] = [];
    if (workspaces.length > 0) {
        // One latest act per workspace: Postgres picks it, so no workspace's
        // history is read beyond its last row.
        const latest = await prisma.$queryRaw<
            Array<{ id: string; tenantId: string; kind: string; outcome: string; templateVersion: number; createdAt: Date }>
        >`
            SELECT DISTINCT ON ("tenantId") "id", "tenantId", "kind", "outcome", "templateVersion", "createdAt"
              FROM "CrmRuleTemplateApplication"
             WHERE "templateId" = ${row.id}
               AND "tenantId" = ANY(${workspaces.map((w) => w.id)}::text[])
             ORDER BY "tenantId", "sequence" DESC`;
        const byId = new Map(workspaces.map((w) => [w.id, w]));
        for (const a of latest) {
            const w = byId.get(a.tenantId);
            if (!w) continue;
            adoption.push({
                workspaceId: w.id,
                workspaceSlug: w.slug,
                workspaceName: w.name,
                applicationId: a.id,
                kind: a.kind === 'ROLLBACK' ? 'ROLLBACK' : 'APPLY',
                outcome: a.outcome,
                templateVersion: a.templateVersion,
                linked: a.outcome !== 'ARCHIVED' && a.outcome !== 'UNLINKED',
                at: a.createdAt,
            });
        }
    }
    return {
        ...templateView(row),
        versions: versions.map(versionView),
        adoption,
        canManage: ctx.permissions.canManageModules,
    };
}

// ─── Writes ─────────────────────────────────────────────────────────

function nameTaken(): ConflictError {
    return new ConflictError('Another template already has that name.', { reason: 'CRM_RULE_TEMPLATE_NAME_TAKEN' });
}

function commandReused(): ConflictError {
    return new ConflictError('That command id was used for another command.', { reason: 'CRM_RULE_TEMPLATE_COMMAND_REUSED' });
}

function retired(): ConflictError {
    return new ConflictError('This template is retired. Restore it first.', { reason: 'CRM_RULE_TEMPLATE_RETIRED' });
}

/** The organization's audit row for a change, after it committed. A failed append is logged and never undoes the change. */
async function auditTemplateChange(ctx: OrgContext, detailsJson: Record<string, string | number | boolean | null>): Promise<void> {
    try {
        await appendOrgAuditEntry({
            organizationId: ctx.organizationId,
            actorUserId: ctx.userId,
            actorType: 'USER',
            action: 'ORG_CRM_RULE_TEMPLATE_CHANGED',
            detailsJson: { category: 'custom', ...detailsJson },
            requestId: ctx.requestId,
        });
    } catch (err) {
        logger.error('crm rule template: organization audit append failed', {
            component: 'crm-rule-templates',
            organizationId: ctx.organizationId,
            error: err instanceof Error ? err.message : String(err),
        });
    }
}

async function lockTemplate(tx: Prisma.TransactionClient, ctx: OrgContext, templateId: string): Promise<void> {
    const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "CrmRuleTemplate"
        WHERE "id" = ${templateId} AND "organizationId" = ${ctx.organizationId}
        FOR UPDATE`;
    if (locked.length === 0) throw templateNotFound();
}

export interface CrmRuleTemplateCreateInput {
    name: string;
    values: CrmRuleTemplateValues;
    commandId: string;
}

/**
 * Write a template and its first version. The same command again (same
 * person, name and values) answers the template it made; anything else under
 * it is 409 `CRM_RULE_TEMPLATE_COMMAND_REUSED`.
 */
export async function createCrmRuleTemplate(
    ctx: OrgContext,
    input: CrmRuleTemplateCreateInput,
): Promise<{ template: CrmRuleTemplateDetail; replayed: boolean }> {
    await assertOrgTemplateManager(ctx);
    const commandId = templateCommandIdOf(input.commandId);
    const label = templateName(input.name);
    const values = templateValuesOf(input.values);
    assertNoSecret({ name: label, label: values.label, taskTitle: values.taskTitle });
    const valuesHash = templateValuesHash(values);

    let made: { id: string; replayed: boolean };
    try {
        made = await prisma.$transaction(async (tx) => {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`crm-rule-templates:${ctx.organizationId}`}))`;
            const earlier = await tx.crmRuleTemplate.findFirst({
                where: { organizationId: ctx.organizationId, createCommandId: commandId },
                select: { id: true, label: true, createdByUserId: true, versions: { where: { version: 1 }, select: { valuesHash: true }, take: 1 } },
            });
            if (earlier) {
                const same = earlier.createdByUserId === ctx.userId && earlier.label === label && earlier.versions[0]?.valuesHash === valuesHash;
                if (!same) throw commandReused();
                return { id: earlier.id, replayed: true };
            }
            const live = await tx.crmRuleTemplate.count({ where: { organizationId: ctx.organizationId, status: 'ACTIVE' } });
            if (live >= CRM_RULE_TEMPLATES_MAX) {
                throw new ConflictError('This organization already has as many rule templates as it may.', {
                    reason: 'CRM_RULE_TEMPLATES_FULL',
                    max: CRM_RULE_TEMPLATES_MAX,
                });
            }
            const taken = await tx.crmRuleTemplate.findFirst({
                where: { organizationId: ctx.organizationId, status: 'ACTIVE', label: { equals: escapeLike(label), mode: 'insensitive' } },
                select: { id: true },
            });
            if (taken) throw nameTaken();
            const template = await tx.crmRuleTemplate.create({
                data: {
                    organizationId: ctx.organizationId,
                    label,
                    status: 'ACTIVE',
                    latestVersion: 1,
                    createCommandId: commandId,
                    createdByUserId: ctx.userId,
                    updatedByUserId: ctx.userId,
                },
                select: { id: true },
            });
            await tx.crmRuleTemplateVersion.create({
                data: {
                    organizationId: ctx.organizationId,
                    templateId: template.id,
                    version: 1,
                    ruleKind: 'IDLE_DEAL_FOLLOW_UP',
                    ruleLabel: values.label,
                    idleDays: values.idleDays,
                    cooldownDays: values.cooldownDays,
                    dailyLimit: values.dailyLimit,
                    taskTitle: values.taskTitle,
                    taskDueInDays: values.taskDueInDays,
                    valuesHash,
                    commandId,
                    createdByUserId: ctx.userId,
                },
            });
            return { id: template.id, replayed: false };
        });
    } catch (err) {
        if (isUniqueViolation(err)) throw nameTaken();
        throw err;
    }
    if (!made.replayed) {
        await auditTemplateChange(ctx, { event: 'crm_rule_template_created', templateId: made.id, version: 1, valuesHash });
    }
    return { template: await getCrmRuleTemplate(ctx, made.id), replayed: made.replayed };
}

export interface CrmRuleTemplateVersionInput {
    values: CrmRuleTemplateValues;
    /** The version the administrator read: another is 409 `CRM_STALE_VERSION`. */
    expectedVersion: number;
    commandId: string;
}

/**
 * Write the template's next version. Values equal to the newest version's
 * write nothing (`changed: false`). The same command again answers the
 * version it wrote. No workspace's rule moves: each applies it itself.
 */
export async function versionCrmRuleTemplate(
    ctx: OrgContext,
    templateId: string,
    input: CrmRuleTemplateVersionInput,
): Promise<{ template: CrmRuleTemplateDetail; changed: boolean; replayed: boolean }> {
    await assertOrgTemplateManager(ctx);
    if (!isRecordId(templateId)) throw templateNotFound();
    const commandId = templateCommandIdOf(input.commandId);
    const values = templateValuesOf(input.values);
    assertNoSecret({ label: values.label, taskTitle: values.taskTitle });
    const valuesHash = templateValuesHash(values);

    const outcome = await prisma.$transaction(async (tx) => {
        await lockTemplate(tx, ctx, templateId);
        const earlier = await tx.crmRuleTemplateVersion.findFirst({
            where: { templateId, commandId },
            select: { version: true, valuesHash: true, createdByUserId: true },
        });
        if (earlier) {
            if (earlier.createdByUserId !== ctx.userId || earlier.valuesHash !== valuesHash) throw commandReused();
            return { changed: true, replayed: true, version: earlier.version };
        }
        const template = await tx.crmRuleTemplate.findFirstOrThrow({
            where: { id: templateId, organizationId: ctx.organizationId },
            select: { status: true, latestVersion: true, versions: { orderBy: { version: 'desc' }, take: 1, select: { valuesHash: true } } },
        });
        if (template.status !== 'ACTIVE') throw retired();
        if (template.latestVersion !== input.expectedVersion) {
            throw new ConflictError('This template was changed by someone else. Reload it and try again.', {
                reason: 'CRM_STALE_VERSION',
                entity: 'CrmRuleTemplate',
                currentVersion: template.latestVersion,
            });
        }
        if (template.versions[0]?.valuesHash === valuesHash) return { changed: false, replayed: false, version: template.latestVersion };
        if (template.latestVersion >= CRM_RULE_TEMPLATE_VERSIONS_MAX) {
            throw new ConflictError('This template has as many versions as it may keep. Make a new template.', {
                reason: 'CRM_RULE_TEMPLATE_VERSIONS_FULL',
                max: CRM_RULE_TEMPLATE_VERSIONS_MAX,
            });
        }
        const version = template.latestVersion + 1;
        await tx.crmRuleTemplateVersion.create({
            data: {
                organizationId: ctx.organizationId,
                templateId,
                version,
                ruleKind: 'IDLE_DEAL_FOLLOW_UP',
                ruleLabel: values.label,
                idleDays: values.idleDays,
                cooldownDays: values.cooldownDays,
                dailyLimit: values.dailyLimit,
                taskTitle: values.taskTitle,
                taskDueInDays: values.taskDueInDays,
                valuesHash,
                commandId,
                createdByUserId: ctx.userId,
            },
        });
        await tx.crmRuleTemplate.updateMany({
            where: { id: templateId, organizationId: ctx.organizationId },
            data: { latestVersion: version, updatedByUserId: ctx.userId },
        });
        return { changed: true, replayed: false, version };
    });
    if (outcome.changed && !outcome.replayed) {
        await auditTemplateChange(ctx, {
            event: 'crm_rule_template_versioned',
            templateId,
            version: outcome.version,
            valuesHash,
        });
    }
    return { template: await getCrmRuleTemplate(ctx, templateId), changed: outcome.changed, replayed: outcome.replayed };
}

/**
 * Retire a template (no workspace applies it anew; every application made
 * stays, and can be rolled back) or restore it. The same status again changes
 * nothing. Restoring under a name another live template took is 409.
 */
export async function setCrmRuleTemplateStatus(
    ctx: OrgContext,
    templateId: string,
    status: CrmRuleTemplateStatus,
): Promise<{ template: CrmRuleTemplateDetail; changed: boolean }> {
    await assertOrgTemplateManager(ctx);
    if (!isRecordId(templateId)) throw templateNotFound();
    let changed: { from: CrmRuleTemplateStatus } | null;
    try {
        changed = await prisma.$transaction(async (tx) => {
            await lockTemplate(tx, ctx, templateId);
            const row = await tx.crmRuleTemplate.findFirstOrThrow({
                where: { id: templateId, organizationId: ctx.organizationId },
                select: { status: true, label: true },
            });
            const from: CrmRuleTemplateStatus = row.status === 'RETIRED' ? 'RETIRED' : 'ACTIVE';
            if (from === status) return null;
            if (status === 'ACTIVE') {
                const live = await tx.crmRuleTemplate.count({ where: { organizationId: ctx.organizationId, status: 'ACTIVE' } });
                if (live >= CRM_RULE_TEMPLATES_MAX) {
                    throw new ConflictError('This organization already has as many rule templates as it may.', {
                        reason: 'CRM_RULE_TEMPLATES_FULL',
                        max: CRM_RULE_TEMPLATES_MAX,
                    });
                }
                const taken = await tx.crmRuleTemplate.findFirst({
                    where: { organizationId: ctx.organizationId, status: 'ACTIVE', label: { equals: escapeLike(row.label), mode: 'insensitive' }, NOT: { id: templateId } },
                    select: { id: true },
                });
                if (taken) throw nameTaken();
            }
            await tx.crmRuleTemplate.updateMany({
                where: { id: templateId, organizationId: ctx.organizationId },
                data: { status, updatedByUserId: ctx.userId },
            });
            return { from };
        });
    } catch (err) {
        if (isUniqueViolation(err)) throw nameTaken();
        throw err;
    }
    if (changed) {
        await auditTemplateChange(ctx, {
            event: 'crm_rule_template_status_changed',
            templateId,
            fromStatus: changed.from,
            toStatus: status,
        });
    }
    return { template: await getCrmRuleTemplate(ctx, templateId), changed: changed !== null };
}
