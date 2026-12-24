/** Inflect Business P17: what the VAT and VIES builder and the file reader each refuse, by name. Synthetic fixtures. */
import { decodeCp1251, encodeCp1251, fieldText } from '@/lib/erp/vat/cp1251';
import { DEKLAR_LAYOUT, POKUPKI_LAYOUT, PRODAGBI_LAYOUT, VIES_LAYOUTS, type FieldSpec, type TaxFiler } from '@/lib/erp/vat/layouts';
import { buildPackage, DEFAULT_SETTLEMENT, packageInputHash, type PackageInput } from '@/lib/erp/vat/package';
import { entriesOfBox, taxLineProblems, type TaxEntryFacts, type TaxLine } from '@/lib/erp/vat/registers';
import { BG_VAT_RULESET, countryOfVatPrefix, isOtherMemberStateVat, vatPrefixOfCountry } from '@/lib/erp/vat/ruleset';
import { validateVatFiles, validateViesFile } from '@/lib/erp/vat/validate';
import { buildVies, viesNumberProblem } from '@/lib/erp/vat/vies';

const FILER: TaxFiler = {
    vatNumber: 'BG200000001', legalName: 'Синтетика ООД', address: 'София, ул. Примерна 1', submitterId: '8001010000',
    submitterName: 'Иван Примеров Тестов', submitterCity: 'София', submitterPostcode: '1000', submitterAddress: 'ул. Примерна 1', submitterCapacity: 'R',
};
const PERIOD = '2026-03';
const EXPECT = { vatNumber: FILER.vatNumber, periodCode: PERIOD };
const LOCAL = { vatNumber: 'BG200000002', companyNumber: '200000002', legalName: 'Клиент ЕООД', countryCode: 'BG' };
const GERMAN = { vatNumber: 'DE123456789', companyNumber: null, legalName: 'Beispiel GmbH', countryCode: 'DE' };
const FRENCH = { vatNumber: 'FR12345678901', companyNumber: null, legalName: 'Exemple SARL', countryCode: 'FR' };

const line = (taxCode: string, baseMinor: number, vatMinor: number, deduction: TaxLine['deduction'] = null): TaxLine => ({ taxCode, baseMinor, vatMinor, deduction });
let n = 0;
function sale(lines: TaxLine[], over: Partial<TaxEntryFacts> = {}): TaxEntryFacts {
    n += 1;
    return {
        id: `e${n}`, sourceKind: 'SALES_DOCUMENT', sourceId: `d${n}`, register: 'SALES', documentCode: '01', documentNumber: String(n).padStart(10, '0'),
        documentDay: '2026-03-10', taxPointDay: '2026-03-10', originPeriodCode: PERIOD, periodCode: PERIOD, counterparty: LOCAL, subject: 'Услуги', lines, ...over,
    };
}
const bill = (lines: TaxLine[], over: Partial<TaxEntryFacts> = {}) => sale(lines, { sourceKind: 'SUPPLIER_BILL', register: 'PURCHASES', ...over });
const COUNTS: PackageInput['counts'] = { unresolved: [], held: [], blocked: [], excluded: [], outside: [] };
function input(entries: TaxEntryFacts[], over: Partial<PackageInput> = {}): PackageInput {
    return {
        service: 'VAT_RETURN', ruleset: BG_VAT_RULESET, bookId: 'b1', periodCode: PERIOD, currency: 'EUR', filer: FILER, filerRevision: 1, entries, counts: COUNTS,
        ledger: [], reportedElsewhere: [], coefficientBp: null, yearHasPartialCredit: false, settlement: DEFAULT_SETTLEMENT, ...over,
    };
}
const found = (i: PackageInput) => buildPackage(i).findings.map((f) => [f.code, f.severity, f.subject, f.detail]);

describe('what stops a package', () => {
    const plain = () => sale([line('OUT_DOM_20', 1000, 200)], { id: 'a' });

    it('a changed source, a held entry and a blocked one each stop it; a document outside the period only warns', () => {
        const counts: PackageInput['counts'] = {
            ...COUNTS, unresolved: [{ kind: 'SUPPLIER_BILL', id: 's1', why: 'SOURCE_CHANGED' }], held: ['h1'], blocked: [{ id: 'k1', why: 'EVIDENCE_MISSING' }],
            outside: [{ kind: 'LATE_DOCUMENT', id: 'o1', documentNumber: '0000000009' } as PackageInput['counts']['outside'][number]],
        };
        expect(found(input([plain()], { counts }))).toEqual([
            ['SOURCE_CHANGED', 'BLOCKER', 's1', 'SUPPLIER_BILL'], ['ENTRY_HELD', 'BLOCKER', 'h1', null], ['ENTRY_BLOCKED', 'BLOCKER', 'k1', 'EVIDENCE_MISSING'],
            ['LATE_DOCUMENT', 'WARNING', 'o1', '0000000009'],
        ]);
        // Nothing decided yet is not a month with no activity.
        expect(found(input([], { counts: { ...COUNTS, unresolved: [{ kind: 'SALES_DOCUMENT', id: 's2', why: 'NO_DECISION' }] } })).map((f) => f[0])).toEqual(['UNRESOLVED_SOURCE']);
    });

    it('the same document in another month is a second claim, unless its annulment is there too', () => {
        const own = bill([line('IN_DOM_20', 1000, 200, 'FULL')], { id: 'own', documentNumber: '0000000777' });
        const earlier: TaxEntryFacts = { ...own, id: 'earlier', periodCode: '2026-02', originPeriodCode: '2026-02' };
        const annulled: TaxEntryFacts = { ...earlier, id: 'annulled', lines: [line('IN_DOM_20', -1000, -200, 'FULL')] };
        expect(found(input([own], { sameNumberElsewhere: [earlier] }))).toEqual([['DUPLICATE_DOCUMENT', 'BLOCKER', 'own', 'earlier']]);
        expect(found(input([own], { sameNumberElsewhere: [earlier, annulled] }))).toEqual([]);
        // Another supplier may use the same number, and so may the same one on another day.
        const another = { ...earlier, counterparty: { ...LOCAL, vatNumber: null, companyNumber: '300000003' } };
        const unnumbered = { ...earlier, counterparty: { ...LOCAL, vatNumber: null, companyNumber: null } };
        expect(found(input([own], { sameNumberElsewhere: [another, unnumbered, { ...earlier, documentDay: '2025-03-10' }] }))).toEqual([]);
    });

    it('an offset over the tax due, a filer the code page cannot hold and a row of both signs', () => {
        expect(found(input([plain()], { settlement: { ...DEFAULT_SETTLEMENT, offsetMinor: 201 } })).map((f) => f[0])).toContain('OFFSET_TOO_LARGE');
        expect(found(input([plain()], { settlement: { ...DEFAULT_SETTLEMENT, offsetMinor: -1 } })).map((f) => f[0])).toContain('OFFSET_TOO_LARGE');
        expect(buildPackage(input([plain()], { settlement: { ...DEFAULT_SETTLEMENT, offsetMinor: 200 } })).boxes).toMatchObject({ '50': 200, '70': 200, '71': 0 });
        const foreignFiler = buildPackage(input([plain()], { filer: { ...FILER, submitterName: '東 東' } }));
        expect(foreignFiler.findings).toEqual([{ code: 'TEXT_NOT_ENCODABLE', severity: 'BLOCKER', subject: null, detail: '東' }]);
        expect(foreignFiler.files).toEqual([]);
        const mixed = found(input([sale([line('OUT_DOM_20', 1000, 200), line('OUT_DOM_9', -1000, -90)], { id: 'm' })]));
        expect(mixed).toContainEqual(['MIXED_SIGNS', 'BLOCKER', 'm', null]);
        // The reader of the written file sees the same thing, and says where.
        expect(mixed).toContainEqual(['MIXED_SIGNS', 'BLOCKER', 'PRODAGBI', '1']);
    });

    it('a value too long for its field leaves no file, never a cut one', () => {
        const built = buildPackage(input([sale([line('OUT_DOM_20', 1000, 200)], { documentNumber: '1'.repeat(21) })]));
        expect(built.findings).toEqual([{ code: 'FIELD_TOO_LONG', severity: 'BLOCKER', subject: null, detail: '02-05' }]);
        expect(built.files).toEqual([]);
        // Any other failure is not a finding about the return.
        const broken = Object.defineProperty({ ...FILER }, 'legalName', { get: () => { throw new Error('unreadable'); } });
        expect(() => buildPackage(input([plain()], { filer: broken }))).toThrow('unreadable');
    });

    it('an adjustment in December settles the partial credit of the year', () => {
        const at = { documentDay: '2026-12-20', taxPointDay: '2026-12-20', originPeriodCode: '2026-12', periodCode: '2026-12' };
        const december = (entries: TaxEntryFacts[]) => input(entries, { periodCode: '2026-12', yearHasPartialCredit: true });
        expect(found(december([sale([line('OUT_DOM_20', 1000, 200)], at)])).map((f) => f[0])).toEqual(['ANNUAL_ADJUSTMENT_MISSING']);
        const adjustment = bill([line('ADJ_ANNUAL_CREDIT', 0, 500)], { ...at, sourceKind: 'MANUAL', documentCode: '09', counterparty: { ...LOCAL, vatNumber: FILER.vatNumber } });
        const built = buildPackage(december([adjustment]));
        expect(built.findings.map((f) => f.code)).not.toContain('ANNUAL_ADJUSTMENT_MISSING');
        expect(built.boxes).toMatchObject({ '43': 500, '40': 500, '60': 500 });
        expect(entriesOfBox(built.registers, '99')).toEqual([]);
    });

    it('the ledger rows are hashed in one order', () => {
        const row = (journalId: string) => ({ journalId, source: null, entryDate: '2026-03-10', outputMinor: 0, inputMinor: 0 }) as unknown as PackageInput['ledger'][number];
        const ab = input([plain()], { ledger: [row('a'), row('b')] });
        expect(packageInputHash(ab)).toBe(packageInputHash({ ...ab, ledger: [row('b'), row('a')] }));
        expect(packageInputHash(ab)).not.toBe(packageInputHash({ ...ab, ledger: [row('a')] }));
    });
});

describe('one line against its code', () => {
    const sales = { taxPointDay: '2026-03-10', documentCode: '01', register: 'SALES' as const, vatNumber: null };
    it('names the wrong register, the wrong document, tax where none is due and a deduction nobody asked for', () => {
        const check = (l: TaxLine, at: Partial<typeof sales> = {}) => taxLineProblems(BG_VAT_RULESET, l, { ...sales, ...at });
        expect(check(line('IN_DOM_20', 1000, 200, 'FULL'))).toEqual(['WRONG_REGISTER']);
        expect(check(line('OUT_DOM_20', 1000, 200), { documentCode: '99' })).toEqual(['DOCUMENT_CODE_NOT_ALLOWED']);
        expect(check(line('OUT_EU_SERVICE', 1000, 200), { vatNumber: 'DE123456789' } as never)).toEqual(['TAX_NOT_EXPECTED']);
        expect(check(line('OUT_DOM_20', 1000, 200, 'FULL'))).toEqual(['DEDUCTION_NOT_EXPECTED']);
        expect(check(line('OUT_VOIDED', 0, 1))).toContain('BASE_NOT_EXPECTED');
        expect(taxLineProblems(BG_VAT_RULESET, line('ADJ_ANNUAL_CREDIT', 5, 500), { ...sales, register: 'PURCHASES' } as never)).toContain('BASE_NOT_EXPECTED');
    });
    it('a code of no ruleset is a finding and enters no register', () => {
        const built = buildPackage(input([sale([line('NOPE', 1000, 200)], { id: 'x' })]));
        expect(built.findings).toContainEqual({ code: 'CODE_NOT_IN_FORCE', severity: 'BLOCKER', subject: 'x', detail: 'NOPE' });
        expect(built.boxes).toMatchObject({ '01': 0, '20': 0 });
        expect(built.vies.rows).toEqual([]);
    });
});

describe('the VIES statement', () => {
    const goods = (base: number, over: Partial<TaxEntryFacts> = {}) => sale([line('OUT_EU_GOODS', base, 0)], { counterparty: GERMAN, ...over });

    it('one row per customer and period, goods apart from services, in one order', () => {
        const both = sale([line('OUT_EU_GOODS', 300, 0), line('OUT_EU_SERVICE', 40, 0)], { id: 'z', counterparty: GERMAN });
        const late = goods(7, { id: 'late', originPeriodCode: '2026-01' });
        const statement = buildVies(BG_VAT_RULESET, PERIOD, [sale([line('OUT_EU_GOODS', 5, 0)], { id: 'f', counterparty: FRENCH }), both, goods(100, { id: 'a' }), late]);
        expect(statement.rows.map((r) => [r.row, r.vatNumber, r.goodsMinor, r.servicesMinor, r.originPeriodCode, r.entryIds])).toEqual([
            [1, 'DE123456789', 400, 40, null, ['a', 'z']], [2, 'DE123456789', 7, 0, '2026-01', ['late']], [3, 'FR12345678901', 5, 0, null, ['f']],
        ]);
        expect(statement).toMatchObject({ goodsMinor: 412, servicesMinor: 40, totalMinor: 452, withoutNumber: [] });
        const built = buildPackage(input([late], { service: 'VIES_RETURN' }));
        expect(built.findings).toEqual([{ code: 'VIES_CORRECTS_EARLIER_PERIOD', severity: 'WARNING', subject: null, detail: null }]);
        expect(decodeCp1251(built.files[0].bytes)).toContain('01/2026\r\n');
    });

    it('a customer whose figures cancel out has no row, and a customer with no number is named once', () => {
        expect(buildVies(BG_VAT_RULESET, PERIOD, [goods(100), goods(-100, { documentCode: '03' })]).rows).toEqual([]);
        const nameless = sale([line('OUT_EU_GOODS', 5, 0), line('OUT_EU_SERVICE', 5, 0)], { id: 'nameless', counterparty: { ...GERMAN, vatNumber: null } });
        expect(buildVies(BG_VAT_RULESET, PERIOD, [nameless])).toMatchObject({ rows: [], withoutNumber: ['nameless'] });
        expect(found(input([nameless], { service: 'VIES_RETURN' }))).toContainEqual(['VIES_NUMBER_MISSING', 'BLOCKER', 'nameless', null]);
    });

    it('British and Northern Irish numbers follow the period the supply belongs to', () => {
        const row = (vatNumber: string, servicesMinor = 0, originPeriodCode: string | null = null) => viesNumberProblem({ vatNumber, servicesMinor, originPeriodCode }, PERIOD);
        expect(row('GB123456789')).toBe('VIES_NUMBER_GB');
        expect(row('GB123456789', 0, '2020-12')).toBeNull();
        expect(row('XI123456789')).toBeNull();
        expect(row('XI123456789', 100)).toBe('VIES_XI_SERVICES');
        expect(row('XI123456789', 0, '2020-12')).toBe('VIES_NUMBER_XI');
        const irish = { ...GERMAN, vatNumber: 'XI123456789', countryCode: 'GB' };
        expect(found(input([sale([line('OUT_EU_SERVICE', 100, 0)], { id: 'xi', counterparty: irish })]))).toContainEqual(['VIES_XI_SERVICES', 'BLOCKER', 'xi', 'XI123456789']);
    });

    it('Greece and Northern Ireland have a prefix of their own', () => {
        expect([vatPrefixOfCountry('GR'), vatPrefixOfCountry('DE'), countryOfVatPrefix('EL'), countryOfVatPrefix('XI'), countryOfVatPrefix('DE')]).toEqual(['EL', 'DE', 'GR', 'GB', 'DE']);
        expect([isOtherMemberStateVat(null), isOtherMemberStateVat('US123456789'), isOtherMemberStateVat('EL123456789')]).toEqual([false, false, true]);
    });
});

describe('the code page', () => {
    it('writes a twin for a character it lacks, a question mark for one with none, and never encodes the unknown', () => {
        expect(fieldText('А\u2011Б\tВ')).toBe('А-Б В');
        expect(fieldText('東 А')).toBe('? А');
        expect(() => encodeCp1251('А東')).toThrow(RangeError);
    });
});

/** One field of one record, replaced in place. */
function edited(text: string, layout: readonly FieldSpec[], code: string, value: string, record = 0): string {
    let at = 0;
    for (const spec of layout) {
        if (spec.code === code) {
            const lines = text.split('\r\n');
            const right = ['AMOUNT', 'INTEGER', 'RATIO'].includes(spec.kind);
            lines[record] = lines[record].slice(0, at) + (right ? value.padStart(spec.length) : value.padEnd(spec.length)) + lines[record].slice(at + spec.length);
            return lines.join('\r\n');
        }
        at += spec.length;
    }
    throw new Error(`no field ${code}`);
}

describe('reading the VAT files back', () => {
    const LAYOUTS = { DEKLAR: DEKLAR_LAYOUT, PRODAGBI: PRODAGBI_LAYOUT, POKUPKI: POKUPKI_LAYOUT };
    type Kind = keyof typeof LAYOUTS;
    const built = buildPackage(input([sale([line('OUT_DOM_20', 40000, 8000)]), bill([line('IN_DOM_20', 15000, 3000, 'FULL')])]));
    const texts = Object.fromEntries(built.files.map((f) => [f.kind, decodeCp1251(f.bytes)])) as Record<Kind, string>;
    const read = (over: Partial<Record<Kind, string>>) => {
        const t = { ...texts, ...over };
        return validateVatFiles({ DEKLAR: encodeCp1251(t.DEKLAR), PRODAGBI: encodeCp1251(t.PRODAGBI), POKUPKI: encodeCp1251(t.POKUPKI) }, EXPECT);
    };
    const withField = (kind: Kind, code: string, value: string) => read({ [kind]: edited(texts[kind], LAYOUTS[kind], code, value) }).map((f) => [f.code, f.file, f.field]);

    it.each<[Kind, string, string, string]>([
        ['PRODAGBI', '02-03', '7', 'ROW_NUMBERING'], ['PRODAGBI', '02-04', '77', 'DOCUMENT_CODE'], ['PRODAGBI', '02-08', '', 'IDENTIFIER_WITHOUT_NAME'],
        ['PRODAGBI', '02-10', '1.00', 'ROW_TOTAL'], ['PRODAGBI', '02-20', '1.00', 'ROW_TOTAL'], ['PRODAGBI', '02-05', '', 'FIELD_EMPTY'],
        ['PRODAGBI', '02-06', '31.03.2026', 'FIELD_FORMAT'], ['POKUPKI', '03-04', '2', 'ROW_NUMBERING'],
        ['DEKLAR', '00-05', '2', 'RECORD_COUNT'], ['DEKLAR', '00-06', '0', 'RECORD_COUNT'], ['DEKLAR', '01-50', '49.00', 'BOX_FORMULA'],
        ['DEKLAR', '01-60', '1.00', 'BOX_FORMULA'], ['DEKLAR', '01-33', 'x', 'FIELD_FORMAT'],
    ])('%s field %s written as "%s" is %s', (kind, code, value, expected) => {
        expect(withField(kind, code, value)).toContainEqual([expected, kind, code]);
    });

    it('a row of both signs, a total that is not a number and a minus zero', () => {
        expect(withField('PRODAGBI', '02-12', '-1.00')).toContainEqual(['MIXED_SIGNS', 'PRODAGBI', null]);
        expect(withField('PRODAGBI', '02-11', 'abc').map((f) => f[0])).toEqual(expect.arrayContaining(['FIELD_FORMAT', 'ROW_TOTAL']));
    });

    it('a return of two records, or one of the wrong length, is read no further', () => {
        expect(read({ DEKLAR: texts.DEKLAR + texts.DEKLAR }).map((f) => [f.code, f.record])).toEqual([['RECORD_COUNT', null]]);
        expect(read({ DEKLAR: `x${texts.DEKLAR}` }).map((f) => [f.code, f.record])).toEqual([['RECORD_LENGTH', 1]]);
        expect(validateVatFiles({ DEKLAR: null, PRODAGBI: null, POKUPKI: null }, EXPECT).map((f) => [f.code, f.file])).toEqual([
            ['FILE_MISSING', 'DEKLAR'], ['FILE_MISSING', 'PRODAGBI'], ['FILE_MISSING', 'POKUPKI'],
        ]);
    });

    it('a filer whose number is not Bulgarian is refused even where the caller expects it', () => {
        const other = Object.fromEntries((Object.keys(LAYOUTS) as Kind[]).map((k) => [k, encodeCp1251(texts[k].replaceAll(FILER.vatNumber, 'DE123456789'))])) as Record<Kind, Uint8Array>;
        expect(validateVatFiles(other, { ...EXPECT, vatNumber: 'DE123456789' }).map((f) => [f.code, f.file])).toEqual([['FILER_NUMBER', 'DEKLAR']]);
    });
});

describe('reading the VIES file back', () => {
    const vies = decodeCp1251(buildPackage(input([sale([line('OUT_EU_GOODS', 50000, 0)], { counterparty: GERMAN })], { service: 'VIES_RETURN' })).files[0].bytes);
    const read = (t: string) => validateViesFile(encodeCp1251(t), EXPECT).map((f) => [f.code, f.record, f.field]);

    it('names each field that does not hold', () => {
        expect(read(vies)).toEqual([]);
        expect(read(edited(vies, VIES_LAYOUTS.VHR, 'VHR.2', '04/2026'))).toEqual([['PERIOD_MISMATCH', 1, 'VHR.2']]);
        expect(read(edited(vies, VIES_LAYOUTS.VDR, 'VDR.7', 'Q', 1))).toEqual([['FIELD_FORMAT', 2, 'VDR.7']]);
        expect(read(edited(vies, VIES_LAYOUTS.VTR, 'VTR.2', 'BG200000009', 2))).toEqual([['FILER_NUMBER', 3, 'VTR.2']]);
        expect(read(edited(vies, VIES_LAYOUTS.TTR, 'TTR.3', '1.00', 3))).toEqual([['VIES_TOTAL', 4, 'TTR.3']]);
        expect(read(edited(vies, VIES_LAYOUTS.VIR, 'VIR.2', '9', 4))).toEqual([['ROW_NUMBERING', 5, 'VIR.2']]);
        const british = edited(vies, VIES_LAYOUTS.VIR, 'VIR.3', 'GB123456789', 4);
        expect(read(british)).toEqual([['VIES_NUMBER_GB', 5, 'VIR.3']]);
        // For a supply of 2020 the number stood; its shape is still no member state's today.
        expect(read(edited(british, VIES_LAYOUTS.VIR, 'VIR.7', '12/2020', 4))).toEqual([['VIES_NUMBER_SHAPE', 5, 'VIR.3']]);
    });

    it('records out of order, too few of them, a short one and an empty file', () => {
        const [vhr, vdr, vtr, ttr, vir] = vies.split('\r\n');
        const file = (...records: string[]) => records.map((r) => `${r}\r\n`).join('');
        expect(read(file(vhr, vtr, vdr, ttr, vir)).map((f) => f[0])).toEqual(['RECORD_ORDER', 'RECORD_ORDER']);
        expect(read(file(vhr)).map((f) => f[0])).toEqual(['RECORD_COUNT', 'RECORD_COUNT']);
        expect(read(file(vhr, vdr, vtr, ttr, vir.slice(0, -1))).map((f) => f[0])).toContain('RECORD_LENGTH');
        expect(read('').map((f) => f[0])).toEqual(['FILE_MISSING']);
        expect(read(vies.slice(0, -2)).map((f) => f[0])).toEqual(['FILE_LINE_ENDING']);
    });
});
