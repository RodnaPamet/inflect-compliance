/**
 * CRM delivery-note templates (Inflect Business P10.3).
 *
 * A sales manager (`assertCrmStockManager`: a person holding
 * `crm.team_manage`, never a key) names a template and writes its versions.
 * A version is a closed definition (`@/lib/crm/delivery-note/fields`): at
 * most ten CONTROLLED custom fields, each a key, a kind, whether it is
 * required, its labels in both languages and its bounds; a closing line in
 * each language; and whether lines show their warehouse and lot. A version is
 * written once and hashed; a change is a NEW version, so every note issued
 * from an earlier one keeps what it printed. Retiring a template is final: it
 * is offered no more, and its notes keep their version.
 *
 * Every change names the template's version read (409 `CRM_STALE_VERSION`)
 * and moves it by one; the trigger `crm_delivery_note_template_guard` holds
 * the same, and `crm_delivery_note_template_version_guard` admits a version
 * only as its offered template's latest.
 *
 * A template previews as a DRAFT PDF over a made-up delivery
 * (`sample.ts`), in either language; nothing is stored. Fulfilment reads the
 * offered templates to choose one (`listCrmDeliveryNoteTemplateChoices`).
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { singleLineText } from '@/lib/crm/invoice-reference';
import { nameKey } from '@/lib/crm/normalize';
import {
    canonicalDefinition,
    DELIVERY_NOTE_LAYOUT,
    fieldsFromStored,
    parseTemplateDefinition,
    storedFields,
    type DeliveryTemplateDefinition,
} from '@/lib/crm/delivery-note/fields';
import { canonicalDeliveryNoteContent, type DeliveryNoteParty, type DeliveryNoteTemplateContent } from '@/lib/crm/delivery-note/content';
import { renderDeliveryNoteDocument } from '@/lib/crm/delivery-note/render';
import { utcDayOf } from '@/lib/crm/quote-document/format';
import { sampleDeliveryNoteContent } from '@/lib/crm/delivery-note/sample';
import { assertCrmStockManager, crmFulfilmentDbContext, crmGate, isCrmFulfilmentWorker, isCrmStockManager, isRecordId, recordDenial } from './policy';
import { staleVersion, isUniqueViolation } from './records';
import { sellerOf } from './quote-settings';
import { parseQuoteDocumentLocale, sha256Hex } from './quote-documents';

export const CRM_DELIVERY_TEMPLATE_LABEL_MAX = 80;
/** The most templates one workspace keeps, retired ones included. */
export const CRM_DELIVERY_TEMPLATES_MAX = 50;
/** The versions a template's detail lists, newest first. */
export const CRM_DELIVERY_TEMPLATE_VERSIONS_SHOWN = 50;

const templateSelect = {
    id: true,
    templateLabel: true,
    latestVersion: true,
    retiredAt: true,
    retiredByUserId: true,
    version: true,
    createdByUserId: true,
    createdAt: true,
    updatedAt: true,
} as const;

type TemplateRow = Prisma.CrmDeliveryNoteTemplateGetPayload<{ select: typeof templateSelect }>;

export const templateVersionSelect = {
    id: true,
    templateId: true,
    versionNumber: true,
    layout: true,
    fieldsJson: true,
    closingLineEn: true,
    closingLineBg: true,
    showWarehouse: true,
    showLot: true,
    definitionHash: true,
    createdByUserId: true,
    createdAt: true,
} as const;

export type TemplateVersionRow = Prisma.CrmDeliveryNoteTemplateVersionGetPayload<{ select: typeof templateVersionSelect }>;

export interface CrmDeliveryNoteTemplateView {
    id: string;
    templateLabel: string;
    latestVersion: number;
    retiredAt: Date | null;
    retiredByUserId: string | null;
    version: number;
    createdByUserId: string;
    createdAt: Date;
    updatedAt: Date;
    /** The latest version's definition: what a note issued now prints. */
    definition: DeliveryTemplateDefinition;
    definitionHash: string;
    /** How many notes were issued from any of its versions. */
    noteCount: number;
}

export interface CrmDeliveryNoteTemplateVersionView {
    id: string;
    versionNumber: number;
    definitionHash: string;
    fieldCount: number;
    createdByUserId: string;
    createdAt: Date;
}

export interface CrmDeliveryNoteTemplateDetail {
    template: CrmDeliveryNoteTemplateView;
    versions: CrmDeliveryNoteTemplateVersionView[];
    can: { change: boolean };
}

/** What fulfilment chooses from: an offered template and its latest definition. */
export interface CrmDeliveryNoteTemplateChoice {
    id: string;
    templateLabel: string;
    latestVersion: number;
    definition: DeliveryTemplateDefinition;
}

export function definitionOf(row: TemplateVersionRow): DeliveryTemplateDefinition {
    return {
        fields: fieldsFromStored(row.fieldsJson),
        closingLineEn: row.closingLineEn,
        closingLineBg: row.closingLineBg,
        showWarehouse: row.showWarehouse,
        showLot: row.showLot,
    };
}

/** A version as the note content names it. */
export function templateContentOf(label: string, row: TemplateVersionRow): DeliveryNoteTemplateContent {
    return { templateLabel: label, versionNumber: row.versionNumber, definitionHash: row.definitionHash, ...definitionOf(row) };
}

function toView(row: TemplateRow, latest: TemplateVersionRow, noteCount: number): CrmDeliveryNoteTemplateView {
    return { ...row, definition: definitionOf(latest), definitionHash: latest.definitionHash, noteCount };
}

function labelField(value: unknown): { label: string; key: string } {
    const label = typeof value === 'string' ? singleLineText(value) : null;
    if (!label) throw badRequest('Name the template.', { reason: 'CRM_FIELD_REQUIRED', field: 'templateLabel' });
    if (label.length > CRM_DELIVERY_TEMPLATE_LABEL_MAX) {
        throw badRequest('The text is too long.', { reason: 'CRM_TEXT_TOO_LONG', field: 'templateLabel', max: CRM_DELIVERY_TEMPLATE_LABEL_MAX });
    }
    const key = nameKey(label);
    if (!key) throw badRequest('Name the template.', { reason: 'CRM_FIELD_REQUIRED', field: 'templateLabel' });
    return { label, key };
}

const LABEL_TAKEN = () =>
    new ConflictError('Another delivery-note template has that name.', { reason: 'CRM_DELIVERY_TEMPLATE_LABEL_TAKEN', field: 'templateLabel' });

/** A template definition as sent, checked, or a 400 naming the field. */
export function definitionField(value: unknown): DeliveryTemplateDefinition {
    const parsed = parseTemplateDefinition(value);
    if (!parsed.ok) {
        throw badRequest(parsed.problem.message, { reason: parsed.problem.reason, field: `definition.${parsed.problem.field}` });
    }
    return parsed.value;
}

function versionData(ctx: RequestContext, templateId: string, versionNumber: number, def: DeliveryTemplateDefinition) {
    return {
        tenantId: ctx.tenantId,
        templateId,
        versionNumber,
        layout: DELIVERY_NOTE_LAYOUT,
        fieldsJson: storedFields(def) as Prisma.InputJsonValue,
        closingLineEn: def.closingLineEn,
        closingLineBg: def.closingLineBg,
        showWarehouse: def.showWarehouse,
        showLot: def.showLot,
        definitionHash: sha256Hex(canonicalDefinition(def)),
        createdByUserId: ctx.userId as string,
    };
}

async function readTemplate(db: PrismaTx, ctx: RequestContext, templateId: string): Promise<TemplateRow> {
    if (!isRecordId(templateId)) throw notFound('Delivery-note template not found.', { reason: 'CRM_DELIVERY_TEMPLATE_NOT_FOUND' });
    const row = await db.crmDeliveryNoteTemplate.findFirst({ where: { tenantId: ctx.tenantId, id: templateId }, select: templateSelect });
    if (!row) throw notFound('Delivery-note template not found.', { reason: 'CRM_DELIVERY_TEMPLATE_NOT_FOUND' });
    return row;
}

/** A template's latest version (or a named one). */
export async function readTemplateVersion(db: PrismaTx, tenantId: string, templateId: string, versionNumber: number): Promise<TemplateVersionRow> {
    const row = await db.crmDeliveryNoteTemplateVersion.findFirst({
        where: { tenantId, templateId, versionNumber },
        select: templateVersionSelect,
    });
    if (!row) throw notFound('Delivery-note template version not found.', { reason: 'CRM_DELIVERY_TEMPLATE_VERSION_NOT_FOUND' });
    return row;
}

async function noteCountsFor(db: PrismaTx, tenantId: string, templateIds: string[]): Promise<Map<string, number>> {
    const counts = new Map<string, number>(templateIds.map((id) => [id, 0]));
    if (templateIds.length === 0) return counts;
    const rows = await db.crmDeliveryNote.groupBy({
        by: ['templateId'],
        where: { tenantId, templateId: { in: templateIds } },
        _count: { _all: true },
    });
    for (const r of rows) counts.set(r.templateId, r._count._all);
    return counts;
}

async function detailInTx(db: PrismaTx, ctx: RequestContext, row: TemplateRow): Promise<CrmDeliveryNoteTemplateDetail> {
    const [versions, counts] = await Promise.all([
        db.crmDeliveryNoteTemplateVersion.findMany({
            where: { tenantId: ctx.tenantId, templateId: row.id },
            orderBy: { versionNumber: 'desc' },
            take: CRM_DELIVERY_TEMPLATE_VERSIONS_SHOWN,
            select: templateVersionSelect,
        }),
        noteCountsFor(db, ctx.tenantId, [row.id]),
    ]);
    const latest = versions.find((v) => v.versionNumber === row.latestVersion) ?? (await readTemplateVersion(db, ctx.tenantId, row.id, row.latestVersion));
    return {
        template: toView(row, latest, counts.get(row.id) ?? 0),
        versions: versions.map((v) => ({
            id: v.id,
            versionNumber: v.versionNumber,
            definitionHash: v.definitionHash,
            fieldCount: Array.isArray(v.fieldsJson) ? v.fieldsJson.length : 0,
            createdByUserId: v.createdByUserId,
            createdAt: v.createdAt,
        })),
        can: { change: row.retiredAt === null && isCrmStockManager(ctx) },
    };
}

/** Every template, offered first, with its latest definition. */
export async function listCrmDeliveryNoteTemplates(ctx: RequestContext): Promise<{ templates: CrmDeliveryNoteTemplateView[] }> {
    await assertCrmStockManager(ctx, 'CrmDeliveryNoteTemplate');
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.crmDeliveryNoteTemplate.findMany({
            where: { tenantId: ctx.tenantId },
            orderBy: [{ templateLabelKey: 'asc' }, { id: 'asc' }],
            take: CRM_DELIVERY_TEMPLATES_MAX,
            select: templateSelect,
        });
        const [latest, counts] = await Promise.all([
            latestVersionsOf(db, ctx.tenantId, rows),
            noteCountsFor(db, ctx.tenantId, rows.map((r) => r.id)),
        ]);
        const views = rows.map((r) => toView(r, latest.get(r.id)!, counts.get(r.id) ?? 0));
        views.sort((a, b) => Number(a.retiredAt !== null) - Number(b.retiredAt !== null));
        return { templates: views };
    });
}

async function latestVersionsOf(db: PrismaTx, tenantId: string, rows: readonly TemplateRow[]): Promise<Map<string, TemplateVersionRow>> {
    const out = new Map<string, TemplateVersionRow>();
    if (rows.length === 0) return out;
    const versions = await db.crmDeliveryNoteTemplateVersion.findMany({
        where: { tenantId, OR: rows.map((r) => ({ templateId: r.id, versionNumber: r.latestVersion })) },
        take: rows.length,
        select: templateVersionSelect,
    });
    for (const v of versions) out.set(v.templateId, v);
    for (const r of rows) {
        if (!out.has(r.id)) throw new ConflictError('A template’s latest version is missing.', { reason: 'CRM_DELIVERY_TEMPLATE_VERSION_NOT_FOUND' });
    }
    return out;
}

/**
 * The offered templates fulfilment chooses from: a fulfilment worker or a
 * sales manager reads them, a person in both cases.
 */
export async function listCrmDeliveryNoteTemplateChoices(ctx: RequestContext): Promise<{ templates: CrmDeliveryNoteTemplateChoice[] }> {
    await crmGate(ctx);
    if (!isCrmFulfilmentWorker(ctx) && !isCrmStockManager(ctx)) {
        const reason = ctx.apiKeyId || !ctx.userId ? 'CRM_FULFILMENT_NEEDS_A_PERSON' : 'CRM_FULFILMENT_REQUIRED';
        await recordDenial(ctx, 'CrmDeliveryNoteTemplate', '-', reason);
        throw forbidden(reason === 'CRM_FULFILMENT_REQUIRED' ? 'You do not have permission to do this in CRM.' : 'Fulfilment is worked by a person, not a key.', { reason });
    }
    return runInTenantContext(crmFulfilmentDbContext(ctx), async (db) => ({ templates: await templateChoicesInTx(db, ctx.tenantId) }));
}

export async function templateChoicesInTx(db: PrismaTx, tenantId: string): Promise<CrmDeliveryNoteTemplateChoice[]> {
    const rows = await db.crmDeliveryNoteTemplate.findMany({
        where: { tenantId, retiredAt: null },
        orderBy: [{ templateLabelKey: 'asc' }, { id: 'asc' }],
        take: CRM_DELIVERY_TEMPLATES_MAX,
        select: templateSelect,
    });
    const latest = await latestVersionsOf(db, tenantId, rows);
    return rows.map((r) => ({ id: r.id, templateLabel: r.templateLabel, latestVersion: r.latestVersion, definition: definitionOf(latest.get(r.id)!) }));
}

/** One template with its versions. */
export async function getCrmDeliveryNoteTemplate(ctx: RequestContext, templateId: string): Promise<CrmDeliveryNoteTemplateDetail> {
    await assertCrmStockManager(ctx, 'CrmDeliveryNoteTemplate', templateId);
    return runInTenantContext(ctx, async (db) => detailInTx(db, ctx, await readTemplate(db, ctx, templateId)));
}

export interface CreateCrmDeliveryNoteTemplateInput {
    templateLabel: string;
    definition: unknown;
}

/** A sales manager names a template and writes its first version. */
export async function createCrmDeliveryNoteTemplate(
    ctx: RequestContext,
    input: CreateCrmDeliveryNoteTemplateInput,
): Promise<CrmDeliveryNoteTemplateDetail> {
    await assertCrmStockManager(ctx, 'CrmDeliveryNoteTemplate');
    const { label, key } = labelField(input.templateLabel);
    const def = definitionField(input.definition);
    try {
        return await runInTenantContext(ctx, async (db) => {
            const count = await db.crmDeliveryNoteTemplate.count({ where: { tenantId: ctx.tenantId } });
            if (count >= CRM_DELIVERY_TEMPLATES_MAX) {
                throw new ConflictError('This workspace keeps no more delivery-note templates.', {
                    reason: 'CRM_DELIVERY_TEMPLATES_FULL',
                    max: CRM_DELIVERY_TEMPLATES_MAX,
                });
            }
            if (await db.crmDeliveryNoteTemplate.findFirst({ where: { tenantId: ctx.tenantId, templateLabelKey: key }, select: { id: true } })) {
                throw LABEL_TAKEN();
            }
            const row = await db.crmDeliveryNoteTemplate.create({
                data: { tenantId: ctx.tenantId, templateLabel: label, templateLabelKey: key, createdByUserId: ctx.userId as string },
                select: templateSelect,
            });
            const version = await db.crmDeliveryNoteTemplateVersion.create({
                data: versionData(ctx, row.id, 1, def),
                select: { id: true, definitionHash: true },
            });
            await logEvent(db, ctx, {
                action: 'CRM_DELIVERY_NOTE_TEMPLATE_CREATED',
                entityType: 'CrmDeliveryNoteTemplate',
                entityId: row.id,
                details: 'Delivery-note template added',
                detailsJson: {
                    category: 'custom',
                    event: 'crm_delivery_note_template_created',
                    versionId: version.id,
                    definitionHash: version.definitionHash,
                    fieldCount: def.fields.length,
                },
            });
            return detailInTx(db, ctx, row);
        });
    } catch (err) {
        if (isUniqueViolation(err)) throw LABEL_TAKEN();
        throw err;
    }
}

export interface UpdateCrmDeliveryNoteTemplateInput {
    expectedVersion: number;
    templateLabel?: string;
    /** true retires it, for good. */
    retired?: boolean;
}

function assertExpectedVersion(value: number): void {
    if (!Number.isInteger(value) || value < 1) {
        throw badRequest('Name the version you read.', { reason: 'CRM_VERSION_INVALID', field: 'expectedVersion' });
    }
}

const RETIRED = () =>
    new ConflictError('This template is retired; it is not changed any more.', { reason: 'CRM_DELIVERY_TEMPLATE_RETIRED' });

/** Rename or retire a template. Retiring is final. */
export async function updateCrmDeliveryNoteTemplate(
    ctx: RequestContext,
    templateId: string,
    input: UpdateCrmDeliveryNoteTemplateInput,
): Promise<CrmDeliveryNoteTemplateDetail> {
    await assertCrmStockManager(ctx, 'CrmDeliveryNoteTemplate', templateId);
    assertExpectedVersion(input.expectedVersion);
    if (input.retired === false) {
        throw badRequest('A retired template is never offered again.', { reason: 'CRM_DELIVERY_TEMPLATE_RETIRED', field: 'retired' });
    }
    const label = input.templateLabel !== undefined ? labelField(input.templateLabel) : null;
    if (!label && input.retired !== true) throw badRequest('Nothing to change.', { reason: 'CRM_NOTHING_TO_CHANGE' });
    try {
        return await runInTenantContext(ctx, async (db) => {
            const before = await readTemplate(db, ctx, templateId);
            if (before.version !== input.expectedVersion) throw staleVersion('CrmDeliveryNoteTemplate', before.version);
            if (before.retiredAt) throw RETIRED();
            const data: Prisma.CrmDeliveryNoteTemplateUpdateManyMutationInput = { version: { increment: 1 } };
            const changed: string[] = [];
            if (label && label.label !== before.templateLabel) {
                if (
                    label.key !== nameKey(before.templateLabel)
                    && (await db.crmDeliveryNoteTemplate.findFirst({
                        where: { tenantId: ctx.tenantId, templateLabelKey: label.key, id: { not: templateId } },
                        select: { id: true },
                    }))
                ) {
                    throw LABEL_TAKEN();
                }
                data.templateLabel = label.label;
                data.templateLabelKey = label.key;
                changed.push('templateLabel');
            }
            if (input.retired === true) {
                data.retiredAt = new Date();
                data.retiredByUserId = ctx.userId as string;
                changed.push('retired');
            }
            if (changed.length === 0) return detailInTx(db, ctx, before);
            const moved = await db.crmDeliveryNoteTemplate.updateMany({
                where: { tenantId: ctx.tenantId, id: templateId, version: input.expectedVersion },
                data,
            });
            if (moved.count !== 1) throw staleVersion('CrmDeliveryNoteTemplate', before.version);
            await logEvent(db, ctx, {
                action: input.retired === true ? 'CRM_DELIVERY_NOTE_TEMPLATE_RETIRED' : 'CRM_DELIVERY_NOTE_TEMPLATE_RENAMED',
                entityType: 'CrmDeliveryNoteTemplate',
                entityId: templateId,
                details: input.retired === true ? 'Delivery-note template retired' : 'Delivery-note template renamed',
                detailsJson: { category: 'custom', event: 'crm_delivery_note_template_changed', changed, toVersion: before.version + 1 },
            });
            return detailInTx(db, ctx, await readTemplate(db, ctx, templateId));
        });
    } catch (err) {
        if (isUniqueViolation(err)) throw LABEL_TAKEN();
        throw err;
    }
}

export interface AddCrmDeliveryNoteTemplateVersionInput {
    expectedVersion: number;
    definition: unknown;
}

/**
 * Write a new version of an offered template. Notes issued from here on print
 * it; every note issued before keeps its own version.
 */
export async function addCrmDeliveryNoteTemplateVersion(
    ctx: RequestContext,
    templateId: string,
    input: AddCrmDeliveryNoteTemplateVersionInput,
): Promise<CrmDeliveryNoteTemplateDetail> {
    await assertCrmStockManager(ctx, 'CrmDeliveryNoteTemplate', templateId);
    assertExpectedVersion(input.expectedVersion);
    const def = definitionField(input.definition);
    return runInTenantContext(ctx, async (db) => {
        const before = await readTemplate(db, ctx, templateId);
        if (before.version !== input.expectedVersion) throw staleVersion('CrmDeliveryNoteTemplate', before.version);
        if (before.retiredAt) throw RETIRED();
        const latest = await readTemplateVersion(db, ctx.tenantId, templateId, before.latestVersion);
        const hash = sha256Hex(canonicalDefinition(def));
        if (hash === latest.definitionHash) {
            throw new ConflictError('This is the template’s latest version already.', { reason: 'CRM_DELIVERY_TEMPLATE_UNCHANGED' });
        }
        const next = before.latestVersion + 1;
        const moved = await db.crmDeliveryNoteTemplate.updateMany({
            where: { tenantId: ctx.tenantId, id: templateId, version: input.expectedVersion, retiredAt: null },
            data: { version: { increment: 1 }, latestVersion: next },
        });
        if (moved.count !== 1) throw staleVersion('CrmDeliveryNoteTemplate', before.version);
        const version = await db.crmDeliveryNoteTemplateVersion.create({
            data: versionData(ctx, templateId, next, def),
            select: { id: true, definitionHash: true },
        });
        await logEvent(db, ctx, {
            action: 'CRM_DELIVERY_NOTE_TEMPLATE_VERSION_ADDED',
            entityType: 'CrmDeliveryNoteTemplate',
            entityId: templateId,
            details: 'Delivery-note template version added',
            detailsJson: {
                category: 'custom',
                event: 'crm_delivery_note_template_version_added',
                versionId: version.id,
                versionNumber: next,
                definitionHash: version.definitionHash,
                fieldCount: def.fields.length,
            },
        });
        return detailInTx(db, ctx, await readTemplate(db, ctx, templateId));
    });
}

export interface CrmDeliveryNotePreviewFile {
    bytes: Buffer;
    fileName: string;
    draft: true;
}

/** The workspace's own seller, as its quote settings name it, for a preview. */
async function sellerForPreview(db: PrismaTx, tenantId: string): Promise<DeliveryNoteParty | null> {
    const settings = await db.crmQuoteSettings.findFirst({ where: { tenantId }, select: { sellerJson: true } });
    if (!settings) return null;
    const seller = sellerOf(settings.sellerJson);
    if (!seller.legalName) return null;
    return partyOfSeller(seller);
}

export function partyOfSeller(seller: ReturnType<typeof sellerOf>): DeliveryNoteParty {
    const details: DeliveryNoteParty['details'] = [];
    if (seller.address) details.push({ kind: 'ADDRESS', value: seller.address });
    if (seller.companyNumber) details.push({ kind: 'COMPANY_NUMBER', value: seller.companyNumber });
    if (seller.vatNumber) details.push({ kind: 'VAT_NUMBER', value: seller.vatNumber });
    return { name: seller.legalName, details };
}

/**
 * A template version laid out over a made-up delivery, as a DRAFT PDF. Read
 * by a sales manager, also for a retired template; nothing is stored.
 */
export async function previewCrmDeliveryNoteTemplate(
    ctx: RequestContext,
    templateId: string,
    localeInput: string | null | undefined,
    versionInput?: number | null,
): Promise<CrmDeliveryNotePreviewFile> {
    await assertCrmStockManager(ctx, 'CrmDeliveryNoteTemplate', templateId);
    const locale = parseQuoteDocumentLocale(localeInput);
    if (versionInput !== undefined && versionInput !== null && (!Number.isInteger(versionInput) || versionInput < 1)) {
        throw badRequest('That is not a version of the template.', { reason: 'CRM_DELIVERY_TEMPLATE_VERSION_NOT_FOUND', field: 'version' });
    }
    const { template, version, seller } = await runInTenantContext(ctx, async (db) => {
        const t = await readTemplate(db, ctx, templateId);
        const v = await readTemplateVersion(db, ctx.tenantId, templateId, versionInput ?? t.latestVersion);
        return { template: t, version: v, seller: await sellerForPreview(db, ctx.tenantId) };
    });
    const content = sampleDeliveryNoteContent(templateContentOf(template.templateLabel, version), locale, utcDayOf(new Date()), seller);
    const bytes = await renderDeliveryNoteDocument({
        content,
        contentHash: sha256Hex(canonicalDeliveryNoteContent(content)),
        issuedAt: new Date(),
        draft: true,
    });
    return { bytes, fileName: `delivery-note-template-v${version.versionNumber}-${locale}-draft.pdf`, draft: true };
}

