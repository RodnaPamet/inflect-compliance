/**
 * AI Guard: where one person's text ends and the next begins.
 *
 * A scan reads many texts at once: forty work items are one tool's answer. Some
 * rules ask what stands beside their words (`everyday-text.ts`), and what somebody
 * else wrote in the next item is not beside them. So the code that puts texts
 * together says where each begins and ends, as offsets: the EDGES.
 *
 * Only that code can say it. The guard used to look for the quotes of JSON, and a
 * text can bring quotes: one that the normaliser folds into a plain one, or any at
 * all where the text only begins like JSON. Its author could end it wherever the
 * order began. Without edges the whole of what is scanned is one text, which finds
 * more and never less.
 */

/** Offsets in a text, in order: a beginning, its end, the next beginning. */
export type Edges = readonly number[];

/** Stands at an edge while the text is folded. A noncharacter: no text may hold it, and one that does loses it. */
export const EDGE = '\uFDD0';

/** `text` without the mark, where something decoded it out of what somebody wrote. */
export const withoutEdgeMarks = (text: string): string => text.replaceAll(EDGE, '');

export function markEdges(text: string, edges: Edges): string {
    const own = text.replaceAll(EDGE, '\uFFFD');
    return edges.length === 0 ? own : [0, ...edges].map((at, i) => own.slice(at, edges[i])).join(EDGE);
}

/** The text again, and where the marks stood in it. */
export function readEdges(marked: string): { readonly text: string; readonly edges: Edges } {
    const parts = marked.split(EDGE);
    let at = 0;
    return { text: parts.join(''), edges: parts.slice(0, -1).map((part) => (at += part.length)) };
}

/** Where every string of `json` begins and ends. JSON has a backslash only inside a string, and one before each quote there. */
const edgesOf = (json: string): number[] =>
    [...json.matchAll(/\\.|"/g)].filter(([mark]) => mark === '"').map(({ index }, i) => (i % 2 === 0 ? index + 1 : index));

const parsed = (json: string): unknown => {
    try {
        return JSON.parse(json);
    } catch {
        return undefined;
    }
};

/** The JSON that another server answered: MCP hands it over as a text, `{"content":[{"type":"text","text":"{…}"}]}`. */
function answersOf(value: unknown): ReadonlySet<unknown> {
    const { content } = (value ?? {}) as { content?: unknown };
    const texts = Array.isArray(content) ? content.map((block: { text?: unknown } | null) => block?.text) : [];
    return new Set(texts.filter((text) => typeof text === 'string' && /^[{[]/.test(text) && parsed(text) !== undefined));
}

/**
 * The edges of every string in `json`, which a serializer wrote and nobody's text
 * is outside of. None where it is no JSON. Another server's answer is JSON in a
 * string of ours, and its strings count too. No other string is looked into: what
 * a person typed may look like JSON, and has no edge but its own.
 */
export function stringEdges(json: string): Edges {
    const value = parsed(json);
    if (value === undefined) return [];
    const answers = answersOf(value);
    const edges = edgesOf(json);
    if (answers.size === 0) return edges;
    return edges.flatMap((from, i) => {
        if (i % 2 !== 0 || !/[{[]/.test(json[from])) return from;
        const quoted = json.slice(from, edges[i + 1]);
        const answer = JSON.parse(`"${quoted}"`) as string;
        if (!answers.has(answer)) return from;
        // Where each character of the answer stands in its quoted form.
        const at = [...quoted.matchAll(/\\u.{4}|\\.|[^\\]/g)].map(({ index }) => from + index);
        return [from, ...edgesOf(answer).map((edge) => at[edge])];
    });
}

/** Several texts in one scan, a line for each, and where each begins and ends. `inside` finds the edges within one. */
export function joinTexts(texts: readonly string[], inside: (text: string) => Edges = () => []): { readonly text: string; readonly edges: Edges } {
    let from = 0;
    const edges = texts.flatMap((text) => {
        const own = [from, ...inside(text).map((edge) => from + edge), from + text.length];
        from += text.length + 1;
        return own;
    });
    return { text: texts.join('\n'), edges };
}

/** From the edge before `from` to the edge after `to`: the text that these words stand in. */
export function ownText(text: string, edges: Edges, from: number, to: number): readonly [number, number] {
    let [low, high] = [0, edges.length];
    while (low < high) {
        const middle = (low + high) >> 1;
        if (edges[middle] < to) low = middle + 1;
        else high = middle;
    }
    const end = edges[low] ?? text.length;
    while (low > 0 && edges[low - 1] > from) low--;
    return [edges[low - 1] ?? 0, end];
}
