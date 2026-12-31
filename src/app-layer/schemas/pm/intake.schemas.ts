/**
 * Request schemas for the PM module's intake (Islestone module A8;
 * Islestone's `src/lib/schemas/intake.ts`, sub-phase 2.6a, same licensor).
 * The body of a request sent through a form is validated by the form's own
 * compiled schema (`compileIntakeRequestSchema`,
 * `src/lib/pm/intake/form-definition.ts`), not here: the route takes it as
 * JSON and the usecase parses it.
 */
import { z } from 'zod';

import { LABELS_SUGGESTED } from '@/app-layer/domain/pm/intake-suggestion';
import { INTAKE_LIMITS } from '@/lib/pm/intake/form-definition';
import { INTAKE_DECLINE_REASONS, INTAKE_VIEWS } from '@/lib/pm/intake/types';

import { DateOnly, EstimateMinutesSchema, EstimatePointsSchema } from './work-item.schemas';

const Id = z.string().min(1).max(64);
/** The answer of an AI model, by the id it was given with. */
const AnswerId = z.string().min(1).max(100);

export const IntakeFormListQuerySchema = z
    .object({
        projectId: Id.optional(),
        includeArchived: z.enum(['0', '1']).optional(),
    })
    .strict();

export const CreateIntakeFormSchema = z
    .object({
        projectId: Id,
        name: z.string().min(1).max(INTAKE_LIMITS.formName),
        /** Validated by `IntakeFormDefinitionSchema` in the usecase, after sanitising. */
        definition: z.unknown(),
        published: z.boolean().optional(),
        /** `PUBLIC` (anyone with the link, A9b) only while public forms are open on the deployment. */
        access: z.enum(['MEMBERS', 'PUBLIC']).optional(),
    })
    .strict();

export const UpdateIntakeFormSchema = z
    .object({
        name: z.string().min(1).max(INTAKE_LIMITS.formName).optional(),
        definition: z.unknown().optional(),
        published: z.boolean().optional(),
        archived: z.boolean().optional(),
        access: z.enum(['MEMBERS', 'PUBLIC']).optional(),
    })
    .strict()
    .refine(
        (b) => b.name !== undefined || b.definition !== undefined || b.published !== undefined || b.archived !== undefined || b.access !== undefined,
        'Give something to change.',
    );

export const SetProjectIntakeSchema = z
    .object({
        enabled: z.boolean(),
        notifyUserIds: z.array(Id).max(500).optional(),
        /** The recipient list rung beside the notify list (A12g); null takes it off. */
        recipientListId: Id.nullable().optional(),
        /** The project's email address takes mail (A9c). */
        emailEnabled: z.boolean().optional(),
    })
    .strict();

/** An address to block or look up (A9c): stored only as its keyed hash. */
const SenderAddress = z.string().trim().min(3).max(320).email();

export const BlockSenderSchema = z
    .object({
        email: SenderAddress,
        /** The project; null blocks the address across the workspace. */
        projectId: Id.nullable(),
    })
    .strict();

/** Find an address's blocks: a POST body, so the address never sits in a URL or an access log. */
export const FindBlockedSenderSchema = z.object({ email: SenderAddress }).strict();

export const IntakeListQuerySchema = z
    .object({
        view: z.enum(INTAKE_VIEWS).optional(),
        projectId: Id.optional(),
        formId: Id.optional(),
        cursor: z.string().max(500).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
    })
    .strict();

/** The new requests: of every project the caller sees, or of one. */
export const IntakeCountQuerySchema = z.object({ projectId: Id.optional() }).strict();

export const EditIntakeRequestSchema = z
    .object({
        title: z.string().min(1).max(INTAKE_LIMITS.title).optional(),
        body: z.string().max(INTAKE_LIMITS.body).nullable().optional(),
    })
    .strict()
    .refine((b) => b.title !== undefined || b.body !== undefined, 'Give a title or text to change.');

export const AcceptIntakeRequestSchema = z
    .object({
        projectId: Id.optional(),
        typeId: Id,
        stateId: Id.optional(),
        priority: z.enum(['NONE', 'URGENT', 'HIGH', 'MEDIUM', 'LOW']).optional(),
        assigneeId: Id.nullable().optional(),
        labelIds: z.array(Id).max(50).optional(),
        cycleId: Id.nullable().optional(),
        milestoneId: Id.nullable().optional(),
        /** The item's own goal (A16b); naming one also asks `pm_goals.view`. */
        goalId: Id.nullable().optional(),
        waitingOnUserId: Id.nullable().optional(),
        /** The estimate (A19a), in the column of the target project's team's unit. */
        estimatePoints: EstimatePointsSchema.nullable().optional(),
        estimateMinutes: EstimateMinutesSchema.nullable().optional(),
        startDate: DateOnly.nullable().optional(),
        dueDate: DateOnly.nullable().optional(),
        title: z.string().min(1).max(INTAKE_LIMITS.title).optional(),
        description: z.string().max(INTAKE_LIMITS.body * 2).nullable().optional(),
        /** What an AI model had filled the dialog with, as the person saw it (7.2b): the accept is compared with it and its audit entry keeps the answer's id, and nothing else follows from it. */
        suggestion: z
            .object({
                answerId: AnswerId,
                projectId: Id.nullable(),
                typeId: Id.nullable(),
                labelIds: z.array(Id).max(LABELS_SUGGESTED),
                priority: z.enum(['URGENT', 'HIGH', 'MEDIUM', 'LOW']).nullable(),
            })
            .strict()
            .optional(),
    })
    .strict();

/** A suggestion the person did not accept from (7.2b), and whether the dialog had shown it to them. */
export const DismissSuggestionSchema = z.object({ answerId: AnswerId, shown: z.boolean() }).strict();

export const DeclineIntakeRequestSchema = z
    .object({
        reason: z.enum(INTAKE_DECLINE_REASONS as unknown as ['NOT_PLANNED', 'OUT_OF_SCOPE', 'SPAM', 'OTHER']),
        explanation: z.string().max(2000).nullable().optional(),
        remark: z.string().max(2000).nullable().optional(),
        /** With SPAM only: block the requester's address on the project (A9c; `pm_intake.manage`). */
        blockSender: z.boolean().optional(),
    })
    .strict()
    .refine((b) => !b.blockSender || b.reason === 'SPAM', { message: 'Only a spam decline blocks the sender.', path: ['blockSender'] });

export const MergeIntakeRequestSchema = z.union([z.object({ workItemId: Id }).strict(), z.object({ requestId: Id }).strict()]);

export const SnoozeIntakeRequestSchema = z.object({ until: DateOnly }).strict();

/** `confirmWhoSees`: the mover was told that the move changes who sees the request (409 `MOVE_CHANGES_WHO_SEES`), and wants it (8.4d). */
export const MoveIntakeRequestSchema = z.object({ projectId: Id, confirmWhoSees: z.boolean().optional() }).strict();
