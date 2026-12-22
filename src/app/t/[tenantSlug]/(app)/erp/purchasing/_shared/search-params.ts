/** Reading a purchasing page's URL on the server (Inflect Business P25.3d1). */

export function firstParam(value: string | string[] | undefined): string | null {
    return (Array.isArray(value) ? value[0] : value) ?? null;
}

/** The filters the URL set, as the filter bar starts with them. */
export function setFilters(filters: Record<string, string | undefined>): Record<string, string> {
    return Object.fromEntries(Object.entries(filters).filter((entry): entry is [string, string] => entry[1] !== undefined));
}
