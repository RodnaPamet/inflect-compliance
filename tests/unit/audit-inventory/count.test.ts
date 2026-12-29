/** Counting one line, and what a place's record holds (Infleqt Audit 7b). */
import { MEMO_QUESTIONS, dayOf, isSameUnit, readMemo, readQuantity, remarksOf, standingOf, writeMemo, type CountEntry, type EntryKind } from '@/lib/audit-inventory/count';

describe('a number as it is typed', () => {
    const read = (typed: string) => {
        const result = readQuantity(typed);
        return result.ok ? result.value : result.reason;
    };

    it('takes a small sum, exactly', () => {
        expect(readQuantity('12*48+6')).toEqual({ ok: true, value: '582', isSum: true, couldBeThousands: false });
        expect(readQuantity('582')).toEqual({ ok: true, value: '582', isSum: false, couldBeThousands: false });
        expect(read('12 * 48 + 6')).toBe('582');
        expect(read('2*0,5+1.25')).toBe('2.25');
        expect(read('0.1*0.1*0.1')).toBe('0.001');
        expect(read('1+2*3+4')).toBe('11');
        // Zero is a count, and nothing is not.
        expect([read('0'), read('0,0'), read(' ')]).toEqual(['0', '0', 'EMPTY']);
    });

    it('reads one decimal mark, a comma or a point', () => {
        expect([read('1,5'), read('1.5'), read('007'), read('1267,50')]).toEqual(['1.5', '1.5', '7', '1267.5']);
        // A scale shows this. The page says how it was read.
        expect(readQuantity('12,500')).toEqual({ ok: true, value: '12.5', isSum: false, couldBeThousands: true });
        expect(readQuantity('0,500')).toMatchObject({ value: '0.5', couldBeThousands: false });
        expect(readQuantity('1234,567')).toMatchObject({ value: '1234.567', couldBeThousands: false });
        expect([read('1,000'), read('12.000'), read('2*1,000')]).toEqual(Array(3).fill('MEANS_THOUSANDS'));
    });

    it('takes nothing else', () => {
        for (const typed of ['-1', '+5', '5+', '*2', '2**3', '1 000', '1,2,3', '1e3', '12x4', '(1+2)*3', '6/2', '٣', 'много', '.5', '5.', `${'1+'.repeat(30)}1`]) {
            expect([typed, read(typed)]).toEqual([typed, 'NOT_A_QUANTITY']);
        }
        expect(read('0.1234567')).toBe('NOT_A_QUANTITY');
        expect(read('0.0001*0.0001')).toBe('TOO_MANY_DECIMALS');
        expect(read('999999999999999*9')).toBe('TOO_LARGE');
        expect(read('999999999999999')).toBe('999999999999999');
    });
});

it('two units are one as the lists compare them', () => {
    expect([isSameUnit('Бр.', 'бр'), isSameUnit('кг', 'KG'), isSameUnit(null, '')]).toEqual([true, false, true]);
});

describe('the parts of a line', () => {
    const entry = (id: string, kind: EntryKind, round = 1, replacesEntryId: string | null = null): CountEntry => ({ id, kind, round, replacesEntryId });
    const of = (...entries: CountEntry[]) => {
        const { state, round, parts, askedAgain } = standingOf(entries);
        return { state, round, parts: parts.map(({ id }) => id), askedAgain };
    };

    it('are added up, in whatever order they come', () => {
        expect(of()).toEqual({ state: 'TO_COUNT', round: 1, parts: [], askedAgain: false });
        expect(of(entry('b', 'COUNTED'), entry('a', 'COUNTED'))).toEqual({ state: 'COUNTED', round: 1, parts: ['b', 'a'], askedAgain: false });
        expect(of(entry('a', 'CHECKED_OTHERWISE'))).toMatchObject({ state: 'COUNTED' });
        expect(of(entry('a', 'NOT_COUNTED'))).toEqual({ state: 'NOT_COUNTED', round: 1, parts: [], askedAgain: false });
        // Counted after all.
        expect(of(entry('a', 'NOT_COUNTED'), entry('b', 'COUNTED'))).toMatchObject({ state: 'COUNTED', parts: ['b'] });
    });

    it('a correction takes the place of its part, and of nothing else', () => {
        expect(of(entry('a', 'COUNTED'), entry('b', 'COUNTED'), entry('c', 'COUNTED', 1, 'a'))).toMatchObject({ parts: ['b', 'c'] });
        expect(of(entry('a', 'COUNTED'), entry('b', 'COUNTED', 1, 'a'), entry('c', 'COUNTED', 1, 'b'))).toMatchObject({ parts: ['c'] });
        expect(of(entry('a', 'COUNTED'), entry('b', 'NOT_COUNTED', 1, 'a'))).toMatchObject({ state: 'NOT_COUNTED', parts: [] });
    });

    it('a later round replaces the earlier ones, also before it has a number', () => {
        expect(of(entry('a', 'COUNTED'), entry('q', 'ASKED_AGAIN', 2))).toEqual({ state: 'TO_COUNT', round: 2, parts: [], askedAgain: true });
        expect(of(entry('a', 'COUNTED'), entry('q', 'ASKED_AGAIN', 2), entry('b', 'COUNTED', 2))).toEqual({ state: 'COUNTED', round: 2, parts: ['b'], askedAgain: false });
        expect(of(entry('a', 'COUNTED'), entry('b', 'COUNTED', 2))).toMatchObject({ round: 2, parts: ['b'] });
    });

    it('a line withdrawn is out, until another round', () => {
        expect(of(entry('a', 'COUNTED'), entry('w', 'WITHDRAWN'))).toMatchObject({ state: 'WITHDRAWN' });
        expect(of(entry('w', 'WITHDRAWN'), entry('b', 'COUNTED', 2))).toMatchObject({ state: 'COUNTED' });
    });

    it('a reason is asked for where the auditor has to give one', () => {
        expect(remarksOf('COUNTED', false)).toEqual({ codes: [], needed: false });
        expect(remarksOf('COUNTED', true).needed).toBe(true);
        expect(remarksOf('NOT_COUNTED', false)).toEqual({ codes: ['NO_ACCESS', 'OTHER'], needed: true });
        expect(remarksOf('CHECKED_OTHERWISE', false).codes).not.toContain('NO_ACCESS');
    });
});

describe('a place', () => {
    it('a later record corrects the day of what was recorded before it', () => {
        const count = { countMoment: 'END_OF_DAY' } as const;
        const at = (recordedAt: string, countedOn = '2025-12-31') => ({ countedOn, recordedAt });
        const record = (recordedAt: string, countedOn: string | null) => ({ recordedAt, countedOn, countMoment: countedOn === null ? null : ('START_OF_DAY' as const) });
        const records = [record('2026-01-02T10:00:00Z', '2026-01-01'), record('2026-01-02T11:00:00Z', null), record('2026-01-02T12:00:00Z', '2026-01-02')];
        expect(dayOf(at('2026-01-02T09:00:00Z'), count, [])).toEqual({ countedOn: '2025-12-31', countMoment: 'END_OF_DAY', corrected: false });
        expect(dayOf(at('2026-01-02T09:00:00Z'), count, records.slice(0, 2))).toEqual({ countedOn: '2026-01-01', countMoment: 'START_OF_DAY', corrected: true });
        expect(dayOf(at('2026-01-02T09:00:00Z'), count, records)).toMatchObject({ countedOn: '2026-01-02' });
        // What was recorded after the last correction has its own day.
        expect(dayOf(at('2026-01-02T13:00:00Z'), count, records)).toMatchObject({ countedOn: '2025-12-31', corrected: false });
    });

    it('the memo keeps the eight questions in their order, and what cannot be read is unanswered', () => {
        const stored = writeMemo([
            { question: 'EVERY_PLACE_OPEN', answer: 'NO', note: 'The cold room was locked' },
            { question: 'ORDER_AND_COMMISSION', answer: 'YES', note: '' },
            { question: 'MOVEMENT_STOPPED', answer: null, note: '' },
        ]);
        const memo = readMemo(stored);
        expect(memo.map(({ question }) => question)).toEqual([...MEMO_QUESTIONS]);
        expect(memo).toHaveLength(8);
        expect(memo.filter(({ answer }) => answer !== null)).toEqual([
            { question: 'ORDER_AND_COMMISSION', answer: 'YES', note: null },
            { question: 'EVERY_PLACE_OPEN', answer: 'NO', note: 'The cold room was locked' },
        ]);
        expect(writeMemo([])).toBeNull();
        for (const broken of [null, 'x', '[1]', '{"MOVEMENT_STOPPED":{"answer":"MAYBE","note":3}}']) expect(readMemo(broken).every(({ answer, note }) => answer === null && note === null)).toBe(true);
    });
});
