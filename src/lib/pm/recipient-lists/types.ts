/**
 * Recipient lists' client-safe shapes, limits and paths (Islestone module
 * A12g; Islestone's `src/lib/recipient-lists/types.ts`, sub-phase 2.7e, same
 * licensor; its owner decisions 138 to 142 and ADR 0006 "Recipient list"). A
 * recipient list is a named set of people to notify: the workspace's
 * (`projectId` null) or one project's.
 */

/** A list name's longest length, after sanitising (CHECKed in the migration). */
export const RECIPIENT_LIST_NAME_MAX = 80;
/** A list description's longest length (CHECKed in the migration). */
export const RECIPIENT_LIST_DESCRIPTION_MAX = 500;
/** The most people one list holds (as an intake's notify list). */
export const RECIPIENT_LIST_MEMBERS_MAX = 500;

export interface RecipientListData {
    id: string;
    /** `null`: a workspace list. */
    projectId: string | null;
    name: string;
    description: string | null;
    archived: boolean;
    /** The people on the list, as stored (an active member with a role in the module when added). */
    memberUserIds: string[];
    createdAt: string;
    updatedAt: string;
}

/** What the server offers a viewer, asked from the same predicates the usecases assert. */
export interface RecipientListAffordances {
    /** Create, rename, change, archive and restore workspace lists (`pm_admin.manage`). */
    manageWorkspaceLists: boolean;
    /** Create, rename, change, archive and restore a project's lists (`pm_projects.edit`). */
    manageProjectLists: boolean;
}

/** The outcome of adding a list to an item's watchers (Islestone's decision 139: a copy). */
export interface RecipientListWatchersResult {
    listId: string;
    /** The people who now watch the item and did not before. */
    added: string[];
    /** The list's people who already watched it. */
    alreadyWatching: string[];
    /** How many of the list's people were left out: no longer active, or unable to see the item. */
    skipped: number;
}
