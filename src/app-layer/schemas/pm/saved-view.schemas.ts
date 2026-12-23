/**
 * Request schemas for the PM module's saved views (Islestone module A5a;
 * Islestone's `src/lib/schemas/saved-view.ts`, same licensor). The
 * configuration's shape is `PmSavedViewConfigSchema`
 * (`src/lib/pm/work-items/saved-view.ts`), read by the views too.
 */
import { z } from 'zod';

import { PmSavedViewConfigSchema, SAVED_VIEW_LAYOUTS } from '@/lib/pm/work-items/saved-view';

const Id = z.string().min(1).max(64);
const Name = z.string().trim().min(1).max(64);

export const CreateSavedViewSchema = z
    .object({
        name: Name,
        visibility: z.enum(['PERSONAL', 'SHARED']).default('PERSONAL'),
        projectId: Id.nullish(),
        layout: z.enum(SAVED_VIEW_LAYOUTS).default('LIST'),
        config: PmSavedViewConfigSchema,
    })
    .strict();

export const UpdateSavedViewSchema = z
    .object({
        name: Name.optional(),
        visibility: z.enum(['PERSONAL', 'SHARED']).optional(),
        layout: z.enum(SAVED_VIEW_LAYOUTS).optional(),
        config: PmSavedViewConfigSchema.optional(),
    })
    .strict()
    .refine((b) => Object.values(b).some((v) => v !== undefined), 'Nothing to change.');

export const ListSavedViewsQuerySchema = z
    .object({
        projectId: Id.optional(),
        scope: z.enum(['workspace', 'all']).optional(),
    })
    .strict();
