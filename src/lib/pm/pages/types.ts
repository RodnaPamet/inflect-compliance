/**
 * Client-safe shapes and limits of the PM module's pages (Islestone module
 * A24; Islestone's `src/lib/pages/types.ts`, sub-phase 4.1a, same licensor).
 * The routes answer these; the pages and the data hook read them. A page's
 * content is only in `StoredPageContentData` (A25): the collaborative editor
 * reads the body from the collaboration server, never from a page read.
 */

import type { CanvasPageKind } from '../canvas/kind';
import type { CanvasRecord } from '../canvas/schema';
import type { PackDatasheet, PackUnderlayLine } from '../electrical/pack';

/** A page title's length (Islestone's decision 343; CHECK `Page_title_length`). */
export const PAGE_TITLE_MAX = 200;
/** The title a create gets when it names none. */
export const PAGE_DEFAULT_TITLE = 'Untitled';
/** Children one tree read returns at once; the next page through `after`. */
export const PAGE_CHILDREN_PAGE = 200;
/** A title search needs at least this many characters. */
export const PAGE_SEARCH_MIN = 2;
/** The most pages one title search answers. */
export const PAGE_SEARCH_TAKE = 50;

/** What a page's body is: a text document or a canvas, chosen at create (A29; Islestone's decision 376). */
export const PAGE_KINDS = ['TEXT', 'CANVAS'] as const;
export type PageKindValue = (typeof PAGE_KINDS)[number];

/** Which tree a page is in: a project's, or the workspace's (Islestone's decision 341). */
export type PageScope = { kind: 'workspace' } | { kind: 'project'; projectId: string; keyPrefix: string; name: string; archived: boolean; /** Only its people and the Owners see it (8.4d). */ isPrivate?: boolean };

/** A page as the tree, the header and the routes show it. */
export interface PageData {
    id: string;
    /** NULL: a workspace page. */
    projectId: string | null;
    parentId: string | null;
    title: string;
    kind: PageKindValue;
    /** What a canvas holds, a whiteboard's shapes or an electrical design's (A34d); null on a text page. */
    canvasKind: CanvasPageKind | null;
    /** The row's title and placement; a rename names it (`If-Match`). */
    version: number;
    createdByUserId: string;
    createdAt: string;
    updatedAt: string;
    /** When the body was last stored (A25); null until then. */
    contentUpdatedAt: string | null;
}

/** A page in a tree read: its live subpages counted, so the tree knows whether to offer "Expand". */
export interface PageNode extends PageData {
    childCount: number;
}

/** One tree read: a parent's live children in order, and the next page's cursor. */
export interface PageChildren {
    pages: PageNode[];
    /** The id to pass as `after` for the next page; null when this was the last. */
    nextAfter: string | null;
}

/** An ancestor on the breadcrumb, root first. */
export interface PageCrumb {
    id: string;
    title: string;
}

/** What the server lets the caller do on a page or in a tree (`pageAffordances`). */
export interface PageAffordances {
    view: boolean;
    /** Create a page in this tree (and a subpage, while it fits). */
    create: boolean;
    /** Rename, move and reorder. */
    edit: boolean;
    /** Delete, restore and read the Deleted list. */
    delete: boolean;
}

/** A page's own view: the row, its tree, its ancestors and its subpages. */
export interface PageDetail {
    page: PageData;
    scope: PageScope;
    ancestors: PageCrumb[];
    /** Its level in the tree: 1 for a top-level page. */
    level: number;
    /** Whether a subpage still fits under it (Islestone's decision 341). */
    subpageFits: boolean;
    children: PageChildren;
    affordances: PageAffordances;
    /** The deployment opened attachments (A32c); absent: no view asks for a file. */
    files?: true;
}

/** A page a title search found (the move dialog's parents). */
export interface PageSearchHit {
    id: string;
    title: string;
    projectId: string | null;
}

/** A deleted page in the Deleted list: only a group's root restores it. */
export interface DeletedPageData {
    id: string;
    projectId: string | null;
    parentId: string | null;
    title: string;
    deletedAt: string;
    deletedByUserId: string | null;
    deletionId: string;
    /** Pages deleted with it, itself included. */
    groupSize: number;
}

/** A tree, as the client names it: the workspace's, or a project's. */
export type PageTreeKey = { kind: 'workspace' } | { kind: 'project'; projectId: string };

/** A tree a page may move to, as the server offered it (the move dialog). */
export interface PageTreeOption {
    key: PageTreeKey;
    label: string;
    /** The project of the tree, so that whoever chooses it reads that it is private (8.4d). */
    project?: { name: string; keyPrefix: string; isPrivate: boolean };
}

/** What the token route answers the editor's provider (A25). */
export interface CollaborationToken {
    token: string;
    /** The document's name on the collaboration server. */
    documentName: string;
    /** `read`: the editor shows the page and sends no change. */
    access: 'write' | 'read';
    expiresInMs: number;
    refreshInMs: number;
}

/** A page's stored content, shown read-only when the editor cannot be reached (A25). */
export interface StoredPageContentData {
    /**
     * The validated document (ProseMirror JSON), or null while nothing was ever
     * stored. A canvas's is a list of its shapes' texts in reading order (A29a).
     */
    content: Record<string, unknown> | null;
    contentUpdatedAt: string | null;
}

/** What an electrical design's documentation pack prints beside the drawing (A34h). */
export interface ElectricalPackPrintData {
    /** The canvas's listed files. */
    datasheets: PackDatasheet[];
    /** Each underlay, drawn or named with why not. */
    underlays: PackUnderlayLine[];
}

/**
 * A page to print (A27c): its title and its stored document. `electrical` is an
 * electrical design's stored records, while the workspace has electrical design
 * on (A34g): its drawing and what its tables are read from; with `pack`, printed
 * as its documentation pack (A34h).
 */
export interface PagePrintData extends StoredPageContentData {
    id: string;
    title: string;
    electrical: { records: CanvasRecord[]; pack: ElectricalPackPrintData | null } | null;
}

/** Nothing stored, or empty paragraphs alone. */
export const isBlankDocument = (content: Record<string, unknown> | null): boolean =>
    ((content?.content ?? []) as Array<{ type?: string; content?: unknown[] }>).every((block) => block.type === 'paragraph' && !block.content?.length);

/** At most this many ids in one page refs read (`GET /pm/pages/refs?ids=`, A26a). */
export const PAGE_REFS_MAX = 100;

/** A page link's chip: the page's current title, or "No access" alike for a missing, deleted or unreadable page (A26a). */
export type PageRefData = { id: string; access: 'read'; title: string; projectId: string | null } | { id: string; access: 'none' };

/** The people a page's body has recorded: a person chip is drawn only for these (A26a). */
export interface PageMentionsData {
    mentions: string[];
}

/** Whether the caller follows a page, and how many people do (A26a). */
export interface PageWatchData {
    watching: boolean;
    watchers: number;
}
