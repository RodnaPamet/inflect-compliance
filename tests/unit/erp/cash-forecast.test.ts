/**
 * The dated cash forecast and the drawer arithmetic (Inflect Business P21):
 * actual, reserved and expected money stay apart, nothing is converted and
 * nothing is counted twice.
 */
import { countDenominations } from '@/lib/erp/cash';
import { dayAfter, dayInZone, expectedOf, planCashForecast, salariesAsOne, type CashForecastInput, type ForecastItem } from '@/lib/erp/cash-forecast';

const item = (id: string, day: string, owedMinor: number, more: Partial<ForecastItem> = {}): ForecastItem =>
    ({ id, counterpartyId: 'c1', currency: 'EUR', day, owedMinor, disputedMinor: 0, inPaymentsMinor: 0, ...more });
const plan = (more: Partial<CashForecastInput>) =>
    planCashForecast({ asOfDay: '2026-03-27', days: 5, holdings: [{ currency: 'EUR', actualMinor: 10_000 }], reservations: [], receivables: [], payables: [], obligations: [], ...more });

describe('days', () => {
    test('a day begins at midnight in Sofia, winter and summer, and not at midnight UTC', () => {
        const sofia = (at: string) => dayInZone(new Date(at), 'Europe/Sofia');
        expect(sofia('2026-01-31T21:59:59Z')).toBe('2026-01-31');
        expect(sofia('2026-01-31T22:00:00Z')).toBe('2026-02-01');
        expect(sofia('2026-07-31T20:59:59Z')).toBe('2026-07-31');
        expect(sofia('2026-07-31T21:00:00Z')).toBe('2026-08-01');
        // The night the clocks go forward (03:00 to 04:00 on 29 March).
        expect([sofia('2026-03-28T22:00:00Z'), sofia('2026-03-29T20:59:59Z'), sofia('2026-03-29T21:00:00Z')]).toEqual(['2026-03-29', '2026-03-29', '2026-03-30']);
        // And back (04:00 to 03:00 on 25 October): a day of 25 hours.
        expect([sofia('2026-10-24T21:00:00Z'), sofia('2026-10-25T21:59:59Z'), sofia('2026-10-25T22:00:00Z')]).toEqual(['2026-10-25', '2026-10-25', '2026-10-26']);
        expect(dayInZone(new Date('2026-12-31T22:00:00Z'), 'Europe/Sofia')).toBe('2027-01-01');
    });

    test('the days follow one another over a clock change, a month and a leap day', () => {
        const [eur] = plan({ days: 5 });
        expect(eur.days.map((d) => d.day)).toEqual(['2026-03-27', '2026-03-28', '2026-03-29', '2026-03-30', '2026-03-31']);
        expect([dayAfter('2026-10-24', 2), dayAfter('2028-02-28', 1), dayAfter('2026-12-31', 1)]).toEqual(['2026-10-26', '2028-02-29', '2027-01-01']);
    });
});

describe('the forecast', () => {
    test('actual, reserved and expected stay apart, and only the running figure adds them', () => {
        const [eur] = plan({
            reservations: [{ currency: 'EUR', day: '2026-03-28', amountMinor: 3_000 }],
            receivables: [item('r1', '2026-03-29', 5_000)],
            payables: [item('p1', '2026-03-28', 4_000)],
            obligations: [{ currency: 'EUR', day: '2026-03-28', amountMinor: 4_500 }],
        });
        expect(eur).toMatchObject({ actualMinor: 10_000, reservedMinor: 3_000, availableMinor: 7_000, lowest: { day: '2026-03-28', runningMinor: -1_500 } });
        expect(eur.days.map((d) => [d.reservedOutMinor, d.forecastInMinor, d.forecastOutMinor, d.runningMinor])).toEqual([
            [0, 0, 0, 10_000], [3_000, 0, 8_500, -1_500], [0, 5_000, 0, 3_500], [0, 0, 0, 3_500], [0, 0, 0, 3_500],
        ]);
    });

    test('what a live payment carries is reserved and leaves the expectation; the rest of the item stays', () => {
        const [eur] = plan({
            reservations: [{ currency: 'EUR', day: '2026-03-30', amountMinor: 2_500 }],
            payables: [item('p1', '2026-03-28', 4_000, { inPaymentsMinor: 2_500 }), item('p2', '2026-03-28', 700, { inPaymentsMinor: 700 })],
        });
        expect(eur.days.reduce((n, d) => n + d.forecastOutMinor, 0)).toBe(1_500);
        expect(eur.days[4].runningMinor).toBe(10_000 - 4_000);
    });

    test('overdue money is expected on the first day and said apart; what is due after the last day is beyond', () => {
        const [eur] = plan({
            receivables: [item('r1', '2026-01-10', 900), item('r2', '2026-03-31', 50), item('r3', '2026-04-01', 60)],
            payables: [item('p1', '2026-03-26', 400)],
            reservations: [{ currency: 'EUR', day: '2026-03-20', amountMinor: 10 }, { currency: 'EUR', day: '2026-04-20', amountMinor: 20 }],
        });
        expect(eur.days[0]).toMatchObject({ reservedOutMinor: 10, forecastInMinor: 900, forecastOutMinor: 400, runningMinor: 10_490 });
        expect(eur).toMatchObject({ overdue: { inMinor: 900, outMinor: 400 }, beyond: { inMinor: 60, outMinor: 0, reservedOutMinor: 20 }, reservedMinor: 30 });
        expect(eur.days[4].forecastInMinor).toBe(50);
    });

    test('a disputed part is in no day and is shown apart, never more than is owed', () => {
        const [eur] = plan({ receivables: [item('r1', '2026-03-28', 1_000, { disputedMinor: 300 }), item('r2', '2026-03-28', 200, { disputedMinor: 500 })] });
        expect(eur.disputed).toEqual({ inMinor: 500, outMinor: 0 });
        expect(eur.days[1].forecastInMinor).toBe(700);
    });

    test('a credit note reduces what its own counterparty owes, the earliest due first, in its currency only', () => {
        const rows = [
            item('late', '2026-03-30', 1_000), item('soon', '2026-03-28', 400), item('credit', '2026-03-01', -600),
            item('other', '2026-03-28', 80, { counterpartyId: 'c2' }), item('usd', '2026-03-28', 90, { currency: 'USD' }), item('unused', '2026-03-28', -70, { counterpartyId: 'c3' }),
        ];
        expect(expectedOf(rows).expected).toEqual(expect.arrayContaining([
            { currency: 'EUR', day: '2026-03-30', amountMinor: 800 }, { currency: 'EUR', day: '2026-03-28', amountMinor: 80 }, { currency: 'USD', day: '2026-03-28', amountMinor: 90 },
        ]));
        expect(expectedOf(rows).expected).toHaveLength(3);
        expect(plan({ receivables: rows })[0].unusedCredit).toEqual({ inMinor: 70, outMinor: 0 });
    });

    test('currencies are never added together, also one with nothing held in it', () => {
        const both = plan({ holdings: [{ currency: 'USD', actualMinor: 500 }, { currency: 'EUR', actualMinor: 100 }, { currency: 'EUR', actualMinor: 25 }], payables: [item('p', '2026-03-28', 40, { currency: 'GBP' })] });
        expect(both.map((c) => [c.currency, c.actualMinor, c.days[4].runningMinor])).toEqual([['EUR', 125, 125], ['GBP', 0, -40], ['USD', 500, 500]]);
    });

    test('salaries as one figure sit on the earliest of their days, per currency', () => {
        expect(salariesAsOne([
            { currency: 'EUR', day: '2026-04-10', amountMinor: 100 }, { currency: 'EUR', day: '2026-04-05', amountMinor: 50 },
            { currency: 'BGN', day: '2026-04-07', amountMinor: 7 }, { currency: 'BGN', day: '2026-04-01', amountMinor: 0 },
        ])).toEqual([{ currency: 'BGN', day: '2026-04-07', amountMinor: 7 }, { currency: 'EUR', day: '2026-04-05', amountMinor: 150 }]);
    });
});

describe('a drawer count', () => {
    test('adds notes and coins in minor units, largest first', () => {
        expect(countDenominations([{ value: '0.05', pieces: 3 }, { value: '50', pieces: 2 }, { value: '2.00', pieces: 0 }], 'EUR')).toEqual({
            rows: [{ valueMinor: 5000, pieces: 2 }, { valueMinor: 200, pieces: 0 }, { valueMinor: 5, pieces: 3 }], totalMinor: 10_015,
        });
    });

    test.each([
        ['EMPTY', []], ['VALUE', [{ value: '-5', pieces: 1 }]], ['VALUE', [{ value: '0.005', pieces: 1 }]], ['NOT_A_EURO_VALUE', [{ value: '25', pieces: 1 }]],
        ['REPEATED', [{ value: '5', pieces: 1 }, { value: '5.00', pieces: 1 }]], ['PIECES', [{ value: '5', pieces: 1.5 }]], ['PIECES', [{ value: '5', pieces: -1 }]],
        ['TOO_LARGE', [{ value: '500', pieces: 1_000_000 }]],
    ])('refuses %s', (refusal, rows) => {
        expect(countDenominations(rows, 'EUR')).toMatchObject({ refusal });
    });

    test('a value no euro has is fine in another currency', () => {
        expect(countDenominations([{ value: '25', pieces: 4 }], 'USD')).toMatchObject({ totalMinor: 10_000 });
    });
});
