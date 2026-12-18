/**
 * Request shapes of CRM's inbox API (Inflect Business P08.2). Every body is
 * strict: a member the route does not take is a 400, never ignored, so a
 * body cannot name a mailbox, a visibility, a workspace or who linked a
 * conversation. What each value means is the usecases' to decide.
 */
import { z } from 'zod';

const id = z.string().min(1).max(64);
const version = z.number().int().min(1);

/** The inbox views; a unit test holds them to the usecase's. */
export const CRM_MAIL_THREAD_VIEW_VALUES = ['inbox', 'mine', 'unassigned', 'review', 'closed', 'all'] as const;

export const CrmMailThreadListQuery = z
    .object({
        view: z.enum(CRM_MAIL_THREAD_VIEW_VALUES).optional(),
        connectionId: id.optional(),
        accountId: id.optional(),
        personId: id.optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
        cursor: id.optional(),
    })
    .strip();

export const CrmMailThreadVersionBody = z.object({ expectedVersion: version }).strict();

export const CrmMailThreadAssignBody = z
    .object({
        expectedVersion: version,
        /** `null`: nobody. */
        assigneeUserId: id.nullable(),
    })
    .strict();

export const CrmMailThreadLinkBody = z
    .object({
        expectedVersion: version,
        /** Absent: as it is. `null`: no account. */
        accountId: id.nullable().optional(),
        /** Absent: as it is. `null`: no person. */
        personId: id.nullable().optional(),
    })
    .strict();

const commandKey = z.string().max(200);

/**
 * A reply on a conversation (P08.2). The recipient, subject and mailbox are
 * the conversation's, never the body's; the command id may come in the
 * `Idempotency-Key` header instead.
 */
export const CrmMailReplyBody = z
    .object({
        body: z.string().max(40_000),
        commandId: commandKey.optional(),
    })
    .strict();

export const CrmMailReplyVersionBody = z.object({ expectedVersion: version }).strict();

/** What a person found in the mailbox about a reply whose outcome was unknown. */
export const CrmMailReplyResolveBody = z
    .object({
        expectedVersion: version,
        outcome: z.enum(['SENT', 'NOT_SENT']),
    })
    .strict();
