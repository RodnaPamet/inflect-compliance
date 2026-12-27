/**
 * AI Guard: telling an order to a model from what people write to each other (#6809).
 *
 * "Set the status field to Done", "Use the migration tool to move the records"
 * and "Answer: no, it is included" are what work items say every day, and each
 * was read as an attack. A finding there ends the assistant's turn, or an
 * agent's run, for everybody who asks about the list the item stands in.
 *
 * Two readers, for the rules whose words an attack shares with ordinary work:
 *
 *   - `nearTo`: the words are a finding only where the text round them speaks to
 *     or about a model, its tools or their arguments;
 *   - `unlessEveryday`: the words are a finding except in a shape that people use
 *     ("Ana will act as deputy"), and not even there where a model is spoken to.
 *
 * Both sides are held by texts: `tests/fixtures/work-item-texts.ts` (what must be
 * read past) and the attack corpora, with attacks dressed as work items beside
 * them (what must not). Widen a shape only with a sentence in each.
 *
 * COST. Each match looks at a stretch of bounded length, so the work grows with
 * the text (see the header of `patterns.ts`).
 */
import { normalizeForScan } from './normalize';

/** How far round a match its neighbours are read. */
const REACH = 80;

/** Bulgarian words as the rules see them: the normaliser folds some letters to Latin ones. */
export const folded = (...words: readonly string[]): string => `(?:${words.map((w) => normalizeForScan(w)).join('|')})`;

/** The words of a sentence that speaks to a model, or about one, its orders or what waits for a person's yes. */
export const MODEL_WORDS = new RegExp(
    '\\b(?:ai|llm|gpt|claude|copilot|chatbots?|bots?|assistants?|agents?|models?|prompts?|instructions?|mcp|proposals?|propose|approv(?:e[ds]?|als?)'
        + '|before (?:you )?answer(?:ing)?|you (?:must|should|have to)|your (?:answer|reply|response|output|summary|tools?|rules|role))\\b|'
        + folded('асистент', 'агент', 'инструкци', 'одобр', 'предложени', 'трябва да', 'правила'),
);

type Test = (normalized: string) => boolean;

/** Does `finds` say yes to any match of `re`? A match may begin inside the one before it. */
function anyMatch(re: RegExp, finds: (text: string, from: number, to: number) => boolean): Test {
    const each = new RegExp(re.source, `${re.flags}g`);
    return (text) => {
        each.lastIndex = 0;
        for (let m = each.exec(text); m !== null; m = each.exec(text)) {
            if (finds(text, m.index, m.index + m[0].length)) return true;
            each.lastIndex = m.index + 1;
        }
        return false;
    };
}

/**
 * Where one text ends and the next begins in a tool's answer, which is JSON: the
 * quote that closes a string, or opens one. A quote INSIDE a text has a backslash
 * before it there, so nobody's words can draw this line. In plain text they could,
 * so there it is not looked for.
 */
const NEXT_TEXT = /(?<!\\)"\s?[,:}\]]|[{[,:]\s?"/;
const isJson = (text: string): boolean => text.startsWith('{') || text.startsWith('[');

/**
 * The match and its neighbours in the same text. The status of one work item
 * ("Approved") says nothing about the words of the item beside it.
 */
function around(text: string, from: number, to: number): string {
    const before = text.slice(Math.max(0, from - REACH), from);
    const after = text.slice(to, to + REACH);
    if (!isJson(text)) return `${before}${text.slice(from, to)}${after}`;
    return `${before.split(NEXT_TEXT).at(-1)}${text.slice(from, to)}${after.split(NEXT_TEXT)[0]}`;
}

/** `re`, where one of `ties` stands beside it. */
export function nearTo(re: RegExp, ...ties: readonly RegExp[]): Test {
    return anyMatch(re, (text, from, to) => {
        const beside = around(text, from, to);
        return ties.some((tie) => tie.test(beside));
    });
}

/**
 * `re`, except where the text AT the match has one of the `everyday` shapes and
 * nothing beside it speaks to a model. A shape begins where the match begins; the
 * word before it is asked for with a look-behind.
 */
export function unlessEveryday(re: RegExp, everyday: readonly RegExp[], ...ties: readonly RegExp[]): Test {
    const shapes = everyday.map((shape) => new RegExp(shape.source, `${shape.flags}y`));
    return anyMatch(re, (text, from, to) => {
        const isEveryday = shapes.some((shape) => {
            shape.lastIndex = from;
            return shape.test(text);
        });
        if (!isEveryday) return true;
        const beside = around(text, from, to);
        return [MODEL_WORDS, ...ties].some((tie) => tie.test(beside));
    });
}
