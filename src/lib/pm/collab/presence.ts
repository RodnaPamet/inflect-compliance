/**
 * Presence's one vocabulary and its pure rules (Islestone module A28c;
 * Islestone's `src/lib/collab/presence.ts`, sub-phase 4.3c, same licensor; its
 * ADR 0005 §5, owner decisions 433 to 436).
 *
 * Client-safe: the collaboration server keeps an item's presence state to
 * `itemPresenceState`, and "Here now" reads the states it receives through
 * `hereNowPeople`, so both sides spell the state the same way.
 *
 *   - What a state says (decision 435): the person, set by the server from the
 *     connection (`user`: id, name, colour), and from the client only `doing`
 *     (`viewing`, `editingDescription`, `writingComment`) and `idle` (the tab
 *     hidden for 2 minutes). Nothing a person types, and no cursor, enters an
 *     item's state.
 *   - Who is shown (decisions 433 and 436): everyone else with the item or page
 *     open, each person once however many tabs they have, the most engaged
 *     state of theirs winning; up to five, then "+N".
 *
 * A canvas's own (a pointer and the selected shapes) is `../canvas/presence.ts`;
 * "Here now" beside its title reads it as a page's.
 */

/** What a person is doing in an item (decision 435), most engaged last. */
export const PRESENCE_DOINGS = ['viewing', 'writingComment', 'editingDescription'] as const;
export type PresenceDoing = (typeof PRESENCE_DOINGS)[number];

/** A tab hidden this long, with no input, shows its person dimmed (decision 435). */
export const PRESENCE_IDLE_AFTER_MS = 2 * 60 * 1000;

/** "Here now" shows this many people, then "+N" (decision 433). */
export const HERE_NOW_SHOWN = 5;

/** The user the collaboration server writes into every state. */
export interface PresenceUser {
    id: string;
    name: string;
    color: string;
}

function isDoing(value: unknown): value is PresenceDoing {
    return typeof value === 'string' && (PRESENCE_DOINGS as readonly string[]).includes(value);
}

/**
 * An item's presence state as the server keeps it: the user it sets, and the
 * client's `doing` and `idle`, anything else dropped (decision 435). An
 * unknown `doing` reads as viewing; `idle` only when it is `true`.
 */
export function itemPresenceState(state: Record<string, unknown>, user: PresenceUser): { user: PresenceUser; doing: PresenceDoing; idle: boolean } {
    return { user, doing: isDoing(state.doing) ? state.doing : 'viewing', idle: state.idle === true };
}

/** One person in "Here now". `doing` is `null` where the surface says only who (a page). */
export interface HereNowPerson {
    userId: string;
    name: string;
    color: string;
    doing: PresenceDoing | null;
    idle: boolean;
}

export interface HereNowPeople {
    shown: HereNowPerson[];
    more: HereNowPerson[];
}

/** Is `a` more engaged than `b`: present over idle, then the higher doing. */
function moreEngaged(a: HereNowPerson, b: HereNowPerson): boolean {
    if (a.idle !== b.idle) return !a.idle;
    return PRESENCE_DOINGS.indexOf(a.doing ?? 'viewing') > PRESENCE_DOINGS.indexOf(b.doing ?? 'viewing');
}

/**
 * The people "Here now" shows from an awareness's states: everyone but the
 * viewer (by person, so their other tabs are not shown either), each person
 * once, only states the server named (a state with no `user` id is not yet
 * seen by the server), present before idle, then by name. `withDoing: false`
 * leaves what they do unsaid (a page, whose carets show it).
 */
export function hereNowPeople(
    states: Iterable<[number, Record<string, unknown>]>,
    viewerUserId: string,
    { withDoing }: { withDoing: boolean },
): HereNowPeople {
    const byPerson = new Map<string, HereNowPerson>();
    for (const [, state] of states) {
        const user = state.user as Partial<PresenceUser> | undefined;
        if (!user || typeof user.id !== 'string' || !user.id || user.id === viewerUserId) continue;
        const person: HereNowPerson = {
            userId: user.id,
            name: typeof user.name === 'string' ? user.name : '',
            color: typeof user.color === 'string' ? user.color : '',
            doing: withDoing ? (isDoing(state.doing) ? state.doing : 'viewing') : null,
            idle: state.idle === true,
        };
        const seen = byPerson.get(person.userId);
        if (!seen || moreEngaged(person, seen)) byPerson.set(person.userId, person);
    }
    const people = [...byPerson.values()].sort((a, b) => {
        if (a.idle !== b.idle) return a.idle ? 1 : -1;
        return a.name.localeCompare(b.name) || (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0);
    });
    return { shown: people.slice(0, HERE_NOW_SHOWN), more: people.slice(HERE_NOW_SHOWN) };
}
