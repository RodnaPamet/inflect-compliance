/**
 * Inflect Business P17.1: how one document becomes register lines. The figures
 * here are worked from the rules (20 % and 9 %, 1 EUR = 1.95583 BGN), never
 * copied from the code's own answer.
 */
import { classifyDocument, inPeriodCurrency, suggestedCode, takesProtocol, VOIDED_LINES, type ClassifyInput, type LineChoice } from '@/lib/erp/vat/classify';
import { BG_VAT_RULESET } from '@/lib/erp/vat/ruleset';

const DAY = '2026-03-10';
const BG_PARTY = { vatNumber: 'BG123456789', companyNumber: null, legalName: 'Тест ООД', countryCode: 'BG' };
const DE_PARTY = { vatNumber: 'DE123456789', companyNumber: null, legalName: 'Muster GmbH', countryCode: 'DE' };
const pick = (taxCode: string, deduction: LineChoice['deduction'] = null, lineNo = 1): LineChoice => ({ lineNo, taxCode, deduction });

const sale = (over: Partial<ClassifyInput> = {}): ClassifyInput => ({
    ruleset: BG_VAT_RULESET, register: 'SALES', sign: 1, documentCurrency: 'EUR', periodCurrency: 'EUR', documentCode: '01', taxPointDay: DAY,
    counterparty: BG_PARTY, lines: [{ netMinor: 10000, vatRateBp: 2000 }], choices: [pick('OUT_DOM_20')], evidenceCodes: [], supportRef: null, ...over,
});
const purchase = (over: Partial<ClassifyInput> = {}): ClassifyInput => sale({ register: 'PURCHASES', choices: [pick('IN_DOM_20', 'FULL')], ...over });
/** A foreign service bought with no tax on its invoice, self-charged by protocol. */
const protocol = (over: Partial<ClassifyInput> = {}): ClassifyInput => purchase({
    documentCode: '09', counterparty: DE_PARTY, lines: [{ netMinor: 50000, vatRateBp: 0 }], choices: [pick('IN_SERVICE_RC', 'FULL')],
    evidenceCodes: ['PROTOCOL'], supportRef: 'P-1', ...over,
});
const problemsOf = (input: ClassifyInput) => {
    const c = classifyDocument(input);
    return c.kind === 'PROBLEMS' ? c.problems.map((p) => `${p.lineNo}:${p.problem}`) : c.kind;
};

describe('the code a line suggests', () => {
    it('follows a charged rate and never guesses why a rate is zero', () => {
        expect(suggestedCode('SALES', 2000)).toBe('OUT_DOM_20');
        expect(suggestedCode('SALES', 900)).toBe('OUT_DOM_9');
        expect(suggestedCode('PURCHASES', 2000)).toBe('IN_DOM_20');
        expect(suggestedCode('PURCHASES', 900)).toBe('IN_DOM_9');
        expect(suggestedCode('SALES', 0)).toBeNull();
        expect(suggestedCode('PURCHASES', 0)).toBeNull();
        expect(suggestedCode('SALES', 1000)).toBeNull();
    });
});

describe('a document in the register', () => {
    it('reports each line under its own code', () => {
        expect(classifyDocument(sale({
            lines: [{ netMinor: 10000, vatRateBp: 2000 }, { netMinor: 3000, vatRateBp: 900 }], choices: [pick('OUT_DOM_20'), pick('OUT_DOM_9', null, 2)],
        }))).toEqual({
            kind: 'LINES',
            lines: [
                { taxCode: 'OUT_DOM_20', baseMinor: 10000, vatMinor: 2000, deduction: null },
                { taxCode: 'OUT_DOM_9', baseMinor: 3000, vatMinor: 270, deduction: null },
            ],
        });
    });

    it('lowers the base and the tax for a credit note', () => {
        expect(classifyDocument(sale({ sign: -1, documentCode: '03', lines: [{ netMinor: 2500, vatRateBp: 2000 }] }))).toEqual({
            kind: 'LINES', lines: [{ taxCode: 'OUT_DOM_20', baseMinor: -2500, vatMinor: -500, deduction: null }],
        });
    });

    it('asks for every line once, and for no line the document does not have', () => {
        const two = [{ netMinor: 100, vatRateBp: 2000 }, { netMinor: 200, vatRateBp: 2000 }];
        expect(problemsOf(sale({ lines: two }))).toEqual(['2:LINE_NOT_CLASSIFIED']);
        expect(problemsOf(sale({ choices: [pick('OUT_DOM_20'), pick('OUT_DOM_20', null, 2)] }))).toEqual(['2:LINE_UNKNOWN']);
        expect(problemsOf(sale({ choices: [pick('OUT_DOM_20'), pick('OUT_DOM_20')] }))).toEqual(['1:LINE_UNKNOWN']);
    });

    it('refuses a code of the other register, a code not in force and a code of another rate', () => {
        expect(problemsOf(sale({ choices: [pick('IN_DOM_20', 'FULL')] }))).toEqual(['1:WRONG_REGISTER']);
        expect(problemsOf(sale({ taxPointDay: '2025-11-30' }))).toEqual(['1:CODE_NOT_IN_FORCE']);
        expect(problemsOf(sale({ choices: [pick('OUT_NOTHING')] }))).toEqual(['1:CODE_NOT_IN_FORCE']);
        // 100.00 at 9 % is 9.00, and the document charges 20.00.
        expect(problemsOf(sale({ choices: [pick('OUT_DOM_9')] }))).toEqual(['1:TAX_DOES_NOT_FOLLOW_RATE']);
    });

    it('lists a voided document with its number and no amount', () => {
        expect(VOIDED_LINES).toEqual([{ taxCode: 'OUT_VOIDED', baseMinor: 0, vatMinor: 0, deduction: null }]);
        expect(BG_VAT_RULESET.codes.find((c) => c.code === 'OUT_VOIDED')?.register).toBe('SALES');
    });
});

describe('a deduction', () => {
    it.each(['FULL', 'PARTIAL', 'NONE'] as const)('is stated on a purchase, and %s keeps the document\'s own tax', (deduction) => {
        expect(classifyDocument(purchase({ choices: [pick('IN_DOM_20', deduction)] }))).toEqual({
            kind: 'LINES', lines: [{ taxCode: 'IN_DOM_20', baseMinor: 10000, vatMinor: 2000, deduction }],
        });
    });

    it('is asked of a purchase and refused on a sale', () => {
        expect(problemsOf(purchase({ choices: [pick('IN_DOM_20')] }))).toEqual(['1:DEDUCTION_MISSING']);
        expect(problemsOf(sale({ choices: [pick('OUT_DOM_20', 'FULL')] }))).toEqual(['1:DEDUCTION_NOT_EXPECTED']);
    });
});

describe('evidence and identity', () => {
    const goods = (over: Partial<ClassifyInput> = {}) => sale({
        counterparty: DE_PARTY, lines: [{ netMinor: 80000, vatRateBp: 0 }], choices: [pick('OUT_EU_GOODS')], evidenceCodes: ['TRANSPORT'], supportRef: 'CMR 7', ...over,
    });

    it('reports a zero rate only with the evidence its code names and where it is kept', () => {
        expect(classifyDocument(goods())).toEqual({ kind: 'LINES', lines: [{ taxCode: 'OUT_EU_GOODS', baseMinor: 80000, vatMinor: 0, deduction: null }] });
        for (const over of [{ evidenceCodes: [] }, { evidenceCodes: ['CONTRACT'] }, { supportRef: null }]) {
            expect(classifyDocument(goods(over))).toMatchObject({ kind: 'BLOCKED', blockCode: 'EVIDENCE_MISSING' });
        }
    });

    it('blocks a sale to another member state without that state\'s VAT number', () => {
        for (const vatNumber of [null, 'BG123456789']) {
            expect(classifyDocument(goods({ counterparty: { ...DE_PARTY, vatNumber } }))).toMatchObject({ kind: 'BLOCKED', blockCode: 'EU_VAT_NUMBER_MISSING' });
        }
    });

    it('blocks a domestic purchase whose supplier has no Bulgarian VAT number', () => {
        expect(classifyDocument(purchase({ counterparty: { ...BG_PARTY, vatNumber: null } }))).toMatchObject({
            kind: 'BLOCKED', blockCode: 'SUPPLIER_VAT_NUMBER_MISSING', lines: [{ taxCode: 'IN_DOM_20', baseMinor: 10000, vatMinor: 2000 }],
        });
    });

    it('names a wrong code before what is missing', () => {
        expect(problemsOf(goods({ choices: [pick('OUT_EU_GOODS', 'FULL')], evidenceCodes: [], supportRef: null }))).toEqual(['1:DEDUCTION_NOT_EXPECTED']);
    });
});

describe('a self-charged tax', () => {
    it('is worked out at 20 % of the document, which charges none', () => {
        expect(classifyDocument(protocol())).toEqual({
            kind: 'LINES', lines: [{ taxCode: 'IN_SERVICE_RC', baseMinor: 50000, vatMinor: 10000, deduction: 'FULL' }],
        });
        expect(classifyDocument(protocol({ sign: -1 }))).toEqual({
            kind: 'LINES', lines: [{ taxCode: 'IN_SERVICE_RC', baseMinor: -50000, vatMinor: -10000, deduction: 'FULL' }],
        });
    });

    it('needs its protocol: the document code and the protocol itself', () => {
        expect(problemsOf(protocol({ documentCode: '01' }))).toEqual(['1:DOCUMENT_CODE_NOT_ALLOWED']);
        expect(classifyDocument(protocol({ evidenceCodes: [], supportRef: null }))).toMatchObject({ kind: 'BLOCKED', blockCode: 'EVIDENCE_MISSING' });
    });

    it('is refused where the supplier charged tax already', () => {
        expect(problemsOf(protocol({ lines: [{ netMinor: 50000, vatRateBp: 2000 }] }))).toEqual(['1:TAX_NOT_EXPECTED']);
    });

    it('never shares a document with an ordinary purchase', () => {
        const lines = [{ netMinor: 50000, vatRateBp: 0 }, { netMinor: 1000, vatRateBp: 2000 }];
        const choices = [pick('IN_SERVICE_RC', 'FULL'), pick('IN_DOM_20', 'FULL', 2)];
        expect(problemsOf(protocol({ lines, choices }))).toEqual(['0:MIXED_PROTOCOL']);
        expect(takesProtocol(BG_VAT_RULESET, choices, DAY)).toBe(false);
        expect(takesProtocol(BG_VAT_RULESET, [choices[0]!], DAY)).toBe(true);
        // No choice yet is not a protocol.
        expect(takesProtocol(BG_VAT_RULESET, [], DAY)).toBe(false);
    });

    it('needs a VAT number of another member state for goods, not for a service', () => {
        const counterparty = { ...DE_PARTY, vatNumber: null, countryCode: 'US' };
        expect(classifyDocument(protocol({ counterparty })).kind).toBe('LINES');
        expect(classifyDocument(protocol({ counterparty, choices: [pick('IN_EU_GOODS_RC', 'FULL')] }))).toMatchObject({ kind: 'BLOCKED', blockCode: 'EU_VAT_NUMBER_MISSING' });
    });
});

describe('another currency', () => {
    it('converts lev and euro at the fixed rate and nothing else', () => {
        expect(inPeriodCurrency(195583, 'BGN', 'EUR')).toBe(100000);
        expect(inPeriodCurrency(-195583, 'BGN', 'EUR')).toBe(-100000);
        expect(inPeriodCurrency(100000, 'EUR', 'BGN')).toBe(195583);
        // 1.00 EUR is 1.95583 BGN, so 1.96; 1.00 BGN is 0.5113 EUR, so 0.51.
        expect(inPeriodCurrency(100, 'EUR', 'BGN')).toBe(196);
        expect(inPeriodCurrency(100, 'BGN', 'EUR')).toBe(51);
        expect(inPeriodCurrency(4200, 'USD', 'USD')).toBe(4200);
        expect(inPeriodCurrency(4200, 'USD', 'EUR')).toBeNull();
    });

    it('reports a lev document of a euro period in euro', () => {
        // 1955.83 BGN is 1000.00 EUR; its tax of 391.17 BGN is 200.00 EUR.
        expect(classifyDocument(sale({ documentCurrency: 'BGN', lines: [{ netMinor: 195583, vatRateBp: 2000 }] }))).toEqual({
            kind: 'LINES', lines: [{ taxCode: 'OUT_DOM_20', baseMinor: 100000, vatMinor: 20000, deduction: null }],
        });
    });

    it('blocks any other currency with no figure, because no rate was approved', () => {
        expect(classifyDocument(sale({ documentCurrency: 'USD' }))).toEqual({ kind: 'BLOCKED', blockCode: 'FOREIGN_CURRENCY', lines: [] });
        // A line without a code is still asked for first.
        expect(problemsOf(sale({ documentCurrency: 'USD', choices: [] }))).toEqual(['1:LINE_NOT_CLASSIFIED']);
    });
});
