/**
 * Who may read and remove the client data imported for an audit (Infleqt Audit
 * 6a). A Client and an External auditor never reach it: their role is refused
 * everywhere outside their own namespace.
 *
 * A PERSON ONLY, also to read: a key with `audits:read` holds `audits.view`, and
 * would otherwise read a client's lines.
 *
 * A refusal to REMOVE or to cancel is recorded where the person's role is what refuses it: off
 * the fieldwork floor, or a complete dataset and not a manager. The rest write
 * nothing here: no view of audits, not a person, or a state that forbids it.
 */
import { appendAuditEntry } from '@/lib/audit';
import { mayDoAuditFieldwork } from '@/lib/audit-fieldwork';
import { ConflictError, forbidden } from '@/lib/errors/types';
import { isRunningDataset } from '@/lib/audit-datasets/statuses';
import { isTriedAgain } from '@/lib/audit-datasets/summaries';
import type { RequestContext } from '../types';
import { NOT_A_PERSON } from './person-only.policies';

async function recordDenial(ctx: RequestContext, datasetId: string, reason: string): Promise<void> {
    await appendAuditEntry({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        actorType: ctx.actorType ?? 'USER',
        entity: 'AuditDataset',
        entityId: datasetId,
        action: 'AUTHZ_DENIED',
        requestId: ctx.requestId,
        detailsJson: { category: 'access', event: 'authz_denied', reason },
        metadataJson: { role: ctx.role, reason },
    }).catch(() => undefined);
}

export function assertCanReadDatasets(ctx: RequestContext): void {
    if (ctx.appPermissions?.audits?.view !== true) {
        throw forbidden('You do not have permission to view audits.', { reason: 'NO_AUDIT_VIEW' });
    }
    if (ctx.apiKeyId || ctx.agentId || (ctx.actorType !== undefined && ctx.actorType !== 'USER')) {
        throw forbidden('Client data is imported, read and removed by the signed-in person, not by an API key, an agent or a job.', { reason: NOT_A_PERSON });
    }
}

/** Whether a person's own standing lets them import: fieldwork, and what downloading the client's file asks for. */
export function mayImportDatasets(ctx: RequestContext): boolean {
    return ctx.appPermissions?.audits?.view === true && mayDoAuditFieldwork(ctx) && ctx.appPermissions.evidence?.download === true;
}

/** To choose a client's file, see what is in it, import it and read what was refused of it. Fieldwork is also the routes' own key, which records who is refused. */
export function assertCanImportDatasets(ctx: RequestContext): void {
    assertCanReadDatasets(ctx);
    if (!mayImportDatasets(ctx)) {
        throw forbidden('Only someone doing fieldwork on audits who may download evidence can import client data.', { reason: 'NOT_FIELDWORK' });
    }
}

/** Whether this person may delete this dataset, or remove this attempt, now: what the assertions below decide, for a page to offer. */
export function mayRemoveDataset(ctx: RequestContext, dataset: { status: string }, auditStatus: string): boolean {
    return (
        mayDoAuditFieldwork(ctx) &&
        dataset.status !== 'DELETED' &&
        !isRunningDataset(dataset.status) &&
        auditStatus !== 'COMPLETED' &&
        (dataset.status !== 'COMPLETE' || ctx.appPermissions?.audits?.manage === true)
    );
}

/** Whether this person may remove the lines of this dataset now and keep its summaries: what `assertCanRemoveLines` decides, for a page to offer. */
export function mayRemoveLines(ctx: RequestContext, dataset: { status: string; summaryStatus: string | null; linesRemovedAt: Date | null }, auditStatus: string): boolean {
    return mayDoAuditFieldwork(ctx) && ctx.appPermissions?.audits?.manage === true && whyLinesStay(dataset, auditStatus) === null;
}

function whyLinesStay(dataset: { status: string; summaryStatus: string | null; linesRemovedAt: Date | null }, auditStatus: string): ConflictError | null {
    if (dataset.status !== 'COMPLETE') return new ConflictError('This client data was not imported completely, so it has no rows to remove.', { reason: 'DATASET_NOT_COMPLETE' });
    if (dataset.linesRemovedAt !== null) return new ConflictError('The rows of this client data were already removed.', { reason: 'DATASET_LINES_REMOVED' });
    if (auditStatus !== 'COMPLETED') return new ConflictError('Rows can be removed only once the audit is completed. Until then, delete the client data.', { reason: 'AUDIT_NOT_COMPLETED' });
    if (dataset.summaryStatus !== 'READY' && dataset.summaryStatus !== 'PARTIAL') {
        return new ConflictError('The summaries of this client data are not ready, so nothing would be left of its rows.', { reason: 'DATASET_NOT_SUMMARISED' });
    }
    return null;
}

/**
 * The lines of a COMPLETED audit's data are a partner's or a manager's to remove,
 * by hand, so that next year's fit in the workspace (owner decision 197). The
 * summaries stay, so there have to be some.
 */
export async function assertCanRemoveLines(ctx: RequestContext, dataset: { id: string; status: string; summaryStatus: string | null; linesRemovedAt: Date | null }, auditStatus: string): Promise<void> {
    await assertIsDatasetManager(ctx, dataset.id);
    const refused = whyLinesStay(dataset, auditStatus);
    if (refused) throw refused;
}

type Summarised = { status: string; summaryStatus: string | null; summaryTries: number; summaryCutOffs: number };
const isLeftFailed = (dataset: Summarised) => dataset.status === 'COMPLETE' && dataset.summaryStatus === 'FAILED' && !isTriedAgain(dataset);

/** Whether this person may have a dataset's summaries made again now: what `assertCanSummariseAgain` decides, for a page to offer. */
export function maySummariseAgain(ctx: RequestContext, dataset: Summarised): boolean {
    return mayDoAuditFieldwork(ctx) && ctx.appPermissions?.audits?.manage === true && isLeftFailed(dataset);
}

/**
 * A partner or a manager, as for the other acts on imported data, and also of a
 * completed audit: it changes nothing the client gave, and without summaries the
 * rows of a completed audit can neither be removed nor deleted.
 */
export async function assertCanSummariseAgain(ctx: RequestContext, dataset: Summarised & { id: string }): Promise<void> {
    if (!mayDoAuditFieldwork(ctx) || ctx.appPermissions?.audits?.manage !== true) {
        await recordDenial(ctx, dataset.id, 'NOT_AUDIT_MANAGER');
        throw forbidden('Only a partner or a manager can have the summaries of client data made again.', { reason: 'NOT_AUDIT_MANAGER' });
    }
    if (!isLeftFailed(dataset)) {
        throw new ConflictError('The summaries of this client data are ready, or are still being made.', { reason: 'SUMMARY_NOT_FAILED' });
    }
}

/** Stopping an import is fieldwork, whoever started it: it takes nothing away that was there before. */
export async function assertCanCancelDatasets(ctx: RequestContext, datasetId: string): Promise<void> {
    assertCanReadDatasets(ctx);
    if (!mayDoAuditFieldwork(ctx)) {
        await recordDenial(ctx, datasetId, 'NOT_FIELDWORK');
        throw forbidden('Only someone doing fieldwork on audits can cancel an import of client data.', { reason: 'NOT_FIELDWORK' });
    }
}

/** Whether this person may stop this import now, for a page to offer. */
export function mayCancelDataset(ctx: RequestContext, dataset: { status: string }): boolean {
    return mayDoAuditFieldwork(ctx) && isRunningDataset(dataset.status);
}

/** Removing an attempt is fieldwork. */
export async function assertCanRemoveDatasets(ctx: RequestContext, datasetId: string): Promise<void> {
    assertCanReadDatasets(ctx);
    if (!mayDoAuditFieldwork(ctx)) {
        await recordDenial(ctx, datasetId, 'NOT_FIELDWORK');
        throw forbidden('Only someone doing fieldwork on audits can remove client data.', { reason: 'NOT_FIELDWORK' });
    }
}

async function assertIsDatasetManager(ctx: RequestContext, datasetId: string): Promise<void> {
    if (ctx.appPermissions?.audits?.manage === true) return;
    await recordDenial(ctx, datasetId, 'NOT_AUDIT_MANAGER');
    throw forbidden('Only a partner or a manager can delete imported client data.', { reason: 'NOT_AUDIT_MANAGER' });
}

/**
 * A complete dataset is a partner's or a manager's to delete, and only while its
 * audit is not completed. A CANCELLED audit admits it on purpose: it accepts no
 * change to itself, ever, and nothing deletes an audit, so its lines would
 * otherwise count towards the workspace for as long as it exists.
 */
export async function assertCanRemoveThisDataset(ctx: RequestContext, dataset: { id: string; status: string }, auditStatus: string): Promise<void> {
    if (dataset.status === 'COMPLETE') await assertIsDatasetManager(ctx, dataset.id);
    if (auditStatus === 'COMPLETED') {
        throw new ConflictError('This audit is completed, so its client data cannot be deleted. Reopen the audit first.', { reason: 'AUDIT_COMPLETED_READ_ONLY' });
    }
    if (isRunningDataset(dataset.status)) {
        throw new ConflictError('This import is still running. Cancel it first.', { reason: 'DATASET_IS_RUNNING' });
    }
}
