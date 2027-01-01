/**
 * Building a stock export's files (Inflect Business P26.3).
 *
 * The rows are read a part at a time, each in a transaction of its own that
 * also moves the export on, so a build that stops goes on where it was and two
 * builders at once take turns. When every part is there, each file is streamed
 * into storage and only its hash and figures are kept.
 *
 * @module usecases/erp/costing/exports-build
 */
import { Readable } from 'node:stream';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { ConflictError } from '@/lib/errors/types';
import { minorAsText } from '@/lib/erp/ledger';
import { STOCK_EXPORT_KINDS, STOCK_EXPORT_SCHEMA, dayAfter, stockExportFileName, type StockExportKind } from '@/lib/erp/costing/export/contract';
import { exportDecimals, exportTallies, exportTies, exportTiesHold } from '@/lib/erp/costing/export/controls';
import { compareControls, compareExportFiles } from '@/lib/erp/costing/export/compare';
import { exportHeaderLine, exportRow } from '@/lib/erp/costing/export/csv';
import { manifestText, parseStockManifest, type StockExportChanges, type StockManifest } from '@/lib/erp/costing/export/manifest';
import { sha256Hex } from '@/lib/erp/vat/hash';
import { logger } from '@/lib/observability/logger';
import { buildTenantObjectKey, getStorageProvider } from '@/lib/storage';
import { assertErpPerson } from '../policy';
import { asJson } from '../tax-support';
import { buildDone, exportAltered, exportClosed, exportUnreadable, exportView, lockExportRow, progressOf, readExportRow, scopeOf, storedBytes, type ExportProgress, type ExportRow } from './exports-records';
import { EXPORT_START, journalRef, readExportPage } from './exports-rows';
import { assertStockExportActive, audit, runCostingTx } from './support';

export const EXPORT_PART_ROWS = 5_000;
const BUILD_BUDGET_MS = 20_000;
/** The file's length is kept as a whole number of 32 bits. */
const EXPORT_FILE_MAX_BYTES = 2_147_483_647;
const EFFECTS_MAX = 40;

/** Read parts until the time is up, and finish the files once there are no more to read. */
export async function buildErpStockExport(ctx: RequestContext, exportId: string, options: { budgetMs?: number; partRows?: number } = {}) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpStockExport', exportId);
    assertStockExportActive();
    const until = Date.now() + Math.min(Math.max(options.budgetMs ?? BUILD_BUDGET_MS, 0), 10 * 60_000);
    const partRows = Math.min(Math.max(options.partRows ?? EXPORT_PART_ROWS, 1), EXPORT_PART_ROWS);
    for (;;) {
        const row = await runCostingTx(ctx, (db) => buildPart(db, ctx, exportId, partRows));
        if (row.exportStatus === 'PREPARED') return { ...exportView(row, ctx), done: true };
        if (row.exportStatus !== 'BUILDING') throw exportClosed(row);
        if (buildDone(progressOf(row))) return { ...exportView(await finishExport(ctx, row), ctx), done: true };
        if (Date.now() >= until) return { ...exportView(row, ctx), done: false };
    }
}

/** One part: its rows, and how far the build is with it, in one transaction. */
async function buildPart(db: PrismaTx, ctx: RequestContext, exportId: string, partRows: number): Promise<ExportRow> {
    const row = await lockExportRow(db, ctx, exportId);
    const progress = progressOf(row);
    if (row.exportStatus !== 'BUILDING' || buildDone(progress)) return row;
    const kind = STOCK_EXPORT_KINDS[progress.file];
    const page = await readExportPage(db, scopeOf(ctx, row, progress.pins), kind, progress.cursor, partRows);
    const tallies = exportTallies(progress.tallies);
    const lines = page.rows.map((values) => {
        const { line, cells } = exportRow(kind, values);
        tallies[kind].add(cells);
        return line;
    });
    const next: ExportProgress = {
        ...progress,
        file: page.more ? progress.file : progress.file + 1,
        cursor: page.more ? page.next : EXPORT_START,
        parts: { ...progress.parts, [kind]: progress.parts[kind] + (lines.length > 0 ? 1 : 0) },
        tallies: { ...progress.tallies, [kind]: tallies[kind].store() },
    };
    if (lines.length > 0) {
        const partCsv = lines.join('');
        await db.erpStockExportPart.create({
            data: { tenantId: ctx.tenantId, exportId: row.id, fileKind: kind, partNo: next.parts[kind], rowCount: lines.length, partSha256: sha256Hex(partCsv), partCsv },
            select: { id: true },
        });
    }
    await db.erpStockExport.update({ where: { id: row.id }, data: { progressJson: asJson(next), version: row.version + 1 }, select: { id: true } });
    return { ...row, progressJson: asJson(next) as ExportRow['progressJson'], version: row.version + 1 };
}

interface WrittenFile { kind: StockExportKind; key: string; sha256: string; byteLength: number }

const readPart = (ctx: RequestContext, exportId: string, fileKind: StockExportKind, partNo: number) =>
    runCostingTx(ctx, (db) => db.erpStockExportPart.findFirst({ where: { tenantId: ctx.tenantId, exportId, fileKind, partNo }, select: { partCsv: true, partSha256: true } }));

/** A file's bytes, a part at a time, each held against the hash it was stored with. */
async function* partsOf(ctx: RequestContext, exportId: string, kind: StockExportKind, parts: number): AsyncGenerator<string> {
    yield exportHeaderLine(kind);
    // One part at a time is what keeps a file of any length out of memory.
    for (let partNo = 1; partNo <= parts; partNo += 1) {
        const part = await readPart(ctx, exportId, kind, partNo);
        // Gone when another builder finished first: this one's copy is then thrown away.
        if (!part || sha256Hex(part.partCsv) !== part.partSha256) throw exportAltered('PART', kind);
        yield part.partCsv;
    }
}

async function finishExport(ctx: RequestContext, row: ExportRow): Promise<ExportRow> {
    const progress = progressOf(row);
    const tallies = exportTallies(progress.tallies);
    if (tallies.stock.rows === 0) throw new ConflictError('There is no stock of this period to export.', { reason: 'ERP_EXPORT_EMPTY' });
    // The same entries make both sides, so a difference is a fault and nobody is given the files.
    if (!exportTiesHold(tallies)) throw new ConflictError('The movements do not explain the change in stock. Nothing was exported.', { reason: 'ERP_EXPORT_NOT_TIED' });
    const storage = getStorageProvider();
    const written: WrittenFile[] = [];
    try {
        for (const kind of STOCK_EXPORT_KINDS) {
            const key = buildTenantObjectKey(ctx.tenantId, 'exports', `${progress.pins.exportCode}-${stockExportFileName(kind)}`);
            const file: WrittenFile = { kind, key, sha256: '', byteLength: 0 };
            written.push(file);
            const saved = await storage.write(key, Readable.from(partsOf(ctx, row.id, kind, progress.parts[kind])), { mimeType: 'text/csv', maxSizeBytes: EXPORT_FILE_MAX_BYTES });
            file.sha256 = saved.sha256;
            file.byteLength = saved.sizeBytes;
        }
        const files: StockManifest['files'] = written.map(({ kind, sha256 }) => ({
            kind, name: stockExportFileName(kind), revision: row.revision, rows: tallies[kind].rows, controls: tallies[kind].controls(), sha256,
        }));
        const changes = row.revision === 1 ? null : await changesSince(ctx, row, files, written);
        const text = manifestText({
            schema: STOCK_EXPORT_SCHEMA, status: 'prepared', export_id: progress.pins.exportCode, export_number: row.exportNumber, series_id: row.seriesId, revision: row.revision,
            source_company: progress.pins.company, target_client: row.clientRef ?? '', audit_id: row.auditRef ?? '', request_ref: row.requestRef ?? '',
            period: { start_inclusive: scopeOf(ctx, row, progress.pins).startsOn, end_exclusive: dayAfter(scopeOf(ctx, row, progress.pins).endsOn), time_zone: progress.pins.timeZone },
            ledger_cutoff: row.ledgerThroughNo > 0 ? journalRef(row.ledgerThroughNo) : '', value_entry_cutoff: row.throughEntryNo,
            warehouse_names: Object.fromEntries(progress.pins.warehouses.map((w) => [w.code, w.label])),
            cost_policy: progress.pins.costPolicy, cost_policies: progress.pins.costPolicies, currency: 'EUR', money_scale: 2, unit_scale: exportDecimals(tallies),
            rounding: 'ROUND_HALF_UP', price_basis: 'sales_order', ties: exportTies(tallies), outside_the_files: progress.pins.outside, changes, files,
        });
        const outcome = await runCostingTx(ctx, (db) => recordFiles(db, ctx, row.id, text, changes, written, files));
        if (!outcome.own) await throwAway(written);
        return outcome.row;
    } catch (err) {
        // Read under the lock, so a commit whose answer was lost is over by then. While nothing is known, nothing is deleted.
        const now = await runCostingTx(ctx, (db) => lockExportRow(db, ctx, row.id)).catch(() => null);
        if (now === null) throw err;
        const kept = new Set(now.files.map((f) => f.fileStorageKey));
        await throwAway(written.filter((w) => !kept.has(w.key)));
        // This build finished after all, or another one did first and took the parts with it.
        if (kept.size > 0) return now;
        if (now.exportStatus !== 'BUILDING') throw exportClosed(now);
        throw err;
    }
}

async function recordFiles(
    db: PrismaTx, ctx: RequestContext, exportId: string, text: string, changes: StockExportChanges | null, written: readonly WrittenFile[], files: StockManifest['files'],
): Promise<{ row: ExportRow; own: boolean }> {
    const row = await lockExportRow(db, ctx, exportId);
    if (row.exportStatus === 'PREPARED') return { row, own: false };
    if (row.exportStatus !== 'BUILDING') throw exportClosed(row);
    await db.erpStockExportFile.createMany({
        data: written.map((w, i) => ({
            tenantId: ctx.tenantId, exportId, fileKind: w.kind, exportFileName: files[i].name, rowCount: files[i].rows, controlsJson: asJson(files[i].controls), contentSha256: w.sha256,
            byteLength: w.byteLength, fileStorageKey: w.key,
        })),
    });
    const manifestSha256 = sha256Hex(text);
    await db.erpStockExport.update({
        where: { id: exportId },
        data: { manifestText: text, manifestSha256, ...(changes ? { changesJson: asJson(changes) } : {}), exportStatus: 'PREPARED', version: row.version + 1 }, select: { id: true },
    });
    await db.erpStockExportPart.deleteMany({ where: { tenantId: ctx.tenantId, exportId } });
    await logEvent(db, ctx, {
        action: 'ERP_STOCK_EXPORT_PREPARED', entityType: 'ErpStockExport', entityId: exportId,
        detailsJson: audit('erp_stock_export_prepared', { bookId: row.bookId, exportNumber: row.exportNumber, revision: row.revision, manifestSha256, rows: files.reduce((sum, f) => sum + f.rows, 0) }),
    });
    return { row: await readExportRow(db, ctx, exportId), own: true };
}

async function throwAway(written: readonly WrittenFile[]): Promise<void> {
    for (const { key } of written) {
        await getStorageProvider().delete(key).catch(() => logger.warn('A stock export file nobody uses could not be deleted.', { component: 'erp-stock-export' }));
    }
}

/**
 * What this revision changes in the last one somebody could have relied on:
 * the last released, else the last completed.
 */
async function changesSince(ctx: RequestContext, row: ExportRow, files: StockManifest['files'], written: readonly WrittenFile[]): Promise<StockExportChanges | null> {
    const found = await runCostingTx(ctx, async (db) => {
        const where = { tenantId: ctx.tenantId, seriesId: row.seriesId, revision: { lt: row.revision }, manifestSha256: { not: null } };
        const released = await db.erpStockExport.findFirst({ where: { ...where, approvedByUserId: { not: null } }, orderBy: { revision: 'desc' }, select: { id: true } });
        const before = released ?? await db.erpStockExport.findFirst({ where, orderBy: { revision: 'desc' }, select: { id: true } });
        if (!before) return null;
        const earlier = await readExportRow(db, ctx, before.id);
        const since = await db.$queryRawUnsafe<{ effect: string; after: boolean; entries: number; valueMinor: string }[]>(
            `SELECT e."effect", e."entryDay" > $4::date AS "after", COUNT(*)::int AS "entries", SUM(e."valueDeltaMinor")::text AS "valueMinor" FROM "ErpValueEntry" e
              WHERE e."tenantId" = $1 AND e."bookId" = $2 AND e."warehouseId" = ANY($3::text[]) AND e."entryNo" > $5 AND e."entryNo" <= $6
              GROUP BY 1, 2 ORDER BY 2, 1 LIMIT ${EFFECTS_MAX}`,
            ctx.tenantId, row.bookId, row.warehouseIds, scopeOf(ctx, row, progressOf(row).pins).endsOn, earlier.throughEntryNo, row.throughEntryNo,
        );
        return { earlier, since };
    });
    if (!found) return null;
    const { earlier, since } = found;
    const old = parseStockManifest(earlier.manifestText as string);
    if ('failure' in old) throw exportAltered(old.failure);
    const compared: StockExportChanges['files'] = [];
    for (const { kind, key, sha256 } of written) {
        const before = earlier.files.find((f) => f.fileKind === kind);
        if (!before) throw exportAltered('FILE_MISSING', kind);
        if (before.contentSha256 === sha256) {
            compared.push({ kind, rows_added: 0, rows_removed: 0, rows_changed: 0, added: [], removed: [], changed: [], rows_compared: true });
            continue;
        }
        try {
            compared.push(await compareExportFiles(kind, storedBytes(ctx, before.fileStorageKey), storedBytes(ctx, key)));
        } catch {
            throw exportUnreadable(kind);
        }
    }
    return {
        compared_revision: earlier.revision, compared_export_id: old.manifest.export_id, compared_manifest_sha256: earlier.manifestSha256 as string,
        entries_since: since.map((e) => ({ effect: e.effect.toLowerCase(), booked: e.after ? 'after_period_end' : 'by_period_end', entries: e.entries, value_change: minorAsText(BigInt(e.valueMinor)) })),
        files: compared, controls: compareControls(old.manifest, { files }),
    };
}
