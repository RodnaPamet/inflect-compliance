/**
 * What every step of a migration pack shares (Inflect Business P27.1): reading
 * the pack and its rows, the hashes, what the pack proves, and moving rows on.
 *
 * A pack's own writes take the book's lock. Loading calls ERP's other commands,
 * which take that lock themselves, so it never holds it while it calls them.
 */
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { canonicalJson } from '@/lib/canonical-json';
import { ConflictError, isAppError, notFound } from '@/lib/errors/types';
import { bgnMinorToEurMinor, dateAsDay, dayAsDate, periodOfDay } from '@/lib/erp/books';
import {
    MIGRATION_CONTRACT, MIGRATION_KINDS, MIGRATION_ROWS_MAX, amountsAsText, balanceDayOf, controlsOf, detailsOf, openedByAccount, payrollTotals, planOpening, proveAssets, proveBanks, proveHistory,
    proveReferences, proveStock, sourceMinor, standingCents, type AssetClassAccounts, type ManifestPart, type MigrationAccount, type MigrationContentOf, type MigrationCurrency, type MigrationFinding,
    type MigrationKind, type MigrationManifest, type MigrationRowOf, type OpeningPlan, type StandingBooks,
} from '@/lib/erp/cutover/migration';
import { ERP_MAX_MINOR, ERP_MAX_OPENING_LINES, minorAsText } from '@/lib/erp/ledger';
import { storedJson } from '@/lib/erp/stored-documents';
import { keyedChangeDigest } from '@/lib/security/encryption';
import { erpFingerprint, erpStaleVersion, isErpRecordId } from '../policy';

/** Reading and proving a whole pack takes longer than the ordinary transaction allows. */
export const PACK_TX = { timeout: 120_000, maxWait: 20_000 };

export const packSelect = {
    id: true, bookId: true, packNo: true, contract: true, sourceLabel: true, sourceExportedAt: true, cutoverDay: true, sourceCurrency: true,
    packStatus: true, manifestJson: true, manifestHash: true, signedByUserId: true, signedAt: true, readingJson: true, readingHash: true,
    acceptedByUserId: true, acceptedAt: true, approvedAlone: true, withdrawnByUserId: true, withdrawnAt: true, withdrawnCode: true,
    createdByUserId: true, version: true, createdAt: true,
} as const satisfies Prisma.ErpMigrationPackSelect;
export type PackRow = Prisma.ErpMigrationPackGetPayload<{ select: typeof packSelect }>;

export const partSelect = {
    id: true, packId: true, bookId: true, rowKind: true, rowCount: true, controlJson: true, partHash: true, partStatus: true, loadedThrough: true,
    loadedByUserId: true, loadedAt: true, approvedByUserId: true, approvedAt: true, targetId: true, version: true,
} as const satisfies Prisma.ErpMigrationPartSelect;
export type PartRow = Prisma.ErpMigrationPartGetPayload<{ select: typeof partSelect }>;

export async function readPack(db: PrismaTx, ctx: RequestContext, packId: string): Promise<PackRow> {
    const pack = isErpRecordId(packId) ? await db.erpMigrationPack.findFirst({ where: { id: packId, tenantId: ctx.tenantId }, select: packSelect }) : null;
    if (!pack) throw notFound('Migration pack not found.');
    return pack;
}

export async function readParts(db: PrismaTx, ctx: RequestContext, packId: string): Promise<PartRow[]> {
    const parts = await db.erpMigrationPart.findMany({ where: { tenantId: ctx.tenantId, packId }, select: partSelect, take: MIGRATION_KINDS.length });
    return parts.sort((a, b) => MIGRATION_KINDS.indexOf(a.rowKind as MigrationKind) - MIGRATION_KINDS.indexOf(b.rowKind as MigrationKind));
}

export function packStatusRefusal(pack: Pick<PackRow, 'packStatus'>, wanted: 'STAGING' | 'SIGNED'): ConflictError {
    return new ConflictError(wanted === 'STAGING' ? 'This pack is signed, so its rows no longer change.' : 'This pack is not signed, or it is finished.', {
        reason: wanted === 'STAGING' ? 'ERP_MIGRATION_NOT_STAGING' : 'ERP_MIGRATION_NOT_SIGNED', packStatus: pack.packStatus,
    });
}

/**
 * For a command that writes a row's record, after it took the book's lock. A
 * withdrawal takes the same lock, so it either sees the record or stops it.
 */
export async function assertPackSignedInTx(db: PrismaTx, ctx: RequestContext, packId: string): Promise<void> {
    const pack = await readPack(db, ctx, packId);
    if (pack.packStatus !== 'SIGNED') throw packStatusRefusal(pack, 'SIGNED');
}

// ─── Hashes ──────────────────────────────────────────────────────────────

/**
 * Pay is few digits, so a plain hash of it could be guessed back. Everything
 * else is hashed plainly, so the former system's own export can be checked.
 */
export function migrationHash(kind: MigrationKind, value: unknown): string {
    return kind === 'PAYROLL_YTD' ? keyedChangeDigest('erp-migration-payroll/1', canonicalJson(value)) : erpFingerprint(value);
}

export const rowHashOf = (kind: MigrationKind, row: { lineNo: number; sourceId: string; content: unknown }): string =>
    migrationHash(kind, { rowKind: kind, lineNo: row.lineNo, sourceId: row.sourceId, content: row.content });

// ─── Rows ────────────────────────────────────────────────────────────────

export interface StagedRow<K extends MigrationKind = MigrationKind> extends MigrationRowOf<K> {
    id: string;
    partId: string;
    version: number;
    rowStatus: string;
    rowHash: string;
    outcomeCode: string | null;
    targetType: string | null;
    targetId: string | null;
}

const rowSelect = {
    id: true, partId: true, rowKind: true, lineNo: true, sourceId: true, migrationContent: true, rowHash: true, rowStatus: true,
    outcomeCode: true, targetType: true, targetId: true, version: true,
} as const satisfies Prisma.ErpMigrationRowSelect;

export async function readStagedRows<K extends MigrationKind>(
    db: PrismaTx, ctx: RequestContext, kind: K, where: Prisma.ErpMigrationRowWhereInput, take: number = MIGRATION_ROWS_MAX,
): Promise<Array<StagedRow<K>>> {
    const rows = await db.erpMigrationRow.findMany({
        where: { ...where, tenantId: ctx.tenantId, rowKind: kind }, select: rowSelect, orderBy: { lineNo: 'asc' }, take,
    });
    return rows.map(({ migrationContent, rowKind: _kind, ...r }) => ({ ...r, content: JSON.parse(migrationContent) as MigrationContentOf[K] }));
}

/** The text a row is kept as. */
export const contentText = (content: unknown): string => canonicalJson(content);

/** All rows of the named parts, per kind. */
export async function readPackRows(db: PrismaTx, ctx: RequestContext, parts: readonly PartRow[]): Promise<PackRows> {
    const all = await db.erpMigrationRow.findMany({
        where: { tenantId: ctx.tenantId, partId: { in: parts.map((p) => p.id) } }, select: rowSelect,
        orderBy: [{ partId: 'asc' }, { lineNo: 'asc' }], take: MIGRATION_KINDS.length * MIGRATION_ROWS_MAX,
    });
    const out: Record<string, StagedRow[]> = {};
    for (const { migrationContent, rowKind, ...r } of all) (out[rowKind] ??= []).push({ ...r, content: JSON.parse(migrationContent) as StagedRow['content'] });
    return out as PackRows;
}
export type PackRows = { [K in MigrationKind]?: Array<StagedRow<K>> };

/**
 * The records of an earlier load by the former system's own id, over every pack
 * of the book. So a pack that replaces a withdrawn one may name them again.
 */
export async function readTargets(db: PrismaTx, ctx: RequestContext, bookId: string, kind: 'CUSTOMERS' | 'SUPPLIERS' | 'ITEMS', sourceIds?: readonly string[]): Promise<Map<string, string>> {
    const rows = await db.erpMigrationRow.findMany({
        where: { tenantId: ctx.tenantId, bookId, rowKind: kind, targetId: { not: null }, ...(sourceIds ? { sourceId: { in: [...new Set(sourceIds)] } } : {}) },
        select: { sourceId: true, targetId: true }, orderBy: { createdAt: 'asc' }, take: 5 * MIGRATION_ROWS_MAX,
    });
    return new Map(rows.flatMap((r) => (r.targetId ? [[r.sourceId, r.targetId] as const] : [])));
}

// ─── What the pack states and proves ─────────────────────────────────────

export const toEuroFrom = (currency: string) => (minor: bigint): bigint => (currency === 'BGN' ? bgnMinorToEurMinor(minor) : minor);

export interface PackSettings { readonly roundingAccountCode: string | null; readonly stockCounterAccountCode: string | null }

const openingAmounts: z.ZodType<Record<string, string>> = z.record(z.string(), z.string());

/** What a signed manifest says the opening writes on each account. */
export const manifestOpening = (manifestJson: PackRow['manifestJson']): Record<string, string> => storedJson(openingAmounts, (manifestJson as Partial<MigrationManifest> | null)?.opening);

/** The two accounts a signed manifest names. */
export function settingsOf(pack: Pick<PackRow, 'manifestJson'>): PackSettings {
    const m = pack.manifestJson as Partial<MigrationManifest> | null;
    return { roundingAccountCode: m?.roundingAccountCode ?? null, stockCounterAccountCode: m?.stockCounterAccountCode ?? null };
}

export async function readAccounts(db: PrismaTx, ctx: RequestContext, bookId: string, codes: readonly string[], day: string): Promise<Map<string, MigrationAccount & { id: string }>> {
    const on = dayAsDate(day);
    const rows = await db.erpAccount.findMany({
        where: { tenantId: ctx.tenantId, bookId, code: { in: [...new Set(codes)] } },
        select: { id: true, code: true, kind: true, controlKind: true, effectiveFrom: true, effectiveTo: true }, take: MIGRATION_ROWS_MAX,
    });
    return new Map(rows.map((a) => [a.code, {
        id: a.id, code: a.code, controlKind: a.controlKind === 'NONE' ? null : a.controlKind,
        postable: a.kind === 'POSTING' && a.effectiveFrom <= on && (a.effectiveTo === null || a.effectiveTo >= on),
    }]));
}

/** The asset classes the pack's assets name, by code: those in use, or any the book ever had. */
export async function readClassAccounts(db: PrismaTx, ctx: RequestContext, bookId: string, rows: PackRows, which: 'inUse' | 'any' = 'inUse'): Promise<Map<string, AssetClassAccounts>> {
    const codes = [...new Set((rows.ASSETS ?? []).map((r) => r.content.classCode))];
    if (codes.length === 0) return new Map();
    const classes = await db.erpAssetClass.findMany({
        where: { tenantId: ctx.tenantId, bookId, code: { in: codes }, ...(which === 'any' ? {} : { classStatus: 'ACTIVE' }) }, select: { code: true, costAccount: true, accumulatedAccount: true }, take: 1_000,
    });
    return new Map(classes.map((c) => [c.code, c]));
}

/** The book's opening journal that is posted and not reversed, if there is one. */
export async function readPostedOpening(db: PrismaTx, ctx: RequestContext, bookId: string) {
    const posted = await db.erpJournal.findFirst({
        where: { tenantId: ctx.tenantId, bookId, kind: 'OPENING', status: 'POSTED' }, orderBy: { createdAt: 'desc' },
        select: { id: true, entryDate: true, draftedByUserId: true, approvedByUserId: true, postedByUserId: true, postedAt: true },
    });
    if (!posted) return null;
    const reversal = await db.erpJournal.findFirst({ where: { tenantId: ctx.tenantId, reversesJournalId: posted.id, status: 'POSTED' }, select: { id: true } });
    return reversal ? null : posted;
}

/** What a journal writes on each account, in euro, a debit positive. */
export async function journalByAccount(db: PrismaTx, ctx: RequestContext, journalId: string): Promise<Map<string, bigint>> {
    const lines = await db.erpJournalLine.findMany({
        where: { tenantId: ctx.tenantId, journalId }, select: { debitMinor: true, creditMinor: true, account: { select: { code: true } } }, take: ERP_MAX_OPENING_LINES + 1,
    });
    const out = new Map<string, bigint>();
    for (const l of lines) out.set(l.account.code, (out.get(l.account.code) ?? BigInt(0)) + BigInt(l.debitMinor) - BigInt(l.creditMinor));
    return out;
}

export async function standingOpening(db: PrismaTx, ctx: RequestContext, bookId: string): Promise<Map<string, bigint>> {
    const posted = await readPostedOpening(db, ctx, bookId);
    return posted ? journalByAccount(db, ctx, posted.id) : new Map();
}

/** The same for a pack that proves its rows against it, with the line of cents its own pack signed left out. */
async function standingBooks(db: PrismaTx, ctx: RequestContext, pack: PackRow): Promise<StandingBooks | null> {
    const posted = await readPostedOpening(db, ctx, pack.bookId);
    if (!posted) return null;
    const [held, counted, part] = await Promise.all([
        journalByAccount(db, ctx, posted.id),
        db.erpJournalLine.groupBy({ by: ['accountId'], where: { tenantId: ctx.tenantId, journalId: posted.id }, _count: { _all: true } }),
        db.erpMigrationPart.findFirst({ where: { tenantId: ctx.tenantId, bookId: pack.bookId, targetId: posted.id }, select: { pack: { select: { manifestJson: true } } } }),
    ]);
    const accounts = await db.erpAccount.findMany({ where: { tenantId: ctx.tenantId, id: { in: counted.map((c) => c.accountId) } }, select: { id: true, code: true }, take: MIGRATION_ROWS_MAX });
    const countOf = new Map(counted.map((c) => [c.accountId, c._count._all]));
    const signed = part?.pack.manifestJson as Partial<MigrationManifest> | null | undefined;
    if (signed?.roundingAccountCode && held.has(signed.roundingAccountCode)) {
        held.set(signed.roundingAccountCode, (held.get(signed.roundingAccountCode) ?? BigInt(0)) - (sourceMinor(signed.rounding ?? '0') ?? BigInt(0)));
    }
    return { held, lines: new Map(accounts.map((a) => [a.code, countOf.get(a.id) ?? 0])), source: pack.sourceCurrency as MigrationCurrency, toEuro: toEuroFrom(pack.sourceCurrency) };
}

/** Every account the pack or its two settings name, as it stands on the cutover day. */
const packAccounts = (db: PrismaTx, ctx: RequestContext, pack: PackRow, rows: PackRows, settings: PackSettings) => readAccounts(db, ctx, pack.bookId, [
    ...(rows.OPENING_BALANCES ?? []), ...(rows.OPEN_RECEIVABLES ?? []), ...(rows.OPEN_PAYABLES ?? []), ...(rows.STOCK_LAYERS ?? []),
].map((r) => r.content.accountCode).concat([settings.roundingAccountCode, settings.stockCounterAccountCode].filter((c): c is string => c !== null)), dateAsDay(pack.cutoverDay));

export async function planOpeningInTx(db: PrismaTx, ctx: RequestContext, pack: PackRow, rows: PackRows, settings: PackSettings) {
    const toEuro = toEuroFrom(pack.sourceCurrency);
    const accounts = await packAccounts(db, ctx, pack, rows, settings);
    const classes = await readClassAccounts(db, ctx, pack.bookId, rows);
    const plan: OpeningPlan = planOpening({
        rows, accounts, toEuro, details: detailsOf(rows, pack.sourceCurrency as MigrationCurrency, classes, toEuro),
        roundingAccountCode: settings.roundingAccountCode, maxLines: ERP_MAX_OPENING_LINES, maxMinor: ERP_MAX_MINOR,
    });
    return { plan, accounts, classes };
}

/**
 * The manifest of the rows as they are staged, and what stands in the way of
 * signing it. The same rows and the same two accounts always give the same hash.
 */
export async function buildManifestInTx(db: PrismaTx, ctx: RequestContext, pack: PackRow, settings: PackSettings) {
    const parts = await readParts(db, ctx, pack.id);
    const rows = await readPackRows(db, ctx, parts);
    const [customers, suppliers, items, period] = await Promise.all([
        readTargets(db, ctx, pack.bookId, 'CUSTOMERS'), readTargets(db, ctx, pack.bookId, 'SUPPLIERS'), readTargets(db, ctx, pack.bookId, 'ITEMS'),
        db.erpFiscalPeriod.findFirst({ where: { tenantId: ctx.tenantId, bookId: pack.bookId, periodCode: periodOfDay(dateAsDay(pack.cutoverDay)) }, select: { status: true } }),
    ]);
    const { plan, accounts, classes } = await planOpeningInTx(db, ctx, pack, rows, settings);
    const toEuro = toEuroFrom(pack.sourceCurrency);
    const standing = rows.OPENING_BALANCES ? null : await standingBooks(db, ctx, pack);
    const staged = MIGRATION_KINDS.reduce((n, k) => n + (rows[k]?.length ?? 0), 0);
    const findings: MigrationFinding[] = [
        ...(staged === 0 ? [{ code: 'ERP_MIGRATION_EMPTY' as const, rowKind: null }] : []),
        ...(plan.lines.length > 0 && period?.status !== 'OPEN' ? [{ code: 'ERP_MIGRATION_PERIOD_NOT_OPEN' as const, rowKind: 'OPENING_BALANCES' as const }] : []),
        ...plan.findings,
        ...proveHistory(rows, standing),
        ...proveBanks(rows, pack.sourceCurrency as MigrationCurrency, toEuro, balanceDayOf(dateAsDay(pack.cutoverDay)), standing),
        ...proveAssets(rows, classes, standing),
        ...proveStock(rows, { accounts, standing, stockCounterAccountCode: settings.stockCounterAccountCode, toEuro }),
        ...proveReferences(rows, { customers: new Set(customers.keys()), suppliers: new Set(suppliers.keys()), items: new Set(items.keys()) }),
    ];
    const manifestParts: ManifestPart[] = MIGRATION_KINDS.map((rowKind) => {
        const mine = rows[rowKind] ?? [];
        return {
            rowKind, rowCount: mine.length,
            rowsHash: mine.length === 0 ? null : migrationHash(rowKind, mine.map((r) => [r.lineNo, r.sourceId, r.rowHash])),
            controls: mine.length === 0 ? {} : rowKind === 'PAYROLL_YTD'
                ? { totalsHash: migrationHash('PAYROLL_YTD', payrollTotals((rows.PAYROLL_YTD ?? []).map((r) => r.content))) }
                : controlsOf(rowKind, rows),
        };
    });
    const manifest: MigrationManifest = {
        contract: MIGRATION_CONTRACT, bookId: pack.bookId, packNo: pack.packNo, sourceLabel: pack.sourceLabel, sourceExportedAt: pack.sourceExportedAt.toISOString(),
        cutoverDay: dateAsDay(pack.cutoverDay), sourceCurrency: pack.sourceCurrency as MigrationCurrency, roundingAccountCode: settings.roundingAccountCode,
        stockCounterAccountCode: settings.stockCounterAccountCode, rounding: minorAsText(plan.roundingMinor),
        opening: amountsAsText(openedByAccount(plan)), standingCents: amountsAsText(standingCents(rows, classes, standing)), parts: manifestParts,
    };
    return { manifest, manifestHash: erpFingerprint(manifest), findings, plan, rows, parts };
}

// ─── Moving rows and parts on ────────────────────────────────────────────

export type RowOutcome =
    | { readonly row: Pick<StagedRow, 'id' | 'version'>; readonly to: 'LOADED'; readonly targetType: string | null; readonly targetId: string | null }
    | { readonly row: Pick<StagedRow, 'id' | 'version'>; readonly to: 'HELD'; readonly code: string };

/**
 * Write what became of a chunk of rows. One statement for the chunk: a row that
 * moved since it was read (another run got there first) is left as it is. A row
 * held again under the same code still moves one version, so the next try of it
 * is told from this one.
 */
export async function markRowsInTx(db: PrismaTx, ctx: RequestContext, partId: string, outcomes: readonly RowOutcome[]): Promise<number> {
    if (outcomes.length === 0) return 0;
    return db.$executeRawUnsafe(
        `UPDATE "ErpMigrationRow" r
            SET "rowStatus" = o.st, "outcomeCode" = o.code, "targetType" = o.ttype, "targetId" = o.tid, "version" = r."version" + 1
           FROM unnest($3::text[], $4::int[], $5::text[], $6::text[], $7::text[], $8::text[]) AS o(id, ver, st, code, ttype, tid)
          WHERE r."tenantId" = $1 AND r."partId" = $2 AND r."id" = o.id AND r."version" = o.ver AND r."rowStatus" IN ('WAITING', 'HELD')`,
        ctx.tenantId, partId, outcomes.map((o) => o.row.id), outcomes.map((o) => o.row.version), outcomes.map((o) => o.to),
        outcomes.map((o) => (o.to === 'HELD' ? o.code : null)), outcomes.map((o) => (o.to === 'LOADED' ? o.targetType : null)),
        outcomes.map((o) => (o.to === 'LOADED' ? o.targetId : null)),
    );
}

/** How many rows of each part stand in each state. */
export async function countRows(db: PrismaTx, ctx: RequestContext, partIds: readonly string[]): Promise<Map<string, { WAITING: number; LOADED: number; HELD: number; SET_ASIDE: number }>> {
    const groups = await db.erpMigrationRow.groupBy({ by: ['partId', 'rowStatus'], where: { tenantId: ctx.tenantId, partId: { in: [...partIds] } }, _count: { _all: true } });
    const out = new Map(partIds.map((id) => [id, { WAITING: 0, LOADED: 0, HELD: 0, SET_ASIDE: 0 }]));
    for (const g of groups) {
        const c = out.get(g.partId);
        if (c && g.rowStatus in c) c[g.rowStatus as keyof typeof c] = g._count._all;
    }
    return out;
}

/** A row whose record waits for a second person: the opening journal, or a warehouse's takeover. */
export const WAITS_FOR_APPROVAL = 'ERP_MIGRATION_WAITS_FOR_APPROVAL';

/** Move a part one step. Somebody who moved it first wins. */
export async function movePart(db: PrismaTx, ctx: RequestContext, part: PartRow, data: Prisma.ErpMigrationPartUncheckedUpdateManyInput): Promise<PartRow> {
    const done = await db.erpMigrationPart.updateMany({ where: { id: part.id, tenantId: ctx.tenantId, version: part.version }, data: { ...data, version: part.version + 1 } });
    if (done.count !== 1) throw erpStaleVersion('part', { rowKind: part.rowKind });
    return db.erpMigrationPart.findFirstOrThrow({ where: { id: part.id, tenantId: ctx.tenantId }, select: partSelect });
}

/**
 * Say how far a part is, from its rows as they stand. It is LOADED when no row
 * waits and none is held, and it stays so when a row is set aside later.
 */
export async function settlePartInTx(db: PrismaTx, ctx: RequestContext, part: PartRow, step: { through?: number; by?: string | null } = {}): Promise<PartRow> {
    if (part.partStatus !== 'STAGED' && part.partStatus !== 'LOADING') return part;
    const n = (await countRows(db, ctx, [part.id])).get(part.id);
    const open = (n?.WAITING ?? 0) + (n?.HELD ?? 0);
    if (open === 0) return movePart(db, ctx, part, { partStatus: 'LOADED', loadedThrough: part.rowCount, loadedByUserId: step.by ?? ctx.userId, loadedAt: new Date() });
    const loadedThrough = Math.max(part.loadedThrough, step.through ?? 0);
    return part.partStatus === 'LOADING' && loadedThrough === part.loadedThrough ? part : movePart(db, ctx, part, { partStatus: 'LOADING', loadedThrough });
}

/** The code a command refused with, for a row to be held under. Anything that is not a refusal goes on. */
export function refusalCode(err: unknown): string {
    if (!isAppError(err) || err.status >= 500) throw err;
    const reason = (err.details as { reason?: unknown } | undefined)?.reason;
    return typeof reason === 'string' ? reason : 'ERP_MIGRATION_ROW_REFUSED';
}

/** What a kind's loader is given: the pack, its part and the rows to bring now. */
export interface LoadChunk<K extends MigrationKind> {
    readonly pack: PackRow;
    readonly part: PartRow;
    readonly rows: ReadonlyArray<StagedRow<K>>;
}
export type KindLoader<K extends MigrationKind> = (ctx: RequestContext, chunk: LoadChunk<K>) => Promise<RowOutcome[]>;

export const loadedAs = (row: StagedRow, targetType: string | null, targetId: string | null): RowOutcome => ({ row, to: 'LOADED', targetType, targetId });
export const heldFor = (row: StagedRow, code: string): RowOutcome => ({ row, to: 'HELD', code });
