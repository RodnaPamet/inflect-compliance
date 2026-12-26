/**
 * A PERSON'S BELL FOR ONE EVIDENCE REQUEST (Infleqt Audit 4Uk, #6454; owner
 * decisions 143-147 in docs/infleqt-audit-roadmap.md). The only writer of
 * `AuditEvidenceRequestBell`.
 *
 *   - Three states: DEFAULT (no row: today's rules decide), ON (every step and
 *     every comment of the request, whatever the general status switch says)
 *     and OFF (nothing from the request). How the bells read it is
 *     `notifications/evidence-request-bells.ts`.
 *   - Firm people who may read the request, each their own: an API key, a
 *     Client and an External auditor have no bell. A Client asked to answer
 *     is always told.
 *   - Any status, any audit: muting a closed request's bell is harmless, and
 *     a draft rings nobody anyway. Never copied forward.
 *   - Audit edition only (168): refused `NOT_IN_EDITION` elsewhere, where a
 *     choice already stored is ignored by every bell.
 */
import { runInTenantContext } from '@/lib/db-context';
import { forbidden } from '@/lib/errors/types';
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { isConfinedRole } from '@/lib/roles';
import { assertCanReadEvidenceRequests } from '../policies/audit-evidence-request.policies';
import { logEvent } from '../events/audit';
import type { RequestContext } from '../types';
import { readVisibleEvidenceRequestPeople } from './audit-evidence-requests';

export const REQUEST_BELL_STATES = ['DEFAULT', 'ON', 'OFF'] as const;
export type RequestBellState = (typeof REQUEST_BELL_STATES)[number];

export interface RequestBellView {
    state: RequestBellState;
    /** Whether the caller asks or is asked this request, so hears it by default. */
    onRequest: boolean;
}

function assertMayHoldABell(ctx: RequestContext): void {
    assertCanReadEvidenceRequests(ctx);
    if (ctx.apiKeyId) {
        throw forbidden('An API key has no bell to switch.', { reason: 'REQUEST_BELL_PERSON_ONLY' });
    }
    if (isConfinedRole(ctx.role)) {
        throw forbidden('Only the audit firm’s people switch a request’s bell.', { reason: 'REQUEST_BELL_FIRM_ONLY' });
    }
}

/** Audit edition only (owner decision 168): asked after the caller's own permission, before any request is read. */
async function assertInEdition(ctx: RequestContext): Promise<void> {
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

function stateOf(row: { bellOn: boolean } | null): RequestBellState {
    if (!row) return 'DEFAULT';
    return row.bellOn ? 'ON' : 'OFF';
}

/** The caller's own bell for a request they may see. */
export async function getEvidenceRequestBell(ctx: RequestContext, requestId: string): Promise<RequestBellView> {
    assertMayHoldABell(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        const request = await readVisibleEvidenceRequestPeople(db, ctx, requestId);
        const row = await db.auditEvidenceRequestBell.findUnique({
            where: { tenantId_requestId_userId: { tenantId: ctx.tenantId, requestId: request.id, userId: ctx.userId } },
            select: { bellOn: true },
        });
        return {
            state: stateOf(row),
            onRequest: request.requesterIds.includes(ctx.userId) || request.requesteeIds.includes(ctx.userId),
        };
    });
}

/** Set the caller's own bell for a request: ON, OFF, or back to DEFAULT. */
export async function setEvidenceRequestBell(
    ctx: RequestContext,
    requestId: string,
    state: RequestBellState,
): Promise<RequestBellView> {
    assertMayHoldABell(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        const request = await readVisibleEvidenceRequestPeople(db, ctx, requestId);
        const key = { tenantId: ctx.tenantId, requestId: request.id, userId: ctx.userId };
        const before = await db.auditEvidenceRequestBell.findUnique({
            where: { tenantId_requestId_userId: key },
            select: { bellOn: true },
        });
        const onRequest = request.requesterIds.includes(ctx.userId) || request.requesteeIds.includes(ctx.userId);
        if (stateOf(before) === state) return { state, onRequest };

        if (state === 'DEFAULT') {
            await db.auditEvidenceRequestBell.deleteMany({ where: key });
        } else {
            await db.auditEvidenceRequestBell.upsert({
                where: { tenantId_requestId_userId: key },
                create: { ...key, bellOn: state === 'ON' },
                update: { bellOn: state === 'ON' },
            });
        }
        await logEvent(db, ctx, {
            action: 'EVIDENCE_REQUEST_BELL_CHANGED',
            entityType: 'AuditEvidenceRequest',
            entityId: request.id,
            details: `Bell for evidence request ${request.number} set to ${state.toLowerCase()}`,
            detailsJson: {
                category: 'custom',
                event: 'evidence_request_bell_changed',
                number: request.number,
                before: { bell: stateOf(before) },
                after: { bell: state },
            },
        });
        return { state, onRequest };
    });
}
