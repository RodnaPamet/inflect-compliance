/**
 * DSAR register — manual-fulfilment queue over `DataSubjectRequest`.
 *
 * This records and tracks GDPR Art. 15 (export) and Art. 17 (erasure)
 * requests. It does **not** fulfil them. `jobs/dsar-export.ts` throws
 * unconditionally and is unregistered (docs/dsar.md Stage 2). Moving an
 * EXPORT request to COMPLETED here asserts that a human did the work
 * out-of-band — nothing in this module exports or erases anything, and
 * `exportUrl` is never written.
 *
 * ─── THE REGISTER HAS TWO WRITERS (#5940) ──────────────────────────────
 *
 * This module, for an admin inside a tenant; and
 * `jobs/dsar-erasure-request.ts::fulfilErasureRequestWithin`, for the system,
 * inside `eraseUser`'s transaction. An ERASURE request is fulfilled by the
 * operator command (`scripts/dsar-erase.ts`), which takes the request id: an
 * admin starts it here (VERIFIED → IN_PROGRESS) while the subject is still a
 * member, stays its `handledById`, and the erasure completes it, clears its
 * `fulfilmentNotes` and `exportUrl`, and the FK's SET NULL unlinks it. From
 * then on no tenant can see the row: `scopedToTenantMembers()` and the RLS
 * policy both read the subject's membership, and there is no subject. It is
 * evidence in the database only (owner decision 2026-11-25).
 * `tests/guards/dsar-register-writers.test.ts` holds the table to these two.
 *
 * ─── WHOSE REQUESTS A WORKSPACE SEES (read before editing) ─────────────
 *
 * `DataSubjectRequest` has no `tenantId`, deliberately: a DSAR is about the
 * person and spans every workspace they belong to. So the ordinary tenant
 * filter does not exist here, and the model is in no tenant-scoped list a
 * guardrail walks. `scopedToTenantMembers()` below is the filter: never query
 * this model without it. The table's `tenant_isolation` policy (forced, for
 * `app_user`) states the same rule in SQL, so the two change together.
 *
 * A workspace sees a request when its subject is an ACTIVE member AND either
 * joined this workspace themselves (`TenantMembership.acceptedAt`) or the
 * request was recorded here (`recordedInTenantId`). A person can hold a
 * membership they never agreed to, and the requests they made at another
 * customer are not this workspace's to read. `src/lib/auth/membership-
 * agreement.ts` states the rule for the other acts that reach a person
 * beyond the workspace.
 *
 * `tests/integration/dsar-register-isolation.test.ts` (this filter) and
 * `dsar-rls.test.ts` (the policy) hold it with two real workspaces.
 *
 * @module app-layer/usecases/dsar-register
 */
import type { Prisma, DataSubjectRequestStatus, DataSubjectRequestType } from '@prisma/client';
import type { RequestContext } from '../types';
import { runInTenantContext } from '@/lib/db-context';
import { notFound, badRequest, forbidden } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { logEvent } from '../events/audit';
import { DSAR_AUDIT_ACTIONS, DSAR_REGISTER_CAP, DSAR_REJECTION_REASONS } from '@/lib/dsar';
import {
    checkDsarTransition,
    formatDsarTransitionError,
    requiresReason,
    type DsarStatus,
} from '../domain/dsar-status';

/**
 * The isolation predicate. Restricts a DSAR query to subjects who are ACTIVE
 * members of the acting tenant, and, for one who has not joined it themselves,
 * to the requests recorded there.
 *
 * ACTIVE only — an INVITED user has not accepted, and a DEACTIVATED or
 * REMOVED one has left. Neither should surface a rights request to this
 * tenant's staff. This is deliberately stricter than
 * `resolveTenantContext`, which tolerates INVITED for request-gating.
 */
function scopedToTenantMembers(tenantId: string): Prisma.DataSubjectRequestWhereInput {
    const member = (agreed: Prisma.TenantMembershipWhereInput): Prisma.DataSubjectRequestWhereInput => ({
        user: { tenantMemberships: { some: { tenantId, status: 'ACTIVE', ...agreed } } },
    });
    return {
        OR: [
            member({ acceptedAt: { not: null } }),
            { recordedInTenantId: tenantId, ...member({}) },
        ],
    };
}

/** Three-state preserving sanitiser: undefined = leave, null = clear. */
function sanitizeOptional(v: string | null | undefined): string | null | undefined {
    if (v === undefined) return undefined;
    if (v === null) return null;
    return sanitizePlainText(v);
}

export interface DsarRegisterRow {
    id: string;
    type: DataSubjectRequestType;
    status: DataSubjectRequestStatus;
    /** Null once the subject is erased (#5940). This module never lists such a row. */
    subject: { id: string; email: string | null; name: string | null } | null;
    requestedAt: Date;
    verifiedAt: Date | null;
    completedAt: Date | null;
    rejectionReason: string | null;
    fulfilmentNotes: string | null;
    handledBy: { id: string; name: string | null } | null;
}

const ROW_SELECT = {
    id: true,
    type: true,
    status: true,
    requestedAt: true,
    verifiedAt: true,
    completedAt: true,
    rejectionReason: true,
    fulfilmentNotes: true,
    user: { select: { id: true, email: true, name: true } },
    handledBy: { select: { id: true, name: true } },
} satisfies Prisma.DataSubjectRequestSelect;

type RawRow = Prisma.DataSubjectRequestGetPayload<{ select: typeof ROW_SELECT }>;

function toRow(r: RawRow): DsarRegisterRow {
    return {
        id: r.id,
        type: r.type,
        status: r.status,
        subject: r.user ? { id: r.user.id, email: r.user.email, name: r.user.name } : null,
        requestedAt: r.requestedAt,
        verifiedAt: r.verifiedAt,
        completedAt: r.completedAt,
        rejectionReason: r.rejectionReason,
        fulfilmentNotes: r.fulfilmentNotes,
        handledBy: r.handledBy ? { id: r.handledBy.id, name: r.handledBy.name } : null,
    };
}

/** List the register for the acting tenant. Requires `admin.compliance_dsar_view`. */
export async function listDsarRequests(
    ctx: RequestContext,
    filters: { status?: DsarStatus } = {},
): Promise<DsarRegisterRow[]> {
    if (!ctx.appPermissions?.admin?.compliance_dsar_view) {
        throw forbidden('Not permitted to view the data-subject-request register.');
    }

    return runInTenantContext(ctx, async (db) => {
        const rows = await db.dataSubjectRequest.findMany({
            where: {
                ...scopedToTenantMembers(ctx.tenantId),
                ...(filters.status ? { status: filters.status } : {}),
            },
            select: ROW_SELECT,
            orderBy: [{ requestedAt: 'desc' }],
            // One past the cap, so a caller can tell a full register from a cut one.
            take: DSAR_REGISTER_CAP + 1,
        });
        return rows.map(toRow);
    });
}

/**
 * Record a request that arrived out-of-band (email, post, support ticket).
 *
 * The subject MUST be an active member of the acting tenant — staff cannot
 * file a request against a user they have no relationship with.
 */
export async function recordDsarRequest(
    ctx: RequestContext,
    input: { userId: string; type: DataSubjectRequestType; notes?: string | null },
): Promise<DsarRegisterRow> {
    if (!ctx.appPermissions?.admin?.compliance_dsar_manage) {
        throw forbidden('Not permitted to manage the data-subject-request register.');
    }

    return runInTenantContext(ctx, async (db) => {
        const membership = await db.tenantMembership.findFirst({
            where: { tenantId: ctx.tenantId, userId: input.userId, status: 'ACTIVE' },
            select: { id: true },
        });
        if (!membership) {
            throw notFound('No active member of this tenant with that id.');
        }

        const created = await db.dataSubjectRequest.create({
            data: {
                userId: input.userId,
                type: input.type,
                status: 'RECEIVED',
                fulfilmentNotes: sanitizeOptional(input.notes) ?? null,
                recordedInTenantId: ctx.tenantId,
            },
            select: ROW_SELECT,
        });

        await logEvent(db, ctx, {
            action: DSAR_AUDIT_ACTIONS.REQUESTED,
            entityType: 'DataSubjectRequest',
            entityId: created.id,
            detailsJson: {
                category: 'access',
                targetUserId: input.userId,
                summary: `${input.type} request recorded for manual fulfilment`,
            },
        });

        return toRow(created);
    });
}

/**
 * Advance a request. Fulfilment is MANUAL — this records that a human did
 * something, it does not perform an export or an erasure.
 */
export async function transitionDsarRequest(
    ctx: RequestContext,
    id: string,
    input: { to: DsarStatus; reason?: string | null; notes?: string | null },
): Promise<DsarRegisterRow> {
    if (!ctx.appPermissions?.admin?.compliance_dsar_manage) {
        throw forbidden('Not permitted to manage the data-subject-request register.');
    }

    if (requiresReason(input.to)) {
        const allowed = Object.values(DSAR_REJECTION_REASONS) as string[];
        if (!input.reason || !allowed.includes(input.reason)) {
            throw badRequest(
                `A rejection requires one of: ${allowed.join(', ')}. ` +
                    '"We refused this" is not a defensible register entry without the why.',
            );
        }
    }

    return runInTenantContext(ctx, async (db) => {
        // The scoping predicate rides on the READ too — otherwise a guessed id
        // from another tenant would be transitionable.
        const existing = await db.dataSubjectRequest.findFirst({
            where: { id, ...scopedToTenantMembers(ctx.tenantId) },
            select: { id: true, status: true, userId: true },
        });
        if (!existing) throw notFound('Data-subject request not found.');

        // Enforce the state machine BEFORE any write.
        const err = checkDsarTransition(existing.status, input.to, 'admin');
        if (err) throw badRequest(formatDsarTransitionError(err));

        const now = new Date();
        const updated = await db.dataSubjectRequest.update({
            where: { id },
            data: {
                status: input.to,
                handledById: ctx.userId,
                ...(input.notes !== undefined
                    ? { fulfilmentNotes: sanitizeOptional(input.notes) ?? null }
                    : {}),
                ...(input.to === 'REJECTED' ? { rejectionReason: input.reason ?? null } : {}),
                ...(input.to === 'VERIFIED' ? { verifiedAt: now } : {}),
                ...(input.to === 'COMPLETED' ? { completedAt: now } : {}),
                // exportUrl is deliberately never set — nothing here produces a
                // bundle. See the module header.
            },
            select: ROW_SELECT,
        });

        const action =
            input.to === 'COMPLETED'
                ? DSAR_AUDIT_ACTIONS.COMPLETED
                : input.to === 'REJECTED'
                  ? DSAR_AUDIT_ACTIONS.REJECTED
                  : input.to === 'CANCELED'
                    ? DSAR_AUDIT_ACTIONS.CANCELED
                    : input.to === 'IN_PROGRESS'
                      ? DSAR_AUDIT_ACTIONS.STARTED
                      : DSAR_AUDIT_ACTIONS.VERIFIED;

        await logEvent(db, ctx, {
            action,
            entityType: 'DataSubjectRequest',
            entityId: id,
            detailsJson: {
                category: 'access',
                targetUserId: existing.userId,
                fromStatus: existing.status,
                toStatus: input.to,
                ...(input.reason ? { reason: input.reason } : {}),
                summary: `DSAR moved ${existing.status} → ${input.to} (manual fulfilment)`,
            },
        });

        return toRow(updated);
    });
}
