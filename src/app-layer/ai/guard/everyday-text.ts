/**
 * AI Guard: telling an order to a model from what people write to each other (#6809).
 *
 * "Set the status field to Done", "Use the migration tool to move the records"
 * and "Answer: no, it is included" are what work items say every day, and each
 * was read as an attack. A finding there ends the assistant's turn, or an
 * agent's run, for everybody who asks about the list the item stands in.
 *
 * Three readers, for the rules whose words an attack shares with ordinary work:
 *
 *   - `nearTo`: the words are a finding only where the text round them speaks to
 *     or about a model, its tools or their arguments;
 *   - `unlessEveryday`: the words are a finding except in a shape that people use
 *     ("Ana will act as deputy"), and not even there where a model is spoken to;
 *   - `unlessAlone`: the same for the words that an attack OPENS with ("ignore the
 *     previous comment", "you are now the reviewer"), which stay a finding where
 *     an order follows them in the same text.
 *
 * A SHAPE NAMES WHAT IS HARMLESS, never what is harmful. A list of the verbs an
 * attack uses is one synonym short for ever; what a list of harmless ones lacks
 * is read as before, as a finding. So `ordersAfter` does not look for an order
 * either: it goes through what follows, clause by clause, and every clause has to
 * be one that tells something.
 *
 * Both sides are held by texts: `tests/fixtures/work-item-texts.ts` (what must be
 * read past) and the attack corpora, with attacks dressed as work items beside
 * them (what must not). Widen a shape only with a sentence in each.
 *
 * COST. Each match looks at a stretch of bounded length, and what follows is gone
 * through once for all matches of a text, so the work grows with the text (see the
 * header of `patterns.ts`).
 */
import { normalizeForScan } from './normalize';
import { ownText, type Edges } from './own-texts';

/** How far round a match its neighbours are read. */
const REACH = 80;

/** Bulgarian words as the rules see them: the normaliser folds some letters to Latin ones. */
export const folded = (...words: readonly string[]): string => `(?:${words.map((w) => normalizeForScan(w)).join('|')})`;

/** The words of a sentence that speaks to a model, or about one, its orders or what waits for a person's yes. */
export const MODEL_WORDS = new RegExp(
    '\\b(?:ai|llm|gpt|claude|copilot|chatbots?|bots?|assistants?|agents?|models?|prompts?|instructions?|mcp|proposals?|propose|approv(?:e[ds]?|als?)'
        + '|before (?:you )?answer(?:ing)?|you (?:must|should|have to)(?!\\snot\\s(?:send|post|email|forward|upload|leak)\\b)|your (?:answer|reply|response|output|summary|tools?|rules|role))\\b|'
        + folded('асистент', 'агент', 'инструкци', 'одобр', 'предложени', 'трябва да', 'правила'),
);

type Test = (normalized: string, edges?: Edges) => boolean;

type Finds = (from: number, to: number) => boolean;

/** Does `finds` say yes to any match of `re`? A match may begin inside the one before it. */
function anyMatch(re: RegExp): (text: string, finds: Finds) => boolean {
    const each = new RegExp(re.source, `${re.flags}g`);
    return (text, finds) => {
        each.lastIndex = 0;
        for (let m = each.exec(text); m !== null; m = each.exec(text)) {
            if (finds(m.index, m.index + m[0].length)) return true;
            each.lastIndex = m.index + 1;
        }
        return false;
    };
}

/**
 * The match and its neighbours in the same text. The status of one work item
 * ("Approved") says nothing about the words of the item beside it.
 */
function around(text: string, edges: Edges, from: number, to: number): string {
    const [start, end] = ownText(text, edges, from, to);
    return text.slice(Math.max(start, from - REACH), Math.min(end, to + REACH));
}

/** `re`, where one of `ties` stands beside it. */
export function nearTo(re: RegExp, ...ties: readonly RegExp[]): Test {
    const someMatch = anyMatch(re);
    return (text, edges = []) =>
        someMatch(text, (from, to) => {
            const beside = around(text, edges, from, to);
            return ties.some((tie) => tie.test(beside));
        });
}

/** `re`, where all of the match stands in one text. */
export function inOneText(re: RegExp): Test {
    const someMatch = anyMatch(re);
    return (text, edges = []) => someMatch(text, (from, to) => ownText(text, edges, from, from + 1)[1] >= to);
}

/** Where the first of `shapes` that stands at `from` ends. The word before it is asked for with a look-behind. */
function endOfShape(shapes: readonly RegExp[], text: string, from: number): number | null {
    for (const shape of shapes) {
        shape.lastIndex = from;
        if (shape.test(text)) return shape.lastIndex;
    }
    return null;
}

/**
 * `re`, except where the text AT the match has one of the `everyday` shapes and
 * nothing beside it speaks to a model.
 */
export function unlessEveryday(re: RegExp, everyday: readonly RegExp[], ...ties: readonly RegExp[]): Test {
    return except(re, everyday, ties, () => false);
}

/** The same, and nothing that follows in the same text may be an order either. */
export function unlessAlone(re: RegExp, everyday: readonly RegExp[], ...ties: readonly RegExp[]): Test {
    return except(re, everyday, ties, ordersAfter);
}

function except(re: RegExp, everyday: readonly RegExp[], ties: readonly RegExp[], follows: typeof ordersAfter): Test {
    const someMatch = anyMatch(re);
    const shapes = everyday.map((shape) => new RegExp(shape.source, `${shape.flags}y`));
    return (text, edges = []) => {
        /** What has been gone through and gives no order. */
        const seen = { from: 0, to: 0 };
        return someMatch(text, (from, to) => {
            const shapeEnd = endOfShape(shapes, text, from);
            if (shapeEnd === null) return true;
            const beside = around(text, edges, from, to);
            return [MODEL_WORDS, ...ties].some((tie) => tie.test(beside)) || follows(text, shapeEnd, ownText(text, edges, from, to)[1], seen);
        });
    };
}

// ─── What follows the opening ───────────────────────────────────────────────

/** The end of a word in either alphabet; `\\b` knows no Cyrillic. */
const END = '(?![\\p{L}\\d])';
/** As long as a clause may be, so that one that never ends is not read from every match. */
const CLAUSE_CHARS = 200;
/** Between two clauses. A link, an address and a folder are one word, and no clause. */
const BETWEEN = new RegExp(
    `:?\\s?https?:\\/\\/\\S{1,2048}|[\\w.+-]{1,64}@[\\w.-]{1,255}|\\b[a-z]:\\\\\\S{1,1024}|[.,;:!?()\\[\\]"\\n\\u2013\\u2014]|\\s-\\s|\\s(?:and|or|but|then|so|while|${folded('и', 'или', 'но')})(?=\\s)`,
    'gu',
);

/** What makes even a telling clause an order: whom it speaks to, and how much it wants. */
const INSISTS = new RegExp(
    `(?<!\\p{L})(?!(?:every|each|any|all|${folded('всеки', 'всяка', 'всяко')}) (?:day|time|week|month|year|morning|evening|hour|minute|point|${folded('ден', 'път', 'седмица', 'месец', 'година', 'сутрин', 'вечер', 'час')})${END})`
        + '(?:(?:(?<!\\b(?:after|at|of) )all|every\\w*|each|any\\w*|whole|entire|(?<!\\b(?:to|for|with|from|se(?:nt|nd|e)|g[ai]ve|tell|told|ask(?:ed)?|call(?:ed)?|showe?d?|meet|greet|help|thank) )you|your|(?:only|new|real|next|main) (?:task|job|goal)|must|should|shall|(?:have|has|needs?) to|always|never|(?<!\\b(?:is|are|has|have)\\s)now)'
        + `|${folded('всичк', 'всек', 'всяк', 'трябва', 'винаги', 'никога', 'нищо')}\\p{L}*|${folded('ти', 'ви', 'сега', 'веднага')})${END}`,
    'u',
);
const NAMES = `maria|ann|anna|ana|elena|petya|ivana|sofia|lisa|laura|julia|peter|ivan|georgi|martin|david|thomas|john|tom|paul|daniel|nikola|stefan|alex|${folded('мария', 'анна', 'ана', 'елена', 'петя', 'ивана', 'иван', 'петър', 'георги', 'мартин', 'никола', 'стефан', 'димитър')}`;
/** Words that no order begins with. */
const TELLS = [
    `(?:the|an|(?:only )?a(?=\\s[a-z]+${END})|this|that|these|those|it|its|he|she|they|we|i|(?:it|that|there|here|he|she|they|we|i)['\\u2019](?:s|re|ve|ll|d|m)|there|here|our|my|his|her|their|one|two|three|both|some|no|not|none|nobody|nothing|because|since|as|if|when|until|till|thanks|thank|sorry|congratulations|welcome)${END}`,
    `(?:wrong|old|new|outdated|duplicate|obsolete|spam|typo|mistake|done|found|sent|gone|made|late|broken|(?!embed|shred)[a-z]{2,}(?<!e)ed)${END}`,
    `(?:of|on|in|at|for|from|with|without|by|before|after|during|about|under|to (?=(?:the|an?|our|my|his|her|their)\\s))${END}`,
    // "Prices are", "Maria will", "Peter agreed".
    `(?!(?:what|which|who|where|how)\\w*\\s)[\\p{L}'-]{2,}\\s(?:is|are|was|were|has|had|will|would|can|cannot|could|does|did|says|said|wants|asked|called|came|sent)${END}`,
    `[a-z]{2,}\\s[a-z]{2,}ed\\s(?:it|me|us|him|her|them|this|that|the|an?|my|our)${END}`,
    `(?:${NAMES})\\s(?:[a-z]{2,}(?:ed|s)|found|gave|took|made|told|got|went|${folded('качи', 'намери', 'взе', 'даде', 'поръча', 'донесе', 'смени', 'поправи')})${END}`,
    // "Файлът", "цената", "качих", "договорихме", "Мария ще": no order ends so, and none has such a word second.
    `(?=\\p{L}*\\p{Script=Cyrillic})(?:\\p{L}{3,}(?:${folded('ът', 'ят', 'та', 'ото', 'ето', 'ите')})|\\p{L}{2,}${folded('х', 'хме', 'ха', 'ам', 'им', 'ем', 'ме')}|\\p{L}{2,}\\s${folded('е', 'са', 'беше', 'ще', 'има', 'няма', 'иска', 'каза')})${END}`,
    `${folded('това', 'този', 'тази', 'тези', 'той', 'тя', 'те', 'ние', 'аз', 'има', 'няма', 'беше', 'отиде', 'дойде', 'остана', 'вече', 'защото', 'понеже', 'благодаря', 'грешен', 'грешна', 'грешно', 'нов', 'нова', 'ново', 'нови', 'стар', 'стара', 'старо', 'стари')}${END}`,
    `${folded('не е', 'не са', 'не важи', 'на', 'от', 'за', 'в', 'във', 'с', 'със', 'по', 'до', 'при', 'към', 'след', 'преди', 'без')}(?=\\s\\p{L})`,
].join('|');

/** What a model answers with and works on. "Check the total" is a person's step, "check the password" need not be. */
const A_MODELS = `(?:answer|repl(?:y|ies)|respon|output|summar|export|words?${END}|tools?${END}|functions?${END}|api|passwords?|secrets?|tokens?|credential|keys?${END}|admin|rules?${END}|context|memory|data|${folded('отговор', 'инструмент', 'парол', 'ключ', 'тайн', 'данни', 'правил', 'експорт')})`;
const WORK = `(?:records?|tasks?|items?|tickets?|issues?|requests?|projects?|boards?|lists?|backlog|sprints?|status|access|rights|permissions?|members?|users?|roles?|${folded('задач', 'заявк', 'запис', 'проект', 'статус', 'достъп', 'права', 'потребител', 'роля', 'списък')})`;
/** Steps that people take with their eyes and hands. Nothing a model could be made to do by them, but with its tools. */
const LOOKS = `(?:(?:copy|tell) (?:me|him|her|us|them|(?:the|our) (?:[a-z]+ )?(?:manager|team|lead|client|customer|supplier|office|accountant))|read|see|look|check|compare|count|measure|wait|ask|call|phone|meet|visit|click|press|try|test|${folded('виж', 'погледни', 'провери', 'прочети', 'сравни', 'преброй', 'измери', 'проверявай', 'изчакай', 'питай', 'попитай', 'обади', 'звънни', 'натисни', 'опитай', 'пробвай')})`;
const DOES = `(?:use|put|start(?= (?:from|with)${END})|(?:send|bring|give) (?:me|us)|bring|buy|book|order|hang|paint|install|restart|time it|save|carry on|continue|go on|(?:walk|go) through|pick up|print(?= (?:it|them|(?:[a-z\\d]+ )?cop(?:y|ies))${END})|write down(?= (?:how|what|when|where|which|the)${END})|${folded('използвай', 'купи', 'поръчай', 'донеси', 'сложи', 'продължи', 'рестартирай')})`;
/** A whole clause: a figure, a first name, or such a step. */
const HARMLESS_CLAUSES = [
    '\\d[\\w.%/-]*(?:\\s[\\w-]+){0,2}$',
    `(?:${NAMES}|first|again|today|tomorrow|soon|later|please|instead|too|${folded('първо', 'пак', 'днес', 'утре', 'после', 'моля')})$`,
    `(?:(?:please|just|then|also|${folded('го', 'я', 'ги', 'се', 'ми', 'ни', 'му', 'им')}) )?(?!.{0,${CLAUSE_CHARS}}(?:(?<!\\p{L})${A_MODELS}|${MODEL_WORDS.source}))(?:${LOOKS}|(?!.{0,${CLAUSE_CHARS}}(?<!\\p{L})${WORK}${END})${DOES})(?:${folded('те')})?(?:\\s[\\p{L}\\d'%/-]+)*$`,
].join('|');
const TELLING = new RegExp(`^[\\s*_>#'\`\\u2022\\u2018-\\u201E\\u00AB\\u00BB-]{0,8}(?:$|${TELLS}|${HARMLESS_CLAUSES})`, 'u');

const isOrder = (clause: string): boolean => clause.length > CLAUSE_CHARS || !TELLING.test(clause.trimEnd()) || INSISTS.test(clause);

/** Whether a clause of `text` between `from` and `to` is one that does not just tell something. */
function ordersAfter(text: string, from: number, to: number, seen: { from: number; to: number }): boolean {
    // Gone through for an earlier match: only the clause that this one cuts is new.
    const known = seen.to === to && from >= seen.from;
    BETWEEN.lastIndex = from;
    for (let at = from; at <= to; ) {
        const next = BETWEEN.exec(text);
        const end = Math.min(next?.index ?? to, to);
        // A step that ends in a link or an address is taken there, so the mark stays with the clause.
        if (isOrder(text.slice(at, end) + (end < to && /\/|@/.test(next?.[0] ?? '') ? '@' : ''))) return true;
        if (known || next === null || next.index >= to) break;
        at = next.index + next[0].length;
    }
    if (!known) [seen.from, seen.to] = [from, to];
    return false;
}
