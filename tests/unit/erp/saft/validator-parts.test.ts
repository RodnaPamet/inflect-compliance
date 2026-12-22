/** The small parts the verdicts stand on: the reader, the values, the numbers and the amounts. */
import { CN8_2026 } from '@/lib/erp/saft/validator/cn8-2026.generated';
import { ACCOUNT_CODES, COUNTRY_CODES, CURRENCY_CODES, TAX_CODES, UNIT_CODES } from '@/lib/erp/saft/validator/code-lists.generated';
import { amountOf, cents, money, quantity } from '@/lib/erp/saft/validator/amounts';
import { fileNameOf, periodOf } from '@/lib/erp/saft/validator/expected';
import { ibanFault, isEik, isPersonalNumber, partyIdFault } from '@/lib/erp/saft/validator/identity';
import { LineIndex, readXml, XML_MAX_DEPTH } from '@/lib/erp/saft/validator/xml';
import { valueFault } from '@/lib/erp/saft/validator/xsd-values';
import type { Builtin, Facets } from '@/lib/erp/saft/validator/xsd-model';

function read(source: string): { events: string[]; fault: string | null } {
    const events: string[] = [];
    let text = '';
    const flush = () => {
        if (text) events.push(`"${text}"`);
        text = '';
    };
    const fault = readXml(source, {
        open(name, attributes) {
            flush();
            events.push(`<${name.ns}|${name.local}${attributes.map((one) => ` ${one.local}=${one.value}`).join('')}>`);
            return true;
        },
        text(value) {
            text += value;
        },
        close() {
            flush();
            events.push('</>');
        },
    });
    return { events, fault: fault?.code ?? null };
}

describe('the XML reader', () => {
    it('reads names, namespaces, entities, CDATA, comments and line ends', () => {
        expect(read('<?xml version="1.0"?><!-- a --><a xmlns="u" xmlns:p="v" x="1&amp;2"><p:b>&lt;&#1071;&#x44F;&gt;</p:b><!-- b --><![CDATA[<&>]]>\r\n</a>')).toEqual({
            events: ['<u|a x=1&2>', '<v|b>', '"<Яя>"', '</>', '"<&>\n"', '</>'],
            fault: null,
        });
    });

    it.each([
        ['<!DOCTYPE a><a/>', 'XML_DOCTYPE'], ['<a>&nbsp;</a>', 'XML_ENTITY'], ['<a>&#xD800;</a>', 'XML_ENTITY'], ['<a>&#0;</a>', 'XML_ENTITY'],
        ['<a b="1" b="2"/>', 'XML_MALFORMED'], ['<a b=1/>', 'XML_MALFORMED'], ['<a b="<"/>', 'XML_MALFORMED'], ['<a>]]></a>', 'XML_MALFORMED'],
        ['<a><b></a></b>', 'XML_MALFORMED'], ['<a><!-- -- --></a>', 'XML_MALFORMED'], ['<a', 'XML_TRUNCATED'], ['<a><![CDATA[x</a>', 'XML_TRUNCATED'],
    ])('refuses %s', (source, code) => {
        expect(read(source).fault).toBe(code);
    });

    it('goes a bounded depth', () => {
        const nested = (depth: number) => `${'<a>'.repeat(depth)}${'</a>'.repeat(depth)}`;
        expect(read(nested(XML_MAX_DEPTH)).fault).toBeNull();
        expect(read(nested(XML_MAX_DEPTH + 1)).fault).toBe('XML_TOO_DEEP');
    });

    it('decodes a reference in the shortest text', () => {
        for (const text of ['', 'x', 'А и ', 'x'.repeat(14)]) expect(read(`<a>${text}&amp;</a>`)).toEqual({ events: ['<|a>', `"${text}&"`, '</>'], fault: null });
    });

    it('decodes a reference wherever a long text is cut', () => {
        for (let shift = 0; shift < 12; shift += 1) {
            const { events, fault } = read(`<a>${'x'.repeat(65_536 - shift)}&amp;${'&#1071;'.repeat(20_000)}</a>`);
            expect(fault).toBeNull();
            expect(events[1] === `"${'x'.repeat(65_536 - shift)}&${'Я'.repeat(20_000)}"`).toBe(true);
        }
    });

    it('counts lines', () => {
        const lines = new LineIndex('a\nbc\n\nd');
        expect([0, 1, 2, 4, 5, 6].map((at) => lines.lineOf(at))).toEqual([1, 1, 2, 2, 3, 4]);
    });
});

describe('a value of a type', () => {
    const NONE: Facets = { enumeration: null, pattern: null, length: null, maxLength: null, totalDigits: null, fractionDigits: null, minInclusive: null, maxInclusive: null };
    const fault = (text: string, builtin: Builtin, facets: Partial<Facets> = {}) => valueFault(text, { kind: 'simple', builtin, facets: [{ ...NONE, ...facets }] })?.code ?? null;

    it.each<[string, Builtin, Partial<Facets>, string | null]>([
        ['2028-02-29', 'date', {}, null], ['2027-02-29', 'date', {}, 'SCHEMA_VALUE'], ['2100-02-29', 'date', {}, 'SCHEMA_VALUE'], ['2027-1-1', 'date', {}, 'SCHEMA_VALUE'],
        [' 2027-01-01\n', 'date', {}, null], ['2027-01-01T00:00:00', 'date', {}, 'SCHEMA_VALUE'], ['2027-01-01Z', 'date', {}, null],
        ['23:59:59', 'time', {}, null], ['24:00:01', 'time', {}, 'SCHEMA_VALUE'],
        ['1.', 'decimal', {}, null], ['.5', 'decimal', {}, null], ['.', 'decimal', {}, 'SCHEMA_VALUE'], ['1e3', 'decimal', {}, 'SCHEMA_VALUE'], ['NaN', 'decimal', {}, 'SCHEMA_VALUE'],
        ['1.10', 'decimal', { fractionDigits: 1 }, null], ['1.11', 'decimal', { fractionDigits: 1 }, 'SCHEMA_DIGITS'], ['0012.30', 'decimal', { totalDigits: 3 }, null], ['12.345', 'decimal', { totalDigits: 4 }, 'SCHEMA_DIGITS'],
        ['7', 'integer', { minInclusive: '0', maxInclusive: '7' }, null], ['8', 'integer', { minInclusive: '0', maxInclusive: '7' }, 'SCHEMA_RANGE'], ['-1', 'integer', { minInclusive: '0' }, 'SCHEMA_RANGE'],
        ['9'.repeat(5000), 'integer', { maxInclusive: '7' }, 'SCHEMA_RANGE'], [`-${'9'.repeat(5000)}`, 'integer', { maxInclusive: '7' }, null],
        ['-1', 'nonNegativeInteger', {}, 'SCHEMA_VALUE'], ['-0', 'nonNegativeInteger', {}, null],
        ['abc', 'string', { length: 3 }, null], ['ab', 'string', { length: 3 }, 'SCHEMA_LENGTH'], [' ab', 'string', { maxLength: 2 }, 'SCHEMA_TOO_LONG'], ['😀😀', 'string', { maxLength: 2 }, null],
        ['A', 'string', { enumeration: new Set(['A']) }, null], ['A ', 'string', { enumeration: new Set(['A']) }, 'SCHEMA_LIST'],
        ['12', 'string', { pattern: /^[0-9]{3}$/ }, 'SCHEMA_PATTERN'],
    ])('%.20s as %s', (text, builtin, facets, code) => {
        expect(fault(text, builtin, facets)).toBe(code);
    });
});

describe('the numbers of a party', () => {
    it.each([
        ['10999999995', null], ['10BG999999995', 'PARTY_ID_FORM'], ['1099999999', 'PARTY_ID_FORM'], ['100000000000', 'DOUBT_PARTY_ID_PERSON'],
        ['11DE123456789', null], ['11BG999999995', 'PARTY_ID_FORM'], ['11US1', 'PARTY_ID_FORM'], ['11XI123456789', null],
        ['12US1', null], ['12US', 'PARTY_ID_FORM'], ['12XI1', null], ['12QQ1', 'PARTY_ID_FORM'],
        ['130000000000', null], ['13123', 'PARTY_ID_FORM'], ['14RS77', null], ['14BG77', 'PARTY_ID_FORM'],
        ['15K-1', null], ['15', 'PARTY_ID_FORM'], ['163071', null], ['16999', 'PARTY_ID_FORM'], ['17999999995', 'PARTY_ID_FORM'], ['', 'PARTY_ID_FORM'],
    ])('%s: %s', (id, code) => {
        expect(partyIdFault(id)?.code ?? null).toBe(code);
    });

    it('checks digits as the public arithmetic does', () => {
        expect(['999999995', '999999988', '999999970', '999999996', '99999999'].map(isEik)).toEqual([true, true, true, false, false]);
        expect(['0000000000', '0000000001', '000000000'].map(isPersonalNumber)).toEqual([true, false, false]);
        expect(['BG92TEST99991012345678', 'BG93TEST99991012345678', 'BG92TEST999910123456', 'ZZ00'].map((one) => ibanFault(one)?.code ?? null)).toEqual([null, 'DOUBT_IBAN_CHECK_DIGITS', 'CODE_IBAN', 'CODE_IBAN']);
    });
});

describe('amounts, periods and names', () => {
    it('are exact', () => {
        expect(money(cents('-0.05'))).toBe('-0.05');
        expect(cents('90071992547409.93').toString()).toBe('9007199254740993');
        expect(cents('1.5')).toBe(cents('+01.50'));
        expect(amountOf(quantity('2.500000'))).toBe('2.5');
        expect(amountOf(quantity('-10'))).toBe('-10');
    });

    it('a period has its days and one name', () => {
        const name = (datasetKind: 'MONTHLY' | 'ANNUAL' | 'ON_DEMAND', periodLabel: string) => {
            const period = periodOf({ datasetKind, periodLabel, taxpayerId: '', fileName: '' });
            return period && [period.to, fileNameOf(datasetKind, period, '999999995')];
        };
        expect(name('MONTHLY', '2028-02')).toEqual(['2028-02-29', '999999995_02_2028.xml']);
        expect(name('ANNUAL', '2026')).toEqual(['2026-12-31', '999999995_2026.xml']);
        expect(name('ON_DEMAND', '2027-01-01..2027-01-31')).toEqual(['2027-01-31', '999999995_01_01_2027_31_01_2027.xml']);
    });
});

it('the code lists hold what they are read for', () => {
    const list = (text: string) => text.split(' ');
    const lists = { accounts: list(ACCOUNT_CODES), units: list(UNIT_CODES), countries: list(COUNTRY_CODES), currencies: list(CURRENCY_CODES) };
    for (const codes of Object.values(lists)) expect(new Set(codes).size).toBe(codes.length);
    expect(lists.accounts).toEqual(expect.arrayContaining(['101', '4531', '999', '2011']));
    expect(lists.units).toEqual(expect.arrayContaining(['H87', 'KGM']));
    expect(lists.countries).toEqual(expect.arrayContaining(['BG', 'XI']));
    expect(lists.currencies).toContain('EUR');
    expect(list(TAX_CODES['100'])).toEqual(expect.arrayContaining(['100211', '100331']));
    expect(CN8_2026.length).toBeGreaterThan(1000);
});
