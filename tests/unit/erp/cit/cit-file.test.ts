/** НАП's file for the yearly corporate tax return, from the layout it published (Inflect Business P35.2). */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { blankCompany, companyFieldWord, companyInput, companyToCheck } from '@/app/t/[tenantSlug]/(app)/erp/filings/corporate-tax/company-form';
import { checkCitProfile, maskedCitProfile, withStoredNumbers, type CitProfile } from '@/lib/erp/cit/profile';
import { citReturnXml, type CitReturnInput } from '@/lib/erp/cit/xml/return';
import { DEC92_2025 } from '@/lib/erp/cit/xml/schema-2025.generated';
import { writeDec92 } from '@/lib/erp/cit/xml/writer';
import { dec92Tree, DEC92_PARTS, printDec92Tree } from '@/lib/erp/cit/xml/xsd-tree';
import { compute, FACTS, rulesOf, text } from './cit-support';

const PROFILE: CitProfile = {
    companyName: 'Фиктивна & Ко ЕООД', entityKind: 'NON_FINANCIAL', address: { region: 'София', municipality: 'Столична', city: 'София', street: 'ул. Примерна 1', postalCode: '1000' },
    representatives: [{ name: 'Лице Първо', personalNumber: '12345678' }], accountant: { kind: 'FIRM', name: 'Счетоводство ООД', companyNumber: '175074752' },
    activityCode: '62100', activityName: 'Компютърно програмиране', hasPlaceAbroad: false, hasIncomeAbroad: false, refund: null,
};
const input = (change: Partial<CitReturnInput> = {}): CitReturnInput => ({
    ruleset: rulesOf(2025), taxpayerId: '175074752', profile: PROFILE, facts: FACTS, computation: compute({ year: 2025, result: 100_000 }),
    activityReport: { reportId: 'r', incomingNumber: 'НСИ-1', filedOn: '2026-06-15', toCorrect: false }, statutoryCorrection: false, ...change,
});
const held = (xml: string, name: string) => xml.match(new RegExp(`<${name}>([^<]*)</${name}>`))?.[1];

describe('the layout', () => {
    it('is the published schema and nothing typed by hand', () => {
        const file = 'dec92_2025_public.xsd';
        const bytes = readFileSync(`tests/fixtures/erp-cit/${file}`);
        const printed = printDec92Tree(dec92Tree(new TextDecoder('windows-1251').decode(bytes), DEC92_PARTS), {
            file, sha256: createHash('sha256').update(bytes).digest('hex'), constant: 'DEC92_2025',
        });
        expect(readFileSync('src/lib/erp/cit/xml/schema-2025.generated.ts', 'utf8')).toBe(printed);
    });
    it('refuses a schema that is not well-formed', () => {
        expect(() => dec92Tree('<xs:schema>', DEC92_PARTS)).toThrow();
    });
});

describe('the writer', () => {
    it('names what is missing, unknown or the wrong shape by its path', () => {
        const codes = writeDec92(DEC92_2025, { part13: { part1: { decyear: '20255', nothing: 'x' }, part2: 'x' } }, 'n').problems.map((p) => `${p.path} ${p.code}`);
        expect(codes).toEqual(expect.arrayContaining(['part13.part1.nothing UNKNOWN', 'part13.part2 SHAPE', 'part13.part3 MISSING', 'part4 MISSING']));
        expect(codes.some((c) => c.startsWith('part13.part1.decyear '))).toBe(true);
    });
});

describe('the return', () => {
    it('writes a year in НАП\'s own layout with nothing left to fix', () => {
        const file = citReturnXml(input());
        expect(file).toMatchObject({ problems: [], layoutYear: 2025, rehearsal: false });
        expect(file.xml).toContain('<regfullname>Фиктивна &amp; Ко ЕООД</regfullname>');
        expect(held(file.xml, 'finnum')).toBe('НСИ-1/15.06.2026');
        expect(file.xml).not.toContain('<part8>');
    });
    it('marks a year whose form is not out as a rehearsal', () => {
        const file = citReturnXml(input({ ruleset: rulesOf(2026), computation: compute({ year: 2026, result: 100_000 }) }));
        expect(file).toMatchObject({ problems: [], rehearsal: true });
        expect(file.xml).toContain('Не се подава');
    });
    it('carries the taxes on expenses on their own part', () => {
        const { xml, problems } = citReturnXml(input({ computation: compute({ year: 2025, result: 1000, expenses: [['REPRESENTATION', 2000, 0], ['PRIVATE_USE', 1000, 0]] }) }));
        expect(problems).toEqual([]);
        expect(xml.replace(/\s+/g, '')).toContain('<part8><index1><taxbase>2000.00</taxbase><tax>200.00</tax></index1><index3><taxbase>1000.00</taxbase><tax>30.00</tax></index3></part8>');
        expect(held(xml, 'istax')).toBe('true');
    });
    it('says that no report was owed when none was filed', () => {
        const { xml } = citReturnXml(input({ activityReport: null }));
        expect([held(xml, 'isnoobligation'), held(xml, 'finnum')]).toEqual(['true', undefined]);
    });
    it('marks the one correction after the deadline', () => {
        expect(held(citReturnXml(input({ statutoryCorrection: true })).xml, 'isterminate75')).toBe('true');
        expect(held(citReturnXml(input()).xml, 'isterminate75')).toBeUndefined();
    });
    it('asks a set-off in euro and a refund with its account', () => {
        // 10,000 of advances over a tax of 1,000, in a year kept in leva.
        const over = compute({ year: 2025, result: 10_000, advances: [['2025-04', 10_000]], facts: { advanceRegime: 'QUARTERLY' } });
        expect(over.balanceMinor).toBe(text(-9000));
        const offset = citReturnXml(input({ computation: over, facts: { ...FACTS, advanceRegime: 'QUARTERLY', overpaidUse: 'OFFSET' } }));
        expect([held(offset.xml, 'index2021'), offset.problems]).toEqual(['4601.63', []]);
        const refund = citReturnXml(input({
            computation: over, facts: { ...FACTS, advanceRegime: 'QUARTERLY', overpaidUse: 'REFUND' }, profile: { ...PROFILE, refund: { bankName: 'Банка', iban: 'BG80BNBG96611020345678', bic: 'BNBGBGSD' } },
        }));
        expect([held(refund.xml, 'bankiban'), held(refund.xml, 'isindex2620'), refund.problems]).toEqual(['BG80BNBG96611020345678', 'true', []]);
    });
    it('writes a loss year and a year with no activity', () => {
        for (const computation of [compute({ year: 2025, income: 1000, result: -5000 }), compute({ year: 2025, income: 0, result: 0, facts: { activity: 'NONE' } })]) {
            expect(citReturnXml(input({ computation })).problems).toEqual([]);
        }
    });
});

describe('what the return asks about the company', () => {
    it('is taken when every part is right', () => {
        expect(checkCitProfile(PROFILE)).toEqual({ ok: true, value: PROFILE });
    });
    it.each([
        [{ companyName: ' ' }, 'companyName', 'REQUIRED'],
        [{ entityKind: 'SHOP' }, 'entityKind', 'NOT_VALID'],
        [{ representatives: [] }, 'representatives', 'REQUIRED'],
        [{ representatives: [{ name: 'Лице', personalNumber: '0041010003' }] }, 'representatives.0.personalNumber', 'NOT_VALID'],
        [{ accountant: { kind: 'FIRM', name: 'X', companyNumber: '175074753' } }, 'accountant.companyNumber', 'NOT_VALID'],
        [{ activityCode: '6' }, 'activityCode', 'NOT_VALID'],
        [{ address: { ...PROFILE.address, postalCode: '10' } }, 'address.postalCode', 'NOT_VALID'],
        [{ refund: { bankName: 'Банка', iban: 'BG00', bic: 'BNBGBGSD' } }, 'refund.iban', 'NOT_VALID'],
    ])('names the field of %j', (change, field, code) => {
        expect(checkCitProfile({ ...PROFILE, ...change })).toMatchObject({ problem: { field, code } });
    });
    it('never shows a personal number, and takes a masked one back only for the same person', () => {
        const stored: CitProfile = { ...PROFILE, accountant: { kind: 'PERSON', name: 'Лице Второ', personalNumber: '87654321', tie: 'CONTRACT' } };
        const masked = maskedCitProfile(stored);
        expect(JSON.stringify(masked)).not.toMatch(/12345678|87654321/);
        expect(withStoredNumbers(masked, stored)).toEqual(stored);
        const renamed = { ...masked, representatives: [{ name: 'Друг Човек', personalNumber: '******5678' }] };
        expect(checkCitProfile(withStoredNumbers(renamed, stored))).toMatchObject({ problem: { field: 'representatives.0.personalNumber' } });
    });
    it('is typed and sent as it is stored', () => {
        const form = blankCompany(maskedCitProfile(PROFILE), 'x');
        expect(companyInput(form).representatives[0].personalNumber).toBe('******5678');
        expect(checkCitProfile(companyToCheck(form)).ok).toBe(true);
        expect(blankCompany(null, 'Моята фирма').companyName).toBe('Моята фирма');
        expect(['accountant.name', 'representatives.0.name', 'refund.iban', 'x.y'].map(companyFieldWord)).toEqual(['accountantName', 'personName', 'iban', 'generic']);
    });
});
