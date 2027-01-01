/**
 * What the former system hands over (Inflect Business P27.1), contract
 * `inflect-erp-migration/1`. Pure, and safe in the browser: it reads and adds
 * up, and the usecases store, hash and load.
 *
 * Every amount is decimal text in the former books' currency, exactly as the
 * source states it. The euro figure is worked out one line at a time under the
 * fixed rate, and what the rounding leaves over is one line of its own on an
 * account a person names. It is never spread over the other lines.
 */
import { minorAsText, normaliseAccountCode } from '@/lib/erp/ledger';
import { formatQuantity, tryQuantity } from '@/lib/erp/quantity';

export const MIGRATION_CONTRACT = 'inflect-erp-migration/1' as const;
export const MIGRATION_CURRENCIES = ['BGN', 'EUR'] as const;
export type MigrationCurrency = (typeof MIGRATION_CURRENCIES)[number];

/** Every kind of record, in the order they are loaded: a later one may name an earlier one. */
export const MIGRATION_KINDS = [
    'CUSTOMERS', 'SUPPLIERS', 'ITEMS', 'OPENING_BALANCES', 'OPEN_RECEIVABLES', 'OPEN_PAYABLES',
    'JOURNAL_LINES', 'ASSETS', 'BANK_CUTOFFS', 'LEAVE_BALANCES', 'PAYROLL_YTD', 'STOCK_LAYERS',
] as const;
export type MigrationKind = (typeof MIGRATION_KINDS)[number];

/** These become one opening journal, so they are loaded together. */
export const OPENING_KINDS = ['OPENING_BALANCES', 'OPEN_RECEIVABLES', 'OPEN_PAYABLES'] as const satisfies readonly MigrationKind[];
/** These stand only when a second person approved what they became. */
export const APPROVED_KINDS = [...OPENING_KINDS, 'ASSETS', 'STOCK_LAYERS'] as const satisfies readonly MigrationKind[];

export const isOpeningKind = (kind: string): boolean => (OPENING_KINDS as readonly string[]).includes(kind);
export const needsApproval = (kind: string): boolean => (APPROVED_KINDS as readonly string[]).includes(kind);

export const SET_ASIDE_CODES = ['NOT_NEEDED', 'DUPLICATE_AT_SOURCE', 'ENTERED_BY_HAND', 'SOURCE_ERROR'] as const;
export type SetAsideCode = (typeof SET_ASIDE_CODES)[number];
/** Why a pack is taken back. */
export const MIGRATION_WITHDRAW_CODES = ['SOURCE_CHANGED', 'ROWS_WRONG', 'STARTED_BY_MISTAKE', 'LOAD_REFUSED'] as const;
export type MigrationWithdrawCode = (typeof MIGRATION_WITHDRAW_CODES)[number];

/** The most rows one kind of a pack holds, and one call stages. */
export const MIGRATION_ROWS_MAX = 20_000;
export const MIGRATION_STAGE_MAX = 500;
/** A party import reads the first five registrations only, so a row with more is held. */
export const MIGRATION_REGISTRATIONS_USED = 5;

const ZERO = BigInt(0);

// ─── Rows ────────────────────────────────────────────────────────────────

export interface MigrationRegistration { registrationKind: string; countryCode: string; registrationNumber: string; validFrom: string }
export interface PartyContent {
    legalName: string; partyKind?: string; countryCode: string; currency?: string;
    /** A supplier only: its payment terms, the vendor it is, or that a person checked it is none of them. */
    paymentTermsDays?: number; vendorId?: string; notTheVendor?: boolean;
    registrations?: MigrationRegistration[];
}
export interface ItemContent {
    sku: string; itemLabel: string; itemKind?: string; unitCode: string; unitLabel: string; quantityDecimals: number;
    listPrice: string; vatRateBp: number;
}
export interface BalanceContent { accountCode: string; side: 'DEBIT' | 'CREDIT'; amount: string; costCenter?: string; project?: string; department?: string }
export interface OpenItemContent {
    partySourceId: string; accountCode: string; side: 'DEBIT' | 'CREDIT'; amount: string;
    documentRef: string; documentDay: string; dueDay?: string;
}
export interface JournalLineContent {
    /** BALANCE: what the account stood at before the first entry. ENTRY: a line of a former entry. */
    lineKind: 'BALANCE' | 'ENTRY';
    entryRef: string; entryDay: string; accountCode: string; side: 'DEBIT' | 'CREDIT'; amount: string; documentRef?: string;
}
export interface AssetComponentContent {
    label: string; cost: string; lifeMonths: number; residual?: string; taxRateBp?: number; priorBook?: string; priorTax?: string;
}
/**
 * The register takes an asset over from the cutover day's month on, so the
 * earlier depreciation is what was charged up to the end of the month before.
 */
export interface AssetContent {
    label: string; classCode: string; reference: string; acquiredOn: string; inServiceOn: string; components: AssetComponentContent[];
}
export interface BankCutoffContent {
    identifierKind: 'IBAN' | 'LOCAL'; identifier: string; accountCode: string;
    /** The statement's closing balance, in the account's own currency. */
    currency: string; statementBalance: string; statementDay: string;
    /** What the former books show, needed when the account is in a third currency. */
    booksBalance?: string;
}
export interface LeaveContent { employmentNumber: string; openingDays: number; asOf: string }
export interface PayrollContent {
    employmentNumber: string; periodCode: string;
    gross: string; insurableIncome: string; employeeInsurance: string; taxableIncome: string; incomeTax: string; netPay: string; employerInsurance: string;
}
export interface StockContent {
    warehouseCode: string; binCode: string; itemSourceId: string; quantity: string; lotCode?: string; expiryDay?: string; serialCode?: string;
    /** What the whole layer is worth, not the price of one unit. */
    layerValue: string;
    /** The stock account the former books kept it on. */
    accountCode: string;
}

export interface MigrationContentOf {
    CUSTOMERS: PartyContent; SUPPLIERS: PartyContent; ITEMS: ItemContent; OPENING_BALANCES: BalanceContent;
    OPEN_RECEIVABLES: OpenItemContent; OPEN_PAYABLES: OpenItemContent; JOURNAL_LINES: JournalLineContent; ASSETS: AssetContent;
    BANK_CUTOFFS: BankCutoffContent; LEAVE_BALANCES: LeaveContent; PAYROLL_YTD: PayrollContent; STOCK_LAYERS: StockContent;
}
export interface MigrationRowOf<K extends MigrationKind> { lineNo: number; sourceId: string; content: MigrationContentOf[K] }

export const PAYROLL_FIGURES = ['gross', 'insurableIncome', 'employeeInsurance', 'taxableIncome', 'incomeTax', 'netPay', 'employerInsurance'] as const;

type Field =
    | { t: 'text'; max: number; pattern?: RegExp }
    | { t: 'day' } | { t: 'period' } | { t: 'account' } | { t: 'flag' } | { t: 'quantity' }
    | { t: 'amount'; allow: 'POSITIVE' | 'ZERO' | 'SIGNED' }
    | { t: 'int'; min: number; max: number }
    | { t: 'oneOf'; of: readonly string[] }
    | { t: 'list'; min: number; max: number; of: Shape };
type Shape = Readonly<Record<string, Field & { opt?: true }>>;

const text = (max: number, pattern?: RegExp) => ({ t: 'text', max, pattern }) as const;
const CODE = /^[A-Z]{2}$/;
const CURRENCY = /^[A-Z]{3}$/;
/** A key of the former system: it is shown in lists, so it is letters, digits and a few marks. */
const SOURCE_ID = /^[\p{L}\p{N}][\p{L}\p{N} ._:/#№-]*$/u;
const SIDE = { t: 'oneOf', of: ['DEBIT', 'CREDIT'] } as const;
const POSITIVE = { t: 'amount', allow: 'POSITIVE' } as const;
const NOT_NEGATIVE = { t: 'amount', allow: 'ZERO' } as const;
const SIGNED = { t: 'amount', allow: 'SIGNED' } as const;

const PARTY: Shape = {
    legalName: text(200), partyKind: { ...text(20), opt: true }, countryCode: text(2, CODE), currency: { ...text(3, CURRENCY), opt: true },
    registrations: {
        t: 'list', min: 0, max: 20, opt: true,
        of: { registrationKind: { t: 'oneOf', of: ['VAT', 'COMPANY'] }, countryCode: text(2, CODE), registrationNumber: text(40), validFrom: { t: 'day' } },
    },
};
const OPEN_ITEM: Shape = {
    partySourceId: text(120, SOURCE_ID), accountCode: { t: 'account' }, side: SIDE, amount: POSITIVE,
    documentRef: text(60), documentDay: { t: 'day' }, dueDay: { t: 'day', opt: true },
};

const SHAPES: Readonly<Record<MigrationKind, Shape>> = {
    CUSTOMERS: PARTY,
    SUPPLIERS: { ...PARTY, paymentTermsDays: { t: 'int', min: 0, max: 365, opt: true }, vendorId: { ...text(60), opt: true }, notTheVendor: { t: 'flag', opt: true } },
    ITEMS: {
        sku: text(40, /^[A-Za-z0-9._/-]+$/), itemLabel: text(300), itemKind: { ...text(20), opt: true }, unitCode: text(10), unitLabel: text(60),
        quantityDecimals: { t: 'int', min: 0, max: 6 }, listPrice: NOT_NEGATIVE, vatRateBp: { t: 'int', min: 0, max: 10_000 },
    },
    OPENING_BALANCES: {
        accountCode: { t: 'account' }, side: SIDE, amount: POSITIVE,
        costCenter: { ...text(60), opt: true }, project: { ...text(60), opt: true }, department: { ...text(60), opt: true },
    },
    OPEN_RECEIVABLES: OPEN_ITEM,
    OPEN_PAYABLES: OPEN_ITEM,
    JOURNAL_LINES: {
        lineKind: { t: 'oneOf', of: ['BALANCE', 'ENTRY'] }, entryRef: text(60), entryDay: { t: 'day' }, accountCode: { t: 'account' },
        side: SIDE, amount: POSITIVE, documentRef: { ...text(60), opt: true },
    },
    ASSETS: {
        label: text(200), classCode: text(40), reference: text(120), acquiredOn: { t: 'day' }, inServiceOn: { t: 'day' },
        components: {
            t: 'list', min: 1, max: 20,
            of: {
                label: text(200), cost: POSITIVE, lifeMonths: { t: 'int', min: 1, max: 1_200 }, residual: { ...NOT_NEGATIVE, opt: true },
                taxRateBp: { t: 'int', min: 0, max: 10_000, opt: true }, priorBook: { ...NOT_NEGATIVE, opt: true }, priorTax: { ...NOT_NEGATIVE, opt: true },
            },
        },
    },
    BANK_CUTOFFS: {
        identifierKind: { t: 'oneOf', of: ['IBAN', 'LOCAL'] }, identifier: text(60), accountCode: { t: 'account' }, currency: text(3, CURRENCY),
        statementBalance: SIGNED, statementDay: { t: 'day' }, booksBalance: { ...SIGNED, opt: true },
    },
    LEAVE_BALANCES: { employmentNumber: text(40), openingDays: { t: 'int', min: 0, max: 365 }, asOf: { t: 'day' } },
    PAYROLL_YTD: {
        employmentNumber: text(40), periodCode: { t: 'period' }, gross: NOT_NEGATIVE, insurableIncome: NOT_NEGATIVE, employeeInsurance: NOT_NEGATIVE,
        taxableIncome: NOT_NEGATIVE, incomeTax: NOT_NEGATIVE, netPay: NOT_NEGATIVE, employerInsurance: NOT_NEGATIVE,
    },
    STOCK_LAYERS: {
        warehouseCode: text(40), binCode: text(40), itemSourceId: text(120, SOURCE_ID), quantity: { t: 'quantity' },
        lotCode: { ...text(80), opt: true }, expiryDay: { t: 'day', opt: true }, serialCode: { ...text(120), opt: true }, layerValue: NOT_NEGATIVE, accountCode: { t: 'account' },
    },
};

/** One thing wrong with a row. It names the field and never repeats what was typed. */
export interface RowProblem { field: string; problem: 'MISSING' | 'UNKNOWN_FIELD' | 'UNREADABLE' | 'TOO_LONG' }

const AMOUNT = /^-?(0|[1-9][0-9]{0,11})(\.[0-9]{1,2})?$/;

/** A decimal amount as minor units, or null. A minus is read only where it is asked for. */
export function sourceMinor(value: unknown): bigint | null {
    if (typeof value !== 'string' || !AMOUNT.test(value)) return null;
    const negative = value.startsWith('-');
    const [whole, frac = ''] = (negative ? value.slice(1) : value).split('.');
    const minor = BigInt(whole) * BigInt(100) + BigInt(`${frac}00`.slice(0, 2));
    return negative ? -minor : minor;
}

function isDay(value: unknown): value is string {
    if (typeof value !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)) return false;
    const at = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === value;
}

/** The field as it is kept, or a problem. */
function readField(field: Field, value: unknown, path: string, problems: RowProblem[]): unknown {
    const bad = (problem: RowProblem['problem'] = 'UNREADABLE') => { problems.push({ field: path, problem }); return undefined; };
    switch (field.t) {
        case 'text': {
            if (typeof value !== 'string') return bad();
            const kept = value.trim();
            if (kept === '') return bad('MISSING');
            if (kept.length > field.max) return bad('TOO_LONG');
            return field.pattern && !field.pattern.test(kept) ? bad() : kept;
        }
        case 'day': return isDay(value) ? value : bad();
        case 'period': return typeof value === 'string' && /^[0-9]{4}-(0[1-9]|1[0-2])$/.test(value) ? value : bad();
        case 'account': return normaliseAccountCode(value) ?? bad();
        case 'flag': return typeof value === 'boolean' ? value : bad();
        case 'oneOf': return typeof value === 'string' && field.of.includes(value) ? value : bad();
        case 'int': return typeof value === 'number' && Number.isInteger(value) && value >= field.min && value <= field.max ? value : bad();
        case 'quantity': {
            const micro = typeof value === 'string' ? tryQuantity(value.trim()) : null;
            return micro === null || micro <= ZERO ? bad() : formatQuantity(micro);
        }
        case 'amount': {
            const minor = sourceMinor(value);
            if (minor === null || (field.allow !== 'SIGNED' && minor < ZERO) || (field.allow === 'POSITIVE' && minor === ZERO)) return bad();
            return minorAsText(minor);
        }
        case 'list': {
            if (!Array.isArray(value) || value.length < field.min || value.length > field.max) return bad();
            return value.map((v, i) => readShape(field.of, v, `${path}.${i}`, problems));
        }
    }
}

function readShape(shape: Shape, value: unknown, path: string, problems: RowProblem[]): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    const at = (name: string) => (path === '' ? name : `${path}.${name}`);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        problems.push({ field: path === '' ? 'content' : path, problem: 'UNREADABLE' });
        return out;
    }
    const given = value as Record<string, unknown>;
    // The unknown name itself is not repeated: it is text somebody typed.
    if (Object.keys(given).some((k) => !Object.prototype.hasOwnProperty.call(shape, k))) problems.push({ field: path === '' ? 'content' : path, problem: 'UNKNOWN_FIELD' });
    for (const [name, field] of Object.entries(shape)) {
        const v = given[name];
        if (v === undefined || v === null || v === '') {
            if (!field.opt) problems.push({ field: at(name), problem: 'MISSING' });
            continue;
        }
        const kept = readField(field, v, at(name), problems);
        if (kept !== undefined) out[name] = kept;
    }
    return out;
}

/** Read one row strictly: every field known, none missing, each in its canonical form. */
export function readMigrationContent<K extends MigrationKind>(kind: K, value: unknown): { content: MigrationContentOf[K] } | { problems: RowProblem[] } {
    const problems: RowProblem[] = [];
    const content: unknown = readShape(SHAPES[kind], value, '', problems);
    return readWhole(kind, content, problems) ? { content } : { problems };
}

/** `readShape` found nothing wrong, so its copy holds every field of the kind and nothing else. */
function readWhole<K extends MigrationKind>(_kind: K, _content: unknown, problems: readonly RowProblem[]): _content is MigrationContentOf[K] {
    return problems.length === 0;
}

export function isSourceId(value: unknown): value is string {
    return typeof value === 'string' && value.length <= 120 && value === value.trim() && SOURCE_ID.test(value);
}

// ─── Totals ──────────────────────────────────────────────────────────────

const minorOf = (amount: string): bigint => sourceMinor(amount) ?? ZERO;
export const signedOf = (line: { side: 'DEBIT' | 'CREDIT'; amount: string }): bigint => (line.side === 'DEBIT' ? minorOf(line.amount) : -minorOf(line.amount));

function addTo(map: Map<string, bigint>, key: string, minor: bigint): void {
    map.set(key, (map.get(key) ?? ZERO) + minor);
}

/** A map of amounts as text, in the order of its keys, so the same figures are the same text. */
export function amountsAsText(map: ReadonlyMap<string, bigint>): Record<string, string> {
    return Object.fromEntries([...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => [k, minorAsText(v)]));
}

export function balancesByAccount(rows: ReadonlyArray<{ content: { accountCode: string; side: 'DEBIT' | 'CREDIT'; amount: string } }>): Map<string, bigint> {
    const out = new Map<string, bigint>();
    for (const r of rows) addTo(out, r.content.accountCode, signedOf(r.content));
    return out;
}

/** The totals of a kind that a person can check against the former system, in its currency. */
export type MigrationControls = Readonly<Record<string, string | number | Readonly<Record<string, string>>>>;

function sides(rows: ReadonlyArray<{ content: { side: 'DEBIT' | 'CREDIT'; amount: string } }>): { debit: string; credit: string } {
    let debit = ZERO;
    let credit = ZERO;
    for (const { content } of rows) {
        if (content.side === 'DEBIT') debit += minorOf(content.amount);
        else credit += minorOf(content.amount);
    }
    return { debit: minorAsText(debit), credit: minorAsText(credit) };
}

const sum = (values: readonly bigint[]): bigint => values.reduce((a, b) => a + b, ZERO);

type Rows = { readonly [K in MigrationKind]?: ReadonlyArray<MigrationRowOf<K>> };

/** Payroll states no total here: `payrollTotals` is hashed with a key instead. */
export function controlsOf(kind: MigrationKind, rows: Rows): MigrationControls {
    switch (kind) {
        case 'CUSTOMERS': case 'SUPPLIERS': case 'ITEMS': return {};
        case 'OPENING_BALANCES': {
            const r = rows.OPENING_BALANCES ?? [];
            return { ...sides(r), balances: amountsAsText(balancesByAccount(r)) };
        }
        case 'OPEN_RECEIVABLES': return { balances: amountsAsText(balancesByAccount(rows.OPEN_RECEIVABLES ?? [])) };
        case 'OPEN_PAYABLES': return { balances: amountsAsText(balancesByAccount(rows.OPEN_PAYABLES ?? [])) };
        case 'JOURNAL_LINES': {
            const entries = (rows.JOURNAL_LINES ?? []).filter((r) => r.content.lineKind === 'ENTRY');
            const days = entries.map((r) => r.content.entryDay).sort();
            return {
                ...sides(entries), entryCount: new Set(entries.map((r) => r.content.entryRef)).size,
                ...(days.length > 0 ? { firstDay: days[0], lastDay: days[days.length - 1] } : {}),
            };
        }
        case 'ASSETS': return assetTotals((rows.ASSETS ?? []).map((r) => r.content));
        case 'BANK_CUTOFFS': {
            const out = new Map<string, bigint>();
            for (const { content: c } of rows.BANK_CUTOFFS ?? []) addTo(out, c.currency, minorOf(c.statementBalance));
            return { byCurrency: amountsAsText(out) };
        }
        case 'LEAVE_BALANCES': return { days: (rows.LEAVE_BALANCES ?? []).reduce((n, r) => n + r.content.openingDays, 0) };
        case 'PAYROLL_YTD': return {};
        case 'STOCK_LAYERS': {
            const out = new Map<string, bigint>();
            for (const { content: c } of rows.STOCK_LAYERS ?? []) addTo(out, c.warehouseCode, minorOf(c.layerValue));
            return { byWarehouse: amountsAsText(out), value: minorAsText(sum([...out.values()])) };
        }
    }
}

export function assetTotals(assets: readonly AssetContent[]): { cost: string; priorBook: string; priorTax: string; components: number } {
    const parts = assets.flatMap((a) => a.components);
    return {
        cost: minorAsText(sum(parts.map((c) => minorOf(c.cost)))),
        priorBook: minorAsText(sum(parts.map((c) => minorOf(c.priorBook ?? '0')))),
        priorTax: minorAsText(sum(parts.map((c) => minorOf(c.priorTax ?? '0')))),
        components: parts.length,
    };
}

export function payrollTotals(rows: readonly PayrollContent[]): Record<string, string> {
    return Object.fromEntries(PAYROLL_FIGURES.map((f) => [f, minorAsText(sum(rows.map((r) => minorOf(r[f]))))]));
}

// ─── Proofs, asked before a pack is signed ───────────────────────────────

export interface MigrationAccount { readonly code: string; readonly controlKind: string | null; readonly postable: boolean }

/** Something that must be right before the pack is signed. Amounts are in the former currency unless it says euro. */
export interface MigrationFinding {
    readonly code: MigrationFindingCode;
    readonly rowKind: MigrationKind | null;
    readonly count?: number;
    readonly lines?: readonly number[];
    readonly accounts?: readonly string[];
    readonly amounts?: Readonly<Record<string, string>>;
    /** The day the rows must be of. */
    readonly day?: string;
}
export type MigrationFindingCode =
    | 'ERP_MIGRATION_EMPTY' | 'ERP_MIGRATION_PERIOD_NOT_OPEN' | 'ERP_MIGRATION_UNBALANCED' | 'ERP_MIGRATION_CONTROL_DIFFERS' | 'ERP_MIGRATION_OPENING_MISSING'
    | 'ERP_MIGRATION_ACCOUNT_UNKNOWN' | 'ERP_MIGRATION_ACCOUNT_KIND' | 'ERP_MIGRATION_ROUNDING_ACCOUNT' | 'ERP_MIGRATION_OPENING_TOO_LARGE'
    | 'ERP_MIGRATION_ENTRY_UNBALANCED' | 'ERP_MIGRATION_HISTORY_UNPROVEN' | 'ERP_MIGRATION_HISTORY_BESIDE_OPENING' | 'ERP_MIGRATION_BANK_DIFFERS' | 'ERP_MIGRATION_BANK_TWICE' | 'ERP_MIGRATION_BANK_DAY'
    | 'ERP_MIGRATION_PARTY_UNKNOWN' | 'ERP_MIGRATION_ITEM_UNKNOWN' | 'ERP_MIGRATION_PAYROLL_TWICE'
    | 'ERP_MIGRATION_STOCK_VALUE_DIFFERS' | 'ERP_MIGRATION_STOCK_COUNTER_ACCOUNT' | 'ERP_MIGRATION_STOCK_ACCOUNT_TWICE'
    | 'ERP_MIGRATION_ASSET_CLASS_UNKNOWN' | 'ERP_MIGRATION_ASSET_VALUE_DIFFERS';

/** The first few line numbers, enough to find the cause. */
const some = (lines: readonly number[]): number[] => [...lines].sort((a, b) => a - b).slice(0, 20);

export interface OpeningPlanLine {
    readonly rowKind: (typeof OPENING_KINDS)[number] | null;
    readonly lineNo: number | null;
    readonly accountCode: string;
    readonly side: 'DEBIT' | 'CREDIT';
    readonly amountMinor: bigint;
    readonly balance?: BalanceContent;
    readonly item?: OpenItemContent;
}

export interface OpeningPlan {
    readonly lines: readonly OpeningPlanLine[];
    /** Per receivable or payable account, in euro: what the open items come to. */
    readonly controlMinor: ReadonlyMap<string, bigint>;
    /** Signed, a debit positive: what the rounding line carries. */
    readonly roundingMinor: bigint;
    readonly totalMinor: bigint;
    readonly findings: readonly MigrationFinding[];
}

/** What the records on one account come to, a debit positive: as the source states them, and in euro one by one. */
export interface AccountDetail { readonly source: bigint; readonly euro: bigint }

/** The two accounts an asset class keeps its assets on. */
export interface AssetClassAccounts { readonly costAccount: string; readonly accumulatedAccount: string }

/** The accounts whose balance the pack also brings as stock layers, assets or bank statements. */
export function detailsOf(rows: Rows, source: MigrationCurrency, classes: ReadonlyMap<string, AssetClassAccounts>, toEuro: (minor: bigint) => bigint): Map<string, AccountDetail> {
    const out = new Map<string, { source: bigint; euro: bigint }>();
    const add = (code: string, minor: bigint, sign: 1 | -1 = 1) => {
        const d = out.get(code) ?? { source: ZERO, euro: ZERO };
        out.set(code, { source: d.source + BigInt(sign) * minor, euro: d.euro + BigInt(sign) * toEuro(minor) });
    };
    for (const { content: c } of rows.STOCK_LAYERS ?? []) add(c.accountCode, minorOf(c.layerValue));
    for (const { content: a } of rows.ASSETS ?? []) {
        const accounts = classes.get(a.classCode);
        if (!accounts) continue;
        for (const c of a.components) {
            add(accounts.costAccount, minorOf(c.cost));
            add(accounts.accumulatedAccount, minorOf(c.priorBook ?? '0'), -1);
        }
    }
    const cutoffs = rows.BANK_CUTOFFS ?? [];
    const mixed = new Set(cutoffs.filter((r) => r.content.currency !== source || r.content.booksBalance !== undefined).map((r) => r.content.accountCode));
    for (const { content: c } of cutoffs) if (!mixed.has(c.accountCode)) add(c.accountCode, minorOf(c.statementBalance));
    return out;
}

/** What a control account must be made of: open receivables, open payables, or either, by its own kind. */
const itemKindOf = (controlKind: string | null): 'OPEN_RECEIVABLES' | 'OPEN_PAYABLES' | null =>
    controlKind === 'RECEIVABLE' ? 'OPEN_RECEIVABLES' : controlKind === 'PAYABLE' ? 'OPEN_PAYABLES' : null;

/**
 * The one opening journal the balances and the open items become. A receivable
 * or payable account enters as its open items, one line each, and its balance
 * row is what those items must come to.
 */
export function planOpening(input: {
    rows: Rows;
    accounts: ReadonlyMap<string, MigrationAccount>;
    toEuro: (minor: bigint) => bigint;
    details: ReadonlyMap<string, AccountDetail>;
    roundingAccountCode: string | null;
    maxLines: number;
    maxMinor: number;
}): OpeningPlan {
    const balances = input.rows.OPENING_BALANCES ?? [];
    const items = [
        ...(input.rows.OPEN_RECEIVABLES ?? []).map((r) => ({ ...r, rowKind: 'OPEN_RECEIVABLES' as const })),
        ...(input.rows.OPEN_PAYABLES ?? []).map((r) => ({ ...r, rowKind: 'OPEN_PAYABLES' as const })),
    ];
    const findings: MigrationFinding[] = [];
    if (balances.length === 0 && items.length === 0) return { lines: [], controlMinor: new Map(), roundingMinor: ZERO, totalMinor: ZERO, findings };
    if (balances.length === 0) findings.push({ code: 'ERP_MIGRATION_OPENING_MISSING', rowKind: 'OPENING_BALANCES', count: items.length });

    const { debit, credit } = sides(balances);
    if (debit !== credit) findings.push({ code: 'ERP_MIGRATION_UNBALANCED', rowKind: 'OPENING_BALANCES', amounts: { debit, credit } });

    const named = [...new Set([...balances, ...items].map((r) => r.content.accountCode))].sort();
    const missing = named.filter((code) => !input.accounts.get(code)?.postable);
    if (missing.length > 0) findings.push({ code: 'ERP_MIGRATION_ACCOUNT_UNKNOWN', rowKind: 'OPENING_BALANCES', count: missing.length, accounts: missing.slice(0, 50) });

    const wrongKind = items.filter((r) => itemKindOf(input.accounts.get(r.content.accountCode)?.controlKind ?? null) !== r.rowKind && !missing.includes(r.content.accountCode));
    for (const kind of ['OPEN_RECEIVABLES', 'OPEN_PAYABLES'] as const) {
        const wrong = wrongKind.filter((r) => r.rowKind === kind);
        if (wrong.length > 0) findings.push({ code: 'ERP_MIGRATION_ACCOUNT_KIND', rowKind: kind, count: wrong.length, lines: some(wrong.map((r) => r.lineNo)) });
    }

    const isControl = (code: string) => itemKindOf(input.accounts.get(code)?.controlKind ?? null) !== null;
    const stated = balancesByAccount(balances);
    const under = balancesByAccount(items);
    for (const code of [...new Set([...stated.keys(), ...under.keys()])].sort()) {
        if (!isControl(code)) continue;
        const balance = stated.get(code) ?? ZERO;
        const open = under.get(code) ?? ZERO;
        if (balance !== open) {
            findings.push({
                code: 'ERP_MIGRATION_CONTROL_DIFFERS', rowKind: itemKindOf(input.accounts.get(code)?.controlKind ?? null), accounts: [code],
                amounts: { balance: minorAsText(balance), openItems: minorAsText(open), difference: minorAsText(open - balance) },
            });
        }
    }

    const lines: OpeningPlanLine[] = [];
    const controlMinor = new Map<string, bigint>();
    for (const r of balances) {
        const code = r.content.accountCode;
        if (isControl(code)) { if (!controlMinor.has(code)) controlMinor.set(code, ZERO); continue; }
        lines.push({ rowKind: 'OPENING_BALANCES', lineNo: r.lineNo, accountCode: code, side: r.content.side, amountMinor: input.toEuro(minorOf(r.content.amount)), balance: r.content });
    }
    for (const r of items) {
        const amountMinor = input.toEuro(minorOf(r.content.amount));
        lines.push({ rowKind: r.rowKind, lineNo: r.lineNo, accountCode: r.content.accountCode, side: r.content.side, amountMinor, item: r.content });
        addTo(controlMinor, r.content.accountCode, r.content.side === 'DEBIT' ? amountMinor : -amountMinor);
    }
    // An account the pack also brings record by record must hold in euro what
    // those records come to, or its month could never be reconciled. The cents
    // between the two are a line of their own on that account.
    for (const [code, detail] of [...input.details.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
        if (isControl(code) || (stated.get(code) ?? ZERO) !== detail.source || !stated.has(code)) continue;
        const held = sum(lines.filter((l) => l.accountCode === code).map((l) => (l.side === 'DEBIT' ? l.amountMinor : -l.amountMinor)));
        const cents = detail.euro - held;
        if (cents !== ZERO) lines.push({ rowKind: null, lineNo: null, accountCode: code, side: cents > ZERO ? 'DEBIT' : 'CREDIT', amountMinor: cents > ZERO ? cents : -cents });
    }
    const signed = sum(lines.map((l) => (l.side === 'DEBIT' ? l.amountMinor : -l.amountMinor)));
    // The balances agree in the former currency, so in euro they come to
    // nothing. What the lines come to instead is the rounding.
    const roundingMinor = -signed;
    if (roundingMinor !== ZERO && debit === credit) {
        const account = input.roundingAccountCode === null ? undefined : input.accounts.get(input.roundingAccountCode);
        if (!account?.postable || account.controlKind !== null) {
            findings.push({ code: 'ERP_MIGRATION_ROUNDING_ACCOUNT', rowKind: 'OPENING_BALANCES', amounts: { euro: minorAsText(roundingMinor) } });
        } else {
            lines.push({
                rowKind: null, lineNo: null, accountCode: account.code, side: roundingMinor > ZERO ? 'DEBIT' : 'CREDIT',
                amountMinor: roundingMinor > ZERO ? roundingMinor : -roundingMinor,
            });
        }
    }
    const totalMinor = sum(lines.filter((l) => l.side === 'DEBIT').map((l) => l.amountMinor));
    if (lines.length > input.maxLines || totalMinor > BigInt(input.maxMinor)) {
        findings.push({ code: 'ERP_MIGRATION_OPENING_TOO_LARGE', rowKind: 'OPENING_BALANCES', count: lines.length, amounts: { euro: minorAsText(totalMinor) } });
    }
    return { lines, controlMinor, roundingMinor, totalMinor, findings };
}

/**
 * The posted opening an earlier pack brought, for a pack with no balances of
 * its own. It is in euro, each of its lines converted by itself and the line of
 * cents left out, so lev figures may come to a cent or so beside it.
 */
export interface StandingBooks {
    readonly held: ReadonlyMap<string, bigint>;
    /** How many journal lines each account's figure is made of. */
    readonly lines: ReadonlyMap<string, number>;
    readonly source: MigrationCurrency;
    readonly toEuro: (minor: bigint) => bigint;
}
/** Half a cent for each figure that was converted by itself, on either side. None for a company that kept euro. */
const centsBeside = (standing: StandingBooks, code: string, figures: number): bigint =>
    standing.source === 'EUR' ? ZERO : BigInt(Math.floor((figures + (standing.lines.get(code) ?? 0)) / 2));
const agrees = (standing: StandingBooks, code: string, euro: bigint, figures: number): boolean => {
    const apart = (standing.held.get(code) ?? ZERO) - euro;
    return (apart < ZERO ? -apart : apart) <= centsBeside(standing, code, figures);
};

/**
 * The cents by which the standing opening is more than the pack's own stock,
 * assets and bank balances come to, by account. The signer signs them.
 */
export function standingCents(rows: Rows, classes: ReadonlyMap<string, AssetClassAccounts>, standing: StandingBooks | null): Map<string, bigint> {
    if (standing === null) return new Map();
    return new Map([...detailsOf(rows, standing.source, classes, standing.toEuro)].flatMap(([code, d]) => {
        const held = standing.held.get(code) ?? ZERO;
        return held === ZERO || held === d.euro ? [] : [[code, held - d.euro] as const];
    }));
}

/**
 * The former journal must balance entry by entry, and what the accounts stood
 * at before it plus its movements must come to the balances the pack brings,
 * or, when it brings none, to the opening that is posted already.
 */
export function proveHistory(rows: Rows, standing: StandingBooks | null = null): MigrationFinding[] {
    const history = rows.JOURNAL_LINES ?? [];
    if (history.length === 0) return [];
    const findings: MigrationFinding[] = [];
    const entries = new Map<string, { signed: bigint; lineNo: number }>();
    const closing = new Map<string, bigint>();
    let before = ZERO;
    for (const { lineNo, content } of history) {
        const signed = signedOf(content);
        addTo(closing, content.accountCode, signed);
        if (content.lineKind === 'BALANCE') { before += signed; continue; }
        const entry = entries.get(content.entryRef);
        if (entry) entry.signed += signed;
        else entries.set(content.entryRef, { signed, lineNo });
    }
    const broken = [...entries.values()].filter((e) => e.signed !== ZERO);
    if (broken.length > 0) findings.push({ code: 'ERP_MIGRATION_ENTRY_UNBALANCED', rowKind: 'JOURNAL_LINES', count: broken.length, lines: some(broken.map((e) => e.lineNo)) });
    if (before !== ZERO) findings.push({ code: 'ERP_MIGRATION_UNBALANCED', rowKind: 'JOURNAL_LINES', amounts: { difference: minorAsText(before) } });
    const stated = standing ? standing.held : balancesByAccount(rows.OPENING_BALANCES ?? []);
    const closed = (code: string) => (standing ? standing.toEuro(closing.get(code) ?? ZERO) : closing.get(code) ?? ZERO);
    const differ = [...new Set([...closing.keys(), ...stated.keys()])].sort()
        .filter((code) => (standing ? !agrees(standing, code, closed(code), 1) : closed(code) !== (stated.get(code) ?? ZERO)));
    if (differ.length > 0) {
        findings.push({
            code: standing ? 'ERP_MIGRATION_HISTORY_BESIDE_OPENING' : 'ERP_MIGRATION_HISTORY_UNPROVEN', rowKind: 'JOURNAL_LINES', count: differ.length, accounts: differ.slice(0, 50),
            amounts: Object.fromEntries(differ.slice(0, 50).map((code) => [code, minorAsText(closed(code) - (stated.get(code) ?? ZERO))])),
        });
    }
    return findings;
}

/** The day the balances of a pack are of: the end of the day before the cutover. */
export const balanceDayOf = (cutoverDay: string): string => new Date(Date.parse(`${cutoverDay}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/** Each ledger account with a cutoff must hold in the opening what the statements say, at the end of the same day. */
export function proveBanks(
    rows: Rows, source: MigrationCurrency, toEuro: (minor: bigint) => bigint, balanceDay: string, standing: StandingBooks | null = null,
): MigrationFinding[] {
    const cutoffs = rows.BANK_CUTOFFS ?? [];
    if (cutoffs.length === 0) return [];
    const findings: MigrationFinding[] = [];
    const otherDay = cutoffs.filter((r) => r.content.statementDay !== balanceDay).map((r) => r.lineNo);
    if (otherDay.length > 0) findings.push({ code: 'ERP_MIGRATION_BANK_DAY', rowKind: 'BANK_CUTOFFS', count: otherDay.length, lines: some(otherDay), day: balanceDay });
    const seen = new Set<string>();
    const twice: number[] = [];
    const unstated: number[] = [];
    // Figures in the former currency are added up before they are converted, so
    // two accounts under one ledger account do not differ by a rounding.
    const own = new Map<string, bigint>();
    const euro = new Map<string, bigint>();
    for (const { lineNo, content: c } of cutoffs) {
        const key = c.identifier.replace(/\s+/g, '').toUpperCase();
        if (seen.has(key)) twice.push(lineNo);
        seen.add(key);
        if (c.booksBalance !== undefined) addTo(own, c.accountCode, minorOf(c.booksBalance));
        else if (c.currency === source) addTo(own, c.accountCode, minorOf(c.statementBalance));
        else if (c.currency === 'EUR') addTo(euro, c.accountCode, minorOf(c.statementBalance));
        else unstated.push(lineNo);
    }
    if (twice.length > 0) findings.push({ code: 'ERP_MIGRATION_BANK_TWICE', rowKind: 'BANK_CUTOFFS', count: twice.length, lines: some(twice) });
    if (unstated.length > 0) findings.push({ code: 'ERP_MIGRATION_BANK_DIFFERS', rowKind: 'BANK_CUTOFFS', count: unstated.length, lines: some(unstated) });
    const opening = balancesByAccount(rows.OPENING_BALANCES ?? []);
    for (const code of [...new Set([...own.keys(), ...euro.keys()])].sort()) {
        const stated = toEuro(own.get(code) ?? ZERO) + (euro.get(code) ?? ZERO);
        const held = standing ? standing.held.get(code) ?? ZERO : toEuro(opening.get(code) ?? ZERO);
        if (standing ? !agrees(standing, code, stated, cutoffs.filter((r) => r.content.accountCode === code).length) : held !== stated) {
            findings.push({
                code: 'ERP_MIGRATION_BANK_DIFFERS', rowKind: 'BANK_CUTOFFS', accounts: [code],
                amounts: { euroOpening: minorAsText(held), euroStatement: minorAsText(stated), euroDifference: minorAsText(stated - held) },
            });
        }
    }
    return findings;
}

/** The register's assets must be what the opening holds on their accounts: this pack's own, or the one that is posted. */
export function proveAssets(rows: Rows, classes: ReadonlyMap<string, AssetClassAccounts>, standing: StandingBooks | null = null): MigrationFinding[] {
    const assets = rows.ASSETS ?? [];
    if (assets.length === 0) return [];
    const unknown = assets.filter((r) => !classes.has(r.content.classCode));
    if (unknown.length > 0) return [{ code: 'ERP_MIGRATION_ASSET_CLASS_UNKNOWN', rowKind: 'ASSETS', count: unknown.length, lines: some(unknown.map((r) => r.lineNo)) }];
    if (standing) {
        const components = assets.reduce((n, a) => n + a.content.components.length, 0);
        return [...detailsOf({ ASSETS: assets }, standing.source, classes, standing.toEuro)].sort(([a], [b]) => (a < b ? -1 : 1)).filter(([code, d]) => !agrees(standing, code, d.euro, components)).map(([code, d]) => {
            const held = standing.held.get(code) ?? ZERO;
            return {
                code: 'ERP_MIGRATION_ASSET_VALUE_DIFFERS' as const, rowKind: 'ASSETS' as const, accounts: [code],
                amounts: { euroOpening: minorAsText(held), euroAssets: minorAsText(d.euro), euroDifference: minorAsText(d.euro - held) },
            };
        });
    }
    if ((rows.OPENING_BALANCES ?? []).length === 0) return [];
    const stated = balancesByAccount(rows.OPENING_BALANCES ?? []);
    const kept = detailsOf({ ASSETS: assets }, 'EUR', classes, (m) => m);
    return [...kept.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).filter(([code, d]) => (stated.get(code) ?? ZERO) !== d.source).map(([code, d]) => ({
        code: 'ERP_MIGRATION_ASSET_VALUE_DIFFERS' as const, rowKind: 'ASSETS' as const, accounts: [code],
        amounts: { balance: minorAsText(stated.get(code) ?? ZERO), assets: minorAsText(d.source) },
    }));
}

/**
 * Stock value enters the books once. Either the opening balances already carry
 * exactly these layers on their account, or they carry none of it and the pack
 * names the account the value comes from. Anything between is a difference.
 *
 * `standing` is what an opening brought earlier holds: it is asked when this
 * pack brings no balances of its own.
 */
export function proveStock(rows: Rows, input: {
    accounts: ReadonlyMap<string, MigrationAccount>; standing: StandingBooks | null; stockCounterAccountCode: string | null; toEuro: (minor: bigint) => bigint;
}): MigrationFinding[] {
    const layers = rows.STOCK_LAYERS ?? [];
    if (layers.length === 0) return [];
    const findings: MigrationFinding[] = [];
    const keptOn = new Map<string, string>();
    const twice = layers.filter(({ content: c }) => {
        const key = `${c.warehouseCode}|${c.itemSourceId}`;
        const before = keptOn.get(key);
        keptOn.set(key, before ?? c.accountCode);
        return before !== undefined && before !== c.accountCode;
    });
    if (twice.length > 0) findings.push({ code: 'ERP_MIGRATION_STOCK_ACCOUNT_TWICE', rowKind: 'STOCK_LAYERS', count: twice.length, lines: some(twice.map((r) => r.lineNo)) });
    const own = (rows.OPENING_BALANCES ?? []).length > 0;
    const stated = balancesByAccount(rows.OPENING_BALANCES ?? []);
    const outside: string[] = [];
    for (const [code, d] of [...detailsOf({ STOCK_LAYERS: layers }, 'EUR', new Map(), own ? (m) => m : input.toEuro).entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
        const opened = own ? stated.get(code) ?? ZERO : input.standing?.held.get(code) ?? ZERO;
        const beside = !own && input.standing && opened !== ZERO && agrees(input.standing, code, d.euro, layers.filter((r) => r.content.accountCode === code).length);
        if (opened === d.euro || beside) {
            const account = input.accounts.get(code);
            if (d.euro !== ZERO && account?.postable && account.controlKind !== 'INVENTORY') findings.push({ code: 'ERP_MIGRATION_ACCOUNT_KIND', rowKind: 'STOCK_LAYERS', accounts: [code] });
        } else if (opened === ZERO) outside.push(code);
        else findings.push({ code: 'ERP_MIGRATION_STOCK_VALUE_DIFFERS', rowKind: 'STOCK_LAYERS', accounts: [code], amounts: { balance: minorAsText(opened), layers: minorAsText(d.euro) } });
    }
    const counter = input.stockCounterAccountCode === null ? undefined : input.accounts.get(input.stockCounterAccountCode);
    if (outside.length > 0 && (!counter?.postable || counter.controlKind !== null)) findings.push({ code: 'ERP_MIGRATION_STOCK_COUNTER_ACCOUNT', rowKind: 'STOCK_LAYERS', accounts: outside });
    return findings;
}

/** What the opening writes on each account, in euro, a debit positive, the rounding line with it. */
export function openedByAccount(plan: OpeningPlan): Map<string, bigint> {
    const out = new Map<string, bigint>();
    for (const l of plan.lines) addTo(out, l.accountCode, l.side === 'DEBIT' ? l.amountMinor : -l.amountMinor);
    return out;
}

/** Rows that name a customer, a supplier or an item nobody brought. */
export function proveReferences(rows: Rows, known: { customers: ReadonlySet<string>; suppliers: ReadonlySet<string>; items: ReadonlySet<string> }): MigrationFinding[] {
    const out: MigrationFinding[] = [];
    const ask = (rowKind: MigrationKind, code: MigrationFindingCode, wanted: ReadonlyArray<{ lineNo: number; key: string }>, have: ReadonlySet<string>) => {
        const lost = wanted.filter((w) => !have.has(w.key));
        if (lost.length > 0) out.push({ code, rowKind, count: lost.length, lines: some(lost.map((w) => w.lineNo)) });
    };
    const own = (kind: 'CUSTOMERS' | 'SUPPLIERS' | 'ITEMS', more: ReadonlySet<string>) => new Set([...(rows[kind] ?? []).map((r) => r.sourceId), ...more]);
    ask('OPEN_RECEIVABLES', 'ERP_MIGRATION_PARTY_UNKNOWN', (rows.OPEN_RECEIVABLES ?? []).map((r) => ({ lineNo: r.lineNo, key: r.content.partySourceId })), own('CUSTOMERS', known.customers));
    ask('OPEN_PAYABLES', 'ERP_MIGRATION_PARTY_UNKNOWN', (rows.OPEN_PAYABLES ?? []).map((r) => ({ lineNo: r.lineNo, key: r.content.partySourceId })), own('SUPPLIERS', known.suppliers));
    ask('STOCK_LAYERS', 'ERP_MIGRATION_ITEM_UNKNOWN', (rows.STOCK_LAYERS ?? []).map((r) => ({ lineNo: r.lineNo, key: r.content.itemSourceId })), own('ITEMS', known.items));
    const months = new Set<string>();
    const twice: number[] = [];
    for (const { lineNo, content } of rows.PAYROLL_YTD ?? []) {
        const key = `${content.employmentNumber}|${content.periodCode}`;
        if (months.has(key)) twice.push(lineNo);
        months.add(key);
    }
    if (twice.length > 0) out.push({ code: 'ERP_MIGRATION_PAYROLL_TWICE', rowKind: 'PAYROLL_YTD', count: twice.length, lines: some(twice) });
    return out;
}

// ─── The manifest ────────────────────────────────────────────────────────

export interface ManifestPart {
    readonly rowKind: MigrationKind;
    readonly rowCount: number;
    /** Over every row in order. Payroll's is keyed, like its totals. */
    readonly rowsHash: string | null;
    readonly controls: MigrationControls;
}

export interface MigrationManifest {
    readonly contract: typeof MIGRATION_CONTRACT;
    readonly bookId: string;
    readonly packNo: number;
    readonly sourceLabel: string;
    readonly sourceExportedAt: string;
    readonly cutoverDay: string;
    readonly sourceCurrency: MigrationCurrency;
    readonly roundingAccountCode: string | null;
    readonly stockCounterAccountCode: string | null;
    /** In euro, signed. */
    readonly rounding: string;
    /** What the opening journal is to write on each account, in euro, a debit positive. Empty when the pack brings none. */
    readonly opening: Readonly<Record<string, string>>;
    /** In euro, by account: the cents the opening posted earlier holds beside this pack's own stock, assets and bank balances. */
    readonly standingCents: Readonly<Record<string, string>>;
    /** One entry per kind, always all of them: a kind with no rows says so. */
    readonly parts: readonly ManifestPart[];
}

export function manifestPart(manifest: unknown, kind: MigrationKind): ManifestPart | null {
    const parts = (manifest as MigrationManifest | null)?.parts;
    return Array.isArray(parts) ? parts.find((p: ManifestPart) => p.rowKind === kind) ?? null : null;
}

// ─── Acceptance ──────────────────────────────────────────────────────────

export type MigrationDifferenceCode =
    | 'ROWS_WAITING' | 'ROWS_HELD' | 'NOT_APPROVED' | 'NOT_LOADED' | 'COUNT_DIFFERS' | 'AMOUNT_DIFFERS' | 'MONTHS_DIFFER' | 'RECORD_MISSING'
    /** The rows are no longer the ones that were signed. */
    | 'ROWS_CHANGED';
export interface MigrationDifference { readonly code: MigrationDifferenceCode; readonly key?: string; readonly expected?: string; readonly found?: string }

/** What the rows a person left out come to. */
export interface SetAsideValue {
    /** In euro, by account, a debit positive. Null for bank and pay: only the rows themselves say it, to whoever holds the key. */
    readonly amounts: Readonly<Record<string, string>> | null;
    /** The posted opening holds an amount on one of their accounts, with no record under it. */
    readonly inOpening: boolean;
}

/** One kind as it reads now against what was signed. Payroll carries no figure at all. */
export interface MigrationReadingPart {
    readonly rowKind: MigrationKind;
    readonly packNo: number;
    /** ALL_SET_ASIDE: rows were signed, and a person left out every one, so nothing of this kind was brought. */
    readonly state: 'NONE' | 'MATCHES' | 'DIFFERS' | 'ALL_SET_ASIDE';
    readonly signed: number;
    readonly loaded: number;
    readonly setAside: number;
    readonly setAsideByCode?: Readonly<Record<string, number>>;
    readonly setAsideValue?: SetAsideValue;
    readonly waiting: number;
    readonly held: number;
    readonly heldByCode?: Readonly<Record<string, number>>;
    readonly differences: readonly MigrationDifference[];
}

/** Compare two sets of figures by key. Equal keys with equal amounts say nothing. */
export function compareAmounts(expected: ReadonlyMap<string, bigint>, found: ReadonlyMap<string, bigint>): Array<{ code: 'AMOUNT_DIFFERS'; key: string; expected: string; found: string }> {
    return [...new Set([...expected.keys(), ...found.keys()])].sort()
        .filter((k) => (expected.get(k) ?? ZERO) !== (found.get(k) ?? ZERO))
        .map((key) => ({ code: 'AMOUNT_DIFFERS' as const, key, expected: minorAsText(expected.get(key) ?? ZERO), found: minorAsText(found.get(key) ?? ZERO) }));
}

/** What was left out is no difference by itself, but whoever accepts says that they saw it. */
export const setAsideNeedsConfirming = (p: Pick<MigrationReadingPart, 'state' | 'setAsideValue'>): boolean => p.state === 'ALL_SET_ASIDE' || p.setAsideValue?.inOpening === true;

/** Whether the pack as a whole may be accepted: something was signed, and every kind reads as signed. */
export function readingAccepts(parts: readonly MigrationReadingPart[]): boolean {
    return parts.some((p) => p.state === 'MATCHES') && parts.every((p) => p.state !== 'DIFFERS');
}
