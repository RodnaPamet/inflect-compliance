/**
 * What the validator says about НАП's samples, the four examples, and every
 * small edit of them. The expected verdicts are data beside the fixtures; each
 * schema verdict there was compared with xmllint and the published schema.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { validateSaft } from '@/lib/erp/saft/validator';
import type { SaftExpected, SaftVerdict } from '@/lib/erp/saft/validator';
import { RULE_CASES } from '../../../fixtures/erp-saft/cases-rules';
import { SCHEMA_CASES } from '../../../fixtures/erp-saft/cases-schema';
import { OWN, PUBLISHED } from '../../../fixtures/erp-saft/files';
import type { FixtureFile } from '../../../fixtures/erp-saft/files';

const FIXTURES = path.join(process.cwd(), 'tests/fixtures/erp-saft');
const codesOf = (verdict: SaftVerdict, severity?: 'ERROR' | 'WARNING') =>
    [...new Set(verdict.findings.filter((one) => !severity || one.severity === severity).map((one) => one.code))].sort();
const check = (file: FixtureFile, edited = file.xml, expected: Partial<SaftExpected> = {}) =>
    validateSaft(Buffer.from(edited), { ...file.expected, ...expected });

describe('the four examples', () => {
    it.each(['month', 'empty', 'year', 'demand'] as const)('%s is valid', (key) => {
        const verdict = check(OWN[key]);
        expect(verdict).toMatchObject({ status: 'VALID', schemaVersion: '1.0.3', truncated: false });
        expect(codesOf(verdict)).toEqual(key === 'empty' ? ['DOUBT_PARTY_ACCOUNT_NOT_LISTED'] : []);
    });

    it('are counted and added up from their lines, in minor units', () => {
        expect(check(OWN.month)).toMatchObject({
            counts: { transactions: 4, transactionLines: 10, salesInvoices: 1, purchaseInvoices: 1, payments: 1, paymentLines: 1 },
            totals: { ledgerDebit: '70000', ledgerCredit: '70000', salesDebit: '20000', salesCredit: '0', purchasesDebit: '10000', purchasesCredit: '0', paymentsDebit: '24000', paymentsCredit: '0' },
        });
        expect(check(OWN.empty)).toMatchObject({
            counts: { transactions: 0, transactionLines: 0, salesInvoices: 0, purchaseInvoices: 0, payments: 0, paymentLines: 0 },
            totals: { ledgerDebit: '0', ledgerCredit: '0' },
        });
        expect(check(OWN.year).counts).toMatchObject({ assets: 2, assetTransactions: 7 });
        expect(check(OWN.demand).counts).toMatchObject({ stockMovements: 2, stockMovementLines: 2 });
    });
});

describe('the samples НАП published', () => {
    const record = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'nra-samples/provenance.json'), 'utf8'));

    it('are the recorded ones, with invented people', () => {
        const stored = fs.readdirSync(path.join(FIXTURES, 'nra-samples')).filter((name) => name.endsWith('.xml')).sort();
        expect(record.samples.map((one: { file: string }) => one.file).sort()).toEqual(stored);
        for (const sample of record.samples) {
            const bytes = fs.readFileSync(path.join(FIXTURES, 'nra-samples', sample.file));
            expect(createHash('sha256').update(bytes).digest('hex')).toBe(sample.maskedSha256);
            expect(sample.publishedSha256).toMatch(/^[0-9a-f]{64}$/);
        }
    });

    it('the annual one fails the schema on CategoryTaxDepreciable and on nothing else', () => {
        const verdict = check(PUBLISHED.annual);
        expect(verdict.status).toBe('INVALID');
        const errors = verdict.findings.filter((one) => one.severity === 'ERROR');
        expect(errors.map((one) => [one.code, one.path.split('/').pop(), one.line])).toEqual([155, 171, 258, 274].map((line) => ['SCHEMA_VALUE', 'CategoryTaxDepreciable', line]));
        expect(codesOf(verdict, 'WARNING')).toEqual(['RULES_NOT_RUN']);
    });

    it('the monthly one is defective: an attribute, and six names that start with a Cyrillic letter', () => {
        const verdict = check(PUBLISHED.monthly);
        const errors = verdict.findings.filter((one) => one.severity === 'ERROR');
        expect(errors.map((one) => one.code)).toEqual(['SCHEMA_ATTRIBUTE', ...Array(6).fill('SCHEMA_UNKNOWN_ELEMENT')]);
        expect(errors[0].line).toBe(2);
        expect(errors.slice(1).every((one) => one.detail.includes('\u0421orrespondingAccountStructure'))).toBe(true);
    });

    it('the one on demand meets the schema, and its placeholders fail the published rules', () => {
        const verdict = check(PUBLISHED.onDemand);
        expect(codesOf(verdict).filter((code) => /^(?:SCHEMA|XML)_/.test(code))).toEqual([]);
        expect(codesOf(verdict, 'ERROR')).toEqual([
            'CODE_COMMODITY', 'CODE_IBAN', 'CODE_INVENTORY_TYPE', 'CODE_TAX', 'CODE_UNIT', 'CODE_VALUATION_METHOD',
            'EMPTY_TEXT', 'HEADER_FILE_VERSION', 'HEADER_OWNERSHIP', 'PARTY_ID_FORM', 'SECTION_COUNT', 'SECTION_TOTAL',
        ]);
    });
});

describe('a file the schema refuses', () => {
    it.each(SCHEMA_CASES.map((one) => [one.name, one] as const))('%s', (_name, one) => {
        const file = OWN[one.from];
        const edited = one.edit(file.xml);
        const verdict = validateSaft(one.bytes ? one.bytes(edited) : Buffer.from(edited), file.expected);
        expect(verdict.status).toBe('INVALID');
        expect(codesOf(verdict, 'ERROR')).toEqual([...one.codes].sort());
        expect(verdict).toMatchObject({ counts: {}, totals: {} });
    });
});

describe('a file the schema accepts', () => {
    it.each(RULE_CASES.map((one) => [one.name, one] as const))('%s', (_name, one) => {
        const file = OWN[one.from];
        const verdict = check(file, one.edit(file.xml), one.expected);
        expect(codesOf(verdict)).toEqual([...one.codes].sort());
        expect(verdict.status).toBe(one.codes.every((code) => code.startsWith('DOUBT_')) ? 'VALID' : 'INVALID');
        for (const finding of verdict.findings) expect([finding.code, finding.severity]).toEqual([finding.code, finding.code.startsWith('DOUBT_') ? 'WARNING' : 'ERROR']);
    });
});
