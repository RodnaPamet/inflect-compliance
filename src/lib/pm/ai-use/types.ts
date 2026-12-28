/**
 * What Settings, AI use shows (Islestone module 8.1c). Client-safe: types, and how
 * many projects a month lists.
 */

/** The most projects one month lists, those that used most first. The rest are in one line. */
export const AI_USE_PROJECTS = 20;

/** How often a model was asked, and what that came to. */
export interface AiUsePart {
    readonly count: number;
    readonly tokens: number;
}

/** A project the reader sees, and what agents used on its items. */
export interface AiUseProject extends AiUsePart {
    readonly id: string;
    readonly name: string;
    /** Its page's address. */
    readonly keyPrefix: string;
    readonly isPrivate: boolean;
}

export interface AiUseMonth {
    /** `YYYY-MM`, UTC. */
    readonly month: string;
    readonly tokens: number;
    /** Agents' runs on work items. */
    readonly runs: AiUsePart;
    /** Drafted texts and suggestions. They are kept by month and not by project. */
    readonly answers: AiUsePart;
    /** The runs again, by project. */
    readonly projects: readonly AiUseProject[];
    /** The runs of every other project: of those the reader does not see, those that are deleted, and those past the list. Null when there were none. */
    readonly otherProjects: AiUsePart | null;
}

/** The month against what the plan includes, all workspaces of the organization together. */
export interface AiUseLimit {
    readonly used: number;
    readonly allowance: number;
    readonly standing: 'FREE' | 'NEAR' | 'USED_UP';
    /** When a used-up amount is whole again. */
    readonly renewsAt: string;
}

export interface AiUseData {
    /** This month first, then those before it whose rows are all still there. */
    readonly months: readonly AiUseMonth[];
    /** Null: no limit. Today it is null for everybody. */
    readonly limit: AiUseLimit | null;
}
