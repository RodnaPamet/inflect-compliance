/**
 * How alike two requests are by their words (roadmap 7.2a), pure: which words of
 * a text say what it is about, how much two texts have in common, and the words
 * to look for among the work items.
 *
 * The stems come from the module's one search configuration
 * (`SearchVectorRepository.stemsOf`), so "фактурата" and "фактури" are one word
 * here as they are in a search.
 *
 * TWO WORDS IN COMMON, AT LEAST. One says only that both speak of a printer.
 *
 * THE MEASURE is the cosine of the two texts' stems, a stem of the title counted
 * twice. A stem that many of the compared texts hold counts for less, but never
 * for less than `COMMON_WORD_WORTH`: on the day something breaks for everybody,
 * thirty requests share the very words that make them one, and those must not
 * cancel each other out.
 *
 * What it cannot see: the same thing said in other words, or in the other
 * language. The search by meaning is for that, where it is open.
 */
import { searchWords } from '@/lib/pm/search/words';

/**
 * From here on two texts are shown as similar.
 *
 * MEASURED on the sixty labelled requests of
 * `tests/fixtures/pm-similar-requests.ts`, which is where to go before changing
 * it: `tests/integration/pm-intake-similar-measured.test.ts` prints what every
 * threshold around it finds, and holds what this one does.
 */
export const SIMILAR_MIN_SCORE = 0.3;

/** Fewer words in common than this, and two texts are not compared at all. */
export const SHARED_WORDS_MIN = 2;

/** How much of a text is read, and how many of its words: what a request is about stands at its start. */
export const COMPARED_CHARS = 1_000;
export const COMPARED_WORDS = 120;

/** A longer run of letters is no word, and PostgreSQL refuses a very long one in a query. */
const WORD_CHARS_MAX = 40;

/** Of the words in common, those a person is told. */
const WORDS_TOLD = 6;

/** Words looked for among the work items, two by two. On the labelled set, ten found nothing more than eight, and six found less. */
export const WORDS_ASKED = 8;

const TITLE_WORTH = 2;
/** What a word that everybody uses still counts for, beside 1 for one that nobody else does. */
const COMMON_WORD_WORTH = 0.7;
/** Texts imagined beside the real ones, so that what is common among three is not taken for common. */
const TEXTS_IMAGINED = 50;

/**
 * Words that are in a request whatever it is about: greetings, "please", and in
 * Bulgarian also the particles, pronouns and prepositions, for which PostgreSQL
 * has a list in English alone. By their form or by their stem. "or" is on that
 * list too, and here because it is the one operator `wordsQuery` writes.
 */
const SMALL_TALK: ReadonlySet<string> = new Set(
    (
        'hello hi hey dear regards kind best thanks thank please help urgent asap need want would could should cannot can may might must ' +
        'or us it its one two get got also still again since yet today yesterday tomorrow now ' +
        'здравейте здравей здрасти поздрави уважение уважаеми уважаема уважаеми благодаря благодарим моля помощ помогнете спешно ' +
        'аз ти той тя то ние вие те мен ме ми теб те него го му нея нас ни вас ви тях ги им си се свой мой моя моят моята мое моето мои моите ' +
        'наш наша нашият нашата наши нашите ваш ваша вашият вашата ваши вашите този тази това тези онзи онази онова такъв такава такова ' +
        'който която което които какво какъв каква какви кой коя кое кои кога къде как защо колко дали един една едно едни два две ' +
        'съм си сме сте са беше бях бяха бъде бъда бъдат би бих ще щяха имам има имаме няма нямам нямаме мога може можем можете могат трябва искам ' +
        'не да че ако но или нито като когато докато защото за на от до по при към със във без под над пред през след преди между около срещу според чрез ' +
        'само още вече много малко също пак тук там там сега днес вчера утре винаги никога всеки всяка всяко всички всичко нищо никой няколко и в с у а о'
    ).split(' '),
);

/** Two texts are compared as a title and what stands under it. */
export interface ComparedText {
    title: string;
    text: string | null;
}

/** Each word as it is asked for (lower case), and its stems. */
export type Stems = ReadonlyMap<string, readonly string[]>;

/** The words of `raw` that may say what it is about, as they are written, each once. */
function tellingWords(raw: string): string[] {
    const seen = new Map<string, string>();
    for (const word of searchWords(raw)) {
        const asked = word.toLowerCase();
        // "10" is an hour, a floor or a percentage; "4417" is an order.
        if (word.length > WORD_CHARS_MAX || SMALL_TALK.has(asked) || seen.has(asked) || /^\p{N}{1,2}$/u.test(word)) continue;
        seen.set(asked, word);
        if (seen.size >= COMPARED_WORDS) break;
    }
    return [...seen.values()];
}

const wordsIn = ({ title, text }: ComparedText) => ({ title: tellingWords(title), text: tellingWords((text ?? '').slice(0, COMPARED_CHARS)) });

/** The words of these texts whose stems a comparison needs, each once, in lower case. */
export function wordsToStem(texts: readonly ComparedText[]): string[] {
    const words = new Set<string>();
    for (const t of texts) {
        const { title, text } = wordsIn(t);
        for (const word of [...title, ...text]) words.add(word.toLowerCase());
    }
    return [...words];
}

/** One word of a text and its stems: two forms of a word are one word. */
interface ReadWord {
    /** As the text has it. */
    as: string;
    stems: readonly string[];
    inTitle: boolean;
}

interface ReadText {
    words: ReadWord[];
    /** What each stem counts for in this text, before how common it is. */
    worth: ReadonlyMap<string, number>;
}

function read(compared: ComparedText, stems: Stems): ReadText {
    const { title, text } = wordsIn(compared);
    const words = new Map<string, ReadWord>();
    const worth = new Map<string, number>();
    for (const [from, inTitle] of [[title, true], [text, false]] as const) {
        for (const as of from) {
            const of = (stems.get(as.toLowerCase()) ?? []).filter((s) => !SMALL_TALK.has(s));
            const key = of.join(' ');
            if (key === '' || words.has(key)) continue;
            words.set(key, { as, stems: of, inTitle });
            for (const s of of) if (!worth.has(s)) worth.set(s, inTitle ? TITLE_WORTH : 1);
        }
    }
    return { words: [...words.values()], worth };
}

/** How much a stem counts among these texts: 1 for one that none of them holds, down to `COMMON_WORD_WORTH`. */
function rarity(texts: readonly ReadText[]): (stem: string) => number {
    const holders = new Map<string, number>();
    for (const { worth } of texts) for (const s of worth.keys()) holders.set(s, (holders.get(s) ?? 0) + 1);
    const all = texts.length + TEXTS_IMAGINED;
    return (s) => Math.max(COMMON_WORD_WORTH, Math.log(all / ((holders.get(s) ?? 0) + 1)) / Math.log(all));
}

/** One text that is like the question, and why. */
export interface SimilarText {
    /** Its place in the list that was compared. */
    index: number;
    /** 0 to 1. */
    score: number;
    /** The question's own words that it has too, as the question writes them, the most telling first, at most `WORDS_TOLD`. */
    words: string[];
}

/** Of `others`, those like `question` by their words, the most alike first; between equals, the earlier in the list. */
export function similarByWords(question: ComparedText, others: readonly ComparedText[], stems: Stems, minScore: number = SIMILAR_MIN_SCORE): SimilarText[] {
    const asked = read(question, stems);
    const texts = others.map((o) => read(o, stems));
    const rare = rarity(texts);
    const lengthOf = ({ worth }: ReadText) => Math.sqrt([...worth].reduce((sum, [s, w]) => sum + (w * rare(s)) ** 2, 0));
    const askedLength = lengthOf(asked);
    const similar = texts.flatMap((other, index): SimilarText[] => {
        const shared = asked.words.filter((w) => w.stems.some((s) => other.worth.has(s)));
        if (shared.length < SHARED_WORDS_MIN) return [];
        let common = 0;
        for (const [s, w] of asked.worth) common += w * (other.worth.get(s) ?? 0) * rare(s) ** 2;
        const score = common / (askedLength * lengthOf(other));
        if (score < minScore) return [];
        const told = (w: ReadWord) => Math.max(...w.stems.map((s) => (asked.worth.get(s) ?? 0) * (other.worth.get(s) ?? 0) * rare(s)));
        return [{ index, score, words: [...shared].sort((a, b) => told(b) - told(a)).slice(0, WORDS_TOLD).map((w) => w.as) }];
    });
    return similar.sort((a, b) => b.score - a.score);
}

/**
 * What to ask the text search for work items that may be like the question: its
 * most telling words two by two (`printer toner or printer floor or …`), or ''
 * when it has fewer than two. `others` say which words are common. Letters and
 * digits only, so nothing in a request can be an operator of the search.
 */
export function wordsQuery(question: ComparedText, others: readonly ComparedText[], stems: Stems): string {
    const rare = rarity(others.map((o) => read(o, stems)));
    const worth = (w: ReadWord) => (w.inTitle ? TITLE_WORTH : 1) * Math.max(...w.stems.map(rare));
    const words = read(question, stems)
        .words.map((w) => ({ as: w.as.toLowerCase(), worth: worth(w) }))
        .sort((a, b) => b.worth - a.worth || b.as.length - a.as.length)
        .slice(0, WORDS_ASKED);
    return words.flatMap((a, i) => words.slice(i + 1).map((b) => `${a.as} ${b.as}`)).join(' or ');
}
