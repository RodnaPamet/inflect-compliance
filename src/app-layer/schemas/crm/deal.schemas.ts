/**
 * Request shapes of CRM's deal API (Inflect Business P04.2). Every body is
 * strict: a member the route does not take is a 400, never ignored, so a body
 * cannot name a workspace, a version it did not read, or a stage history.
 * Lengths, currencies, dates and the meaning of each value are the usecases'
 * to decide; these only say what may be sent.
 *
 * An amount is decimal TEXT in major units (`"1250"`, `"1250.50"`): a JSON
 * number is refused, so no amount ever passes through a binary float.
 */
import { z } from 'zod';
import type { CrmDealLostReason } from '@prisma/client';

const id = z.string().min(1).max(64);
const version = z.number().int().min(1);
const amount = z.string().max(32);
const currency = z.string().max(8);
const day = z.string().max(10);
const commandKey = z.string().max(200);
const OUTCOMES = ['open', 'won', 'lost', 'all'] as const;
/** Spelled out so a request never depends on which build of the client runs; a unit test holds it to the usecase's list. */
export const CRM_DEAL_LOST_REASON_VALUES = [
    'PRICE',
    'COMPETITOR',
    'NO_BUDGET',
    'NO_DECISION',
    'TIMING',
    'OTHER',
] as const satisfies readonly CrmDealLostReason[];

/** The filters the list and the pipeline report share, so a bucket drills down to its deals. */
const filters = {
    pipelineId: id.optional(),
    stageId: id.optional(),
    ownerUserId: id.optional(),
    accountId: id.optional(),
    expectedCloseFrom: day.optional(),
    expectedCloseTo: day.optional(),
    outcome: z.enum(OUTCOMES).optional(),
    currency: currency.optional(),
    q: z.string().max(200).optional(),
};

export const CrmDealListQuery = z
    .object({
        ...filters,
        limit: z.coerce.number().int().min(1).max(100).optional(),
        cursor: id.optional(),
    })
    .strip();

export const CrmPipelineReportQuery = z
    .object({
        ...filters,
        /** ISO 8601. Absent: now. */
        asOf: z.string().datetime({ offset: true }).optional(),
    })
    .strip();

export const CrmDealCreateBody = z
    .object({
        accountId: id,
        title: z.string().max(300),
        amount,
        currency: currency.optional(),
        expectedCloseDate: day.nullable().optional(),
        ownerUserId: id.nullable().optional(),
        pipelineId: id.optional(),
        stageId: id.optional(),
        /** Or the `Idempotency-Key` header. */
        createKey: commandKey.optional(),
    })
    .strict();

export const CrmDealUpdateBody = z
    .object({
        expectedVersion: version,
        title: z.string().max(300).optional(),
        amount: amount.optional(),
        currency: currency.optional(),
        expectedCloseDate: day.nullable().optional(),
        ownerUserId: id.nullable().optional(),
    })
    .strict();

export const CrmDealMoveBody = z
    .object({
        stageId: id,
        expectedVersion: version,
        /** Or the `Idempotency-Key` header. One of the two is required. */
        commandId: z.string().max(128).optional(),
        lostReason: z.enum(CRM_DEAL_LOST_REASON_VALUES).optional(),
        /** Why: required to reopen a won or lost deal and to correct a move. */
        reason: z.string().max(10_000).optional(),
        transfer: z.boolean().optional(),
        correctsChangeId: id.optional(),
    })
    .strict();
