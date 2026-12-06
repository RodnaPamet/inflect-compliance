/**
 * Request bodies of the External auditors pane (#6044, auditor step 15).
 *
 * A grant names its areas (view, and download on evidence only), an explicit
 * scope mode, the cycles a `CYCLES` grant reaches, and a required expiry. The
 * expiry's bounds depend on the clock, so the usecase checks them.
 */
import { z } from 'zod';
import { GrantTemplateAreasSchema } from '@/lib/external-audit/grant-template';
import { MAX_GRANT_CYCLES } from '@/lib/external-audit/authority';

const SCOPE_MODES = ['WORKSPACE', 'CYCLES'] as const;

export const ExternalAuditorGrantInputSchema = z
    .object({
        areas: GrantTemplateAreasSchema,
        scopeMode: z.enum(SCOPE_MODES),
        cycleIds: z.array(z.string().min(1).max(64)).max(MAX_GRANT_CYCLES).default([]),
        expiresAt: z.coerce.date(),
    })
    .strict()
    .refine((g) => g.scopeMode === 'CYCLES' || g.cycleIds.length === 0, {
        message: 'Only a grant limited to audit cycles names cycles',
        path: ['cycleIds'],
    })
    .refine((g) => g.scopeMode === 'WORKSPACE' || g.cycleIds.length > 0, {
        message: 'Choose at least one audit cycle',
        path: ['cycleIds'],
    })
    .refine((g) => new Set(g.cycleIds).size === g.cycleIds.length, {
        message: 'A cycle is named twice',
        path: ['cycleIds'],
    })
    .refine((g) => g.areas.some((a) => a.canView), {
        message: 'Choose at least one area',
        path: ['areas'],
    });

export type ExternalAuditorGrantInput = z.infer<typeof ExternalAuditorGrantInputSchema>;

export const InviteExternalAuditorSchema = z
    .object({
        email: z.string().trim().email('Valid email required').max(320),
        grant: ExternalAuditorGrantInputSchema,
    })
    .strict();

export const ExternalAuditorGrantTemplateInputSchema = z
    .object({
        scopeMode: z.enum(SCOPE_MODES),
        expiryDays: z.number().int().min(1).max(365),
        areas: GrantTemplateAreasSchema,
    })
    .strict();

export type ExternalAuditorGrantTemplateInput = z.infer<typeof ExternalAuditorGrantTemplateInputSchema>;
