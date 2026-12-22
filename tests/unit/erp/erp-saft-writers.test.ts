/**
 * The records of a SAF-T file as they are written (Inflect Business P19):
 * every kind of file against the published schema and the local rules, НАП's
 * own records for "none", and the signs a credit note takes.
 */
import { SAFT_RULES } from '@/lib/erp/saft/rules';
import { invoiceSides } from '@/lib/erp/saft/write-monthly';
import { validateSaft } from '@/lib/erp/saft/validator';
import { annualFile, bytesOf, CREDIT_NOTE, emptyMonthFile, FILER, monthlyFile, onDemandFile, SALE } from '../../helpers/erp-saft-files';

/** The file without the line break after each element. */
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes).replace(/>\n/g, '>');
const january = { datasetKind: 'MONTHLY', periodLabel: '2027-01', taxpayerId: FILER, fileName: `${FILER}_01_2027.xml` } as const;

describe('the monthly file', () => {
    it('is valid, with every count and total the validator reads back', () => {
        const w = monthlyFile();
        expect(w.problems()).toEqual([]);
        const verdict = validateSaft(bytesOf(w), january);
        expect(verdict.findings.filter((f) => f.severity === 'ERROR')).toEqual([]);
        expect(verdict.status).toBe('VALID');
        expect(verdict.counts).toMatchObject({ accounts: 7, customers: 1, suppliers: 1, transactions: 4, salesInvoices: 2, purchaseInvoices: 1, payments: 1 });
    });

    it('names the version the rules write, starts with no byte order mark and prefixes every element', () => {
        const xml = text(bytesOf(monthlyFile()));
        expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?><nsSAFT:AuditFile ')).toBe(true);
        expect(xml).toContain(`<nsSAFT:AuditFileVersion>${SAFT_RULES.writes}</nsSAFT:AuditFileVersion>`);
        expect(xml.match(/<\/?(?!\?|\/|nsSAFT:)[^>]*>/g)).toBeNull();
        expect(xml).toContain('Клиент &lt;Тест&gt; &amp; Син ООД');
    });

    it('writes a credit note on the credit side with positive amounts, naming what it corrects', () => {
        expect(invoiceSides(SALE)).toEqual({ debitMinor: 20_000, creditMinor: 0 });
        expect(invoiceSides(CREDIT_NOTE)).toEqual({ debitMinor: 0, creditMinor: 5_000 });
        const xml = text(bytesOf(monthlyFile()));
        const note = xml.slice(xml.indexOf(`<nsSAFT:InvoiceNo>${CREDIT_NOTE.number}`), xml.indexOf('</nsSAFT:SalesInvoices>'));
        expect(note).toContain('<nsSAFT:DebitCreditIndicator>C</nsSAFT:DebitCreditIndicator>');
        expect(note).toContain(`<nsSAFT:Reference>${SALE.number}</nsSAFT:Reference>`);
        expect(note).toContain('<nsSAFT:NetTotal>50.00</nsSAFT:NetTotal><nsSAFT:GrossTotal>60.00</nsSAFT:GrossTotal>');
        expect(note).not.toContain('>-');
    });
});

describe('a month with nothing in it', () => {
    it('is valid, and says "none" with counts of zero beside one record a section', () => {
        const bytes = bytesOf(emptyMonthFile());
        const verdict = validateSaft(bytes, january);
        expect(verdict.findings.filter((f) => f.severity === 'ERROR')).toEqual([]);
        expect(new Set(verdict.findings.map((f) => f.code))).toEqual(new Set(['DOUBT_EMPTY_RECORD_NOT_PUBLISHED', 'DOUBT_PARTY_ACCOUNT_NOT_LISTED']));
        const xml = text(bytes);
        expect(xml.match(/<nsSAFT:NumberOfEntries>0<\/nsSAFT:NumberOfEntries>/g)).toHaveLength(4);
        expect(xml.match(/<nsSAFT:(Transaction|Invoice|Payment)>/g)).toHaveLength(4);
        expect(xml).toContain('<nsSAFT:ExchangeRate>1.0000</nsSAFT:ExchangeRate>');
    });
});

describe('the annual file and the file on demand', () => {
    const errors = (bytes: Uint8Array, expected: Parameters<typeof validateSaft>[1]) => validateSaft(bytes, expected).findings.filter((f) => f.severity === 'ERROR');
    const year = { datasetKind: 'ANNUAL', periodLabel: '2026', taxpayerId: FILER, fileName: `${FILER}_2026.xml` } as const;

    it('are valid', () => {
        expect(errors(bytesOf(annualFile()), year)).toEqual([]);
        expect(errors(bytesOf(annualFile(true)), year)).toEqual([]);
        expect(errors(bytesOf(onDemandFile()), { datasetKind: 'ON_DEMAND', periodLabel: '2027-01-01..2027-01-31', taxpayerId: FILER, fileName: `${FILER}_01_01_2027_31_01_2027.xml` })).toEqual([]);
    });

    it('give a rate a month for a life in months, and negative quantities out', () => {
        expect(text(bytesOf(annualFile()))).toContain('<nsSAFT:DepreciationPercentage>2.0833</nsSAFT:DepreciationPercentage>');
        const xml = text(bytesOf(onDemandFile()));
        expect(xml).toContain('<nsSAFT:TotalQuantityReceived>2</nsSAFT:TotalQuantityReceived><nsSAFT:TotalQuantityIssued>-0.5</nsSAFT:TotalQuantityIssued>');
    });
});
