/**
 * What a CRM import can fill, and how a file's columns map onto it (Inflect
 * Business P03.3). Pure and client-safe: the mapping screen and the server read
 * the same lists.
 *
 * The mapping is EXPLICIT. A header that looks like a field is only a
 * suggestion the person confirms; nothing is mapped by position alone.
 *
 * There is no consent field, on purpose: an import never records consent.
 * The one consent fact a file can carry is an OPT-OUT, which is recorded as a
 * withdrawal and can only make a contact point less sendable. A column whose
 * header reads as a consent or an opt-in is refused for the opt-out field
 * (`CRM_IMPORT_CONSENT_COLUMN`), so a "Marketing consent: no" column is never
 * read backwards as an opt-out, and a "yes" is never read as anything.
 */

export const CRM_IMPORT_KINDS = ['ACCOUNTS', 'PEOPLE'] as const;
export type CrmImportKindValue = (typeof CRM_IMPORT_KINDS)[number];

export const CRM_IMPORT_ACCOUNT_FIELDS = ['externalId', 'name', 'companyNumber', 'vatNumber', 'jurisdiction', 'status'] as const;
export const CRM_IMPORT_PERSON_FIELDS = [
    'externalId',
    'fullName',
    'email',
    'phone',
    'role',
    'accountExternalId',
    'companyNumber',
    'jurisdiction',
    'optOut',
] as const;

export type CrmImportAccountField = (typeof CRM_IMPORT_ACCOUNT_FIELDS)[number];
export type CrmImportPersonField = (typeof CRM_IMPORT_PERSON_FIELDS)[number];
export type CrmImportField = CrmImportAccountField | CrmImportPersonField;

/** The field every row must have, per kind. */
export const CRM_IMPORT_REQUIRED_FIELD: Record<CrmImportKindValue, CrmImportField> = {
    ACCOUNTS: 'name',
    PEOPLE: 'fullName',
};

export function importFieldsOf(kind: CrmImportKindValue): readonly CrmImportField[] {
    return kind === 'ACCOUNTS' ? CRM_IMPORT_ACCOUNT_FIELDS : CRM_IMPORT_PERSON_FIELDS;
}

/** A mapping: field → the zero-based column it is read from. */
export type CrmImportMapping = Partial<Record<CrmImportField, number>>;

/** A header folded for comparison: lower case, letters and digits only. */
function headerKey(value: string): string {
    return value
        .normalize('NFKD')
        .replace(/\p{M}+/gu, '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, '');
}

/** Header spellings (English and Bulgarian) that suggest a field. */
const SPELLINGS: Record<CrmImportField, readonly string[]> = {
    externalId: ['externalid', 'id', 'sourceid', 'recordid', 'crmid', 'ref', 'reference', 'идентификатор', 'номер', 'код'],
    name: ['name', 'company', 'companyname', 'account', 'accountname', 'organisation', 'organization', 'firma', 'фирма', 'име', 'наименование', 'компания'],
    fullName: ['name', 'fullname', 'person', 'contact', 'contactname', 'имена', 'име', 'лице', 'контакт'],
    companyNumber: ['companynumber', 'companyno', 'registrationnumber', 'uic', 'eik', 'еик', 'булстат', 'bulstat'],
    vatNumber: ['vat', 'vatnumber', 'vatid', 'ддс', 'ддсномер', 'идентификационенномерподдс'],
    jurisdiction: ['country', 'countrycode', 'jurisdiction', 'държава', 'юрисдикция'],
    status: ['status', 'stage', 'статус'],
    email: ['email', 'e-mail', 'email address', 'mail', 'имейл', 'имейл адрес', 'електронна поща', 'поща'],
    phone: ['phone', 'phonenumber', 'mobile', 'telephone', 'tel', 'телефон', 'мобилен'],
    role: ['role', 'title', 'jobtitle', 'position', 'длъжност', 'позиция', 'роля'],
    accountExternalId: ['accountid', 'accountexternalid', 'companyid', 'фирмаid', 'idнафирма'],
    optOut: ['opt-out', 'opted out', 'unsubscribed', 'do not contact', 'do not email', 'suppressed', 'отписан', 'отказ', 'не контактувай'],
};

/** The spellings, folded the way a header is. */
const SYNONYMS = Object.fromEntries(
    Object.entries(SPELLINGS).map(([field, list]) => [field, list.map(headerKey)]),
) as unknown as Record<CrmImportField, readonly string[]>;

/** Headers that read as consent given (never an opt-out), folded and matched as substrings. */
const CONSENT_LIKE = ['consent', 'opt-in', 'subscribed', 'marketing ok', 'agree', 'съгласие', 'абониран', 'съгласен'].map(headerKey);

/** Whether a header reads as a consent or an opt-in rather than an opt-out. */
export function isConsentLikeHeader(header: string): boolean {
    const key = headerKey(header);
    if (/unsubscribed|optout|optedout|отписан|отказ/.test(key)) return false;
    return CONSENT_LIKE.some((c) => key.includes(c));
}

/**
 * Suggested mapping for a file's headers: each field takes the first column
 * whose folded header is one of its spellings, and no column serves two
 * fields. A consent-like column is never suggested for anything.
 */
export function suggestImportMapping(kind: CrmImportKindValue, headers: readonly string[]): CrmImportMapping {
    const used = new Set<number>();
    const mapping: CrmImportMapping = {};
    const keys = headers.map(headerKey);
    for (const field of importFieldsOf(kind)) {
        const spellings = SYNONYMS[field];
        const index = keys.findIndex((k, i) => !used.has(i) && k.length > 0 && spellings.includes(k) && !isConsentLikeHeader(headers[i]));
        if (index >= 0) {
            mapping[field] = index;
            used.add(index);
        }
    }
    return mapping;
}

export type CrmImportMappingRefusal =
    | 'CRM_IMPORT_MAPPING_UNKNOWN_FIELD'
    | 'CRM_IMPORT_MAPPING_COLUMN_RANGE'
    | 'CRM_IMPORT_MAPPING_COLUMN_TWICE'
    | 'CRM_IMPORT_MAPPING_REQUIRED'
    | 'CRM_IMPORT_CONSENT_COLUMN';

/** Check a mapping against the kind and the file's headers. */
export function checkImportMapping(
    kind: CrmImportKindValue,
    headers: readonly string[],
    mapping: Record<string, unknown>,
): { ok: true; mapping: CrmImportMapping } | { ok: false; reason: CrmImportMappingRefusal; field?: string } {
    const fields = importFieldsOf(kind) as readonly string[];
    const out: CrmImportMapping = {};
    const used = new Set<number>();
    for (const [field, column] of Object.entries(mapping)) {
        if (!fields.includes(field)) return { ok: false, reason: 'CRM_IMPORT_MAPPING_UNKNOWN_FIELD', field };
        if (column === null || column === undefined) continue;
        if (typeof column !== 'number' || !Number.isInteger(column) || column < 0 || column >= headers.length) {
            return { ok: false, reason: 'CRM_IMPORT_MAPPING_COLUMN_RANGE', field };
        }
        if (used.has(column)) return { ok: false, reason: 'CRM_IMPORT_MAPPING_COLUMN_TWICE', field };
        if (field === 'optOut' && isConsentLikeHeader(headers[column])) {
            return { ok: false, reason: 'CRM_IMPORT_CONSENT_COLUMN', field };
        }
        used.add(column);
        out[field as CrmImportField] = column;
    }
    const required = CRM_IMPORT_REQUIRED_FIELD[kind];
    if (out[required] === undefined) return { ok: false, reason: 'CRM_IMPORT_MAPPING_REQUIRED', field: required };
    return { ok: true, mapping: out };
}

/** Why a row is not imported: a code, never prose. */
export const CRM_IMPORT_REJECT_CODES = [
    'TOO_MANY_CELLS',
    'CELL_TOO_LONG',
    'NAME_MISSING',
    'NAME_TOO_LONG',
    'EXTERNAL_ID_TOO_LONG',
    'EMAIL_INVALID',
    'PHONE_INVALID',
    'JURISDICTION_INVALID',
    'IDENTIFIER_WITHOUT_JURISDICTION',
    'IDENTIFIER_INVALID',
    'STATUS_UNKNOWN',
    'OPT_OUT_UNREADABLE',
    'OPT_OUT_WITHOUT_CONTACT',
    'DUPLICATE_IN_FILE',
    'ACCOUNT_NOT_FOUND',
    'MATCHES_HIDDEN_RECORD',
    'MATCH_TARGET_GONE',
] as const;
export type CrmImportRejectCode = (typeof CRM_IMPORT_REJECT_CODES)[number];
