/**
 * Who can see a project, as the pages read and ask it (Islestone module 8.4d;
 * Islestone's roadmap 8.4, same licensor). Client-safe: types, a few numbers and a sum.
 */

/** People one private project may hold. */
export const PROJECT_PEOPLE_MAX = 500;

/**
 * Private projects one workspace may hold, archived and deleted ones too. Every read
 * of somebody who is not an Owner names the projects they see, and past two thousand
 * the list of a workspace's items is measurably slower (the module map, 8.4b).
 */
export const PRIVATE_PROJECTS_MAX = 2_000;

/** Projects one list of people may be asked for at once: who sees every one of them. */
export const PEOPLE_OF_MANY_MAX = 20;

/** People and names a preview says one by one; the rest are a number. */
export const ENDS_SHOWN = 20;

/**
 * What somebody holds in a project that is taken off them once they no longer see it.
 * Closed work items keep who did them.
 */
export const TAKEN_OFF = ['ASSIGNEE', 'WAITING_ON', 'PERSON_FIELD', 'REVIEWER', 'WATCHER', 'DELEGATE', 'PAGE_WATCHER', 'SIGNER', 'REPORT_WRITER', 'TEMPLATE', 'INTAKE'] as const;

/** What stays as it is written and has no effect while they do not see it: a repeat of theirs goes on hold, a report is not sent to them, their calendar loses its dates. */
export const STOPS = ['REPEAT', 'REPORT_READER', 'CALENDAR'] as const;

export type TakenOff = (typeof TAKEN_OFF)[number];
export type HeldAs = TakenOff | (typeof STOPS)[number];
export const HELD_AS: readonly HeldAs[] = [...TAKEN_OFF, ...STOPS];

/** How many work items, pages, reports or templates; for `CALENDAR`, the calendars. */
export type Held = Partial<Record<HeldAs, number>>;

/** Several holdings together, by the way of being named; one without a number counts once. */
export function addedUp(rows: ReadonlyArray<{ as: HeldAs; count?: number }>): Held {
    const held: Held = {};
    for (const { as, count = 1 } of rows) held[as] = (held[as] ?? 0) + count;
    return held;
}

export interface PersonInProject {
    userId: string;
    name: string | null;
    email: string;
    image: string | null;
}

/** Somebody who is in a private project, or sees it as an Owner. */
export interface ProjectPersonData extends PersonInProject {
    /** They were put in; an Owner who was not sees the project all the same. */
    isIn: boolean;
    isOwner: boolean;
    /** Their membership is deactivated, or they have no seat: they see the project again once they are back. */
    isAway: boolean;
    /** Away for want of a seat in Islestone (8.1d). */
    withoutSeat?: true;
    /** The firm they are from, where they are from one (8.4h). */
    firm: string | null;
}

export interface ProjectAccessData {
    projectId: string;
    isPrivate: boolean;
    /** Of a private project: who is in it, then the Owners who are not. Empty for an open one, which everybody with a role in Islestone sees. */
    people: ProjectPersonData[];
    /** The reader may change who sees it. */
    canManage: boolean;
    /** The reader is in it, and may leave. */
    isIn: boolean;
}

/** Things by number, with the first few names where the reader may see them. */
export interface CountedNames {
    count: number;
    names: string[];
}

/** What a change of who sees a project ends or changes: what the dialog says first, and what the act then answers with. */
export interface ProjectAccessEnds {
    /** People who see the project now and will not. */
    losing: { count: number; people: PersonInProject[] };
    /** People who do not see it now and will. */
    gaining: number;
    /** What the people who lose it hold there, together, and each. */
    held: Held;
    heldBy: Array<{ userId: string; name: string | null; held: Held }>;
    /** Null when the project does not go from open to private, or back: these do not change. */
    workspace: {
        /** The workspace's rules and webhooks that are on: they no longer hear a private project, and hear an opened one. */
        rules: CountedNames;
        webhooks: CountedNames;
        /** Deliveries to the workspace's webhooks that were queued before, and still go out. */
        deliveries: number;
        /** API keys that name no project: they lose a private one. */
        apiKeys: number;
        /** Shared views and dashboards that name it: others read "a project you cannot see" there. */
        views: number;
        dashboards: number;
        /** Its own rules and webhooks, and the Slack channels its rules post to: they go on. */
        ownRules: number;
        ownWebhooks: number;
        ownChannels: CountedNames;
        /** Rules of the workspace that make work items in it: they go on. */
        makingItems: number;
        /** Links that show its roadmap or one of its pages to anybody: they end, for good (8.4e). */
        publicLinks: number;
        /** Proposals of agents from before private projects were known: they leave everybody's queue but the Owners', until they lapse. */
        olderProposals: number;
    } | null;
}

/** What the preview is asked about. */
export type ProjectAccessChange =
    | { to: 'PRIVATE'; userIds: string[] }
    | { to: 'OPEN' }
    | { to: 'WITHOUT'; userId: string };

/** What a move into or out of a private project changes for people: the details of the refusal that asks first. */
export interface MoveChangesSight {
    reason: 'MOVE_CHANGES_WHO_SEES';
    /** People who see it now and would not. */
    losing: { count: number; names: string[] };
    /** People who do not see it now and would. */
    gaining: number;
    /** How many of each are guests, people of other companies (8.4g). */
    guests?: { losing: number; gaining: number };
    /** What is taken off the people who lose it. */
    held: Held;
}
