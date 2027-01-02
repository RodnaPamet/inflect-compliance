/** What a line comes to, which ground fits which buyer, and a foreign bill in euro: the pure rules behind an invoice and a protocol. */
import {
    ERP_VAT_GROUNDS, euroPerUnit, eurRateMicro, groundBuyerProblem, ibanRequired, inEuroMinor, isDetailed, issueDaysAllowed, lineDetailProblem, lineNetMinor, needsEurRate, priceSale, quantityMicro,
    saleInEuro, storedBillLines, unitPriceMicro, type SaleLine,
} from '@/lib/erp/pricing';
import { convertMinor } from '@/lib/erp/ledger';
import { ERP_GROUND_TEXT, groundTextOn, REVERSE_CHARGE_ABROAD_FROM } from '@/lib/erp/ground-text';
import { protocolDayAllowed, protocolGroundsFor } from '@/lib/erp/protocols';

const line = (over: Partial<SaleLine> = {}): SaleLine => ({ label: 'Услуга', netMinor: 15000, vatRateBp: 2000, quantity: '10', unit: 'час', unitPrice: '15.00', ...over });

describe('a line\'s net amount', () => {
    it.each([
        ['10', '15.00', 0, 15000],
        ['1.5', '99.99', 0, 14999], // 149.985 rounds away from zero
        ['3', '33.333333', 0, 10000],
        ['2', '50', 1000, 9000],
        ['1', '-20', 0, -2000],
        ['1', '-0.005', 0, -1],
        ['0.000001', '1', 0, 0],
        ['1', '10', 10000, 0],
    ])('%s x %s less %s basis points is %s', (quantity, unitPrice, discountBp, net) => {
        expect(lineNetMinor(quantity, unitPrice, discountBp)).toBe(net);
    });

    it('refuses what is not a figure, and what is past a line\'s limit', () => {
        expect([quantityMicro('0'), quantityMicro('-1'), quantityMicro('1,5'), quantityMicro('01'), quantityMicro('1.1234567')]).toEqual([null, null, null, null, null]);
        expect([unitPriceMicro('1e3'), unitPriceMicro(''), unitPriceMicro('--1')]).toEqual([null, null, null]);
        expect([lineNetMinor('999999999', '999999999'), lineNetMinor('1', '1', 10001), lineNetMinor('1', '1', 0.5)]).toEqual([null, null, null]);
    });

    it('is checked against what the line states', () => {
        expect(lineDetailProblem(line())).toBeNull();
        expect(lineDetailProblem(line({ netMinor: 14999 }))).toBe('NET_DIFFERS');
        expect(lineDetailProblem(line({ quantity: '0' }))).toBe('QUANTITY');
        expect(lineDetailProblem(line({ unit: '  ' }))).toBe('UNIT');
        expect(lineDetailProblem(line({ unitPrice: 'x' }))).toBe('UNIT_PRICE');
        expect(lineDetailProblem(line({ discountBp: 12000 }))).toBe('DISCOUNT');
        expect(lineDetailProblem(line({ vatRateBp: 0 }))).toBe('GROUND_MISSING');
        expect(lineDetailProblem(line({ ground: 'EXEMPT_45' }))).toBe('GROUND_NOT_EXPECTED');
        expect([isDetailed([line()]), isDetailed([line(), { label: 'x', netMinor: 1, vatRateBp: 0 }]), isDetailed([])]).toEqual([true, false, false]);
    });

    it('totals are the sums of the rounded lines', () => {
        expect(priceSale([line({ netMinor: 1 }), line({ netMinor: 2 }), line({ netMinor: 1000, vatRateBp: 900 })])).toMatchObject({ netMinor: 1003, vatMinor: 90, grossMinor: 1093 });
    });
});

describe('the ground for charging no VAT', () => {
    const eu = [line({ vatRateBp: 0, ground: 'SERVICE_TO_EU' })];
    const outside = [line({ vatRateBp: 0, ground: 'SERVICE_OUTSIDE_EU' })];
    const buyer = (countryCode: string, over = {}) => ({ countryCode, isBusiness: true, euVatNumber: true, ...over });

    it.each([
        ['a business in the EU with its VAT number', eu, buyer('DE'), null],
        ['a business in the EU without one', eu, buyer('DE', { euVatNumber: false }), 'EU_VAT_NUMBER_MISSING'],
        ['a person in the EU', eu, buyer('DE', { isBusiness: false }), 'BUYER_NOT_A_BUSINESS'],
        ['the EU ground for a business outside it', eu, buyer('US'), 'GROUND_FOR_ANOTHER_COUNTRY'],
        ['the EU ground at home', eu, buyer('BG'), 'GROUND_FOR_ANOTHER_COUNTRY'],
        ['a business outside the EU', outside, buyer('US', { euVatNumber: false }), null],
        ['Northern Ireland, whose services are the United Kingdom\'s', outside, buyer('GB', { euVatNumber: false }), null],
        ['a line with Bulgarian VAT to a business abroad', [line()], buyer('DE'), 'GOODS_ABROAD'],
        ['a line with Bulgarian VAT to a person abroad', [line()], buyer('DE', { isBusiness: false }), 'BUYER_NOT_A_BUSINESS'],
        ['a mix of the two', [...eu, line()], buyer('DE'), 'GOODS_ABROAD'],
        ['an exempt supply at home', [line({ vatRateBp: 0, ground: 'EXEMPT_45' })], buyer('BG'), null],
        ['a seller without a registration, to anybody', [line({ vatRateBp: 0, ground: 'NOT_REGISTERED' })], buyer('US', { isBusiness: false }), null],
    ] as const)('%s', (_name, lines, who, problem) => {
        expect(groundBuyerProblem(lines, who)).toBe(problem);
    });

    it('every ground has its words in both languages, and the reverse charge the exact ones the Act asks for', () => {
        for (const g of ERP_VAT_GROUNDS) expect(ERP_GROUND_TEXT[g].bg && ERP_GROUND_TEXT[g].en).toBeTruthy();
        for (const g of ['SERVICE_TO_EU', 'SERVICE_OUTSIDE_EU'] as const) {
            expect(ERP_GROUND_TEXT[g].bg).toMatch(/^обратно начисляване, чл\. 21, ал\. 2 от ЗДДС/);
        }
    });

    it('a document issued before the words changed keeps the ones it was issued with', () => {
        expect(groundTextOn('SERVICE_OUTSIDE_EU', '2027-01-05').bg).toBe('място на изпълнение извън територията на страната, чл. 21, ал. 2 от ЗДДС');
        expect(groundTextOn('SERVICE_OUTSIDE_EU', REVERSE_CHARGE_ABROAD_FROM)).toBe(ERP_GROUND_TEXT.SERVICE_OUTSIDE_EU);
        expect(groundTextOn('SERVICE_TO_EU', '2027-01-05')).toBe(ERP_GROUND_TEXT.SERVICE_TO_EU);
    });
});

describe('days', () => {
    it('an invoice has five days until July 2028 and ten from then; a note keeps five', () => {
        expect([issueDaysAllowed('2028-06-30'), issueDaysAllowed('2028-07-01'), issueDaysAllowed('2028-07-01', 'CREDIT_NOTE')]).toEqual([5, 10, 5]);
    });

    it('a protocol has fifteen', () => {
        expect(['2027-01-31', '2027-02-15', '2027-02-16', '2027-01-30'].map((d) => protocolDayAllowed('2027-01-31', d))).toEqual([true, true, false, false]);
        expect([protocolGroundsFor('BG'), protocolGroundsFor('IE'), protocolGroundsFor('US')]).toEqual([[], ['SERVICE_FROM_EU', 'GOODS_FROM_EU'], ['SERVICE_FROM_OUTSIDE_EU']]);
    });
});

describe('a foreign amount in euro', () => {
    it('is divided by the published rate and rounded once', () => {
        expect(inEuroMinor(10834, '1.0834')).toBe(10000);
        expect(inEuroMinor(-10834, '1.0834')).toBe(-10000);
        expect(inEuroMinor(2000, '1.0834')).toBe(1846); // 18.4604
        expect([eurRateMicro('0'), eurRateMicro('1,08'), eurRateMicro('-1')]).toEqual([null, null, null]);
    });

    it('comes to the same cents in the ledger at the rate the journal takes', () => {
        for (const [minor, rate] of [[10834, '1.0834'], [2000, '1.0834'], [123456, '0.86123'], [500000, '4.2571'], [999, '163.05']] as const) {
            expect(convertMinor(minor, euroPerUnit(rate))).toBe(inEuroMinor(minor, rate));
        }
        expect(euroPerUnit('2')).toBe('0.5');
        expect(euroPerUnit('1')).toBe('1');
    });
});

describe("a bill's stored lines", () => {
    it('are read with their figures, and are none before the bill has any', () => {
        expect(storedBillLines([{ vatRateBp: 2000, netMinor: 15000, label: 'Наем' }])).toEqual([{ vatRateBp: 2000, netMinor: 15000 }]);
        expect([storedBillLines(null), storedBillLines(undefined), storedBillLines([])]).toEqual([[], [], []]);
    });

    it.each([[{}], [[null]], [[{ vatRateBp: 2000 }]], [[{ vatRateBp: 2000, netMinor: '15000' }]], [[{ vatRateBp: 2000, netMinor: 1.5 }]]])('refuse %j, never read as nothing', (stored) => {
        expect(() => storedBillLines(stored)).toThrow('bill');
    });
});

describe('a sale in another currency', () => {
    it('is converted line by line, its VAT taken from the converted lines', () => {
        // 100.00 and 0.05 dollars at 1.1 a euro: 90.91 and 0.05 (rounded half up), the VAT of each from its own euro net.
        const euro = saleInEuro([{ netMinor: 10000, vatRateBp: 2000 }, { netMinor: 5, vatRateBp: 2000 }, { netMinor: 1000, vatRateBp: 0 }], '1.1');
        expect(euro).toMatchObject({ netMinor: 9091 + 5 + 909, vatMinor: 1818 + 1 });
        expect(euro.byRate.map((r) => [r.vatRateBp, r.netMinor]).sort()).toEqual([[0, 909], [2000, 9096]]);
    });
    it('states a rate, except in euro and in lev', () => {
        expect(['EUR', 'BGN', 'USD', 'GBP'].map(needsEurRate)).toEqual([false, false, true, true]);
    });
});

describe('the account on an invoice', () => {
    it('must be named from 1 July 2028', () => {
        expect(ibanRequired('2028-06-30')).toBe(false);
        expect(ibanRequired('2028-07-01')).toBe(true);
    });
});
