/** What the routes of "Export everything" take (Islestone module 8.3a). */
import { z } from 'zod';

/** Which file of an export: its number, from 1. */
export const WorkspaceExportPartSchema = z.object({ part: z.string().regex(/^[1-9]\d{0,4}$/).transform(Number) }).strict();
