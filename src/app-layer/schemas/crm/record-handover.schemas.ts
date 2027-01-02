import { z } from 'zod';

/** A sales manager hands a departed owner's private CRM records to another member. */
export const CrmRecordHandoverBody = z
    .object({
        fromUserId: z.string().min(1).max(64),
        toUserId: z.string().min(1).max(64),
    })
    .strict();
