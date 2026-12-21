/**
 * What CRM checks in a connected book before it may ever issue through it
 * (Inflect Business P07.2), from guide/CRM.md's accounting checklist. Pure:
 * the checks run over an adapter, and nothing here stores or logs.
 *
 * The checks are READS: list the customers and turn a page, read one customer
 * back, list the items and the templates, and look up an invoice number that
 * cannot exist. Each ends PASSED, FAILED (the book answered, wrongly) or
 * BLOCKED (it could not be asked: not reachable, timed out, busy). Zero is
 * never a pass: a book with no customers cannot show that a known company
 * maps to a stable id. An invoice lookup answered in text fails, because a
 * book that cannot say "no such invoice" cannot be reconciled after an
 * unconfirmed issue.
 *
 * Creating an invoice cannot be checked by a read. It PASSES only for the
 * synthetic test company; for a real provider it is BLOCKED until somebody
 * checks it in an authorized test company, which this deployment does not
 * have. Writes are admitted (`writesRefusal`) only on the synthetic test
 * company, after a check that passed in the last 24 hours, while the
 * connection is in use.
 */
import type { AccountingAdapter, AccountingFailure } from './contract';

export type AccountingProviderName = 'FIXTURE' | 'NULA';

export const CRM_ACCOUNTING_CHECK_IDS = [
    'CUSTOMERS_LIST',
    'CUSTOMERS_PAGING',
    'CUSTOMER_READ',
    'ITEMS_LIST',
    'TEMPLATES_LIST',
    'INVOICE_LOOKUP',
    'INVOICE_CREATE',
] as const;
export type CrmAccountingCheckId = (typeof CRM_ACCOUNTING_CHECK_IDS)[number];

export const CRM_ACCOUNTING_CHECK_OUTCOMES = ['PASSED', 'FAILED', 'BLOCKED'] as const;
export type CrmAccountingCheckOutcome = (typeof CRM_ACCOUNTING_CHECK_OUTCOMES)[number];

/** Why a check ended as it did, beyond the adapter's own failure codes. */
export const CRM_ACCOUNTING_CHECK_CODES = [
    'NO_CUSTOMERS',
    'PAGES_OVERLAP',
    'SINGLE_PAGE',
    'CUSTOMER_UNSTABLE',
    'ANSWERED_IN_TEXT',
    'NOT_RUN',
    'SYNTHETIC_TEST_COMPANY',
    'NO_AUTHORIZED_TEST_COMPANY',
] as const;
export type CrmAccountingCheckCode = (typeof CRM_ACCOUNTING_CHECK_CODES)[number] | AccountingFailure;

export interface CrmAccountingCheckResult {
    checkId: CrmAccountingCheckId;
    outcome: CrmAccountingCheckOutcome;
    code: CrmAccountingCheckCode | null;
}

export interface CrmAccountingCheckRun {
    outcome: CrmAccountingCheckOutcome;
    results: CrmAccountingCheckResult[];
}

/** The number the lookup check asks for: no book issues it. */
export const CAPABILITY_PROBE_INVOICE_NUMBER = 'INFLECT-CAPABILITY-CHECK';

/** How long a passing check admits turning writes on. */
export const CAPABILITY_CHECK_VALID_MS = 24 * 60 * 60 * 1000;

/**
 * What stays to be settled in an authorized test company before a provider's
 * writes may be turned on (guide/CRM.md, "Unresolved before provider
 * enablement"). The synthetic test company has none: nothing about it is
 * unknown.
 */
export const CRM_ACCOUNTING_OPEN_QUESTIONS: Record<AccountingProviderName, readonly string[]> = {
    FIXTURE: [],
    NULA: [
        'WORKSPACE_SCOPE',
        'PAGINATION_STABILITY',
        'IDENTIFIER_USE',
        'ADDRESS_CONTACT_LIMITS',
        'WAREHOUSE_BATCH',
        'CURRENCIES',
        'USER_PERMISSIONS',
        'FISCAL_EFFECT',
        'NUMBER_OWNERSHIP',
        'TAX_FIELDS',
        'DATE_FORMAT',
        'DUPLICATE_DETECTION',
        'RESPONSE_TYPE',
        'TEXT_ANSWERS',
        'NUMBER_NOT_UNIQUE',
        'BALANCE_SEMANTICS',
    ],
};

/** A failure the book gave by answering (FAILED), or one where it could not be asked (BLOCKED). */
function outcomeOf(code: AccountingFailure): CrmAccountingCheckOutcome {
    return code === 'NOT_REACHABLE' || code === 'TIMEOUT' || code === 'RATE_LIMITED' || code === 'UNAVAILABLE' ? 'BLOCKED' : 'FAILED';
}

function failed(checkId: CrmAccountingCheckId, code: AccountingFailure): CrmAccountingCheckResult {
    return { checkId, outcome: outcomeOf(code), code };
}

/** The overall outcome: any failure fails it, then anything blocked blocks it. */
export function overallOutcome(results: readonly CrmAccountingCheckResult[]): CrmAccountingCheckOutcome {
    if (results.length === 0) return 'BLOCKED';
    if (results.some((r) => r.outcome === 'FAILED')) return 'FAILED';
    if (results.some((r) => r.outcome === 'BLOCKED')) return 'BLOCKED';
    return 'PASSED';
}

/** Run every check against a book, in order. */
export async function runCapabilityCheck(adapter: AccountingAdapter, provider: AccountingProviderName): Promise<CrmAccountingCheckRun> {
    const results: CrmAccountingCheckResult[] = [];

    const first = await adapter.listCustomers(1);
    if (!first.ok) {
        results.push(failed('CUSTOMERS_LIST', first.code));
        results.push({ checkId: 'CUSTOMERS_PAGING', outcome: 'BLOCKED', code: 'NOT_RUN' });
        results.push({ checkId: 'CUSTOMER_READ', outcome: 'BLOCKED', code: 'NOT_RUN' });
    } else if (first.value.records.length === 0) {
        results.push({ checkId: 'CUSTOMERS_LIST', outcome: 'FAILED', code: 'NO_CUSTOMERS' });
        results.push({ checkId: 'CUSTOMERS_PAGING', outcome: 'BLOCKED', code: 'NOT_RUN' });
        results.push({ checkId: 'CUSTOMER_READ', outcome: 'BLOCKED', code: 'NOT_RUN' });
    } else {
        results.push({ checkId: 'CUSTOMERS_LIST', outcome: 'PASSED', code: null });
        if (first.value.lastPage === 1) {
            results.push({ checkId: 'CUSTOMERS_PAGING', outcome: 'PASSED', code: 'SINGLE_PAGE' });
        } else {
            const second = await adapter.listCustomers(2);
            if (!second.ok) {
                results.push(failed('CUSTOMERS_PAGING', second.code));
            } else {
                const seen = new Set(first.value.records.map((c) => c.externalId));
                const overlaps = second.value.page !== 2 || second.value.records.some((c) => seen.has(c.externalId));
                results.push(
                    overlaps
                        ? { checkId: 'CUSTOMERS_PAGING', outcome: 'FAILED', code: 'PAGES_OVERLAP' }
                        : { checkId: 'CUSTOMERS_PAGING', outcome: 'PASSED', code: null },
                );
            }
        }
        const listed = first.value.records[0];
        const read = await adapter.getCustomer(listed.externalId);
        if (!read.ok) {
            results.push(failed('CUSTOMER_READ', read.code));
        } else {
            results.push(
                read.value.displayName !== listed.displayName || read.value.companyNumber !== listed.companyNumber
                    ? { checkId: 'CUSTOMER_READ', outcome: 'FAILED', code: 'CUSTOMER_UNSTABLE' }
                    : { checkId: 'CUSTOMER_READ', outcome: 'PASSED', code: null },
            );
        }
    }

    const items = await adapter.listItems(1);
    results.push(items.ok ? { checkId: 'ITEMS_LIST', outcome: 'PASSED', code: null } : failed('ITEMS_LIST', items.code));

    const templates = await adapter.listTemplates();
    results.push(templates.ok ? { checkId: 'TEMPLATES_LIST', outcome: 'PASSED', code: null } : failed('TEMPLATES_LIST', templates.code));

    const lookup = await adapter.findInvoicesByNumber(CAPABILITY_PROBE_INVOICE_NUMBER);
    if (!lookup.ok) results.push(failed('INVOICE_LOOKUP', lookup.code));
    else if (lookup.value.answeredInText) results.push({ checkId: 'INVOICE_LOOKUP', outcome: 'FAILED', code: 'ANSWERED_IN_TEXT' });
    else results.push({ checkId: 'INVOICE_LOOKUP', outcome: 'PASSED', code: null });

    results.push(
        provider === 'FIXTURE'
            ? { checkId: 'INVOICE_CREATE', outcome: 'PASSED', code: 'SYNTHETIC_TEST_COMPANY' }
            : { checkId: 'INVOICE_CREATE', outcome: 'BLOCKED', code: 'NO_AUTHORIZED_TEST_COMPANY' },
    );

    return { outcome: overallOutcome(results), results };
}

/**
 * Providers whose connections may ever have writes on, so may hold invoices
 * CRM issued. Today only the synthetic company: a real provider stays
 * unverified until an authorized test company is named.
 */
export const CRM_ACCOUNTING_ISSUING_PROVIDERS: readonly AccountingProviderName[] = ['FIXTURE'];

/** Why writes may not be turned on for a connection now, or null when they may. */
export function writesRefusal(
    connection: {
        provider: AccountingProviderName;
        disabledAt: Date | null;
        capabilityOutcome: string | null;
        capabilityCheckedAt: Date | null;
    },
    now: Date,
):
    | 'CRM_ACCOUNTING_CONNECTION_DISABLED'
    | 'CRM_ACCOUNTING_PROVIDER_UNVERIFIED'
    | 'CRM_ACCOUNTING_CHECK_REQUIRED'
    | 'CRM_ACCOUNTING_CHECK_STALE'
    | null {
    if (connection.disabledAt) return 'CRM_ACCOUNTING_CONNECTION_DISABLED';
    if (!CRM_ACCOUNTING_ISSUING_PROVIDERS.includes(connection.provider)) return 'CRM_ACCOUNTING_PROVIDER_UNVERIFIED';
    if (connection.capabilityOutcome !== 'PASSED' || !connection.capabilityCheckedAt) return 'CRM_ACCOUNTING_CHECK_REQUIRED';
    if (now.getTime() - connection.capabilityCheckedAt.getTime() > CAPABILITY_CHECK_VALID_MS) return 'CRM_ACCOUNTING_CHECK_STALE';
    return null;
}
