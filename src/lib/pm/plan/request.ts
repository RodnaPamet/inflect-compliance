/**
 * A plan as an agent sends it (Islestone module 7.1a). The shape alone is held
 * here, with bounds far above the plan's own limits: those are checked with the
 * plan's other faults (`domain/pm/plan.ts`), which name the item at fault, so an
 * agent is told everything that is wrong in one refusal and need not send a
 * whole plan again for each.
 */
import { z } from 'zod';

const MANY = 500;
const ref = z.string().min(1).max(200);
const text = z.string().max(20_000);
/** A team counts points or hours; the plan's reader learns which from the project's team. */
const estimate = z.union([z.number(), z.string().max(40)]);

export const PlanRequest = z
    .object({
        projectId: z.string().min(1).max(64),
        title: text,
        startOn: z.iso.date().nullable().optional(),
        finishBy: z.iso.date().nullable().optional(),
        milestones: z.array(z.object({ key: ref, name: text }).strict()).max(MANY).optional(),
        items: z
            .array(
                z
                    .object({
                        key: ref,
                        title: text,
                        description: text.nullable().optional(),
                        type: text,
                        labels: z.array(text).max(MANY).nullable().optional(),
                        estimate: estimate.nullable().optional(),
                        days: z.number().nullable().optional(),
                        parent: ref.nullable().optional(),
                        milestone: ref.nullable().optional(),
                        waitsFor: z.array(ref).max(MANY).nullable().optional(),
                    })
                    .strict(),
            )
            .min(1)
            .max(MANY),
        assumptions: z.array(text).max(MANY).optional(),
        openQuestions: z.array(text).max(MANY).optional(),
        reliedOn: z.array(ref).max(MANY).optional(),
    })
    .strict();

export type PlanRequestItem = z.infer<typeof PlanRequest>;
