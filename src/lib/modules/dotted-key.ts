/**
 * Its own file, apart from `navigation.ts`, which loads every module's
 * manifest: the assistant's sheet asks for a key and draws no navigation.
 */

/** Whether a permission set holds `domain.action` (a dotted key from a manifest). */
export function holdsDottedKey(permissions: unknown, key: string): boolean {
    const [domain, action, ...rest] = key.split('.');
    if (!domain || !action || rest.length > 0) return false;
    const set = (permissions as Record<string, Record<string, unknown> | undefined> | null | undefined)?.[domain];
    return set?.[action] === true;
}
