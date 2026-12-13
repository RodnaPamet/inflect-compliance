/**
 * Request shapes of CRM's pipeline settings, a section of the one admin
 * console (Inflect Business P04.2b, U24). Every body is strict: a member the
 * route does not take is a 400, never ignored. Every stage change names the
 * pipeline version it read, so two managers editing at once never overwrite
 * each other: the second is a 409 with the version now stored. Lengths, limits
 * and what each change may do are the usecases' to decide.
 */
import { z } from 'zod';

const id = z.string().min(1).max(64);
const version = z.number().int().min(1);
const pipelineName = z.string().max(200);
const stageName = z.string().max(200);

/** A new pipeline, with the default stages. */
export const CrmPipelineCreateBody = z.object({ name: pipelineName }).strict();

/** A new open stage, at the end or at a position from 1. */
export const CrmStageAddBody = z
    .object({ name: stageName, expectedVersion: version, position: z.number().int().min(1).optional() })
    .strict();

/** Every live open stage of the pipeline, once each, in the new order. */
export const CrmStageOrderBody = z
    .object({ stageIds: z.array(id).min(1).max(50), expectedVersion: version })
    .strict();

/** A stage's new name. */
export const CrmStageRenameBody = z.object({ name: stageName, expectedVersion: version }).strict();

/** Retire an open stage; its deals move to the named open stage first, or the retirement is refused. */
export const CrmStageRetireBody = z
    .object({ expectedVersion: version, moveDealsToStageId: id.nullable().optional() })
    .strict();
