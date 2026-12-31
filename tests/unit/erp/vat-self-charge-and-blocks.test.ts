/**
 * Which obstacle a document with several names first, amounts at the fixed
 * rate below zero, and self-charged tax the ledger already holds in part.
 */
import { buildBridge } from '@/lib/erp/vat/bridge';
import { classifyDocument, inPeriodCurrency, takesProtocol, type ClassifyInput, type LineChoice } from '@/lib/erp/vat/classify';
import { BG_VAT_RULESET } from '@/lib/erp/vat/ruleset';

const DAY = '2026-03-10';
const pick = (taxCode: string, deduction: LineChoice['deduction'], lineNo = 1): LineChoice => ({ lineNo, taxCode, deduction });
/** Goods from another member state, bought with no tax on the invoice, from a party without a VAT number. */
const goods = (over: Partial<ClassifyInput> = {}): ClassifyInput => ({
    ruleset: BG_VAT_RULESET, register: 'PURCHASES', sign: 1, documentCurrency: 'EUR', periodCurrency: 'EUR', documentCode: '09', taxPointDay: DAY,
    counterparty: { vatNumber: null, companyNumber: null, legalName: 'Muster GmbH', countryCode: 'DE' },
    lines: [{ netMinor: 50000, vatRateBp: 0 }], choices: [pick('IN_EU_GOODS_RC', 'FULL')], evidenceCodes: ['PROTOCOL'], supportRef: 'P-1', ...over,
});

describe('an amount at the fixed rate', () => {
    it('rounds a credit in lev as it rounds a charge', () => {
        // 1.00 EUR is 1.95583 BGN
        expect([inPeriodCurrency(100, 'EUR', 'BGN'), inPeriodCurrency(-100, 'EUR', 'BGN')]).toEqual([196, -196]);
        expect(inPeriodCurrency(-100, 'USD', 'BGN')).toBeNull();
    });
});

describe('a self-charge protocol', () => {
    it('is for a document whose every line takes one, under a code in force', () => {
        const rc = pick('IN_SERVICE_RC', 'FULL');
        expect(takesProtocol(BG_VAT_RULESET, [rc, pick('IN_EU_GOODS_RC', 'FULL', 2)], DAY)).toBe(true);
        expect(takesProtocol(BG_VAT_RULESET, [rc, pick('IN_DOM_20', 'FULL', 2)], DAY)).toBe(false);
        expect(takesProtocol(BG_VAT_RULESET, [pick('NO_SUCH_CODE', null)], DAY)).toBe(false);
        expect(takesProtocol(BG_VAT_RULESET, [rc], '2025-11-30')).toBe(false);
        expect(takesProtocol(BG_VAT_RULESET, [], DAY)).toBe(false);
    });
});

describe('a document with more than one obstacle', () => {
    it('names the missing evidence before the missing VAT number', () => {
        expect(classifyDocument(goods())).toMatchObject({ kind: 'BLOCKED', blockCode: 'EU_VAT_NUMBER_MISSING' });
        expect(classifyDocument(goods({ supportRef: null }))).toMatchObject({ kind: 'BLOCKED', blockCode: 'EVIDENCE_MISSING' });
    });

    it('is blocked once, with every line kept, when each line is missing the supplier\'s number', () => {
        const answer = classifyDocument(goods({
            documentCode: '01', evidenceCodes: [], supportRef: null, choices: [pick('IN_DOM_20', 'FULL'), pick('IN_DOM_9', 'FULL', 2)],
            lines: [{ netMinor: 10000, vatRateBp: 2000 }, { netMinor: 1000, vatRateBp: 900 }],
        }));
        expect(answer).toMatchObject({ kind: 'BLOCKED', blockCode: 'SUPPLIER_VAT_NUMBER_MISSING', lines: [{ vatMinor: 2000 }, { vatMinor: 90 }] });
    });
});

describe('self-charged tax in the bridge', () => {
    it('stays a self-charge difference when the ledger holds a part of the bill', () => {
        const bill = { kind: 'SUPPLIER_BILL' as const, id: 'b1' };
        const bridge = buildBridge({
            ledger: [{ journalId: 'j1', journalNumber: 1, source: bill, netMinor: 150 }],
            entries: [{
                entryId: 'e1', source: bill, outputMinor: 400, fullCreditMinor: 0, partialTaxMinor: 0, partialCreditMinor: 0, nonDeductibleMinor: 0, adjustmentMinor: 0,
                selfCharged: true, corrects: false,
            }],
            netReturnMinor: 400, reportedElsewhere: new Set(),
        });
        expect(bridge.groups.map((g) => [g.code, g.differenceMinor])).toEqual([['SELF_CHARGE', 250]]);
        expect(bridge.needsSignoff).toEqual(['SELF_CHARGE']);
    });
});
