/**
 * Request schemas for a canvas's work items and its export (Islestone module A30a, A30c;
 * Islestone's `src/lib/schemas/canvas.ts`, sub-phase 4.2c, same licensor; its
 * owner decision 393). The usecase sanitises each title and checks the rest as
 * a create does.
 */
import { z } from 'zod';

import { CANVAS_EXPORT_FORMATS, CANVAS_EXPORT_SCOPES, CANVAS_EXPORT_TABLES } from '@/lib/pm/canvas/export-record';
import { shapeId } from '@/lib/pm/canvas/schema';
import { CANVAS_CREATE_ITEMS_MAX, CANVAS_ITEM_TITLE_MAX } from '@/lib/pm/canvas/work-items';
import { BILL_OF_MATERIALS_LINE_KEY_PATTERN } from '@/lib/pm/electrical/spec';

import { CustomFieldValuesInputSchema } from './custom-field.schemas';
import { DateOnly, EstimateMinutesSchema, EstimatePointsSchema, WORK_ITEM_PRIORITIES } from './work-item.schemas';

const Id = z.string().min(1).max(64);
const RowTitle = z.string().max(CANVAS_ITEM_TITLE_MAX * 4);

/** `POST /pm/pages/:pageId/canvas/work-items`: the project, the type and the fields every row shares, then one row a shape or, on an electrical design, a line of its bill of materials (A34f). */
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
            .array(z.union([z.object({ shapeId, title: RowTitle }).strict(), z.object({ line: z.string().regex(BILL_OF_MATERIALS_LINE_KEY_PATTERN), title: RowTitle }).strict()]))
            .min(1)
            .max(CANVAS_CREATE_ITEMS_MAX),
    })
    .strict();

export type CreateCanvasWorkItemsInput = z.infer<typeof CreateCanvasWorkItemsSchema>;

/** `GET /pm/pages/:pageId/canvas/export?format=&scope=` (A30c, A34e): what the browser is about to make a file of, the drawing or one of an electrical design's tables. */
export const CanvasExportSchema = z.discriminatedUnion('format', [
    z.object({ format: z.enum(CANVAS_EXPORT_FORMATS), scope: z.enum(CANVAS_EXPORT_SCOPES) }).strict(),
    z.object({ format: z.literal('csv'), scope: z.enum(CANVAS_EXPORT_TABLES) }).strict(),
]);
