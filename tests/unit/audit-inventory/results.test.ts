/**
 * What a test count found (Infleqt Audit 7b-2): the worked example of the design word
 * for word, a published example of another program, and random counts against a plain
 * second implementation.
 */
import { fromMillionths, toMillionths } from '@/lib/audit-datasets/kinds';
import { FACTOR_FOR_NO_ERRORS, limitWithNoErrors } from '@/lib/audit-inventory/draw';
import { ERRORS_JUDGED_MAX, FACTORS } from '@/lib/audit-inventory/factors';
import { countedOf, errorsByHand, figuresThen, judgeLine, projectedOf, projectionOf, rulesVersionOf, type BookLine, type CountedEntry, type DrawToProject } from '@/lib/audit-inventory/results';
import { differenceText, differenceValue, plainAtRandom, plainByValue, type PlainLine } from '../../helpers/inventory-results-reference';
import { mulberry32 } from '../../helpers/pm-seeded-random';

const COUNT = { countMoment: 'END_OF_DAY' as const, listDay: '2026-12-31' };
let made = 0;
const part = (quantity: string | null, over: Partial<CountedEntry> = {}): CountedEntry => ({
    id: `e${++made}`, round: 1, kind: 'COUNTED', replacesEntryId: null, quantity, notClients: '0', damaged: '0', countedOn: '2026-12-31', cameIn: '0', wentOut: '0', recordedAt: '2026-12-31T15:00:00.000Z', ...over,
});
const book = (basis: BookLine['basis'], bookQuantity: string | null, bookValue: string | null, inList: BookLine['inList'] = 'YES', hits: BookLine['hits'] = 1): BookLine => ({ basis, hits, bookQuantity, bookValue, inList });
const judge = (line: BookLine, entries: CountedEntry[], decision: { about: string; explained: string } | null = null, records: Parameters<typeof judgeLine>[3] = []) => ({ line, result: judgeLine(line, entries, COUNT, records, decision) });
const VALUE: DrawToProject = {
    method: 'VALUE', certainty: 95, tolerable: '30000', interval: '10000', startAt: '4321', populationUnits: 10, populationValue: '70000',
    rounds: [{ total: '70000', asked: null, interval: '10000.00', taken: 2, takenValue: '40000' }],
};

describe('the worked example, S = 4,321 and a step of 10,000', () => {
    const lines = {
        A02: (counted = '1267.5') => judge(book('CERTAIN', '1300', '26000'), [part(counted)]),
        A06: () => judge(book('CERTAIN', '1400', '14000'), [part('1400')]),
        A05: (counted = '940.5', decision: { about: string; explained: string } | null = null) => judge(book('DRAWN', '990', '9900'), [part(counted)], decision),
        A03: (counted = '351.9') => judge(book('DRAWN', '345', '3450'), [part(counted)]),
        A09: (notClients = '0') => judge(book('DRAWN', '700', '7000'), [part('700', { notClients })]),
    };
    it('books too high by 950, and 31,525 is above 30,000: not enough', () => {
        expect(projectionOf(VALUE, [lines.A02(), lines.A06(), lines.A05(), lines.A03(), lines.A09()])).toEqual({
            why: null,
            lines: { all: 5, toCount: 0, notComparable: 0, notCounted: 0, checkedOtherwise: 0, saidOtherwise: 0 },
            notDrawnFrom: null,
            before: {
                certain: '-650', drawn: '-300', total: '-950', tooHigh: '-1150', tooLow: '200', errors: 3,
                limit: { amount: '31525', noErrors: '30000', forErrors: '875', certain: '650', notDrawnFrom: '0' },
                verdict: 'NOT_ENOUGH',
            },
            after: expect.objectContaining({ total: '-950' }),
        });
    });
    it('no error at all: 30,000 is not above 30,000: enough', () => {
        const { before } = projectionOf(VALUE, [lines.A02('1300'), lines.A06(), lines.A05('990'), lines.A03('345'), lines.A09()]);
        expect(before).toMatchObject({ total: '0', errors: 0, limit: { amount: '30000' }, verdict: 'ENOUGH' });
        expect(before!.limit!.noErrors).toBe(limitWithNoErrors('10000', 95));
    });
    it('700 of 700 are not the client\'s: that line alone stands for 10,000', () => {
        const a09 = lines.A09('700');
        expect(a09.result).toMatchObject({ counted: '0', notClients: '700', difference: '-700', differenceValue: '-7000' });
        const { before } = projectionOf(VALUE, [lines.A02(), lines.A06(), lines.A05(), lines.A03(), a09]);
        expect(before).toMatchObject({ total: '-10950', limit: { amount: '48925' }, verdict: 'NOT_ENOUGH' });
    });
    it('goods in transit, all of A05: after decisions 450 and 30,650, and before as it was', () => {
        const a05 = lines.A05('940.5', { about: '-49.5', explained: '-49.5' });
        expect(a05.result).toMatchObject({ difference: '-49.5', decision: 'STANDS', error: '0', errorValue: '0' });
        const { before, after } = projectionOf(VALUE, [lines.A02(), lines.A06(), a05, lines.A03(), lines.A09()]);
        expect(before).toMatchObject({ total: '-950', limit: { amount: '31525' } });
        expect(after).toMatchObject({ total: '-450', errors: 2, limit: { amount: '30650' }, verdict: 'NOT_ENOUGH' });
    });
    it('at random: 90 too high in 9,000, of 70,000', () => {
        const draw: DrawToProject = { ...VALUE, method: 'RANDOM', certainty: null, tolerable: null, interval: null, startAt: null, rounds: [] };
        const { before } = projectionOf(draw, [judge(book('DRAWN', '100', '9000'), [part('99')])]);
        expect(before).toEqual({ certain: '0', drawn: '-700', total: '-700', tooHigh: '-700', tooLow: '0', errors: 1, limit: null, verdict: null });
    });
});

it('the example HighBond publishes gives 1,201.69 here too', () => {
    const line = (value: string, counted: string) => judge(book('DRAWN', value, value), [part(counted)]);
    const { before } = projectionOf({ ...VALUE, interval: '6283.33', startAt: '1' }, [line('1000', '930'), line('1250', '1450'), line('3200', '2300')]);
    expect(Number(before!.total).toFixed(2)).toBe('-1201.69');
});

describe('one line', () => {
    it('a later round replaces the first; both were kept', () => {
        const entries = [part('100'), part(null, { kind: 'ASKED_AGAIN', round: 2 }), part('110', { round: 2 })];
        expect(judge(book('PICKED', '120', '1500'), entries).result).toMatchObject({ counted: '110', difference: '-10', differenceValue: '-125' });
        expect(judge(book('PICKED', '120', '1500'), entries.slice(0, 2)).result).toMatchObject({ state: 'TO_COUNT', counted: null, why: 'TO_COUNT', difference: null });
    });
    it('two parts make the book, and damaged goods change nothing', () => {
        expect(judge(book('PICKED', '100', '1000'), [part('40', { damaged: '7' }), part('60')]).result).toMatchObject({ counted: '100', damaged: '7', difference: '0', differenceValue: '0', error: '0' });
    });
    it('what could not be counted is a whole error, and what was checked another way counts as counted', () => {
        expect(judge(book('DRAWN', '10', '50'), [part(null, { kind: 'NOT_COUNTED' })]).result).toMatchObject({ counted: '0', difference: '-10', differenceValue: '-50' });
        // A day of its own means nothing for a line nobody counted.
        expect(judge(book('DRAWN', '10', '50'), [part(null, { kind: 'NOT_COUNTED', countedOn: '2027-01-15' })]).result.why).toBeNull();
        expect(judge(book('DRAWN', '10', '50'), [part('9', { kind: 'CHECKED_OTHERWISE' })]).result).toMatchObject({ difference: '-1', differenceValue: '-5' });
    });
    it('compares only what stands at the end of the day of the list', () => {
        const why = (over: Partial<CountedEntry>, records: Parameters<typeof judgeLine>[3] = []) => judge(book('DRAWN', '10', '50'), [part('10', over)], null, records).result.why;
        expect(why({})).toBeNull();
        expect(why({ countedOn: '2027-01-01' })).toBe('COUNT_NEEDS_COMPARISON');
        expect(why({ countedOn: '2026-12-30' })).toBe('COUNT_NEEDS_COMPARISON');
        expect(why({ cameIn: '1' })).toBe('COUNT_NEEDS_COMPARISON');
        expect(why({ wentOut: '0.5' })).toBe('COUNT_NEEDS_COMPARISON');
        // The start of the next day is the same moment, also when the record of the place says so afterwards.
        const place = (countedOn: string, countMoment: 'START_OF_DAY' | 'END_OF_DAY') => [{ countedOn, countMoment, recordedAt: '2027-01-02T10:00:00.000Z' }];
        expect(why({ countedOn: '2027-01-05' }, place('2027-01-01', 'START_OF_DAY'))).toBeNull();
        expect(why({}, place('2026-12-31', 'START_OF_DAY'))).toBe('COUNT_NEEDS_COMPARISON');
        const start = { countMoment: 'START_OF_DAY' as const, listDay: '2026-12-31' };
        expect(judgeLine(book('DRAWN', '10', '50'), [part('10', { countedOn: '2027-01-01' })], start, [], null).why).toBeNull();
        expect(judgeLine(book('DRAWN', '10', '50'), [part('10', { countedOn: '2027-01-01' })], { ...start, listDay: null }, [], null).why).toBe('COUNT_NEEDS_COMPARISON');
    });
    it('six in the book at 60 and five there is one missing, worth 60; one of a line whose value no price explains takes its share of that', () => {
        // The reasoning roadmap's own example (F3).
        expect(judge(book('PICKED', '6', '360'), [part('5')]).result).toMatchObject({ difference: '-1', differenceValue: '-60' });
        // Two desks at 150 carried at 305, one there: 152.50, not 150. So this and the 5 a valuation
        // finds in the list's own arithmetic share 2.50, and are not to be added up.
        expect(judge(book('PICKED', '2', '305'), [part('1')]).result).toMatchObject({ difference: '-1', differenceValue: '-152.5' });
        expect(judge(book('PICKED', '2', '305'), [part('2')]).result).toMatchObject({ difference: '0', differenceValue: '0' });
    });
    it('says why there is no difference', () => {
        expect(judge(book('FLOOR', null, null, 'NO'), [part('3')]).result).toMatchObject({ counted: '3', why: 'NOT_IN_LIST', difference: null });
        expect(judge(book('FLOOR', null, null, 'OTHER_PLACE'), [part('3')]).result.why).toBe('NOT_IN_LIST');
        expect(judge(book('PICKED', null, null, 'NO_LIST'), [part('3')]).result.why).toBe('NO_LIST');
        expect(judge(book('PICKED', null, null), [part('3')]).result.why).toBe('NO_BOOK_QUANTITY');
        expect(judge(book('FLOOR', '3', '9'), [part('3'), part(null, { kind: 'WITHDRAWN' })]).result).toMatchObject({ state: 'WITHDRAWN', counted: null, why: 'WITHDRAWN' });
    });
    it('has a difference in money only of a quantity above zero with a value', () => {
        expect(judge(book('PICKED', '10', null), [part('9')]).result).toMatchObject({ difference: '-1', differenceValue: null, errorValue: null });
        expect(judge(book('PICKED', '0', '0'), [part('9')]).result).toMatchObject({ difference: '9', differenceValue: null });
        expect(judge(book('PICKED', '-35', '-350'), [part('1')]).result).toMatchObject({ difference: '36', differenceValue: null });
    });
    it('rounds the money once, half away from zero', () => {
        expect(judge(book('PICKED', '3', '1'), [part('2')]).result.differenceValue).toBe('-0.333333');
        expect(judge(book('PICKED', '3', '2'), [part('4')]).result.differenceValue).toBe('0.666667');
        expect(judge(book('PICKED', '2', '0.000001'), [part('1')]).result.differenceValue).toBe('-0.000001');
        expect(judge(book('PICKED', '2', '0.000001'), [part('3')]).result.differenceValue).toBe('0.000001');
        // The largest amounts a list may hold.
        expect(judge(book('PICKED', '999999999999999.999999', '999999999999999.999999'), [part('0')]).result.differenceValue).toBe('-999999999999999.999999');
    });
    it('a decision speaks of the difference it was made on, and of no other', () => {
        const decision = { about: '-10', explained: '-4' };
        expect(judge(book('PICKED', '100', '1000'), [part('90')], decision).result).toMatchObject({ decision: 'STANDS', error: '-6', errorValue: '-60' });
        expect(judge(book('PICKED', '100', '1000'), [part('91')], decision).result).toMatchObject({ decision: 'OUT_OF_DATE', error: '-9', errorValue: '-90' });
        expect(judge(book('PICKED', '100', '1000'), [], decision).result).toMatchObject({ decision: 'OUT_OF_DATE', error: null });
        // `-10.000000`, as the database may give it, is the same difference.
        expect(judge(book('PICKED', '100', '1000'), [part('90')], { about: '-10.000000', explained: '0.000000' }).result).toMatchObject({ decision: 'STANDS', error: '-10' });
    });
    it('a decision about goods that were counted explains nothing once they could not be counted', () => {
        const decision = { about: '-990', explained: '-990' };
        const zero = part('0');
        expect(judge(book('DRAWN', '990', '9900'), [zero], decision).result).toMatchObject({ decision: 'STANDS', error: '0' });
        // The same difference, and nobody saw anything.
        const asked = [zero, part(null, { kind: 'ASKED_AGAIN', round: 2 }), part(null, { kind: 'NOT_COUNTED', round: 2 })];
        expect(judge(book('DRAWN', '990', '9900'), asked, decision).result).toMatchObject({ state: 'NOT_COUNTED', difference: '-990', decision: 'OUT_OF_DATE', error: '-990', errorValue: '-9900' });
    });
    it('knows when a number was not counted, and when another number stood there before', () => {
        const flags = (...entries: CountedEntry[]) => {
            const { checkedOtherwise, saidOtherwise } = judge(book('PICKED', '700', '7000'), entries).result;
            return [checkedOtherwise, saidOtherwise];
        };
        const zero = part('0');
        expect(flags(part('700'))).toEqual([false, false]);
        expect(flags(part('700', { kind: 'CHECKED_OTHERWISE' }))).toEqual([true, false]);
        expect(flags(zero, part('700', { kind: 'CHECKED_OTHERWISE', replacesEntryId: zero.id }))).toEqual([true, true]);
        expect(flags(zero, part(null, { kind: 'ASKED_AGAIN', round: 2 }), part('700', { round: 2 }))).toEqual([false, true]);
        // The same number again, or in two parts, is no other one.
        expect(flags(part('700'), part(null, { kind: 'ASKED_AGAIN', round: 2 }), part('300', { round: 2 }), part('400', { round: 2 }))).toEqual([false, false]);
    });
    it('adds up the client\'s goods', () => expect(countedOf([part('40', { notClients: '1.5' }), part('60')])).toBe('98.5'));
});

describe('the whole', () => {
    const equal = () => judge(book('DRAWN', '10', '100'), [part('10')]);
    it('says nothing while a line it needs has no answer, or cannot be compared yet', () => {
        const toCount = judge(book('CERTAIN', '10', '100'), []);
        const other = judge(book('DRAWN', '10', '100'), [part('10', { countedOn: '2027-01-15' })]);
        expect(projectionOf(VALUE, [equal(), toCount, other])).toMatchObject({ why: 'LINES_TO_COUNT', lines: { all: 3, toCount: 1, notComparable: 1 }, before: null, after: null });
        expect(projectionOf(VALUE, [equal(), other])).toMatchObject({ why: 'COUNT_NEEDS_COMPARISON', before: null, after: null });
        // Those added by hand hold nothing back, and say nothing of the rest.
        const byHand = [judge(book('PICKED', '10', '100'), []), judge(book('FLOOR', '10', '100'), [part('1')])];
        expect(projectionOf(VALUE, [equal(), ...byHand])).toMatchObject({ why: null, lines: { all: 1 }, before: { errors: 0, total: '0' } });
        expect(projectionOf(null, byHand)).toMatchObject({ why: 'NO_LIST', before: null });
    });
    it('says how many of its lines were checked another way or had another number, and adds up the errors it does not project', () => {
        const zero = part('0');
        const lines = [
            equal(),
            judge(book('DRAWN', '10', '100'), [zero, part('10', { kind: 'CHECKED_OTHERWISE', replacesEntryId: zero.id })]),
            judge(book('PICKED', '10', '100'), [part('7', { kind: 'CHECKED_OTHERWISE' })]),
            judge(book('FLOOR', '10', '100'), [part('12')]),
            judge(book('FLOOR', '10', null), [part('9')]),
        ];
        const projection = projectionOf(VALUE, lines);
        expect(projection.lines).toMatchObject({ all: 2, checkedOtherwise: 1, saidOtherwise: 1 });
        expect(errorsByHand(lines)).toEqual({ errors: 3, withoutValue: 1, tooHigh: '-30', tooLow: '20' });
        const [open, records] = [{ toCount: 0, undecided: 3, notCounted: 0, needsComparison: 0, notInList: 0, damaged: 0 }, { lines: 5, entries: 6, places: 0, decisions: 0 }];
        expect(figuresThen(projection, open, records)).toEqual({ why: null, said: { total: '0', tooHigh: '0', tooLow: '0', errors: 0, limit: '30000', verdict: 'ENOUGH' }, open, records });
        expect(figuresThen(projectionOf(null, lines), open, records)).toMatchObject({ why: 'NO_LIST', said: null });
    });
    it('a line that could not be counted is in it as a whole error, by name', () => {
        expect(projectionOf(VALUE, [equal(), judge(book('DRAWN', '10', '100'), [part(null, { kind: 'NOT_COUNTED' })])])).toMatchObject({ lines: { notCounted: 1 }, before: { total: '-10000' } });
    });
    it('too low is never set against too high: one alone above is above', () => {
        const [high, low] = [judge(book('CERTAIN', '10', '40000'), [part('0')]), judge(book('CERTAIN', '10', '40000'), [part('20')])];
        expect(projectionOf(VALUE, [high, low]).before).toMatchObject({ total: '0', tooHigh: '-40000', tooLow: '40000', verdict: 'PROJECTED_ABOVE' });
        expect(projectionOf(VALUE, [low]).before).toMatchObject({ limit: { amount: '30000' }, verdict: 'PROJECTED_ABOVE' });
    });
    it('with everything taken for certain there is no more than what was found', () => {
        const all: DrawToProject = { ...VALUE, startAt: null, populationUnits: 2 };
        expect(projectionOf(all, [judge(book('CERTAIN', '10', '100'), [part('9')])]).before).toMatchObject({ limit: { amount: '10', noErrors: '0' }, verdict: 'ENOUGH' });
    });
    it('what was never drawn from is in the limit whole', () => {
        const some: DrawToProject = { ...VALUE, startAt: null };
        expect(projectionOf(some, [judge(book('CERTAIN', '10', '100'), [part('9')])])).toMatchObject({ notDrawnFrom: { units: 8, value: '30000' }, before: { limit: { amount: '30010', notDrawnFrom: '30000' }, verdict: 'NOT_ENOUGH' } });
    });
    it('judges 100 errors and not 101', () => {
        const wrong = (n: number) => Array.from({ length: n }, () => judge(book('DRAWN', '1000', '1000'), [part('999')]));
        const judged = projectionOf(VALUE, wrong(ERRORS_JUDGED_MAX)).before!;
        expect(judged).toMatchObject({ errors: 100, limit: { forErrors: fromMillionths((toMillionths(FACTORS[95][100]!) - toMillionths('3.00')) * BigInt(10)) } });
        expect(projectionOf(VALUE, wrong(101)).before).toMatchObject({ errors: 101, total: '-1010', limit: null, verdict: 'TOO_MANY_ERRORS' });
    });
    it('a count has rules of its own when a line of it can be drawn twice, and no other count has new ones', () => {
        const version = (method: string, methodVersion: number) => rulesVersionOf({ method, methodVersion });
        expect([version('VALUE', 1), version('VALUE', 2), version('RANDOM', 1), version('NO_LIST', 1)]).toEqual([1, 2, 1, 1]);
    });

    it('a line drawn twice stands for both steps, and is two errors in the limit', () => {
        // 5% too high for two steps of 10,000: 1,000. In the limit 1.75 and 1.55 of 5% of a step.
        const twice = [judge(book('DRAWN', '990', '9900', 'YES', 2), [part('940.5')]), judge(book('DRAWN', '700', '7000'), [part('700')])];
        expect(projectionOf(VALUE, twice).before).toMatchObject({ total: '-1000', tooHigh: '-1000', errors: 1, limit: { amount: '31650', noErrors: '30000', forErrors: '1650' } });
        expect(projectedOf(VALUE, twice[0]!.line, twice[0]!.result)).toBe('-1000');
        // As two lines with one hit each, wrong in the same proportion.
        const [one] = [judge(book('DRAWN', '990', '9900'), [part('940.5')])];
        expect(projectionOf(VALUE, [one, one, twice[1]!]).before).toMatchObject({ total: '-1000', errors: 2, limit: { amount: '31650' } });
        // Fifty-one such lines are 102 errors.
        expect(projectionOf(VALUE, Array.from({ length: 51 }, () => twice[0]!)).before).toMatchObject({ errors: 51, limit: null });
    });
    it('at random needs a value for everything it was drawn from', () => {
        const draw: DrawToProject = { ...VALUE, method: 'RANDOM', certainty: null, tolerable: null, interval: null, startAt: null, rounds: [] };
        expect(projectionOf({ ...draw, populationValue: null }, [equal()]).why).toBe('VALUE_MISSING');
        expect(projectionOf(draw, [judge(book('DRAWN', '10', null), [part('10')])]).why).toBe('VALUE_MISSING');
        expect(projectionOf(draw, [judge(book('DRAWN', '10', '0'), [part('9')])]).why).toBe('NOTHING_OF_VALUE');
    });
});

it('every factor is the smallest with two decimals that is sure enough, worked out from the other end', () => {
    // The chance of MORE than n, from the largest term downwards, in logarithms.
    const lnFactorial = [0];
    for (let i = 1; i <= 500; i++) lnFactorial.push(lnFactorial[i - 1]! + Math.log(i));
    const chanceOfMore = (n: number, expected: number) => {
        let sum = 0;
        for (let i = 500; i > n; i--) sum += Math.exp(i * Math.log(expected) - expected - lnFactorial[i]!);
        return sum;
    };
    for (const certainty of [95, 90, 80] as const) {
        const factors = FACTORS[certainty];
        expect(factors).toHaveLength(ERRORS_JUDGED_MAX + 1);
        expect(factors[0]).toBe(FACTOR_FOR_NO_ERRORS[certainty]);
        factors.forEach((factor, n) => {
            expect(/^\d+\.\d\d$/.test(factor)).toBe(true);
            expect(chanceOfMore(n, Number(factor))).toBeGreaterThanOrEqual(certainty / 100);
            expect(chanceOfMore(n, Number(factor) - 0.01)).toBeLessThan(certainty / 100);
        });
    }
});

it('agrees with a plain second implementation on 600 random counts', () => {
    const random = mulberry32(20261229);
    const whole = (max: number) => Math.floor(random() * max);
    const amount = (max: number) => `${1 + whole(max)}.${String(whole(1_000_000)).padStart(6, '0')}`;
    const seen = new Set<string>();
    for (let run = 0; run < 600; run++) {
        const many = random() < 0.04;
        const lines: PlainLine[] = Array.from({ length: many ? 190 + whole(40) : 1 + whole(12) }, () => {
            const quantity = amount(5_000);
            // Equal, close, far off, or nothing at all.
            const counted = [quantity, fromMillionths(toMillionths(quantity) + BigInt(whole(2_000) - 1_000)), amount(6_000), '0'][many ? 1 : whole(4)]!;
            const basis = random() < 0.3 && !many ? 'CERTAIN' : 'DRAWN';
            const line: PlainLine = { basis, hits: basis === 'DRAWN' && random() < 0.2 ? 2 : 1, quantity, value: amount(20_000), counted, explained: '0' };
            const difference = toMillionths(differenceText(line));
            // All of it, a part, or none.
            const explained = random() < 0.4 ? (difference * BigInt(whole(11))) / BigInt(10) : BigInt(0);
            return { ...line, explained: fromMillionths(explained) };
        });
        const judged = lines.map((line) => judge(book(line.basis, line.quantity, line.value, 'YES', line.hits), [part(line.counted)], differenceText(line) === '0' ? null : { about: differenceText(line), explained: line.explained }));
        judged.forEach(({ result }, i) => {
            expect(result).toMatchObject({ difference: differenceText(lines[i]!), differenceValue: differenceValue(lines[i]!) });
        });
        const interval = `${1 + whole(9_000)}.${String(whole(100)).padStart(2, '0')}`;
        const [hits, rest] = [random() < 0.9, amount(3_000)];
        const settings = { interval, certainty: ([95, 90, 80] as const)[whole(3)]!, tolerable: amount(random() < 0.5 ? 200_000 : 20_000) };
        const draw: DrawToProject = {
            method: 'VALUE', ...settings, startAt: hits ? '0.01' : null, populationUnits: 9, populationValue: '70000',
            rounds: [{ total: fromMillionths(toMillionths(rest) + BigInt(7)), asked: 3, interval, taken: 3, takenValue: '0.000007' }],
        };
        const { before, after } = projectionOf(draw, judged);
        for (const [figures, of] of [[before!, lines.map((line) => ({ ...line, explained: '0' }))], [after!, lines]] as const) {
            const plain = plainByValue([...of], { ...settings, hits, rest: hits ? '0' : rest });
            expect({ tooHigh: figures.tooHigh, tooLow: figures.tooLow, total: figures.total, limit: figures.limit?.amount ?? null, verdict: figures.verdict }).toEqual(plain);
            seen.add(plain.verdict);
        }
        const population = amount(900_000);
        const random_ = projectionOf({ ...draw, method: 'RANDOM', populationValue: population }, judged).after!;
        expect({ tooHigh: random_.tooHigh, tooLow: random_.tooLow, total: random_.total }).toEqual(plainAtRandom(lines, population));
    }
    // Each answer was given at least once, or this compared nothing.
    expect([...seen].sort()).toEqual(['ENOUGH', 'NOT_ENOUGH', 'PROJECTED_ABOVE', 'TOO_MANY_ERRORS']);
});
