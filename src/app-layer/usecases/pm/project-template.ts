/**
 * The PM module's project templates (Islestone module A7c2; Islestone's
 * `usecases/project-template.ts`, same licensor; its owner decisions 71 and
 * 73).
 *
 * - A project template belongs to the workspace: a name (unique in it) and
 *   its content, one versioned document (`ProjectTemplateContentSchema`)
 *   ENCRYPTED as a whole under the workspace key, sanitised field by field
 *   before it is serialised.
 * - Made from an existing project ("Save as template", `pm_admin.manage`):
 *   its live fields and options with their rules per type (A10b), its
 *   milestones (due dates turned into offsets from today), the project's own
 *   due date as such an offset (A14), its live item templates and checklists (A33a) and, if
 *   asked, its open items with their open sub-items. People are not carried: a template names no member.
 * - Renamed, archived and deleted under `pm_admin.manage`; listed and used
 *   under `pm_projects.create`. Its content is not edited in the browser:
 *   save a project again.
 * - Used by `createProject` in its own transaction (`applyProjectTemplateInTx`):
 *   the fields and their rules, milestones (dates counted from creation),
 *   item templates and starter items with their sub-items, each checked by
 *   its type's field set. No team and no workflow is created;
 *   types and labels are matched by name, and a name that matches nothing is
 *   reported, never created and never silently dropped. Starter items go
 *   through `templateToCreateInput`, the one projection from a template.
 *
 * Every write is audited (`logEvent`, with the transaction client).
 */
import type { WorkItemPriority } from '@prisma/client';
import { Prisma } from '@prisma/client';

import { logEvent } from '@/app-layer/events/audit';
import type { RequestContext } from '@/app-layer/types';
import { labelsByName } from '@/app-layer/domain/pm/by-name';
import { addDays, daysBetween } from '@/app-layer/domain/pm/cycle';
import { keyBetween } from '@/app-layer/domain/pm/fractional-index';
import { templateToCreateInput } from '@/app-layer/domain/pm/work-item-template';
import { isOpenProject, visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanManageProjectTemplates, assertCanUseProjectTemplates, mayManageProjectTemplates } from '@/app-layer/policies/pm/template';
import { CustomFieldRepository } from '@/app-layer/repositories/pm/CustomFieldRepository';
import { FieldSetRepository } from '@/app-layer/repositories/pm/FieldSetRepository';
import { LabelRepository } from '@/app-layer/repositories/pm/LabelRepository';
import { MilestoneRepository } from '@/app-layer/repositories/pm/MilestoneRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { ProjectTemplateRepository } from '@/app-layer/repositories/pm/ProjectTemplateRepository';
import { TeamRepository } from '@/app-layer/repositories/pm/TeamRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import { WorkItemTemplateRepository } from '@/app-layer/repositories/pm/WorkItemTemplateRepository';
import { WorkItemTypeRepository } from '@/app-layer/repositories/pm/WorkItemTypeRepository';
import { ProjectTemplateContentSchema, type ProjectTemplateContent } from '@/app-layer/schemas/pm/template.schemas';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, badRequest, notFound } from '@/lib/errors/types';
import type { ItemTextDocument } from '@/lib/pm/item-text';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { countedEstimate, estimateColumnOf, type EstimateColumns } from '@/lib/pm/work-items/estimate';
import { PROJECT_TEMPLATE_CONTENT_VERSION, TEMPLATE_LIMITS, type ProjectTemplateSummary } from '@/lib/pm/work-items/templates';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { auditWords } from './audit-words';
import { applyTemplateChecklistsInTx, captureProjectChecklists, sanitizedTemplateChecklist } from './checklist';
import { cycleToday } from './cycle';
import { loadFieldSets } from './field-set';
import { itemTextFromInput, itemTextFromStored, NO_MENTIONS } from './item-text';
import { insertTemplateItemInTx } from './work-item';
import { toWorkItemTemplateData } from './work-item-template';

function clean(raw: string): string {
    return sanitizePlainText(raw).replace(/[\r\n\t]+/g, ' ').trim();
}

function cleanName(raw: string): string {
    const name = clean(raw);
    if (!name) throw badRequest('A template needs a name.');
    if (name.length > TEMPLATE_LIMITS.nameLength) throw badRequest(`A template name is at most ${TEMPLATE_LIMITS.nameLength} characters.`);
    return name;
}

/**
 * A description in a content document as it is stored: a plain string
 * converted by its lines, a document validated and sanitised
 * (`RICH_TEXT_INVALID` when it is not one), nothing for an empty one. A
 * template's text names nobody.
 */
function cleanText(raw: string | Readonly<Record<string, unknown>> | null): ItemTextDocument | null {
    return itemTextFromInput(raw, { field: 'description', mentions: NO_MENTIONS })?.document ?? null;
}

type ContentItem = ProjectTemplateContent['items'][number];
type ContentItemTemplate = ProjectTemplateContent['itemTemplates'][number];

/** What a template saved before 6.3e2 holds may have come from anywhere, so it counts as from outside. */
const cameFromOutside = (row: { fromOutside?: boolean }) => row.fromOutside !== false;

/** Sanitise every string of a content document, field by field, before it is serialised. */
export function sanitizedContent(content: ProjectTemplateContent): ProjectTemplateContent {
    const item = <T extends ContentItem | ContentItemTemplate>(i: T): T => ({
        ...i,
        title: clean(i.title) || 'Untitled',
        description: cleanText(i.description),
        typeName: i.typeName ? clean(i.typeName) || null : null,
        labelNames: i.labelNames.map(clean).filter(Boolean),
        subItems: i.subItems.map((s) => ({ ...s, title: clean(s.title) || 'Untitled' })),
    });
    return {
        version: PROJECT_TEMPLATE_CONTENT_VERSION,
        customFields: content.customFields.map((f) => ({ ...f, name: clean(f.name), options: f.options.map((o) => ({ name: clean(o.name), color: o.color })) })),
        milestones: content.milestones.map((m) => ({ ...m, name: clean(m.name) })),
        itemTemplates: content.itemTemplates.map((t) => ({ ...item(t), name: clean(t.name) })),
        items: content.items.map(item),
        ...(content.fieldSetEntries
            ? {
                  fieldSetEntries: content.fieldSetEntries
                      .map((r) => ({ typeName: clean(r.typeName), fieldName: clean(r.fieldName), requirement: r.requirement }))
                      .filter((r) => r.typeName && r.fieldName),
              }
            : {}),
        ...(content.projectDueInDays !== undefined ? { projectDueInDays: content.projectDueInDays } : {}),
        ...(content.checklists ? { checklists: content.checklists.map(sanitizedTemplateChecklist) } : {}),
    };
}

/** The stored content, parsed and checked; a document that no longer parses is a 409. */
function parseContent(json: string): ProjectTemplateContent {
    let raw: unknown;
    try {
        raw = JSON.parse(json);
    } catch {
        throw new ConflictError('This template cannot be read.', { reason: 'TEMPLATE_CONTENT_INVALID' });
    }
    const parsed = ProjectTemplateContentSchema.safeParse(raw);
    if (!parsed.success) throw new ConflictError('This template cannot be read.', { reason: 'TEMPLATE_CONTENT_INVALID' });
    return parsed.data;
}

function countsOf(content: ProjectTemplateContent) {
    return {
        customFields: content.customFields.length,
        milestones: content.milestones.length,
        itemTemplates: content.itemTemplates.length,
        items: content.items.length,
        checklists: content.checklists?.length ?? 0,
    };
}

function nameTaken(name: string): never {
    throw new ConflictError(`There is already a project template named ${name}.`, { reason: 'TEMPLATE_NAME_TAKEN' });
}

// ─── Reads ────────────────────────────────────────────────────────────────

/** The workspace's project templates (names; with counts for a viewer who manages them). */
export async function listProjectTemplates(ctx: RequestContext, opts: { includeArchived?: boolean } = {}): Promise<ProjectTemplateSummary[]> {
    await assertCanUseProjectTemplates(ctx);
    const manage = mayManageProjectTemplates(ctx);
    return runInPmReadContext(ctx, async (db) => {
        if (!manage) {
            return (await ProjectTemplateRepository.list(db, ctx)).map((r) => ({ id: r.id, name: r.name, archived: false, createdAt: r.createdAt.toISOString() }));
        }
        return (await ProjectTemplateRepository.listWithContent(db, ctx, { includeArchived: opts.includeArchived })).map((r) => {
            const summary: ProjectTemplateSummary = { id: r.id, name: r.name, archived: r.archivedAt !== null, createdAt: r.createdAt.toISOString() };
            try {
                summary.counts = countsOf(parseContent(r.contentJson));
            } catch {
                // An unreadable document is listed without counts; using it is refused.
            }
            return summary;
        });
    });
}

// ─── Save as template ─────────────────────────────────────────────────────

/** Build a content document from a project as it is (live fields, milestones, item templates, open items). */
async function captureProject(
    db: PrismaTx,
    ctx: RequestContext,
    projectId: string,
    includeItems: boolean,
    projectDueDate: Date | null,
): Promise<ProjectTemplateContent> {
    const v = await visibleProjects(ctx, db);
    const on = cycleToday();
    const [fields, rules, milestones, itemTemplates, types, labels, estimateUnit, checklists] = await Promise.all([
        CustomFieldRepository.listFields(db, ctx, projectId),
        FieldSetRepository.listForProject(db, ctx, projectId),
        MilestoneRepository.listForProject(db, ctx, projectId),
        WorkItemTemplateRepository.list(db, ctx, projectId),
        WorkItemTypeRepository.list(db, ctx, { includeArchived: true }),
        LabelRepository.list(db, ctx),
        TeamRepository.estimateUnitOfProject(db, ctx, projectId),
        captureProjectChecklists(db, ctx, projectId, TEMPLATE_LIMITS.checklists),
    ]);
    // An item's estimate as the project's team counts it now (A19a): a hidden
    // value in the other column is not the item's estimate and is not carried.
    const counted = (row: Partial<EstimateColumns>): Partial<EstimateColumns> => {
        const value = countedEstimate(estimateUnit, row);
        return value !== null && estimateUnit ? { [estimateColumnOf(estimateUnit)]: value } : {};
    };
    const typeName = new Map(types.map((t) => [t.id, t.name]));
    const labelName = new Map(labels.map((l) => [l.id, l.name]));
    const offset = (d: Date | null) => (d ? Math.max(0, Math.min(TEMPLATE_LIMITS.dueInDaysMax, daysBetween(on, d))) : null);
    const milestoneIndex = new Map(milestones.slice(0, TEMPLATE_LIMITS.milestones).map((m, i) => [m.id, i]));
    const carried = fields.slice(0, TEMPLATE_LIMITS.fields);
    const names = (ids: readonly string[]) => ids.flatMap((id) => (labelName.has(id) ? [labelName.get(id)!] : []));

    let items: ProjectTemplateContent['items'] = [];
    if (includeItems) {
        const top = await WorkItemRepository.openItemsForTemplate(db, ctx, v, projectId, null, TEMPLATE_LIMITS.items);
        const subs = top.length
            ? await WorkItemRepository.openItemsForTemplate(db, ctx, v, projectId, top.map((t) => t.id), TEMPLATE_LIMITS.items * TEMPLATE_LIMITS.subItems)
            : [];
        items = top.map((t) => ({
            title: t.title,
            // The item's document; its mention nodes travel, recorded nowhere until a person writes.
            description: itemTextFromStored(t.description, t.descriptionJson),
            typeName: typeName.get(t.typeId) ?? null,
            priority: t.priority,
            labelNames: names(t.labels.map((l) => l.labelId)),
            dueInDays: offset(t.dueDate),
            ...counted(t),
            milestoneIndex: t.milestoneId !== null ? (milestoneIndex.get(t.milestoneId) ?? null) : null,
            subItems: subs.filter((s) => s.parentId === t.id).slice(0, TEMPLATE_LIMITS.subItems).map((s) => ({ title: s.title, fromOutside: s.fromOutside })),
            // What came from outside stays so in every project made of the template (6.3e2).
            fromOutside: t.fromOutside,
        }));
    }

    return sanitizedContent({
        version: PROJECT_TEMPLATE_CONTENT_VERSION,
        customFields: carried.map((f) => ({
            name: f.name,
            type: f.type,
            options: f.options.filter((o) => !o.archivedAt).slice(0, TEMPLATE_LIMITS.options).map((o) => ({ name: o.name, color: o.color })),
        })),
        milestones: milestones.slice(0, TEMPLATE_LIMITS.milestones).map((m) => ({ name: m.name, dueInDays: offset(m.dueDate) })),
        itemTemplates: itemTemplates.slice(0, TEMPLATE_LIMITS.itemTemplates).map((row) => {
            const t = toWorkItemTemplateData(row);
            return {
                name: t.name,
                title: t.title,
                description: t.description,
                typeName: t.typeId ? (typeName.get(t.typeId) ?? null) : null,
                priority: t.priority,
                labelNames: names(t.labelIds),
                dueInDays: t.dueInDays,
                ...counted(t),
                subItems: t.subItems.slice(0, TEMPLATE_LIMITS.subItems),
            };
        }),
        items,
        // The project's rules for the live fields the template carries (A10b).
        fieldSetEntries: rules.flatMap((r) => {
            const fieldName = carried.find((f) => f.id === r.customFieldId)?.name;
            const ofType = typeName.get(r.typeId);
            return fieldName && ofType && r.requirement !== 'OPTIONAL' ? [{ typeName: ofType, fieldName, requirement: r.requirement }] : [];
        }),
        // The project's due date as an offset from today (A14; Islestone's decision 188).
        projectDueInDays: offset(projectDueDate),
        // The project's live checklists, their current versions (A33a).
        checklists,
    });
}

export async function saveProjectAsTemplate(
    ctx: RequestContext,
    input: { fromProjectId: string; name: string; includeItems?: boolean; confirmPrivate?: boolean },
): Promise<ProjectTemplateSummary> {
    await assertCanManageProjectTemplates(ctx);
    const name = cleanName(input.name);
    return runInPmContext(ctx, async (db) => {
        const project = await ProjectRepository.getVisible(db, ctx, await visibleProjects(ctx, db), input.fromProjectId);
        if (!project) throw notFound('Project not found');
        // 8.4d: a template is the workspace's, and so is what it carries out of a private project: its structure, and its items' titles and texts when they are asked for. Whoever saves it says so once more.
        if (!input.confirmPrivate && !(await isOpenProject(db, ctx.tenantId, project.id))) {
            throw new ConflictError('This project is private. Everybody who can make a project will see what the template holds. Confirm it to go on.', { reason: 'TEMPLATE_OF_PRIVATE_PROJECT' });
        }
        // Saves and renames take turns (the name and the order).
        await ProjectTemplateRepository.lockSaves(db, ctx);
        if (await ProjectTemplateRepository.nameTaken(db, ctx, name)) nameTaken(name);
        const content = ProjectTemplateContentSchema.parse(await captureProject(db, ctx, project.id, input.includeItems ?? false, project.dueDate));
        const contentJson = JSON.stringify(content);
        if (Buffer.byteLength(contentJson, 'utf8') > TEMPLATE_LIMITS.contentBytes) {
            throw new ConflictError('This project holds too much to save as a template. Save it without its items.', { reason: 'TEMPLATE_TOO_LARGE' });
        }
        const sortKey = keyBetween(await ProjectTemplateRepository.lastSortKey(db, ctx), null);
        const row = await ProjectTemplateRepository.create(db, ctx, { name, contentJson, sortKey });
        const counts = countsOf(content);
        await logEvent(db, ctx, {
            action: 'PROJECT_TEMPLATE_CREATED',
            entityType: 'ProjectTemplate',
            entityId: row.id,
            details: `Saved project ${project.keyPrefix} as the template ${name}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'ProjectTemplate', operation: 'created', summary: 'PROJECT_TEMPLATE_CREATED' },
            metadata: { fromProjectId: project.id, includeItems: input.includeItems ?? false, ...counts },
        });
        return { id: row.id, name: row.name, archived: false, createdAt: row.createdAt.toISOString(), counts };
    });
}

export async function updateProjectTemplate(ctx: RequestContext, id: string, input: { name?: string; archived?: boolean }): Promise<ProjectTemplateSummary> {
    await assertCanManageProjectTemplates(ctx, id);
    return runInPmContext(ctx, async (db) => {
        await ProjectTemplateRepository.lockSaves(db, ctx);
        const row = await ProjectTemplateRepository.getById(db, ctx, id);
        if (!row) throw notFound('Template not found');
        const data: { name?: string; archivedAt?: Date | null } = {};
        if (input.name !== undefined) {
            const name = cleanName(input.name);
            if (name !== row.name) {
                if (await ProjectTemplateRepository.nameTaken(db, ctx, name, row.id)) nameTaken(name);
                data.name = name;
            }
        }
        if (input.archived !== undefined && input.archived !== (row.archivedAt !== null)) data.archivedAt = input.archived ? new Date() : null;
        const changedFields = Object.keys(data);
        if (changedFields.length > 0) {
            await ProjectTemplateRepository.update(db, ctx, row.id, data);
            await logEvent(db, ctx, {
                action:
                    changedFields.length === 1 && data.archivedAt !== undefined
                        ? data.archivedAt
                            ? 'PROJECT_TEMPLATE_ARCHIVED'
                            : 'PROJECT_TEMPLATE_RESTORED'
                        : 'PROJECT_TEMPLATE_UPDATED',
                entityType: 'ProjectTemplate',
                entityId: row.id,
                details: `Changed project template ${data.name ?? row.name}`,
                detailsJson: { category: 'entity_lifecycle', entityName: 'ProjectTemplate', operation: 'updated', changedFields },
                metadata: { changedFields },
            });
        }
        const after = (await ProjectTemplateRepository.getById(db, ctx, row.id))!;
        return { id: after.id, name: after.name, archived: after.archivedAt !== null, createdAt: after.createdAt.toISOString() };
    });
}

export async function deleteProjectTemplate(ctx: RequestContext, id: string): Promise<{ deleted: true }> {
    await assertCanManageProjectTemplates(ctx, id);
    return runInPmContext(ctx, async (db) => {
        const row = await ProjectTemplateRepository.getById(db, ctx, id);
        if (!row) throw notFound('Template not found');
        await ProjectTemplateRepository.delete(db, ctx, row.id);
        await logEvent(db, ctx, {
            action: 'PROJECT_TEMPLATE_DELETED',
            entityType: 'ProjectTemplate',
            entityId: row.id,
            details: `Deleted project template ${row.name}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'ProjectTemplate', operation: 'deleted', summary: 'PROJECT_TEMPLATE_DELETED' },
        });
        return { deleted: true as const };
    });
}

// ─── Use (inside createProject's transaction) ──────────────────────────────

export interface AppliedTemplate {
    projectTemplateId: string;
    counts: { customFields: number; milestones: number; itemTemplates: number; items: number; checklists: number };
    /** What the content named that the workspace does not hold (`type:<name>`, `label:<name>`, `field:<name>`, …). */
    skipped: string[];
    /** The project's due date the template gave it (A14); absent when it gave none or the request named one. */
    projectDueDate?: Date;
}

/**
 * Apply a project template to the project just created, in the create's
 * transaction: a failure part-way leaves no project. Using a template takes
 * `pm_projects.create`, which the create asked.
 */
export async function applyProjectTemplateInTx(
    db: PrismaTx,
    ctx: RequestContext,
    project: { id: string; teamId: string; keyPrefix: string; dueDateNamed?: boolean },
    templateId: string,
): Promise<AppliedTemplate> {
    const template = await ProjectTemplateRepository.getById(db, ctx, templateId);
    if (!template) throw notFound('Template not found');
    if (template.archivedAt) throw new ConflictError(`The template ${template.name} is archived.`, { reason: 'TEMPLATE_ARCHIVED' });
    const content = parseContent(template.contentJson);
    const on = cycleToday();
    const skipped: string[] = [];
    const say = await auditWords(db, ctx, project.id);
    const audit = (action: string, entityType: string, entityId: string, details: string) =>
        logEvent(db, ctx, {
            action,
            entityType,
            entityId,
            details,
            detailsJson: { category: 'entity_lifecycle', entityName: entityType, operation: 'created', summary: action },
            metadata: { projectId: project.id, projectTemplateId: template.id },
        });

    const [types, labels, teamUnit] = await Promise.all([
        WorkItemTypeRepository.list(db, ctx),
        LabelRepository.list(db, ctx, { teamId: project.teamId }),
        TeamRepository.estimateUnitOf(db, ctx, project.teamId),
    ]);
    // The new project's team's estimate unit (A19a; Islestone's decision 258):
    // an estimate in another unit, or for a team that does not estimate, is
    // skipped and named.
    const estimateUnit = teamUnit ?? null;
    const typeByName = new Map(types.map((t) => [t.name, t.id]));
    const labelByName = labelsByName(labels);
    const fallbackTypeId = types[0]?.id;
    if (!fallbackTypeId) throw new ConflictError('The workspace has no live work item type.', { reason: 'NO_WORK_ITEM_TYPE' });
    const typeOf = (name: string | null): string => {
        if (name && typeByName.has(name)) return typeByName.get(name)!;
        if (name) skipped.push(`type:${name}`);
        return fallbackTypeId;
    };
    const labelsOf = (names: readonly string[]): string[] => {
        const out: string[] = [];
        for (const n of names) {
            const label = labelByName.get(n);
            if (label) out.push(label.id);
            else skipped.push(`label:${n}`);
        }
        return [...new Set(out)];
    };
    const counts = { customFields: 0, milestones: 0, itemTemplates: 0, items: 0, checklists: 0 };

    // Custom fields and their options.
    let fieldKey: string | null = null;
    const fieldIdByName = new Map<string, string>();
    for (const f of content.customFields) {
        if (!f.name || fieldIdByName.has(f.name)) {
            skipped.push(`field:${f.name}`);
            continue;
        }
        fieldKey = keyBetween(fieldKey, null);
        let optionKey: string | null = null;
        const seen = new Set<string>();
        const options = f.options.flatMap((o) => {
            if (!o.name || seen.has(o.name)) return [];
            seen.add(o.name);
            optionKey = keyBetween(optionKey, null);
            return [{ name: o.name, color: o.color, sortKey: optionKey }];
        });
        // guardrail-allow: n+1 — a template's fields, at most TEMPLATE_LIMITS.fields (50).
        const field = await CustomFieldRepository.createField(db, ctx, { projectId: project.id, name: f.name, type: f.type, sortKey: fieldKey, options });
        fieldIdByName.set(f.name, field.id);
        await audit('CUSTOM_FIELD_CREATED', 'CustomField', field.id, `Created field ${say(f.name)} in ${project.keyPrefix} from a template`);
        counts.customFields++;
    }

    // The fields' rules per type (A10b), by name: a type the workspace no
    // longer has, or a field the template does not carry, is skipped and named.
    const rules: Array<{ typeId: string; projectId: string; customFieldId: string; requirement: 'REQUIRED' | 'HIDDEN' }> = [];
    const ruled = new Set<string>();
    for (const r of content.fieldSetEntries ?? []) {
        const typeId = typeByName.get(r.typeName);
        const customFieldId = fieldIdByName.get(r.fieldName);
        if (!typeId || !customFieldId) {
            skipped.push(`fieldRule:${r.typeName}/${r.fieldName}`);
            continue;
        }
        const pair = `${typeId}:${customFieldId}`;
        if (ruled.has(pair)) continue;
        ruled.add(pair);
        rules.push({ typeId, projectId: project.id, customFieldId, requirement: r.requirement });
    }
    if (rules.length > 0) {
        await FieldSetRepository.createMany(db, ctx, rules);
        await audit('WORK_ITEM_TYPE_FIELD_SET', 'Project', project.id, `Set ${rules.length} field rule(s) in ${project.keyPrefix} from a template`);
    }

    // The project's due date, dated from today (A14; Islestone's decision 188), unless the request named one.
    let projectDueDate: Date | undefined;
    if (!project.dueDateNamed && content.projectDueInDays !== undefined && content.projectDueInDays !== null) {
        projectDueDate = addDays(on, content.projectDueInDays);
        await ProjectRepository.setDueDateAtCreate(db, ctx, project.id, projectDueDate);
    }

    // Milestones, dated from today.
    let milestoneKey: string | null = null;
    const milestoneIds: Array<string | null> = [];
    const milestoneByName = new Map<string, string>();
    for (const m of content.milestones) {
        const existing = milestoneByName.get(m.name);
        if (existing || !m.name) {
            if (!existing) skipped.push(`milestone:${m.name}`);
            milestoneIds.push(existing ?? null);
            continue;
        }
        milestoneKey = keyBetween(milestoneKey, null);
        const dueDate = m.dueInDays !== null ? addDays(on, m.dueInDays) : null;
        // guardrail-allow: n+1 — a template's milestones, at most TEMPLATE_LIMITS.milestones (50).
        const row = await MilestoneRepository.create(db, ctx, { projectId: project.id, name: m.name, dueDate, sortKey: milestoneKey });
        await audit('MILESTONE_CREATED', 'Milestone', row.id, `Created milestone ${say(m.name)} in ${project.keyPrefix} from a template`);
        milestoneByName.set(m.name, row.id);
        milestoneIds.push(row.id);
        counts.milestones++;
    }

    // Item templates. One keeps its estimate only in the team's unit.
    const templateEstimateFor = (t: Partial<EstimateColumns>): EstimateColumns => {
        const value = countedEstimate(estimateUnit, t);
        if (value === null && ((t.estimatePoints ?? null) !== null || (t.estimateMinutes ?? null) !== null)) skipped.push('estimate:unit');
        return { estimatePoints: null, estimateMinutes: null, ...(value !== null && estimateUnit ? { [estimateColumnOf(estimateUnit)]: value } : {}) };
    };
    let templateKey: string | null = null;
    const templateNames = new Set<string>();
    for (const t of content.itemTemplates) {
        if (!t.name || templateNames.has(t.name)) {
            skipped.push(`itemTemplate:${t.name}`);
            continue;
        }
        templateNames.add(t.name);
        templateKey = keyBetween(templateKey, null);
        // A string converted, a document checked again; never mentioning.
        const text = itemTextFromInput(t.description, { field: 'description', mentions: NO_MENTIONS });
        // guardrail-allow: n+1 — a template's item templates, at most TEMPLATE_LIMITS.itemTemplates (50).
        const row = await WorkItemTemplateRepository.create(db, ctx, {
            projectId: project.id,
            name: t.name,
            title: t.title,
            description: text?.plainText ?? null,
            descriptionJson: text?.json ?? null,
            typeId: t.typeName ? typeOf(t.typeName) : null,
            priority: t.priority as WorkItemPriority,
            assigneeId: null,
            dueInDays: t.dueInDays,
            ...templateEstimateFor(t),
            customFieldValuesJson: Prisma.DbNull,
            subItemsJson: t.subItems.length ? t.subItems : Prisma.DbNull,
            sortKey: templateKey,
            labelIds: labelsOf(t.labelNames),
        });
        await audit('ITEM_TEMPLATE_CREATED', 'WorkItemTemplate', row.id, `Created item template ${say(t.name)} in ${project.keyPrefix} from a template`);
        counts.itemTemplates++;
    }

    // Starter items and their sub-items, through the one projection; each
    // type's field set is read once (the rules above included).
    const starterTypes = [...new Set(content.items.map((i) => (i.typeName ? (typeByName.get(i.typeName) ?? fallbackTypeId) : fallbackTypeId)))];
    const fieldSets = await loadFieldSets(db, ctx, starterTypes, project.id, estimateUnit);
    const use = { today: on, usableLabelIds: new Set([...labelByName.values()].map((l) => l.id)), activeMemberIds: new Set<string>(), liveFields: new Map(), estimateUnit };
    for (const item of content.items) {
        const typeId = typeOf(item.typeName);
        const projected = templateToCreateInput(
            {
                templateId: null,
                title: item.title,
                description: item.description,
                typeId,
                priority: item.priority as WorkItemPriority,
                labelIds: labelsOf(item.labelNames),
                assigneeId: null,
                dueInDays: item.dueInDays,
                estimatePoints: item.estimatePoints ?? null,
                estimateMinutes: item.estimateMinutes ?? null,
                milestoneId: item.milestoneIndex !== null ? (milestoneIds[item.milestoneIndex] ?? null) : null,
                customFields: {},
                subItems: item.subItems,
            },
            {},
            use,
        );
        // guardrail-allow: n+1 — a template's starter items, at most TEMPLATE_LIMITS.items (200), each numbered in order.
        const made = await insertTemplateItemInTx(
            db,
            ctx,
            project,
            {
                parentId: null,
                typeId,
                title: projected.title,
                description: projected.description,
                priority: projected.priority,
                labelIds: projected.labelIds,
                dueDate: projected.dueDate,
                milestoneId: projected.milestoneId,
                estimatePoints: projected.estimatePoints,
                estimateMinutes: projected.estimateMinutes,
                templateId: null,
                projectTemplateId: template.id,
                fromOutside: cameFromOutside(item),
            },
            fieldSets.get(typeId),
        );
        skipped.push(...projected.skipped.filter((k) => k === 'estimate:unit'), ...made.skipped);
        counts.items++;
        for (const sub of projected.subItems) {
            // guardrail-allow: n+1 — a starter item's sub-items, at most TEMPLATE_LIMITS.subItems (50).
            const madeSub = await insertTemplateItemInTx(
                db,
                ctx,
                project,
                { parentId: made.row.id, typeId, title: sub.title, milestoneId: made.row.milestoneId, templateId: null, projectTemplateId: template.id, fromOutside: cameFromOutside(sub) },
                fieldSets.get(typeId),
            );
            skipped.push(...madeSub.skipped);
            counts.items++;
        }
    }
    // The project's checklists (A33a), each its version 1.
    counts.checklists = await applyTemplateChecklistsInTx(db, ctx, project.id, template.id, content.checklists ?? [], types, skipped);
    return { projectTemplateId: template.id, counts, skipped: [...new Set(skipped)], ...(projectDueDate ? { projectDueDate } : {}) };
}
