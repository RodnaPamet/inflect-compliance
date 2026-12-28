/**
 * Request schemas for the PM module's teams, workflow states, projects, work
 * item types and labels (Islestone module A2; Islestone's
 * `src/lib/schemas/work-config.ts`, same licensor; the field-set rules joined
 * with A10b, a project's due date with A14 and a team's estimate unit with
 * A19a; initiatives arrive with their area). Every body is strict: a field the
 * route does not take is a 400.
 */
import { z } from 'zod';

import { WORKFLOW_STATE_CATEGORIES } from '@/app-layer/domain/pm/workflow-state';
import { COLOR_PATTERN, WORK_ITEM_TYPE_ICONS } from '@/app-layer/domain/pm/work-item-type-icons';
import { PEOPLE_OF_MANY_MAX, PROJECT_PEOPLE_MAX } from '@/lib/pm/projects/access';
import { SAMPLE_LANGUAGES } from '@/lib/pm/sample/plan';
import { ESTIMATE_UNITS } from '@/lib/pm/work-items/estimate';
import { CONFIGURABLE_BUILT_IN_FIELDS, FIELD_REQUIREMENTS } from '@/lib/pm/work-items/field-sets';

import { DateOnly } from './date-only.schemas';

const Id = z.string().min(1).max(64);
const Name = z.string().trim().min(1).max(100);
const Color = z.string().regex(COLOR_PATTERN, 'A colour is a token name or #RRGGBB.');

/** "After this row" or "before this row", never both. */
export const PositionSchema = z
    .object({ afterId: Id.optional(), beforeId: Id.optional() })
    .strict()
    .refine((p) => !(p.afterId && p.beforeId), 'Give either afterId or beforeId, not both.');

export const CreateTeamSchema = z.object({ name: Name }).strict();
/** Rename a team, set its estimate unit (A19a; `null` stops estimating), or both. Changing the unit moves no value. */
export const UpdateTeamSchema = z
    .object({ name: Name.optional(), estimateUnit: z.enum(ESTIMATE_UNITS).nullable().optional() })
    .strict()
    .refine((b) => b.name !== undefined || b.estimateUnit !== undefined, 'Give a name or an estimate unit.');

export const CreateWorkflowStateSchema = z
    .object({ name: Name, category: z.enum(WORKFLOW_STATE_CATEGORIES), isDefault: z.boolean().optional(), position: PositionSchema.optional() })
    .strict();

/** `category` is refused by name: a state's category never changes. */
export const UpdateWorkflowStateSchema = z
    .object({ name: Name.optional(), isDefault: z.literal(true).optional(), archived: z.boolean().optional(), position: PositionSchema.optional() })
    .strict();

export const DeleteWorkflowStateSchema = z.object({ moveToStateId: Id.optional() }).strict();

const KeyPrefix = z.string().trim().min(2).max(10);

/** A project, optionally from a project template of the workspace (A7c2), with a due date (A14) and private to the people named (8.4d). */
export const CreateProjectSchema = z
    .object({
        teamId: Id,
        name: Name,
        keyPrefix: KeyPrefix,
        templateId: Id.optional(),
        dueDate: DateOnly.nullable().optional(),
        initiativeId: Id.nullable().optional(),
        isPrivate: z.boolean().optional(),
        userIds: z.array(Id).max(PROJECT_PEOPLE_MAX).optional(),
    })
    .strict()
    .refine((p) => p.isPrivate || p.userIds === undefined, 'People are named for a private project alone.');
export const UpdateProjectSchema = z
    .object({ name: Name.optional(), keyPrefix: KeyPrefix.optional(), teamId: Id.optional(), dueDate: DateOnly.nullable().optional() })
    .strict();
/** The language the sample project is written in (8.2): the one the person reads the product in. */
export const SampleProjectSchema = z.object({ language: z.enum(SAMPLE_LANGUAGES) }).strict();
export const ArchiveProjectSchema = z.object({ archived: z.boolean() }).strict();
/** The project's monthly token budget for agents' runs (6.3f): `null` is none, 0 is no runs. The usecase holds the bounds. */
export const ProjectTokenBudgetSchema = z.object({ budget: z.number().int().nullable() }).strict();
export const ListProjectsQuery = z
    .object({ teamId: Id.optional(), includeArchived: z.enum(['true', 'false']).optional() })
    .strict()
    .transform((q) => ({ teamId: q.teamId, includeArchived: q.includeArchived === 'true' }));

export const CreateWorkItemTypeSchema = z.object({ name: Name, icon: z.enum(WORK_ITEM_TYPE_ICONS).nullish(), color: Color.nullish() }).strict();
/** "Add the Question type" (A10c): another name when Question is taken. */
export const AddQuestionTypeSchema = z.object({ name: Name.optional() }).strict();
export const UpdateWorkItemTypeSchema = z
    .object({
        name: Name.optional(),
        icon: z.enum(WORK_ITEM_TYPE_ICONS).nullable().optional(),
        color: Color.nullable().optional(),
        archived: z.boolean().optional(),
        position: PositionSchema.optional(),
    })
    .strict();

/** One built-in field's rule for a type (A10b). The usecase refuses REQUIRED for the answer. */
export const SetTypeFieldSchema = z.object({ field: z.enum(CONFIGURABLE_BUILT_IN_FIELDS), requirement: z.enum(FIELD_REQUIREMENTS) }).strict();

/** One custom field's rule for a type, in the field's project (A10b). */
export const SetProjectTypeFieldSchema = z.object({ typeId: Id, customFieldId: Id, requirement: z.enum(FIELD_REQUIREMENTS) }).strict();

export const CreateLabelSchema = z.object({ name: Name, teamId: Id.nullish(), color: Color.nullish() }).strict();
export const UpdateLabelSchema = z.object({ name: Name.optional(), color: Color.nullable().optional() }).strict();

/** `?includeArchived=true` on a list. */
export const IncludeArchivedQuery = z
    .object({ includeArchived: z.enum(['true', 'false']).optional() })
    .strict()
    .transform((q) => ({ includeArchived: q.includeArchived === 'true' }));

/** `?teamId=` on the labels list. */
export const ListLabelsQuery = z.object({ teamId: Id.optional() }).strict();

/** `?projectId=` on the picker's members (8.4a): those who see that project, or every one of several (8.4d: one person for items of many projects). */
export const ListMembersQuery = z.object({ projectId: z.string().min(1).transform((ids) => ids.split(',')).pipe(z.array(Id).min(1).max(PEOPLE_OF_MANY_MAX)).optional() }).strict();
