/**
 * The PM module's change notice, client-safe (Islestone; module map, F2;
 * Islestone's owner decisions 360, 427 and 428). The server publishes through
 * it (`./publish.ts`) and the browser's stream client parses every event with
 * it, so an older tab drops a kind it does not know rather than misreading it.
 * Strict: a notice names what changed and nothing else, never a title, name,
 * body or value.
 *
 * The kinds are Islestone's whole set, so each feature area's writers record
 * theirs as they land (module map, F2: "moved forward so every later writer
 * records its notices as it lands"); nothing records one before its table
 * exists. A new kind is added here, to `noticeReaches` and to the schema's
 * content-refusal test.
 *
 * Copied from Islestone (`src/lib/live/notice-schema.ts`), same licensor.
 */
import { z } from 'zod';

/** An id as notices carry it: a cuid, a workspace slug-free id. */
export const NoticeId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const Id = NoticeId;
const Version = z.number().int().min(0).max(2_147_483_647);
const UpsertOrDelete = z.enum(['upsert', 'delete']);

/** The sub-resources of a work item whose change moves no version (decision 428). */
export const WORK_ITEM_PARTS = ['comments', 'activity', 'watchers', 'links', 'relations', 'labels', 'review', 'fields', 'subItems', 'attachments', 'delegate'] as const;
export type WorkItemPart = (typeof WORK_ITEM_PARTS)[number];

/**
 * A `page` notice's operations: 4.1b's three that touch access, 4.3a's
 * `comments` (decision 487) and 4.4c's `attachments` (the page's files or a
 * file's check changed).
 */
export const PAGE_NOTICE_OPS = ['delete', 'move', 'scope', 'comments', 'attachments'] as const;
export type PageNoticeOp = (typeof PAGE_NOTICE_OPS)[number];

/** Does a `page` notice say the page went, moved or changed tree (the ops a connection's access is re-read for)? */
export function pageOpTouchesAccess(op: PageNoticeOp): boolean {
    return op === 'delete' || op === 'move' || op === 'scope';
}

export const ChangeNoticeSchema = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('access'), userId: Id }).strict(),
    // `comments`: the page's comments changed (decision 487, amending 428); nothing about access.
    // `projectId` (8.4b) is absent for a workspace page.
    z.object({ kind: z.literal('page'), op: z.enum(PAGE_NOTICE_OPS), pageId: Id, projectId: Id.optional() }).strict(),
    z.object({ kind: z.literal('workItem'), op: UpsertOrDelete, id: Id, projectId: Id, fromProjectId: Id.optional(), version: Version }).strict(),
    z.object({ kind: z.literal('workItemOrder'), id: Id, projectId: Id }).strict(),
    z.object({ kind: z.literal('workItemPart'), id: Id, projectId: Id, part: z.enum(WORK_ITEM_PARTS) }).strict(),
    z.object({ kind: z.literal('resync'), projectId: Id }).strict(),
    z.object({ kind: z.literal('project'), op: UpsertOrDelete, id: Id, version: Version }).strict(),
    z.object({ kind: z.literal('cycle'), op: UpsertOrDelete, id: Id }).strict(),
    z.object({ kind: z.literal('milestone'), op: UpsertOrDelete, id: Id, projectId: Id }).strict(),
    z.object({ kind: z.literal('savedView'), op: UpsertOrDelete, id: Id, userId: Id.optional(), projectId: Id.optional() }).strict(),
    z.object({ kind: z.literal('notification'), userId: Id }).strict(),
    z.object({ kind: z.literal('pageTree'), projectId: Id.optional() }).strict(),
    // Sub-phase 4.5b: a checklist (or a new version of it) changed; `projectId` absent for a workspace checklist.
    z.object({ kind: z.literal('checklist'), op: z.literal('upsert'), id: Id, projectId: Id.optional() }).strict(),
    // Sub-phase 4.5b: a record, one of its results or sign-offs, or its evidence changed.
    z.object({ kind: z.literal('checklistRecord'), op: z.literal('upsert'), id: Id, projectId: Id, version: Version }).strict(),
    // Sub-phase 5.1b: an automation rule was made, changed, held, turned on or off, or archived; `projectId` absent for a workspace rule.
    z.object({ kind: z.literal('automationRule'), id: Id, projectId: Id.optional() }).strict(),
]);
export type ChangeNotice = z.infer<typeof ChangeNoticeSchema>;
export type ChangeNoticeKind = ChangeNotice['kind'];

/** Every kind, in the schema's order (the metric's attribute values). */
export const CHANGE_NOTICE_KINDS: readonly ChangeNoticeKind[] = [
    'access', 'page', 'workItem', 'workItemOrder', 'workItemPart', 'resync', 'project', 'cycle', 'milestone', 'savedView', 'notification', 'pageTree', 'checklist', 'checklistRecord', 'automationRule',
];

/** A serialised notice is at most this long (ADR 0005 §8). */
export const NOTICE_MAX_LENGTH = 512;

/** Parse one message off a channel; anything that is not exactly a notice is `null`. */
export function parseChangeNotice(message: string): ChangeNotice | null {
    if (message.length > NOTICE_MAX_LENGTH) return null;
    try {
        const parsed = ChangeNoticeSchema.safeParse(JSON.parse(message));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

