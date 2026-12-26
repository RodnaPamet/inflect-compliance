/**
 * The sample project's plan (Islestone module 8.2): what it holds, in no
 * language. `texts-en.ts` and `texts-bg.ts` say it, and their type makes both say
 * all of it.
 *
 * It is built in rather than a stored project template: a template belongs to a
 * workspace, and holds no cycle, dependency or page, which are what the sample is
 * there to show.
 *
 * Dates are days from the day it is made, so none is over on that day; one that
 * falls on a weekend moves to the Monday, and an item starts at least three days
 * after what blocks it is due, so the two never meet there. Only `start` is anybody's, and it has no
 * date: nothing in a sample may become a reminder in somebody's inbox.
 */
import type { WorkflowStateCategory, WorkItemPriority } from '@prisma/client';

export const SAMPLE_LANGUAGES = ['en', 'bg'] as const;
export type SampleLanguage = (typeof SAMPLE_LANGUAGES)[number];

/** The sample team's workflow, in order: a team's usual states (`DEFAULT_TEAM_WORKFLOW`) in the sample's language. */
export const SAMPLE_STATES = [
    { key: 'backlog', category: 'BACKLOG', isDefault: false },
    { key: 'todo', category: 'UNSTARTED', isDefault: true },
    { key: 'inProgress', category: 'STARTED', isDefault: false },
    { key: 'inReview', category: 'STARTED', isDefault: false },
    { key: 'done', category: 'DONE', isDefault: false },
    { key: 'cancelled', category: 'CANCELLED', isDefault: false },
] as const satisfies ReadonlyArray<{ key: string; category: WorkflowStateCategory; isDefault: boolean }>;
export type SampleStateKey = (typeof SAMPLE_STATES)[number]['key'];

export type SampleItemKey = 'start' | 'pages' | 'text' | 'design' | 'form' | 'map' | 'check' | 'live' | 'view';

export interface SampleItemPlan {
    key: SampleItemKey;
    state: SampleStateKey;
    priority: WorkItemPriority;
    /** The default types it would be, the first the workspace still has; else its first type. */
    type: 'Feature' | 'Bug' | 'Chore';
    /** Days from the day it is made. */
    startsIn?: number;
    dueIn?: number;
    inCycle?: boolean;
    inMilestone?: boolean;
    /** The items that block it; each stands before it here. */
    blockedBy?: readonly SampleItemKey[];
    /** Whoever asked for the sample. */
    assignToMaker?: boolean;
}

export const SAMPLE_ITEMS: readonly SampleItemPlan[] = [
    { key: 'start', state: 'todo', priority: 'HIGH', type: 'Chore', assignToMaker: true },
    { key: 'pages', state: 'done', priority: 'MEDIUM', type: 'Chore', inCycle: true },
    { key: 'text', state: 'inProgress', priority: 'HIGH', type: 'Feature', startsIn: 0, dueIn: 3, inCycle: true },
    { key: 'design', state: 'todo', priority: 'MEDIUM', type: 'Feature', startsIn: 6, dueIn: 10, inCycle: true, blockedBy: ['text'] },
    { key: 'form', state: 'todo', priority: 'MEDIUM', type: 'Feature', startsIn: 7, dueIn: 16, inMilestone: true },
    { key: 'map', state: 'todo', priority: 'URGENT', type: 'Bug' },
    { key: 'check', state: 'backlog', priority: 'MEDIUM', type: 'Chore', startsIn: 21, dueIn: 23, inMilestone: true, blockedBy: ['design', 'form'] },
    { key: 'live', state: 'backlog', priority: 'HIGH', type: 'Chore', dueIn: 28, inMilestone: true, blockedBy: ['check'] },
    { key: 'view', state: 'todo', priority: 'LOW', type: 'Chore' },
];

/** The cycle runs two weeks from the day it is made, whatever day that is, so it is the current one. */
export const SAMPLE_CYCLE_DAYS = 14;
/** The milestone falls on the day its last item is due. */
export const SAMPLE_MILESTONE_IN = 28;

/** `days` after `today` (`YYYY-MM-DD`), a Saturday or Sunday moved to the Monday after. */
export function sampleDay(today: string, days: number): string {
    const day = new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000);
    const weekday = day.getUTCDay();
    if (weekday === 6) day.setUTCDate(day.getUTCDate() + 2);
    if (weekday === 0) day.setUTCDate(day.getUTCDate() + 1);
    return day.toISOString().slice(0, 10);
}

/** The cycle's first and last day. */
export function sampleCycleSpan(today: string): { startsOn: string; endsOn: string } {
    const last = new Date(Date.parse(`${today}T00:00:00Z`) + (SAMPLE_CYCLE_DAYS - 1) * 86_400_000);
    return { startsOn: today, endsOn: last.toISOString().slice(0, 10) };
}

/** A line of the page: text, and items named by their key, shown as links to them. */
export type SampleLine = ReadonlyArray<string | { item: SampleItemKey }>;

export type SamplePageBlock = { heading: string } | { paragraph: SampleLine } | { list: readonly SampleLine[] };

/** What a language says. */
export interface SampleTexts {
    /** Says that it is a sample: a project has no description, so its name does. */
    projectName: string;
    /** Latin letters: a key is typed, and stands in addresses. */
    keyPrefix: string;
    teamName: string;
    states: Readonly<Record<SampleStateKey, string>>;
    cycleName: string;
    milestoneName: string;
    /** Each description in paragraphs, a blank line between them. */
    items: Readonly<Record<SampleItemKey, { title: string; description: readonly string[] }>>;
    /** The sub-items of `form`. */
    formSubItems: readonly [string, string, string];
    checklist: {
        name: string;
        description: string;
        sections: ReadonlyArray<{
            title: string;
            signOffRequired: boolean;
            checks: ReadonlyArray<{ title: string; guidance: string | null; failNeedsWorkItem: boolean }>;
        }>;
    };
    page: { title: string; blocks: readonly SamplePageBlock[] };
}
