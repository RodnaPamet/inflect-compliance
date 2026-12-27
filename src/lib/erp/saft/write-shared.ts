/**
 * The header and the structures more than one kind of SAF-T file uses
 * (Inflect Business P19). Pure: the same records give the same characters.
 */
import { SAFT_RULES } from './rules';
import { NO_TAX_CODE, SAFT_TAX_TYPES, saftTaxCode } from './codes-tax';
import { SAFT_VAT_REGISTRATION_TYPE } from './codes';
import type { SaftAddress, SaftParent, SaftProfile } from './profile-rules';
import type { SaftProductRecord, SaftStated, SaftStructure } from './records';
import { SAFT_TEXT, type SaftXmlWriter } from './xml-writer';

const { t9, t18, t35, t70, t256 } = SAFT_TEXT;

export type SaftSelection =
    | { readonly kind: 'MONTHLY'; readonly year: number; readonly month: number }
    | { readonly kind: 'ANNUAL' | 'ON_DEMAND'; readonly startsOn: string; readonly endsOn: string };

export interface SaftHeader {
    /** The day the packet was started, frozen with it, so a rebuild gives the same bytes. */
    readonly createdOn: string;
    readonly registrationNumber: string;
    readonly vatNumber: string | null;
    readonly currency: string;
    readonly profile: SaftProfile;
    readonly selection: SaftSelection;
}

export function writeAddress(w: SaftXmlWriter, name: string, a: SaftAddress): void {
    w.group(name, () => {
        w.optional('StreetName', a.street, t70).optional('Number', a.number, t18).optional('AdditionalAddressDetail', a.detail, t70).optional('Building', a.building, t35);
        w.text('City', a.city, t35).optional('PostalCode', a.postalCode, t18).optional('Region', a.region, t35).raw('Country', a.country);
    });
}

/** With no parent every element says `00`, as the format asks. */
function writeOwnership(w: SaftXmlWriter, position: number, parents: readonly SaftParent[]): void {
    const home = parents.filter((p) => p.place === 'BG');
    const abroad = parents.filter((p) => p.place === 'ABROAD');
    const each = (name: string, values: readonly string[]) => { for (const v of values.length > 0 ? values : ['00']) w.text(name, v, t70); };
    w.group('Ownership', () => {
        w.raw('IsPartOfGroup', position);
        each('UltimateOwnerNameCyrillicBG', home.map((p) => p.name));
        each('UltimateOwnerUICBG', home.map((p) => p.companyNumber));
        each('UltimateOwnerNameCyrillicForeign', abroad.map((p) => p.nameCyrillic));
        each('UltimateOwnerNameLatinForeign', abroad.map((p) => p.nameLatin));
        each('CountryForeign', abroad.map((p) => p.country));
    });
}

const COMMENT = { MONTHLY: 'M', ANNUAL: 'A', ON_DEMAND: 'D' } as const;

export function writeHeader(w: SaftXmlWriter, h: SaftHeader): void {
    const { profile: p, selection: s } = h;
    w.open('Header').raw('AuditFileVersion', SAFT_RULES.writes).raw('AuditFileCountry', 'BG').raw('AuditFileDateCreated', h.createdOn);
    w.raw('SoftwareCompanyName', SAFT_RULES.software.companyName).raw('SoftwareID', SAFT_RULES.software.id).raw('SoftwareVersion', SAFT_RULES.software.version);
    w.group('Company', () => {
        w.raw('RegistrationNumber', h.registrationNumber).text('Name', p.companyName, t70);
        writeAddress(w, 'Address', p.address);
        w.group('Contact', () => {
            w.group('ContactPerson', () => { w.text('FirstName', p.contact.firstName, t35).text('LastName', p.contact.lastName, t70); });
            w.text('Telephone', p.contact.telephone, t18).text('Email', p.contact.email, t70);
        });
        w.group('TaxRegistration', () => {
            w.raw('TaxRegistrationNumber', h.vatNumber ?? h.registrationNumber).raw('TaxType', h.vatNumber ? SAFT_VAT_REGISTRATION_TYPE.registered : SAFT_VAT_REGISTRATION_TYPE.otherTaxable);
        });
        for (const iban of p.ibans) w.group('BankAccount', () => { w.raw('IBANNumber', iban); });
    });
    writeOwnership(w, p.groupPosition, p.parents);
    w.raw('DefaultCurrencyCode', h.currency);
    w.group('SelectionCriteria', () => {
        if (s.kind === 'MONTHLY') w.raw('PeriodStart', s.month).raw('PeriodStartYear', s.year).raw('PeriodEnd', s.month).raw('PeriodEndYear', s.year);
        else w.raw('SelectionStartDate', s.startsOn).raw('SelectionEndDate', s.endsOn);
    });
    w.raw('HeaderComment', COMMENT[s.kind]).raw('TaxAccountingBasis', p.accountingBasis).close('Header');
}

export function writeStructure(w: SaftXmlWriter, s: SaftStructure): void {
    w.group('CompanyStructure', () => {
        w.text('RegistrationNumber', s.registrationNumber, t35).text(s.latin ? 'NameLatin' : 'Name', s.name, t70);
        writeAddress(w, 'Address', s.address);
        if (s.vatNumber !== null) {
            const { vatNumber } = s;
            w.group('TaxRegistration', () => { w.raw('TaxRegistrationNumber', vatNumber).raw('TaxType', SAFT_VAT_REGISTRATION_TYPE.registered); });
        }
        w.raw('RelatedParty', s.related ? 'Y' : 'N');
    });
}

/** What stands where a list has nobody. НАП publishes no such record, so this says `0` as its record for "no payments" does. */
export function writeNoStructure(w: SaftXmlWriter): void {
    w.group('CompanyStructure', () => {
        w.raw('RegistrationNumber', '0').raw('Name', '0');
        w.group('Address', () => { w.raw('City', '0').raw('Country', 'BG'); });
        w.raw('RelatedParty', 'N');
    });
}

/** The codes the file uses, `000000` always among them. */
export function writeTaxTable(w: SaftXmlWriter, codes: readonly string[]): void {
    const used = [...new Set([...codes, NO_TAX_CODE.code])].sort().flatMap((code) => saftTaxCode(code) ?? []);
    w.open('TaxTable');
    for (const taxType of [...new Set(used.map((c) => c.taxType))]) {
        w.group('TaxTableEntry', () => {
            w.raw('TaxType', taxType).text('Description', SAFT_TAX_TYPES[taxType], t256);
            for (const c of used.filter((u) => u.taxType === taxType)) {
                w.group('TaxCodeDetails', () => {
                    w.raw('TaxCode', c.code).text('Description', c.description, t256);
                    if (c.percentage !== null) w.raw('TaxPercentage', c.percentage);
                    w.raw('BaseRate', '1.00').raw('Country', 'BG');
                });
            }
        });
    }
    w.close('TaxTable');
}

export function writeUnits(w: SaftXmlWriter, units: ReadonlyArray<{ readonly code: string; readonly name: string }>): void {
    w.open('UOMTable');
    for (const u of units) w.group('UOMTableEntry', () => { w.raw('UnitOfMeasure', u.code).text('Description', u.name, t256); });
    w.close('UOMTable');
}

export function writeProduct(w: SaftXmlWriter, p: SaftProductRecord): void {
    w.group('Product', () => {
        w.text('ProductCode', p.code, t70).raw('GoodsServicesID', p.service ? '02' : '01').text('Description', p.name, t256);
        w.raw('ProductCommodityCode', p.commodityCode).raw('UOMBase', p.unit).raw('UOMStandard', p.unit).raw('UOMToUOMBaseConversionFactor', '1');
    });
}

export function writeNoProduct(w: SaftXmlWriter, unit: string): void {
    w.group('Product', () => {
        w.raw('ProductCode', '0').raw('GoodsServicesID', '02').raw('Description', 'Доставка без код на стока или услуга').raw('ProductCommodityCode', '0').raw('UOMBase', unit).raw('UOMStandard', unit).raw('UOMToUOMBaseConversionFactor', '1');
    });
}

/** The base is in the book's currency; the tax also as the document stated it. */
export function writeTax(w: SaftXmlWriter, taxType: string, taxCode: string, percentage: string | null, baseMinor: number | bigint | null, taxMinor: number | bigint, currency: string, stated: SaftStated | null = null): void {
    w.group('TaxInformation', () => {
        w.raw('TaxType', taxType).raw('TaxCode', taxCode);
        if (percentage !== null) w.raw('TaxPercentage', percentage);
        if (baseMinor !== null) w.money('TaxBase', baseMinor);
        w.amount('TaxAmount', taxMinor, currency, stated);
    });
}

export const SAFT_WIDTHS = { t9, t18, t35, t70, t256 } as const;
