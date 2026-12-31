/**
 * Request schemas for the PM module's item templates (Islestone module A7c1;
 * Islestone's `src/lib/schemas/template.ts`, same licensor): a name, and what
 * a new item starts from: title, description, type, priority, labels,
 * assignee, "due in N days", an estimate (A19a), custom-field values (as on a
 * create) and sub-items (titles); and (A7c2) a project template's content document and its requests. Every body
 * is strict.
 */
import { z } from 'zod';

import { CustomFieldValuesInputSchema } from './custom-field.schemas';
import { CUSTOM_FIELD_TYPES } from '@/lib/pm/work-items/custom-fields';
import { EstimateMinutesSchema, EstimatePointsSchema, WORK_ITEM_PRIORITIES, itemTextInputSchema } from './work-item.schemas';
import {
    CHECKLIST_CHECKS_MAX,
    CHECKLIST_CHECK_TITLE_MAX,
    CHECKLIST_DESCRIPTION_MAX,
    CHECKLIST_GUIDANCE_MAX,
    CHECKLIST_NAME_MAX,
    CHECKLIST_SECTIONS_MAX,
    CHECKLIST_SECTION_TITLE_MAX,
} from '@/lib/pm/checklists/types';
import { TEMPLATE_LIMITS } from '@/lib/pm/work-items/templates';

export { TEMPLATE_LIMITS };

const Id = z.string().min(1).max(64);
const Name = z.string().min(1).max(TEMPLATE_LIMITS.nameLength);
const Title = z.string().min(1).max(TEMPLATE_LIMITS.titleLength);
/** A document, or a plain string accepted for good (Islestone's decision 371). */
const Description = itemTextInputSchema(TEMPLATE_LIMITS.descriptionLength);
const DueInDays = z.number().int().min(0).max(TEMPLATE_LIMITS.dueInDaysMax);
const SubItems = z.array(z.object({ title: Title }).strict()).max(TEMPLATE_LIMITS.subItems);
const Position = z
    .object({ afterId: Id.optional(), beforeId: Id.optional() })
    .strict()
    .refine((p) => (p.afterId === undefined) !== (p.beforeId === undefined), 'Give exactly one of afterId and beforeId.');

export const CreateWorkItemTemplateSchema = z
    .object({
        name: Name,
        title: Title,
        description: Description.nullish(),
        typeId: Id.nullish(),
        priority: z.enum(WORK_ITEM_PRIORITIES).optional(),
        labelIds: z.array(Id).max(50).optional(),
        assigneeId: Id.nullish(),
        dueInDays: DueInDays.nullish(),
        /** The new item's estimate (A19a), in the column of the project's team's unit. */
        estimatePoints: EstimatePointsSchema.nullish(),
        estimateMinutes: EstimateMinutesSchema.nullish(),
        customFields: CustomFieldValuesInputSchema.optional(),
        subItems: SubItems.optional(),
    })
    .strict();

export const UpdateWorkItemTemplateSchema = z
    .object({
        name: Name.optional(),
        title: Title.optional(),
        description: Description.nullable().optional(),
        typeId: Id.nullable().optional(),
        priority: z.enum(WORK_ITEM_PRIORITIES).optional(),
        labelIds: z.array(Id).max(50).optional(),
        assigneeId: Id.nullable().optional(),
        dueInDays: DueInDays.nullable().optional(),
        estimatePoints: EstimatePointsSchema.nullable().optional(),
        estimateMinutes: EstimateMinutesSchema.nullable().optional(),
        customFields: CustomFieldValuesInputSchema.optional(),
        subItems: SubItems.optional(),
        archived: z.boolean().optional(),
        position: Position.optional(),
    })
    .strict()
    .refine((b) => Object.keys(b).length > 0, 'Give something to change.');


// ─── Project templates (A7c2) ─────────────────────────────────────────────

/** A text in a content document: an item-text document, or a plain string read by its lines. */
const ContentText = z.union([z.string().max(TEMPLATE_LIMITS.descriptionLength), z.record(z.string(), z.unknown())]);

/**
 * Whether the item it was taken from says that its words came from outside
 * (6.3e2). Content saved before the question has none, and then nobody knows:
 * what is made of it counts as from outside.
 */
const FromOutside = z.boolean().optional();

const ContentItemBase = {
    title: Title,
    description: ContentText.nullable(),
    typeName: Name.nullable(),
    priority: z.enum(WORK_ITEM_PRIORITIES),
    labelNames: z.array(Name).max(50),
    dueInDays: DueInDays.nullable(),
    /**
     * The item's estimate (A19a; Islestone's decision 258). Optional: content
     * saved before has none. Used in a project whose team does not estimate,
     * or in the other unit, it is skipped as `estimate:unit`.
     */
    estimatePoints: EstimatePointsSchema.nullable().optional(),
    estimateMinutes: EstimateMinutesSchema.nullable().optional(),
    subItems: z.array(z.object({ title: Title, fromOutside: FromOutside }).strict()).max(TEMPLATE_LIMITS.subItems),
    fromOutside: FromOutside,
};

/**
 * A project's checklist in a template (A33a; Islestone's 4.5a, its rule 13): its
 * current version's content by value, its failure items' types and its default
 * recipient list by name (a workspace list only; a project's own is not
 * carried). Applied as the new project's checklist, version 1.
 */
const ContentChecklist = z
    .object({
        name: z.string().min(1).max(CHECKLIST_NAME_MAX),
        description: z.string().max(CHECKLIST_DESCRIPTION_MAX).nullable(),
        recipientListName: z.string().min(1).max(200).nullable(),
        sections: z
            .array(
                z
                    .object({
                        title: z.string().min(1).max(CHECKLIST_SECTION_TITLE_MAX),
                        signOffRequired: z.boolean(),
                        checks: z
                            .array(
                                z
                                    .object({
                                        title: z.string().min(1).max(CHECKLIST_CHECK_TITLE_MAX),
                                        guidance: z.string().max(CHECKLIST_GUIDANCE_MAX).nullable(),
                                        evidenceRequired: z.boolean(),
                                        failNeedsWorkItem: z.boolean(),
                                        notApplicableAllowed: z.boolean(),
                                        workItemTypeName: Name.nullable(),
                                    })
                                    .strict(),
                            )
                            .max(CHECKLIST_CHECKS_MAX),
                    })
                    .strict(),
            )
            .max(CHECKLIST_SECTIONS_MAX),
    })
    .strict();

export type ProjectTemplateChecklist = z.infer<typeof ContentChecklist>;

/**
 * A project template's content (Islestone's `ProjectTemplateContentSchema`,
 * version 1 here): custom fields with options, milestones with their offsets,
 * item templates and starter items with sub-items. Types and labels are
 * named, never referenced; people are not carried. The fields' rules per type
 * (A10b), the project's due date (A14), the items' estimates (A19a) and the
 * project's checklists (A33a) are optional members, so a document saved before
 * them still reads.
 */
export const ProjectTemplateContentSchema = z
    .object({
        version: z.literal(1),
        customFields: z
            .array(
                z
                    .object({
                        name: Name,
                        type: z.enum(CUSTOM_FIELD_TYPES),
                        options: z.array(z.object({ name: Name, color: z.string().max(32).nullable() }).strict()).max(TEMPLATE_LIMITS.options),
                    })
                    .strict(),
            )
            .max(TEMPLATE_LIMITS.fields),
        milestones: z.array(z.object({ name: Name, dueInDays: DueInDays.nullable() }).strict()).max(TEMPLATE_LIMITS.milestones),
        itemTemplates: z.array(z.object({ name: Name, ...ContentItemBase }).strict()).max(TEMPLATE_LIMITS.itemTemplates),
        items: z
            .array(z.object({ ...ContentItemBase, milestoneIndex: z.number().int().min(0).max(TEMPLATE_LIMITS.milestones - 1).nullable() }).strict())
            .max(TEMPLATE_LIMITS.items),
        /** The project's custom-field rules, by type and field name; OPTIONAL is no row. */
        fieldSetEntries: z
            .array(z.object({ typeName: Name, fieldName: Name, requirement: z.enum(['REQUIRED', 'HIDDEN']) }).strict())
            .max(TEMPLATE_LIMITS.fields * 20)
            .optional(),
        /**
         * The project's due date as days from creation (A14; Islestone's
         * decision 188). Optional: content saved before has none, and `null`
         * is a project without one.
         */
        projectDueInDays: DueInDays.nullable().optional(),
        /** The project's checklists (A33a; Islestone's rule 13): optional, content saved before has none. */
        checklists: z.array(ContentChecklist).max(TEMPLATE_LIMITS.checklists).optional(),
    })
    .strict()
    .refine((c) => c.items.every((i) => i.milestoneIndex === null || i.milestoneIndex < c.milestones.length), 'A starter item names a milestone the template does not hold.');

export type ProjectTemplateContent = z.infer<typeof ProjectTemplateContentSchema>;

/** "Save as template": a project of the workspace, a name, and whether its open items come too. */
export const SaveProjectTemplateSchema = z
    .object({
        fromProjectId: Id,
        name: Name,
        includeItems: z.boolean().optional(),
        /** Of a private project: whoever saves it was told that the template is the whole workspace's (409 `TEMPLATE_OF_PRIVATE_PROJECT`), and wants it (8.4d). */
        confirmPrivate: z.boolean().optional(),
    })
    .strict();

export const UpdateProjectTemplateSchema = z
    .object({ name: Name.optional(), archived: z.boolean().optional() })
    .strict()
    .refine((b) => b.name !== undefined || b.archived !== undefined, 'Give something to change.');
