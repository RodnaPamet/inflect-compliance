/**
 * CRM's restore hold (Inflect Business P13.2a): placing it after a database
 * restore, and reading it.
 *
 * Placement is an operator's act (`scripts/crm-restore-hold.ts`), run once
 * the restored database is up and before any worker or web process is
 * started on it. In one transaction of the owning client it:
 *
 *   - places the Platform `ModuleDispatchHold` for CRM in the workspace, with
 *     the manifest (`src/lib/crm/restore-hold.ts`): from then on no CRM event
 *     is published, every CRM job pauses, and the synchronous senders refuse;
 *   - settles every reply still QUEUED or SENDING as UNKNOWN with
 *     `RESTORE_UNCERTAIN`. The lost timeline may have sent it, and the reply
 *     outbox never sends an unknown reply again: a person records what the
 *     mailbox shows.
 *
 * The global client is used because the workspace is this usecase's input
 * and `app_user` cannot insert a hold (the migration revokes it): a hold is
 * never placed from a request. The release is the person's
 * (`restore-checks.ts`).
 */
import type { Prisma } from '@prisma/client';
import prisma from '@/lib/prisma';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { placeModuleDispatchHoldInTx } from '@/app-layer/automation/module-dispatch-hold';
import { runWithAuditContext } from '@/lib/audit-context';
import { forbidden, notFound } from '@/lib/errors/types';
import {
    manifestCounts,
    parseCrmRestoreManifest,
    type CrmRestoreCheck,
    type CrmRestoreManifest,
} from '@/lib/crm/restore-hold';
import { crmGate, holdsCrmKey, recordDenial } from './policy';

export const CRM_RESTORE_HOLD_JOB = 'crm-restore-hold';

export interface PlaceCrmRestoreHoldInput {
    tenantSlug: string;
    restoredFromAt: Date;
    /** Parsed strictly before anything is written. */
    manifest: unknown;
    now?: Date;
}

export interface PlacedCrmRestoreHold {
    holdId: string;
    tenantId: string;
    repliesMadeUncertain: number;
    manifest: Record<string, number>;
}

/** Place CRM's restore hold in one workspace. Refused when it is already held (409). */
export async function placeCrmRestoreHold(input: PlaceCrmRestoreHoldInput): Promise<PlacedCrmRestoreHold> {
    const manifest = parseCrmRestoreManifest(input.manifest);
    const now = input.now ?? new Date();
    const tenant = await prisma.tenant.findUnique({
        where: { slug: input.tenantSlug },
        select: { id: true, slug: true, deletedAt: true },
    });
    if (!tenant || tenant.deletedAt) throw notFound('Workspace not found.', { reason: 'CRM_RESTORE_WORKSPACE_NOT_FOUND' });
    const ctx = await buildTenantSystemJobContext({ tenantId: tenant.id, tenantSlug: tenant.slug, job: CRM_RESTORE_HOLD_JOB });

    const placed = await runWithAuditContext(
        { tenantId: tenant.id, requestId: `job:${CRM_RESTORE_HOLD_JOB}`, source: CRM_RESTORE_HOLD_JOB },
        () =>
            prisma.$transaction(async (tx) => {
                const hold = await placeModuleDispatchHoldInTx(tx, {
                    tenantId: tenant.id,
                    module: 'CRM',
                    reason: 'RESTORE',
                    restoredFromAt: input.restoredFromAt,
                    manifest: manifest as unknown as Prisma.InputJsonValue,
                    now,
                });
                const uncertain = await settleRepliesUncertainInTx(tx, tenant.id, now);
                return { hold, uncertain };
            }),
    );

    await runInTenantContext(ctx, (db) =>
        logEvent(db, ctx, {
            action: 'CRM_RESTORE_HOLD_PLACED',
            entityType: 'ModuleDispatchHold',
            entityId: placed.hold.id,
            details: 'CRM dispatch held after a database restore',
            detailsJson: {
                category: 'custom',
                event: 'crm_restore_hold_placed',
                restoredFromAt: input.restoredFromAt.toISOString(),
                repliesMadeUncertain: placed.uncertain,
                ...manifestCounts(manifest),
            },
        }),
    );
    return {
        holdId: placed.hold.id,
        tenantId: tenant.id,
        repliesMadeUncertain: placed.uncertain,
        manifest: manifestCounts(manifest),
    };
}

/**
 * Every reply still waiting to leave, or caught leaving, becomes UNKNOWN
 * (`RESTORE_UNCERTAIN`), through the two steps the reply guard admits: a
 * queued reply is claimed (SENDING) first, then settled.
 */
async function settleRepliesUncertainInTx(tx: Prisma.TransactionClient, tenantId: string, now: Date): Promise<number> {
    await tx.crmMailReply.updateMany({
        where: { tenantId, status: 'QUEUED' },
        data: { status: 'SENDING', sendingAt: now, version: { increment: 1 } },
    });
    const settled = await tx.crmMailReply.updateMany({
        where: { tenantId, status: 'SENDING' },
        data: { status: 'UNKNOWN', outcomeCode: 'RESTORE_UNCERTAIN', settledAt: now, version: { increment: 1 } },
    });
    return settled.count;
}

// ─── Reading the hold ───────────────────────────────────────────────────────

export interface CrmRestoreHoldView {
    held: boolean;
    hold: {
        id: string;
        version: number;
        heldAt: string;
        restoredFromAt: string;
        manifest: Record<string, number>;
        lastCheckedAt: string | null;
        lastChecks: CrmRestoreCheck[] | null;
    } | null;
    /** Whether the caller may run the checks and release the hold. */
    canRelease: boolean;
}

/** Whether the caller may run the restore checks and release: a person holding `crm.team_manage`. */
export function mayReleaseCrmRestoreHold(ctx: RequestContext): boolean {
    return !ctx.apiKeyId && !!ctx.userId && holdsCrmKey(ctx, 'team_manage');
}

/** Refuse anybody but a sales manager in person, with an AUTHZ_DENIED row. */
export async function assertCrmRestoreReleaser(ctx: RequestContext, entityId?: string): Promise<void> {
    await crmGate(ctx);
    if (mayReleaseCrmRestoreHold(ctx)) return;
    const reason = ctx.apiKeyId || !ctx.userId ? 'CRM_RESTORE_NEEDS_A_PERSON' : 'CRM_TEAM_MANAGE_REQUIRED';
    await recordDenial(ctx, 'ModuleDispatchHold', entityId ?? ctx.tenantId, reason);
    if (reason === 'CRM_RESTORE_NEEDS_A_PERSON') throw forbidden('A restore hold is released by a person, not a key.', { reason });
    throw forbidden('You do not have permission to do this in CRM.', { reason });
}

type HoldRow = Prisma.ModuleDispatchHoldGetPayload<object>;

export function crmRestoreHoldViewOf(row: HoldRow | null, canRelease: boolean): CrmRestoreHoldView {
    if (!row) return { held: false, hold: null, canRelease: false };
    const manifest = parseCrmRestoreManifest(row.manifestJson);
    return {
        held: row.releasedAt === null,
        hold: {
            id: row.id,
            version: row.version,
            heldAt: row.heldAt.toISOString(),
            restoredFromAt: row.restoredFromAt.toISOString(),
            manifest: manifestCounts(manifest),
            lastCheckedAt: row.lastCheckedAt?.toISOString() ?? null,
            lastChecks: (row.lastChecksJson as CrmRestoreCheck[] | null) ?? null,
        },
        canRelease: canRelease && row.releasedAt === null,
    };
}

/** The workspace's open CRM restore hold, as a sales manager reads it. */
export async function readCrmRestoreHold(ctx: RequestContext): Promise<CrmRestoreHoldView> {
    await assertCrmRestoreReleaser(ctx);
    const row = await runInTenantContext(ctx, (db) =>
        db.moduleDispatchHold.findFirst({ where: { tenantId: ctx.tenantId, module: 'CRM', releasedAt: null } }),
    );
    return crmRestoreHoldViewOf(row, true);
}

/** The manifest of a stored hold. */
export function manifestOf(row: Pick<HoldRow, 'manifestJson'>): CrmRestoreManifest {
    return parseCrmRestoreManifest(row.manifestJson);
}
