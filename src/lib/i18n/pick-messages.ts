/** A catalogue, or part of one, nested as `messages/<locale>.json` nests it. */
export type Messages = Record<string, unknown>;

/**
 * The parts of a catalogue named by dotted path, nested as the catalogue nests
 * them. A path the catalogue lacks is left out, so the page's own
 * missing-message handling applies to it rather than a crash.
 */
export function pickMessages(messages: Messages, paths: readonly string[]): Messages {
    const out: Messages = {};
    for (const path of paths) {
        const keys = path.split('.');
        let value: unknown = messages;
        for (const key of keys) value = (value as Messages | undefined)?.[key];
        if (value === undefined) continue;
        let target = out;
        for (const key of keys.slice(0, -1)) {
            target[key] = (target[key] as Messages | undefined) ?? {};
            target = target[key] as Messages;
        }
        target[keys[keys.length - 1]] = value;
    }
    return out;
}
