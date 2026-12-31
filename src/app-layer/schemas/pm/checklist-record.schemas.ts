/**
 * Request schemas for the PM module's checklist records (Islestone module A33b;
 * Islestone's `schemas/checklist-record.ts`, sub-phase 4.5b, same licensor). They
 * bound the request; the usecase sanitises every text and re-checks every rule, so
 * a limit here is never the only one.
 */
import { z } from 'zod';

import { CHECK_REMARK_MAX, CHECK_RESULT_VALUES, RECORD_CANCEL_REASON_MAX, RECORD_NAME_MAX, RECORD_STATUSES, RECORDS_PAGE } from '@/lib/pm/checklists/record-types';
import { CHECKLIST_KEY_MAX } from '@/lib/pm/checklists/types';

import { CustomFieldValuesInputSchema } from './custom-field.schemas';
import { DateOnly, EstimateMinutesSchema, EstimatePointsSchema, WORK_ITEM_PRIORITIES, itemTextInputSchema } from './work-item.schemas';

const Id = z.string().min(1).max(64);
// Text is bounded twice its stored limit here: sanitising may shorten it.
const text = (max: number) => z.string().max(max * 2);
const Signers = z.record(z.string().min(1).max(CHECKLIST_KEY_MAX), Id);

export const ListChecklistRecordsQuerySchema = z
    .object({
        projectId: Id.optional(),
        checklistId: Id.optional(),
        status: z.enum(RECORD_STATUSES).optional(),
        startedByUserId: Id.optional(),
        workItemId: Id.optional(),
        startedFrom: z.string().max(40).optional(),
        startedBefore: z.string().max(40).optional(),
        cursor: z.string().max(200).optional(),
        limit: z.coerce.number().int().min(1).max(RECORDS_PAGE).optional(),
    })
    .strict();

export const StartChecklistRecordSchema = z
    .object({
        checklistId: Id,
        projectId: Id,
        workItemId: Id.nullish(),
        name: text(RECORD_NAME_MAX).nullish(),
        recipientListId: Id.nullish(),
        signers: Signers.optional(),
        supersedesChecklistRecordId: Id.nullish(),
    })
    .strict();

export const UpdateChecklistRecordSchema = z
    .object({
        name: text(RECORD_NAME_MAX).nullable().optional(),
        recipientListId: Id.nullable().optional(),
    })
    .strict();

/** The failure item a Fail opens: a create's fields, its project the record's. */
const FailureItemSchema = z
    .object({
        typeId: Id,
        title: z.string().trim().min(1).max(500),
        description: itemTextInputSchema(100_000).nullish(),
        priority: z.enum(WORK_ITEM_PRIORITIES).optional(),
        assigneeId: Id.nullish(),
        labelIds: z.array(Id).max(50).optional(),
        startDate: DateOnly.nullish(),
        dueDate: DateOnly.nullish(),
        milestoneId: Id.nullish(),
        cycleId: Id.nullish(),
        goalId: Id.nullish(),
        waitingOnUserId: Id.nullish(),
        estimatePoints: EstimatePointsSchema.nullish(),
        estimateMinutes: EstimateMinutesSchema.nullish(),
        customFields: CustomFieldValuesInputSchema.optional(),
    })
    .strict();

export const RecordCheckResultSchema = z
    .object({
        value: z.enum(CHECK_RESULT_VALUES),
        remark: text(CHECK_REMARK_MAX).nullish(),
        workItem: z.union([z.object({ create: FailureItemSchema }).strict(), z.object({ existingId: Id }).strict()]).optional(),
    })
    .strict();

export const NameChecklistRecordSignerSchema = z.object({ signerUserId: Id }).strict();

export const MoveChecklistRecordSchema = z
    .object({
        toVersionNumber: z.number().int().min(2),
        withdrawSignOffs: z.boolean().optional(),
        signers: Signers.optional(),
    })
    .strict();

export const MovePreviewQuerySchema = z.object({ to: z.coerce.number().int().min(2) }).strict();

export const CancelChecklistRecordSchema = z.object({ reason: text(RECORD_CANCEL_REASON_MAX).nullish() }).strict();
