/**
 * A calendar date in the PM module's requests, `YYYY-MM-DD`: one that exists,
 * never read through a time zone (Islestone module A2; Islestone's
 * `src/lib/schemas/work-item.ts`, same licensor). A file of its own since A14:
 * a project's request schemas need it, and a work item's import theirs.
 */
import { z } from 'zod';

export const DateOnly = z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date in the form YYYY-MM-DD.')
    .refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s), 'Not a real date.');
