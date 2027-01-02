/**
 * CRM intake forms, the team's side (Inflect Business P03.1b): create a form,
 * publish a version of it, pause, resume and archive it. Every act asks
 * `crm.forms_manage` and the CRM module first.
 *
 * Publishing writes a NEW version and never changes an old one (trigger
 * `crm_written_once`), so every submission and every consent names the exact
 * fields and words the prospect saw. A consent's words are stored with their
 * SHA-256, which a grant then carries as its evidence.
 *
 * Every change names the version the caller read (`expectedVersion`); a form
 * that moved meanwhile is a 409. An archived form stays archived.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { CrmIntakeFormStatus, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { permissionsForMembership } from '@/lib/permissions';
import { sanitizePlainText } from '@/lib/security/sanitize';
import {
    CrmIntakeDefinitionSchema,
    intakeDefinitionProblem,
    readStoredConsents,
    readStoredFields,
    type StoredIntakeConsent,
    type StoredIntakeField,
} from '@/lib/crm/intake-definition';
import { assertSeatsInTx, seatedOf } from '@/lib/server/module-seat-people';
import { assertCrm } from './policy';
import { pageSize, staleVersion } from './records';

/** A form's public address: `cif_` and 22 random base64url characters (132 bits). */
export function newIntakePublicId(): string {
    return `cif_${randomBytes(17).toString('base64url').slice(0, 22)}`;
}

/** The SHA-256 of a consent's exact words, as a grant carries it. */
export function consentLabelHash(label: string): string {
    return createHash('sha256').update(label, 'utf8').digest('hex');
}

const formSelect = {
    id: true,
    title: true,
    publicId: true,
    status: true,
    publishedVersion: true,
    version: true,
    createdByUserId: true,
    createdAt: true,
    updatedAt: true,
} satisfies Prisma.CrmIntakeFormSelect;

export type CrmIntakeFormView = Prisma.CrmIntakeFormGetPayload<{ select: typeof formSelect }>;

export interface CrmIntakeFormVersionView {
    number: number;
    fields: StoredIntakeField[];
    consents: StoredIntakeConsent[];
    sourceCode: string;
    assigneeUserIds: string[];
    defaultJurisdiction: string | null;
    publishedByUserId: string | null;
    createdAt: Date;
}

function titleOf(value: string): string {
    const title = sanitizePlainText(value ?? '').trim().replace(/\s+/g, ' ');
    if (!title || title.length > 200) {
        throw badRequest('A form needs a title of up to 200 characters.', { reason: 'CRM_INTAKE_TITLE' });
    }
    return title;
}

async function readForm(db: PrismaTx, ctx: RequestContext, formId: string): Promise<CrmIntakeFormView> {
    const form = await db.crmIntakeForm.findFirst({ where: { id: formId, tenantId: ctx.tenantId }, select: formSelect });
    if (!form) throw notFound('Form not found.', { reason: 'CRM_INTAKE_FORM_NOT_FOUND' });
    return form;
}

/** Create a form, as a draft with its own public address. Nothing is public until it is published. */
export async function createCrmIntakeForm(ctx: RequestContext, input: { title: string }): Promise<CrmIntakeFormView> {
    await assertCrm(ctx, 'forms_manage', 'CrmIntakeForm');
    const title = titleOf(input.title);
    return runInTenantContext(ctx, async (db) => {
        const form = await db.crmIntakeForm.create({
            data: { tenantId: ctx.tenantId, title, publicId: newIntakePublicId(), createdByUserId: ctx.userId },
            select: formSelect,
        });
        await logEvent(db, ctx, {
            action: 'CRM_INTAKE_FORM_CREATED',
            entityType: 'CrmIntakeForm',
            entityId: form.id,
            details: 'Intake form created',
            detailsJson: { category: 'custom', event: 'crm_intake_form_created' },
        });
        return form;
    });
}

/**
 * The members of `userIds` who are ACTIVE here and can work leads, in the
 * order given. A confined role, a removed member, a role without
 * `crm.leads_manage` and somebody without a seat are left out.
 */
export async function membersWhoWorkLeads(db: PrismaTx, tenantId: string, userIds: readonly string[]): Promise<string[]> {
    return seatedOf(db, tenantId, 'CRM', await membersWithLeadsKey(db, tenantId, userIds));
}

/** The same without asking for a seat. */
async function membersWithLeadsKey(db: PrismaTx, tenantId: string, userIds: readonly string[]): Promise<string[]> {
    if (userIds.length === 0) return [];
    const rows = await db.tenantMembership.findMany({
        where: { tenantId, userId: { in: [...userIds] }, status: 'ACTIVE' },
        select: {
            userId: true,
            role: true,
            restrictedAccess: true,
            customRole: { select: { permissionsJson: true, baseRole: true } },
        },
        take: userIds.length,
    });
    const able = new Set(rows.filter((m) => permissionsForMembership(m).crm.leads_manage).map((m) => m.userId));
    return userIds.filter((id) => able.has(id));
}

/**
 * Publish a new version of a form, and make the form live. Every member a
 * new lead is offered to must be an ACTIVE member who can work leads now;
 * one who later cannot is passed over when a lead arrives.
 */
export async function publishCrmIntakeForm(
    ctx: RequestContext,
    formId: string,
    input: { expectedVersion: number; /** Parsed here; a caller passes what it was sent. */ definition: unknown },
): Promise<{ form: CrmIntakeFormView; version: CrmIntakeFormVersionView }> {
    await assertCrm(ctx, 'forms_manage', 'CrmIntakeForm', formId);
    const parsed = CrmIntakeDefinitionSchema.safeParse(input.definition);
    if (!parsed.success) {
        throw badRequest('The form definition is not valid.', { reason: 'CRM_INTAKE_DEFINITION_INVALID' });
    }
    const def = parsed.data;
    const problem = intakeDefinitionProblem(def);
    if (problem) throw badRequest('The form definition is not valid.', { reason: problem });

    const consents: StoredIntakeConsent[] = def.consents.map((c) => {
        const label = sanitizePlainText(c.label).trim();
        if (!label) throw badRequest('A consent needs its words.', { reason: 'CRM_INTAKE_CONSENT_LABEL' });
        return { key: c.key, channel: c.channel, label, labelHash: consentLabelHash(label) };
    });
    const fields: StoredIntakeField[] = def.fields.map((f) => ({ field: f.field, required: f.required }));

    return runInTenantContext(ctx, async (db) => {
        const form = await readForm(db, ctx, formId);
        if (form.status === 'ARCHIVED') {
            throw new ConflictError('An archived form cannot be published.', { reason: 'CRM_INTAKE_FORM_ARCHIVED' });
        }
        if (form.version !== input.expectedVersion) throw staleVersion('CrmIntakeForm', form.version);

        const cannot = badRequest('Every person a lead is offered to must be an active member who can work leads.', {
            reason: 'CRM_INTAKE_ASSIGNEE_CANNOT_WORK_LEADS',
        });
        const able = await membersWithLeadsKey(db, ctx.tenantId, def.assigneeUserIds);
        if (able.length !== def.assigneeUserIds.length) throw cannot;
        // Somebody the live version names already stays on it when their seat goes: a lead passes them over.
        const live = await db.crmIntakeFormVersion.findFirst({
            where: { tenantId: ctx.tenantId, formId: form.id, number: form.publishedVersion ?? 0 },
            select: { assigneeUserIds: true },
        });
        await assertSeatsInTx(db, ctx, 'CRM', def.assigneeUserIds.filter((id) => !live?.assigneeUserIds.includes(id)), cannot);

        const number = (form.publishedVersion ?? 0) + 1;
        const claimed = await db.crmIntakeForm.updateMany({
            where: { id: form.id, tenantId: ctx.tenantId, version: form.version },
            data: { status: 'PUBLISHED', publishedVersion: number, version: { increment: 1 } },
        });
        if (claimed.count !== 1) throw staleVersion('CrmIntakeForm', form.version + 1);

        const version = await db.crmIntakeFormVersion.create({
            data: {
                tenantId: ctx.tenantId,
                formId: form.id,
                number,
                fieldsJson: fields as unknown as Prisma.InputJsonValue,
                consentPurposesJson: consents as unknown as Prisma.InputJsonValue,
                sourceCode: def.sourceCode,
                assigneeUserIds: def.assigneeUserIds,
                defaultJurisdiction: def.defaultJurisdiction ?? null,
                publishedByUserId: ctx.userId,
            },
            select: { number: true, sourceCode: true, assigneeUserIds: true, defaultJurisdiction: true, publishedByUserId: true, createdAt: true },
        });
        await logEvent(db, ctx, {
            action: 'CRM_INTAKE_FORM_PUBLISHED',
            entityType: 'CrmIntakeForm',
            entityId: form.id,
            details: 'Intake form version published',
            detailsJson: {
                category: 'custom',
                event: 'crm_intake_form_published',
                formVersion: number,
                fieldCount: fields.length,
                consentPurposes: consents.map((c) => c.key),
                assigneeCount: def.assigneeUserIds.length,
            },
        });
        return {
            form: await readForm(db, ctx, form.id),
            version: { ...version, fields, consents },
        };
    });
}

const STATUS_MOVES: Record<'PUBLISHED' | 'PAUSED' | 'ARCHIVED', readonly CrmIntakeFormStatus[]> = {
    // Resume: only a paused form. A draft goes live by being published.
    PUBLISHED: ['PAUSED'],
    PAUSED: ['PUBLISHED'],
    ARCHIVED: ['DRAFT', 'PUBLISHED', 'PAUSED'],
};

/** Pause, resume or archive a form. A paused or archived form takes no submission. */
export async function setCrmIntakeFormStatus(
    ctx: RequestContext,
    formId: string,
    input: { expectedVersion: number; status: 'PUBLISHED' | 'PAUSED' | 'ARCHIVED' },
): Promise<CrmIntakeFormView> {
    await assertCrm(ctx, 'forms_manage', 'CrmIntakeForm', formId);
    if (!(input.status in STATUS_MOVES)) {
        throw badRequest('That is not a status a form can be moved to.', { reason: 'CRM_INTAKE_STATUS' });
    }
    return runInTenantContext(ctx, async (db) => {
        const form = await readForm(db, ctx, formId);
        if (form.version !== input.expectedVersion) throw staleVersion('CrmIntakeForm', form.version);
        if (!STATUS_MOVES[input.status].includes(form.status)) {
            throw new ConflictError('The form cannot move to that status from where it is.', {
                reason: 'CRM_INTAKE_STATUS_MOVE',
                from: form.status,
                to: input.status,
            });
        }
        const claimed = await db.crmIntakeForm.updateMany({
            where: { id: form.id, tenantId: ctx.tenantId, version: form.version },
            data: { status: input.status, version: { increment: 1 } },
        });
        if (claimed.count !== 1) throw staleVersion('CrmIntakeForm', form.version + 1);
        await logEvent(db, ctx, {
            action: 'CRM_INTAKE_FORM_STATUS_CHANGED',
            entityType: 'CrmIntakeForm',
            entityId: form.id,
            details: 'Intake form status changed',
            detailsJson: {
                category: 'status_change',
                entityName: 'CrmIntakeForm',
                fromStatus: form.status,
                toStatus: input.status,
            },
        });
        return readForm(db, ctx, form.id);
    });
}

/** The workspace's forms, newest first. */
export async function listCrmIntakeForms(
    ctx: RequestContext,
    opts: { limit?: number; status?: CrmIntakeFormStatus } = {},
): Promise<CrmIntakeFormView[]> {
    await assertCrm(ctx, 'forms_manage', 'CrmIntakeForm');
    return runInTenantContext(ctx, (db) =>
        db.crmIntakeForm.findMany({
            where: { tenantId: ctx.tenantId, ...(opts.status ? { status: opts.status } : {}) },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: pageSize(opts.limit),
            select: formSelect,
        }),
    );
}

/** A form and the version it takes submissions on (null until first published). */
export async function getCrmIntakeForm(
    ctx: RequestContext,
    formId: string,
): Promise<{ form: CrmIntakeFormView; current: CrmIntakeFormVersionView | null }> {
    await assertCrm(ctx, 'forms_manage', 'CrmIntakeForm', formId);
    return runInTenantContext(ctx, async (db) => {
        const form = await readForm(db, ctx, formId);
        if (form.publishedVersion === null) return { form, current: null };
        const row = await db.crmIntakeFormVersion.findFirst({
            where: { tenantId: ctx.tenantId, formId: form.id, number: form.publishedVersion },
            select: {
                number: true,
                fieldsJson: true,
                consentPurposesJson: true,
                sourceCode: true,
                assigneeUserIds: true,
                defaultJurisdiction: true,
                publishedByUserId: true,
                createdAt: true,
            },
        });
        if (!row) return { form, current: null };
        const fields = readStoredFields(row.fieldsJson) ?? [];
        const consents = readStoredConsents(row.consentPurposesJson) ?? [];
        const { fieldsJson: _f, consentPurposesJson: _c, ...rest } = row;
        return { form, current: { ...rest, fields, consents } };
    });
}
