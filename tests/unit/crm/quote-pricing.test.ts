/**
 * CRM quote pricing (Inflect Business P06.1): the per-line half-up rule on
 * integer arithmetic, both price bases, and every refusal.
 */
import {
    QUOTE_ROUNDING_RULE,
    QUOTE_LINES_MAX,
    formatBpAsPercent,
    parsePercentToBp,
    parseQuoteDecimal,
    priceQuote,
    type QuoteLineInput,
} from '@/lib/crm/quote-pricing';

const line = (quantity: string, unitPrice: string, discountBp = 0, taxRateBp = 2000): QuoteLineInput => ({
    quantity,
    unitPrice,
    discountBp,
    taxRateBp,
});

function priced(lines: QuoteLineInput[], basis: 'NET' | 'GROSS' = 'NET', currency = 'EUR') {
    const result = priceQuote(lines, currency, basis);
    if (!result.ok) throw new Error(`refused: ${result.reason}`);
    return result.quote;
}

describe('the release gate', () => {
    it('two units at €2,000 net and a 20% tax are €4,800 gross', () => {
        const q = priced([line('2', '2000')]);
        expect(q).toMatchObject({ netMinor: 400_000, taxMinor: 80_000, grossMinor: 480_000 });
        expect(q.roundingRule).toBe(QUOTE_ROUNDING_RULE);
        expect(q.taxBreakdown).toEqual([{ taxRateBp: 2000, netMinor: 400_000, taxMinor: 80_000, grossMinor: 480_000 }]);
    });

    it('the same offer stated tax-inclusive gives the same three totals', () => {
        expect(priced([line('2', '2400')], 'GROSS')).toMatchObject({
            netMinor: 400_000,
            taxMinor: 80_000,
            grossMinor: 480_000,
        });
    });
});

describe('rounding', () => {
    it('a fractional quantity is rounded once, half up, on the line', () => {
        // 2.5 × 19.99 = 49.975 → 49.98; 20% of 49.98 = 9.996 → 10.00.
        const q = priced([line('2.5', '19.99')]);
        expect(q.lines[0]).toMatchObject({ netMinor: 4998, taxMinor: 1000, grossMinor: 5998 });
    });

    it('the half goes up and anything below it goes down', () => {
        expect(priced([line('1', '0.005', 0, 0)]).netMinor).toBe(1);
        expect(priced([line('1', '0.004999', 0, 0)]).netMinor).toBe(0);
    });

    it('a value no binary float can hold exactly is still exact', () => {
        // 1.005 × 100 is 100.49999999999999 as a double; the rule gives 1.01.
        expect(priced([line('1', '1.005', 0, 0)]).netMinor).toBe(101);
    });

    it('rounds each line, so the lines always add up to the total', () => {
        const q = priced([line('0.333', '1', 0, 0), line('0.333', '1', 0, 0), line('0.333', '1', 0, 0)]);
        expect(q.lines.map((l) => l.netMinor)).toEqual([33, 33, 33]);
        expect(q.netMinor).toBe(99);
    });

    it('tax-inclusive: net is the gross over one plus the rate, and tax the rest', () => {
        // 10.00 incl. 20%: 10 / 1.2 = 8.333… → 8.33; tax 1.67.
        expect(priced([line('1', '10', 0, 2000)], 'GROSS').lines[0]).toMatchObject({
            grossMinor: 1000,
            netMinor: 833,
            taxMinor: 167,
        });
    });

    it('a discount applies before the rounding', () => {
        // 3 × 33.33 = 99.99, less 12.5% = 87.49125 → 87.49.
        expect(priced([line('3', '33.33', 1250, 0)]).netMinor).toBe(8749);
    });

    it('follows the currency’s minor unit', () => {
        // JPY has no minor unit: 3 × 333.5 = 1000.5 → 1001.
        expect(priced([line('3', '333.5', 0, 0)], 'NET', 'JPY').netMinor).toBe(1001);
        // KWD has three decimals: 1 × 1.0005 → 1.001.
        expect(priced([line('1', '1.0005', 0, 0)], 'NET', 'KWD').netMinor).toBe(1001);
    });
});

describe('totals and the breakdown', () => {
    it('groups the lines by rate, lowest first, and reports the largest discount', () => {
        const q = priced([line('1', '100', 500, 2000), line('1', '50', 0, 900), line('2', '10', 1000, 2000)]);
        expect(q.taxBreakdown.map((b) => b.taxRateBp)).toEqual([900, 2000]);
        expect(q.taxBreakdown[1]).toEqual({ taxRateBp: 2000, netMinor: 9500 + 1800, taxMinor: 1900 + 360, grossMinor: 11400 + 2160 });
        expect(q.netMinor).toBe(9500 + 5000 + 1800);
        expect(q.grossMinor).toBe(q.netMinor + q.taxMinor);
        expect(q.maxDiscountBp).toBe(1000);
    });

    it('keeps each quantity and price as given, without leading zeros', () => {
        expect(priced([line('002.500', '0019.90')]).lines[0]).toMatchObject({ quantity: '2.500', unitPrice: '19.90' });
    });
});

describe('the effective discount', () => {
    const fromList = (unitPrice: string, discountBp: number, listUnitPrice: string | null): QuoteLineInput => ({
        quantity: '1',
        unitPrice,
        discountBp,
        taxRateBp: 0,
        listUnitPrice,
    });

    it('a lowered unit price counts exactly as a discount would', () => {
        const lowered = priced([fromList('90', 0, '100')]);
        const discounted = priced([fromList('100', 1000, '100')]);
        expect(lowered.maxDiscountBp).toBe(1000);
        expect(discounted.maxDiscountBp).toBe(1000);
        expect(lowered.netMinor).toBe(discounted.netMinor);
    });

    it('adds a lowered price and a stated discount together', () => {
        // 90 less 10% = 81 against 100: 19%.
        expect(priced([fromList('90', 1000, '100')]).lines[0].effectiveDiscountBp).toBe(1900);
    });

    it('rounds up, so a fraction over a limit is over it', () => {
        // 100 against 300: 66.666…% → 6667.
        expect(priced([fromList('100', 0, '300')]).lines[0].effectiveDiscountBp).toBe(6667);
    });

    it('a price above the list is no discount, and a line of its own keeps its stated discount', () => {
        const q = priced([fromList('120', 0, '100'), fromList('50', 500, null)]);
        expect(q.lines.map((l) => l.effectiveDiscountBp)).toEqual([0, 500]);
        expect(q.lines.map((l) => l.listUnitPrice)).toEqual(['100', null]);
        expect(q.customLineCount).toBe(1);
    });

    it('a zero list price leaves the stated discount', () => {
        expect(priced([fromList('0', 300, '0')]).maxDiscountBp).toBe(300);
    });

    it('refuses a list price that is not a decimal', () => {
        expect(priceQuote([fromList('1', 0, 'abc')], 'EUR', 'NET')).toEqual({ ok: false, reason: 'LIST_PRICE_FORMAT', line: 1 });
    });
});

describe('refusals', () => {
    it.each([
        [[], 'NO_LINES'],
        [Array.from({ length: QUOTE_LINES_MAX + 1 }, () => line('1', '1')), 'TOO_MANY_LINES'],
        [[line('0', '1')], 'QUANTITY_ZERO'],
        [[line('0.000', '1')], 'QUANTITY_ZERO'],
        [[line('-1', '1')], 'QUANTITY_FORMAT'],
        [[line('1e3', '1')], 'QUANTITY_FORMAT'],
        [[line('1,5', '1')], 'QUANTITY_FORMAT'],
        [[line('1.1234567', '1')], 'QUANTITY_FORMAT'],
        [[line('1', '')], 'PRICE_FORMAT'],
        [[line('1', '1 000')], 'PRICE_FORMAT'],
        [[line('1', '1', 10_001)], 'DISCOUNT_RANGE'],
        [[line('1', '1', 12.5)], 'DISCOUNT_RANGE'],
        [[line('1', '1', 0, -1)], 'TAX_RATE_RANGE'],
        [[line('1', '20000001', 0, 0)], 'LINE_TOO_LARGE'],
    ] as Array<[QuoteLineInput[], string]>)('refuses %#: %s', (lines, reason) => {
        const result = priceQuote(lines, 'EUR', 'NET');
        expect(result.ok).toBe(false);
        expect(!result.ok && result.reason).toBe(reason);
    });

    it('names the line it refused', () => {
        const result = priceQuote([line('1', '1'), line('1', 'x')], 'EUR', 'NET');
        expect(result).toEqual({ ok: false, reason: 'PRICE_FORMAT', line: 2 });
    });

    it('refuses a total no amount column holds, though every line fits', () => {
        const result = priceQuote([line('1', '15000000', 0, 0), line('1', '15000000', 0, 0)], 'EUR', 'NET');
        expect(result).toEqual({ ok: false, reason: 'TOTAL_TOO_LARGE' });
    });
});

describe('percentages', () => {
    it.each([
        ['20', 2000],
        ['12.5', 1250],
        ['7.25', 725],
        ['0', 0],
        ['100', 10_000],
        ['100.01', null],
        ['1.234', null],
        ['-5', null],
        ['', null],
    ] as Array<[string, number | null]>)('parses %s', (text, bp) => {
        expect(parsePercentToBp(text)).toBe(bp);
    });

    it.each([
        [2000, '20'],
        [1250, '12.5'],
        [725, '7.25'],
        [5, '0.05'],
    ])('formats %i', (bp, text) => {
        expect(formatBpAsPercent(bp)).toBe(text);
    });

    it('a decimal keeps its scale', () => {
        expect(parseQuoteDecimal('19.90')).toEqual({ units: BigInt(1990), scale: 2, text: '19.90' });
    });
});
