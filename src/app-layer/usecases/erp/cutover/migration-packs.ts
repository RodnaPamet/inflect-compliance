/**
 * A migration pack: what a company brings from its former system, staged row by
 * row, stated in a manifest and signed (Inflect Business P27.1).
 *
 * Rows are kept exactly as the source states them, in its currency. They change
 * nothing in ERP until the pack is signed and loaded (`migration-load.ts`), and
 * the pack counts for nothing until a second person accepts what was loaded
 * (`migration-accept.ts`). A wrong row is not edited: the pack is withdrawn and
 * a new one staged, so what was signed is always what the source said.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError } from '@/lib/errors/types';
import { dateAsDay, dayAsDate, isCalendarDay } from '@/lib/erp/books';
import {
    MIGRATION_CONTRACT, MIGRATION_CURRENCIES, MIGRATION_KINDS, MIGRATION_ROWS_MAX, MIGRATION_STAGE_MAX, MIGRATION_WITHDRAW_CODES, isSourceId, readMigrationContent,
    type MigrationKind, type RowProblem,
} from '@/lib/erp/cutover/migration';
import { normaliseAccountCode } from '@/lib/erp/ledger';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { isUnique } from '../bank-accounts';
import { assertPayrollView } from '../hr/policy';
import { assertErp, assertErpBankPerson, assertErpCommandId, assertErpPerson, erpFingerprint, erpPageSize, erpStaleVersion, holdsErpKey, isErpRecordId } from '../policy';
import { asJson, cleanTaxRef, lockTaxBook, oneOf, readTaxBook } from '../tax-support';
import {
    PACK_TX, buildManifestInTx, contentText, countRows, packSelect, packStatusRefusal, partSelect, readPack, readParts, rowHashOf,
    type PackRow, type PackSettings, type PartRow,
} from './migration-support';
import { mayReadMigrationKind, packView } from './migration-view';
import { assetCommandId } from './migration-kinds/assets';
import { readPackActivations } from './migration-kinds/stock';
import { refreshPackInTx } from './migration-refresh';

const audit = (event: string, extra: Record<string, unknown>) => ({ category: 'custom' as const, event, ...extra });

// ─── Create ──────────────────────────────────────────────────────────────

export interface CreateMigrationPackInput {
    commandId: string;
    /** The former system, as people call it. */
    sourceLabel: string;
    /** When the former system wrote the export. */
    sourceExportedAt: string;
    /** The day the opening balances are of. */
    cutoverDay: string;
    sourceCurrency: string;
}

export async function createErpMigrationPack(ctx: RequestContext, bookId: string, input: CreateMigrationPackInput) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpMigrationPack', bookId);
    const createKey = assertErpCommandId(input.commandId);
    const sourceLabel = cleanTaxRef(input.sourceLabel, 'sourceLabel');
    const sourceCurrency = oneOf(input.sourceCurrency, MIGRATION_CURRENCIES, 'sourceCurrency');
    const exported = typeof input.sourceExportedAt === 'string' ? new Date(input.sourceExportedAt) : new Date(NaN);
    if (Number.isNaN(exported.getTime()) || exported.getTime() > Date.now() + 5 * 60_000) {
        throw badRequest('The export has a time, not one to come.', { reason: 'ERP_FIELD_INVALID', field: 'sourceExportedAt' });
    }
    if (!isCalendarDay(input.cutoverDay)) throw badRequest('A cutover day is YYYY-MM-DD.', { reason: 'ERP_FIELD_INVALID', field: 'cutoverDay' });
    const createFingerprint = erpFingerprint({ bookId, sourceLabel, sourceExportedAt: exported.toISOString(), cutoverDay: input.cutoverDay, sourceCurrency, by: ctx.userId });
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, bookId);
        await lockTaxBook(db, book.id);
        const earlier = await db.erpMigrationPack.findFirst({ where: { tenantId: ctx.tenantId, createKey }, select: { ...packSelect, createFingerprint: true } });
        if (earlier) {
            const { createFingerprint: was, ...pack } = earlier;
            if (was !== createFingerprint) throw new ConflictError('This command id was used for another pack.', { reason: 'ERP_COMMAND_REUSED' });
            return { ...(await packView(db, ctx, pack)), replayed: true };
        }
        const last = await db.erpMigrationPack.findFirst({ where: { tenantId: ctx.tenantId, bookId }, orderBy: { packNo: 'desc' }, select: { packNo: true } });
        const pack = await db.erpMigrationPack.create({
            data: {
                tenantId: ctx.tenantId, bookId, packNo: (last?.packNo ?? 0) + 1, contract: MIGRATION_CONTRACT, sourceLabel, sourceExportedAt: exported,
                cutoverDay: dayAsDate(input.cutoverDay), sourceCurrency, createKey, createFingerprint, createdByUserId: ctx.userId as string,
            },
            select: packSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_MIGRATION_PACK_CREATED', entityType: 'ErpMigrationPack', entityId: pack.id,
            detailsJson: audit('erp_migration_pack_created', { bookId, packNo: pack.packNo, cutoverDay: input.cutoverDay, sourceCurrency }),
        });
        return { ...(await packView(db, ctx, pack)), replayed: false };
    });
}

// ─── Stage rows ──────────────────────────────────────────────────────────

export interface StageMigrationRowsInput {
    rowKind: string;
    /** The line the first of these rows is, counting from 1 in this kind. */
    fromLine: number;
    rows: ReadonlyArray<{ sourceId: string; content: unknown }>;
}

/** Every text of a row, cleaned before it is read or kept. */
function cleaned(value: unknown, depth = 0): unknown {
    if (typeof value === 'string') return sanitizePlainText(value);
    if (depth > 4 || typeof value !== 'object' || value === null) return value;
    if (Array.isArray(value)) return value.slice(0, 200).map((v) => cleaned(v, depth + 1));
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cleaned(v, depth + 1)]));
}

/**
 * Stage the next rows of one kind. The same rows sent again at the same lines
 * change nothing; other rows there are refused, and so is a gap.
 */
export async function stageErpMigrationRows(ctx: RequestContext, packId: string, input: StageMigrationRowsInput) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpMigrationPack', packId);
    const rowKind = oneOf(input.rowKind, MIGRATION_KINDS, 'rowKind');
    if (rowKind === 'PAYROLL_YTD') await assertPayrollView(ctx, 'ErpMigrationPack', packId);
    if (rowKind === 'BANK_CUTOFFS') await assertErpBankPerson(ctx, 'accounting_manage', 'ErpMigrationPack', packId);
    if (!Array.isArray(input.rows) || input.rows.length < 1 || input.rows.length > MIGRATION_STAGE_MAX) {
        throw badRequest(`Between 1 and ${MIGRATION_STAGE_MAX} rows are staged at a time.`, { reason: 'ERP_MIGRATION_ROWS_COUNT' });
    }
    if (!Number.isInteger(input.fromLine) || input.fromLine < 1 || input.fromLine + input.rows.length - 1 > MIGRATION_ROWS_MAX) {
        throw badRequest(`A kind has lines 1 to ${MIGRATION_ROWS_MAX}.`, { reason: 'ERP_MIGRATION_LINES_MAX' });
    }
    const problems: Array<RowProblem & { lineNo: number }> = [];
    const staged = input.rows.map((raw, i) => {
        const lineNo = input.fromLine + i;
        const sourceId = typeof raw?.sourceId === 'string' ? sanitizePlainText(raw.sourceId).trim() : '';
        if (!isSourceId(sourceId)) problems.push({ lineNo, field: 'sourceId', problem: sourceId === '' ? 'MISSING' : 'UNREADABLE' });
        const read = readMigrationContent(rowKind, cleaned(raw?.content));
        if ('problems' in read) {
            problems.push(...read.problems.map((p) => ({ ...p, lineNo })));
            return { lineNo, sourceId, migrationContent: '', rowHash: '' };
        }
        return { lineNo, sourceId, migrationContent: contentText(read.content), rowHash: rowHashOf(rowKind, { lineNo, sourceId, content: read.content }) };
    });
    if (problems.length > 0) {
        throw badRequest('Some rows cannot be read. Nothing was staged.', { reason: 'ERP_MIGRATION_ROWS_UNREADABLE', count: problems.length, problems: problems.slice(0, 50) });
    }
    const first = await runInTenantContext(ctx, (db) => readPack(db, ctx, packId));
    return runInTenantContext(ctx, async (db) => {
        await lockTaxBook(db, first.bookId);
        const pack = await readPack(db, ctx, packId);
        if (pack.packStatus !== 'STAGING') throw packStatusRefusal(pack, 'STAGING');
        const part = await openPart(db, ctx, pack, rowKind);
        const lastLine = input.fromLine + staged.length - 1;
        if (input.fromLine > part.rowCount + 1) {
            throw new ConflictError('Lines are missing before these.', { reason: 'ERP_MIGRATION_LINES_GAP', nextLine: part.rowCount + 1 });
        }
        if (input.fromLine <= part.rowCount) {
            const there = await db.erpMigrationRow.findMany({
                where: { tenantId: ctx.tenantId, partId: part.id, lineNo: { gte: input.fromLine, lte: lastLine } }, select: { lineNo: true, rowHash: true }, take: MIGRATION_STAGE_MAX,
            });
            const byLine = new Map(there.map((r) => [r.lineNo, r.rowHash]));
            if (!staged.every((r) => byLine.get(r.lineNo) === r.rowHash)) {
                throw new ConflictError('These lines hold other rows. A staged row is not rewritten: withdraw the pack and stage a new one.', { reason: 'ERP_MIGRATION_LINES_DIFFER', nextLine: part.rowCount + 1 });
            }
            return { rowKind, staged: 0, nextLine: part.rowCount + 1, replayed: true };
        }
        await db.erpMigrationRow.createMany({
            data: staged.map((r) => ({ tenantId: ctx.tenantId, partId: part.id, bookId: pack.bookId, rowKind, ...r })),
        }).catch((err: unknown) => {
            if (isUnique(err)) throw new ConflictError('One of the former system\'s ids is used twice in this kind.', { reason: 'ERP_MIGRATION_SOURCE_ID_TWICE' });
            throw err;
        });
        const moved = await db.erpMigrationPart.updateMany({
            where: { id: part.id, tenantId: ctx.tenantId, version: part.version }, data: { rowCount: lastLine, version: part.version + 1 },
        });
        if (moved.count !== 1) throw erpStaleVersion('part', { rowKind });
        await logEvent(db, ctx, {
            action: 'ERP_MIGRATION_ROWS_STAGED', entityType: 'ErpMigrationPack', entityId: pack.id,
            detailsJson: audit('erp_migration_rows_staged', { bookId: pack.bookId, packNo: pack.packNo, rowKind, fromLine: input.fromLine, toLine: lastLine }),
        });
        return { rowKind, staged: staged.length, nextLine: lastLine + 1, replayed: false };
    }, { timeout: 30_000 });
}

/** The pack's part of a kind, made on first use. A book takes each kind from one live pack only. */
async function openPart(db: PrismaTx, ctx: RequestContext, pack: PackRow, rowKind: MigrationKind): Promise<PartRow> {
    const live = await db.erpMigrationPart.findFirst({ where: { tenantId: ctx.tenantId, bookId: pack.bookId, rowKind, partStatus: { not: 'WITHDRAWN' } }, select: partSelect });
    if (live && live.packId !== pack.id) {
        throw new ConflictError('Another pack of this company already brings this kind.', { reason: 'ERP_MIGRATION_KIND_TAKEN', rowKind, packId: live.packId });
    }
    return live ?? db.erpMigrationPart.create({
        data: { tenantId: ctx.tenantId, packId: pack.id, bookId: pack.bookId, rowKind, rowCount: 0, controlJson: {} }, select: partSelect,
    });
}

// ─── The manifest and the signature ──────────────────────────────────────

export interface MigrationSettingsInput {
    /** Where the cents left over from converting line by line go. Needed only when there are any. */
    roundingAccountCode?: string | null;
    /** What stock is brought in against when the opening balances do not carry it. */
    stockCounterAccountCode?: string | null;
}

function cleanSettings(input: MigrationSettingsInput): PackSettings {
    const read = (value: string | null | undefined, field: string): string | null => {
        if (value === undefined || value === null || value === '') return null;
        const code = normaliseAccountCode(value);
        if (!code) throw badRequest('An account code is 2 to 8 digits, with up to two analytical parts.', { reason: 'ERP_FIELD_INVALID', field });
        return code;
    };
    return { roundingAccountCode: read(input.roundingAccountCode, 'roundingAccountCode'), stockCounterAccountCode: read(input.stockCounterAccountCode, 'stockCounterAccountCode') };
}

/** What would be signed now, its hash, and everything that stands in the way. */
export async function previewErpMigrationManifest(ctx: RequestContext, packId: string, input: MigrationSettingsInput = {}) {
    // Whoever signs has to read what they sign, so either key opens it.
    await assertErp(ctx, holdsErpKey(ctx, 'accounting_approve') ? 'accounting_approve' : 'accounting_manage', 'ErpMigrationPack', packId);
    const settings = cleanSettings(input);
    return runInTenantContext(ctx, async (db) => {
        const pack = await readPack(db, ctx, packId);
        if (pack.packStatus !== 'STAGING') throw packStatusRefusal(pack, 'STAGING');
        const { manifest, manifestHash, findings } = await buildManifestInTx(db, ctx, pack, settings);
        return { packId, version: pack.version, manifest, manifestHash, findings };
    }, PACK_TX);
}

export interface SignMigrationPackInput extends MigrationSettingsInput {
    expectedVersion: number;
    /** The hash of the manifest the signer read. */
    manifestHash: string;
}

/**
 * Sign the pack: a person who may approve accounting states that these rows are
 * what the former system said. Everything is worked out again here, so a row
 * staged after the manifest was read is refused rather than signed unseen.
 */
export async function signErpMigrationPack(ctx: RequestContext, packId: string, input: SignMigrationPackInput) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpMigrationPack', packId);
    const settings = cleanSettings(input);
    const first = await runInTenantContext(ctx, (db) => readPack(db, ctx, packId));
    return runInTenantContext(ctx, async (db) => {
        await lockTaxBook(db, first.bookId);
        const pack = await readPack(db, ctx, packId);
        if (pack.packStatus === 'SIGNED' && pack.manifestHash === input.manifestHash && pack.signedByUserId === ctx.userId) return { ...(await packView(db, ctx, pack)), replayed: true };
        if (pack.packStatus !== 'STAGING') throw packStatusRefusal(pack, 'STAGING');
        if (pack.version !== input.expectedVersion) throw erpStaleVersion('migration pack', { id: pack.id, version: pack.version });
        const { manifest, manifestHash, findings, parts } = await buildManifestInTx(db, ctx, pack, settings);
        if (manifestHash !== input.manifestHash) {
            throw new ConflictError('The rows changed since you read the manifest. Read it again before you sign.', { reason: 'ERP_MIGRATION_MANIFEST_CHANGED', manifestHash });
        }
        if (findings.length > 0) throw new ConflictError('The pack does not prove its own figures yet.', { reason: 'ERP_MIGRATION_NOT_PROVEN', findings: findings.slice(0, 100) });
        for (const part of parts) {
            const stated = manifest.parts.find((p) => p.rowKind === part.rowKind);
            const done = await db.erpMigrationPart.updateMany({
                where: { id: part.id, tenantId: ctx.tenantId, version: part.version, rowCount: stated?.rowCount ?? -1 },
                data: { partHash: erpFingerprint(stated), controlJson: asJson(stated?.controls ?? {}), version: part.version + 1 },
            });
            if (done.count !== 1) throw erpStaleVersion('part', { rowKind: part.rowKind });
        }
        const moved = await db.erpMigrationPack.updateMany({
            where: { id: pack.id, tenantId: ctx.tenantId, packStatus: 'STAGING', version: pack.version },
            data: { packStatus: 'SIGNED', manifestJson: asJson(manifest), manifestHash, signedByUserId: ctx.userId, signedAt: new Date(), version: pack.version + 1 },
        });
        if (moved.count !== 1) throw erpStaleVersion('migration pack', { id: pack.id, version: pack.version });
        await logEvent(db, ctx, {
            action: 'ERP_MIGRATION_PACK_SIGNED', entityType: 'ErpMigrationPack', entityId: pack.id,
            detailsJson: audit('erp_migration_pack_signed', { bookId: pack.bookId, packNo: pack.packNo, manifestHash, rows: Object.fromEntries(manifest.parts.map((p) => [p.rowKind, p.rowCount])) }),
        });
        return { ...(await packView(db, ctx, await readPack(db, ctx, packId))), replayed: false };
    }, PACK_TX);
}

// ─── Withdraw ────────────────────────────────────────────────────────────

/**
 * Give a pack up. What it already loaded stays in ERP and stays its own: the
 * next pack brings only the other kinds, and acceptance reads both. A kind
 * halfway through loading is finished first, so no record is left unnamed.
 */
export async function withdrawErpMigrationPack(ctx: RequestContext, packId: string, input: { expectedVersion: number; withdrawnCode: string }) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpMigrationPack', packId);
    const withdrawnCode = oneOf(input.withdrawnCode, MIGRATION_WITHDRAW_CODES, 'withdrawnCode');
    const first = await runInTenantContext(ctx, (db) => readPack(db, ctx, packId));
    if (first.packStatus !== 'STAGING') await assertErpPerson(ctx, 'accounting_approve', 'ErpMigrationPack', packId);
    return runInTenantContext(ctx, async (db) => {
        await lockTaxBook(db, first.bookId);
        const pack = await readPack(db, ctx, packId);
        if (pack.packStatus === 'WITHDRAWN' && pack.version === input.expectedVersion + 1 && pack.withdrawnCode === withdrawnCode) return { ...(await packView(db, ctx, pack)), replayed: true };
        if (pack.version !== input.expectedVersion) throw erpStaleVersion('migration pack', { id: pack.id, version: pack.version });
        if (pack.packStatus !== 'STAGING' && pack.packStatus !== 'SIGNED') throw packStatusRefusal(pack, 'SIGNED');
        await refreshPackInTx(db, ctx, pack);
        await setGivenUpAssetsAside(db, ctx, await readParts(db, ctx, packId));
        const parts = await readParts(db, ctx, packId);
        const counts = await countRows(db, ctx, parts.map((p) => p.id));
        const loaded = (p: PartRow) => counts.get(p.id)?.LOADED ?? 0;
        // A month of pay a crash left without its row's mark would come over again with the next pack.
        const payOpen = await db.erpMigrationRow.findMany({ where: { tenantId: ctx.tenantId, rowKind: 'PAYROLL_YTD', rowStatus: { in: ['WAITING', 'HELD'] }, part: { packId } }, select: { id: true }, take: MIGRATION_ROWS_MAX });
        const unmarked = payOpen.length === 0 ? 0 : await db.erpPayrollHistoryMonth.count({ where: { tenantId: ctx.tenantId, packId, rowId: { in: payOpen.map((r) => r.id) } } });
        const halfway = parts.filter((p) => (p.partStatus === 'LOADING' && loaded(p) > 0) || (p.rowKind === 'PAYROLL_YTD' && unmarked > 0));
        if (halfway.length > 0) {
            throw new ConflictError('A kind is halfway through loading. Finish it before the pack is withdrawn.', { reason: 'ERP_MIGRATION_PART_LOADING', kinds: halfway.map((p) => p.rowKind) });
        }
        const journalId = parts.find((p) => p.partStatus === 'LOADING' && p.targetId)?.targetId ?? null;
        const journal = journalId ? await db.erpJournal.findFirst({ where: { id: journalId, tenantId: ctx.tenantId }, select: { status: true } }) : null;
        // One that is posted here was reversed since, or its kind would be approved.
        if (journal && journal.status !== 'DISCARDED' && journal.status !== 'POSTED') {
            throw new ConflictError('The opening journal of this pack still waits. Discard it first.', { reason: 'ERP_MIGRATION_OPENING_WAITS', journalId, journalStatus: journal.status });
        }
        if ([...(await readPackActivations(db, ctx, packId)).values()].some((a) => a.status === 'PREPARED')) {
            throw new ConflictError('A warehouse of this pack still waits for its approval. Decide it first.', { reason: 'ERP_MIGRATION_STOCK_WAITS' });
        }
        // A kind that left nothing in ERP goes with the pack, so the next one may bring it.
        const open = parts.filter((p) => p.partStatus !== 'APPROVED' && loaded(p) === 0);
        for (const part of open) {
            const done = await db.erpMigrationPart.updateMany({ where: { id: part.id, tenantId: ctx.tenantId, version: part.version }, data: { partStatus: 'WITHDRAWN', version: part.version + 1 } });
            if (done.count !== 1) throw erpStaleVersion('part', { rowKind: part.rowKind });
        }
        const moved = await db.erpMigrationPack.updateMany({
            where: { id: pack.id, tenantId: ctx.tenantId, version: pack.version },
            data: { packStatus: 'WITHDRAWN', withdrawnByUserId: ctx.userId, withdrawnAt: new Date(), withdrawnCode, version: pack.version + 1 },
        });
        if (moved.count !== 1) throw erpStaleVersion('migration pack', { id: pack.id, version: pack.version });
        await logEvent(db, ctx, {
            action: 'ERP_MIGRATION_PACK_WITHDRAWN', entityType: 'ErpMigrationPack', entityId: pack.id,
            detailsJson: audit('erp_migration_pack_withdrawn', { bookId: pack.bookId, packNo: pack.packNo, withdrawnCode, kindsKept: parts.filter((p) => !open.includes(p)).map((p) => p.rowKind) }),
        });
        return { ...(await packView(db, ctx, await readPack(db, ctx, packId))), replayed: false };
    }, PACK_TX);
}

/** Rows whose asset was rejected or withdrawn left nothing in ERP. One still on its way is decided first. */
async function setGivenUpAssetsAside(db: PrismaTx, ctx: RequestContext, parts: readonly PartRow[]): Promise<void> {
    const part = parts.find((p) => p.rowKind === 'ASSETS' && p.partStatus !== 'APPROVED');
    if (!part) return;
    const rows = await db.erpMigrationRow.findMany({ where: { tenantId: ctx.tenantId, partId: part.id }, select: { id: true, rowStatus: true }, take: MIGRATION_ROWS_MAX });
    const assets = await db.fixedAsset.findMany({
        where: { tenantId: ctx.tenantId, bookId: part.bookId, commandId: { in: rows.map((r) => assetCommandId(r.id)) } }, select: { commandId: true, assetStatus: true }, take: MIGRATION_ROWS_MAX,
    });
    const statusOf = new Map(assets.map((a) => [a.commandId, a.assetStatus]));
    const gone = (id: string) => ['REJECTED', 'WITHDRAWN'].includes(statusOf.get(assetCommandId(id)) ?? '');
    const unnamed = rows.filter((r) => r.rowStatus !== 'LOADED' && r.rowStatus !== 'SET_ASIDE' && statusOf.has(assetCommandId(r.id)) && !gone(r.id));
    if (unnamed.length > 0) throw new ConflictError('Assets of this pack were begun and not finished. Withdraw them, or finish loading.', { reason: 'ERP_MIGRATION_ASSET_STANDS', count: unnamed.length });
    const back = rows.filter((r) => r.rowStatus === 'LOADED' && gone(r.id)).map((r) => r.id);
    if (back.length === 0) return;
    await db.erpMigrationRow.updateMany({
        where: { tenantId: ctx.tenantId, partId: part.id, id: { in: back }, rowStatus: 'LOADED' },
        data: { rowStatus: 'SET_ASIDE', setAsideCode: 'SOURCE_ERROR', setAsideByUserId: ctx.userId, setAsideAt: new Date(), version: { increment: 1 } },
    });
}

// ─── Reads ───────────────────────────────────────────────────────────────

export async function getErpMigrationPack(ctx: RequestContext, packId: string) {
    await assertErp(ctx, 'view', 'ErpMigrationPack', packId);
    return runInTenantContext(ctx, async (db) => packView(db, ctx, await readPack(db, ctx, packId)));
}

const PACKS_SHOWN = 50;

/** The newest packs of a book. A longer list says that it was cut. */
export async function listErpMigrationPacks(ctx: RequestContext, bookId: string) {
    await assertErp(ctx, 'view', 'ErpMigrationPack', bookId);
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, bookId);
        const packs = await db.erpMigrationPack.findMany({
            where: { tenantId: ctx.tenantId, bookId: book.id }, orderBy: { packNo: 'desc' }, take: PACKS_SHOWN + 1,
            select: { id: true, packNo: true, sourceLabel: true, cutoverDay: true, sourceCurrency: true, packStatus: true, signedAt: true, acceptedAt: true, version: true, createdAt: true },
        });
        const items = packs.slice(0, PACKS_SHOWN).map((p) => ({
            ...p, cutoverDay: dateAsDay(p.cutoverDay), signedAt: p.signedAt?.toISOString() ?? null, acceptedAt: p.acceptedAt?.toISOString() ?? null, createdAt: p.createdAt.toISOString(),
        }));
        return { items, truncated: packs.length > PACKS_SHOWN };
    });
}

/** The rows whose asset was neither rejected nor withdrawn. Such a row is not set aside. */
async function standingAssets(db: PrismaTx, ctx: RequestContext, bookId: string, rowIds: readonly string[]): Promise<Set<string>> {
    const rowOf = new Map(rowIds.map((id) => [assetCommandId(id), id]));
    const assets = await db.fixedAsset.findMany({
        where: { tenantId: ctx.tenantId, bookId, commandId: { in: [...rowOf.keys()] }, assetStatus: { notIn: ['REJECTED', 'WITHDRAWN'] } }, select: { commandId: true }, take: rowIds.length + 1,
    });
    return new Set(assets.flatMap((a) => rowOf.get(a.commandId ?? '') ?? []));
}

export interface MigrationRowQuery { rowKind: string; rowStatus?: string; afterLine?: number; limit?: number }

/** One kind's rows a page at a time. Pay, bank and leave content is withheld, and says so, without its key. */
export async function listErpMigrationRows(ctx: RequestContext, packId: string, query: MigrationRowQuery) {
    await assertErp(ctx, 'accounting_manage', 'ErpMigrationPack', packId);
    const rowKind = oneOf(query.rowKind, MIGRATION_KINDS, 'rowKind');
    const rowStatus = query.rowStatus === undefined ? undefined : oneOf(query.rowStatus, ['WAITING', 'LOADED', 'HELD', 'SET_ASIDE'] as const, 'rowStatus');
    const take = erpPageSize(query.limit);
    const shown = mayReadMigrationKind(ctx, rowKind);
    if (!isErpRecordId(packId)) throw badRequest('This is not a pack id.', { reason: 'ERP_FIELD_INVALID', field: 'packId' });
    return runInTenantContext(ctx, async (db) => {
        const pack = await readPack(db, ctx, packId);
        const where: Prisma.ErpMigrationRowWhereInput = {
            tenantId: ctx.tenantId, rowKind, part: { packId: pack.id }, ...(rowStatus ? { rowStatus } : {}), lineNo: { gt: Math.max(0, Math.floor(query.afterLine ?? 0)) },
        };
        const rows = await db.erpMigrationRow.findMany({
            where, orderBy: { lineNo: 'asc' }, take: take + 1,
            select: {
                id: true, lineNo: true, sourceId: true, rowStatus: true, outcomeCode: true, targetType: true, targetId: true, setAsideCode: true, setAsideByUserId: true,
                version: true, migrationContent: shown,
            },
        });
        const page = rows.slice(0, take);
        const standing = rowKind === 'ASSETS' ? await standingAssets(db, ctx, pack.bookId, page.map((r) => r.id)) : new Set<string>();
        return {
            contentShown: shown, nextAfterLine: rows.length > take ? page[page.length - 1].lineNo : null,
            rows: page.map(({ migrationContent, sourceId, ...r }) => ({
                ...r, sourceId: shown ? sourceId : null, content: shown && typeof migrationContent === 'string' ? JSON.parse(migrationContent) as Record<string, unknown> : null,
                /** By its state. Whether this caller may, and in this pack, is the pack's `can.setAsideKinds`. */
                mayBeSetAside: (r.rowStatus === 'HELD' || (rowKind === 'ASSETS' && r.rowStatus === 'LOADED')) && !standing.has(r.id),
            })),
        };
    });
}
