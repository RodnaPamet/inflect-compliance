/** What a finding says: where, how much, never who; and what is not judged at all. */
import { SAFT_MAX_BYTES, validateSaft } from '@/lib/erp/saft/validator';
import type { SaftExpected } from '@/lib/erp/saft/validator';
import { maskPersonal, quote } from '@/lib/erp/saft/validator/findings';
import { set, swapText } from '../../../fixtures/erp-saft/edit';
import { OWN } from '../../../fixtures/erp-saft/files';

const { month } = OWN;
const check = (xml: string, expected: Partial<SaftExpected> = {}) => validateSaft(Buffer.from(xml), { ...month.expected, ...expected });

describe('a finding', () => {
    it('names the element and its line', () => {
        const xml = set('TotalDebit', '700.01')(month.xml);
        const line = xml.slice(0, xml.indexOf('700.01')).split('\n').length;
        expect(check(xml).findings).toEqual([{
            code: 'SECTION_TOTAL', severity: 'ERROR', path: '/AuditFile/GeneralLedgerEntries/TotalDebit', line,
            detail: 'TotalDebit is 700.01; the lines of GeneralLedgerEntries add up to 700.00.',
        }]);
    });

    it('carries an index where the element can repeat', () => {
        const [first] = check(set('CurrencyAmount', '100.01')(month.xml)).findings;
        expect(first.path).toMatch(/^\/AuditFile\/GeneralLedgerEntries\/Journal\[1\]\/Transaction\[1\]\/TransactionLine\[1\]\//);
    });

    it('is told a bounded number of times, and says so', () => {
        const xml = swapText('>H87</nsSAFT:', '>H87</nsSAFT:')(month.xml);
        const lines = '<nsSAFT:UOMTableEntry><nsSAFT:UnitOfMeasure>H87</nsSAFT:UnitOfMeasure><nsSAFT:Description>x</nsSAFT:Description></nsSAFT:UOMTableEntry>'.repeat(1000);
        const verdict = check(xml.replace('</nsSAFT:UOMTable>', `${lines}</nsSAFT:UOMTable>`));
        expect(verdict.findings.map((one) => one.code)).toEqual(Array(25).fill('UNIT_TWICE'));
        expect(verdict).toMatchObject({ status: 'INVALID', truncated: true });
    });
});

describe('a person', () => {
    const PERSON = '0000000001';

    it.each([
        [PERSON, '00********'], [`13${PERSON}`, '13**********'], [`13BG${PERSON}`, '13…'],
        ['BG92TEST99991012345678', 'BG92…'], ['10999999970', '10999999970'], ['999999995', '999999995'],
    ])('%s is shown as %s', (value, shown) => {
        expect(maskPersonal(value)).toBe(shown);
    });

    it('is in no finding, whatever is wrong around the number', () => {
        const swapped = (to: string) => swapText('<nsSAFT:CustomerID>10999999970</', `<nsSAFT:CustomerID>${to}</`)(month.xml);
        const texts = [
            set('CustomerID', `13${PERSON}`)(month.xml), swapped(`13${PERSON}`), swapped(PERSON), swapped(`10${PERSON}`), swapped(`13 ${PERSON}`),
            set('AccountID', PERSON)(month.xml), set('TransactionDate', PERSON)(month.xml), set('InvoiceType', PERSON)(month.xml), set('RegistrationNumber', PERSON)(month.xml),
            set('AccountType', `ЕГН ${PERSON}`)(month.xml),
        ];
        for (const xml of texts) {
            const { findings } = check(xml);
            expect(findings.length).toBeGreaterThan(0);
            expect(JSON.stringify(findings)).not.toContain(PERSON);
        }
    });

    it('a long value is cut, and stays on one line', () => {
        expect(quote(`а\n${'б'.repeat(5000)}`)).toBe(`"а ${'б'.repeat(58)}…"`);
    });
});

describe('what is not judged', () => {
    const only = (code: string) => ({ status: 'UNRESOLVED', findings: [{ code, severity: 'ERROR' }], counts: {}, totals: {} });

    it.each<[SaftExpected['datasetKind'], string]>([
        ['MONTHLY', '2027-13'], ['MONTHLY', '2027'], ['MONTHLY', '2027-1'], ['ANNUAL', '2027-01'], ['ANNUAL', '27'],
        ['ON_DEMAND', '2027-01'], ['ON_DEMAND', '2027-02-30..2027-03-01'], ['ON_DEMAND', '2027-02-01..2027-01-01'],
    ])('%s for %s', (datasetKind, periodLabel) => {
        const verdict = check(month.xml, { datasetKind, periodLabel });
        expect(verdict).toMatchObject(only('PERIOD_NOT_UNDERSTOOD'));
        expect(verdict.findings).toHaveLength(1);
    });

    it('a file too large to be one', () => {
        expect(check('', {}).status).toBe('INVALID');
        expect(validateSaft(new Uint8Array(SAFT_MAX_BYTES + 1), month.expected)).toMatchObject(only('FILE_TOO_LARGE'));
    });

    it('an element that names its own type', () => {
        const xml = swapText('<nsSAFT:Header>', '<nsSAFT:Header xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:type="nsSAFT:Other">')(month.xml);
        expect(check(xml)).toMatchObject(only('FILE_NOT_UNDERSTOOD'));
    });

    it('the rules of a file the schema refuses: the verdict says they did not run', () => {
        const xml = set('TotalDebit', '1.00')(set('InvoiceDate', 'soon')(month.xml));
        expect(check(xml).findings.map((one) => [one.severity, one.code])).toEqual([['ERROR', 'SCHEMA_VALUE'], ['WARNING', 'RULES_NOT_RUN']]);
    });
});

it('a file gives the same answer twice', () => {
    const xml = set('NetTotal', '1.00')(month.xml);
    expect(check(xml)).toEqual(check(xml));
});
