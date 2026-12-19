/**
 * Request schemas for the PM module's item templates (Islestone module A7c1;
 * Islestone's `src/lib/schemas/template.ts`, same licensor, without the
 * estimate, which arrives with A13): a name, and what a new item starts
 * from: title, description, type, priority, labels, assignee, "due in N
 * days", custom-field values (as on a create) and sub-items (titles).
 * Project templates arrive with A7c2. Every body is strict.
 */
import { z } from 'zod';

import { CustomFieldValuesInputSchema } from './custom-field.schemas';
import { WORK_ITEM_PRIORITIES, itemTextInputSchema } from './work-item.schemas';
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
        customFields: CustomFieldValuesInputSchema.optional(),
        subItems: SubItems.optional(),
        archived: z.boolean().optional(),
        position: Position.optional(),
    })
    .strict()
    .refine((b) => Object.keys(b).length > 0, 'Give something to change.');
