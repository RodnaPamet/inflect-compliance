/**
 * Client-side helpers of the screens that bring records over from a former
 * system (Inflect Business P27.1): the API paths, what the reads return as the
 * browser holds it, the badge of each state, what a set of records waits for,
 * the totals to compare with the former system, and which sentence each code
 * has.
 *
 * Client-safe: the only server names here are types.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import type { previewErpMigrationManifest, listErpMigrationPacks, listErpMigrationRows } from '@/app-layer/usecases/erp/cutover/migration-packs';
import type { readErpMigrationReading } from '@/app-layer/usecases/erp/cutover/migration-accept';
import type { packView } from '@/app-layer/usecases/erp/cutover/migration-view';
import type { Wire } from '../ledger-ui';
import { needsApproval, type ManifestPart, type MigrationDifferenceCode, type MigrationFindingCode, type MigrationKind, type MigrationManifest, type MigrationReadingPart } from './migration';

// ─── What the API returns, as the browser holds it ────────────────────────

type PackStatus = (typeof MIGRATION_PACK_STATUSES)[number];
type RowStatus = (typeof MIGRATION_ROW_STATUSES)[number];
/** A state is a plain string to Prisma and one of a closed list by the table's CHECK, so the browser holds the list. */
export type MigrationPackRow = Omit<Wire<Awaited<ReturnType<typeof listErpMigrationPacks>>['items'][number]>, 'packStatus'> & { packStatus: PackStatus };
export interface MigrationPackList { items: MigrationPackRow[]; truncated: boolean }
type PackRead = Wire<Awaited<ReturnType<typeof packView>>>;
/** The manifest and the accepted reading are kept as JSON that only the server writes. */
export type MigrationPackWire = Omit<PackRead, 'packStatus' | 'manifestJson' | 'readingJson'> & {
    packStatus: PackStatus;
    manifestJson: MigrationManifest | null;
    readingJson: { parts: MigrationReadingPart[] } | null;
};
/** A pack as the page gives it to the browser. Its state is one the screens know. */
export const isMigrationPackWire = (v: { packStatus: string }): v is MigrationPackWire => MIGRATION_PACK_STATUSES.some((s) => s === v.packStatus);
export type MigrationPartWire = MigrationPackWire['parts'][number];
export type MigrationPreviewWire = Omit<Wire<Awaited<ReturnType<typeof previewErpMigrationManifest>>>, 'manifest'> & { manifest: MigrationManifest };
export type MigrationReadingWire = Wire<Awaited<ReturnType<typeof readErpMigrationReading>>>;
type RowsRead = Wire<Awaited<ReturnType<typeof listErpMigrationRows>>>;
export type MigrationRowWire = Omit<RowsRead['rows'][number], 'rowStatus'> & { rowStatus: RowStatus };
export type MigrationRowsWire = Omit<RowsRead, 'rows'> & { rows: MigrationRowWire[] };

// ─── Paths ────────────────────────────────────────────────────────────────

export const MIGRATION_ROWS_PAGE = 50;
export const migrationPacksPath = (bookId: string) => `/erp/books/${encodeURIComponent(bookId)}/migration-packs`;
export const migrationPackPath = (packId: string) => `/erp/migration-packs/${encodeURIComponent(packId)}`;
export function migrationRowsPath(packId: string, query: { rowKind: string; rowStatus?: string; afterLine?: number }): string {
    const q = new URLSearchParams({ rowKind: query.rowKind, limit: String(MIGRATION_ROWS_PAGE) });
    if (query.rowStatus) q.set('rowStatus', query.rowStatus);
    if (query.afterLine) q.set('afterLine', String(query.afterLine));
    return `${migrationPackPath(packId)}/rows?${q}`;
}
export function migrationManifestPath(packId: string, accounts: { rounding?: string; stockCounter?: string } = {}): string {
    const q = new URLSearchParams();
    if (accounts.rounding) q.set('roundingAccountCode', accounts.rounding);
    if (accounts.stockCounter) q.set('stockCounterAccountCode', accounts.stockCounter);
    return `${migrationPackPath(packId)}/manifest${q.size > 0 ? `?${q}` : ''}`;
}
export const migrationListHref = (tenantSlug: string, bookId: string) => `/t/${tenantSlug}/erp/migration?book=${encodeURIComponent(bookId)}`;
export const migrationPackHref = (tenantSlug: string, packId: string) => `/t/${tenantSlug}/erp/migration/${encodeURIComponent(packId)}`;

// ─── States ───────────────────────────────────────────────────────────────

export const MIGRATION_PACK_STATUSES = ['STAGING', 'SIGNED', 'ACCEPTED', 'WITHDRAWN'] as const;
export const MIGRATION_ROW_STATUSES = ['WAITING', 'LOADED', 'HELD', 'SET_ASIDE'] as const;
export const MIGRATION_PACK_VARIANT = { STAGING: 'neutral', SIGNED: 'info', ACCEPTED: 'success', WITHDRAWN: 'neutral' } as const satisfies Record<PackStatus, StatusBadgeVariant>;
export const MIGRATION_ROW_VARIANT = { WAITING: 'neutral', LOADED: 'success', HELD: 'warning', SET_ASIDE: 'neutral' } as const satisfies Record<RowStatus, StatusBadgeVariant>;
export const MIGRATION_READING_VARIANT = { NONE: 'neutral', MATCHES: 'success', DIFFERS: 'error', ALL_SET_ASIDE: 'warning' } as const satisfies Record<MigrationReadingPart['state'], StatusBadgeVariant>;

/** Where one kind stands, in words a person can act on. */
export type MigrationStanding = 'NONE' | 'UPLOADED' | 'TO_BRING' | 'HELD' | 'APPROVAL' | 'IN_ERP' | 'WITHDRAWN';
export const MIGRATION_STANDING_VARIANT: Readonly<Record<MigrationStanding, StatusBadgeVariant>> = {
    NONE: 'neutral', UPLOADED: 'neutral', TO_BRING: 'info', HELD: 'warning', APPROVAL: 'info', IN_ERP: 'success', WITHDRAWN: 'neutral',
};
export function migrationStanding(part: MigrationPartWire | undefined, packStatus: MigrationPackRow['packStatus']): MigrationStanding {
    if (!part || part.rowCount === 0) return 'NONE';
    if (part.partStatus === 'WITHDRAWN') return 'WITHDRAWN';
    if (part.partStatus === 'APPROVED') return 'IN_ERP';
    if (part.partStatus === 'LOADED') return needsApproval(part.rowKind) ? 'APPROVAL' : 'IN_ERP';
    if (packStatus === 'STAGING') return 'UPLOADED';
    // The opening is written as one entry, and its records wait for that entry.
    if (part.targetId !== null) return 'APPROVAL';
    return part.held > 0 && part.waiting === 0 ? 'HELD' : 'TO_BRING';
}

/** The one thing a set of records waits for next. */
export const MIGRATION_NEXT = ['UPLOAD', 'SIGN', 'SIGNER', 'LOAD', 'LOADER', 'HELD', 'APPROVAL', 'ANOTHER', 'ACCEPT', 'ACCEPTER', 'ACCEPTED', 'WITHDRAWN'] as const;
export type MigrationNext = (typeof MIGRATION_NEXT)[number];
export function migrationNext(pack: MigrationPackWire): MigrationNext {
    if (pack.packStatus === 'ACCEPTED' || pack.packStatus === 'WITHDRAWN') return pack.packStatus;
    if (pack.packStatus === 'STAGING') {
        if (!pack.parts.some((p) => p.rowCount > 0)) return 'UPLOAD';
        return pack.can.sign ? 'SIGN' : 'SIGNER';
    }
    const standings = new Set(pack.parts.map((p) => migrationStanding(p, pack.packStatus)));
    if (standings.has('TO_BRING')) return pack.can.loadKinds.length > 0 ? 'LOAD' : 'LOADER';
    if (standings.has('HELD')) return 'HELD';
    if (standings.has('APPROVAL')) return 'APPROVAL';
    if (pack.acceptNeedsAnother) return 'ANOTHER';
    return pack.can.accept ? 'ACCEPT' : 'ACCEPTER';
}

/** The page where a kind that waits for a decision is decided. */
export function migrationApprovalHref(tenantSlug: string, bookId: string, part: MigrationPartWire): string | null {
    const base = `/t/${tenantSlug}/erp`;
    const book = `book=${encodeURIComponent(bookId)}`;
    if (part.rowKind === 'ASSETS') return `${base}/assets?${book}`;
    if (part.rowKind === 'STOCK_LAYERS') return `${base}/stock-value?${book}&view=changes`;
    return part.targetId ? `${base}/journals/${encodeURIComponent(part.targetId)}` : null;
}

// ─── Totals ───────────────────────────────────────────────────────────────

export const MIGRATION_TOTALS = ['debit', 'credit', 'account', 'entryCount', 'firstDay', 'lastDay', 'cost', 'priorBook', 'priorTax', 'components', 'bank', 'days', 'warehouse', 'value'] as const;
export type MigrationTotalLabel = (typeof MIGRATION_TOTALS)[number];
export interface MigrationTotal {
    readonly label: MigrationTotalLabel;
    /** The account, warehouse or currency the figure is of. */
    readonly name: string | null;
    readonly value: string;
    /** Null for a count or a day. */
    readonly currency: string | null;
}
const COUNTS: ReadonlySet<string> = new Set(['entryCount', 'firstDay', 'lastDay', 'components', 'days']);
const MAPS: Readonly<Record<string, MigrationTotalLabel>> = { balances: 'account', byCurrency: 'bank', byWarehouse: 'warehouse' };

/** The totals of one kind to check against the former system, in its currency. Payroll has none on purpose. */
export function migrationTotals(part: ManifestPart, sourceCurrency: string): MigrationTotal[] {
    const out: MigrationTotal[] = [];
    for (const [key, value] of Object.entries(part.controls)) {
        if (typeof value === 'object') {
            const label = MAPS[key];
            if (label) for (const [name, amount] of Object.entries(value)) out.push({ label, name, value: amount, currency: label === 'bank' ? name : sourceCurrency });
        } else {
            const label = MIGRATION_TOTALS.find((l) => l === key);
            if (label) out.push({ label, name: null, value: String(value), currency: COUNTS.has(key) ? null : sourceCurrency });
        }
    }
    return out;
}

/** An amount of the server's in its currency and the reader's locale. Zero is said, never left out. */
export function migrationMoney(text: string, currency: string, locale: string): string {
    const n = Number(text);
    if (!Number.isFinite(n)) return text;
    try {
        return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(n);
    } catch {
        return `${text} ${currency}`;
    }
}

/** Changes whenever anything about a set does, so what was read beside it is read again. */
export const migrationStamp = (pack: MigrationPackWire): string =>
    [pack.version, ...pack.parts.map((p) => `${p.version}.${p.rowCount}.${p.waiting}.${p.held}.${p.setAside}`)].join(':');

// ─── Rows ─────────────────────────────────────────────────────────────────

const textOf = (content: Readonly<Record<string, unknown>>, key: string): string | null => {
    const value = content[key];
    return typeof value === 'string' && value !== '' ? value : typeof value === 'number' ? String(value) : null;
};
const ROW_NAMES: Readonly<Record<MigrationKind, readonly string[]>> = {
    CUSTOMERS: ['legalName'], SUPPLIERS: ['legalName'], ITEMS: ['sku', 'itemLabel'], OPENING_BALANCES: ['accountCode'],
    OPEN_RECEIVABLES: ['documentRef', 'accountCode'], OPEN_PAYABLES: ['documentRef', 'accountCode'], JOURNAL_LINES: ['entryRef', 'entryDay', 'accountCode'], ASSETS: ['label'],
    BANK_CUTOFFS: ['identifier', 'accountCode'], LEAVE_BALANCES: ['employmentNumber'], PAYROLL_YTD: ['employmentNumber', 'periodCode'], STOCK_LAYERS: ['warehouseCode', 'binCode', 'itemSourceId'],
};
const ROW_AMOUNTS: Readonly<Partial<Record<MigrationKind, string>>> = {
    ITEMS: 'listPrice', OPENING_BALANCES: 'amount', OPEN_RECEIVABLES: 'amount', OPEN_PAYABLES: 'amount', JOURNAL_LINES: 'amount', BANK_CUTOFFS: 'statementBalance', PAYROLL_YTD: 'gross', STOCK_LAYERS: 'layerValue',
};
/** What a row is, in a few words, and its amount and side where it has them. Null when its content is withheld. */
export function migrationRowSummary(kind: MigrationKind, content: unknown, sourceCurrency: string): { name: string; amount: string | null; currency: string; side: 'DEBIT' | 'CREDIT' | null } | null {
    if (!content || typeof content !== 'object') return null;
    const c = content as Readonly<Record<string, unknown>>;
    const amountKey = ROW_AMOUNTS[kind];
    const side = c.side === 'DEBIT' || c.side === 'CREDIT' ? c.side : null;
    return {
        name: ROW_NAMES[kind].flatMap((key) => textOf(c, key) ?? []).join(' · '),
        amount: amountKey ? textOf(c, amountKey) : null,
        currency: (kind === 'BANK_CUTOFFS' ? textOf(c, 'currency') : null) ?? sourceCurrency,
        side,
    };
}

// ─── Codes and their sentences ────────────────────────────────────────────

const keyIn = <T extends string>(known: readonly T[], code: string | null | undefined): T | 'generic' => known.find((k) => k === code) ?? 'generic';

/** Why a record is held (`erp.migration.outcome.<code>`). ERP's own commands may refuse with others, which read as the generic one. */
export const MIGRATION_OUTCOMES = [
    'ERP_MIGRATION_WAITS_FOR_APPROVAL', 'ERP_MIGRATION_ITEM_NOT_LOADED', 'ERP_MIGRATION_BIN_UNKNOWN', 'ERP_MIGRATION_SERIAL_QUANTITY', 'ERP_MIGRATION_SERIAL_TWICE',
    'ERP_MIGRATION_LOT_EXPIRY_DIFFERS', 'ERP_MIGRATION_STOCK_ACCOUNT_TWICE', 'ERP_MIGRATION_WAREHOUSE_UNKNOWN', 'ERP_MIGRATION_WAREHOUSE_VALUED', 'ERP_MIGRATION_WAREHOUSE_WAITS',
    'ERP_MIGRATION_WAREHOUSE_TOO_LARGE', 'ERP_MIGRATION_STOCK_REJECTED', 'ERP_MIGRATION_ASSET_CLASS_UNKNOWN', 'ERP_MIGRATION_ASSET_GIVEN_UP', 'ERP_MIGRATION_BANK_ACCOUNT_MISSING',
    'ERP_MIGRATION_BANK_LEDGER_DIFFERS', 'ERP_MIGRATION_BANK_STATEMENT_DIFFERS', 'ERP_MIGRATION_RECORD_SHARED', 'ERP_MIGRATION_REGISTRATIONS_MAX', 'ERP_MIGRATION_UNIT_DIFFERS',
    'ERP_MIGRATION_ITEM_DIFFERS', 'ERP_MIGRATION_PARTY_NOT_LOADED', 'ERP_MIGRATION_EMPLOYMENT_UNKNOWN', 'ERP_MIGRATION_PERIOD_AFTER_CUTOVER', 'ERP_IMPORT_LINE_UNREADABLE',
] as const;
export const migrationOutcomeKey = (code: string | null | undefined) => keyIn(MIGRATION_OUTCOMES, code);

/** What must be right before a set is signed (`erp.migration.finding.<code>`). */
export const MIGRATION_FINDINGS: Readonly<Record<MigrationFindingCode, true>> = {
    ERP_MIGRATION_EMPTY: true, ERP_MIGRATION_PERIOD_NOT_OPEN: true, ERP_MIGRATION_UNBALANCED: true, ERP_MIGRATION_CONTROL_DIFFERS: true, ERP_MIGRATION_OPENING_MISSING: true,
    ERP_MIGRATION_ACCOUNT_UNKNOWN: true, ERP_MIGRATION_ACCOUNT_KIND: true, ERP_MIGRATION_ROUNDING_ACCOUNT: true, ERP_MIGRATION_OPENING_TOO_LARGE: true,
    ERP_MIGRATION_ENTRY_UNBALANCED: true, ERP_MIGRATION_HISTORY_UNPROVEN: true, ERP_MIGRATION_BANK_DIFFERS: true, ERP_MIGRATION_BANK_TWICE: true, ERP_MIGRATION_PARTY_UNKNOWN: true,
    ERP_MIGRATION_ITEM_UNKNOWN: true, ERP_MIGRATION_PAYROLL_TWICE: true, ERP_MIGRATION_STOCK_VALUE_DIFFERS: true, ERP_MIGRATION_STOCK_COUNTER_ACCOUNT: true,
    ERP_MIGRATION_STOCK_ACCOUNT_TWICE: true, ERP_MIGRATION_ASSET_CLASS_UNKNOWN: true, ERP_MIGRATION_ASSET_VALUE_DIFFERS: true, ERP_MIGRATION_BANK_DAY: true, ERP_MIGRATION_HISTORY_BESIDE_OPENING: true,
};
export const migrationFindingKey = (code: string) => keyIn(Object.keys(MIGRATION_FINDINGS), code);

/** The figures a finding names. Any other name is an account of the book. */
export const MIGRATION_FINDING_AMOUNTS = ['debit', 'credit', 'balance', 'openItems', 'difference', 'euro', 'euroOpening', 'euroStatement', 'euroAssets', 'euroDifference', 'assets', 'layers'] as const;
export function migrationFindingAmounts(finding: { code: string; amounts?: Readonly<Record<string, string>> }, sourceCurrency: string) {
    return Object.entries(finding.amounts ?? {}).map(([name, value]) => {
        const label = MIGRATION_FINDING_AMOUNTS.find((l) => l === name) ?? null;
        const euro = name.startsWith('euro') || finding.code === 'ERP_MIGRATION_STOCK_VALUE_DIFFERS' || finding.code === 'ERP_MIGRATION_HISTORY_BESIDE_OPENING';
        return { label, account: label ? null : name, value, currency: euro ? 'EUR' : sourceCurrency };
    });
}

export const MIGRATION_DIFFERENCES: Readonly<Record<MigrationDifferenceCode, true>> = {
    ROWS_WAITING: true, ROWS_HELD: true, NOT_APPROVED: true, NOT_LOADED: true, COUNT_DIFFERS: true, AMOUNT_DIFFERS: true, MONTHS_DIFFER: true, RECORD_MISSING: true, ROWS_CHANGED: true,
};
export const migrationDifferenceKey = (code: string) => keyIn(Object.keys(MIGRATION_DIFFERENCES), code);

/** What a difference is about: a record by its line, an account, one of an asset's figures. An id is never shown. */
export const MIGRATION_PLACES = ['line', 'account', 'opening', 'cost', 'priorBook', 'priorTax', 'stock'] as const;
export function migrationPlace(key: string | undefined): { place: (typeof MIGRATION_PLACES)[number]; name: string } | null {
    if (!key) return null;
    const line = /^line (\d+)$/.exec(key);
    if (line) return { place: 'line', name: line[1] };
    if (key === 'ErpJournal') return { place: 'opening', name: '' };
    if (key === 'cost' || key === 'priorBook' || key === 'priorTax') return { place: key, name: '' };
    return key.includes('|') ? { place: 'stock', name: '' } : { place: 'account', name: key };
}

/** Every refusal the screens have a sentence for (`erp.migration.refusal.<code>`). */
export const MIGRATION_REFUSALS = [
    'ERP_STALE_VERSION', 'ERP_COMMAND_REUSED', 'ERP_FIELD_INVALID', 'ERP_PERSON_REQUIRED', 'ERP_SECRET_REFUSED', 'ERP_BOOK_ARCHIVED', 'ERP_PAYROLL_VIEW_REQUIRED',
    'ERP_MIGRATION_LINES_DIFFER', 'ERP_MIGRATION_LINES_GAP', 'ERP_MIGRATION_ROWS_UNREADABLE', 'ERP_MIGRATION_SOURCE_ID_TWICE', 'ERP_MIGRATION_KIND_TAKEN', 'ERP_MIGRATION_NOT_STAGING',
    'ERP_MIGRATION_NOT_SIGNED', 'ERP_MIGRATION_ROWS_COUNT', 'ERP_MIGRATION_LINES_MAX', 'ERP_MIGRATION_MANIFEST_CHANGED', 'ERP_MIGRATION_NOT_PROVEN', 'ERP_MIGRATION_PART_LOADING',
    'ERP_MIGRATION_OPENING_WAITS', 'ERP_MIGRATION_STOCK_WAITS', 'ERP_MIGRATION_ASSET_STANDS', 'ERP_MIGRATION_KIND_EMPTY', 'ERP_MIGRATION_OPENING_WHOLE', 'ERP_MIGRATION_ROW_NOT_HELD',
    'ERP_MIGRATION_ROW_LOADING', 'ERP_MIGRATION_OPENING_NOT_POSTED', 'ERP_MIGRATION_STOCK_VALUE_DIFFERS', 'ERP_MIGRATION_STOCK_MOVED', 'ERP_MIGRATION_SELF_APPROVAL', 'ERP_MIGRATION_DIFFERS',
    'ERP_MIGRATION_SET_ASIDE_UNCONFIRMED', 'NO_ANSWER',
] as const;
export const migrationRefusalKey = (reason: string | null | undefined) => keyIn(MIGRATION_REFUSALS, reason);

/** Every reason a file is not taken (`erp.migration.csv.<reason>`), and what is wrong with a cell (`erp.migration.cell.<problem>`). */
export const MIGRATION_CSV_REASONS = ['EMPTY', 'TOO_LARGE', 'NOT_UTF8', 'QUOTE_OPEN', 'TOO_MANY', 'HEADINGS_MISSING', 'HEADINGS_UNKNOWN', 'HEADINGS_TWICE', 'LINES', 'UNREADABLE'] as const;
export const MIGRATION_CELL_PROBLEMS = ['MISSING', 'UNREADABLE', 'TOO_LONG', 'TWICE', 'DIFFERS', 'EXTRA_CELLS'] as const;
