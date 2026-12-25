/**
 * The plain rules under a SAF-T file (Inflect Business P19): what is written
 * and how, who a counterparty is, which schema a day follows, what a file is
 * called, and what each of the company's own codes may be set to.
 */
import { SaftFindings } from '@/app-layer/usecases/erp/saft/findings';
import { saftPacketService } from '@/app-layer/usecases/erp/saft/packet';
import { saftFileName } from '@/lib/erp/saft/file-names';
import {
    identifierProblem, isBulgarianCompanyNumber, isBulgarianForeignerNumber, isBulgarianPersonNumber, ownSaftId, saftPartyId, saftPartyPair, type SaftPartyFacts,
} from '@/lib/erp/saft/identification';
import { SAFT_VAT_KEYS, accountTypeOf, isSaftTarget, saftMappingDetail, saftVatKey, suggestSaftMapping } from '@/lib/erp/saft/mappings';
import { isCombinedNomenclatureCode } from '@/lib/erp/saft/codes-commodities.server';
import { saftUnitName } from '@/lib/erp/saft/codes-units.server';
import { previousPeriodOf } from '@/lib/erp/saft/months';
import { checkSaftParty, checkSaftProfile, saftIbanValid } from '@/lib/erp/saft/profile-rules';
import { SAFT_RULES, freeCorrectionEnds, saftCoversPeriod, saftSchemaOn } from '@/lib/erp/saft/rules';
import { SaftXmlWriter, moneyText, quantityText } from '@/lib/erp/saft/xml-writer';
import { address, saftProfile } from '../../helpers/erp-saft-files';

describe('the writer', () => {
    const written = (act: (w: SaftXmlWriter) => void) => { const w = new SaftXmlWriter(); act(w); return { text: w.take().trimEnd(), problems: w.problems() }; };

    it('escapes what XML reserves, and never lets a refused character through', () => {
        expect(written((w) => w.text('Name', 'A & B <"C\'>', 70))).toEqual({ text: '<nsSAFT:Name>A &amp; B &lt;&quot;C&apos;&gt;</nsSAFT:Name>', problems: [] });
        for (const bad of ['a\u0000b', 'a\u001Fb', 'a\uFFFFb', 'a\uD83Db', 'a\uDE00b']) {
            expect(written((w) => w.text('Name', bad, 70))).toEqual({ text: '<nsSAFT:Name>ab</nsSAFT:Name>', problems: [{ code: 'ILLEGAL_CHARACTER', element: 'Name' }] });
        }
    });

    it('cuts a long text by letters, not by halves of one, and says so', () => {
        expect(written((w) => w.text('Name', 'ab😀d', 3))).toEqual({ text: '<nsSAFT:Name>ab😀</nsSAFT:Name>', problems: [{ code: 'TEXT_TOO_LONG', element: 'Name' }] });
        expect(written((w) => w.text('Name', ' a \n\t b ', 3)).problems).toEqual([]);
        expect(written((w) => w.text('Name', '   ', 3)).problems).toEqual([{ code: 'TEXT_EMPTY', element: 'Name' }]);
    });

    it('writes money with two decimals and a quantity with only those it has', () => {
        expect([0, 5, -5, 123450, BigInt('9007199254740993')].map(moneyText)).toEqual(['0.00', '0.05', '-0.05', '1234.50', '90071992547409.93']);
        expect(['0', '1500000', '-1', '1000000'].map((n) => quantityText(BigInt(n)))).toEqual(['0', '1.5', '-0.000001', '1']);
    });

    it('continues a piece where the last one stopped, and reports an element closed out of turn', () => {
        const first = new SaftXmlWriter().open('A').open('B');
        const second = new SaftXmlWriter(first.openElements()).close('B').close('A');
        expect(second.problems()).toEqual([]);
        expect(new SaftXmlWriter(first.openElements()).close('A').problems()).toEqual([{ code: 'NESTING', element: 'A' }]);
    });
});

describe('who a counterparty is', () => {
    const party = (over: Partial<SaftPartyFacts> = {}): SaftPartyFacts => ({
        partyKind: 'CUSTOMER', partyNumber: 7, isPerson: false, countryCode: 'BG', vatNumbers: [], companyNumbers: [], identifier: null, ...over,
    });
    const idOf = (over: Partial<SaftPartyFacts>) => { const x = saftPartyId(party(over)); return x.ok ? x.id : x.code; };
    const vat = (countryCode: string, number: string) => ({ vatNumbers: [{ countryCode, number }] });

    it('checks the digits of each Bulgarian number', () => {
        // Made-up numbers; the second needs the second row of weights.
        expect(['999999995', '200000803', '9999999950000'].map(isBulgarianCompanyNumber)).toEqual([true, true, false]);
        expect(isBulgarianCompanyNumber('999999994')).toBe(false);
        expect([isBulgarianPersonNumber('0041010002'), isBulgarianPersonNumber('0041010003')]).toEqual([true, false]);
        expect([isBulgarianForeignerNumber('1000000001'), isBulgarianForeignerNumber('1000000002')]).toEqual([true, false]);
    });

    it('writes the prefix of the kind of number it has', () => {
        expect(idOf({ companyNumbers: [{ countryCode: 'BG', number: '200000803' }] })).toBe('10200000803');
        expect(idOf(vat('BG', 'BG200000803'))).toBe('10200000803');
        expect(idOf(vat('BG', '0041010002'))).toBe('130041010002');
        expect(idOf({ countryCode: 'DE', ...vat('DE', '123456788') })).toBe('11DE123456788');
        expect(idOf({ countryCode: 'GR', ...vat('GR', 'EL123456783') })).toBe('11EL123456783');
        expect(idOf({ countryCode: 'US', ...vat('US', '12-345.67') })).toBe('12US1234567');
        expect(idOf({ countryCode: 'DE' })).toBe('14DEC7');
        expect(idOf({ isPerson: true, partyKind: 'SUPPLIER' })).toBe('15S7');
        expect(idOf({ identifier: { kind: 'NRA_NUMBER', value: '3070000001' } })).toBe('163070000001');
    });

    it('asks for what is missing or wrong instead of using our own number', () => {
        expect(idOf({})).toBe('PARTY_NUMBER_MISSING');
        expect(idOf({ companyNumbers: [{ countryCode: 'BG', number: '200000804' }] })).toBe('PARTY_NUMBER_INVALID');
        expect(idOf({ countryCode: 'DE', ...vat('DE', '12') })).toBe('PARTY_NUMBER_INVALID');
        expect(idOf({ countryCode: 'ZZ' })).toBe('PARTY_COUNTRY_UNKNOWN');
        // A German number of a company established in Bulgaria does not say who it is here.
        expect(idOf(vat('DE', '123456788'))).toBe('PARTY_NUMBER_MISSING');
    });

    it('takes a stated number only for the country it can belong to', () => {
        expect(identifierProblem('DE', { kind: 'COMPANY_BG', value: '200000803' })).toBe('COUNTRY');
        expect(identifierProblem('US', { kind: 'VAT_EU', value: 'DE123456788' })).toBe('COUNTRY');
        expect(identifierProblem('DE', { kind: 'NUMBER_ABROAD', value: 'HRB1' })).toBe('COUNTRY');
        expect(identifierProblem('BG', { kind: 'OWN_CODE', value: 'X' })).toBe('VALUE');
        expect(identifierProblem('BG', { kind: 'PERSON_BG', value: '0041010003' })).toBe('VALUE');
    });

    it('writes 0 for the side a line has not, and the company itself when it has neither or both', () => {
        const own = ownSaftId('999999995');
        expect(saftPartyPair(own, 'C', null)).toEqual({ customerId: 'C', supplierId: '0' });
        expect(saftPartyPair(own, null, 'S')).toEqual({ customerId: '0', supplierId: 'S' });
        expect([saftPartyPair(own, null, null), saftPartyPair(own, 'C', 'S')]).toEqual([{ customerId: own, supplierId: own }, { customerId: own, supplierId: own }]);
    });
});

describe('days and names', () => {
    it('follow the schema of the day a file is filed', () => {
        expect(['2026-03-31', '2026-04-01', '2026-10-31', '2026-11-01', '2030-01-01'].map((d) => saftSchemaOn(d)?.auditFileVersion ?? null)).toEqual([null, '1.0.2', '1.0.2', '1.0.3', '1.0.3']);
        expect(SAFT_RULES.reviewStatus).toBe('NOT_REVIEWED');
    });

    it('begin with the first period of each kind', () => {
        expect(['2025-12', '2026-01', '2025', '2026', '2026-06-30..2026-07-31', '2026-07-01..2026-07-31'].map(saftCoversPeriod)).toEqual([false, true, false, true, false, true]);
        expect([previousPeriodOf('2026-01'), previousPeriodOf('2026-10')]).toEqual(['2025-12', '2026-09']);
    });

    it('keep a first year open to the end of February, and a later one six months', () => {
        // 28 February 2027 is a Sunday.
        expect(freeCorrectionEnds('2026-05')).toBe('2027-03-01');
        expect(freeCorrectionEnds('2031-03')).toBe('2031-09-30');
        const basis = (label: string, today: string) => saftPacketService.correctionBasis(label, today, 0);
        expect(basis('2026-05', '2026-06-10')).toBe('REPLACE_BEFORE_DEADLINE');
        expect([basis('2026-05', '2027-03-01'), basis('2026-05', '2027-03-02')]).toEqual(['STATUTORY_CORRECTION', 'WRITTEN_NOTICE']);
        expect(basis('2026', '2028-01-10')).toBe('WRITTEN_NOTICE');
    });

    it('name a file as the portal expects', () => {
        expect(['2026-02', '2026', '2026-07-01..2026-07-15'].map((l) => saftFileName('999999995', l))).toEqual(['999999995_02_2026.xml', '999999995_2026.xml', '999999995_01_07_2026_15_07_2026.xml']);
        expect(saftFileName('9999999950001', '2026')).toBe('999999995_2026.xml');
    });
});

describe('the codes', () => {
    const isSaftUnit = (code: string) => saftUnitName(code) !== null;
    const books = { isUnit: isSaftUnit, isCommodity: isCombinedNomenclatureCode };
    const account = (key: string, controlKind = 'NONE', nature = 'DEBIT') => ({ kind: 'ACCOUNT' as const, key, label: key, nature, controlKind });

    it('are suggested by the same number, its parent or what the account controls, and otherwise not', () => {
        expect(suggestSaftMapping(account('503'), isSaftUnit)).toMatchObject({ targetCode: '503', reason: 'SAME_CODE' });
        expect(suggestSaftMapping(account('4110012', 'RECEIVABLE'), isSaftUnit)).toMatchObject({ targetCode: '411', reason: 'PARENT_CODE' });
        expect(suggestSaftMapping(account('RECV', 'RECEIVABLE'), isSaftUnit)).toMatchObject({ targetCode: '411', reason: 'CONTROL_ACCOUNT' });
        expect(suggestSaftMapping(account('X9'), isSaftUnit)).toBeNull();
        expect(suggestSaftMapping({ kind: 'ITEM_COMMODITY', key: 'P', label: 'P', itemKind: 'GOODS' }, isSaftUnit)).toBeNull();
        expect(suggestSaftMapping({ kind: 'UNIT', key: 'БР.', label: 'брой' }, isSaftUnit)).toMatchObject({ targetCode: 'H87' });
    });

    it('that are suggested are all in the list they are set from', () => {
        for (const key of SAFT_VAT_KEYS) expect([key, isSaftTarget('VAT_TREATMENT', suggestSaftMapping({ kind: 'VAT_TREATMENT', key, label: key }, isSaftUnit)?.targetCode ?? '', books)]).toEqual([key, true]);
        for (const key of ['бр', 'кг', 'л', 'м2', 'м3', 'час', 'ден', 'месец', 'комплект', 'км', 'т', 'г']) {
            expect([key, isSaftUnit(suggestSaftMapping({ kind: 'UNIT', key, label: key }, isSaftUnit)?.targetCode ?? '')]).toEqual([key, true]);
        }
        expect(isSaftTarget('ACCOUNT', '9999999', books)).toBe(false);
    });

    it('name a purchase by how much of its tax is deducted, and default to none of it', () => {
        expect([saftVatKey('IN_DOM_20', 'FULL'), saftVatKey('IN_DOM_20', null), saftVatKey('IN_NO_VAT', 'FULL'), saftVatKey('OUT_DOM_20', null)]).toEqual(['IN_DOM_20:FULL', 'IN_DOM_20:NONE', 'IN_NO_VAT', 'OUT_DOM_20']);
    });

    it('carry a detail only of their own kind', () => {
        expect(saftMappingDetail('ACCOUNT', { accountType: 'Passive' })).toEqual({ accountType: 'Passive' });
        expect(saftMappingDetail('ACCOUNT', { valuationClass: 'Материални' })).toBe(false);
        expect(saftMappingDetail('ASSET_CATEGORY', null)).toBe(false);
        expect(saftMappingDetail('UNIT', null)).toBeNull();
        expect([accountTypeOf(account('411', 'RECEIVABLE'), null), accountTypeOf(account('101', 'NONE', 'CREDIT'), null), accountTypeOf(account('411', 'RECEIVABLE'), { accountType: 'Active' })]).toEqual(['Bifunctional', 'Passive', 'Active']);
    });
});

describe('what a person states', () => {
    const problem = (r: ReturnType<typeof checkSaftProfile> | ReturnType<typeof checkSaftParty>) => (r.ok ? null : `${r.problem.field} ${r.problem.code}`);

    it('is refused by its field', () => {
        expect(problem(checkSaftProfile(saftProfile()))).toBeNull();
        expect(problem(checkSaftProfile(saftProfile({ companyName: 'х'.repeat(71) })))).toBe('companyName TOO_LONG');
        expect(problem(checkSaftProfile(saftProfile({ ibans: ['BG80BNBG96611020345679'] })))).toBe('ibans.0 NOT_VALID');
        expect(problem(checkSaftProfile(saftProfile({ groupPosition: 3 })))).toBe('parents REQUIRED');
        expect(problem(checkSaftParty('DE', { address: address(), identifier: { kind: 'FROM_RECORD', value: null } }))).toBeNull();
        expect(problem(checkSaftParty('BG', { address: { ...address(), region: 'BG-99' }, identifier: { kind: 'FROM_RECORD', value: null } }))).toBe('address.region NOT_VALID');
        // The published example of a Bulgarian account number.
        expect(saftIbanValid('BG80BNBG96611020345678')).toBe(true);
    });
});

describe('the findings', () => {
    it('name the first of each kind once and count the rest', () => {
        const f = new SaftFindings({}, 2);
        for (const x of ['a', 'a', 'b', 'c', 'd']) f.block('ACCOUNT_UNMAPPED', x);
        expect(f.list()).toEqual([
            { code: 'ACCOUNT_UNMAPPED', severity: 'BLOCKER', subject: 'a' }, { code: 'ACCOUNT_UNMAPPED', severity: 'BLOCKER', subject: 'b' },
            { code: 'ACCOUNT_UNMAPPED', severity: 'BLOCKER', values: { more: '2' } },
        ]);
        expect(new SaftFindings(f.state(), 2).blocked()).toBe(true);
    });
});
