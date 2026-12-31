/** Request schema for ERP's search from the command palette (#6957). */
import { z } from 'zod';

export const ErpQuickSearchQuery = z.object({ q: z.string().max(200).default('') }).strip();
