/**
 * Request schemas for the rehearsal, the trial month, its certificate and the
 * exercises (Inflect Business P27.2). Strict: a `tenantId`, a status or a
 * person in a body is a 400, never ignored. Figures are decimal text.
 */
import { z } from 'zod';
import { ERP_DRILL_KINDS, ERP_DRILL_OUTCOMES } from '@/lib/erp/cutover/drills';
import { PARALLEL_ABANDON_CODES, PARALLEL_CAUSES, PARALLEL_CHECK_KINDS, PARALLEL_LINES_MAX } from '@/lib/erp/cutover/parallel';

const periodCode = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const id = z.string().min(1).max(64);
const commandId = z.string().min(8).max(200);
const version = z.number().int().min(1);
const ref = z.string().min(1).max(120);
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const limit = z.coerce.number().int().min(1).max(200).optional();

/** Marking a rehearsal takes nothing: which workspace it is comes from the path. */
export const ErpRehearsalMarkBody = z.object({}).strict();

export const ErpParallelListQuery = z.object({ limit }).strict();
export const ErpParallelOpenBody = z.object({ periodCode, formerSystemLabel: ref, commandId }).strict();
export const ErpParallelVersionBody = z.object({ expectedVersion: version }).strict();
export const ErpParallelAbandonBody = z.object({ expectedVersion: version, abandonCode: z.enum(PARALLEL_ABANDON_CODES) }).strict();

export const ErpParallelCheckBody = z
    .object({
        checkKind: z.enum(PARALLEL_CHECK_KINDS),
        former: z.array(z.object({ lineCode: z.string().min(1).max(64), figure: z.string().max(40) }).strict()).max(PARALLEL_LINES_MAX),
        evidenceReference: ref,
        /** The former system had no sales, or no purchases, in the month. */
        statedNone: z.boolean().optional(),
        payRunId: id.optional(),
    })
    .strict();
export const ErpParallelExplainBody = z.object({ causeCode: z.enum(PARALLEL_CAUSES), evidenceReference: ref, expectedVersion: version }).strict();

/** The file as it was downloaded. The usecase checks its content, hash and seal together. */
export const ErpParallelTakeBody = z.object({ certificate: z.record(z.string(), z.unknown()), certificateHash: sha256, seal: sha256 }).strict();

export const ErpDrillListQuery = z.object({ drillKind: z.enum(ERP_DRILL_KINDS).optional(), limit }).strict();
export const ErpDrillBody = z
    .object({
        drillKind: z.enum(ERP_DRILL_KINDS),
        outcome: z.enum(ERP_DRILL_OUTCOMES),
        startedAt: z.string().min(1).max(40),
        finishedAt: z.string().min(1).max(40),
        measures: z.record(z.string().max(40), z.number()),
        evidenceReference: ref,
        attemptId: id.optional(),
        commandId,
    })
    .strict();
export const ErpDrillReviewBody = z.object({ decision: z.enum(['CONFIRMED', 'REFUSED']), expectedVersion: version }).strict();
