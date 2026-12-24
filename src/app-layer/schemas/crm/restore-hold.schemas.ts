import { z } from 'zod';

/** Releasing CRM's restore hold names the version of the hold read (P13.2b). */
export const CrmRestoreHoldReleaseBody = z.object({ expectedVersion: z.number().int().min(1) }).strict();
