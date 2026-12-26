const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Every outermost JSON object of a model's answer, in a code block or in the running text. */
export function jsonObjectsIn(text: string): Record<string, unknown>[] {
    const found: Record<string, unknown>[] = [];
    let depth = 0;
    let start = 0;
    let quoted = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (quoted) {
            if (c === '\\') i++;
            else if (c === '"') quoted = false;
        } else if (c === '"') quoted = depth > 0;
        else if (c === '{') {
            if (depth++ === 0) start = i;
        } else if (c === '}' && depth > 0 && --depth === 0) {
            try {
                const value: unknown = JSON.parse(text.slice(start, i + 1));
                if (isRecord(value)) found.push(value);
            } catch {
                // Not JSON: prose may hold braces.
            }
        }
    }
    return found;
}

/**
 * What an answer would hand to a tool, whose items each have a list called
 * `member`: each item alone, or in the list of items the tool takes.
 */
export function itemsIn(answer: string, member: string): unknown[] {
    return jsonObjectsIn(answer).flatMap((value) => {
        const { items } = value;
        if (Array.isArray(items) && items.length > 0 && items.every((i) => isRecord(i) && Array.isArray(i[member]))) return items;
        return Array.isArray(value[member]) ? [value] : [];
    });
}
