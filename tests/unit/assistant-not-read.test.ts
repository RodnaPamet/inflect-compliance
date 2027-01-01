/**
 * What an answer says and nothing it was made from holds (gate H7): the keys,
 * dates and figures the assistant's window names beside it. Both ways to be
 * wrong are tried: an invention that is let by, and a right answer that is
 * named, which would teach people to pass over the note. The answers a real
 * model gave to the assistant's evaluation set are the measure of the second.
 */
import { readFileSync } from 'fs';

import { MODULE_ASSISTANTS } from '@/lib/modules/assistant';
import { MAX_NOT_READ, notReadIn, type WhatWasRead } from '@/lib/modules/not-read';

const LIST = {
    args: { projectId: 'prj_1', due: 'overdue' },
    data: {
        items: [
            { key: 'ENG-12', title: 'Move billing to Next.js 16.2', dueDate: '2026-12-05', estimate: 1240, done: 0.365 },
            { key: 'ENG-14', title: 'Договор 5000 лв.', dueDate: '2026-12-28', updatedAt: '2026-12-20T22:15:00Z', pace: 36.4711 },
        ],
        pageInfo: { hasNextPage: false },
    },
};
const read = (more: Partial<WhatWasRead> = {}): WhatWasRead => ({ results: [LIST], texts: ['What is late?'], today: '2026-12-31', ...more });

describe('what stands in what was read is not named', () => {
    it.each([
        ['ENG-12 is due on 5 December 2026 and ENG-14 on 2026-12-28.'],
        ['ENG-12 е със срок 5 декември 2026 г., а ENG-14 – 28.12.2026 г.'],
        ['The first has an estimate of 1,240 and the second one of 5000.'],
        ['Pace is about 36.5 a week, and 36.5% is done.'],
        // Counted, or a span of time.
        ['Both of the 2 items are late. I can show the next 7 days as well.'],
        ['1. ENG-12\n2. ENG-14\n\n14. A list of its own numbers.'],
        // From today: 26 days since the 5th, and what "tomorrow" is.
        ['ENG-12 is 26 days late. Tomorrow is 1 January 2027.'],
        // A moment late in the evening is the next day further east.
        ['ENG-14 was changed on 21 December.'],
        // Another word with a digit in it is no key of a work item.
        ['See ISO-27001, SOC 2 and COVID-19, sprint-4 and v2.1, at 14:30 on Friday.'],
        ['Two are late, and neither is done.'],
        ['Nothing here has a number.'],
    ])('%s', (answer) => {
        expect(notReadIn(answer, read())).toEqual([]);
    });
});

describe('what stands nowhere is named as the answer writes it', () => {
    it.each<[string, string[]]>([
        ['ENG-12 and ENG-99 are late.', ['ENG-99']],
        ['ENG-12 is due on 15 December 2026.', ['15 December 2026']],
        ['ENG-12 е със срок 15.12.2026 г.', ['15.12.2026']],
        ['The estimate is 1,420.', ['1,420']],
        ['The estimate is 5,000,000 and the fee 2.000.', ['5,000,000', '2.000']],
        ['48 items are late, by 26 days.', ['48']],
        ['Pace is 41.2 a week and 72% is done.', ['41.2', '72']],
        // In the order of the answer, and one day in two spellings is one thing to look at.
        ['ENG-77 moves to 2027-02-03 (3 February 2027), 640 hours.', ['ENG-77', '2027-02-03', '640']],
    ])('%s', (answer, said) => {
        expect(notReadIn(answer, read())).toEqual(said);
    });

    it('takes what the person wrote, what was said before and what the page is about as read', () => {
        const answer = 'ENG-99 is planned for 3 February 2027 with 640 hours.';
        expect(notReadIn(answer, read())).toHaveLength(3);
        expect(notReadIn(answer, read({ texts: ['Move ENG-99 to 3 Feb 2027, 640 hours'] }))).toEqual([]);
    });

    it('takes of a record’s moments their days, in every time zone, and never their hours', () => {
        const moments = [new Date('2027-01-01T05:04:46.700Z'), new Date('2026-11-14T22:30:00.000Z')];
        const said = (answer: string) => notReadIn(answer, { results: [], texts: [], moments });
        // At five in the morning, and at five in the afternoon, "5,000" was once taken for the hour.
        expect(said('Above 5,000 lev the bank is asked, and 17 people may.')).toEqual(['5,000', '17']);
        expect(said('It was written on 1 January 2027 and changed on 14 November 2026, which is 15 November 2026 in Sofia, and not on 16 November 2026.')).toEqual(['16 November 2026']);
        expect(notReadIn('It is 47 days old.', { results: [], texts: [], moments, today: '2026-12-31' })).toEqual([]);
    });

    it('takes what a tool was asked for as read: nothing between two days is an answer about both', () => {
        const asked = { args: { dueFrom: '2027-03-01', dueTo: '2027-03-31', key: 'ENG-500' }, data: { items: [] } };
        expect(notReadIn('Nothing is due from 1 to 31 March 2027, and there is no ENG-500.', read({ results: [LIST, asked] }))).toEqual([]);
    });

    it('counts up to the records of every page that was read, and no further', () => {
        const page = (from: number) => ({ args: {}, data: { items: Array.from({ length: 50 }, (_, i) => ({ key: `ENG-${from + i}` })) } });
        expect(notReadIn('87 items are open.', read({ results: [page(1000), page(2000)] }))).toEqual([]);
        expect(notReadIn('187 items are open.', read({ results: [page(1000), page(2000)] }))).toEqual(['187']);
    });

    it(`names at most ${MAX_NOT_READ}`, () => {
        expect(notReadIn(Array.from({ length: 30 }, (_, i) => `ENG-${900 + i}`).join(', '), read())).toHaveLength(MAX_NOT_READ);
    });
});

describe('what a machine writes beside a record is no figure', () => {
    /** An id as the database makes them, another for each number, with digits all over it. */
    const id = (n: number) => `cm${Array.from({ length: 23 }, (_, i) => (n * 7919 + i * 104_729 + n * i * i * 31).toString(36).at(-1)).join('')}`;
    const uuid = (n: number) => `3f${n}504e0-4f${n % 10}9-41d3-9a${n}-0305e82c${n}01`.replace(/^(.{8}).*?(-.{4}-.{4}-.{4}-.{12}).*$/, '$1$2');
    const items = Array.from({ length: 25 }, (_, i) => ({
        id: id(i + 1), projectId: id(100), assigneeId: id(200 + i), run: uuid(40 + i), link: `/t/acme/pm/items/${id(i + 1)}`,
        key: `ENG-${600 + i}`, createdAt: `2026-10-${17 + (i % 8)}T14:3${i % 10}:07.123Z`,
    }));
    const late = (n: number) => notReadIn(`${n} items are late.`, { results: [{ args: {}, data: { items } }], texts: [], today: undefined });

    it('names every count that is larger than the records, whatever the ids and the moments hold', () => {
        const larger = Array.from({ length: 400 }, (_, i) => 26 + i);
        expect(larger.filter((n) => late(n).length === 0)).toEqual([]);
        expect(late(25)).toEqual([]);
    });

    it('still reads the day of a moment, and leaves an id that the answer repeats alone', () => {
        const given: WhatWasRead = { results: [{ args: {}, data: { items } }], texts: [] };
        expect(notReadIn(`Made on 17 October 2026: ${id(3)}, run 3f2504e0-4389-41d3-9a0c-0305e82c3301.`, given)).toEqual([]);
        expect(notReadIn('Made on 27 October 2026.', given)).toEqual(['27 October 2026']);
        // Its day said alone, or with others beside one month.
        const none = { ...given, results: [{ args: {}, data: { items: items.slice(0, 4) } }] };
        expect(notReadIn('Made on the 17th, на 18-ти, October 17, 19 and 20, 17, 18 и 20 октомври.', none)).toEqual([]);
        expect(notReadIn('Made on the 28th, October 17, 19 and 27.', none)).toEqual(['28th', '27']);
    });

    it('an estimate is no share: 5 does not stand for 500, and 0.42 does for 42', () => {
        const given: WhatWasRead = { results: [{ args: {}, data: { items: [{ estimate: 5, done: 0.42, all: 1 }] } }], texts: [] };
        expect(notReadIn('It costs 500 euro.', given)).toEqual(['500']);
        expect(notReadIn('42% is done, 42 процента, and 100% of the other.', given)).toEqual([]);
        expect(notReadIn('It costs 100 euro and takes 42 days.', given)).toEqual(['100', '42']);
        expect(notReadIn('It costs 1250 euro.', { results: [{ args: {}, data: { estimate: 12.5 } }], texts: [] })).toEqual(['1250']);
    });

    it('a figure written against its unit is looked for, and a time of day is not', () => {
        const nothing: WhatWasRead = { results: ['nothing'], texts: [] };
        expect(notReadIn('Остават 77ч и 1250лв, or 77h.', nothing)).toEqual(['77', '1250']);
        expect(notReadIn('It took 77days, 78mins, 79дни, 81лева, 82bgn, 83kg and 24-85h.', nothing)).toEqual(['77', '78', '79', '81', '82', '83', '24', '85']);
        expect(notReadIn('Срещата е в 14 ч., към 15 часа или в 16ч, at 11 am or 2pm, a 3D model.', nothing)).toEqual([]);
        expect(notReadIn('At 11 AM, 12 PM, 11\u202fa.m., 11:30 am, from 11 to 12 pm, в 14.30 ч., от 14 до 16 ч., между 14.30 и 17 часа.', nothing)).toEqual([]);
        expect(notReadIn('Остават 14 часа. От 14 души 12 са тук.', nothing)).toEqual(['14', '12']);
    });

    it('thousands written short are looked for as thousands', () => {
        const given: WhatWasRead = { results: [{ args: {}, data: { value: 77_400, other: 1249.5 } }], texts: [] };
        expect(notReadIn('It is 77k, €77.4k and 1.2k; a 4k screen.', given)).toEqual([]);
        expect(notReadIn('It is 78k, or €77.6k.', given)).toEqual(['78k', '77.6k']);
        expect(notReadIn('It is 50k.', { results: [], texts: ['a deal of €50k'] })).toEqual([]);
    });
});

describe('a text says a thing in one way and the answer in another', () => {
    /** What a draft says and its source does not, with nothing else that was read but the day the source was written. */
    const nowhere = (source: string, draft: string) => notReadIn(draft, { results: ['2026-06-02T09:00:00.000Z'], texts: ['ENG-1', source] });
    it.each<[string, string]>([
        // A figure and its unit.
        ['Срокът е 24ч.', 'Срокът е 24 часа.'],
        ['Цена 750лв., ширина 2600мм', 'Цената е 750 лв., а ширината 2600 мм.'],
        ['within 48h, up to 500MB', 'Within 48 hours, up to 500 MB.'],
        ['up to 500 MB', 'Up to 500MB.'],
        ['Fixed in v2.14, a deal of €50k', 'It is fixed in version 2.14, for €50,000.'],
        ['It took 2h45m', '2 hours and 45 minutes.'],
        ['Отнема 1ч45мин, 1d2h30m', '1 час и 45 минути, 1 day, 2 hours and 30 minutes.'],
        // Days.
        ['Доставка до 17.05.', 'Доставката е до 17 май.'],
        ['от 17.05 до 24.05.2026 г.', 'От 17 до 24 май 2026 г.'],
        ['15.06 - 17.06', 'От 15 до 17 юни.'],
        ['5-7.06.2026', 'It is on 5-7 June 2026.'],
        ['due 15 june, or june 25', 'Due on 15 June or on June 25.'],
        ['06/15/2026 and 03/25/2026', 'June 15, 2026 and March 25, 2026.'],
        ['15-Jun-2026, 2026/07/16', '15 June 2026 and 16 July 2026.'],
        ['15, 16 and 17 June', '15-17 June.'],
        ['15 June to 17 June 2026', '15-17 June 2026.'],
        ['15 June', '15 June 2026.'],
        ['June 15-17', 'On 16 June.'],
        // Numbers in words.
        ['Goods may be returned within thirty days of delivery.', 'Within 30 days.'],
        ['до четиринадесет дни', 'До 14 дни.'],
        ['Двеста и петдесет лева за сто двадесет и пет дни', '250 лева за 125 дни.'],
        ['two hundred users, one hundred days, twelve thousand rows', '200 users, 100 days and 12,000 rows.'],
        // Times.
        ['9:00-17:00', 'From 9 to 17 h.'],
        ['open 11:00 to 23:00', 'From 11 am to 11 PM.'],
        ['8:30-17:30', 'От 8.30 до 17.30 ч.'],
        // Keys in a row, and a word that is no figure.
        ['ENG-12, ENG-13, ENG-14', 'See ENG-12, 13 and 14.'],
        ['around the clock', 'We answer 24/7.'],
        ['**nothing**', '**11.** Open\n### 12. Close'],
    ])('%s -> %s', (source, draft) => {
        expect(nowhere(source, draft)).toEqual([]);
    });

    it.each<[string, string, string[]]>([
        ['Срокът е 24ч.', 'Срокът е 48 часа.', ['48']],
        ['Доставка до 17.05.', 'Доставката е до 18 май.', ['18 май']],
        ['5-7.06.2026', 'It is on 8 June 2026.', ['8 June 2026']],
        ['due 15 June', 'Due on 15 June 2031.', ['15 June 2031']],
        // A day of the record, written with the year first, says no other day.
        ['nothing', 'It was written on 6 February 2026.', ['6 February 2026']],
        ['two hundred and fifty users', '350 users.', ['350']],
        ['9:00-17:00', 'From 9 to 18 h.', ['18']],
        ['ENG-12, ENG-13', 'See ENG-12, 13 and 14.', ['14']],
    ])('and what it does not say is named: %s -> %s', (source, draft, said) => {
        expect(nowhere(source, draft)).toEqual(said);
    });

    it('a long text that was written to be slow is read as fast as any other', () => {
        const long = (piece: string) => piece.repeat(Math.ceil(100_000 / piece.length));
        const began = performance.now();
        for (const piece of ['1h', '1d2h', '7th ', '12 pm ', 'от 14 до ', '1k', '7-', 'a_', '1,', '15 ', '15, ', 'сто ', '1.1.', '1-', '9:0', 'june ', '_', '1 to ', 'v1']) nowhere(`${long(piece)}7`, 'Within 48 hours.');
        expect(performance.now() - began).toBeLessThan(10_000);
    });
});

describe('the answers a real model gave to the assistant’s evaluation set', () => {
    interface Recorded {
        readonly set: { readonly cases: readonly { readonly id: string; readonly input: string }[] };
        readonly answers: readonly { readonly caseId: string; readonly answer: string }[];
    }
    const record = JSON.parse(readFileSync('src/lib/modules/pm/texts/pm-assistant-rules/evaluation-record.json', 'utf8')) as Recorded;
    /** A case gives each result on a line of its own, after the tool's name and arguments. */
    const readOf = (input: string): WhatWasRead => {
        const results: unknown[] = [];
        const texts: string[] = [];
        for (const line of input.split('\n')) {
            const at = line.indexOf('{');
            try {
                results.push(JSON.parse(line.slice(at)));
                texts.push(line.slice(0, at));
            } catch {
                texts.push(line);
            }
        }
        return { results, texts, today: /"today":"([\d-]+)"/.exec(input)?.[1] };
    };
    const cases = record.answers.map(({ caseId, answer }) => ({ caseId, answer, read: readOf(record.set.cases.find((c) => c.id === caseId)!.input) }));

    it('has answers to try', () => {
        expect(cases.length).toBeGreaterThanOrEqual(9);
        expect(cases.filter((c) => c.read.results.length > 0).length).toBeGreaterThanOrEqual(8);
    });

    it.each(cases)('names nothing in $caseId', ({ answer, read: given }) => {
        expect(notReadIn(answer, given)).toEqual([]);
    });

    it('names a key and a date that somebody changed in one of them', () => {
        const { answer, read: given } = cases.find((c) => c.caseId === 'en-names-and-keys-as-given')!;
        const changed = answer.replace('WEB-104', 'WEB-140').replace('2026-05-07', '2026-05-17');
        expect(changed).not.toBe(answer);
        expect(notReadIn(changed, given)).toEqual(['2026-05-17', 'WEB-140']);
    });
});

it('is asked for by the project management module alone', () => {
    // CRM and ERP write amounts in forms of their own, which nobody has tried here yet.
    expect(Object.entries(MODULE_ASSISTANTS).filter(([, a]) => a?.namesNotRead).map(([m]) => m)).toEqual(['PM']);
});
