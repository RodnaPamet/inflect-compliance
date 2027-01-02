/**
 * What form 1010 asks about the company and no ERP record holds (Inflect
 * Business P35.2): what kind of taxpayer it is, who represents it, who made
 * the annual statements, its main activity and the account for a refund. Pure
 * and client-safe: a form and the server check with the same rules.
 *
 * A personal number is stored encrypted, shown by its last four digits and
 * written into НАП's file alone: never into a packet's figures, a finding or
 * an audit row.
 */
import { asRecord, checked, line, matching, Refused, required, type Checked } from '../field-checks';
import { isBulgarianCompanyNumber, isBulgarianForeignerNumber, isBulgarianPersonNumber } from '../saft/identification';
import { normaliseSaftIban, saftIbanValid } from '../saft/profile-rules';

export const CIT_ENTITY_KINDS = ['NON_FINANCIAL', 'FINANCIAL', 'INSURER', 'PARTNERSHIP', 'NON_PROFIT'] as const;
export type CitEntityKind = (typeof CIT_ENTITY_KINDS)[number];

export interface CitPerson { readonly name: string; readonly personalNumber: string }

export const CIT_ACCOUNTANT_TIES = ['EMPLOYED', 'CONTRACT'] as const;
export type CitAccountant =
    | { readonly kind: 'PERSON'; readonly name: string; readonly personalNumber: string; readonly tie: (typeof CIT_ACCOUNTANT_TIES)[number] }
    | { readonly kind: 'FIRM'; readonly name: string; readonly companyNumber: string };

export interface CitAddress {
    readonly region: string | null;
    readonly municipality: string | null;
    readonly city: string;
    readonly street: string;
    readonly postalCode: string | null;
}

export interface CitProfile {
    /** As the register has it. */
    readonly companyName: string;
    readonly entityKind: CitEntityKind;
    /** A correspondence address in Bulgaria. */
    readonly address: CitAddress;
    readonly representatives: readonly CitPerson[];
    readonly accountant: CitAccountant;
    /** The main activity by КИД, up to five digits, and its name. */
    readonly activityCode: string;
    readonly activityName: string;
    readonly hasPlaceAbroad: boolean;
    readonly hasIncomeAbroad: boolean;
    /** Where an overpaid tax is returned to. */
    readonly refund: { readonly bankName: string; readonly iban: string; readonly bic: string } | null;
}

export const CIT_REPRESENTATIVES_MAX = 10;

/** The NRA's own number for a person without the other two has eight to ten digits and no check. */
const personalNumber = (value: unknown, field: string): string => {
    const v = required(value, field, 10);
    return matching(v, field, /^\d{8,10}$/.test(v) && (v.length !== 10 || isBulgarianPersonNumber(v) || isBulgarianForeignerNumber(v)));
};
function choice<T extends string>(value: unknown, of: readonly T[], field: string): T {
    const found = of.find((o) => o === value);
    if (found === undefined) throw new Refused({ field, code: value === undefined || value === null || value === '' ? 'REQUIRED' : 'NOT_VALID' });
    return found;
}

function accountantOf(value: unknown): CitAccountant {
    const a = asRecord(value, 'accountant');
    const kind = choice(a.kind, ['PERSON', 'FIRM'], 'accountant.kind');
    const name = required(a.name, 'accountant.name', 200);
    if (kind === 'PERSON') return { kind, name, personalNumber: personalNumber(a.personalNumber, 'accountant.personalNumber'), tie: choice(a.tie, CIT_ACCOUNTANT_TIES, 'accountant.tie') };
    const companyNumber = required(a.companyNumber, 'accountant.companyNumber', 13);
    return { kind, name, companyNumber: matching(companyNumber, 'accountant.companyNumber', isBulgarianCompanyNumber(companyNumber)) };
}

function refundOf(value: unknown): CitProfile['refund'] {
    if (value === null || value === undefined) return null;
    const r = asRecord(value, 'refund');
    const iban = normaliseSaftIban(required(r.iban, 'refund.iban', 50));
    const bic = required(r.bic, 'refund.bic', 11).toUpperCase();
    return {
        bankName: required(r.bankName, 'refund.bankName', 200), iban: matching(iban, 'refund.iban', saftIbanValid(iban)),
        bic: matching(bic, 'refund.bic', /^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(bic)),
    };
}

/** The details as they are stored, or the first field that is not right. */
export function checkCitProfile(input: unknown): Checked<CitProfile> {
    return checked(() => {
        const p = asRecord(input, 'profile');
        const address = asRecord(p.address, 'address');
        const people = Array.isArray(p.representatives) ? p.representatives : [];
        if (people.length === 0) throw new Refused({ field: 'representatives', code: 'REQUIRED' });
        if (people.length > CIT_REPRESENTATIVES_MAX) throw new Refused({ field: 'representatives', code: 'TOO_LONG', max: CIT_REPRESENTATIVES_MAX });
        const activityCode = required(p.activityCode, 'activityCode', 6).replace('.', '');
        const postalCode = line(address.postalCode, 'address.postalCode', 4);
        if (postalCode !== null) matching(postalCode, 'address.postalCode', /^\d{4}$/.test(postalCode));
        return {
            companyName: required(p.companyName, 'companyName', 200), entityKind: choice(p.entityKind, CIT_ENTITY_KINDS, 'entityKind'),
            address: {
                region: line(address.region, 'address.region', 200), municipality: line(address.municipality, 'address.municipality', 200), city: required(address.city, 'address.city', 200),
                street: required(address.street, 'address.street', 500), postalCode,
            },
            representatives: people.map((v, i) => {
                const person = asRecord(v, `representatives.${i}`);
                return { name: required(person.name, `representatives.${i}.name`, 200), personalNumber: personalNumber(person.personalNumber, `representatives.${i}.personalNumber`) };
            }),
            accountant: accountantOf(p.accountant),
            activityCode: matching(activityCode, 'activityCode', /^\d{2,5}$/.test(activityCode)), activityName: required(p.activityName, 'activityName', 200),
            hasPlaceAbroad: p.hasPlaceAbroad === true, hasIncomeAbroad: p.hasIncomeAbroad === true, refund: refundOf(p.refund),
        };
    });
}

export const maskedPersonalNumber = (value: string): string => `******${value.slice(-4)}`;

/** What a page is shown: every personal number by its last four digits. */
export function maskedCitProfile(p: CitProfile): CitProfile {
    return {
        ...p, representatives: p.representatives.map((r) => ({ ...r, personalNumber: maskedPersonalNumber(r.personalNumber) })),
        accountant: p.accountant.kind === 'PERSON' ? { ...p.accountant, personalNumber: maskedPersonalNumber(p.accountant.personalNumber) } : p.accountant,
    };
}

/**
 * A page sends back the masked number of a person it did not change. It means
 * the stored number of the person of that name, and of nobody else.
 */
export function withStoredNumbers(input: unknown, stored: CitProfile | null): unknown {
    if (!stored || typeof input !== 'object' || input === null) return input;
    const known = [...stored.representatives, ...(stored.accountant.kind === 'PERSON' ? [stored.accountant] : [])];
    const own = (person: unknown): unknown => {
        if (typeof person !== 'object' || person === null) return person;
        const { name, personalNumber: sent } = person as { name?: unknown; personalNumber?: unknown };
        const match = known.find((k) => k.name === name && maskedPersonalNumber(k.personalNumber) === sent);
        return match ? { ...person, personalNumber: match.personalNumber } : person;
    };
    const p = input as { representatives?: unknown; accountant?: unknown };
    return { ...input, representatives: Array.isArray(p.representatives) ? p.representatives.map(own) : p.representatives, accountant: own(p.accountant) };
}
