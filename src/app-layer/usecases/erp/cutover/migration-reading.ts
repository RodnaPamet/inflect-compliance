/**
 * What ERP holds now of what a pack brought (Inflect Business P27.1).
 *
 * Every figure here is read from the live records, never from what the load
 * said it did, and compared with the rows and the manifest a person signed.
 * Payroll says only that it matches or differs, and bank, leave and asset rows
 * are named by their line.
 */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { canonicalJson } from '@/lib/canonical-json';
import { dateAsDay } from '@/lib/erp/books';
import {
    MIGRATION_KINDS, MIGRATION_ROWS_MAX, amountsAsText, compareAmounts, controlsOf, detailsOf, isOpeningKind, manifestPart, needsApproval, payrollTotals, sourceMinor,
    type MigrationCurrency, type MigrationDifference, type MigrationKind, type MigrationManifest, type MigrationReadingPart, type OPENING_KINDS, type SetAsideValue,
} from '@/lib/erp/cutover/migration';
import { formatQuantity, quantityOf } from '@/lib/erp/quantity';
import { erpFingerprint } from '../policy';
import { euroComponent } from './migration-kinds/assets';
import { readCutoffsInTx } from './migration-kinds/history';
import { MASTER_TARGETS } from './migration-kinds/masters';
import { payrollHistoryHash, payrollHistoryOf } from './migration-kinds/people';
import { readOpeningCosts, readPackActivations, stockBrought, withStandingCents } from './migration-kinds/stock';
import {
    journalByAccount, migrationHash, readClassAccounts, readPackRows, readParts, readPostedOpening, rowHashOf, standingOpening, toEuroFrom, type PackRow, type PackRows, type PartRow, type StagedRow,
} from './migration-support';

const ZERO = BigInt(0);
/** The first differences of a kind are enough to find the cause. */
const SHOWN = 50;

const line = (row: Pick<StagedRow, 'lineNo'>): string => `line ${row.lineNo}`;
const counted = (code: 'COUNT_DIFFERS' | 'RECORD_MISSING', expected: number, found: number, key?: string): MigrationDifference[] =>
    expected === found ? [] : [{ code, ...(key ? { key } : {}), expected: String(expected), found: String(found) }];
const missing = (row: StagedRow): MigrationDifference => ({ code: 'RECORD_MISSING', key: line(row) });
const targetsOf = (rows: readonly StagedRow[]): string[] => [...new Set(rows.flatMap((r) => (r.targetId ? [r.targetId] : [])))];

// ─── One reading per kind ────────────────────────────────────────────────

/** A row whose record is gone, or two rows that became one record. */
async function readMasters(db: PrismaTx, ctx: RequestContext, kind: keyof typeof MASTER_TARGETS, rows: readonly StagedRow[]): Promise<MigrationDifference[]> {
    const ids = targetsOf(rows);
    const where = { tenantId: ctx.tenantId, id: { in: ids } };
    const live = kind === 'CUSTOMERS' ? await db.erpCustomer.count({ where }) : kind === 'SUPPLIERS' ? await db.erpSupplier.count({ where }) : await db.erpItem.count({ where });
    return [...counted('COUNT_DIFFERS', rows.length, ids.length), ...counted('RECORD_MISSING', ids.length, live)];
}

/** The posted opening journal against what was signed for it, and the open items under its control accounts. */
async function readOpening(db: PrismaTx, ctx: RequestContext, pack: PackRow, part: PartRow, rows: PackRows, writesBalances: boolean): Promise<MigrationDifference[]> {
    const posted = await readPostedOpening(db, ctx, pack.bookId);
    if (!posted || posted.id !== part.targetId) return [{ code: 'RECORD_MISSING', key: 'ErpJournal' }];
    if (part.rowKind === 'OPENING_BALANCES' || !writesBalances) {
        const signed = new Map(Object.entries((pack.manifestJson as unknown as MigrationManifest).opening).map(([code, text]) => [code, sourceMinor(text) ?? ZERO]));
        const wrong = compareAmounts(signed, await journalByAccount(db, ctx, posted.id));
        if (part.rowKind === 'OPENING_BALANCES' || wrong.length > 0) return wrong;
    }
    const kind = part.rowKind as Exclude<(typeof OPENING_KINDS)[number], 'OPENING_BALANCES'>;
    const items = await db.erpOpenItem.findMany({
        where: { tenantId: ctx.tenantId, journalId: posted.id, counterpartyKind: kind === 'OPEN_RECEIVABLES' ? 'CUSTOMER' : 'SUPPLIER' },
        select: { accountId: true, signedMinor: true }, take: MIGRATION_ROWS_MAX,
    });
    const accounts = await db.erpAccount.findMany({ where: { tenantId: ctx.tenantId, id: { in: [...new Set(items.map((i) => i.accountId))] } }, select: { id: true, code: true }, take: 1_000 });
    const codeOf = new Map(accounts.map((a) => [a.id, a.code]));
    const found = new Map<string, bigint>();
    for (const i of items) {
        const code = codeOf.get(i.accountId) ?? i.accountId;
        found.set(code, (found.get(code) ?? ZERO) + BigInt(i.signedMinor));
    }
    const toEuro = toEuroFrom(pack.sourceCurrency);
    const mine = (rows[kind] ?? []).filter((r) => r.rowStatus === 'LOADED');
    const expected = new Map<string, bigint>();
    for (const { content: c } of mine) {
        const minor = toEuro(sourceMinor(c.amount) ?? ZERO);
        expected.set(c.accountCode, (expected.get(c.accountCode) ?? ZERO) + (c.side === 'DEBIT' ? minor : -minor));
    }
    return [...counted('COUNT_DIFFERS', mine.length, items.length), ...compareAmounts(expected, found)];
}

/** Each asset as it was approved: its cost, and what was depreciated before, for the books and for tax. */
async function readAssets(db: PrismaTx, ctx: RequestContext, pack: PackRow, rows: ReadonlyArray<StagedRow<'ASSETS'>>): Promise<MigrationDifference[]> {
    const ids = targetsOf(rows);
    const live = await db.fixedAsset.findMany({
        where: { tenantId: ctx.tenantId, bookId: pack.bookId, id: { in: ids }, assetStatus: { in: ['ACTIVE', 'DISPOSED'] } },
        select: {
            id: true, components: { select: { costMinor: true } },
            // Revision 1 is the schedule the asset came in with; later ones are ERP's own changes.
            schedules: { where: { revision: 1 }, select: { schedulePurpose: true, priorDepreciatedMinor: true } },
        },
        take: MIGRATION_ROWS_MAX,
    });
    const byId = new Map(live.map((a) => [a.id, a]));
    const expected = new Map<string, bigint>();
    const found = new Map<string, bigint>();
    const wrong: MigrationDifference[] = [];
    const add = (into: Map<string, bigint>, key: string, minor: bigint) => into.set(key, (into.get(key) ?? ZERO) + minor);
    for (const row of rows) {
        const own = row.content.components.map((c) => euroComponent(pack.sourceCurrency, c));
        const asset = byId.get(row.targetId ?? '');
        const e = { cost: ZERO, priorBook: ZERO, priorTax: ZERO };
        for (const c of own) { e.cost += c.cost; e.priorBook += c.priorBook; e.priorTax += c.priorTax; }
        const prior = (purpose: string) => (asset?.schedules ?? []).filter((s) => s.schedulePurpose === purpose).reduce((n, s) => n + BigInt(s.priorDepreciatedMinor), ZERO);
        const f = { cost: (asset?.components ?? []).reduce((n, c) => n + BigInt(c.costMinor), ZERO), priorBook: prior('BOOK'), priorTax: prior('TAX') };
        for (const key of ['cost', 'priorBook', 'priorTax'] as const) { add(expected, key, e[key]); add(found, key, f[key]); }
        if (!asset) wrong.push(missing(row));
        else if (asset.components.length !== own.length || f.cost !== e.cost || f.priorBook !== e.priorBook || f.priorTax !== e.priorTax) wrong.push({ code: 'AMOUNT_DIFFERS', key: line(row) });
    }
    return [...counted('COUNT_DIFFERS', rows.length, ids.length), ...compareAmounts(expected, found), ...wrong];
}

async function readCutoffs(db: PrismaTx, ctx: RequestContext, pack: PackRow, rows: ReadonlyArray<StagedRow<'BANK_CUTOFFS'>>): Promise<MigrationDifference[]> {
    if (rows.length === 0) return [];
    const standing = await readCutoffsInTx(db, ctx, pack.bookId, rows);
    return rows.flatMap((r): MigrationDifference[] => {
        const s = standing.get(r.id);
        if (!s?.bankAccountId || s.bankAccountId !== r.targetId) return [missing(r)];
        return s.code === null ? [] : [{ code: 'AMOUNT_DIFFERS', key: line(r) }];
    });
}

async function readLeave(db: PrismaTx, ctx: RequestContext, rows: ReadonlyArray<StagedRow<'LEAVE_BALANCES'>>): Promise<MigrationDifference[]> {
    const ids = targetsOf(rows);
    const entries = await db.erpLeaveEntry.findMany({ where: { tenantId: ctx.tenantId, id: { in: ids }, entryKind: 'OPENING' }, select: { id: true, days: true, entryOn: true }, take: MIGRATION_ROWS_MAX });
    const byId = new Map(entries.map((e) => [e.id, e]));
    return [...counted('COUNT_DIFFERS', rows.length, ids.length), ...rows.flatMap((r): MigrationDifference[] => {
        const e = byId.get(r.targetId ?? '');
        if (!e) return [missing(r)];
        return e.days === r.content.openingDays && dateAsDay(e.entryOn) === r.content.asOf ? [] : [{ code: 'AMOUNT_DIFFERS', key: line(r) }];
    })];
}

/** Every month is decrypted and compared figure by figure. What differs, and by how much, is never said. */
async function readPayroll(db: PrismaTx, ctx: RequestContext, pack: PackRow, rows: ReadonlyArray<StagedRow<'PAYROLL_YTD'>>): Promise<MigrationDifference[]> {
    const months = await db.erpPayrollHistoryMonth.findMany({
        where: { tenantId: ctx.tenantId, bookId: pack.bookId, packId: pack.id }, select: { id: true, rowId: true, employmentId: true, periodCode: true, historyFigures: true, figuresHash: true }, take: MIGRATION_ROWS_MAX,
    });
    const byRow = new Map(months.map((m) => [m.rowId, m]));
    const same = months.length === rows.length && rows.every((r) => {
        const m = byRow.get(r.id);
        return m !== undefined && m.id === r.targetId && m.periodCode === r.content.periodCode && payrollHistoryHash(m) === m.figuresHash
            && canonicalJson(JSON.parse(m.historyFigures)) === canonicalJson(payrollHistoryOf(pack.sourceCurrency, r.content));
    });
    return same ? [] : [{ code: 'MONTHS_DIFFER' }];
}

/** What the takeovers put on the shelves, and the cost a second person approved for it. */
async function readStock(db: PrismaTx, ctx: RequestContext, pack: PackRow, rows: ReadonlyArray<StagedRow<'STOCK_LAYERS'>>): Promise<MigrationDifference[]> {
    const brought = withStandingCents(pack, await stockBrought(db, ctx, pack, rows));
    const approved = [...(await readPackActivations(db, ctx, pack.id)).values()].filter((a) => a.status === 'APPROVED');
    const standing = new Set(approved.map((a) => a.id));
    const lost = rows.filter((r) => !standing.has(r.targetId ?? ''));
    if (lost.length > 0) return lost.map(missing);
    const lines = await db.erpStockMovementLine.findMany({
        where: { tenantId: ctx.tenantId, movementId: { in: approved.flatMap((a) => (a.movementId ? [a.movementId] : [])) } },
        select: { warehouseId: true, itemId: true, onHandDelta: true }, take: 2 * MIGRATION_ROWS_MAX,
    });
    const shelved = new Map<string, bigint>();
    for (const l of lines) shelved.set(`${l.warehouseId}|${l.itemId}`, (shelved.get(`${l.warehouseId}|${l.itemId}`) ?? ZERO) + quantityOf(l.onHandDelta));
    const quantities = [...new Set([...brought.keys(), ...shelved.keys()])].sort().flatMap((key): MigrationDifference[] => {
        const e = brought.get(key)?.micro ?? ZERO;
        const f = shelved.get(key) ?? ZERO;
        return e === f ? [] : [{ code: 'COUNT_DIFFERS', key, expected: formatQuantity(e), found: formatQuantity(f) }];
    });
    const costs = await readOpeningCosts(db, ctx, pack.bookId, [...brought.values()].map((b) => b.warehouseId));
    const stated = new Map([...brought.keys()].map((key) => {
        const c = costs.get(key);
        return [key, c?.status === 'APPROVED' ? BigInt(c.amountMinor) : ZERO] as const;
    }));
    return [...quantities, ...compareAmounts(new Map([...brought].map(([key, b]) => [key, b.euro])), stated)];
}

// ─── The pack ────────────────────────────────────────────────────────────

/** The rows as they are kept now against the hashes a person signed. */
function rowsAreSigned(pack: PackRow, part: PartRow, rows: PackRows): boolean {
    const kind = part.rowKind as MigrationKind;
    const signed = manifestPart(pack.manifestJson, kind);
    const mine = (rows[kind] ?? []) as readonly StagedRow[];
    if (!signed || erpFingerprint(pack.manifestJson) !== pack.manifestHash || signed.rowCount !== mine.length || part.rowCount !== mine.length || part.partHash !== erpFingerprint(signed)) return false;
    if (mine.some((r, i) => r.lineNo !== i + 1 || rowHashOf(kind, r) !== r.rowHash)) return false;
    const controls = kind === 'PAYROLL_YTD' ? { totalsHash: migrationHash(kind, payrollTotals((rows.PAYROLL_YTD ?? []).map((r) => r.content))) } : controlsOf(kind, rows);
    return signed.rowsHash === migrationHash(kind, mine.map((r) => [r.lineNo, r.sourceId, r.rowHash])) && canonicalJson(signed.controls) === canonicalJson(controls);
}

function liveDifferences(db: PrismaTx, ctx: RequestContext, pack: PackRow, part: PartRow, all: PackRows, writesBalances: boolean): Promise<MigrationDifference[]> {
    const kind = part.rowKind as MigrationKind;
    const loaded = <K extends MigrationKind>(k: K): Array<StagedRow<K>> => ((all[k] ?? []) as Array<StagedRow<K>>).filter((r) => r.rowStatus === 'LOADED');
    switch (kind) {
        case 'CUSTOMERS': case 'SUPPLIERS': case 'ITEMS': return readMasters(db, ctx, kind, loaded(kind));
        case 'OPENING_BALANCES': case 'OPEN_RECEIVABLES': case 'OPEN_PAYABLES': return readOpening(db, ctx, pack, part, all, writesBalances);
        // The former journal became no record: the signed rows are the whole of it.
        case 'JOURNAL_LINES': return Promise.resolve([]);
        case 'ASSETS': return readAssets(db, ctx, pack, loaded(kind));
        case 'BANK_CUTOFFS': return readCutoffs(db, ctx, pack, loaded(kind));
        case 'LEAVE_BALANCES': return readLeave(db, ctx, loaded(kind));
        case 'PAYROLL_YTD': return readPayroll(db, ctx, pack, loaded(kind));
        case 'STOCK_LAYERS': return readStock(db, ctx, pack, loaded(kind));
    }
}

/** How many rows of a part are held or set aside, by code. */
async function codesOf(db: PrismaTx, ctx: RequestContext, partId: string): Promise<{ held: Record<string, number>; aside: Record<string, number> }> {
    const groups = await db.erpMigrationRow.groupBy({
        by: ['rowStatus', 'outcomeCode', 'setAsideCode'], where: { tenantId: ctx.tenantId, partId, rowStatus: { in: ['HELD', 'SET_ASIDE'] } }, _count: { _all: true },
    });
    const held: Record<string, number> = {};
    const aside: Record<string, number> = {};
    for (const g of groups) {
        const [into, code] = g.rowStatus === 'HELD' ? [held, g.outcomeCode ?? ''] : [aside, g.setAsideCode ?? ''];
        into[code] = (into[code] ?? 0) + g._count._all;
    }
    return { held, aside };
}

/** What the rows of a kind that a person left out come to, and whether the posted opening still holds money for them. */
async function setAsideValue(db: PrismaTx, ctx: RequestContext, pack: PackRow, kind: MigrationKind, rows: readonly StagedRow[], opened: ReadonlyMap<string, bigint>): Promise<SetAsideValue | null> {
    const held = (code: string) => (opened.get(code) ?? ZERO) !== ZERO;
    if (kind === 'BANK_CUTOFFS') return { amounts: null, inOpening: (rows as ReadonlyArray<StagedRow<'BANK_CUTOFFS'>>).some((r) => held(r.content.accountCode)) };
    if (kind === 'PAYROLL_YTD') return { amounts: null, inOpening: false };
    if (kind !== 'ASSETS' && kind !== 'STOCK_LAYERS') return null;
    const own = { [kind]: rows } as PackRows;
    const classes = await readClassAccounts(db, ctx, pack.bookId, own, 'any');
    const euro = new Map([...detailsOf(own, pack.sourceCurrency as MigrationCurrency, classes, toEuroFrom(pack.sourceCurrency))].map(([code, d]) => [code, d.euro]));
    // A class ERP does not know has no account to look at, so a person looks.
    const unknown = (own.ASSETS ?? []).some((r) => !classes.has(r.content.classCode));
    return { amounts: amountsAsText(euro), inOpening: unknown || [...euro.keys()].some(held) };
}

async function readPart(db: PrismaTx, ctx: RequestContext, pack: PackRow, part: PartRow, all: PackRows, opened: ReadonlyMap<string, bigint>): Promise<MigrationReadingPart> {
    const kind = part.rowKind as MigrationKind;
    const mine = (all[kind] ?? []) as readonly StagedRow[];
    const n = (status: string) => mine.filter((r) => r.rowStatus === status).length;
    const [waiting, loaded, held, setAside] = [n('WAITING'), n('LOADED'), n('HELD'), n('SET_ASIDE')];
    const codes = held + setAside > 0 ? await codesOf(db, ctx, part.id) : { held: {}, aside: {} };
    const moved = part.partStatus === 'LOADED' || part.partStatus === 'APPROVED';
    const differences: MigrationDifference[] = [
        ...(rowsAreSigned(pack, part, all) ? [] : [{ code: 'ROWS_CHANGED' as const }]),
        ...(waiting > 0 ? [{ code: 'ROWS_WAITING' as const, found: String(waiting) }] : []),
        ...(held > 0 ? [{ code: 'ROWS_HELD' as const, found: String(held) }] : []),
        ...(!moved && waiting + held === 0 ? [{ code: 'NOT_LOADED' as const }] : []),
        // A kind whose every row was set aside became nothing a second person could approve.
        ...(needsApproval(kind) && part.partStatus !== 'APPROVED' && loaded > 0 ? [{ code: 'NOT_APPROVED' as const }] : []),
    ];
    // Until the kind is over, its records are bound to differ, and the rows say why.
    if (differences.length === 0) {
        const writesBalances = isOpeningKind(kind) && (all.OPENING_BALANCES?.length ?? 0) > 0;
        differences.push(...await liveDifferences(db, ctx, pack, part, all, writesBalances));
    }
    const aside = setAside > 0 ? await setAsideValue(db, ctx, pack, kind, mine.filter((r) => r.rowStatus === 'SET_ASIDE'), opened) : null;
    return {
        rowKind: kind, packNo: pack.packNo, state: differences.length > 0 ? 'DIFFERS' : loaded === 0 && setAside > 0 ? 'ALL_SET_ASIDE' : 'MATCHES', signed: manifestPart(pack.manifestJson, kind)?.rowCount ?? 0, loaded, setAside, waiting, held,
        ...(setAside > 0 ? { setAsideByCode: codes.aside } : {}), ...(aside ? { setAsideValue: aside } : {}), ...(held > 0 ? { heldByCode: codes.held } : {}), differences: differences.slice(0, SHOWN),
    };
}

/**
 * The pack against ERP, one entry per kind. A kind a withdrawn pack of the same
 * company brought before still stands, so it is read too, against its own
 * signed figures. A kind nobody brought says NONE.
 */
export async function readReadingInTx(db: PrismaTx, ctx: RequestContext, pack: PackRow, earlier: readonly PackRow[]): Promise<MigrationReadingPart[]> {
    const out = new Map<string, MigrationReadingPart>();
    const opened = await standingOpening(db, ctx, pack.bookId);
    for (const p of [pack, ...earlier]) {
        const parts = (await readParts(db, ctx, p.id)).filter((x) => x.rowCount > 0 && x.partStatus !== 'WITHDRAWN' && !out.has(x.rowKind)); // guardrail-allow: n+1
        if (parts.length === 0) continue;
        const rows = await readPackRows(db, ctx, parts); // guardrail-allow: n+1
        for (const part of parts) out.set(part.rowKind, await readPart(db, ctx, p, part, rows, opened)); // guardrail-allow: n+1
    }
    return MIGRATION_KINDS.map((rowKind) => out.get(rowKind) ?? { rowKind, packNo: pack.packNo, state: 'NONE', signed: 0, loaded: 0, setAside: 0, waiting: 0, held: 0, differences: [] });
}
