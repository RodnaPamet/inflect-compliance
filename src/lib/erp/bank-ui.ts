/**
 * What the ERP bank screens share (Inflect Business P20.3c): the paths they
 * read, how a balance reads, how a feed's state is told, and how a mapping
 * profile and a statement file are built before they are sent. Every figure
 * on screen is the server's decimal text in its own currency; nothing is
 * added up or converted here. The checks below only spare a round trip: the
 * server reads the file and the mapping again and its refusal is what counts.
 *
 * Client-safe: types alone from the bank file reader, which hashes on the
 * server. The value lists are held equal to it by
 * `tests/unit/erp/bank-ui.test.ts`.
 */
import type { BankFileColumn, BankFileMapping } from './bank-file';
import type { BankReconcileState } from './bank-reconcile';
import { parseSignedMinor } from './ledger';

export const ERP_BANK_DELIMITERS = [',', ';', '\t'] as const satisfies readonly BankFileMapping['delimiter'][];
export const ERP_BANK_DATE_FORMATS = ['YYYY-MM-DD', 'DD.MM.YYYY', 'DD/MM/YYYY', 'MM/DD/YYYY', 'YYYYMMDD'] as const satisfies readonly BankFileMapping['dateFormat'][];
export const ERP_BANK_ENCODINGS = ['utf-8', 'windows-1251'] as const satisfies readonly BankFileMapping['encoding'][];
export const ERP_BANK_AMOUNT_STYLES = ['SIGNED', 'DEBIT_CREDIT', 'INDICATOR'] as const satisfies readonly BankFileMapping['amountStyle'][];
/** The longest a consent to read a bank lasts, in days. */
export const ERP_BANK_CONSENT_MAX_DAYS = 180;
/** Statements read per page: the API's cap. */
export const ERP_BANK_STATEMENT_PAGE = 100;

/** The badge tone of an account's state against the ledger. */
export const ERP_BANK_STATE_VARIANT: Record<BankReconcileState, 'success' | 'warning' | 'error' | 'neutral'> = {
    RECONCILED: 'success',
    RECONCILED_WITH_ITEMS: 'warning',
    NOT_RECONCILED: 'error',
    NO_STATEMENT: 'neutral',
};

// ─── Paths, relative to the tenant API ────────────────────────────────────

export function bankOverviewPath(bookId: string): string {
    return `/erp/books/${bookId}/bank-overview`;
}

export function bankReconciliationPath(bankAccountId: string, query: { statementId?: string | null; closingRate?: string | null } = {}): string {
    const q = new URLSearchParams();
    if (query.statementId) q.set('statementId', query.statementId);
    if (query.closingRate) q.set('closingRate', query.closingRate);
    const s = q.toString();
    return `/erp/bank-accounts/${bankAccountId}/reconciliation${s ? `?${s}` : ''}`;
}

export function bankStatementsPath(bankAccountId: string, cursor?: string | null): string {
    return `/erp/bank-accounts/${bankAccountId}/statements?limit=${ERP_BANK_STATEMENT_PAGE}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
}

export function bankReviewPath(bankAccountId: string): string {
    return `/erp/bank-accounts/${bankAccountId}/review-lines`;
}

export function bankProfilesPath(bookId: string): string {
    return `/erp/books/${bookId}/bank-profiles`;
}

// ─── Reading a figure ─────────────────────────────────────────────────────

/** Whether a decimal text is zero. */
export function isZeroAmount(text: string): boolean {
    return /^-?0+(\.0+)?$/.test(text);
}

/** A balance or a difference in its currency. A zero is shown: on a reconciliation it is the answer. */
export function bankAmountText(text: string | null | undefined, currency: string, locale: string): string {
    if (text === null || text === undefined || text === '') return '—';
    const n = Number(text);
    if (!Number.isFinite(n)) return `${text} ${currency}`;
    try {
        return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(isZeroAmount(text) ? 0 : n);
    } catch {
        return `${text} ${currency}`;
    }
}

// ─── Feeds ────────────────────────────────────────────────────────────────

export type BankFeedFreshness = 'NONE' | 'GAP' | 'PAUSED' | 'CONSENT_EXPIRED' | 'NEVER_READ' | 'READ';

/** What to say about a feed first: what stops it, then when it last read. */
export function bankFeedFreshness(feed: { gapOpen: boolean; paused: boolean; consentExpiresOn: string; lastSuccessAt: string | null } | null, today: string): BankFeedFreshness {
    if (!feed) return 'NONE';
    if (feed.gapOpen) return 'GAP';
    if (feed.paused) return 'PAUSED';
    if (feed.consentExpiresOn < today) return 'CONSENT_EXPIRED';
    return feed.lastSuccessAt ? 'READ' : 'NEVER_READ';
}

/** The checkpoint a feed with a gap goes back to: the newest it may stand on, or its start (`null`). */
export function rollBackTarget(checkpoints: ReadonlyArray<{ id: string; sequence: number; canRollBackTo: boolean }>): string | null {
    return [...checkpoints].sort((a, b) => b.sequence - a.sequence).find((c) => c.canRollBackTo)?.id ?? null;
}

// ─── Mapping profiles ─────────────────────────────────────────────────────

/** The columns that hold the amount, for each way a bank writes it. */
export const ERP_BANK_AMOUNT_COLUMNS: Record<BankFileMapping['amountStyle'], readonly BankFileColumn[]> = {
    SIGNED: ['amount'],
    DEBIT_CREDIT: ['debit', 'credit'],
    INDICATOR: ['amount', 'indicator'],
};
/** Columns a file may leave out. */
export const ERP_BANK_OPTIONAL_COLUMNS = ['valueDay', 'currency', 'externalId', 'reference', 'narrative', 'payer', 'payerAccount', 'balanceAfter'] as const satisfies readonly BankFileColumn[];
/** Every column a mapping may name. */
export const ERP_BANK_COLUMNS: readonly BankFileColumn[] = ['bookingDay', 'amount', 'debit', 'credit', 'indicator', ...ERP_BANK_OPTIONAL_COLUMNS];

export interface MappingForm {
    label: string;
    delimiter: BankFileMapping['delimiter'];
    encoding: BankFileMapping['encoding'];
    headerLine: string;
    dateFormat: BankFileMapping['dateFormat'];
    decimalSeparator: '.' | ',';
    amountStyle: BankFileMapping['amountStyle'];
    debitIndicator: string;
    columns: Partial<Record<BankFileColumn, string>>;
}

export function blankMappingForm(): MappingForm {
    return {
        label: '', delimiter: ';', encoding: 'utf-8', headerLine: '1', dateFormat: 'DD.MM.YYYY', decimalSeparator: ',', amountStyle: 'SIGNED', debitIndicator: '', columns: {},
    };
}

export function mappingFormOf(profile: { label: string; mapping: BankFileMapping }): MappingForm {
    const m = profile.mapping;
    return {
        label: profile.label, delimiter: m.delimiter, encoding: m.encoding, headerLine: String(m.headerLine), dateFormat: m.dateFormat, decimalSeparator: m.decimalSeparator,
        amountStyle: m.amountStyle, debitIndicator: m.debitIndicator ?? '', columns: { ...m.columns },
    };
}

export type MappingMissing = 'label' | 'headerLine' | 'bookingDay' | 'amountColumns' | 'debitIndicator' | 'columnTwice';

/** The mapping a profile is saved with, or the first thing missing. Columns the amount style does not use are left out. */
export function mappingBody(form: MappingForm): { ok: true; body: { label: string; mapping: BankFileMapping } } | { ok: false; missing: MappingMissing } {
    const label = form.label.trim();
    if (!label) return { ok: false, missing: 'label' };
    const headerLine = /^\d{1,2}$/.test(form.headerLine.trim()) ? Number(form.headerLine.trim()) : 0;
    if (headerLine < 1 || headerLine > 50) return { ok: false, missing: 'headerLine' };
    const amountColumns = ERP_BANK_AMOUNT_COLUMNS[form.amountStyle];
    const columns: Partial<Record<BankFileColumn, string>> = {};
    for (const c of ['bookingDay', ...amountColumns, ...ERP_BANK_OPTIONAL_COLUMNS] as BankFileColumn[]) {
        const header = form.columns[c]?.trim();
        if (header) columns[c] = header;
    }
    if (!columns.bookingDay) return { ok: false, missing: 'bookingDay' };
    if (amountColumns.some((c) => !columns[c])) return { ok: false, missing: 'amountColumns' };
    const debitIndicator = form.debitIndicator.trim();
    if (form.amountStyle === 'INDICATOR' && !debitIndicator) return { ok: false, missing: 'debitIndicator' };
    const headers = Object.values(columns).map((h) => h.replace(/\s+/g, ' ').toLowerCase());
    if (new Set(headers).size !== headers.length) return { ok: false, missing: 'columnTwice' };
    return {
        ok: true,
        body: {
            label,
            mapping: {
                delimiter: form.delimiter, encoding: form.encoding, headerLine, dateFormat: form.dateFormat, decimalSeparator: form.decimalSeparator, amountStyle: form.amountStyle,
                ...(form.amountStyle === 'INDICATOR' ? { debitIndicator } : {}), columns,
            },
        },
    };
}

// ─── Statement files ──────────────────────────────────────────────────────

export interface StatementForm {
    file: File | null;
    profileId: string;
    periodFrom: string;
    periodTo: string;
    opening: string;
    closing: string;
}

export type StatementMissing = 'file' | 'profile' | 'period' | 'opening' | 'closing';

const DAY_TEXT = /^\d{4}-\d{2}-\d{2}$/;

/** The first thing a statement import still needs, or null. */
export function statementMissing(form: StatementForm): StatementMissing | null {
    if (!form.file) return 'file';
    if (!form.profileId) return 'profile';
    if (!DAY_TEXT.test(form.periodFrom) || !DAY_TEXT.test(form.periodTo) || form.periodFrom > form.periodTo) return 'period';
    if (parseSignedMinor(form.opening.trim()) === null) return 'opening';
    if (parseSignedMinor(form.closing.trim()) === null) return 'closing';
    return null;
}

/** The multipart body of a statement import; `preview` asks what it would record and writes nothing. */
export function statementFormData(form: StatementForm, commandId: string, preview: boolean): FormData {
    const data = new FormData();
    data.set('file', form.file as File);
    data.set('commandId', commandId);
    data.set('profileId', form.profileId);
    data.set('periodFrom', form.periodFrom);
    data.set('periodTo', form.periodTo);
    data.set('opening', form.opening.trim());
    data.set('closing', form.closing.trim());
    if (preview) data.set('preview', 'true');
    return data;
}
