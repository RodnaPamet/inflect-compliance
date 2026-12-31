/**
 * A record named in a text that holds no ids: a project template's content (A7c2)
 * and an agent's plan (7.1a). Pure.
 */

/** The labels an item of one team may take, by name: the team's own wins over a workspace label of the same name. */
export function labelsByName<L extends { name: string; teamId: string | null }>(labels: readonly L[]): ReadonlyMap<string, L> {
    return new Map([...labels.filter((l) => l.teamId === null), ...labels.filter((l) => l.teamId !== null)].map((l) => [l.name, l]));
}

/** The one a name means: by its exact name, else by the only name that differs in case alone. */
export function namedIn<T>(byName: ReadonlyMap<string, T>, name: string): T | null {
    const exact = byName.get(name);
    if (exact !== undefined) return exact;
    const alike = [...byName].filter(([other]) => other.toLowerCase() === name.toLowerCase());
    return alike.length === 1 ? alike[0]![1] : null;
}
