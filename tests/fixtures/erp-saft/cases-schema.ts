/**
 * Files the schema or XML itself refuses, each one small edit from a valid one.
 *
 * `schema` is what `xmllint` says of the same file against the repaired schema
 * (compared by hand on 2026-12-22; it is not on the test machines). `STRICTER`
 * marks what the validator refuses on purpose although `xmllint` does not.
 */
import { after, all, before, drop, move, set, swapText, twice } from './edit';
import type { Edit } from './edit';
import type { OWN } from './files';

export type SchemaCase = {
    readonly name: string;
    readonly from: keyof typeof OWN;
    readonly edit: Edit;
    readonly bytes?: (xml: string) => Uint8Array;
    readonly schema: 'INVALID' | 'STRICTER';
    readonly codes: readonly string[];
};
const refused = (name: string, from: SchemaCase['from'], edit: Edit, ...codes: string[]): SchemaCase => ({ name, from, edit, schema: 'INVALID', codes });
const stricter = (name: string, from: SchemaCase['from'], edit: Edit, ...codes: string[]): SchemaCase => ({ name, from, edit, schema: 'STRICTER', codes });
const NS = 'xmlns:nsSAFT="mf:nra:dgti:dxxxx:declaration:v1"';
const BOMB = '<!DOCTYPE x [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;"><!ENTITY c "&b;&b;&b;&b;&b;&b;">]>';
const root = '<nsSAFT:AuditFile ';

export const SCHEMA_CASES: readonly SchemaCase[] = [
    refused('a section is missing', 'month', drop('GeneralLedgerEntries'), 'SCHEMA_ORDER'),
    refused('the last section is missing', 'month', drop('SourceDocumentsMonthly'), 'SCHEMA_MISSING_ELEMENT'),
    refused('two sections change places', 'month', move('GeneralLedgerEntries', 'MasterFilesMonthly'), 'SCHEMA_ORDER'),
    refused('two elements change places', 'month', move('PeriodYear', 'Period'), 'SCHEMA_ORDER'),
    refused('a mandatory element is missing', 'month', drop('TaxAccountingBasis'), 'SCHEMA_MISSING_ELEMENT'),
    refused('an element stands twice', 'month', twice('AuditFileVersion'), 'SCHEMA_ORDER'),
    refused('an element nobody knows', 'month', before('AuditFileCountry', '<Extra>1</Extra>'), 'SCHEMA_UNKNOWN_ELEMENT'),
    refused('both sides of one line', 'month', after('DebitAmount', '<CreditAmount><Amount>1.00</Amount><CurrencyCode>EUR</CurrencyCode><CurrencyAmount>1.00</CurrencyAmount></CreditAmount>'), 'SCHEMA_ORDER'),
    stricter('a section of the format as the root', 'month', (xml) => `<nsSAFT:TaxTable ${NS}>${xml.slice(xml.indexOf('<nsSAFT:TaxTable>') + 17, xml.indexOf('</nsSAFT:TaxTable>'))}</nsSAFT:TaxTable>`, 'SCHEMA_WRONG_ROOT'),
    refused('a closing tag of another name', 'month', swapText('</nsSAFT:MasterFilesMonthly>', '</nsSAFT:Header>'), 'XML_MALFORMED'),
    refused('a root the schema does not know', 'month', all(swapText('<nsSAFT:AuditFile xmlns', '<nsSAFT:Auditfile xmlns'), swapText('</nsSAFT:AuditFile>', '</nsSAFT:Auditfile>')), 'SCHEMA_WRONG_ROOT'),
    refused('another namespace', 'month', swapText('mf:nra:dgti:dxxxx:declaration:v1', 'mf:nra:dgti:dxxxx:declaration:v2'), 'SCHEMA_WRONG_NAMESPACE'),
    refused('no namespace', 'month', all(swapText(` ${NS}`, ''), swapText('nsSAFT:', '')), 'SCHEMA_WRONG_NAMESPACE'),
    refused('an attribute', 'month', swapText('<nsSAFT:Header>', '<nsSAFT:Header id="1">'), 'SCHEMA_ATTRIBUTE'),
    refused('loose text between elements', 'month', after('AuditFileVersion', 'и още'), 'SCHEMA_LOOSE_TEXT'),
    refused('a value outside a list', 'month', set('AccountType', 'Assets'), 'SCHEMA_LIST'),
    refused('a value outside a list, by one letter case', 'month', set('AccountType', 'active'), 'SCHEMA_LIST'),
    refused('a text too long', 'month', set('AccountDescription', 'я'.repeat(257)), 'SCHEMA_TOO_LONG'),
    refused('a date that does not exist', 'month', set('TransactionDate', '2027-02-29'), 'SCHEMA_VALUE'),
    refused('a date in Bulgarian order', 'month', set('InvoiceDate', '10.01.2027'), 'SCHEMA_VALUE'),
    refused('an amount with a comma', 'month', set('TotalDebit', '700,00'), 'SCHEMA_VALUE'),
    refused('an amount with an exponent', 'month', set('TotalDebit', '7e2'), 'SCHEMA_VALUE'),
    refused('an amount with three decimal places', 'month', set('TotalDebit', '700.001'), 'SCHEMA_DIGITS'),
    refused('an amount with too many digits', 'month', set('TotalDebit', `${'9'.repeat(17)}.99`), 'SCHEMA_DIGITS'),
    refused('an empty amount', 'month', set('TotalDebit', ''), 'SCHEMA_VALUE'),
    refused('a tax category above seven', 'year', set('CategoryTaxDepreciable', '8'), 'SCHEMA_RANGE'),
    refused('a count that is not whole', 'month', set('NumberOfEntries', '4.5'), 'SCHEMA_VALUE'),
    refused('a tax category in words, as НАП’s own sample has it', 'year', set('CategoryTaxDepreciable', 'ДМА'), 'SCHEMA_VALUE'),
    refused('an element inside a value', 'month', set('AccountID', '<AccountID>101</AccountID>'), 'SCHEMA_UNKNOWN_ELEMENT', 'SCHEMA_PATTERN'),

    refused('the file stops half way', 'month', (xml) => xml.slice(0, Math.floor(xml.length / 2)), 'XML_TRUNCATED'),
    refused('the file stops before its last tag', 'month', (xml) => xml.slice(0, xml.lastIndexOf('</')), 'XML_TRUNCATED'),
    refused('an empty file', 'month', () => '', 'XML_NO_ROOT'),
    refused('text after the root', 'month', (xml) => `${xml}край`, 'XML_TEXT_OUTSIDE_ROOT'),
    refused('two roots', 'month', (xml) => `${xml}<a/>`, 'XML_MALFORMED'),
    refused('a bare ampersand', 'month', set('AccountDescription', 'Стоки & услуги'), 'XML_ENTITY'),
    refused('a control character', 'month', set('AccountDescription', 'а\u0001б'), 'XML_CHARACTER'),
    refused('a control character by reference', 'month', set('AccountDescription', '&#1;'), 'XML_ENTITY'),
    refused('a prefix nobody declared', 'month', swapText('<nsSAFT:Header>', '<other:Header>'), 'XML_PREFIX'),
    { ...refused('not UTF-8', 'month', (xml) => xml, 'NOT_UTF8'), bytes: (xml) => Buffer.from(xml.replace('Основен', 'Iсновен'), 'utf8').map((one) => (one === 0x49 ? 0xce : one)) },
    { ...stricter('UTF-16', 'month', (xml) => xml, 'NOT_UTF8'), bytes: (xml) => Buffer.from(`\ufeff${xml}`, 'utf16le') },
    refused('it says it is Windows-1251', 'month', swapText('encoding="UTF-8"', 'encoding="windows-1251"'), 'XML_ENCODING'),
    refused('XML of another version', 'month', swapText('version="1.0"', 'version="2.0"'), 'XML_DECLARATION'),
    refused('the declaration after an empty line', 'month', (xml) => `\n${xml}`, 'XML_DECLARATION'),
    refused('an entity bomb', 'month', all(swapText(root, `${BOMB}${root}`), set('AccountDescription', '&c;'.repeat(20))), 'XML_DOCTYPE'),
    stricter('a document type that does nothing', 'month', swapText(root, `<!DOCTYPE x>${root}`), 'XML_DOCTYPE'),
    stricter('an entity of an outside file', 'month', all(swapText(root, `<!DOCTYPE x [<!ENTITY f SYSTEM "file:///etc/hostname">]>${root}`), set('AccountDescription', '&f;')), 'XML_DOCTYPE'),
    refused('elements nested without end', 'month', set('AccountDescription', `${'<A>'.repeat(300)}${'</A>'.repeat(300)}`), 'SCHEMA_UNKNOWN_ELEMENT', 'XML_TOO_DEEP'),
];
