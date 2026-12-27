/**
 * ADDING UP AN IMPORTED DATASET ONCE (Infleqt Audit 6d), so the later work reads
 * thousands of rows and not three million.
 *
 * It takes the same turn as an import, because it is as heavy. Everything is one
 * transaction: the summaries are there whole, compared with what the dataset
 * itself comes to, or none of them is. A run that fails leaves the dataset
 * COMPLETE; the sweep asks again, three runs in all. No error's own words leave
 * this file: a database quotes the row it refused.
 */
import { randomUUID } from 'node:crypto';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { failureCode } from '@/lib/errors/failure-code';
import { internal } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { prisma } from '@/lib/prisma';
import { fromMillionths, isDatasetKind, toMillionths } from '@/lib/audit-datasets/kinds';
import { DATASET_ITEM_MONTHS_MAX, DATASET_LEASE_RENEW_MS, DATASET_SUMMARY_TIMEOUT_MS } from '@/lib/audit-datasets/limits';
import { recordDatasetWorkFailed } from '@/lib/observability/integration-metrics';
import { isSummedByMonth, type SummaryFailureCode } from '@/lib/audit-datasets/summaries';
import { buildSystemContext } from '../context-system';
import { scheduledJobId } from '../jobs/fan-out';
import { enqueue } from '../jobs/queue';
import { AuditDatasetRepository } from '../repositories/AuditDatasetRepository';
import { AuditDatasetSummaryRepository, type SummaryTable } from '../repositories/AuditDatasetSummaryRepository';
import type { RequestContext } from '../types';
import { nextTurnAt } from './audit-dataset-turn';

const JOB = 'audit-dataset-summarise';

interface Asked {
    tenantId: string;
    datasetId: string;
}

/** Queue a summary, one job at a time per dataset. A queue that is away loses nothing: the sweep asks again. */
export async function askToSummarise({ tenantId, datasetId }: Asked): Promise<boolean> {
    try {
        await enqueue(JOB, { tenantId, datasetId }, { jobId: scheduledJobId(JOB, datasetId, 0) });
        return true;
    } catch (err) {
        logger.warn('audit dataset: its summary could not be queued', { component: 'audit-datasets', tenantId, datasetId, code: failureCode(err) });
        return false;
    }
}

export type SummaryOutcome =
    | { status: 'READY' }
    /** Too many different items in different months: that table is left out, the others are there. */
    | { status: 'PARTIAL' }
    | { status: 'FAILED'; code: SummaryFailureCode }
    /** An import or another summary is at work: ask again then. */
    | { status: 'WAITING'; waitMs: number }
    /** It has its summaries, or was deleted, before this run came. */
    | { status: 'NOT_WAITING' }
    /** It was deleted while it was added up. Nothing stays. */
    | { status: 'STOPPED' };

/** The dataset is not this run's any more. Internal: it takes the transaction back. */
class Stopped extends Error {}
class DoesNotAddUp extends Error {}

export async function summariseDataset(asked: Asked): Promise<SummaryOutcome> {
    try {
        const outcome = await runInTurn(asked);
        if (outcome.status === 'FAILED') recordDatasetWorkFailed({ work: 'summary', code: outcome.code });
        return outcome;
    } catch (err) {
        throw internal(`A dataset summary stopped (${failureCode(err)}).`);
    }
}

async function runInTurn({ tenantId, datasetId }: Asked): Promise<SummaryOutcome> {
    const holder = randomUUID();
    const turn = await takeTurn(tenantId, datasetId, holder);
    if (turn !== 'TAKEN') return turn;
    const ctx = buildSystemContext({ tenantId, job: JOB, discriminator: datasetId });
    // The transaction says nothing until it ends, so the turn is renewed beside it.
    const renewing = setInterval(
        () => void runInTenantContext(ctx, (db) => AuditDatasetSummaryRepository.renewLease(db, ctx, datasetId, holder)).catch(() => undefined),
        DATASET_LEASE_RENEW_MS,
    );
    try {
        return await addUp(ctx, datasetId, holder);
    } catch (err) {
        const code: SummaryFailureCode = err instanceof DoesNotAddUp ? 'DOES_NOT_ADD_UP' : 'UNEXPECTED';
        if (!(err instanceof Stopped)) logger.warn('audit dataset: it could not be summarised', { component: 'audit-datasets', tenantId, datasetId, code, cause: failureCode(err) });
        const failed = await runInTenantContext(ctx, (db) => AuditDatasetSummaryRepository.fail(db, ctx, datasetId, holder, code));
        return failed ? { status: 'FAILED', code } : { status: 'STOPPED' };
    } finally {
        clearInterval(renewing);
        await runInTenantContext(ctx, (db) => AuditDatasetRepository.releaseLease(db, ctx, datasetId, holder));
    }
}

/** The turn is the imports' own: one of either at a time in the whole deployment. Waiting for it counts as nothing. */
async function takeTurn(tenantId: string, datasetId: string, holder: string): Promise<'TAKEN' | SummaryOutcome> {
    return prisma.$transaction(async (owner) => {
        await AuditDatasetRepository.lockTurns(owner);
        // One transaction, which cannot stop half-way: it begins only when it can also end before the quiet hours.
        const until = await nextTurnAt(owner, DATASET_SUMMARY_TIMEOUT_MS);
        if (until) {
            await AuditDatasetSummaryRepository.waitUntil(owner, { tenantId }, datasetId, until);
            return { status: 'WAITING', waitMs: until.getTime() - Date.now() };
        }
        if (await AuditDatasetSummaryRepository.takeLease(owner, { tenantId }, datasetId, holder)) return 'TAKEN';
        return (await AuditDatasetSummaryRepository.endCutOff(owner, { tenantId }, datasetId)) ? { status: 'FAILED', code: 'STOPPED_REPEATEDLY' } : { status: 'NOT_WAITING' };
    });
}

function addUp(ctx: RequestContext, datasetId: string, holder: string): Promise<SummaryOutcome> {
    return runInTenantContext(
        ctx,
        async (db): Promise<SummaryOutcome> => {
            const dataset = await AuditDatasetSummaryRepository.getTotals(db, ctx, datasetId);
            if (!dataset) throw new Stopped();
            const kind = dataset.datasetKind;
            if (!isDatasetKind(kind)) throw internal('A dataset is of a kind nobody knows.');
            await AuditDatasetSummaryRepository.prepare(db);

            const one = { id: datasetId, kind };
            const written: SummaryTable[] = ['AuditDatasetItem'];
            let byMonth = false;
            if (isSummedByMonth(kind)) {
                byMonth = await AuditDatasetSummaryRepository.addItemMonths(db, ctx, one, DATASET_ITEM_MONTHS_MAX);
                if (byMonth) written.push('AuditDatasetItemMonth');
                await AuditDatasetSummaryRepository.addGroupMonths(db, ctx, one);
                written.push('AuditDatasetGroupMonth');
            }
            await AuditDatasetSummaryRepository.addItems(db, ctx, one, byMonth ? 'months' : 'lines');

            for (const table of written) if (!(await isWhole(db, ctx, dataset, table))) throw new DoesNotAddUp();
            const partial = isSummedByMonth(kind) && !byMonth;
            if (!(await AuditDatasetSummaryRepository.settle(db, ctx, datasetId, holder, partial ? 'PARTIAL' : 'READY', partial ? 'TOO_MANY_ITEM_MONTHS' : null))) throw new Stopped();
            return { status: partial ? 'PARTIAL' : 'READY' };
        },
        { timeout: DATASET_SUMMARY_TIMEOUT_MS },
    );
}

const canonical = (amount: { toFixed(): string } | null) => amount && fromMillionths(toMillionths(amount.toFixed()));

/** Every line is in it once, and it comes to what the dataset was sealed with. */
async function isWhole(db: PrismaTx, ctx: RequestContext, dataset: NonNullable<Awaited<ReturnType<typeof AuditDatasetSummaryRepository.getTotals>>>, table: SummaryTable): Promise<boolean> {
    // guardrail-allow: n+1 — three tables at most, each read once whole.
    const summed = await AuditDatasetSummaryRepository.sumUp(db, ctx, dataset.id, table);
    return (
        summed.rows === dataset.rowsTotal &&
        summed.value === canonical(dataset.valueTotal) &&
        summed.costValue === canonical(dataset.costValueTotal) &&
        (table === 'AuditDatasetGroupMonth' || summed.quantity === canonical(dataset.quantityTotal))
    );
}
