/** Inflect Business P17.1 and P17.2: the tax rules, the register rows, the return boxes and the period files. Synthetic fixtures. */
import { decodeCp1251, encodeCp1251, unencodable } from '@/lib/erp/vat/cp1251';
import { taxDeadline } from '@/lib/erp/vat/deadline';
import { DEKLAR_LAYOUT, POKUPKI_LAYOUT, PRODAGBI_LAYOUT, VIES_LAYOUTS, recordLength, type TaxFiler } from '@/lib/erp/vat/layouts';
import { buildPackage, DEFAULT_SETTLEMENT, type PackageInput } from '@/lib/erp/vat/package';
import { entriesOfBox, taxLineProblems, type TaxEntryFacts, type TaxLine } from '@/lib/erp/vat/registers';
import { BG_VAT_RULESET, isOtherMemberStateVat, rulesetForPeriod, type ErpTaxRuleset } from '@/lib/erp/vat/ruleset';
import { validateVatFiles, validateViesFile } from '@/lib/erp/vat/validate';

const FILER: TaxFiler = {
    vatNumber: 'BG200000001', legalName: 'Синтетика ООД', address: 'София, ул. Примерна 1', submitterId: '8001010000',
    submitterName: 'Иван Примеров Тестов', submitterCity: 'София', submitterPostcode: '1000', submitterAddress: 'ул. Примерна 1', submitterCapacity: 'R',
};

let n = 0;
function entry(lines: TaxLine[], over: Partial<TaxEntryFacts> = {}): TaxEntryFacts {
    n += 1;
    return {
        id: `e${n}`, sourceKind: 'SALES_DOCUMENT', sourceId: `d${n}`, register: 'SALES', documentCode: '01', documentNumber: String(n).padStart(10, '0'),
        documentDay: '2026-03-10', taxPointDay: '2026-03-10', originPeriodCode: '2026-03', periodCode: '2026-03',
        counterparty: { vatNumber: 'BG200000002', companyNumber: '200000002', legalName: 'Клиент ЕООД', countryCode: 'BG' }, subject: 'Услуги', lines, ...over,
    };
}
const line = (taxCode: string, baseMinor: number, vatMinor: number, deduction: TaxLine['deduction'] = null): TaxLine => ({ taxCode, baseMinor, vatMinor, deduction });
const bill = (lines: TaxLine[], over: Partial<TaxEntryFacts> = {}) => entry(lines, { sourceKind: 'SUPPLIER_BILL', register: 'PURCHASES', ...over });

function input(entries: TaxEntryFacts[], over: Partial<PackageInput> = {}): PackageInput {
    return {
        service: 'VAT_RETURN', ruleset: BG_VAT_RULESET, bookId: 'b1', periodCode: '2026-03', currency: 'EUR', filer: FILER, filerRevision: 1, entries,
        counts: { unresolved: [], held: [], blocked: [], excluded: [], outside: [] }, ledger: [], reportedElsewhere: [], coefficientBp: null, yearHasPartialCredit: false,
        settlement: DEFAULT_SETTLEMENT, ...over,
    };
}
const blockers = (i: PackageInput) => buildPackage(i).findings.filter((f) => f.severity === 'BLOCKER').map((f) => f.code);
const text = (i: PackageInput, kind: string) => decodeCp1251(buildPackage(i).files.find((f) => f.kind === kind)?.bytes ?? new Uint8Array());

describe('the layouts', () => {
    it('have the published record lengths', () => {
        expect(recordLength(DEKLAR_LAYOUT)).toBe(590);
        expect(recordLength(PRODAGBI_LAYOUT)).toBe(424);
        expect(recordLength(POKUPKI_LAYOUT)).toBe(274);
        expect(Object.fromEntries(Object.entries(VIES_LAYOUTS).map(([k, v]) => [k, recordLength(v)]))).toEqual({ VHR: 15, VDR: 373, VTR: 368, TTR: 27, VIR: 66 });
    });

    it('write windows-1251 and refuse what it cannot hold', () => {
        expect([...encodeCp1251('Ая№\r\n')]).toEqual([0xc0, 0xff, 0xb9, 0x0d, 0x0a]);
        expect(unencodable('Müller 東')).toEqual(['ü', '東']);
        expect(unencodable('Клиент „А“ – №1')).toEqual([]);
        expect(blockers(input([entry([line('OUT_DOM_20', 1000, 200)], { counterparty: { vatNumber: null, companyNumber: '1', legalName: '東京', countryCode: 'BG' } })]))).toContain('TEXT_NOT_ENCODABLE');
    });
});

describe('the release gate', () => {
    const gate = () => input([entry([line('OUT_DOM_20', 40000, 8000)], { id: 'out' }), bill([line('IN_DOM_20', 15000, 3000, 'FULL')], { id: 'in' })]);

    it('€80 output tax and €30 deductible input tax leave €50 to pay, and every box ties to its documents', () => {
        const built = buildPackage(gate());
        expect(built.findings).toEqual([]);
        expect(built.boxes).toMatchObject({ '01': 40000, '20': 8000, '11': 40000, '21': 8000, '31': 15000, '41': 3000, '40': 3000, '50': 5000, '60': 0, '70': 0, '71': 5000 });
        expect(entriesOfBox(built.registers, '21')).toEqual([{ entryId: 'out', amountMinor: 8000 }]);
        expect(entriesOfBox(built.registers, '41')).toEqual([{ entryId: 'in', amountMinor: 3000 }]);
        const deklar = text(gate(), 'DEKLAR');
        expect(deklar).toHaveLength(592);
        // Box 50 at positions 486 to 500, box 71 at 531 to 545.
        expect(deklar.slice(485, 500)).toBe('          50.00');
        expect(deklar.slice(530, 545)).toBe('          50.00');
        expect(deklar.slice(65, 71)).toBe('202603');
        expect(deklar.slice(466, 470)).toBe('0.00');
    });

    it('domestic sales give no VIES row', () => {
        const built = buildPackage(gate());
        expect(built.vies.rows).toEqual([]);
        expect(built.manifest.vies.required).toBe(false);
    });

    it('a document with no decision blocks approval', () => {
        const i = gate();
        expect(blockers({ ...i, counts: { ...i.counts, unresolved: [{ kind: 'SALES_DOCUMENT', id: 'x', why: 'NO_DECISION' }] } })).toEqual(['UNRESOLVED_SOURCE']);
    });

    it('the same facts give the same hashes in any order, and a changed fact changes them', () => {
        const i = gate();
        const a = buildPackage(i);
        const b = buildPackage({ ...i, entries: [...i.entries].reverse() });
        expect(b.manifestHash).toBe(a.manifestHash);
        expect(b.files.map((f) => f.sha256)).toEqual(a.files.map((f) => f.sha256));
        const c = buildPackage({ ...i, entries: [{ ...i.entries[0], counterparty: { ...i.entries[0].counterparty, vatNumber: 'BG200000009' } }, i.entries[1]] });
        expect(c.inputHash).not.toBe(a.inputHash);
        expect(c.manifestHash).not.toBe(a.manifestHash);
    });
});

describe('the tax treatments', () => {
    it('a nil period still has a return and two empty registers', () => {
        const built = buildPackage(input([]));
        expect(built.findings.map((f) => [f.code, f.severity])).toEqual([['NIL_PERIOD', 'WARNING']]);
        expect(built.files.map((f) => [f.fileName, f.bytes.length, f.recordCount])).toEqual([['DEKLAR.TXT', 592, 1], ['PRODAGBI.TXT', 0, 0], ['POKUPKI.TXT', 0, 0]]);
    });

    it('a service to another member state is in box 17 and VIES, outside the taxable total', () => {
        const german = { vatNumber: 'DE123456789', companyNumber: null, legalName: 'Beispiel GmbH', countryCode: 'DE' };
        const entries = [entry([line('OUT_EU_SERVICE', 50000, 0)], { counterparty: german }), entry([line('OUT_EU_SERVICE', -10000, 0)], { counterparty: german, documentCode: '03' }), entry([line('OUT_DOM_20', 10000, 2000)])];
        const built = buildPackage(input(entries));
        expect(built.boxes).toMatchObject({ '01': 10000, '17': 40000, '15': 0, '20': 2000 });
        expect(built.vies.rows).toEqual([expect.objectContaining({ vatNumber: 'DE123456789', servicesMinor: 40000, goodsMinor: 0, originPeriodCode: null })]);
        const vies = buildPackage(input(entries, { service: 'VIES_RETURN' }));
        expect(vies.findings).toEqual([]);
        const lines = text(input(entries, { service: 'VIES_RETURN' }), 'VIES').split('\r\n');
        expect(lines[0]).toBe('VHR03/2026    1');
        expect(lines[4]).toBe('VIR    1DE123456789            0.00        0.00      400.00       ');
    });

    it('a member-state address alone makes nobody eligible for VIES', () => {
        const at = { taxPointDay: '2026-03-10', documentCode: '01', register: 'SALES' as const, vatNumber: null };
        expect(taxLineProblems(BG_VAT_RULESET, line('OUT_EU_GOODS', 1000, 0), at)).toEqual(['EU_VAT_NUMBER_MISSING']);
        const charged = entry([line('OUT_DOM_20', 1000, 200)], { counterparty: { vatNumber: 'DE123456789', companyNumber: null, legalName: 'Beispiel GmbH', countryCode: 'DE' } });
        expect(buildPackage(input([charged])).vies.rows).toEqual([]);
        expect(isOtherMemberStateVat('BG200000001')).toBe(false);
    });

    it('a reverse-charge protocol is in both registers', () => {
        const german = { vatNumber: 'DE123456789', companyNumber: null, legalName: 'Beispiel GmbH', countryCode: 'DE' };
        const built = buildPackage(input([bill([line('IN_SERVICE_RC', 100000, 20000, 'FULL')], { documentCode: '09', counterparty: german })]));
        expect(built.findings).toEqual([]);
        expect(built.registers.sales).toHaveLength(1);
        expect(built.registers.purchases).toHaveLength(1);
        expect(built.boxes).toMatchObject({ '01': 100000, '12': 100000, '22': 20000, '31': 100000, '41': 20000, '50': 0, '60': 0 });
    });

    it('partial credit follows the coefficient, and no credit puts base and tax in box 30', () => {
        const entries = [bill([line('IN_DOM_20', 10000, 2000, 'PARTIAL')]), bill([line('IN_DOM_20', 5000, 1000, 'NONE')])];
        expect(blockers(input(entries))).toEqual(['COEFFICIENT_MISSING']);
        const built = buildPackage(input(entries, { coefficientBp: 3700 }));
        expect(built.boxes).toMatchObject({ '30': 6000, '32': 10000, '42': 2000, '40': 740, '50': 0, '60': 740, '80': 740 });
        expect(text(input(entries, { coefficientBp: 3700 }), 'DEKLAR').slice(466, 470)).toBe('0.37');
        const december = input(entries.map((e) => ({ ...e, taxPointDay: '2026-12-10', documentDay: '2026-12-10', originPeriodCode: '2026-12', periodCode: '2026-12' })), { coefficientBp: 3700, periodCode: '2026-12' });
        expect(blockers(december)).toEqual(['ANNUAL_ADJUSTMENT_MISSING']);
    });

    it('a document in twice is refused, a voided one is a zero row', () => {
        const once = entry([line('OUT_DOM_20', 1000, 200)], { documentNumber: '0000000777' });
        expect(blockers(input([once, { ...once, id: 'again' }]))).toEqual(['DUPLICATE_DOCUMENT']);
        const built = buildPackage(input([entry([line('OUT_VOIDED', 0, 0)])]));
        expect(built.registers.sales).toHaveLength(1);
        expect(built.findings).toEqual([]);
    });

    it('tax that does not follow the rate, a missing deduction right and an unknown code are each refused by name', () => {
        const at = { taxPointDay: '2026-03-10', documentCode: '01', register: 'PURCHASES' as const, vatNumber: null };
        expect(taxLineProblems(BG_VAT_RULESET, line('IN_DOM_20', 1000, 150, 'FULL'), at)).toEqual(['TAX_DOES_NOT_FOLLOW_RATE']);
        expect(taxLineProblems(BG_VAT_RULESET, line('IN_DOM_20', 1000, 200), at)).toEqual(['DEDUCTION_MISSING']);
        expect(taxLineProblems(BG_VAT_RULESET, line('NOPE', 1000, 200), at)).toEqual(['CODE_NOT_IN_FORCE']);
    });
});

describe('a rule change', () => {
    // A made-up change: the reduced rate moves from 9 % to 10 % on 1 July 2026.
    const nine = BG_VAT_RULESET.codes.filter((c) => c.code === 'OUT_DOM_9')[0];
    const changed: ErpTaxRuleset = {
        ...BG_VAT_RULESET, version: 'TEST/1',
        codes: [...BG_VAT_RULESET.codes.filter((c) => c !== nine), { ...nine, validTo: '2026-06-30' }, { ...nine, validFrom: '2026-07-01', rateBp: 1000 }],
    };
    it('is decided by the tax point, on each side of the date', () => {
        const at = (taxPointDay: string) => ({ taxPointDay, documentCode: '01', register: 'SALES' as const, vatNumber: null });
        expect(taxLineProblems(changed, line('OUT_DOM_9', 10000, 900), at('2026-06-30'))).toEqual([]);
        expect(taxLineProblems(changed, line('OUT_DOM_9', 10000, 900), at('2026-07-01'))).toEqual(['TAX_DOES_NOT_FOLLOW_RATE']);
        expect(taxLineProblems(changed, line('OUT_DOM_9', 10000, 1000), at('2026-07-01'))).toEqual([]);
    });
    it('a period no ruleset covers has none', () => {
        expect(rulesetForPeriod('2025-12')?.version).toBe('BG-VAT/2026.1');
        expect(rulesetForPeriod('2025-11')).toBeNull();
        expect(rulesetForPeriod('2026-12')?.version).toBe('BG-VAT/2026.1');
        expect([rulesetForPeriod('2027-01')?.version, rulesetForPeriod('2027-12')?.version]).toEqual(['BG-VAT/2027.1', 'BG-VAT/2027.1']);
        expect(rulesetForPeriod('2028-01')).toBeNull();
    });
});

describe('the deadline', () => {
    it.each([
        ['2025-12', '2026-01-14'], ['2026-01', '2026-02-16'], ['2026-02', '2026-03-16'], ['2026-03', '2026-04-14'], ['2026-05', '2026-06-15'], ['2026-10', '2026-11-16'], ['2026-12', '2027-01-14'],
    ])('%s is due on %s', (period, due) => {
        expect(taxDeadline(BG_VAT_RULESET, period).dueDay).toBe(due);
    });
});

describe('reading a file back', () => {
    const base = input([entry([line('OUT_DOM_20', 40000, 8000)]), bill([line('IN_DOM_20', 15000, 3000, 'FULL')])]);
    const expected = { vatNumber: FILER.vatNumber, periodCode: '2026-03' };
    const files = () => Object.fromEntries(buildPackage(base).files.map((f) => [f.kind, f.bytes])) as Record<'DEKLAR' | 'PRODAGBI' | 'POKUPKI', Uint8Array>;
    const edited = (kind: 'DEKLAR' | 'PRODAGBI' | 'POKUPKI', edit: (t: string) => string) => {
        const f = files();
        return validateVatFiles({ ...f, [kind]: encodeCp1251(edit(decodeCp1251(f[kind]))) }, expected).map((x) => x.code);
    };
    it('passes what the builder wrote', () => expect(validateVatFiles(files(), expected)).toEqual([]));
    it('refuses a missing file, a short record, a bare line feed and UTF-8', () => {
        expect(validateVatFiles({ ...files(), POKUPKI: null }, expected).map((f) => f.code)).toEqual(['FILE_MISSING']);
        expect(edited('PRODAGBI', (t) => t.replace(' ', ''))).toContain('RECORD_LENGTH');
        expect(edited('PRODAGBI', (t) => t.replace('\r\n', '\n'))).toContain('FILE_LINE_ENDING');
        const bom = Uint8Array.from([0xef, 0xbb, 0xbf, ...files().DEKLAR]);
        expect(validateVatFiles({ ...files(), DEKLAR: bom }, expected).map((f) => f.code)).toContain('FILE_ENCODING');
    });
    it('refuses a box that does not match the register, a wrong filer and a wrong period', () => {
        expect(edited('DEKLAR', (t) => t.replace(/80\.00/, '81.00'))).toEqual(expect.arrayContaining(['BOX_MISMATCH', 'BOX_FORMULA']));
        expect(validateVatFiles(files(), { ...expected, vatNumber: 'BG200000009' }).map((f) => f.code)).toEqual(['FILER_NUMBER', 'FILER_NUMBER', 'FILER_NUMBER']);
        expect(validateVatFiles(files(), { ...expected, periodCode: '2026-04' }).map((f) => f.code)).toEqual(['PERIOD_MISMATCH', 'PERIOD_MISMATCH', 'PERIOD_MISMATCH']);
    });
    it('refuses a VIES file with a wrong total, a wrong count or a number no member state gives', () => {
        const german = { vatNumber: 'DE123456789', companyNumber: null, legalName: 'Beispiel GmbH', countryCode: 'DE' };
        const vies = decodeCp1251(buildPackage(input([entry([line('OUT_EU_SERVICE', 50000, 0)], { counterparty: german })], { service: 'VIES_RETURN' })).files[0].bytes);
        const codes = (t: string) => validateViesFile(encodeCp1251(t), expected).map((f) => f.code);
        expect(codes(vies)).toEqual([]);
        expect(codes(vies.replace('TTR      500.00', 'TTR      501.00'))).toEqual(['VIES_TOTAL']);
        expect(codes(vies.replace('DE123456789', 'DE12345678 '))).toEqual(['VIES_NUMBER_SHAPE']);
        expect(codes(vies.replace('DE123456789', 'GB123456789'))).toEqual(['VIES_NUMBER_GB']);
        expect(codes(vies.replace('VHR03/2026    1', 'VHR03/2026    2'))).toEqual(['RECORD_COUNT']);
        expect(validateViesFile(null, expected).map((f) => f.code)).toEqual(['FILE_MISSING']);
    });
});
