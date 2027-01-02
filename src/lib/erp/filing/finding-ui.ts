/**
 * Which words stand for a packet's findings (Inflect Business P19). A finding
 * is a code, what it is about and plain values. The sentence never holds a
 * value, so one that arrives without it still reads whole; the values follow
 * as labelled figures. The file check has some eighty codes: what it is
 * unsure of has a sentence each, because a person accepts it by name, and the
 * rest are worded by what kind of check they are, with the field's path beside them.
 *
 * Client-safe.
 */
import type { FilingFinding } from './contract';

/** Findings with a sentence of their own (`erp.filings.finding.<code>`). */
export const NAMED_FINDINGS = [
    'CIT_FACTS_MISSING', 'CIT_ACTIVITY_CONTRADICTED', 'CIT_LOSS_ELECTION_MISSING', 'CIT_CREDIT_ABOVE_TAX', 'CIT_REDUCTION_ABOVE_TAX', 'CIT_RESULT_NOT_FROZEN',
    'CIT_BOOKED_TAX_DIFFERS', 'CIT_TAX_DEPRECIATION_DUE', 'CIT_NO_RETURN_NEEDED', 'CIT_INTEREST_NOT_STATED', 'CIT_INTEREST_BOTH_RULES', 'CIT_LOSS_EXPIRED',
    'CIT_LOSS_RIGHT_LOST', 'CIT_LOSSES_CHANGE_RULES', 'CIT_LOSS_DIFFERS_FROM_PRIOR', 'CIT_ANNEX_NEEDED', 'CIT_ROW_TO_CONFIRM', 'CIT_ADVANCE_REGIME_MISSING',
    'CIT_ADVANCES_NOT_STATED', 'CIT_ADVANCE_INTEREST', 'CIT_OVERPAID_USE_MISSING', 'CIT_TAX_LEFT_OUT', 'CIT_OPENING_RESULT', 'CIT_DEPRECIATION_OUTSIDE_REGISTER',
    'CIT_DISPOSAL_MONTH_CHARGED', 'CIT_TAX_PLAN_GOES_ON', 'CIT_CAR_RATE', 'CIT_STATEMENTS_NOT_APPROVED', 'CIT_STATEMENTS_TO_CORRECT', 'CIT_FORM_NOT_PUBLISHED',
    'PROFILE_MISSING', 'CUSTOMER_DETAILS_MISSING', 'SUPPLIER_DETAILS_MISSING', 'PARTY_COUNTRY_UNKNOWN', 'PARTY_NUMBER_INVALID', 'ACCOUNT_UNMAPPED', 'VAT_TREATMENT_UNMAPPED',
    'ITEM_UNMAPPED', 'UNIT_UNMAPPED', 'ASSET_CLASS_UNMAPPED', 'STOCK_SOURCE_MISSING', 'PERIOD_NOT_LOCKED', 'VAT_DECISION_MISSING', 'VAT_RETURN_NOT_APPROVED',
    'DOCUMENT_NOT_IN_VAT_RETURN', 'DOCUMENT_IN_OTHER_VAT_MONTH', 'VAT_ENTRY_NOT_IN_FILE', 'DOCUMENT_CURRENCY', 'DOCUMENT_REVERSED', 'DOCUMENT_NOT_POSTED', 'VAT_NUMBER_MISSING',
    'BALANCE_CURRENCY', 'PAYMENT_NOT_CLASSIFIED', 'LINES_WITHOUT_ITEM', 'ASSET_ENTRY_MISSING', 'ASSET_MOVEMENTS_DIFFER', 'ASSET_TAKEN_OVER_IN_YEAR', 'ASSET_ACCOUNT_UNREGISTERED', 'OPENING_NOT_COMPARED', 'NO_ASSETS_IN_YEAR',
    'STOCK_NO_MOVEMENTS', 'STOCK_KIND_UNKNOWN', 'STOCK_VALUED_LATER', 'TEXT_CUT', 'TEXT_EMPTY', 'TEXT_TOO_LONG', 'ILLEGAL_CHARACTER', 'ERP_SAFT_TOO_LARGE', 'FILE_INCOMPLETE', 'FILE_STRUCTURE', 'SCHEMA_NOT_IN_FORCE',
    'VALIDATOR_UNRESOLVED', 'VALIDATOR_FINDINGS_CUT', 'RULES_NOT_RUN',
    'DOUBT_TOTAL_SIGNS', 'DOUBT_INVOICE_PARTY', 'DOUBT_INVOICE_NO_PARTY', 'DOUBT_INVOICE_DATE', 'DOUBT_INVOICE_PERIOD', 'DOUBT_PAYMENT_DATE', 'DOUBT_NO_PARTY',
    'DOUBT_TWO_PARTIES', 'DOUBT_TRANSACTION_TWICE', 'DOUBT_POSTING_DATE', 'DOUBT_BYTE_ORDER_MARK', 'DOUBT_EIK_LENGTH', 'DOUBT_EIK_CHECK_DIGIT',
    'DOUBT_HEADER_COMMENT_CYRILLIC', 'HEADER_FILE_VERSION', 'DOUBT_SCHEMA_LOCATION', 'DOUBT_ANALYSIS_NOT_LISTED', 'DOUBT_PARTY_ACCOUNT_NOT_LISTED',
    'DOUBT_EMPTY_RECORD_NOT_PUBLISHED', 'DOUBT_TAX_PERCENTAGE', 'DOUBT_QUANTITY_ISSUED_SIGN', 'DOUBT_ASSET_DATE', 'DOUBT_MOVEMENT_DATE', 'DOUBT_PARTY_ID_PERSON',
    'DOUBT_PERSONAL_NUMBER_CHECK_DIGIT', 'DOUBT_IBAN_CHECK_DIGITS',
] as const;
export const FINDING_FAMILIES = ['DIFFERS', 'DOUBT', 'STRUCTURE', 'CODE_LIST', 'REFERENCE', 'TWICE', 'HEADER', 'TOTALS', 'generic'] as const;
export type FindingKey = (typeof NAMED_FINDINGS)[number] | (typeof FINDING_FAMILIES)[number];

export function findingKey(code: string): FindingKey {
    const named = NAMED_FINDINGS.find((c) => c === code);
    if (named) return named;
    // A doubt added to the file check before its sentence comes first: such a code may also end as another family does.
    if (code.startsWith('DOUBT_')) return 'DOUBT';
    if (code.endsWith('_DIFFERS')) return 'DIFFERS';
    if (code.endsWith('_TWICE')) return 'TWICE';
    if (code.startsWith('CODE_')) return 'CODE_LIST';
    if (code.startsWith('REFERENCE_')) return 'REFERENCE';
    if (code.startsWith('HEADER_')) return 'HEADER';
    if (/^(SCHEMA|XML)_/.test(code) || ['EMPTY_TEXT', 'FILE_NAME', 'NOT_UTF8', 'WRONG_KIND'].includes(code)) return 'STRUCTURE';
    return /^(INVOICE|TRANSACTION|ACCOUNT|ASSET)_/.test(code) ? 'TOTALS' : 'generic';
}

/** What each value is called (`erp.filings.findingValue.<name>`). A value with no name here is not shown. */
export const FINDING_VALUES = [
    'accounts', 'amount', 'base', 'booked', 'books', 'capPercent', 'currency', 'day', 'days', 'due', 'electricMaxPercent', 'element', 'entries', 'excess', 'file', 'financialExpense', 'frozen',
    'items', 'kept', 'ledger', 'limitBytes', 'line', 'lines', 'maxPercent', 'net', 'opening', 'overpaid', 'periodCode', 'prior', 'ratePercent', 'register', 'result', 'reversedOn', 'stated',
    'termYears', 'thin', 'used', 'vat', 'vatPeriod', 'written', 'year',
] as const;
export type FindingValueName = (typeof FINDING_VALUES)[number];

export interface FindingValue {
    readonly name: FindingValueName;
    readonly text: string;
}

/** An id says nothing on a page; a number, a code or a path does. */
const isRecordId = (text: string) => /^c[a-z0-9]{20,}$/.test(text) || /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(text);
/** The two sides of these comparisons are counts or quantities, not money. */
const isCount = (code: string) => /COUNT|LINES|STOCK_(RECEIVED|ISSUED)/.test(code);

export interface FindingDetail {
    readonly subject: string | null;
    readonly values: readonly FindingValue[];
}
export interface FindingGroup {
    readonly code: string;
    readonly key: FindingKey;
    readonly severity: 'BLOCKER' | 'WARNING';
    readonly details: readonly FindingDetail[];
    /** Further records of the same kind that the packet counts and does not name. */
    readonly more: number;
}

function valueOf(code: string, name: string, text: string, money: (minor: number) => string): FindingValue | null {
    const minor = name.endsWith('Minor') || ((name === 'file' || name === 'books') && code.endsWith('_DIFFERS') && !isCount(code));
    const label = FINDING_VALUES.find((v) => v === name.replace(/Minor$/, ''));
    if (!label) return null;
    return { name: label, text: minor && /^-?\d+$/.test(text) ? money(Number(text)) : text };
}

/** The findings by code, what stops the packet first. */
export function groupFindings(findings: readonly FilingFinding[], money: (minor: number) => string): FindingGroup[] {
    const groups = new Map<string, { code: string; key: FindingKey; severity: FindingGroup['severity']; details: FindingDetail[]; more: number }>();
    for (const f of findings) {
        const id = `${f.severity}|${f.code}`;
        const group = groups.get(id) ?? { code: f.code, key: findingKey(f.code), severity: f.severity, details: [], more: 0 };
        groups.set(id, group);
        if (f.values?.more) {
            group.more += Number(f.values.more) || 0;
            continue;
        }
        const values = Object.entries(f.values ?? {}).flatMap(([name, text]) => valueOf(f.code, name, text, money) ?? []);
        const subject = f.subject && !isRecordId(f.subject) ? f.subject : null;
        if (subject || values.length > 0) group.details.push({ subject, values });
    }
    return [...groups.values()].sort((a, b) => Number(a.severity !== 'BLOCKER') - Number(b.severity !== 'BLOCKER'));
}
