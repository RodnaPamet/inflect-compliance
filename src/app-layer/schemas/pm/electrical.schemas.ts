/**
 * Request schemas for Settings, Electrical design (Islestone module A34b;
 * Islestone's `src/lib/schemas/electrical.ts`, sub-phase 4.6a, same licensor; its
 * owner decision 411). The equipment library's are the core's own
 * (`src/lib/pm/electrical/equipment.ts`), which the browser's form shares.
 */
import { z } from 'zod';

export const ElectricalDesignSettingsSchema = z.object({ enabled: z.boolean() }).strict();
export type ElectricalDesignSettingsInput = z.infer<typeof ElectricalDesignSettingsSchema>;
