/**
 * Request shapes of CRM's task and private-note API (Inflect Business
 * P05.1c). Every body is strict: a member the route does not take is a 400,
 * never ignored, so a body cannot name a workspace, a module, a creator, a
 * due version or a reader. Lengths, zones, days and what each value means are
 * the usecases' to decide; these only say what may be sent.
 *
 * A deadline is a calendar day (`{ kind: 'DATE', on: '2026-12-31' }`) or an
 * instant (`{ kind: 'TIME', at: '2026-12-31T15:00:00Z' }`), each with an
 * optional IANA zone; the usecase reads an absent zone as Europe/Sofia.
 */
import { z } from 'zod';

const id = z.string().min(1).max(64);
const version = z.number().int().min(1);
const zone = z.string().min(1).max(64);
const title = z.string().max(300);
const description = z.string().max(10_000);
const noteText = z.string().max(10_000);

/** The list views; a unit test holds them to the usecase's. */
export const CRM_TASK_VIEW_VALUES = ['open', 'today', 'overdue', 'done', 'cancelled', 'all'] as const;

export const CrmTaskDeadlineBody = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('DATE'), on: z.string().max(10), timeZone: zone.nullable().optional() }).strict(),
    z.object({ kind: z.literal('TIME'), at: z.string().datetime({ offset: true }), timeZone: zone.nullable().optional() }).strict(),
]);

export const CrmTaskListQuery = z
    .object({
        view: z.enum(CRM_TASK_VIEW_VALUES).optional(),
        /** `me`, `unassigned`, or a member's id. Absent: the whole team. */
        assignee: id.optional(),
        accountId: id.optional(),
        dealId: id.optional(),
        /** The zone "today" is read in. */
        timeZone: zone.optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
        cursor: id.optional(),
    })
    .strip();

export const CrmTaskCreateBody = z
    .object({
        accountId: id,
        dealId: id.nullable().optional(),
        title,
        description: description.nullable().optional(),
        /** Absent: the caller. `null`: nobody yet. */
        assigneeUserId: id.nullable().optional(),
        deadline: CrmTaskDeadlineBody.nullable().optional(),
        /** Or the `Idempotency-Key` header. */
        createKey: z.string().max(128).optional(),
    })
    .strict();

export const CrmTaskEditBody = z
    .object({
        expectedVersion: version,
        title: title.optional(),
        description: description.nullable().optional(),
    })
    .strict();

/** Start, reopen and cancel name only the version they read. */
export const CrmTaskVersionBody = z.object({ expectedVersion: version }).strict();

export const CrmTaskCompleteBody = z
    .object({
        expectedVersion: version,
        /** When it was done (ISO 8601). Absent: now. */
        completedAt: z.string().datetime({ offset: true }).optional(),
    })
    .strict();

export const CrmTaskReassignBody = z
    .object({
        expectedVersion: version,
        /** `null`: nobody. */
        assigneeUserId: id.nullable(),
    })
    .strict();

export const CrmTaskRescheduleBody = z
    .object({
        expectedVersion: version,
        /** `null`: no deadline. */
        deadline: CrmTaskDeadlineBody.nullable(),
    })
    .strict();

export const CrmPrivateNoteListQuery = z
    .object({
        dealId: id.optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
        cursor: id.optional(),
    })
    .strip();

export const CrmPrivateNoteCreateBody = z
    .object({
        dealId: id.nullable().optional(),
        text: noteText,
    })
    .strict();

export const CrmPrivateNoteUpdateBody = z.object({ text: noteText }).strict();
