/**
 * The PM module's field sets (Islestone module A10b; Islestone's
 * `usecases/field-set.ts`, same licensor, its owner decisions 101 and 108 to
 * 112): the rules, who changes them, and the checks every write path asks.
 *
 *   - **Rules.** A built-in field's rule belongs to the type across the
 *     workspace, changed under `pm_admin.manage` (as types are); a custom
 *     field's rule belongs to the type within the field's project, changed
 *     under `pm_projects.edit` (as the field's definition). Both are read
 *     under `pm_projects.view`.
 *   - **Checks**, the same for every caller: a create leaves no required
 *     field empty (an open item; a closed one is never refused) and names no
 *     hidden one; a write that empties a required field of an open item is
 *     refused; a type change is checked against the new type's whole set; a
 *     write that sets a hidden field is refused. Values a template or a
 *     repeat's source brings into a hidden field are skipped and named, never
 *     sent. Refusals are 400s naming the fields: `FIELD_SET_UNMET` and
 *     `FIELD_HIDDEN`. Existing items are not rewritten.
 *
 * The evaluation is `src/lib/pm/work-items/field-sets.ts`, which the forms
 * use too.
 */
import type { EstimateUnit, FieldRequirement } from '@prisma/client';

import { logEvent } from '@/app-layer/events/audit';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanManageCustomFields, assertCanManageWorkConfig, assertCanReadWorkConfig } from '@/app-layer/policies/pm/work-config';
import { CustomFieldRepository } from '@/app-layer/repositories/pm/CustomFieldRepository';
import { FieldSetRepository, type FieldSetRecord } from '@/app-layer/repositories/pm/FieldSetRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { TeamRepository } from '@/app-layer/repositories/pm/TeamRepository';
import { WorkItemTypeRepository } from '@/app-layer/repositories/pm/WorkItemTypeRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { AppError, badRequest, notFound } from '@/lib/errors/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import {
    allowedRequirements,
    CONFIGURABLE_BUILT_IN_FIELDS,
    defaultRequirement,
    fieldLabel,
    fieldSetGaps,
    hiddenFieldsSet,
    isBuiltInField,
    isClosedCategory,
    namesField,
    resolveFieldSet,
    type BuiltInField,
    type FieldKey,
    type FieldRequirementValue,
    type FieldSetEntry,
    type FieldValues,
    type ResolvedFieldSet,
} from '@/lib/pm/work-items/field-sets';
import { typeShowsAnswer } from '@/lib/pm/work-items/question-preset';

import { auditWords } from './audit-words';
import { assertProjectWritable } from './work-item-shared';

export const FIELD_SET_UNMET = 'FIELD_SET_UNMET' as const;
export const FIELD_HIDDEN = 'FIELD_HIDDEN' as const;

function toEntry(r: FieldSetRecord): FieldSetEntry {
    return { typeId: r.typeId, projectId: r.projectId, builtInField: r.builtInField, customFieldId: r.customFieldId, requirement: r.requirement };
}

// ─── The checks ───────────────────────────────────────────────────────────

/** A type's field set in a project, with the live custom fields' names for messages. */
export interface LoadedFieldSet {
    set: ResolvedFieldSet;
    names: ReadonlyMap<string, string>;
}

/** See `loadFieldSets`: read the team's estimate unit only when a rule names the estimate. */
export const ESTIMATE_UNIT_IF_RULED: unique symbol = Symbol('estimate-unit-if-ruled');
type EstimateUnitArg = EstimateUnit | null | typeof ESTIMATE_UNIT_IF_RULED;

/**
 * Field sets for several types in one project, read once (a create and its
 * template's sub-items, a project template's starter items, a bulk write).
 *
 * `estimateUnit` is the project's team's unit (A19a), which decides the
 * estimate's rule: the caller passes what it read, or
 * `ESTIMATE_UNIT_IF_RULED` when its values name no estimate, so the unit is
 * read only when a rule asks for one; `null` (a write naming no estimate)
 * reads nothing.
 */
export async function loadFieldSets(
    db: PrismaTx,
    ctx: RequestContext,
    typeIds: readonly string[],
    projectId: string,
    estimateUnit: EstimateUnitArg,
): Promise<Map<string, LoadedFieldSet>> {
    const unique = [...new Set(typeIds)];
    const [rules, fields] = await Promise.all([
        FieldSetRepository.listForTypesInProject(db, ctx, unique, projectId),
        CustomFieldRepository.listFields(db, ctx, projectId),
    ]);
    const unit =
        estimateUnit !== ESTIMATE_UNIT_IF_RULED
            ? estimateUnit
            : rules.some((r) => r.builtInField === 'estimate')
              ? ((await TeamRepository.estimateUnitOfProject(db, ctx, projectId)) ?? null)
              : null;
    const rows = rules.map(toEntry);
    const names = new Map(fields.map((f) => [f.id, f.name]));
    const opts = { projectId, liveCustomFieldIds: fields.map((f) => f.id), estimateUnit: unit };
    return new Map(unique.map((typeId) => [typeId, { set: resolveFieldSet(rows, typeId, opts), names }]));
}

export async function loadFieldSet(db: PrismaTx, ctx: RequestContext, typeId: string, projectId: string, estimateUnit: EstimateUnitArg): Promise<LoadedFieldSet> {
    return (await loadFieldSets(db, ctx, [typeId], projectId, estimateUnit)).get(typeId)!;
}

/** Does the item's type show the answer (A10c)? Read from its built-in rules alone. */
export async function answerShownInTx(db: PrismaTx, ctx: RequestContext, item: { typeId: string; projectId: string }): Promise<boolean> {
    const rules = (await FieldSetRepository.listForTypesInProject(db, ctx, [item.typeId], item.projectId)).map(toEntry);
    return typeShowsAnswer(rules, item.typeId);
}

function listNames(keys: readonly FieldKey[], names: ReadonlyMap<string, string>): string {
    return keys.map((k) => fieldLabel(k, names)).join(', ');
}

/** What a field-set refusal is about, when it is not simply this item. */
export type RefusalSubject = { kind: 'item'; key: string } | { kind: 'templateItem'; title: string } | { kind: 'newType' };

/**
 * The refusal's details: the field keys, and each one's name in step with
 * them, so a page can word the refusal in the reader's language (a built-in
 * field by its key, a custom field by its own name).
 */
function refusalDetails(reason: typeof FIELD_SET_UNMET | typeof FIELD_HIDDEN, keys: readonly FieldKey[], names: ReadonlyMap<string, string>, subject?: RefusalSubject) {
    return {
        reason,
        fields: keys,
        fieldNames: keys.map((k) => fieldLabel(k, names)),
        ...(subject?.kind === 'item' ? { item: subject.key } : subject?.kind === 'templateItem' ? { item: subject.title } : subject?.kind === 'newType' ? { newType: true } : {}),
    };
}

/** 400 `FIELD_SET_UNMET`: the required fields left empty, by name and key. */
export function fieldSetUnmet(keys: readonly FieldKey[], names: ReadonlyMap<string, string>, subject?: RefusalSubject): AppError {
    const details = refusalDetails(FIELD_SET_UNMET, keys, names, subject);
    const list = listNames(keys, names);
    switch (subject?.kind) {
        case 'item':
            return badRequest(`${subject.key} needs these fields: ${list}.`, details);
        case 'templateItem':
            return badRequest(`The item "${subject.title}" a template makes needs these fields: ${list}.`, details);
        case 'newType':
            return badRequest(`With this type, the work item needs these fields: ${list}.`, details);
        default:
            return badRequest(`This work item needs these fields: ${list}.`, details);
    }
}

/** 400 `FIELD_HIDDEN`: the hidden fields a write tried to set. */
export function fieldHidden(keys: readonly FieldKey[], names: ReadonlyMap<string, string>, subject?: RefusalSubject): AppError {
    return badRequest(`These fields are hidden for this type: ${listNames(keys, names)}.`, refusalDetails(FIELD_HIDDEN, keys, names, subject));
}

/** Is this error a field-set refusal (a repeat holds on one)? */
export function isFieldSetRefusal(err: unknown): boolean {
    if (!(err instanceof AppError)) return false;
    const reason = (err.details as { reason?: unknown } | undefined)?.reason;
    return reason === FIELD_SET_UNMET || reason === FIELD_HIDDEN;
}

/** Drop `key` from `values` (a hidden value a template brought). */
function withoutField(values: FieldValues, key: FieldKey): FieldValues {
    if (key.startsWith('cf:')) {
        const { [key.slice(3)]: _gone, ...rest } = values.customFields ?? {};
        void _gone;
        return { ...values, customFields: rest };
    }
    const out: FieldValues = { ...values };
    switch (key as BuiltInField) {
        case 'description':
            out.description = null;
            break;
        case 'assignee':
            out.assigneeId = null;
            break;
        case 'waitingOn':
            out.waitingOnUserId = null;
            break;
        case 'priority':
            out.priority = 'NONE';
            break;
        case 'labels':
            out.labelIds = [];
            break;
        case 'startDate':
            out.startDate = null;
            break;
        case 'dueDate':
            out.dueDate = null;
            break;
        case 'cycle':
            out.cycleId = null;
            break;
        case 'milestone':
            out.milestoneId = null;
            break;
        case 'goal':
            out.goalId = null;
            break;
        case 'answer':
            out.answerCommentId = null;
            break;
        case 'estimate':
            out.estimate = null;
            break;
    }
    return out;
}

/**
 * A create's check: `values` is the whole new item. Hidden
 * values in `projected` keys (a template's or a repeat source's) are dropped
 * and named `hidden:<key>`; a hidden value the request named is refused. Then,
 * for an open item, every required field must be filled.
 */
export function checkCreate(
    loaded: LoadedFieldSet,
    values: FieldValues,
    opts: { open: boolean; projected?: (key: FieldKey) => boolean; subject?: RefusalSubject },
): { values: FieldValues; skipped: string[] } {
    let out = values;
    const skipped: string[] = [];
    const refused: FieldKey[] = [];
    for (const key of hiddenFieldsSet(loaded.set, values)) {
        if (opts.projected?.(key)) {
            out = withoutField(out, key);
            skipped.push(`hidden:${key}`);
        } else {
            refused.push(key);
        }
    }
    if (refused.length > 0) throw fieldHidden(refused, loaded.names);
    if (opts.open) {
        const gaps = fieldSetGaps(loaded.set, out);
        if (gaps.length > 0) throw fieldSetUnmet(gaps, loaded.names, opts.subject);
    }
    return { values: out, skipped };
}

/**
 * A write to an existing item: `named` are the fields it
 * sets. A hidden field set to a value is refused; a required field it
 * empties on an open item is refused. Nothing else about the item is judged.
 */
export function checkWrite(loaded: LoadedFieldSet, named: FieldValues, opts: { open: boolean; subject?: RefusalSubject }): void {
    const hidden = hiddenFieldsSet(loaded.set, named);
    if (hidden.length > 0) throw fieldHidden(hidden, loaded.names, opts.subject);
    if (!opts.open) return;
    const keys = [...CONFIGURABLE_BUILT_IN_FIELDS, ...Object.keys(named.customFields ?? {}).map((id) => `cf:${id}` as const)].filter((k) => namesField(k, named));
    const gaps = fieldSetGaps(loaded.set, named, keys);
    if (gaps.length > 0) throw fieldSetUnmet(gaps, loaded.names, opts.subject);
}

/**
 * A type change on an open item: the item as it will be (its values with the
 * write applied) must fill every required field of the new type.
 */
export function checkTypeChange(loaded: LoadedFieldSet, after: FieldValues, opts: { open: boolean }): void {
    if (!opts.open) return;
    const gaps = fieldSetGaps(loaded.set, after);
    if (gaps.length > 0) throw fieldSetUnmet(gaps, loaded.names, { kind: 'newType' });
}

/**
 * One single-field write on an existing item, checked against its own type's
 * set. The estimate's own write passes its team's unit (A19a); every other
 * write names no estimate, so its rule is not asked.
 */
export async function assertFieldWrite(
    db: PrismaTx,
    ctx: RequestContext,
    item: { typeId: string; projectId: string; stateCategory: string },
    named: FieldValues,
    estimateUnit: EstimateUnit | null = null,
): Promise<void> {
    checkWrite(await loadFieldSet(db, ctx, item.typeId, item.projectId, estimateUnit), named, { open: !isClosedCategory(item.stateCategory) });
}

// ─── The rules ────────────────────────────────────────────────────────────

export interface TypeFields {
    typeId: string;
    fields: Array<{ field: BuiltInField; requirement: FieldRequirementValue; allowed: readonly FieldRequirementValue[] }>;
}

/** A type's built-in rules, every configurable field listed with its requirement (`pm_projects.view`). */
export async function listTypeFields(ctx: RequestContext, typeId: string): Promise<TypeFields> {
    await assertCanReadWorkConfig(ctx);
    return runInPmReadContext(ctx, async (db) => {
        if (!(await WorkItemTypeRepository.getById(db, ctx, typeId))) throw notFound('Work item type not found');
        const rules = (await FieldSetRepository.listBuiltIn(db, ctx)).filter((r) => r.typeId === typeId).map(toEntry);
        const set = resolveFieldSet(rules, typeId);
        return {
            typeId,
            fields: CONFIGURABLE_BUILT_IN_FIELDS.map((field) => ({ field, requirement: set.builtIn[field], allowed: allowedRequirements(field) })),
        };
    });
}

function assertAllowed(field: BuiltInField | 'custom', requirement: FieldRequirementValue) {
    if (!allowedRequirements(field).includes(requirement)) {
        throw badRequest('The answer is shown or hidden, never required.', { reason: 'FIELD_REQUIREMENT_NOT_ALLOWED' });
    }
}

/** Set one built-in rule of a type (`pm_admin.manage`). The default removes the row. */
export async function setTypeField(ctx: RequestContext, typeId: string, input: { field: string; requirement: FieldRequirementValue }): Promise<TypeFields> {
    await assertCanManageWorkConfig(ctx);
    if (!isBuiltInField(input.field)) throw badRequest('Unknown field.');
    const field = input.field;
    assertAllowed(field, input.requirement);
    await runInPmContext(ctx, async (db) => {
        const type = await WorkItemTypeRepository.getById(db, ctx, typeId);
        if (!type) throw notFound('Work item type not found');
        const stored = input.requirement === defaultRequirement(field) ? null : (input.requirement as FieldRequirement);
        await FieldSetRepository.setBuiltIn(db, ctx, typeId, field, stored);
        await logEvent(db, ctx, {
            action: 'WORK_ITEM_TYPE_FIELD_SET',
            entityType: 'WorkItemType',
            entityId: typeId,
            details: `Set ${field} to ${input.requirement} for the type ${type.name}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItemTypeField', operation: 'updated', changedFields: ['requirement'] },
            metadata: { field, requirement: input.requirement },
        });
    });
    return listTypeFields(ctx, typeId);
}

/** A project's custom-field rules for every type (`pm_projects.view`). */
export async function listProjectTypeFields(ctx: RequestContext, projectId: string): Promise<FieldSetEntry[]> {
    await assertCanReadWorkConfig(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        if (!(await ProjectRepository.getVisible(db, ctx, v, projectId))) throw notFound('Project not found');
        return (await FieldSetRepository.listForProject(db, ctx, projectId)).map(toEntry);
    });
}

/** Set one custom field's rule for a type in its project (`pm_projects.edit`). OPTIONAL removes the row. */
export async function setProjectTypeField(
    ctx: RequestContext,
    projectId: string,
    input: { typeId: string; customFieldId: string; requirement: FieldRequirementValue },
): Promise<FieldSetEntry[]> {
    await assertCanManageCustomFields(ctx, projectId);
    assertAllowed('custom', input.requirement);
    await runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const project = await ProjectRepository.getVisible(db, ctx, v, projectId);
        if (!project) throw notFound('Project not found');
        assertProjectWritable(project);
        const type = await WorkItemTypeRepository.getById(db, ctx, input.typeId);
        if (!type) throw notFound('Work item type not found');
        const field = await CustomFieldRepository.getField(db, ctx, input.customFieldId);
        if (!field || field.projectId !== project.id) throw notFound('Field not found');
        if (field.archivedAt) throw badRequest(`The field ${field.name} is archived.`);
        const stored = input.requirement === 'OPTIONAL' ? null : (input.requirement as FieldRequirement);
        await FieldSetRepository.setCustom(db, ctx, type.id, project.id, field.id, stored);
        const say = await auditWords(db, ctx, project.id);
        await logEvent(db, ctx, {
            action: 'WORK_ITEM_TYPE_FIELD_SET',
            entityType: 'WorkItemType',
            entityId: type.id,
            details: `Set the field ${say(field.name)} to ${input.requirement} for the type ${say(type.name)} in ${project.keyPrefix}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItemTypeField', operation: 'updated', changedFields: ['requirement'] },
            metadata: { projectId: project.id, customFieldId: field.id, requirement: input.requirement },
        });
    });
    return listProjectTypeFields(ctx, projectId);
}

/** Every type's built-in rules, plus a project's custom-field rules when given (the views' configuration). */
export async function fieldSetEntriesForViewsInTx(db: PrismaTx, ctx: RequestContext, projectId?: string): Promise<FieldSetEntry[]> {
    const [builtIn, custom] = await Promise.all([
        FieldSetRepository.listBuiltIn(db, ctx),
        projectId ? FieldSetRepository.listForProject(db, ctx, projectId) : Promise.resolve([]),
    ]);
    return [...builtIn, ...custom].map(toEntry);
}

