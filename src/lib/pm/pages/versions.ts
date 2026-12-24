/**
 * Client-safe shapes of a PM page's versions (Islestone module A27a;
 * Islestone's `src/lib/pages/versions.ts`, sub-phase 4.1e, same licensor; its
 * owner decisions 348 to 350). The routes answer these; the Versions page
 * reads them.
 */
import type { CanvasRecord } from '../canvas/schema';
import type { PageData } from './types';

/** A saved version's name (the CHECK `PageVersion_name`). */
export const PAGE_VERSION_NAME_MAX = 120;

/** The current content's id in the version routes. */
export const CURRENT_VERSION_ID = 'current';

/** How a version was made (Islestone's ADR 0006, "Page version"). */
export type PageVersionOrigin = 'AUTOMATIC' | 'SAVED' | 'BEFORE_RESTORE';

export interface PageVersionData {
    id: string;
    number: number;
    origin: PageVersionOrigin;
    /** A saved version's name; null otherwise or when none was given. */
    name: string | null;
    createdAt: string;
    /** Who saved or restored; null for an automatic version. */
    createdByUserId: string | null;
    /** Who edited the content since the version before it. */
    contributorIds: string[];
}

export interface PageVersionsData {
    page: PageData;
    /** When the page's content was last stored ("Current"); null while never stored. */
    currentAt: string | null;
    versions: PageVersionData[];
    /** More versions exist than the list holds (it shows the newest). */
    truncated: boolean;
    /** The names of the people the list names, for a reader of work items; empty otherwise. */
    people: Record<string, string>;
    /** Asked on the server: a person who edits the page, in a tree that takes writes. */
    affordances: { save: boolean; restore: boolean };
}

/** A version's content, or the current content (`id` `current`). */
export interface PageVersionContentData {
    id: string;
    /** Null for the current content. */
    number: number | null;
    /**
     * The validated document, drawn as a stored page is (`StoredPageText`):
     * it names people, items and pages by id only, and each is read again for
     * the reader. Null while the page was never stored.
     */
    content: Record<string, unknown> | null;
    /** The same content as Markdown, its references resolved for this reader: the compare's input. */
    markdown: string;
    /** A canvas's validated records (A30b): what its version is drawn and compared from. Absent on a text page. */
    canvas?: { records: CanvasRecord[] };
}

/** What a save or a restore answered. */
export interface PageVersionWriteData {
    version: { id: string; number: number };
    /** A restore: the version recorded before it (null while the next store has not recorded it). */
    beforeRestoreVersion?: { id: string; number: number } | null;
}
