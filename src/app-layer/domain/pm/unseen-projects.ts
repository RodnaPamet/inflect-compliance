/**
 * A stored setting that names projects, as somebody who does not see one of them
 * reads it and writes it back (Islestone module 8.4b; Islestone's roadmap 8.4,
 * same licensor).
 *
 * A shared view, a dashboard, a rule of the whole workspace: each holds filters and
 * settings that may name a project by its id, and people read them who are not in
 * that project once it is private. They read {@link UNSEEN_PROJECT} in its place, so
 * no id leaves, and what the setting means stays: a filter of that project alone
 * finds nothing, where a filter with the id taken out would find everything.
 *
 * Whoever then saves the setting sends the stand-in back, and it is turned into what
 * was stored, so nobody drops a project from a filter without knowing it.
 */

/** Stands for the projects a reader does not see. No id is written like it. */
export const UNSEEN_PROJECT = 'unseen-project';

/** Every text of a JSON value, changed by `of`; a list may give several for one, and holds each once. */
function rewrite(value: unknown, of: (text: string) => readonly string[]): unknown {
    if (typeof value === 'string') return of(value)[0] ?? value;
    if (Array.isArray(value)) return [...new Set(value.flatMap((v: unknown): unknown[] => (typeof v === 'string' ? [...of(v)] : [rewrite(v, of)])))];
    if (value && Object.getPrototypeOf(value) === Object.prototype) return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, rewrite(v, of)]));
    return value;
}

/** The setting as its reader may see it. */
export function withoutUnseen<T>(setting: T, unseen: ReadonlySet<string>): T {
    return unseen.size === 0 ? setting : (rewrite(setting, (text) => [unseen.has(text) ? UNSEEN_PROJECT : text]) as T);
}

/** What the reader sends back, with the projects of the stored setting they were not shown. */
export function withUnseenBack<T>(sent: T, stored: unknown, unseen: ReadonlySet<string>): T {
    if (unseen.size === 0) return sent;
    const held = new Set<string>();
    rewrite(stored, (text) => {
        if (unseen.has(text)) held.add(text);
        return [text];
    });
    return held.size === 0 ? sent : (rewrite(sent, (text) => (text === UNSEEN_PROJECT ? [...held] : [text])) as T);
}
