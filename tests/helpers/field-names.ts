/**
 * Every field name in an answer, at any depth, for a test that an answer has no
 * field for something ("no price, no cost"). Ask this and not the answer's text:
 * the random letters of an id spell a short word such as "cost" now and then.
 */
export function fieldNamesOf(answer: unknown): string[] {
    const names = new Set<string>();
    JSON.stringify(answer, (key, value: unknown) => {
        if (!/^\d*$/.test(key)) names.add(key);
        return value;
    });
    return [...names];
}
