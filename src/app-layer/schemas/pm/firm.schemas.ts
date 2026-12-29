/** What is sent to keep the firms of a workspace (Islestone module 8.4h). Every body is strict. */
import { z } from 'zod';

import { FIRM_NAME_MAX } from '@/lib/pm/firms/firm';

const Name = z.string().trim().min(1).max(FIRM_NAME_MAX);

export const CreateFirmSchema = z.object({ name: Name }).strict();

/** Another name, retired or brought back, or both. */
export const UpdateFirmSchema = z
    .object({ name: Name.optional(), retired: z.boolean().optional() })
    .strict()
    .refine((b) => b.name !== undefined || b.retired !== undefined, 'Give a name, or say whether the firm is retired.');
