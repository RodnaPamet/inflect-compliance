/**
 * What a model wrote, without the marks of Markdown.
 *
 * An answer of the assistant is plain text: one paragraph that keeps its line
 * breaks, in which only the records and pages the server sent with it are links.
 * A model writes Markdown whether or not it is asked to, and its asterisks stood
 * in the sentence. They are taken off here rather than drawn: nothing a model
 * wrote becomes markup, and an address it wrote is not made a link nor shown as
 * one. Its words stay, as `stripOutboundContent` keeps them for a suggestion.
 *
 * For the screen only. The sealed text goes back to the server as it came.
 *
 * An underscore is left alone: it is part of the names an answer gives
 * (`propose_process_map`, `__init__`) far more often than it is a mark.
 */

const FENCE = /^\s*(?:```|~~~)/;
const RULE = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
const HEADING = /^ {0,3}#{1,6}\s+(.*?)(?:\s+#+)?\s*$/;
const BULLET = /^(\s*)[*+](\s+)/;
/** The line between a table's heads and its rows. A row of single dashes is a row: nothing in any of its cells. */
const TABLE_RULE = /^\s*\|?(?:\s*(?::-+:?|-+:|-{2,})\s*\|)+(?:\s*(?::-+:?|-+:|-{2,})\s*)?$/;
const TABLE_ROW = /^\s*\|(.*)\|\s*$/;

/**
 * The marks inside a line, the first that begins counting: a code span, whose
 * text is kept as it is; an escaped mark; an image; a link; bold; italic. An
 * asterisk opens nothing after a letter, a digit or a slash, nor before a space,
 * so that `5 * 3`, `2**3**4` and `src/**` stay.
 */
const MARKS =
    /(`+)(?!`)(.*?[^`])\1(?!`)|\\([\\`*_#|[\]])|!\[[^\]]*\]\((?:[^()]|\([^()]*\))*\)|\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)|(?<![\p{L}\p{N}/*])\*\*(?=\S)(.*?\S)\*\*(?!\*)|(?<![\p{L}\p{N}/*])\*(?=[^\s*])([^*]*[^\s*])\*(?![\p{L}\p{N}*])/gu;

function withoutMarks(line: string): string {
    return line.replace(MARKS, (_all, _ticks, code?: string, escaped?: string, link?: string, bold?: string, italic?: string) => {
        if (code !== undefined) return code;
        if (escaped !== undefined) return escaped;
        return withoutMarks(link ?? bold ?? italic ?? '');
    });
}

export function plainAnswer(text: string): string {
    const out: string[] = [];
    let fenced = false;
    for (const line of text.split('\n')) {
        if (FENCE.test(line)) {
            fenced = !fenced;
            continue;
        }
        if (fenced) {
            out.push(line);
            continue;
        }
        if (TABLE_RULE.test(line)) continue;
        if (RULE.test(line)) {
            out.push('');
            continue;
        }
        const words = TABLE_ROW.exec(line)?.[1].trim() ?? HEADING.exec(line)?.[1] ?? line.replace(BULLET, '$1-$2');
        out.push(withoutMarks(words));
    }
    return out
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}
