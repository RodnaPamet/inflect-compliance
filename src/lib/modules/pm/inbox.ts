/**
 * The PM Inbox's client-safe shapes (Islestone module A12f; Islestone's
 * `src/lib/notifications/inbox.ts`, same licensor; its owner decision 134):
 * the three views, one row as the routes answer it, and a page of them.
 */
import type { PreferenceType } from './notification-preferences';

/** The tabs: Unread, All (not Done) and Done. */
export const INBOX_VIEWS = ['unread', 'all', 'done'] as const;
export type InboxView = (typeof INBOX_VIEWS)[number];

/**
 * The most unread rows the count looks at. Each one's record is asked again
 * before it is counted, so the count is bounded: at this many it reads "99+".
 */
export const INBOX_COUNT_CAP = 100;

/** One notification. `title` and `message` are the stored English; the reader's side words them (`localizedStockNotification`). */
export interface InboxRowData {
    id: string;
    type: PreferenceType;
    title: string;
    message: string;
    read: boolean;
    archivedAt: string | null;
    linkUrl: string | null;
    createdAt: string;
}

export interface InboxPageData {
    items: InboxRowData[];
    pageInfo: { nextCursor?: string; hasNextPage: boolean };
    /** The unread rows still in the Inbox, at most `INBOX_COUNT_CAP`. */
    unreadCount: number;
}
