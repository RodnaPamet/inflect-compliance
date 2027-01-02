/** The company form of the corporate tax page as it is typed, and as it is sent (Inflect Business P35.2). Pure. */
import type { CitProfile } from '@/lib/erp/cit/profile';

export interface CompanyForm {
    companyName: string;
    entityKind: string;
    region: string;
    municipality: string;
    city: string;
    street: string;
    postalCode: string;
    representatives: Array<{ name: string; personalNumber: string }>;
    accountantKind: string;
    accountantName: string;
    accountantNumber: string;
    accountantTie: string;
    activityCode: string;
    activityName: string;
    hasPlaceAbroad: boolean;
    hasIncomeAbroad: boolean;
    bankName: string;
    iban: string;
    bic: string;
}

/** What is stored, or a blank form with the book's own name. */
export function blankCompany(stored: CitProfile | null, entityLabel: string): CompanyForm {
    const a = stored?.accountant;
    return {
        companyName: stored?.companyName ?? entityLabel, entityKind: stored?.entityKind ?? 'NON_FINANCIAL', region: stored?.address.region ?? '', municipality: stored?.address.municipality ?? '',
        city: stored?.address.city ?? '', street: stored?.address.street ?? '', postalCode: stored?.address.postalCode ?? '',
        representatives: stored ? stored.representatives.map((p) => ({ ...p })) : [{ name: '', personalNumber: '' }],
        accountantKind: a?.kind ?? 'FIRM', accountantName: a?.name ?? '', accountantNumber: a ? (a.kind === 'FIRM' ? a.companyNumber : a.personalNumber) : '',
        accountantTie: a?.kind === 'PERSON' ? a.tie : 'EMPLOYED', activityCode: stored?.activityCode ?? '', activityName: stored?.activityName ?? '', hasPlaceAbroad: stored?.hasPlaceAbroad ?? false,
        hasIncomeAbroad: stored?.hasIncomeAbroad ?? false, bankName: stored?.refund?.bankName ?? '', iban: stored?.refund?.iban ?? '', bic: stored?.refund?.bic ?? '',
    };
}

export function companyInput(f: CompanyForm) {
    const accountant = { name: f.accountantName };
    return {
        companyName: f.companyName, entityKind: f.entityKind,
        address: { region: f.region || null, municipality: f.municipality || null, city: f.city, street: f.street, postalCode: f.postalCode || null },
        representatives: f.representatives,
        accountant: f.accountantKind === 'FIRM' ? { kind: 'FIRM' as const, ...accountant, companyNumber: f.accountantNumber } : { kind: 'PERSON' as const, ...accountant, personalNumber: f.accountantNumber, tie: f.accountantTie },
        activityCode: f.activityCode, activityName: f.activityName, hasPlaceAbroad: f.hasPlaceAbroad, hasIncomeAbroad: f.hasIncomeAbroad,
        // Any part of the account asks for all of it.
        refund: f.bankName.trim() || f.iban.trim() || f.bic.trim() ? { bankName: f.bankName, iban: f.iban, bic: f.bic } : null,
    };
}

const MASKED = /^\*{6}\d{4}$/;
/** What the shared rules are asked about: a masked number means the one that is stored, which only the server knows, so it stands for one that is right. */
export function companyToCheck(f: CompanyForm) {
    const own = (number: string) => (MASKED.test(number) ? '00000000' : number);
    return companyInput({
        ...f, representatives: f.representatives.map((p) => ({ ...p, personalNumber: own(p.personalNumber) })),
        accountantNumber: f.accountantKind === 'PERSON' ? own(f.accountantNumber) : f.accountantNumber,
    });
}

/** The fields of the form that have a word of their own (`company.field.<name>`). */
export const COMPANY_FIELDS = [
    'companyName', 'entityKind', 'region', 'municipality', 'city', 'street', 'postalCode', 'representatives', 'personName', 'personalNumber', 'accountantName', 'companyNumber', 'tie', 'activityCode',
    'activityName', 'bankName', 'iban', 'bic',
] as const;
export function companyFieldWord(field: unknown): (typeof COMPANY_FIELDS)[number] | 'generic' {
    const text = typeof field === 'string' ? field : '';
    if (text === 'accountant.name') return 'accountantName';
    if (/^representatives\.\d+\.name$/.test(text)) return 'personName';
    const last = text.split('.').at(-1);
    return COMPANY_FIELDS.find((f) => f === last) ?? 'generic';
}
