/**
 * THE CLIENT DATA IMPORTED FOR AN AUDIT (Infleqt Audit 6a): list, detail, lines,
 * delete. Importing is `usecases/audit-dataset-import.ts`; every write is
 * `AuditDatasetRepository`'s.
 *
 *   - Lines are read of a COMPLETE dataset only. The rest are attempts, listed
 *     with their code and never opened.
 *   - Any fieldwork person removes an attempt; a partner or a manager deletes a
 *     complete dataset, not of a completed audit.
 *   - Anybody doing fieldwork stops an import that has not ended (6c).
 *   - A deleted dataset keeps its own row (name, days, counts, totals, hash, who
 *     deleted it). Its lines go at once, and count until they are gone.
 *   - The lines of a COMPLETED audit's dataset may be removed by hand (6d). It
 *     stays complete, its summaries stay, and a read of its lines says when they went.
 *
 * Audit edition only (roadmap rule 3).
 */
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { isAuditReadOnly } from '@/lib/audit-lifecycle';
import { ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { failureCode } from '@/lib/errors/failure-code';
import { logger } from '@/lib/observability/logger';
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { DATASET_KIND_SPECS, isDatasetKind, type DatasetKind } from '@/lib/audit-datasets/kinds';
import { isQuietEnd } from '@/lib/audit-datasets/quiet-hours';
import { isRunningDataset } from '@/lib/audit-datasets/statuses';
import { DATASET_SEAL_TIMEOUT_MS, DATASET_LINES_PAGE, DATASET_LIST_PAGE } from '@/lib/audit-datasets/limits';
import { splitPlace } from '@/lib/audit-datasets/refusals';
import type { RequestReopened } from '@/lib/audit-datasets/request-reopened';
import type { RunProcedure } from '@/lib/audit-inventory/runs';
import { isTriedAgain } from '@/lib/audit-datasets/summaries';
import { assertCanCancelDatasets, assertCanReadDatasets, assertCanRemoveDatasets, assertCanRemoveLines, assertCanRemoveThisDataset, mayCancelDataset, mayImportDatasets, mayRemoveDataset, mayRemoveLines, maySummariseAgain } from '../policies/audit-dataset.policies';
import { AuditDatasetRepository, type ViewedDataset } from '../repositories/AuditDatasetRepository';
import { AuditInventoryCountRepository } from '../repositories/AuditInventoryCountRepository';
import { AuditInventoryRunRepository } from '../repositories/AuditInventoryRunRepository';
import { AuditInventoryCutoffRepository } from '../repositories/AuditInventoryCutoffRepository';
import { AuditRepository } from '../repositories/AuditRepository';
import { clearDatasetLines } from '../services/audit-dataset-cleanup';
import { measureEnd, tellImporter } from '../services/audit-dataset-end';
import { readRequestsReopened, withoutDataset } from '../services/audit-dataset-request-reopened';
import { logEvent } from '../events/audit';
import { readPeriod as readClientFilePeriod } from './client-file-retention';
import type { RequestContext } from '../types';

/** How long a person who deletes or cancels waits for the lines to go; three million take about 7 seconds. */
const CLEAR_WHILE_WAITING_MS = 10_000;

export interface DatasetView {
    id: string;
    auditId: string;
    requestId: string;
    /** The client's own item: what another try starts from. */
    sourceItemId: string;
    datasetKind: string;
    label: string;
    status: string;
    file: { name: string; bytes: number; sha256: string; kind: string; sheetName: string | null };
    /** The fields the file had. A field not here is absent, which is never a zero. */
    presentColumns: string[];
    blankCells: unknown;
    roundedCells: unknown;
    fileRows: number;
    leftOutAbove: number;
    leftOutBelow: number;
    leftOutOfPeriod: number;
    currency: string | null;
    vatBasis: string | null;
    periodStart: string | null;
    periodEnd: string;
    rowsChecked: number;
    rowsTotal: number;
    rowsStored: number;
    refusedRows: number;
    contentHash: string | null;
    firstOn: string | null;
    lastOn: string | null;
    /** Decimal text; null where the file had nothing to add up. */
    totals: { quantity: string | null; amount: string | null; costAmount: string | null; value: string | null; costValue: string | null };
    valueDerivedRows: number;
    valueMissingRows: number;
    costDerivedRows: number;
    costMissingRows: number;
    warnings: string[];
    failureCode: string | null;
    /** What the reason is about, where it has one: a line of the file, the limit it is over, or the rows the workspace already held. */
    failureLine: number | null;
    failureLimit: number | null;
    rowsHeld: number | null;
    /** The dataset that already holds the same data, where that is the reason. */
    sameAsId: string | null;
    /** Of an import that has not ended: nobody is at work on it, and when it goes on where that is known. */
    waiting: { until: string | null; quietHours: boolean } | null;
    createdAt: string;
    createdBy: { id: string; name: string | null };
    cancelledBy: { id: string; name: string | null } | null;
    sealedAt: string | null;
    endedAt: string | null;
    deletedAt: string | null;
    deletedBy: { id: string; name: string | null } | null;
    /** Its lines were removed after its audit was completed; its figures stay. */
    linesRemovedAt: string | null;
    linesRemovedBy: { id: string; name: string | null } | null;
    /** By item and by month, for the later work. Null until the import is complete. `waitsUntil`: the end of the quiet hours, while it waits for that. */
    summary: { status: string; failureCode: string | null; at: string | null; triedAgain: boolean; waitsUntil: string | null } | null;
    /** The client's request was reopened after this import, and it is not settled that this is still the file. Of complete data only. */
    requestReopened: RequestReopened | null;
}

async function assertInEdition(ctx: RequestContext): Promise<void> {
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

const iso = (at: Date | null) => at && at.toISOString();
const isoDay = (day: Date | null) => day && day.toISOString().slice(0, 10);

async function toViews(db: PrismaTx, ctx: RequestContext, rows: readonly ViewedDataset[]): Promise<DatasetView[]> {
    const ids = [...new Set(rows.flatMap((r) => [r.createdByUserId, r.cancelledByUserId, r.deletedByUserId, r.linesRemovedByUserId]).filter((id) => id !== null))];
    const users = ids.length ? await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true }, take: ids.length }) : [];
    const names = new Map(users.map((u) => [u.id, u.name]));
    const person = (id: string) => ({ id, name: names.get(id) ?? null });
    const reopened = await readRequestsReopened(db, ctx, rows.map(({ id }) => id));
    return rows.map((row) => {
        const {
            sourceFileName, sourceFileBytes, sourceFileSha256, sourceFileKind, sheetName,
            quantityTotal, amountTotal, costAmountTotal, valueTotal, costValueTotal,
            failureCode: storedFailure, leaseExpiresAt, nextTryAt, startedAt: _startedAt, createdByUserId, cancelledByUserId, deletedByUserId, rowsClearedAt: _rowsClearedAt,
            linesRemovedByUserId, summaryStatus, summaryFailure, summarisedAt, summaryTries: _summaryTries, summaryCutOffs: _summaryCutOffs, ...rest
        } = row;
        const failure = storedFailure === null ? null : splitPlace(storedFailure);
        const text = (total: { toFixed(): string } | null) => total && total.toFixed();
        const nobodyAtWork = !(leaseExpiresAt && leaseExpiresAt > new Date());
        const quietHours = nextTryAt !== null && isQuietEnd(nextTryAt);
        return {
            ...rest,
            failureCode: failure?.code ?? null,
            failureLine: failure?.line ?? null,
            failureLimit: failure?.limit ?? null,
            rowsHeld: failure?.held ?? null,
            sameAsId: failure?.datasetId ?? null,
            file: { name: sourceFileName, bytes: sourceFileBytes, sha256: sourceFileSha256, kind: sourceFileKind, sheetName },
            totals: { quantity: text(quantityTotal), amount: text(amountTotal), costAmount: text(costAmountTotal), value: text(valueTotal), costValue: text(costValueTotal) },
            periodStart: isoDay(rest.periodStart),
            periodEnd: isoDay(rest.periodEnd)!,
            firstOn: isoDay(rest.firstOn),
            lastOn: isoDay(rest.lastOn),
            createdAt: rest.createdAt.toISOString(),
            createdBy: person(createdByUserId),
            cancelledBy: cancelledByUserId ? person(cancelledByUserId) : null,
            waiting: isRunningDataset(row.status) && nobodyAtWork ? { until: iso(nextTryAt), quietHours } : null,
            sealedAt: iso(rest.sealedAt),
            endedAt: iso(rest.endedAt),
            deletedAt: iso(rest.deletedAt),
            deletedBy: deletedByUserId ? person(deletedByUserId) : null,
            linesRemovedAt: iso(rest.linesRemovedAt),
            linesRemovedBy: linesRemovedByUserId ? person(linesRemovedByUserId) : null,
            summary: summaryStatus === null ? null : {
                status: summaryStatus,
                failureCode: summaryFailure,
                at: iso(summarisedAt),
                triedAgain: isTriedAgain(row),
                waitsUntil: (summaryStatus === 'PENDING' || isTriedAgain(row)) && nobodyAtWork && quietHours ? iso(nextTryAt) : null,
            },
            requestReopened: withoutDataset(reopened.get(row.id)),
        };
    });
}

/** The datasets of an audit and the attempts at one, newest first. */
export async function listAuditDatasets(
    ctx: RequestContext,
    query: { auditId: string; cursor?: string },
): Promise<{ datasets: DatasetView[]; nextCursor: string | null }> {
    assertCanReadDatasets(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        const rows = await AuditDatasetRepository.list(db, ctx, query.auditId, { cursor: query.cursor, take: DATASET_LIST_PAGE + 1 });
        const page = rows.slice(0, DATASET_LIST_PAGE);
        return { datasets: await toViews(db, ctx, page), nextCursor: rows.length > page.length ? page[page.length - 1]!.id : null };
    });
}

async function readDataset(db: PrismaTx, ctx: RequestContext, datasetId: string): Promise<ViewedDataset & { datasetKind: DatasetKind }> {
    const dataset = await AuditDatasetRepository.get(db, ctx, datasetId);
    if (!dataset || !isDatasetKind(dataset.datasetKind)) throw notFound('Client data not found');
    return { ...dataset, datasetKind: dataset.datasetKind };
}

/** One dataset with where it belongs, and what this person may do with it now. */
export interface DatasetDetailView extends DatasetView {
    audit: { id: string; title: string; status: string };
    request: { id: string; number: number; title: string };
    /**
     * The client's file, which the dataset outlives: when it was deleted, and the
     * years this workspace keeps client files for, where that is set.
     */
    sourceFile: { deletedAt: string | null; keptYears: number | null };
    /** Of one refused as the same data: what is left of the other now. */
    sameAs: 'WHOLE' | 'WITHOUT_ROWS' | 'DELETED' | null;
    can: {
        /** Import a file into its audit: also to start over from an attempt. */
        import: boolean;
        /** Read the list of refused rows, which holds the client's own cells. */
        readRefusals: boolean;
        /** Stop it, while it has not ended. */
        cancel: boolean;
        /** Delete it, or remove the attempt. */
        remove: boolean;
        /** Remove its lines and keep its summaries. */
        removeLines: boolean;
        /** Have its summaries made again, once nothing tries by itself any more. */
        summariseAgain: boolean;
    };
}

export async function getAuditDataset(ctx: RequestContext, datasetId: string): Promise<DatasetDetailView> {
    assertCanReadDatasets(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        const dataset = await readDataset(db, ctx, datasetId);
        const place = await AuditDatasetRepository.getPlace(db, ctx, datasetId);
        if (!place) throw notFound('Client data not found');
        const { sourceItem, ...belongsTo } = place;
        const view = (await toViews(db, ctx, [dataset]))[0]!;
        const same = view.sameAsId && (await AuditDatasetRepository.getRemains(db, ctx, view.sameAsId));
        return {
            ...view,
            ...belongsTo,
            sourceFile: {
                deletedAt: sourceItem.fileRecordId === null ? iso(sourceItem.fileDeletedAt) : null,
                keptYears: await readClientFilePeriod(db, ctx.tenantId),
            },
            sameAs: view.sameAsId === null ? null : !same ? 'DELETED' : same.linesRemovedAt ? 'WITHOUT_ROWS' : 'WHOLE',
            can: {
                import: mayImportDatasets(ctx) && !isAuditReadOnly(place.audit.status),
                readRefusals: mayImportDatasets(ctx),
                cancel: mayCancelDataset(ctx, dataset),
                remove: mayRemoveDataset(ctx, dataset, place.audit.status),
                removeLines: mayRemoveLines(ctx, dataset, place.audit.status),
                summariseAgain: maySummariseAgain(ctx, dataset),
            },
        };
    });
}

/** What the pages of client data offer this person. Refuses whoever may not open them, and every workspace outside the audit edition. */
export async function getDatasetAccess(ctx: RequestContext): Promise<{ mayImport: boolean }> {
    assertCanReadDatasets(ctx);
    await assertInEdition(ctx);
    return { mayImport: mayImportDatasets(ctx) };
}

export interface DatasetLinesView {
    /** The fields the file had, in the order of each line's values. */
    columns: string[];
    lines: Array<{ lineNo: number; values: (string | null)[] }>;
    nextAfter: number | null;
}

/** A page of a complete dataset's lines, after a line of the client's file. */
export async function listAuditDatasetLines(ctx: RequestContext, datasetId: string, query: { after: number }): Promise<DatasetLinesView> {
    assertCanReadDatasets(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        const dataset = await readDataset(db, ctx, datasetId);
        if (dataset.status !== 'COMPLETE') {
            throw new ConflictError('This client data was not imported completely, so its lines cannot be read.', { reason: 'DATASET_NOT_COMPLETE' });
        }
        if (dataset.linesRemovedAt !== null) {
            throw new ConflictError('The rows of this client data were removed after its audit was completed.', { reason: 'DATASET_LINES_REMOVED', removedAt: iso(dataset.linesRemovedAt) });
        }
        const found = await AuditDatasetRepository.linesAfter(db, ctx, { id: dataset.id, kind: dataset.datasetKind }, query.after, DATASET_LINES_PAGE + 1);
        const page = found.slice(0, DATASET_LINES_PAGE);
        // A column the file did not have is left out, so its blanks are not taken for empty cells.
        const shown = DATASET_KIND_SPECS[dataset.datasetKind].columns.flatMap((column, i) => (dataset.presentColumns.includes(column) ? [i] : []));
        return {
            columns: dataset.presentColumns,
            lines: page.map((line) => ({ lineNo: line.lineNo, values: shown.map((i) => line.values[i] ?? null) })),
            nextAfter: found.length > page.length ? page[page.length - 1]!.lineNo : null,
        };
    });
}

/**
 * Stop an import that waits or runs. The run at work on it finds out before its
 * next batch, or within seconds while it only reads, and what it stored is
 * cleared here. One that ended in the meantime stays as it ended.
 */
export async function cancelAuditDataset(ctx: RequestContext, datasetId: string): Promise<{ cancelled: true; linesCleared: boolean }> {
    await assertCanCancelDatasets(ctx, datasetId);
    await assertInEdition(ctx);
    const dataset = await runInTenantContext(
        ctx,
        async (db) => {
            const found = await readDataset(db, ctx, datasetId);
            if (!isRunningDataset(found.status) || !(await AuditDatasetRepository.cancel(db, ctx, datasetId))) {
                throw new ConflictError('This import has already ended, so there is nothing to cancel.', { reason: 'DATASET_NOT_RUNNING' });
            }
            await logEvent(db, ctx, {
                action: 'AUDIT_DATASET_CANCELLED',
                entityType: 'AuditDataset',
                entityId: datasetId,
                detailsJson: { category: 'custom', event: 'dataset_cancelled', auditId: found.auditId, datasetKind: found.datasetKind, statusBefore: found.status, rowsStored: found.rowsStored },
            });
            // Whoever stops their own sees it. A colleague's would be waited for.
            if (ctx.userId !== found.createdByUserId) await tellImporter(db, ctx, found, 'CANCELLED');
            return found;
        },
        // One that is being completed holds its row for as long as that takes.
        { timeout: DATASET_SEAL_TIMEOUT_MS },
    );
    measureEnd(dataset, 'CANCELLED', 0);
    return { cancelled: true, linesCleared: await clearNow(ctx, dataset) };
}

/** Work that stands on a dataset. */
export interface DatasetUse {
    kind: 'COUNT' | RunProcedure | 'CUT_OFF';
    id: string;
    number: number;
}

/**
 * What stands on a dataset and was not set aside. The rest of the inventory work
 * and the profitability work (Phases 7 and 8) name themselves here as they come.
 */
export async function readDatasetUses(db: PrismaTx, ctx: RequestContext, datasetId: string): Promise<DatasetUse[]> {
    const counts = await AuditInventoryCountRepository.standingOn(db, ctx, datasetId);
    const runs = await AuditInventoryRunRepository.standingOn(db, ctx, datasetId);
    const cutoffs = await AuditInventoryCutoffRepository.standingOn(db, ctx, datasetId);
    return [
        ...counts.map(({ id, number }): DatasetUse => ({ kind: 'COUNT', id, number })),
        ...runs.map(({ id, number, procedure }): DatasetUse => ({ kind: procedure as RunProcedure, id, number })),
        ...cutoffs.map(({ id, number }): DatasetUse => ({ kind: 'CUT_OFF', id, number })),
    ];
}

/**
 * Delete a dataset, or remove an attempt. Unreadable at once; its lines are
 * cleared after the commit. Asked again of a deleted one, it goes on clearing.
 */
export async function deleteAuditDataset(ctx: RequestContext, datasetId: string): Promise<{ deleted: true; linesCleared: boolean }> {
    await assertCanRemoveDatasets(ctx, datasetId);
    await assertInEdition(ctx);
    const dataset = await runInTenantContext(ctx, async (db) => {
        const found = await readDataset(db, ctx, datasetId);
        if (found.status === 'DELETED') return found;
        // The audit cannot be completed while this decides.
        const audit = await AuditRepository.lockStatus(db, ctx, found.auditId);
        if (!audit) throw notFound('Client data not found');
        await assertCanRemoveThisDataset(ctx, found, audit.status);
        const uses = await readDatasetUses(db, ctx, datasetId);
        if (uses.length > 0) {
            throw new ConflictError('This client data is used in the audit’s work, so it cannot be deleted.', { reason: 'DATASET_IN_USE', uses });
        }
        if (!(await AuditDatasetRepository.markDeleted(db, ctx, datasetId, found.status))) {
            throw new ConflictError('This client data has just changed. Reload the page.', { reason: 'DATASET_CHANGED' });
        }
        await logEvent(db, ctx, {
            action: 'AUDIT_DATASET_DELETED',
            entityType: 'AuditDataset',
            entityId: datasetId,
            detailsJson: {
                category: 'custom',
                event: 'dataset_deleted',
                auditId: found.auditId,
                datasetKind: found.datasetKind,
                statusBefore: found.status,
                rowsStored: found.rowsStored,
                contentHash: found.contentHash,
            },
        });
        return found;
    });
    return { deleted: true, linesCleared: await clearNow(ctx, dataset) };
}

/**
 * Remove the lines of a completed audit's dataset and keep everything else of it:
 * its totals, its hash and its summaries. They cannot be read from the commit on,
 * and stop counting towards the workspace when they are gone.
 */
export async function removeAuditDatasetLines(ctx: RequestContext, datasetId: string): Promise<{ removed: true; linesCleared: boolean }> {
    await assertCanRemoveDatasets(ctx, datasetId);
    await assertInEdition(ctx);
    const dataset = await runInTenantContext(ctx, async (db) => {
        const found = await readDataset(db, ctx, datasetId);
        // The audit cannot be reopened while this decides.
        const audit = await AuditRepository.lockStatus(db, ctx, found.auditId);
        if (!audit) throw notFound('Client data not found');
        await assertCanRemoveLines(ctx, found, audit.status);
        if (!(await AuditDatasetRepository.markLinesRemoved(db, ctx, datasetId))) {
            throw new ConflictError('This client data has just changed. Reload the page.', { reason: 'DATASET_CHANGED' });
        }
        await logEvent(db, ctx, {
            action: 'AUDIT_DATASET_LINES_REMOVED',
            entityType: 'AuditDataset',
            entityId: datasetId,
            detailsJson: {
                category: 'custom',
                event: 'dataset_lines_removed',
                auditId: found.auditId,
                datasetKind: found.datasetKind,
                rowsStored: found.rowsStored,
                contentHash: found.contentHash,
                summaryStatus: found.summaryStatus,
            },
        });
        return found;
    });
    return { removed: true, linesCleared: await clearNow(ctx, dataset) };
}

/** The deletion is committed, so a failure here is logged and told, never thrown. */
async function clearNow(ctx: RequestContext, dataset: { id: string; datasetKind: DatasetKind; rowsClearedAt: Date | null }): Promise<boolean> {
    try {
        const cleared = await clearDatasetLines(ctx.tenantId, { id: dataset.id, kind: dataset.datasetKind }, { forMs: CLEAR_WHILE_WAITING_MS });
        return cleared || dataset.rowsClearedAt !== null;
    } catch (err) {
        logger.warn('audit dataset: its lines were not all cleared', { component: 'audit-datasets', tenantId: ctx.tenantId, datasetId: dataset.id, code: failureCode(err) });
        return false;
    }
}
