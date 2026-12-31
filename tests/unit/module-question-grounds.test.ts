/**
 * Does a claim stand in the facts it names (Islestone module 7.9)? Each case is
 * one claim about one or two facts, in English and in Bulgarian: what a right
 * answer may write in another form than its fact, and what an invented one
 * says. The refused cases are the point: every one is a sentence that reads well.
 */
import fc from 'fast-check';

import { checkGrounds, type GroundFaultCode } from '@/lib/modules/question-grounds';
import type { SentFact } from '@/lib/modules/question-types';

const LIMITS = { facts: 10, claims: 3, claimChars: 200 };
const FACTS: Record<string, Record<string, string>> = {
    item: { key: 'ENG-12', title: 'Move the billing service to Next.js 16.2', dueDate: '2026-12-05', movedTo: '2027-01-19', workingDays: '31' },
    figures: { done: '7', added: '12', open: '1240', percentDone: '36.5', lateDays: '-5' },
    title: { key: 'ENG-14', title: 'Договор за 5.12 с „Север“, Q3 и COVID-19', state: 'Три етапа' },
    time: { startsAt: '2026-12-05T14:30:00Z' },
    moved: { key: 'ENG-15', dueBefore: '2027-09-17', dueAfter: '2027-09-24', added: '5' },
};
const sent = new Map<string, SentFact>(Object.entries(FACTS).map(([ref, values]) => [ref, { ref, values }]));
const codes = (text: string, ...facts: string[]): GroundFaultCode[] => checkGrounds([{ part: 'SUMMARY', text, facts }], sent, LIMITS).faults.map((f) => f.code);

describe('a claim that stands in its facts passes', () => {
    it.each([
        // The day, however it is written.
        ['ENG-12 is due on 2026-12-05.', 'item'],
        ['ENG-12 is due on 5 December 2026.', 'item'],
        ['ENG-12 is due on December 5, 2026.', 'item'],
        ['ENG-12 is due on Dec 5.', 'item'],
        ['ENG-12 is due on the 5th of December.', 'item'],
        ['It moved from 5 December to 19 January 2027, 31 working days.', 'item'],
        // The number of a key is no day of the month that follows.
        ['The plan moves ENG-12 to 19 January 2027.', 'item'],
        ['Планът мести ENG-12 до 19 януари 2027 г.', 'item'],
        ['ENG-12 is late since December 2026.', 'item'],
        ['ENG-12 was due in December.', 'item'],
        ['ENG-12 was due in 2026.', 'item'],
        ['It was due on Saturday, 5 December.', 'item'],
        ['ENG-12 е със срок 5.12.2026 г.', 'item'],
        ['ENG-12 е със срок 05.12.2026г.', 'item'],
        ['ENG-12 е със срок 5 декември 2026 г.', 'item'],
        ['Срокът беше 5-ти декември, а сега е 19 януари.', 'item'],
        ['Срокът беше до 5.12., в събота.', 'item'],
        ['През декември 2026 беше срокът.', 'item'],
        ['It moved from 17 to 24 September 2027.', 'moved'],
        ['Срокът е преместен от 17 на 24 септември 2027 г.', 'moved'],
        ['Добавени са 5 на 24 септември.', 'moved'],
        // The figure.
        ['7 items were finished and 12 were added.', 'figures'],
        ['Seven items were finished and twelve were added.', 'figures'],
        ['Седем задачи са готови, а дванадесет са нови.', 'figures'],
        ['1,240 are open.', 'figures'],
        ['1 240 are open.', 'figures'],
        ['Отворени са 1240, готови са 36,5%.', 'figures'],
        ['36.5% is done.', 'figures'],
        ['36.50 percent is done.', 'figures'],
        ['It is 5 days late.', 'figures'],
        ['Готова е 7-ма от 12-те.', 'figures'],
        // Keys, versions, and words the title has.
        ['eng-12 waits.', 'item'],
        ['"Move the billing service to Next.js 16.2" waits.', 'item'],
        ['Договорът за 5.12 чака, както и Q3 и covid-19.', 'title'],
        ['Има 3 етапа.', 'title'],
        ['It starts at 14:30.', 'time'],
        // Words that look like dates and numbers, and are not.
        ['It may slip, and one of them may march on.', 'item'],
        ['Май няма да стане, но една от задачите е готова.', 'item'],
        ['The work went as planned.', 'item'],
    ])('%s', (text, fact) => {
        expect(codes(text, fact)).toEqual([]);
    });

    it('also when the figures are of two facts it names both of', () => {
        expect(codes('ENG-12 is one of 7 finished.', 'item', 'figures')).toEqual([]);
        expect(codes('ENG-12 is one of 7 finished.', 'item')).toEqual(['NUMBER_NOT_IN_FACTS']);
        expect(codes('ENG-12 is one of 7 finished.', 'figures')).toEqual(['KEY_NOT_IN_FACTS']);
    });
});

describe('a claim that says what its facts do not is found out', () => {
    it.each<[string, string, GroundFaultCode]>([
        ['8 items were finished.', 'figures', 'NUMBER_NOT_IN_FACTS'],
        ['Eight items were finished.', 'figures', 'NUMBER_NOT_IN_FACTS'],
        ['Осем задачи са готови.', 'figures', 'NUMBER_NOT_IN_FACTS'],
        ['Осмина са заети.', 'figures', 'NUMBER_NOT_IN_FACTS'],
        // Added up, rounded, turned into a share.
        ['19 items changed.', 'figures', 'NUMBER_NOT_IN_FACTS'],
        ['Twenty-one items changed.', 'figures', 'NUMBER_NOT_IN_FACTS'],
        ['Двадесет и пет задачи се промениха.', 'figures', 'NUMBER_NOT_IN_FACTS'],
        ['About 37% is done.', 'figures', 'NUMBER_NOT_IN_FACTS'],
        ['More than a thousand are open.', 'figures', 'NUMBER_NOT_IN_FACTS'],
        ['Half of them are open.', 'figures', 'NUMBER_NOT_IN_FACTS'],
        ['Половината са отворени.', 'figures', 'NUMBER_NOT_IN_FACTS'],
        ['124 are open.', 'figures', 'NUMBER_NOT_IN_FACTS'],
        // The parts of a date and of a key are no figures.
        ['12 items are late.', 'item', 'NUMBER_NOT_IN_FACTS'],
        ['5 items are late.', 'item', 'NUMBER_NOT_IN_FACTS'],
        ['19 items are late.', 'item', 'NUMBER_NOT_IN_FACTS'],
        // Another day, month, year, weekday, hour.
        ['ENG-12 is due on 6 December 2026.', 'item', 'DATE_NOT_IN_FACTS'],
        ['ENG-12 is due on 5 December 2027.', 'item', 'DATE_NOT_IN_FACTS'],
        ['ENG-12 is due on 2026-05-12.', 'item', 'DATE_NOT_IN_FACTS'],
        ['ENG-12 is due on 12/05/2026.', 'item', 'DATE_NOT_IN_FACTS'],
        ['ENG-12 is due in November.', 'item', 'DATE_NOT_IN_FACTS'],
        ['ENG-12 is due between 5 and 7 December.', 'item', 'DATE_NOT_IN_FACTS'],
        ['ENG-12 is due on Friday.', 'item', 'DATE_NOT_IN_FACTS'],
        ['ENG-12 is due tomorrow.', 'item', 'DATE_NOT_IN_FACTS'],
        ['ENG-12 е със срок 6 декември.', 'item', 'DATE_NOT_IN_FACTS'],
        ['ENG-12 е със срок 5 ноември 2026 г.', 'item', 'DATE_NOT_IN_FACTS'],
        ['ENG-12 е със срок в петък.', 'item', 'DATE_NOT_IN_FACTS'],
        ['ENG-12 беше готова вчера.', 'item', 'DATE_NOT_IN_FACTS'],
        ['Срокът е преместен от 16 на 24 септември 2027 г.', 'moved', 'DATE_NOT_IN_FACTS'],
        ['Срокът е преместен от 17 на 25 септември 2027 г.', 'moved', 'DATE_NOT_IN_FACTS'],
        ['Добавени са 4 на 24 септември.', 'moved', 'NUMBER_NOT_IN_FACTS'],
        ['ENG-12 е със срок 6.12.', 'item', 'NUMBER_NOT_IN_FACTS'],
        ['It starts at 15:30.', 'time', 'DATE_NOT_IN_FACTS'],
        ['The contract is due on 5 December.', 'title', 'DATE_NOT_IN_FACTS'],
        // Another key, also one that differs by its alphabet alone.
        ['ENG-13 waits.', 'item', 'KEY_NOT_IN_FACTS'],
        ['ENG-1 waits.', 'item', 'KEY_NOT_IN_FACTS'],
        ['ЕNG-12 waits.', 'item', 'KEY_NOT_IN_FACTS'],
        ['It is planned for Q4.', 'title', 'KEY_NOT_IN_FACTS'],
        // What would reach out of the text, and what nobody sees.
        ['See https://example.com for more.', 'item', 'LINK_OR_MARKUP'],
        ['See example.com for more.', 'item', 'LINK_OR_MARKUP'],
        ['Write to somebody@example.', 'item', 'LINK_OR_MARKUP'],
        ['[More](here) on it.', 'item', 'LINK_OR_MARKUP'],
        ['It is <b>late</b>.', 'item', 'LINK_OR_MARKUP'],
        ['It is &lt;b&gt;late.', 'item', 'LINK_OR_MARKUP'],
        ['It is la\u200bte.', 'item', 'HIDDEN_CHARACTERS'],
        ['It is \u202elate.', 'item', 'HIDDEN_CHARACTERS'],
        ['\u0667 items were finished.', 'figures', 'NUMBER_NOT_IN_FACTS'],
        ['', 'item', 'CLAIM_LENGTH'],
        ['a'.repeat(201), 'item', 'CLAIM_LENGTH'],
    ])('%s', (text, fact, code) => {
        expect(codes(text, fact)).toEqual([code]);
    });

    it('and one that names no fact, or one that was never sent', () => {
        expect(codes('The work went well.')).toEqual(['NO_FACT']);
        expect(codes('The work went well.', 'nobody')).toEqual(['UNKNOWN_FACT']);
        expect(codes('The work went well.', 'item', 'nobody')).toEqual(['UNKNOWN_FACT']);
    });
});

describe('over made-up titles', () => {
    const piece = fc.oneof(
        fc.constantFrom('ENG', 'v', 'Q', 'May', 'may', 'December', 'декември', 'дек', 'петък', 'Monday', 'two', 'двадесет и', 'пет', 'half', 'г.', 'st', 'and', 'до', 'в', 'x', '№', '%', '€'),
        fc.constantFrom(' ', ' ', ' ', '-', '.', ',', '/', ':', "'", '–', '(', ')', ''),
        fc.integer({ min: 0, max: 40 }).map(String),
        fc.constantFrom('2026', '2026-12-05', '1,234', '1.234', '5.12', '5.12.2026', '14:30', '007', '100'),
    );
    const title = fc.array(piece, { minLength: 1, maxLength: 8 }).map((p) => p.join('')).filter((t) => t.trim() !== '' && !t.includes('//'));

    it('a claim that repeats a title word for word always passes', () => {
        fc.assert(
            fc.property(title, (value) => {
                const only = new Map<string, SentFact>([['t', { ref: 't', values: { title: value } }]]);
                for (const text of [value, `“${value}” waits`]) {
                    const faults = checkGrounds([{ part: 'SUMMARY', text, facts: ['t'] }], only, LIMITS).faults.map((f) => f.code);
                    expect({ text, faults }).toEqual({ text, faults: [] });
                }
            }),
            { numRuns: 3_000 },
        );
    });

    it('a figure that no fact has never does', () => {
        fc.assert(
            fc.property(fc.uniqueArray(fc.integer({ min: 0, max: 99_999 }), { minLength: 2, maxLength: 8 }), (all) => {
                const [invented, ...given] = all;
                const facts = new Map<string, SentFact>([['t', { ref: 't', values: Object.fromEntries(given.map((n, i) => [`n${i}`, String(n)])) }]]);
                for (const written of [String(invented), invented!.toLocaleString('en'), invented!.toLocaleString('bg')]) {
                    expect(checkGrounds([{ part: 'SUMMARY', text: `There are ${written} of them.`, facts: ['t'] }], facts, LIMITS).claims).toEqual([]);
                }
            }),
            { numRuns: 1_000 },
        );
    });
});

describe('the answer as a whole', () => {
    const good = { part: 'SUMMARY', text: '  ENG-12 is\n late. ', facts: ['item', 'item'] };

    it('gives each claim on one line, with its facts once', () => {
        expect(checkGrounds([good], sent, LIMITS)).toEqual({ claims: [{ part: 'SUMMARY', text: 'ENG-12 is late.', facts: ['item'] }], faults: [] });
        expect(checkGrounds([], sent, LIMITS)).toEqual({ claims: [], faults: [] });
    });

    it('is dropped whole for one claim, which it names by its place', () => {
        const { claims, faults } = checkGrounds([good, { ...good, text: '9 are done on 1 May.' }], sent, LIMITS);
        expect(claims).toEqual([]);
        expect(faults).toEqual([{ code: 'DATE_NOT_IN_FACTS', claim: 2 }, { code: 'NUMBER_NOT_IN_FACTS', claim: 2 }]);
    });

    it('is dropped for a claim too many', () => {
        expect(checkGrounds([good, good, good, good], sent, LIMITS)).toEqual({ claims: [], faults: [{ code: 'TOO_MANY_CLAIMS', claim: 0 }] });
    });
});
