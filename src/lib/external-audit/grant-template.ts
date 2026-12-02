/**
 * The tenant's default for a new External auditor's grant (#6042):
 * `ExternalAuditorGrantTemplate.areasJson`, read here and nowhere else.
 *
 * CONFIGURATION ONLY. It is copied into a grant when an auditor is invited
 * (Step 15) and is never read for authority: `authority.ts` and the scope
 * module do not import this file (a test holds that).
 */
import { z } from 'zod';
import { DOWNLOADABLE_AREAS, EXTERNAL_AUDIT_AREAS } from './areas';

const TemplateAreaSchema = z
    .object({
        area: z.enum(EXTERNAL_AUDIT_AREAS),
        canView: z.boolean(),
        canDownload: z.boolean(),
    })
    .strict()
    .refine((a) => !a.canDownload || a.canView, { message: 'download implies view' })
    .refine((a) => !a.canDownload || DOWNLOADABLE_AREAS.has(a.area), { message: 'download is evidence only' });

const TemplateAreasSchema = z
    .array(TemplateAreaSchema)
    .max(EXTERNAL_AUDIT_AREAS.length)
    .refine((rows) => new Set(rows.map((r) => r.area)).size === rows.length, { message: 'an area is named twice' });

export type GrantTemplateArea = z.infer<typeof TemplateAreaSchema>;

/** The stored areas, or `[]` (no area) when they do not parse: a default never widens. */
export function parseGrantTemplateAreas(value: unknown): GrantTemplateArea[] {
    const parsed = TemplateAreasSchema.safeParse(value);
    return parsed.success ? parsed.data : [];
}

export { TemplateAreasSchema as GrantTemplateAreasSchema };
