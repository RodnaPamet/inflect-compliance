/**
 * What a "what if" may ask (roadmap 7.5a): one item of the chain, and one thing
 * about it. Strict: a request that names a second change, or a field nobody
 * reads, is refused rather than answered in part.
 */
import { z } from 'zod';

import { WHAT_IF_MAX_DAYS, type WhatIfAsked } from '@/lib/pm/work-items/why-late';

import { DateOnly } from './date-only.schemas';

/** A day a plan can hold: the engine steps from day to day, so a date thousands of years away is work without a use. */
const PlanDate = DateOnly.refine((d) => d >= '2000-01-01' && d < '2100-01-01', 'Choose a date between 2000 and 2099.');

export const WhyLateQuerySchema = z
    .object({
        workItemId: z.string().min(1).max(64).optional(),
        days: z.coerce.number().int().min(1).max(WHAT_IF_MAX_DAYS).optional(),
        startDate: PlanDate.optional(),
        dueDate: PlanDate.optional(),
    })
    .strict()
    .refine((q) => [q.days, q.startDate, q.dueDate].filter((x) => x !== undefined).length === (q.workItemId === undefined ? 0 : 1), 'Name one item and one change: its length, its start date or its due date.')
    .transform((q): WhatIfAsked | null => (q.workItemId === undefined ? null : { ...q, workItemId: q.workItemId }));
