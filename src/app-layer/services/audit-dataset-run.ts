/**
 * ONE RUN OF AN IMPORT (Infleqt Audit 6b): take the turn, ask again who started
 * it and whether the file is still the one, then hand its lines to the loader.
 *
 * It can be stopped and run again at any point: the loader goes on from what is
 * stored. A run that ends in an error is counted like one that was killed, and
 * the tenth in a row without a new batch ends the import, so a fault that does
 * not pass is said on the page instead of being tried for ever.
 */
import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { failureCode } from '@/lib/errors/failure-code';
import { AppError, internal } from '@/lib/errors/types';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { headerKeyText } from '@/lib/audit-datasets/header-suggestions';
import { isDatasetKind, type DatasetKind } from '@/lib/audit-datasets/kinds';
import { DATASET_RESTARTS_MAX } from '@/lib/audit-datasets/limits';
import type { DatasetDeclaration } from '@/lib/audit-datasets/reading';
import type { DatasetFailedCode } from '@/lib/audit-datasets/refusals';
import { buildSystemContext, resolveMemberContextWithReason } from '../context-system';
import { mayImportDatasets } from '../policies/audit-dataset.policies';
import { AuditDatasetRepository, type ImportedDataset } from '../repositories/AuditDatasetRepository';
import { StoredMappingSchema, StoredReadingSchema, type SavedReading } from '../schemas/audit-dataset.schemas';
import type { RequestContext } from '../types';
import { DatasetFileSource, importableFile, readClientItem, type StoredClientFile } from './audit-dataset-file';
import { failDataset, loadDataset, type LoadOutcome } from './audit-dataset-loader';
import { askToSummarise } from './audit-dataset-summary';
import { takeDatasetTurn, type DatasetTurn } from './audit-dataset-turn';

const JOB = 'audit-dataset-import';

export type DatasetRunOutcome =
    | Exclude<LoadOutcome, { status: 'PAUSED' }>
    /** Another import is at work, it is one of the quiet hours, or this worker is being replaced: ask again then. */
    | { status: 'WAITING'; waitMs: number }
    /** It ended, or was cancelled, before this run came. */
    | { status: 'NOT_WAITING' };

interface Asked {
    tenantId: string;
    datasetId: string;
}

export async function runDatasetImport(asked: Asked): Promise<DatasetRunOutcome> {
    try {
        const outcome = await runInTurn(asked);
        if (outcome.status === 'COMPLETE') await askToSummarise(asked);
        return outcome;
    } catch (err) {
        // A code and nothing else: a database's own words quote the client's line.
        throw err instanceof AppError ? err : internal(`A dataset import stopped (${failureCode(err)}).`);
    }
}

async function runInTurn({ tenantId, datasetId }: Asked): Promise<DatasetRunOutcome> {
    const turn = await takeDatasetTurn({ id: datasetId, tenantId });
    if (!turn) return { status: 'NOT_WAITING' };
    if ('waitMs' in turn) return { status: 'WAITING', waitMs: turn.waitMs };
    const system = buildSystemContext({ tenantId, job: JOB, discriminator: datasetId });
    let goesOnAt: Date | null = null;
    try {
        const outcome = await importOnce(system, datasetId, turn);
        if (outcome.status !== 'PAUSED') return outcome;
        goesOnAt = outcome.until;
        return { status: 'WAITING', waitMs: Math.max(0, goesOnAt.getTime() - Date.now()) };
    } catch (err) {
        const stopped = await runInTenantContext(system, (db) => AuditDatasetRepository.countStop(db, system, datasetId, turn.holder));
        if (stopped && stopped.restarts >= DATASET_RESTARTS_MAX) return await end(system, datasetId, turn, 'UNEXPECTED');
        throw err;
    } finally {
        await runInTenantContext(system, (db) => AuditDatasetRepository.releaseLease(db, system, datasetId, turn.holder, goesOnAt));
    }
}

async function importOnce(system: RequestContext, datasetId: string, turn: DatasetTurn): Promise<LoadOutcome> {
    const { tenantId } = system;
    if (turn.restarts >= DATASET_RESTARTS_MAX) return end(system, datasetId, turn, 'STOPPED_REPEATEDLY');
    const dataset = await readOwn(system, datasetId);

    // Everything the start asked, asked again: a queue may hold an import for hours.
    const ctx = await importerOf(tenantId, dataset);
    if (!ctx) return end(system, datasetId, turn, 'IMPORTER_NOT_AUTHORISED');
    const found = importableFile(ctx, await runInTenantContext(ctx, (db) => readClientItem(db, ctx, dataset.sourceItemId)));
    if ('code' in found) return end(ctx, datasetId, turn, found.code);
    const { file } = found;
    if (file.sha256 !== dataset.sourceFileSha256 || file.sizeBytes !== dataset.sourceFileBytes) return end(ctx, datasetId, turn, 'SOURCE_CHANGED');

    const source = sourceOf(ctx, dataset, file);
    try {
        return await loadDataset(ctx, datasetId, turn.holder, source);
    } finally {
        await source.close();
    }
}

/** The person who started it, if they may still import here. */
async function importerOf(tenantId: string, dataset: Pick<ImportedDataset, 'id' | 'createdByUserId'>): Promise<RequestContext | null> {
    const person = await resolveMemberContextWithReason({ tenantId, userId: dataset.createdByUserId, job: JOB, discriminator: dataset.id });
    return person.ok && mayImportDatasets(person.ctx) && (await readTenantEdition({ tenantId })) === 'AUDIT' ? person.ctx : null;
}

/** The same questions at the end: loading may take minutes. The request's row is held, so it cannot be reopened in between. */
async function noLongerAllowed(db: PrismaTx, ctx: RequestContext, dataset: OwnDataset): Promise<DatasetFailedCode | null> {
    await db.$queryRaw`SELECT 1 FROM "AuditEvidenceRequest" WHERE "tenantId" = ${ctx.tenantId} AND "id" = ${dataset.requestId} FOR SHARE`;
    const found = importableFile(ctx, await readClientItem(db, ctx, dataset.sourceItemId));
    if ('code' in found) return found.code;
    return (await importerOf(ctx.tenantId, dataset)) ? null : 'IMPORTER_NOT_AUTHORISED';
}

type OwnDataset = ImportedDataset & { datasetKind: DatasetKind };

async function readOwn(ctx: RequestContext, datasetId: string): Promise<OwnDataset> {
    const dataset = await runInTenantContext(ctx, (db) => AuditDatasetRepository.getForImport(db, ctx, datasetId));
    if (!dataset || !isDatasetKind(dataset.datasetKind)) throw internal('An import could not read its own dataset.');
    return { ...dataset, datasetKind: dataset.datasetKind };
}

async function end(ctx: RequestContext, datasetId: string, turn: DatasetTurn, code: DatasetFailedCode): Promise<Exclude<LoadOutcome, { status: 'PAUSED' }>> {
    const ended = await failDataset(ctx, await readOwn(ctx, datasetId), turn.holder, code);
    return ended ? { status: 'FAILED', code } : { status: 'STOPPED' };
}

const isoDay = (day: Date) => day.toISOString().slice(0, 10);

/** What was stated at the start, as the file is read by it. */
export function declarationOf(dataset: OwnDataset): DatasetDeclaration {
    return {
        kind: dataset.datasetKind,
        mapping: StoredMappingSchema.parse(dataset.mappingJson),
        reading: StoredReadingSchema.parse(dataset.readingJson),
        currency: dataset.currency,
        vatBasis: dataset.vatBasis as DatasetDeclaration['vatBasis'],
        period: { start: dataset.periodStart && isoDay(dataset.periodStart), end: isoDay(dataset.periodEnd) },
    };
}

export const headerKeyOf = (headers: readonly string[]) => createHash('sha256').update(headerKeyText(headers)).digest('hex');

function sourceOf(ctx: RequestContext, dataset: OwnDataset, file: StoredClientFile): DatasetFileSource {
    const declaration = declarationOf(dataset);
    const { decimalStyles, dayFormat, flow, returnAmounts } = declaration.reading;
    const source: DatasetFileSource = new DatasetFileSource(file, declaration, dataset.sheetName, {
        noLongerAllowed: (db) => noLongerAllowed(db, ctx, dataset),
        // Only a mapping that worked is remembered, and only what the next file with these headers shares.
        onSealed: (db) =>
            AuditDatasetRepository.saveMapping(db, ctx, {
                datasetKind: declaration.kind,
                headerKey: headerKeyOf(source.headers),
                headers: source.headers,
                readingJson: { decimalStyles, dayFormat, flow, returnAmounts } satisfies SavedReading,
                mappingJson: declaration.mapping as Prisma.InputJsonObject,
                currency: declaration.currency,
                vatBasis: declaration.vatBasis,
                savedByUserId: dataset.createdByUserId,
            }),
    });
    return source;
}
