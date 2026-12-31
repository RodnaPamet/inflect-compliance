/**
 * What the pages of customers and suppliers and their forms work out in the
 * browser: which number a country asks for and how it is written, what one
 * form sends as a record and then as its address, and which sentence says a
 * refusal. The server cleans and checks every value again.
 *
 * Client-safe: no server module, only types from one.
 */
import type { SaftAddress, SaftPartyDetails } from '@/lib/erp/saft/contract';
import { EU_VAT_SHAPES, isBulgarianVat, vatPrefixOfCountry } from '@/lib/erp/vat/ruleset';

export type PartyRole = 'CUSTOMER' | 'SUPPLIER';
export type PartyStatus = 'ACTIVE' | 'ARCHIVED';
export type PartyType = 'COMPANY' | 'PERSON';
export type RegistrationKind = 'VAT' | 'COMPANY';

export const PARTY_PAGE_SIZE = 50;
export const PARTY_STATUSES: readonly PartyStatus[] = ['ACTIVE', 'ARCHIVED'];
export const PARTY_STATUS_VARIANT = { ACTIVE: 'success', ARCHIVED: 'neutral' } as const;

/** The parameter of the page's address that opens a record beside the list. */
export const PARTY_PARAM = { CUSTOMER: 'customer', SUPPLIER: 'supplier' } as const;

// ─── What the API answers ──────────────────────────────────────────────

export interface PartyRow {
    readonly id: string;
    readonly legalName: string;
    readonly partyKind: PartyType;
    readonly countryCode: string;
    readonly currency: string;
    readonly status: PartyStatus;
    readonly version: number;
    readonly createdAt: string;
    /** A supplier's only. */
    readonly paymentTermsDays?: number;
    /** Only when the list named a set of books. */
    readonly facts?: { readonly vatNumber: string | null; readonly companyNumber: string | null; readonly hasAddress: boolean };
}

export interface RegistrationRow {
    readonly id: string;
    readonly registrationKind: RegistrationKind;
    readonly countryCode: string;
    readonly registrationNumber: string;
    readonly validFrom: string;
    readonly validTo: string | null;
}

/** One record with its numbers: the API names the record after its register. */
export interface PartyDetailWire {
    readonly customer?: PartyRow;
    readonly supplier?: PartyRow;
    readonly registrations: readonly RegistrationRow[];
}

export const partyOf = (wire: PartyDetailWire | undefined): PartyRow | null => wire?.customer ?? wire?.supplier ?? null;

// ─── Addresses ─────────────────────────────────────────────────────────

const ROOT = { CUSTOMER: '/erp/customers', SUPPLIER: '/erp/suppliers' } as const;

export const partiesPath = (role: PartyRole) => ROOT[role];
export const partyPath = (role: PartyRole, id: string) => `${ROOT[role]}/${id}`;
export const partyRegistrationsPath = (role: PartyRole, id: string) => `${ROOT[role]}/${id}/registrations`;
export const endRegistrationPath = (id: string) => `/erp/registrations/${id}/end`;

export interface PartyListFilter {
    readonly bookId?: string | null;
    readonly q?: string;
    readonly status?: PartyStatus;
}

export function partyListPath(role: PartyRole, filter: PartyListFilter, cursor?: string): string {
    const query = new URLSearchParams();
    const q = filter.q?.trim();
    if (filter.bookId) query.set('bookId', filter.bookId);
    if (q) query.set('q', q);
    if (filter.status) query.set('status', filter.status);
    query.set('limit', String(PARTY_PAGE_SIZE));
    if (cursor) query.set('cursor', cursor);
    return `${ROOT[role]}?${query.toString()}`;
}

export const partyStatusOf = (value: string | null | undefined): PartyStatus | undefined => PARTY_STATUSES.find((s) => s === value);

// ─── Numbers ───────────────────────────────────────────────────────────

/** Which numbers a country's company is asked for. */
export type Numbering = 'BULGARIA' | 'EU' | 'ELSEWHERE';

export function numberingOf(countryCode: string): Numbering {
    if (countryCode === 'BG') return 'BULGARIA';
    return vatPrefixOfCountry(countryCode) in EU_VAT_SHAPES ? 'EU' : 'ELSEWHERE';
}

const clean = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * A VAT number as a document prints it, whether or not its prefix was typed.
 * French numbers may themselves begin with FR, so what is already right with
 * a prefix put before it is not taken for a prefix.
 */
export function vatNumberOf(value: string, countryCode: string): string {
    const text = clean(value);
    if (text === '') return '';
    const prefix = vatPrefixOfCountry(countryCode);
    const typed = text.startsWith(prefix) ? prefix : countryCode === 'GR' && text.startsWith('GR') ? 'GR' : null;
    if (typed === null) return `${prefix}${text}`;
    const rest = text.slice(typed.length);
    const shape = EU_VAT_SHAPES[prefix];
    return shape && !shape.test(rest) && shape.test(text) ? `${prefix}${text}` : `${prefix}${rest}`;
}

export function vatNumberValid(value: string, countryCode: string): boolean {
    const number = vatNumberOf(value, countryCode);
    if (countryCode === 'BG') return isBulgarianVat(number);
    const shape = EU_VAT_SHAPES[number.slice(0, 2)];
    return shape !== undefined && shape.test(number.slice(2));
}

/** ЕИК: 9 digits, 13 for a branch; БУЛСТАТ of a person: 10. */
export function companyNumberValid(value: string, countryCode: string): boolean {
    const text = clean(value);
    if (countryCode === 'BG') return /^(BG)?([0-9]{9}|[0-9]{10}|[0-9]{13})$/.test(text);
    return /^[A-Z0-9]{2,20}$/.test(text);
}

/** The VAT number a Bulgarian company number gives: a branch is registered under its company's. */
export function vatOfCompanyNumber(companyNumber: string): string {
    const digits = companyNumber.replace(/[^0-9]/g, '');
    return digits === '' ? '' : `BG${digits.length === 13 ? digits.slice(0, 9) : digits}`;
}

export interface RegistrationBody {
    readonly registrationKind: RegistrationKind;
    readonly countryCode: string;
    readonly registrationNumber: string;
    readonly validFrom: string;
}

/** The API takes the prefix off when it is the country's own code, so Greece's EL is taken off here. */
export function registrationBody(registrationKind: RegistrationKind, countryCode: string, value: string, validFrom: string): RegistrationBody {
    const vat = registrationKind === 'VAT' ? vatNumberOf(value, countryCode) : null;
    const registrationNumber = vat === null ? clean(value) : countryCode === 'GR' ? vat.slice(2) : vat;
    return { registrationKind, countryCode, registrationNumber, validFrom };
}

/** A stored number as it is printed. */
export const registrationText = (r: Pick<RegistrationRow, 'registrationKind' | 'countryCode' | 'registrationNumber'>) =>
    r.registrationKind === 'VAT' ? `${vatPrefixOfCountry(r.countryCode)}${r.registrationNumber}` : r.registrationNumber;

export type RegistrationState = 'LIVE' | 'LATER' | 'ENDED';

export function registrationStateOn(r: Pick<RegistrationRow, 'validFrom' | 'validTo'>, day: string): RegistrationState {
    if (r.validTo !== null && r.validTo.slice(0, 10) < day) return 'ENDED';
    return r.validFrom.slice(0, 10) > day ? 'LATER' : 'LIVE';
}

const nextDay = (day: string) => new Date(Date.parse(`${day.slice(0, 10)}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** What a further number is valid from unless said otherwise: the day after the last one of its kind ended. */
export function nextValidFrom(registrations: ReadonlyArray<Pick<RegistrationRow, 'registrationKind' | 'validTo'>>, kind: RegistrationKind, bookFirstDay: string): string {
    const ends = registrations.flatMap((r) => (r.registrationKind === kind && r.validTo !== null ? [r.validTo.slice(0, 10)] : [])).sort();
    const last = ends.at(-1);
    return last ? nextDay(last) : bookFirstDay;
}

// ─── The form ──────────────────────────────────────────────────────────

export interface PartyDraft {
    readonly partyKind: PartyType;
    readonly legalName: string;
    readonly countryCode: string;
    readonly companyNumber: string;
    readonly vatRegistered: boolean;
    readonly vatNumber: string;
    /** False once the VAT number was typed: from then on the company number no longer fills it in. */
    readonly vatFollows: boolean;
    readonly validFrom: string;
    readonly paymentTerms: string;
    readonly address: PartyAddressDraft;
}

export interface PartyAddressDraft {
    readonly street: string;
    readonly city: string;
    readonly postalCode: string;
    readonly country: string;
}

export function emptyPartyDraft(bookFirstDay: string): PartyDraft {
    return {
        partyKind: 'COMPANY', legalName: '', countryCode: 'BG', companyNumber: '', vatRegistered: true, vatNumber: '', vatFollows: true,
        validFrom: bookFirstDay, paymentTerms: '30', address: { street: '', city: '', postalCode: '', country: 'BG' },
    };
}

/** One change of the form, with what follows from it. */
export function withPartyChange(draft: PartyDraft, change: Partial<PartyDraft>): PartyDraft {
    const next = { ...draft, ...change };
    if (change.countryCode !== undefined && change.countryCode !== draft.countryCode) {
        // Numbers are a country's own, and an address follows until it was given another country.
        return {
            ...next, companyNumber: '', vatNumber: '', vatFollows: true,
            address: next.address.country === draft.countryCode ? { ...next.address, country: change.countryCode } : next.address,
        };
    }
    if (change.vatNumber !== undefined) return { ...next, vatFollows: change.vatNumber.trim() === '' };
    if (change.companyNumber !== undefined && next.vatFollows && next.countryCode === 'BG') return { ...next, vatNumber: vatOfCompanyNumber(change.companyNumber) };
    return next;
}

/** What the form shows for this kind of party: a person carries no company or VAT number. */
export function numbersAskedOf(draft: Pick<PartyDraft, 'partyKind' | 'countryCode' | 'vatRegistered'>): { company: boolean; vatSwitch: boolean; vat: boolean } {
    if (draft.partyKind === 'PERSON') return { company: false, vatSwitch: false, vat: false };
    const numbering = numberingOf(draft.countryCode);
    return { company: numbering !== 'EU', vatSwitch: numbering === 'BULGARIA', vat: numbering === 'EU' || (numbering === 'BULGARIA' && draft.vatRegistered) };
}

export type PartyField = 'legalName' | 'countryCode' | 'companyNumber' | 'vatNumber' | 'paymentTerms' | 'street' | 'city' | 'postalCode' | 'addressCountry';
export type PartyProblem = 'name' | 'country' | 'companyNumberBg' | 'companyNumber' | 'vatBgMissing' | 'vatBg' | 'vatEu' | 'paymentTerms' | 'city' | 'addressPart';
export type PartyProblems = Readonly<Partial<Record<PartyField, PartyProblem>>>;

export const paymentTermsOf = (value: string): number | null => (/^\d{1,3}$/.test(value.trim()) && Number(value) <= 365 ? Number(value) : null);

export const hasAddress = (a: PartyAddressDraft) => [a.street, a.city, a.postalCode].some((part) => part.trim() !== '');

export function addressProblems(address: PartyAddressDraft, required: boolean): PartyProblems {
    if (!required && !hasAddress(address)) return {};
    return address.city.trim() === '' ? { city: 'city' } : {};
}

export function partyProblems(role: PartyRole, draft: PartyDraft): PartyProblems {
    const asked = numbersAskedOf(draft);
    const bulgarian = draft.countryCode === 'BG';
    const out: Partial<Record<PartyField, PartyProblem>> = {};
    if (draft.legalName.trim() === '') out.legalName = 'name';
    if (asked.company && draft.companyNumber.trim() !== '' && !companyNumberValid(draft.companyNumber, draft.countryCode)) {
        out.companyNumber = bulgarian ? 'companyNumberBg' : 'companyNumber';
    }
    if (asked.vat && draft.vatNumber.trim() === '') {
        if (bulgarian) out.vatNumber = 'vatBgMissing';
    } else if (asked.vat && !vatNumberValid(draft.vatNumber, draft.countryCode)) {
        out.vatNumber = bulgarian ? 'vatBg' : 'vatEu';
    }
    if (role === 'SUPPLIER' && paymentTermsOf(draft.paymentTerms) === null) out.paymentTerms = 'paymentTerms';
    return { ...out, ...addressProblems(draft.address, false) };
}

export function registrationsOf(draft: PartyDraft): RegistrationBody[] {
    const asked = numbersAskedOf(draft);
    return [
        ...(asked.company && draft.companyNumber.trim() !== '' ? [registrationBody('COMPANY', draft.countryCode, draft.companyNumber, draft.validFrom)] : []),
        ...(asked.vat && draft.vatNumber.trim() !== '' ? [registrationBody('VAT', draft.countryCode, draft.vatNumber, draft.validFrom)] : []),
    ];
}

/** The answer to "is this the company already in the vendor register?". */
export type VendorAnswer = { readonly same: string } | 'DIFFERENT' | null;

export function partyCreateBody(role: PartyRole, draft: PartyDraft, vendor: VendorAnswer = null) {
    const registrations = registrationsOf(draft);
    return {
        legalName: draft.legalName.trim(),
        partyKind: draft.partyKind,
        countryCode: draft.countryCode,
        ...(registrations.length > 0 ? { registrations } : {}),
        ...(role === 'SUPPLIER' ? { paymentTermsDays: paymentTermsOf(draft.paymentTerms) ?? 30 } : {}),
        ...(vendor === 'DIFFERENT' ? { notTheVendor: true } : vendor ? { vendorId: vendor.same } : {}),
    };
}

/** The address of a record just written: its number stays the record's own. */
export function newAddressBody(role: PartyRole, bookId: string, address: PartyAddressDraft, expectedRevision = 0) {
    const part = (value: string) => value.trim() || null;
    const written: SaftAddress = {
        street: part(address.street), number: null, detail: null, building: null,
        city: address.city.trim(), postalCode: part(address.postalCode), region: null, country: address.country,
    };
    return addressBody(role, bookId, expectedRevision, written, null);
}

/** An address saved over the revision read; everything else the books hold of the party stays. */
export function addressBody(role: PartyRole, bookId: string, expectedRevision: number, address: SaftAddress, held: SaftPartyDetails | null) {
    return {
        bookId, partyKind: role, expectedRevision,
        details: { address, identifier: held?.identifier ?? { kind: 'FROM_RECORD', value: null }, related: held?.related ?? false },
    };
}

/**
 * The record an unanswered request did write, if any: creating has no command
 * to replay, so the form looks before it asks again.
 */
export function recordWrittenSince(rows: readonly PartyRow[], draft: Pick<PartyDraft, 'legalName' | 'countryCode'>, since: number): PartyRow | null {
    const name = draft.legalName.replace(/\s+/g, ' ').trim();
    return rows.find((r) => r.legalName === name && r.countryCode === draft.countryCode && Date.parse(r.createdAt) >= since) ?? null;
}

// ─── Changing a record ─────────────────────────────────────────────────

/** The currencies most often agreed with a customer or a supplier. */
const CURRENCIES = ['EUR', 'USD', 'GBP', 'CHF', 'RON', 'PLN', 'CZK', 'HUF', 'SEK', 'DKK', 'NOK', 'TRY', 'RSD', 'MKD', 'UAH'] as const;

export function currencyOptions(current: string, locale: string): Array<{ value: string; label: string }> {
    const names = new Intl.DisplayNames([locale], { type: 'currency' });
    const codes: string[] = (CURRENCIES as readonly string[]).includes(current) ? [...CURRENCIES] : [current, ...CURRENCIES];
    return codes.map((code) => ({ value: code, label: `${code} · ${names.of(code) ?? code}` }));
}

export interface PartyEdit {
    readonly legalName: string;
    readonly countryCode: string;
    readonly currency: string;
    readonly paymentTerms: string;
}

export const partyEditOf = (party: PartyRow): PartyEdit => ({
    legalName: party.legalName, countryCode: party.countryCode, currency: party.currency, paymentTerms: String(party.paymentTermsDays ?? 30),
});

/** Only what was changed, over the version on screen; null when nothing was. */
export function partyUpdateBody(role: PartyRole, party: PartyRow, edit: PartyEdit) {
    const terms = role === 'SUPPLIER' ? paymentTermsOf(edit.paymentTerms) : null;
    const changes = {
        ...(edit.legalName.trim() !== party.legalName ? { legalName: edit.legalName.trim() } : {}),
        ...(edit.countryCode !== party.countryCode ? { countryCode: edit.countryCode } : {}),
        ...(edit.currency !== party.currency ? { currency: edit.currency } : {}),
        ...(terms !== null && terms !== party.paymentTermsDays ? { paymentTermsDays: terms } : {}),
    };
    return Object.keys(changes).length === 0 ? null : { expectedVersion: party.version, ...changes };
}

/** What is wrong with a further number, or null. */
export function registrationProblem(kind: RegistrationKind, countryCode: string, value: string): PartyProblem | null {
    if (kind === 'VAT') return numberingOf(countryCode) === 'ELSEWHERE' ? (companyNumberValid(value, '') ? null : 'companyNumber') : vatNumberValid(value, countryCode) ? null : countryCode === 'BG' ? 'vatBg' : 'vatEu';
    return companyNumberValid(value, countryCode) ? null : countryCode === 'BG' ? 'companyNumberBg' : 'companyNumber';
}

// ─── Refusals ──────────────────────────────────────────────────────────

/** The refusals a person at these forms meets, each with its own sentence (`erp.parties.refusal.*`). */
export const PARTY_REFUSALS: Readonly<Record<string, string>> = {
    ERP_STALE_VERSION: 'erp.parties.refusal.stale',
    ERP_TAX_REGISTRATION_ENDED: 'erp.parties.refusal.alreadyEnded',
    ERP_SUPPLIER_VENDOR_UNKNOWN: 'erp.parties.refusal.vendorGone',
    ERP_SUPPLIER_VENDOR_TAKEN: 'erp.parties.refusal.vendorTaken',
    ERP_PERSON_REQUIRED: 'erp.parties.refusal.person',
};

interface Refusal {
    readonly status: number;
    readonly reason: string | null;
    readonly details: Readonly<Record<string, unknown>> | null;
}

/** Whose record holds the number already: one of this list, or one of the other. */
export function takenKey(role: PartyRole, details: Refusal['details']): string {
    const holder = typeof details?.supplierId === 'string' ? 'SUPPLIER' : typeof details?.customerId === 'string' ? 'CUSTOMER' : role;
    return holder === role ? `erp.parties.refusal.takenSame.${role}` : `erp.parties.refusal.takenOther.${role}`;
}

/** The message a refusal is said with, or null to show the server's own sentence. */
export function partyRefusalKey(role: PartyRole, refusal: Refusal): string | null {
    if (refusal.reason === 'ERP_TAX_REGISTRATION_TAKEN') return takenKey(role, refusal.details);
    if (refusal.reason && refusal.reason in PARTY_REFUSALS) return PARTY_REFUSALS[refusal.reason];
    return refusal.status === 403 ? 'erp.parties.refusal.forbidden' : null;
}

/** The vendors of the same name a new supplier was refused for. */
export function matchingVendors(refusal: Refusal): string[] | null {
    if (refusal.reason !== 'ERP_SUPPLIER_VENDOR_MATCH') return null;
    const ids = refusal.details?.vendorIds;
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
}

const FIELDS: Readonly<Record<string, readonly [PartyField, PartyProblem]>> = {
    legalName: ['legalName', 'name'],
    countryCode: ['countryCode', 'country'],
    paymentTermsDays: ['paymentTerms', 'paymentTerms'],
    registrationNumber: ['companyNumber', 'companyNumber'],
    'address.street': ['street', 'addressPart'],
    'address.city': ['city', 'city'],
    'address.postalCode': ['postalCode', 'addressPart'],
    'address.country': ['addressCountry', 'country'],
};

/** The field a refusal is about, so that the form points at it. */
export function refusedField(refusal: Refusal, draft: Pick<PartyDraft, 'partyKind' | 'countryCode' | 'vatRegistered'>): PartyProblems | null {
    const field = refusal.reason === 'ERP_FIELD_INVALID' && typeof refusal.details?.field === 'string' ? FIELDS[refusal.details.field] : undefined;
    if (!field) return null;
    // Only one number is asked for in the EU, and it is the VAT number.
    if (field[0] === 'companyNumber' && !numbersAskedOf(draft).company) return { vatNumber: 'vatEu' };
    return { [field[0]]: field[1] };
}

/** The revision the books hold now, from a refusal of an older one. */
export function revisionOfRefusal(refusal: Refusal): number | null {
    const revision = refusal.reason === 'ERP_STALE_VERSION' ? refusal.details?.revision : undefined;
    return typeof revision === 'number' ? revision : null;
}

/** True when nobody can say whether the request was carried out. */
export const wasUnanswered = (refusal: Pick<Refusal, 'status'>) => refusal.status === 0 || refusal.status >= 500;

/** How far this device's clock may be ahead of the server's. */
const CLOCK_MARGIN_MS = 5 * 60_000;

/** The moment a form was opened, early enough that a record made since is never missed. */
export function formOpenedAt(): number {
    return Date.now() - CLOCK_MARGIN_MS;
}
