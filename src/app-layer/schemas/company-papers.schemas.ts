import { z } from 'zod';

import { COMPANY_PAPER_KEYS, type CompanyPaperKey } from '@/lib/company-papers/catalogue';

const PaperKey = z.enum(COMPANY_PAPER_KEYS as [CompanyPaperKey, ...CompanyPaperKey[]]);

/** Set up the whole list, or, with `papers`, open those of it that have no open task. */
export const StartCompanyPapersSchema = z
    .object({
        ownerUserId: z.string().min(1).max(64),
        /** How many people work in the company: decides what is not asked of a smaller one. */
        people: z.number().int().min(1).max(100_000),
        papers: z.array(PaperKey).min(1).max(COMPANY_PAPER_KEYS.length).optional(),
    })
    .strict();
export type StartCompanyPapersInput = z.infer<typeof StartCompanyPapersSchema>;

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((v) => {
    const at = new Date(`${v}T00:00:00.000Z`);
    return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === v;
}, 'Not a real day');

/** Whether a paper applies to this company, decided for its open task. */
export const SetCompanyPaperStandingSchema = z.discriminatedUnion('standing', [
    z.object({ standing: z.literal('APPLIES'), taskId: z.string().min(1).max(64), dueOn: Day }).strict(),
    z
        .object({
            standing: z.literal('NOT_APPLICABLE'),
            taskId: z.string().min(1).max(64),
            /** The day somebody asks again. */
            dueOn: Day,
            reason: z.string().trim().min(3).max(300),
        })
        .strict(),
]);
export type SetCompanyPaperStandingInput = z.infer<typeof SetCompanyPaperStandingSchema>;
