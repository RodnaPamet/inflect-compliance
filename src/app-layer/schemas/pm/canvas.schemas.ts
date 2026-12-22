/**
 * Request schemas for work items on a canvas (Islestone module A30a;
 * Islestone's `src/lib/schemas/canvas.ts`, sub-phase 4.2c, same licensor; its
 * owner decision 393). The usecase sanitises each title and checks the rest as
 * a create does.
 */
import { z } from 'zod';

import { shapeId } from '@/lib/pm/canvas/schema';
import { CANVAS_CREATE_ITEMS_MAX, CANVAS_ITEM_TITLE_MAX } from '@/lib/pm/canvas/work-items';

import { CustomFieldValuesInputSchema } from './custom-field.schemas';
import { DateOnly, EstimateMinutesSchema, EstimatePointsSchema, WORK_ITEM_PRIORITIES } from './work-item.schemas';

const Id = z.string().min(1).max(64);

/** `POST /pm/pages/:pageId/canvas/work-items`: the project, the type and the fields every row shares, then one row a shape. */
export const CreateCanvasWorkItemsSchema = z
    .object({
        projectId: Id,
        typeId: Id,
        stateId: Id.optional(),
        priority: z.enum(WORK_ITEM_PRIORITIES).optional(),
        assigneeId: Id.nullish(),
        labelIds: z.array(Id).max(50).optional(),
        startDate: DateOnly.nullish(),
        dueDate: DateOnly.nullish(),
        customFields: CustomFieldValuesInputSchema.optional(),
        cycleId: Id.nullish(),
        milestoneId: Id.nullish(),
        /** Naming a goal also asks `pm_goals.view`. */
        goalId: Id.nullish(),
        estimatePoints: EstimatePointsSchema.nullish(),
        estimateMinutes: EstimateMinutesSchema.nullish(),
        waitingOnUserId: Id.nullish(),
        items: z
            .array(z.object({ shapeId, title: z.string().max(CANVAS_ITEM_TITLE_MAX * 4) }).strict())
            .min(1)
            .max(CANVAS_CREATE_ITEMS_MAX),
    })
    .strict();

export type CreateCanvasWorkItemsInput = z.infer<typeof CreateCanvasWorkItemsSchema>;
