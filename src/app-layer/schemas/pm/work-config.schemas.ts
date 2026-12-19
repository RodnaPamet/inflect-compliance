/**
 * Request schemas for the PM module's teams, workflow states, projects, work
 * item types and labels (Islestone module A2; Islestone's
 * `src/lib/schemas/work-config.ts`, same licensor; estimate units, due dates,
 * templates, initiatives and field sets arrive with their areas). Every body
 * is strict: a field the route does not take is a 400.
 */
import { z } from 'zod';

import { WORKFLOW_STATE_CATEGORIES } from '@/app-layer/domain/pm/workflow-state';
import { COLOR_PATTERN, WORK_ITEM_TYPE_ICONS } from '@/app-layer/domain/pm/work-item-type-icons';

const Id = z.string().min(1).max(64);
const Name = z.string().trim().min(1).max(100);
const Color = z.string().regex(COLOR_PATTERN, 'A colour is a token name or #RRGGBB.');

/** "After this row" or "before this row", never both. */
export const PositionSchema = z
    .object({ afterId: Id.optional(), beforeId: Id.optional() })
    .strict()
    .refine((p) => !(p.afterId && p.beforeId), 'Give either afterId or beforeId, not both.');

export const CreateTeamSchema = z.object({ name: Name }).strict();
export const UpdateTeamSchema = z.object({ name: Name }).strict();

export const CreateWorkflowStateSchema = z
    .object({ name: Name, category: z.enum(WORKFLOW_STATE_CATEGORIES), isDefault: z.boolean().optional(), position: PositionSchema.optional() })
    .strict();

/** `category` is refused by name: a state's category never changes. */
export const UpdateWorkflowStateSchema = z
    .object({ name: Name.optional(), isDefault: z.literal(true).optional(), archived: z.boolean().optional(), position: PositionSchema.optional() })
    .strict();

export const DeleteWorkflowStateSchema = z.object({ moveToStateId: Id.optional() }).strict();

const KeyPrefix = z.string().trim().min(2).max(10);

/** A project, optionally from a project template of the workspace (A7c2). */
export const CreateProjectSchema = z.object({ teamId: Id, name: Name, keyPrefix: KeyPrefix, templateId: Id.optional() }).strict();
export const UpdateProjectSchema = z.object({ name: Name.optional(), keyPrefix: KeyPrefix.optional(), teamId: Id.optional() }).strict();
export const ArchiveProjectSchema = z.object({ archived: z.boolean() }).strict();
export const ListProjectsQuery = z
    .object({ teamId: Id.optional(), includeArchived: z.enum(['true', 'false']).optional() })
    .strict()
    .transform((q) => ({ teamId: q.teamId, includeArchived: q.includeArchived === 'true' }));

export const CreateWorkItemTypeSchema = z.object({ name: Name, icon: z.enum(WORK_ITEM_TYPE_ICONS).nullish(), color: Color.nullish() }).strict();
export const UpdateWorkItemTypeSchema = z
    .object({
        name: Name.optional(),
        icon: z.enum(WORK_ITEM_TYPE_ICONS).nullable().optional(),
        color: Color.nullable().optional(),
        archived: z.boolean().optional(),
        position: PositionSchema.optional(),
    })
    .strict();

export const CreateLabelSchema = z.object({ name: Name, teamId: Id.nullish(), color: Color.nullish() }).strict();
export const UpdateLabelSchema = z.object({ name: Name.optional(), color: Color.nullable().optional() }).strict();

/** `?includeArchived=true` on a list. */
export const IncludeArchivedQuery = z
    .object({ includeArchived: z.enum(['true', 'false']).optional() })
    .strict()
    .transform((q) => ({ includeArchived: q.includeArchived === 'true' }));

/** `?teamId=` on the labels list. */
export const ListLabelsQuery = z.object({ teamId: Id.optional() }).strict();
