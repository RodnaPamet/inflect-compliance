/**
 * Request schemas for the PM module's pages (Islestone module A24, A34d;
 * Islestone's `src/lib/schemas/page.ts`, sub-phase 4.1a, same licensor). The
 * usecases sanitise and check what these let through (lengths after
 * sanitising, the tree's rules under the page-tree lock).
 */
import { z } from 'zod';

import { CANVAS_PAGE_KINDS } from '@/lib/pm/canvas/kind';
import { COMMENT_UPLOADS_MAX } from '@/lib/pm/files/attachments';
import { COMMENT_ANCHOR_MAX, COMMENT_ANCHOR_PATTERN } from '@/lib/pm/pages/comments';
import { PAGE_KINDS, PAGE_TITLE_MAX } from '@/lib/pm/pages/types';
import { PAGE_VERSION_NAME_MAX } from '@/lib/pm/pages/versions';

import { itemTextInputSchema } from './work-item.schemas';

const Id = z.string().min(1).max(64);

/** Where a page goes among its new siblings: after one, before one, or last. */
const placement = {
    afterId: Id.nullish(),
    beforeId: Id.nullish(),
};

const NAME_ONE_TREE = 'Name the workspace or one project.';

/** Which tree a read names: `scope=workspace`, or a project. */
export const PageTreeQuerySchema = z
    .object({
        scope: z.enum(['workspace']).optional(),
        projectId: Id.optional(),
        parentId: Id.optional(),
        after: Id.optional(),
    })
    .strict()
    .refine((q) => (q.scope === 'workspace') !== (q.projectId !== undefined), NAME_ONE_TREE);

export const DeletedPagesQuerySchema = z
    .object({ scope: z.enum(['workspace']).optional(), projectId: Id.optional() })
    .strict()
    .refine((q) => (q.scope === 'workspace') !== (q.projectId !== undefined), NAME_ONE_TREE);

/** `GET /pm/pages/search`: a title, optionally in one tree. */
export const PageSearchQuerySchema = z
    .object({ q: z.string().max(200), scope: z.enum(['workspace']).optional(), projectId: Id.optional() })
    .strict()
    .refine((q) => !(q.scope === 'workspace' && q.projectId !== undefined), 'Name the workspace or one project, not both.');

export const CreatePageSchema = z
    .object({
        /** null: a workspace page. */
        projectId: Id.nullable(),
        parentId: Id.nullish(),
        title: z.string().max(PAGE_TITLE_MAX * 2).optional(),
        /** A text page, or a canvas (A29a); chosen here for good. */
        kind: z.enum(PAGE_KINDS).optional(),
        /** What a canvas holds (A34d): a whiteboard when absent. */
        canvasKind: z.enum(CANVAS_PAGE_KINDS).optional(),
        ...placement,
    })
    .strict()
    .refine((b) => b.canvasKind === undefined || b.kind === 'CANVAS', { message: 'A canvas kind names a canvas.', path: ['canvasKind'] });

export const RenamePageSchema = z.object({ title: z.string().max(PAGE_TITLE_MAX * 2) }).strict();

export const MovePageSchema = z
    .object({
        /** The tree it goes to: null the workspace's, else a project's. */
        projectId: Id.nullable(),
        /** The new parent in that tree; null: the top level. */
        parentId: Id.nullable(),
        /** The mover was told that the move changes who sees the pages (409 `MOVE_CHANGES_WHO_SEES`), and wants it (8.4d). */
        confirmWhoSees: z.boolean().optional(),
        ...placement,
    })
    .strict();

// ── A26b: comments ──

const AnchorHalf = z.string().max(COMMENT_ANCHOR_MAX).regex(COMMENT_ANCHOR_PATTERN);

/** A new comment or reply; a reply names its root and carries no anchor. */
export const CreatePageCommentSchema = z
    .object({
        body: itemTextInputSchema(20_000),
        parentCommentId: Id.nullish(),
        anchor: z.object({ from: AnchorHalf, to: AnchorHalf }).strict().nullish(),
        /** The author's own finished uploads for this comment (A32a). */
        uploadIds: z.array(Id).max(COMMENT_UPLOADS_MAX).optional(),
    })
    .strict()
    .refine((b) => !(b.parentCommentId && b.anchor), 'A reply takes no anchor.');

export const EditPageCommentSchema = z.object({ body: itemTextInputSchema(20_000) }).strict();

export const ResolvePageCommentSchema = z.object({ resolved: z.boolean() }).strict();

// ── A27a: versions ──

export const SavePageVersionSchema = z.object({ name: z.string().max(PAGE_VERSION_NAME_MAX * 2).nullish() }).strict();

/** `GET /pm/pages/:id/export` (A27c; Islestone's decision 365): Markdown alone; the print view is the browser's PDF. */
export const PageExportQuerySchema = z.object({ format: z.literal('md') }).strict();
