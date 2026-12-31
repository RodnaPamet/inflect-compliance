/**
 * Who may read and add to the inventory work of an audit (Infleqt Audit 7a). It
 * is client data and answers to the same rule as an import: `audits.view`, and a
 * PERSON, never an API key, an agent or a job. What is recorded is fieldwork.
 *
 * A Client and an External auditor never reach it: their role is refused
 * everywhere outside their own namespace. Who is refused for want of the
 * fieldwork key is recorded by the route, which asks for it first.
 */
import { mayDoAuditFieldwork } from '@/lib/audit-fieldwork';
import { forbidden } from '@/lib/errors/types';
import type { RequestContext } from '../types';
import { assertCanReadDatasets } from './audit-dataset.policies';

export function assertCanReadInventory(ctx: RequestContext): void {
    assertCanReadDatasets(ctx);
}

/** Whether this person's own standing lets them record inventory work, for a page to offer. The audit must also be planned or in progress. */
export function mayRecordInventory(ctx: RequestContext): boolean {
    return ctx.appPermissions?.audits?.view === true && mayDoAuditFieldwork(ctx);
}

export function assertCanRecordInventory(ctx: RequestContext): void {
    assertCanReadInventory(ctx);
    if (!mayRecordInventory(ctx)) {
        throw forbidden('Only someone doing fieldwork on audits can record inventory work.', { reason: 'NOT_FIELDWORK' });
    }
}

/** Whether this person's own standing lets them review a conclusion. It must also be somebody else's. */
export function mayReviewInventory(ctx: RequestContext): boolean {
    return ctx.appPermissions?.audits?.view === true && ctx.appPermissions.audits.manage === true;
}

export function assertCanReviewInventory(ctx: RequestContext): void {
    assertCanReadInventory(ctx);
    if (!mayReviewInventory(ctx)) {
        throw forbidden('Only a partner or a manager can review a conclusion.', { reason: 'NOT_REVIEWER' });
    }
}
