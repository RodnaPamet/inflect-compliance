/**
 * The European Central Bank's file and the rate proposed from it (Inflect
 * Business P30.2).
 */
import { isEcbWorkingDay, lastPublishedDay, parseEcbRates, proposeRate, westernEaster, type PublishedRate } from '@/lib/erp/checks/ecb-rates';

const file = (body: string) => `<?xml version="1.0" encoding="UTF-8"?><gesmes:Envelope xmlns:gesmes="x" xmlns="y"><gesmes:subject>Reference rates</gesmes:subject><Cube>${body}</Cube></gesmes:Envelope>`;
const day = (time: string, rates: string) => `<Cube time="${time}">${rates}</Cube>`;

describe('the file', () => {
    it('is read as published, in either quoting', () => {
        expect(parseEcbRates(file(day('2026-12-31', '<Cube currency="USD" rate="1.0389"/><Cube currency=\'GBP\' rate=\'0.82918\'/>')))).toEqual([
            { currency: 'USD', day: '2026-12-31', unitsPerEuro: '1.0389' }, { currency: 'GBP', day: '2026-12-31', unitsPerEuro: '0.82918' },
        ]);
    });
    it.each([
        ['another document', '<html></html>'],
        ['no rate at all', file('')],
        ['a rate before any day', file('<Cube currency="USD" rate="1.03"/>')],
        ['a day that does not exist', file(day('2026-13-01', '<Cube currency="USD" rate="1.03"/>'))],
        ['a zero rate', file(day('2026-12-31', '<Cube currency="USD" rate="0.0"/>'))],
        ['a negative rate', file(day('2026-12-31', '<Cube currency="USD" rate="-1"/>'))],
        ['a rate with a comma', file(day('2026-12-31', '<Cube currency="USD" rate="1,03"/>'))],
        ['a rate without its currency', file(day('2026-12-31', '<Cube rate="1.03"/>'))],
        ['the same rate twice', file(day('2026-12-31', '<Cube currency="USD" rate="1.03"/><Cube currency="USD" rate="1.04"/>'))],
        ['an entity', `<!DOCTYPE x [<!ENTITY a "b">]>${file(day('2026-12-31', '<Cube currency="USD" rate="1.03"/>'))}`],
    ])('is refused whole: %s', (_name, xml) => {
        expect(parseEcbRates(xml)).toBeNull();
    });
});

it('knows the days the bank publishes on, which are not Bulgaria\'s', () => {
    expect([2026, 2027, 2028].map(westernEaster)).toEqual(['2026-04-05', '2027-03-28', '2028-04-16']);
    expect(['2027-01-01', '2027-03-26', '2027-03-29', '2027-05-01', '2026-12-25', '2027-01-02'].map(isEcbWorkingDay)).toEqual([false, false, false, false, false, false]);
    // Bulgarian holidays, and working days in Frankfurt.
    expect(['2027-03-03', '2027-05-06', '2027-09-06', '2026-12-24'].map(isEcbWorkingDay)).toEqual([true, true, true, true]);
});

it('counts a day as published from 17:00 in Frankfurt', () => {
    expect(lastPublishedDay('2027-01-04', new Date('2027-01-04T15:30:00Z'))).toBe('2026-12-31');
    expect(lastPublishedDay('2027-01-04', new Date('2027-01-04T16:30:00Z'))).toBe('2027-01-04');
});

describe('a proposal', () => {
    const rates: PublishedRate[] = [['2026-12-30', '1.0410'], ['2026-12-31', '1.0389'], ['2027-01-05', '1.0355']].map(([d, r]) => ({ currency: 'USD', day: d, unitsPerEuro: r }));
    const now = new Date('2027-01-06T20:00:00Z');
    const of = (on: string, readAt: Date | null = now, at = now) => proposeRate(rates, 'USD', on, readAt, at);

    it('is the day\'s own rate', () => expect(of('2026-12-31')).toMatchObject({ unitsPerEuro: '1.0389', rateDay: '2026-12-31', standing: 'OF_THE_DAY' }));
    it('is the last one before a holiday or a weekend, with its own day', () => {
        expect(of('2027-01-01')).toMatchObject({ unitsPerEuro: '1.0389', rateDay: '2026-12-31', day: '2027-01-01', standing: 'LAST_BEFORE' });
        expect(of('2027-01-03')).toMatchObject({ rateDay: '2026-12-31', standing: 'LAST_BEFORE' });
    });
    it('says when the bank left a working day out', () => expect(of('2027-01-04')).toMatchObject({ rateDay: '2026-12-31', standing: 'DAY_MISSING' }));
    it('is not trusted when the file was read before the day\'s rate could be in it', () => {
        expect(of('2027-01-04', new Date('2027-01-02T10:00:00Z'))).toMatchObject({ rateDay: '2026-12-31', standing: 'READ_AGAIN' });
    });
    it('before the bank publishes today, is yesterday\'s and nothing is missing', () => {
        const morning = new Date('2027-01-06T08:00:00Z');
        expect(of('2027-01-06', morning, morning)).toMatchObject({ rateDay: '2027-01-05', standing: 'LAST_BEFORE' });
    });
    it('is none without a reading, for a day to come, for another currency, or from an old file', () => {
        expect(of('2026-12-31', null)).toBeNull();
        expect(of('2027-01-07')).toBeNull();
        expect(proposeRate(rates, 'RUB', '2026-12-31', now, now)).toBeNull();
        expect(proposeRate(rates, 'USD', '2027-01-20', now, new Date('2027-01-21T20:00:00Z'))).toBeNull();
        expect(of('2026-12-01')).toBeNull();
    });
});
