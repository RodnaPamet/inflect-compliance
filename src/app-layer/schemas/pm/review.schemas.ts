/**
 * Request schemas for a work item's review steps (Islestone module A13a;
 * Islestone's `schemas/review.ts`, its ADR 0009, same licensor). The expected
 * round version is never a body field: it comes from `If-Match`
 * (`expectedVersionFrom`). A step names members, recipient lists or both
 * (A13e); that it names somebody is the usecase's check.
 */
import { z } from 'zod';

import { REVIEW_LIMITS } from '@/app-layer/domain/pm/review-steps';

const Id = z.string().min(1).max(64);

/** One step as the editor sends it: what it is, and whom it names. */
export const WorkItemReviewStepInputSchema = z
    .object({
        name: z.string().min(1).max(REVIEW_LIMITS.stepNameMax * 2),
        mode: z.enum(['ALL', 'ANY']),
        dueInWorkingDays: z.number().int().min(REVIEW_LIMITS.minDueInWorkingDays).max(REVIEW_LIMITS.maxDueInWorkingDays),
        memberIds: z.array(Id).max(REVIEW_LIMITS.maxMembersPerStep).default([]),
        recipientListIds: z.array(Id).max(REVIEW_LIMITS.maxListsPerStep).default([]),
    })
    .strict();

export type WorkItemReviewStepInput = z.infer<typeof WorkItemReviewStepInputSchema>;

/**
 * `PUT …/review/steps`: the steps not yet opened, in order. On a planned
 * round (or none yet) they are every step; on an open round, the steps that
 * follow the open one.
 */
export const SetWorkItemReviewStepsSchema = z.object({ steps: z.array(WorkItemReviewStepInputSchema).max(REVIEW_LIMITS.maxSteps) }).strict();

/**
 * `PUT …/work-item-types/:typeId/review-steps` (A13b): the type's default steps
 * as a whole, in order, and whether its review must finish before Done.
 */
export const SetTypeReviewStepsSchema = z
    .object({ reviewRequiredForDone: z.boolean(), steps: z.array(WorkItemReviewStepInputSchema).max(REVIEW_LIMITS.maxSteps) })
    .strict();

/** `POST …/review/steps/:stepId/respond`: Signed off or Returned, with text. */
export const RespondToWorkItemReviewSchema = z
    .object({
        outcome: z.enum(['SIGNED_OFF', 'RETURNED']),
        text: z.string().max(REVIEW_LIMITS.responseTextMax).nullable().optional(),
    })
    .strict();

/** `POST …/review/steps/:stepId/reviewers`: add one person to a step not yet ended. */
export const AddWorkItemReviewerSchema = z.object({ userId: Id }).strict();
