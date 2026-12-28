/** What the client-data routes take (Infleqt Audit 6a). */
import { z } from 'zod';

const id = z.string().min(1).max(64);

export const AuditDatasetListQuerySchema = z.object({ auditId: id, cursor: id.optional() }).strict();

/** After which line of the client's file; the first page has none. */
export const AuditDatasetRowsQuerySchema = z.object({ after: z.coerce.number().int().min(0).max(2_147_483_647).default(0) }).strict();
