/**
 * The PM module's custom fields (Islestone module A5a; Islestone's
 * `custom-field.ts`, same licensor; its ADR 0002 §7 and §9): a project's
 * field definitions and options, and an item's values.
 *
 *   - Definitions take `pm_projects.edit` (`assertCanManageCustomFields`)
 *     and read under `pm_projects.view`; the project must be visible, and
 *     writable for a change. A field's type never changes (the value's
 *     composite FK holds it); a field is archived, never deleted, and keeps
 *     its values.
 *   - An option in use is archived, not deleted: a delete is refused while a
 *     value holds it (`OPTION_IN_USE`; Kaneo's rule, pattern only). An
 *     archived option stays valid where it is held and in filters, and is
 *     not newly picked.
 *   - A value write is a single-field change: one versioned `updateMany`
 *     bumps the item's version (`If-Match` optional; a stale one is a 409
 *     with the current row), then the value rows are replaced, in one
 *     transaction, under `pm_work_items.edit`. The audit entry names the
 *     field, never the value.
 *   - TEXT and URL values are plaintext (they are filtered and sorted); they
 *     are sanitised before they are stored.
 *
 * Cut to A5a: field sets (A10) arrive with their part; the list's
 * conditions and sort came with A5b, the create's initial values and
 * templates' values with A7c1.
 */
import type { CustomFieldType } from '@prisma/client';

import { logEvent } from '@/app-layer/events/audit';
import type { RequestContext } from '@/app-layer/types';
import { keyBetween } from '@/app-layer/domain/pm/fractional-index';
import { parseCustomFieldValue, type ParsedCustomFieldValue } from '@/app-layer/domain/pm/custom-field';
import { visibleProjects, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { assertCanManageCustomFields, assertCanReadWorkConfig } from '@/app-layer/policies/pm/work-config';
import { assertCanEditWorkItems } from '@/app-layer/policies/pm/work-item';
import { CustomFieldRepository, type CustomFieldRow, type CustomFieldValueData } from '@/app-layer/repositories/pm/CustomFieldRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { WorkItemRepository, type WorkItemGateRow } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, badRequest, notFound } from '@/lib/errors/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { CUSTOM_FIELD_LIMITS, CUSTOM_FIELD_TYPE_SPECS, type CustomFieldValueData as HeldValue } from '@/lib/pm/work-items/custom-fields';
import { sanitizePlainText, sanitizeUrlText } from '@/lib/security/sanitize';
import { auditWords } from './audit-words';
import { recordWorkItemEvent } from './automation-events';
import { assertFieldWrite } from './field-set';
import { assertActiveMember, getWorkItem } from './work-item';
import { assertProjectWritable, keyOf, loadWritableItem, parseDateOnly, throwWriteConflict } from './work-item-shared';

/** A field as the API returns it. */
export function toCustomFieldDto(field: CustomFieldRow) {
    return {
        id: field.id,
        projectId: field.projectId,
        name: field.name,
        type: field.type,
        sortKey: field.sortKey,
        archived: field.archivedAt !== null,
        options: field.options.map((o) => ({ id: o.id, name: o.name, color: o.color, sortKey: o.sortKey, archived: o.archivedAt !== null })),
    };
}

export type CustomFieldDto = ReturnType<typeof toCustomFieldDto>;

/** A field's or an option's name: sanitised, one line, not empty, capped. Each sentence whole, so it translates. */
function cleanName(raw: string, what: 'field' | 'option'): string {
    const name = sanitizePlainText(raw).replace(/[\r\n\t]+/g, ' ').trim();
    const max = CUSTOM_FIELD_LIMITS.nameLength;
    if (!name) {
        if (what === 'field') throw badRequest('A field needs a name.');
        throw badRequest('An option needs a name.');
    }
    if (name.length > max) {
        if (what === 'field') throw badRequest(`A field name is at most ${max} characters.`);
        throw badRequest(`An option name is at most ${max} characters.`);
    }
    return name;
}

async function loadProject(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, projectId: string) {
    const project = await ProjectRepository.getVisible(db, ctx, v, projectId);
    if (!project) throw notFound('Project not found');
    return project;
}

/** A field of the project, or a 404 (another project's field is not this project's). */
async function loadField(db: PrismaTx, ctx: RequestContext, projectId: string, fieldId: string) {
    const field = await CustomFieldRepository.getField(db, ctx, fieldId);
    if (!field || field.projectId !== projectId) throw notFound('Field not found');
    return field;
}

// ─── Definitions ──────────────────────────────────────────────────────────

export async function listCustomFields(ctx: RequestContext, projectId: string, opts: { includeArchived?: boolean } = {}) {
    await assertCanReadWorkConfig(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        await loadProject(db, ctx, v, projectId);
        return (await CustomFieldRepository.listFields(db, ctx, projectId, opts)).map(toCustomFieldDto);
    });
}

export interface CreateCustomFieldInput {
    name: string;
    type: CustomFieldType;
    options?: ReadonlyArray<{ name: string; color?: string | null }>;
}

function cleanOptions(raw: CreateCustomFieldInput['options']): Array<{ name: string; color: string | null }> {
    const seen = new Set<string>();
    const out: Array<{ name: string; color: string | null }> = [];
    for (const o of raw ?? []) {
        const name = cleanName(o.name, 'option');
        if (seen.has(name)) throw badRequest(`The option ${name} is listed twice.`);
        seen.add(name);
        out.push({ name, color: o.color ?? null });
    }
    return out;
}

export async function createCustomField(ctx: RequestContext, projectId: string, input: CreateCustomFieldInput): Promise<CustomFieldDto> {
    await assertCanManageCustomFields(ctx, projectId);
    const name = cleanName(input.name, 'field');
    const spec = CUSTOM_FIELD_TYPE_SPECS[input.type];
    const options = cleanOptions(input.options);
    if (!spec.hasOptions && options.length > 0) throw badRequest(`A ${input.type} field has no options.`);
    if (spec.hasOptions && options.length === 0) throw badRequest('A select field needs at least one option.');
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const project = await loadProject(db, ctx, v, projectId);
        assertProjectWritable(project);
        // The project row lock serialises field creates (the cap and the order).
        await ProjectRepository.lock(db, ctx, project.id);
        if ((await CustomFieldRepository.countFields(db, ctx, project.id)) >= CUSTOM_FIELD_LIMITS.fieldsPerProject) {
            throw new ConflictError(`A project has at most ${CUSTOM_FIELD_LIMITS.fieldsPerProject} fields.`, { reason: 'FIELD_LIMIT' });
        }
        if (await CustomFieldRepository.fieldNameTaken(db, ctx, project.id, name)) {
            throw new ConflictError(`This project already has a field named ${name}.`, { reason: 'FIELD_NAME_TAKEN' });
        }
        const sortKey = keyBetween(await CustomFieldRepository.lastFieldSortKey(db, ctx, project.id), null);
        let last: string | null = null;
        const optionRows = options.map((o) => {
            last = keyBetween(last, null);
            return { ...o, sortKey: last };
        });
        const field = await CustomFieldRepository.createField(db, ctx, { projectId: project.id, name, type: input.type, sortKey, options: optionRows });
        const say = await auditWords(db, ctx, project.id);
        await logEvent(db, ctx, {
            action: 'CUSTOM_FIELD_CREATED',
            entityType: 'CustomField',
            entityId: field.id,
            details: `Created field ${say(name)} in ${project.keyPrefix}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'CustomField', operation: 'created' },
            metadata: { projectId: project.id, type: input.type, optionCount: optionRows.length },
        });
        return toCustomFieldDto(field);
    });
}

export interface UpdateCustomFieldInput {
    name?: string;
    archived?: boolean;
    position?: { afterId?: string; beforeId?: string };
}

export async function updateCustomField(ctx: RequestContext, projectId: string, fieldId: string, input: UpdateCustomFieldInput): Promise<CustomFieldDto> {
    await assertCanManageCustomFields(ctx, projectId);
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const project = await loadProject(db, ctx, v, projectId);
        assertProjectWritable(project);
        await ProjectRepository.lock(db, ctx, project.id);
        const field = await loadField(db, ctx, project.id, fieldId);
        const data: { name?: string; sortKey?: string; archivedAt?: Date | null } = {};
        const changedFields: string[] = [];
        if (input.name !== undefined) {
            const name = cleanName(input.name, 'field');
            if (name !== field.name) {
                if (await CustomFieldRepository.fieldNameTaken(db, ctx, project.id, name, field.id)) {
                    throw new ConflictError(`This project already has a field named ${name}.`, { reason: 'FIELD_NAME_TAKEN' });
                }
                data.name = name;
                changedFields.push('name');
            }
        }
        if (input.archived !== undefined && input.archived !== (field.archivedAt !== null)) {
            data.archivedAt = input.archived ? new Date() : null;
            changedFields.push('archivedAt');
        }
        if (input.position) {
            const anchorId = (input.position.afterId ?? input.position.beforeId)!;
            if (anchorId === field.id) throw badRequest('A field cannot be placed next to itself.');
            const [anchor] = await CustomFieldRepository.fieldSortKeys(db, ctx, project.id, [anchorId]);
            if (!anchor) throw badRequest('The position names a field that is not in this project.');
            const side = input.position.afterId ? 'after' : 'before';
            const neighbour = await CustomFieldRepository.fieldNeighbour(db, ctx, project.id, anchor, side, field.id);
            data.sortKey =
                side === 'after'
                    ? keyBetween(anchor.sortKey, neighbour && neighbour.sortKey > anchor.sortKey ? neighbour.sortKey : null)
                    : keyBetween(neighbour && neighbour.sortKey < anchor.sortKey ? neighbour.sortKey : null, anchor.sortKey);
            changedFields.push('sortKey');
        }
        if (changedFields.length > 0) {
            await CustomFieldRepository.updateField(db, ctx, field.id, data);
            const action =
                data.archivedAt !== undefined && changedFields.length === 1
                    ? data.archivedAt
                        ? 'CUSTOM_FIELD_ARCHIVED'
                        : 'CUSTOM_FIELD_RESTORED'
                    : 'CUSTOM_FIELD_UPDATED';
            const say = await auditWords(db, ctx, project.id);
            await logEvent(db, ctx, {
                action,
                entityType: 'CustomField',
                entityId: field.id,
                details: `Changed field ${say(field.name)} in ${project.keyPrefix}`,
                detailsJson: { category: 'entity_lifecycle', entityName: 'CustomField', operation: 'updated', changedFields },
                metadata: { projectId: project.id },
            });
        }
        return toCustomFieldDto((await CustomFieldRepository.getField(db, ctx, field.id))!);
    });
}

export async function addCustomFieldOption(
    ctx: RequestContext,
    projectId: string,
    fieldId: string,
    input: { name: string; color?: string | null },
): Promise<CustomFieldDto> {
    await assertCanManageCustomFields(ctx, projectId);
    const name = cleanName(input.name, 'option');
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const project = await loadProject(db, ctx, v, projectId);
        assertProjectWritable(project);
        await ProjectRepository.lock(db, ctx, project.id);
        const field = await loadField(db, ctx, project.id, fieldId);
        if (!CUSTOM_FIELD_TYPE_SPECS[field.type].hasOptions) throw badRequest(`A ${field.type} field has no options.`);
        if ((await CustomFieldRepository.countOptions(db, ctx, field.id)) >= CUSTOM_FIELD_LIMITS.optionsPerField) {
            throw new ConflictError(`A field has at most ${CUSTOM_FIELD_LIMITS.optionsPerField} options.`, { reason: 'OPTION_LIMIT' });
        }
        if (await CustomFieldRepository.optionNameTaken(db, ctx, field.id, name)) {
            throw new ConflictError(`This field already has an option named ${name}.`, { reason: 'OPTION_NAME_TAKEN' });
        }
        const sortKey = keyBetween(await CustomFieldRepository.lastOptionSortKey(db, ctx, field.id), null);
        const option = await CustomFieldRepository.createOption(db, ctx, { fieldId: field.id, name, color: input.color ?? null, sortKey });
        const say = await auditWords(db, ctx, project.id);
        await logEvent(db, ctx, {
            action: 'CUSTOM_FIELD_OPTION_CREATED',
            entityType: 'CustomFieldOption',
            entityId: option.id,
            details: `Added option ${say(name)} to field ${say(field.name)}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'CustomFieldOption', operation: 'created' },
            metadata: { projectId: project.id, fieldId: field.id },
        });
        return toCustomFieldDto((await CustomFieldRepository.getField(db, ctx, field.id))!);
    });
}

export async function updateCustomFieldOption(
    ctx: RequestContext,
    projectId: string,
    fieldId: string,
    optionId: string,
    input: { name?: string; color?: string | null; archived?: boolean },
): Promise<CustomFieldDto> {
    await assertCanManageCustomFields(ctx, projectId);
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const project = await loadProject(db, ctx, v, projectId);
        assertProjectWritable(project);
        const field = await loadField(db, ctx, project.id, fieldId);
        const option = await CustomFieldRepository.getOption(db, ctx, field.id, optionId);
        if (!option) throw notFound('Option not found');
        const data: { name?: string; color?: string | null; archivedAt?: Date | null } = {};
        if (input.name !== undefined) {
            const name = cleanName(input.name, 'option');
            if (name !== option.name) {
                if (await CustomFieldRepository.optionNameTaken(db, ctx, field.id, name, option.id)) {
                    throw new ConflictError(`This field already has an option named ${name}.`, { reason: 'OPTION_NAME_TAKEN' });
                }
                data.name = name;
            }
        }
        if (input.color !== undefined) data.color = input.color;
        if (input.archived !== undefined && input.archived !== (option.archivedAt !== null)) data.archivedAt = input.archived ? new Date() : null;
        const changedFields = Object.keys(data);
        if (changedFields.length > 0) {
            await CustomFieldRepository.updateOption(db, ctx, option.id, data);
            const say = await auditWords(db, ctx, project.id);
            await logEvent(db, ctx, {
                action: 'CUSTOM_FIELD_OPTION_UPDATED',
                entityType: 'CustomFieldOption',
                entityId: option.id,
                details: `Changed option ${say(option.name)} of field ${say(field.name)}`,
                detailsJson: { category: 'entity_lifecycle', entityName: 'CustomFieldOption', operation: 'updated', changedFields },
                metadata: { projectId: project.id, fieldId: field.id },
            });
        }
        return toCustomFieldDto((await CustomFieldRepository.getField(db, ctx, field.id))!);
    });
}

/** Delete an option no value holds; one in use is archived instead (409 `OPTION_IN_USE`). */
export async function deleteCustomFieldOption(ctx: RequestContext, projectId: string, fieldId: string, optionId: string) {
    await assertCanManageCustomFields(ctx, projectId);
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const project = await loadProject(db, ctx, v, projectId);
        assertProjectWritable(project);
        const field = await loadField(db, ctx, project.id, fieldId);
        const option = await CustomFieldRepository.getOption(db, ctx, field.id, optionId);
        if (!option) throw notFound('Option not found');
        if (await CustomFieldRepository.optionInUse(db, ctx, option.id)) {
            throw new ConflictError(`Work items hold ${option.name}: archive it instead, or pick another option on them first.`, {
                reason: 'OPTION_IN_USE',
            });
        }
        await CustomFieldRepository.deleteOption(db, ctx, option.id);
        const say = await auditWords(db, ctx, project.id);
        await logEvent(db, ctx, {
            action: 'CUSTOM_FIELD_OPTION_DELETED',
            entityType: 'CustomFieldOption',
            entityId: option.id,
            details: `Deleted option ${say(option.name)} of field ${say(field.name)}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'CustomFieldOption', operation: 'deleted' },
            metadata: { projectId: project.id, fieldId: field.id },
        });
        return { deleted: true };
    });
}

// ─── Values ───────────────────────────────────────────────────────────────

/**
 * The rows a parsed value stores, checked against the database: an option of
 * THIS field, live unless the item already holds it; a person who is an
 * ACTIVE member with a role in the module, read `FOR KEY SHARE` after the
 * item's row (a removal's order). Text was sanitised before parsing.
 */
async function valueRows(
    db: PrismaTx,
    ctx: RequestContext,
    field: CustomFieldRow,
    parsed: ParsedCustomFieldValue,
    held: ReadonlySet<string>,
): Promise<CustomFieldValueData[]> {
    switch (parsed.kind) {
        case 'clear':
            return [];
        case 'text':
            return [{ textValue: parsed.value }];
        case 'number':
            return [{ numberValue: parsed.value }];
        case 'date':
            return [{ dateValue: parseDateOnly(parsed.value)! }];
        case 'checked':
            return [{ boolValue: true }];
        case 'options': {
            const byId = new Map(field.options.map((o) => [o.id, o]));
            for (const id of parsed.optionIds) {
                const option = byId.get(id);
                if (!option) throw badRequest(`The option ${id} is not an option of ${field.name}.`);
                if (option.archivedAt && !held.has(id)) throw badRequest(`The option ${option.name} is archived and cannot be picked.`);
            }
            return parsed.optionIds.map((optionId) => ({ optionId }));
        }
        case 'person':
            await assertActiveMember(db, ctx, field.projectId, parsed.userId, { fieldName: field.name });
            return [{ userId: parsed.userId }];
    }
}

/** Sanitise free text before parsing (TEXT: plain text; URL: the URL form). */
function sanitizedRaw(type: CustomFieldType, raw: unknown): unknown {
    if (typeof raw !== 'string') return raw;
    if (type === 'TEXT') return sanitizePlainText(raw);
    if (type === 'URL') return sanitizeUrlText(raw);
    return raw;
}

/**
 * Check a template's values against the project's live fields (A7c1):
 * the values it keeps, sanitised, keyed by field id; a cleared value is
 * dropped. Every field must be a live field of the project.
 */
export async function checkCustomFieldValues(
    db: PrismaTx,
    ctx: RequestContext,
    projectId: string,
    raw: Readonly<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
    return Object.fromEntries((await newItemFieldValues(db, ctx, projectId, raw)).map(({ field, value }) => [field.id, value]));
}

/**
 * The values a new item would take: each with its field, as it is written
 * (`value`) and as the item would then hold it (`holds`), read as
 * {@link checkCustomFieldValues} reads a template's. Asked by an agent's
 * proposal of an item (6.2c).
 */
export async function newItemFieldValues(db: PrismaTx, ctx: RequestContext, projectId: string, raw: Readonly<Record<string, unknown>>) {
    const fieldIds = Object.keys(raw);
    if (fieldIds.length === 0) return [];
    const byId = new Map((await CustomFieldRepository.listFields(db, ctx, projectId)).map((f) => [f.id, f]));
    const out: Array<{ field: CustomFieldRow; value: unknown; holds: HeldValue }> = [];
    for (const fieldId of fieldIds) {
        const field = byId.get(fieldId);
        if (!field) throw badRequest(`${fieldId} is not a live field of this project.`, { reason: 'FIELD_NOT_LIVE' });
        const value = sanitizedRaw(field.type, raw[fieldId]);
        const parsed = parseCustomFieldValue(field.type, value);
        // guardrail-allow: n+1 — one check per field named, bounded by the project's field cap (50).
        await valueRows(db, ctx, field, parsed, new Set());
        const holds = heldAs(field.type, parsed);
        if (holds !== null) out.push({ field, value, holds });
    }
    return out;
}

/** A parsed value as the API returns it once an item holds it (`customFieldsOf`); null where it clears the field. */
function heldAs(type: CustomFieldType, parsed: ParsedCustomFieldValue): HeldValue | null {
    switch (parsed.kind) {
        case 'clear':
            return null;
        case 'text':
        case 'date':
            return parsed.value;
        case 'number':
            return Number(parsed.value);
        case 'checked':
            return true;
        case 'options':
            return CUSTOM_FIELD_TYPE_SPECS[type].multiple ? parsed.optionIds : parsed.optionIds[0]!;
        case 'person':
            return parsed.userId;
    }
}

/**
 * Write a create's `customFields` for a new item, in the create's
 * transaction (A7c1): the version stays 1, the values are part of the item
 * as created. Every field must be a live field of the item's project.
 * Returns the ids of the fields that hold a value.
 */
export async function writeInitialCustomFieldValues(
    db: PrismaTx,
    ctx: RequestContext,
    item: { id: string; projectId: string },
    raw: Readonly<Record<string, unknown>>,
): Promise<string[]> {
    const fieldIds = Object.keys(raw);
    if (fieldIds.length === 0) return [];
    const byId = new Map((await CustomFieldRepository.listFields(db, ctx, item.projectId)).map((f) => [f.id, f]));
    const written: string[] = [];
    for (const fieldId of fieldIds) {
        const field = byId.get(fieldId);
        if (!field) throw badRequest(`${fieldId} is not a live field of this project.`, { reason: 'FIELD_NOT_LIVE' });
        const parsed = parseCustomFieldValue(field.type, sanitizedRaw(field.type, raw[fieldId]));
        // guardrail-allow: n+1 — one write per field of the create, bounded by the project's field cap (50).
        const rows = await valueRows(db, ctx, field, parsed, new Set());
        // guardrail-allow: n+1 — one replace per field of the create, bounded by the project's field cap (50).
        await CustomFieldRepository.replaceValues(db, ctx, item, field, rows);
        if (rows.length > 0) written.push(field.id);
    }
    return written;
}

/**
 * What giving an item this value for one field, or none (`null`), refuses, read
 * and never written; answers the field, the rows the write stores and the value
 * as the item would then hold it. Asked by the write, and by an agent's proposal
 * of one (6.2c).
 */
export async function assertCustomFieldFits(db: PrismaTx, ctx: RequestContext, item: WorkItemGateRow, fieldId: string, rawValue: unknown) {
    const field = await CustomFieldRepository.getField(db, ctx, fieldId);
    if (!field || field.projectId !== item.projectId) throw notFound('Field not found');
    if (field.archivedAt) throw new ConflictError(`${field.name} is archived and takes no values.`, { reason: 'FIELD_ARCHIVED' });
    const parsed = parseCustomFieldValue(field.type, sanitizedRaw(field.type, rawValue));
    const held = CUSTOM_FIELD_TYPE_SPECS[field.type].hasOptions ? await CustomFieldRepository.heldOptionIds(db, ctx, item.id, field.id) : new Set<string>();
    const rows = await valueRows(db, ctx, field, parsed, held);
    // The item's type may require this field or hide it (A10b).
    await assertFieldWrite(db, ctx, item, { customFields: { [field.id]: rows.length > 0 ? 'set' : null } });
    return { field, rows, holds: heldAs(field.type, parsed) };
}

/**
 * Set (or clear, with `null`) one field's value on an item. A single-field
 * change: `If-Match` optional, the version increases.
 */
export async function setWorkItemCustomFieldValue(ctx: RequestContext, workItemId: string, fieldId: string, rawValue: unknown, expectedVersion?: number) {
    await assertCanEditWorkItems(ctx, workItemId);
    await runInPmContext(ctx, (db) => setCustomFieldInTx(db, ctx, workItemId, fieldId, rawValue, expectedVersion));
    return getWorkItem(ctx, workItemId);
}

/** The same write in the caller's transaction, which has asked the key (an approved proposal, 6.2c). */
export async function setCustomFieldInTx(db: PrismaTx, ctx: RequestContext, workItemId: string, fieldId: string, rawValue: unknown, expectedVersion?: number): Promise<void> {
    const v = await visibleProjects(ctx, db);
    await loadWritableItem(db, ctx, v, workItemId);
    // The item's row first, then a person value's membership (a removal's order).
    await WorkItemRepository.lockForWrite(db, ctx, [workItemId]);
    const item = await loadWritableItem(db, ctx, v, workItemId);
    const { field, rows } = await assertCustomFieldFits(db, ctx, item, fieldId, rawValue);
    // The version first: its WHERE is the version check.
    const count = await WorkItemRepository.updateVersioned(db, ctx, v, item.id, expectedVersion, {});
    if (count === 0) await throwWriteConflict(db, ctx, v, item.id);
    await CustomFieldRepository.replaceValues(db, ctx, item, field, rows);
    const say = await auditWords(db, ctx, item.projectId);
    await logEvent(db, ctx, {
        action: 'WORK_ITEM_CUSTOM_FIELD_SET',
        entityType: 'WorkItem',
        entityId: item.id,
        details: rows.length ? `Set ${say(field.name)} on ${keyOf(item)}` : `Cleared ${say(field.name)} on ${keyOf(item)}`,
        detailsJson: {
            category: 'entity_lifecycle',
            entityName: 'WorkItem',
            operation: 'updated',
            changedFields: [`customField:${field.id}`],
        },
        metadata: { fieldId: field.id, fieldName: say(field.name), fieldType: field.type, cleared: rows.length === 0 },
    });
    recordWorkItemEvent(db, ctx, 'WORK_ITEM_FIELD_CHANGED', item, { fieldId: field.id });
}
