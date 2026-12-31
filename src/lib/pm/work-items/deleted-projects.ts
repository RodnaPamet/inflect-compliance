/**
 * The deleted projects of the PM module's settings, as the page reads them
 * (Islestone module f5). Client-safe: types and one number.
 */

/**
 * Days a deleted project or work item is kept before the nightly purge erases it
 * (Islestone's owner decision of 2026-11-19). Until then it can be restored, and
 * no longer: the purge takes a large project in several transactions, so one that
 * is due may be half gone.
 */
export const DELETED_DAYS = 30;

export interface DeletedProjectData {
    id: string;
    name: string;
    keyPrefix: string;
    /** It was private, and is again once restored, to the same people (8.4d). */
    isPrivate: boolean;
    deletedAt: string;
    /** Who deleted it: their name, or their address when they gave none; null once they are no longer in the workspace. */
    deletedBy: string | null;
    /** The last moment it can be restored. */
    restorableUntil: string;
}

export interface DeletedProjects {
    projects: DeletedProjectData[];
    /** There are more than one list shows. */
    truncated: boolean;
}

/** One of the projects that keep a team from being deleted (`TEAM_HAS_PROJECTS`). */
export interface ProjectOfTeam {
    id: string;
    name: string;
    keyPrefix: string;
    status: 'ACTIVE' | 'ARCHIVED' | 'DELETED';
    /** Of a deleted one: the last moment it can be restored. */
    restorableUntil: string | null;
}

/** What the refusal to delete a team says of its projects. */
export interface TeamHasProjectsDetails {
    reason: 'TEAM_HAS_PROJECTS';
    /** The first few the reader sees: live ones, archived ones, deleted ones. */
    projects: ProjectOfTeam[];
    /** How many more they see. */
    more: number;
    /** How many are private and not theirs to see: counted, not named (8.4b). */
    unseen: number;
}

/** The last moment something deleted at `deletedAt` can be restored. */
export const restorableUntil = (deletedAt: Date): Date => new Date(deletedAt.getTime() + DELETED_DAYS * 86_400_000);
