/** Request schemas for Slack in the PM module (Islestone module A38b; Islestone's `src/lib/schemas/chat.ts`, sub-phase 5.4a, same licensor). */
import { z } from 'zod';

/** Which of the workspace's Slack connections the caller links their own account to. */
export const LinkChatAccountSchema = z.object({ connectionId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) }).strict();
