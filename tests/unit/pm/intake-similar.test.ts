/**
 * How alike two requests are by their words (Islestone module 7.2a), the pure
 * rules: how many words it takes, what a title and a common word count for, and
 * what the text search is asked. How good the measure is on real sentences is
 * `tests/integration/pm-intake-similar-measured.test.ts`; that the stems are
 * PostgreSQL's, and who sees what, is `tests/integration/pm-intake-similar.test.ts`.
 */
import { COMPARED_CHARS, COMPARED_WORDS, similarByWords, WORDS_ASKED, wordsQuery, wordsToStem, type ComparedText, type Stems } from '@/app-layer/domain/pm/intake-similar';

const text = (title: string, under: string | null = null): ComparedText => ({ title, text: under });

/** Stems good enough for a rule: an English plural and a Bulgarian article fall off, and an English stop word has none. */
const STOP = /^(the|on|with|this|you|for)$/;
const stemsFor = (...texts: ComparedText[]): Stems => new Map(wordsToStem(texts).map((w) => [w, STOP.test(w) ? [] : [w.replace(/(?<=\p{L}{3})(s|та|те|ът)$/u, '')]]));

function similar(question: ComparedText, others: ComparedText[]) {
    return similarByWords(question, others, stemsFor(question, ...others)).map((s) => ({ ...s, score: Number(s.score.toFixed(2)) }));
}

describe('which texts are alike', () => {
    it('takes two words in common; one is not enough, however much of the text it is', () => {
        const printer = text('Printer');
        expect(similar(printer, [printer])).toEqual([]);
        expect(similar(text('Printer jammed'), [text('Printer jammed')])).toEqual([{ index: 0, score: 1, words: ['Printer', 'jammed'] }]);
        // Two forms of one word are one word.
        expect(similar(text('Printer printers'), [text('Printer printers')])).toEqual([]);
    });

    it('shows the most alike first, and between equals the earlier in the list', () => {
        const question = text('Printer on the third floor jammed');
        const found = similar(question, [text('Printer jammed again, paper everywhere'), text('Holiday rota'), text('Printer floor jammed'), text('Printer floor jammed')]);
        expect(found.map((f) => f.index)).toEqual([2, 3, 0]);
    });

    it('counts a word of the title twice', () => {
        const [inTitle, inText] = similar(text('Export hangs', 'Monday morning'), [text('Export hangs', 'Friday evening'), text('Friday evening', 'Export hangs')]);
        expect([inTitle!.index, inText!.index]).toEqual([0, 1]);
        expect(inTitle!.score).toBeGreaterThan(inText!.score + 0.1);
    });

    it('still finds the same thing said by everybody: what many share counts for less, never for nothing', () => {
        // Two words in common, four of each one's own.
        const outage = Array.from({ length: 30 }, (_, i) => text('Mail closed', `room${i} desk${i} laptop${i} colleague${i}`));
        expect(similar(text('Mail closed', 'lobby kiosk tablet visitor'), outage)).toHaveLength(30);
    });

    it('lets a rarer word weigh more than one that many of the texts hold', () => {
        const others = [text('Portal invoice'), text('Portal refund'), ...Array.from({ length: 40 }, (_, i) => text(`Portal subject${i}`, 'invoice'))];
        const [first] = similar(text('Portal invoice refund', 'invoice'), others);
        expect(first).toMatchObject({ index: 1, words: ['refund', 'Portal'] });
    });

    it('is not taken in by greetings, small words or an hour, in English and in Bulgarian', () => {
        expect(similar(text('Hello, please help us with this', 'Thank you, best regards, 10:30'), [text('Hello, please help us with this', 'Thank you, best regards, 10:30')])).toEqual([]);
        expect(similar(text('Здравейте, моля за помощ', 'Благодаря предварително'), [text('Здравейте, моля за помощ', 'Благодаря ви')])).toEqual([]);
        // The number of an order does say what it is about.
        expect(similar(text('Order 4417'), [text('Order 4417'), text('Order 4418')]).map((s) => s.index)).toEqual([0]);
    });

    it('tells the words in common as the question writes them, the most telling first, at most six', () => {
        const [hit] = similar(text('ФАКТУРАТА липсва', 'портал'), [text('Липсва фактура', 'портал')]);
        expect(hit!.words).toEqual(['ФАКТУРАТА', 'липсва', 'портал']);
        const long = text('alpha bravo charlie delta echo foxtrot golf hotel');
        expect(similar(long, [long])[0]!.words).toHaveLength(6);
    });

    it('has nothing to say about a text without words, or with words it has no stems for', () => {
        expect(similar(text('???', '!!!'), [text('???', '!!!')])).toEqual([]);
        expect(similarByWords(text('Printer jammed'), [text('Printer jammed')], new Map())).toEqual([]);
    });
});

describe('how much of a text is read', () => {
    it('stops at so many characters and so many words, and leaves out a run of letters that is no word', () => {
        expect(wordsToStem([text('Printer', `${'xyz '.repeat(COMPARED_CHARS / 4)}toner`)])).toEqual(['printer', 'xyz']);
        const many = Array.from({ length: COMPARED_WORDS + 20 }, (_, i) => `w${100 + i}`).join(' ');
        expect(wordsToStem([text(many)])).toHaveLength(COMPARED_WORDS);
        expect(wordsToStem([text(`Printer ${'a'.repeat(41)} ${'b'.repeat(40)}`)])).toEqual(['printer', 'b'.repeat(40)]);
    });
});

describe('what the text search is asked', () => {
    const ask = (question: ComparedText, others: ComparedText[] = []) => wordsQuery(question, others, stemsFor(question, ...others));

    it('asks for the telling words two by two, those of the title first', () => {
        expect(ask(text('Printer jammed', 'Toner'))).toBe('printer jammed or printer toner or jammed toner');
    });

    it('asks nothing when fewer than two words say anything', () => {
        expect(ask(text('Please help', 'Printer'))).toBe('');
        expect(ask(text(''))).toBe('');
    });

    it(`keeps to ${WORDS_ASKED} words, leaving out the ones everybody uses before a rare one`, () => {
        const others = Array.from({ length: 30 }, () => text('common words'));
        const query = ask(text('common words alpha bravo charlie delta echo foxtrot golf hotel'), others);
        expect(query.split(' or ')).toHaveLength((WORDS_ASKED * (WORDS_ASKED - 1)) / 2);
        expect(query).not.toMatch(/common|words/);
    });

    it('holds nothing of a request that a search could take for an operator or a query for its own', () => {
        const hostile = text(`-secret "exact phrase" OR (drop | table) & !wild:* <-> '; DELETE`, "it's \\ $1 %s <script>alert(1)</script>");
        const asked = ask(hostile);
        expect(asked).not.toBe('');
        expect(asked.split(' or ').filter((pair) => !/^[\p{L}\p{N}]+ [\p{L}\p{N}]+$/u.test(pair))).toEqual([]);
    });
});
