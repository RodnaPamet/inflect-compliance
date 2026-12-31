/**
 * Public links as the module's own pages read them (Islestone module 8.4e): never the
 * address, which is shown once, to whoever made the link, and kept nowhere.
 * Client-safe.
 */

/** A link that opens today, as everybody who sees its project or page may know of it. */
export interface PublicLinkData {
    /** `YYYY-MM-DD`: the last day it opens. */
    readonly lastDay: string;
    readonly madeAt: string;
    /** Who made it; null when they are no longer known. */
    readonly madeBy: string | null;
    /** `YYYY-MM-DD`, or null when nobody opened it yet. */
    readonly lastOpenedOn: string | null;
}

/** What a project's page and a page's own page show of its public link. */
export interface PublicLinkState {
    readonly link: PublicLinkData | null;
    /** Whether the reader may make a link here now, or end the one there is. */
    readonly mayShare: boolean;
    /** The days the end may be chosen from, in the workspace's calendar: null where no link can be made. */
    readonly days: { readonly today: string; readonly suggested: string; readonly latest: string } | null;
}

/** The answer to making one: the address, this once. */
export interface MadePublicLink {
    readonly link: PublicLinkData;
    /** The whole address where the deployment knows its own, else the path. */
    readonly address: string;
}

/** One row of the workspace's list. */
export interface ListedPublicLink extends PublicLinkData {
    readonly id: string;
    readonly shows: 'roadmap' | 'page';
    readonly name: string;
    /** Where it lives in the module, from the workspace's root. */
    readonly path: string;
}

export interface PublicLinkSettingsData {
    readonly linksOn: boolean;
    readonly version: number;
    /** Only an Owner of the module turns them on or off. */
    readonly mayChange: boolean;
    readonly links: readonly ListedPublicLink[];
}
