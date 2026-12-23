/**
 * Framework-version delta-gap engine (Epic Regwatch 2A).
 *
 * When a framework version N+1 lands in the library, this tells each AFFECTED
 * tenant EXACTLY what changed and what their NEW gap is:
 *   - ADDED requirements → new uncovered gaps (no control/evidence yet);
 *   - CHANGED requirements → the tenant's controls mapped to them are FLAGGED
 *     for re-review (`Control.status = NEEDS_REVIEW`) — they may no longer
 *     satisfy the changed obligation;
 *   - REMOVED requirements → the obligation retires.
 *
 * The requirement DIFF itself is computed by the existing library machinery
 * (`computeRequirementDiff` / the version-history in `Framework.metadataJson`).
 * This engine's contribution is the PER-TENANT personalisation + surfacing.
 *
 * Global orchestration runs under `withTenantDb(tenantId, …)` per affected
 * tenant, so every per-tenant write is RLS-scoped. Findings are materialised
 * only on explicit request, idempotently, source-tagged `FRAMEWORK_UPDATE`.
 */
import { ControlStatus, FrameworkDeltaStatus } from '@prisma/client';

import prisma from '@/lib/prisma';
import { parseEnumListFilter } from '@/app-layer/domain/list-filter';
import { withTenantDb } from '@/lib/db-context';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import { assertCanViewFrameworks, assertCanWriteFrameworkProgress } from '@/app-layer/policies/framework.policies';
import { badRequest, notFound } from '@/lib/errors/types';
import { createFinding } from '@/app-layer/usecases/finding';
import { parseHistoryFromMetadata } from '@/app-layer/libraries/version-history';
import type { RequestContext } from '@/app-layer/types';
import { tenantPageLink } from '@/app-layer/notifications/tenant-link';
import { buildSystemContext } from '@/app-layer/context-system';
import { logEvent } from '@/app-layer/events/audit';
import { stockNotificationText, stockNotificationTitle } from '@/lib/notifications/stock-notifications';
import { CONFINED_ROLES } from '@/lib/roles';

const FRAMEWORK_UPDATE_SOURCE = 'FRAMEWORK_UPDATE';

export interface FrameworkDiffInput {
    frameworkKey: string;
    fromVersion: string;
    toVersion: string;
    addedCodes: string[];
    changedCodes: string[];
    removedCodes: string[];
    changelog?: string;
}

// ─── Diff recording (global) ────────────────────────────────────────

/**
 * Persist a framework-version diff (idempotent per key+versions). GLOBAL —
 * framework structure is the same for every tenant. Returns the diff id.
 */
export async function recordFrameworkVersionDiff(input: FrameworkDiffInput): Promise<{ diffId: string }> {
    const diff = await prisma.frameworkVersionDiff.upsert({
        where: {
            frameworkKey_fromVersion_toVersion: {
                frameworkKey: input.frameworkKey, fromVersion: input.fromVersion, toVersion: input.toVersion,
            },
        },
        update: {
            addedCodesJson: JSON.stringify(input.addedCodes),
            changedCodesJson: JSON.stringify(input.changedCodes),
            removedCodesJson: JSON.stringify(input.removedCodes),
            changelog: input.changelog ?? null,
        },
        create: {
            frameworkKey: input.frameworkKey, fromVersion: input.fromVersion, toVersion: input.toVersion,
            addedCodesJson: JSON.stringify(input.addedCodes),
            changedCodesJson: JSON.stringify(input.changedCodes),
            removedCodesJson: JSON.stringify(input.removedCodes),
            changelog: input.changelog ?? null,
        },
        select: { id: true },
    });
    return { diffId: diff.id };
}

/**
 * Read the framework's version-history (populated by the library importer on
 * each version import) and record a diff for its most recent transition. The
 * "version added is the trigger" path. Returns null if there is no prior
 * version to diff against.
 */
export async function recordDiffFromVersionHistory(frameworkKey: string): Promise<{ diffId: string } | null> {
    const fw = await prisma.framework.findFirst({ where: { key: frameworkKey }, orderBy: { version: 'desc' } });
    if (!fw) throw notFound(`Framework not found: ${frameworkKey}`);
    const history = parseHistoryFromMetadata(fw.metadataJson);
    if (history.entries.length < 2) return null; // need a prior version to diff against
    const latest = history.entries[history.entries.length - 1];
    const prior = history.entries[history.entries.length - 2];
    if (latest.addedCodes.length === 0 && latest.changedCodes.length === 0 && latest.removedCodes.length === 0) {
        return null; // no change in the latest transition
    }
    return recordFrameworkVersionDiff({
        frameworkKey,
        fromVersion: String(prior.version),
        toVersion: String(latest.version),
        addedCodes: latest.addedCodes,
        changedCodes: latest.changedCodes,
        removedCodes: latest.removedCodes,
        changelog:
            `${frameworkKey} updated to v${latest.version}: ` +
            `${latest.addedCodes.length} added, ${latest.changedCodes.length} changed, ${latest.removedCodes.length} removed.`,
    });
}

// ─── Per-tenant propagation (global orchestration, per-tenant RLS writes) ──

// Typed against the real enum rather than `as never`'d at the call site: this
// is a compile-time constant (not user input, so not a `parseEnumListFilter`
// site), but naming the enum makes a renamed/removed member a build failure
// instead of a runtime `PrismaClientValidationError`.
const REVIEWABLE_CONTROL_STATUSES: readonly ControlStatus[] = [
    ControlStatus.IMPLEMENTED,
    ControlStatus.IMPLEMENTING,
    ControlStatus.IN_PROGRESS,
];

export interface PropagateResult {
    diffId: string;
    tenantsAffected: number;
}

/**
 * Fan a recorded diff out to every tenant that has the framework INSTALLED
 * (derived: has ≥1 control linked to one of the framework's requirements).
 * Per tenant (RLS-scoped): compute the new gaps + flag controls mapped to
 * changed requirements + upsert a TenantFrameworkDelta + notify the tenant's
 * active members. Idempotent per (tenant, diff).
 */
export async function propagateFrameworkDelta(diffId: string): Promise<PropagateResult> {
    const diff = await prisma.frameworkVersionDiff.findUnique({ where: { id: diffId } });
    if (!diff) throw notFound('Framework version diff not found');
    const addedCodes = JSON.parse(diff.addedCodesJson) as string[];
    const changedCodes = JSON.parse(diff.changedCodesJson) as string[];

    // Tenants with the framework installed (distinct — global read).
    const links = await prisma.controlRequirementLink.findMany({
        where: { requirement: { framework: { key: diff.frameworkKey } } },
        select: { tenantId: true },
        distinct: ['tenantId'],
    });
    const tenantIds = links.map((l) => l.tenantId).filter(Boolean);
    // Each tenant's slug for the notification link, read once (global read, like
    // the tenant list above) rather than per tenant inside the loop. A tenant
    // page lives under `/t/<slug>/…`; the bare `/framework-updates` this used to
    // store 404'd from the bell (#4128).
    const slugRows = tenantIds.length
        ? await prisma.tenant.findMany({ where: { id: { in: tenantIds } }, select: { id: true, slug: true }, take: tenantIds.length })
        : [];
    const slugByTenant = new Map(slugRows.map((t) => [t.id, t.slug]));

    let affected = 0;
    // Intentional per-tenant fan-out: each iteration runs in its own RLS-scoped
    // withTenantDb transaction, so its reads/writes cannot be hoisted into one
    // cross-tenant query. Bounded by the installed-tenant count.
    for (const tenantId of tenantIds) { // guardrail-allow: n+1
        await withTenantDb(tenantId, async (db) => {
            // Controls mapped to a CHANGED requirement → flag for re-review.
            const flagged = changedCodes.length
                ? await db.controlRequirementLink.findMany({
                      where: {
                          tenantId,
                          requirement: { framework: { key: diff.frameworkKey }, code: { in: changedCodes } },
                          control: { status: { in: [...REVIEWABLE_CONTROL_STATUSES] } },
                      },
                      select: { controlId: true, control: { select: { status: true } } },
                  })
                : [];
            // One entry per control, with the status it held BEFORE the flag —
            // the status a reviewer may restore, and what the audit row records.
            const previousStatus = new Map(flagged.map((f) => [f.controlId, f.control.status]));
            const flaggedIds = [...previousStatus.keys()];
            if (flaggedIds.length) {
                await db.control.updateMany({
                    where: { id: { in: flaggedIds }, tenantId },
                    data: { status: 'NEEDS_REVIEW' },
                });
                // A library update moved these controls' status with nobody at
                // the keyboard (#5317). Each move is a STATUS_CHANGE in the
                // control's own trail, actor JOB, naming the diff and the prior
                // status, so a regressed control can be explained and restored.
                const jobCtx = buildSystemContext({ tenantId, job: 'framework-delta', discriminator: diffId });
                for (const controlId of flaggedIds) {
                    await logEvent(db, jobCtx, {
                        action: 'STATUS_CHANGE',
                        entityType: 'Control',
                        entityId: controlId,
                        details: `Flagged for re-review: ${diff.frameworkKey} v${diff.fromVersion} → v${diff.toVersion} changed a mapped requirement`,
                        detailsJson: {
                            category: 'status_change',
                            entityName: 'Control',
                            fromStatus: previousStatus.get(controlId) ?? null,
                            toStatus: 'NEEDS_REVIEW',
                            reason: FRAMEWORK_UPDATE_SOURCE,
                            diffId,
                            frameworkKey: diff.frameworkKey,
                            fromVersion: diff.fromVersion,
                            toVersion: diff.toVersion,
                        },
                    });
                }
            }

            await db.tenantFrameworkDelta.upsert({
                where: { tenantId_diffId: { tenantId, diffId } },
                update: {
                    newGapCodesJson: JSON.stringify(addedCodes),
                    flaggedControlIdsJson: JSON.stringify(flaggedIds),
                    newGapCount: addedCodes.length,
                    flaggedControlCount: flaggedIds.length,
                },
                create: {
                    tenantId, diffId, frameworkKey: diff.frameworkKey,
                    fromVersion: diff.fromVersion, toVersion: diff.toVersion,
                    newGapCodesJson: JSON.stringify(addedCodes),
                    flaggedControlIdsJson: JSON.stringify(flaggedIds),
                    newGapCount: addedCodes.length,
                    flaggedControlCount: flaggedIds.length,
                    status: 'NEW',
                },
            });

            // Notify the tenant's active members who can open the page (in-app,
            // deduped per user/day).
            const members = await db.tenantMembership.findMany({
                where: { tenantId, status: 'ACTIVE', role: { notIn: [...CONFINED_ROLES] } },
                select: { userId: true },
            });
            const day = diff.createdAt.toISOString().slice(0, 10);
            // Stock sentences the bell words in the reader's language (#5929).
            const stock = flaggedIds.length ? 'FRAMEWORK_UPDATED_REVIEW' : 'FRAMEWORK_UPDATED';
            const title = stockNotificationTitle(stock, { framework: diff.frameworkKey, version: diff.toVersion });
            const message = stockNotificationText(stock, { added: addedCodes.length, flagged: flaggedIds.length });
            const linkUrl = tenantPageLink(slugByTenant.get(tenantId), '/framework-updates');
            await db.notification.createMany({
                data: members.map((m) => ({
                    tenantId, userId: m.userId, type: 'GENERAL' as const, title, message,
                    linkUrl,
                    dedupeKey: `${tenantId}:FRAMEWORK_UPDATE:${diffId}:${m.userId}:${day}`,
                })),
                skipDuplicates: true,
            });
            affected++;
        });
    }
    return { diffId, tenantsAffected: affected };
}

// ─── Tenant read + review surface ───────────────────────────────────

export async function listTenantFrameworkDeltas(ctx: RequestContext, opts: { status?: string; take?: number } = {}) {
    assertCanViewFrameworks(ctx);
    // `opts.status` is a raw `?status=` query-string value — the `as never`
    // this replaces silenced the compiler but not Prisma, which 500'd on a
    // comma-joined multi-select or a status from another entity's enum.
    const status = parseEnumListFilter<FrameworkDeltaStatus>(
        opts.status,
        Object.values(FrameworkDeltaStatus),
        'framework delta status',
    );
    return runInTenantContext(ctx, (db) =>
        db.tenantFrameworkDelta.findMany({
            where: { tenantId: ctx.tenantId, status },
            orderBy: { createdAt: 'desc' },
            take: opts.take ?? 50,
            include: { diff: true },
        }),
    );
}

export async function getTenantFrameworkDelta(ctx: RequestContext, id: string) {
    assertCanViewFrameworks(ctx);
    const delta = await runInTenantContext(ctx, (db) =>
        db.tenantFrameworkDelta.findFirst({ where: { id, tenantId: ctx.tenantId }, include: { diff: true } }),
    );
    if (!delta) throw notFound('Framework delta not found');
    return delta;
}

/** Mark a delta REVIEWED or DISMISSED (a human action). */
export async function reviewTenantFrameworkDelta(
    ctx: RequestContext,
    id: string,
    status: 'REVIEWED' | 'DISMISSED',
): Promise<void> {
    assertCanWriteFrameworkProgress(ctx);
    if (status !== 'REVIEWED' && status !== 'DISMISSED') throw badRequest('Invalid status');
    const res = await runInTenantContext(ctx, (db) =>
        db.tenantFrameworkDelta.updateMany({
            where: { id, tenantId: ctx.tenantId },
            data: { status, reviewedByUserId: ctx.userId, reviewedAt: new Date() },
        }),
    );
    if (res.count === 0) throw notFound('Framework delta not found');
}

/**
 * Explicitly materialise Findings for a delta's new gaps — idempotent (one
 * finding per requirement code, deduped on sourceKind+sourceRef) and
 * source-tagged `FRAMEWORK_UPDATE`. A human opts into this from the UI.
 */
export async function materializeDeltaFindings(ctx: RequestContext, deltaId: string): Promise<{ created: number }> {
    assertCanWriteFrameworkProgress(ctx);
    const delta = await getTenantFrameworkDelta(ctx, deltaId);
    const newGapCodes = JSON.parse(delta.newGapCodesJson) as string[];
    let created = 0;
    // Bounded idempotency check: one lookup per new-gap code before create, so a
    // re-run never double-creates. Bounded by the delta's added-requirement count.
    for (const code of newGapCodes) { // guardrail-allow: n+1
        const sourceRef = `${delta.frameworkKey}:${delta.toVersion}:${code}`;
        const existing = await runInTenantContext(ctx, (db) =>
            db.finding.findFirst({
                where: { tenantId: ctx.tenantId, sourceKind: FRAMEWORK_UPDATE_SOURCE, sourceRef, deletedAt: null },
                select: { id: true },
            }),
        );
        if (existing) continue; // idempotent
        await createFinding(ctx, {
            severity: 'MEDIUM',
            type: 'NONCONFORMITY',
            title: `New requirement ${code} (${delta.frameworkKey} v${delta.toVersion})`,
            description: `Requirement ${code} was added in ${delta.frameworkKey} v${delta.toVersion} and has no mapped control yet.`,
            sourceKind: FRAMEWORK_UPDATE_SOURCE,
            sourceRef,
        });
        created++;
    }
    return { created };
}

// ─── The review page's read model (#4736) ───────────────────────────

/** A requirement a delta names, with its title when the catalogue has it. */
export interface FrameworkUpdateRequirement {
    code: string;
    title: string | null;
}

/** A control a delta moved to NEEDS_REVIEW, as this workspace has it now. */
export interface FrameworkUpdateFlaggedControl {
    id: string;
    code: string | null;
    name: string;
}

export interface FrameworkUpdateView {
    id: string;
    frameworkKey: string;
    frameworkName: string | null;
    fromVersion: string;
    toVersion: string;
    newGapCount: number;
    flaggedControlCount: number;
    status: FrameworkDeltaStatus;
    createdAt: string;
    changelog: string | null;
    added: FrameworkUpdateRequirement[];
    changed: FrameworkUpdateRequirement[];
    removed: FrameworkUpdateRequirement[];
    /** Controls still in the workspace; a deleted one is left out. */
    flaggedControls: FrameworkUpdateFlaggedControl[];
}

/** A stored JSON array of strings, or [] when the column holds anything else. */
function codesOf(json: string | null | undefined): string[] {
    try {
        const value: unknown = JSON.parse(json ?? '[]');
        return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
    } catch {
        return [];
    }
}

/**
 * The tenant's framework updates as the review page shows them (#4736).
 *
 * The page used to show the codes alone, a count of flagged controls with no
 * way to tell which ones, the framework's key and no changelog. This adds,
 * in three bounded reads (no read per delta): each framework's name, each
 * named requirement's title (deprecated ones included, so a removed
 * requirement keeps its title), and the flagged controls this workspace
 * still has.
 */
export async function listTenantFrameworkUpdateViews(ctx: RequestContext): Promise<FrameworkUpdateView[]> {
    const deltas = await listTenantFrameworkDeltas(ctx, {});
    if (deltas.length === 0) return [];

    const keys = [...new Set(deltas.map((d) => d.frameworkKey))];
    const frameworks = await prisma.framework.findMany({
        where: { key: { in: keys } },
        select: { id: true, key: true, name: true },
        take: keys.length,
    });
    const frameworkByKey = new Map(frameworks.map((f) => [f.key, f]));

    const coded = deltas.map((d) => ({
        delta: d,
        added: codesOf(d.diff?.addedCodesJson),
        changed: codesOf(d.diff?.changedCodesJson),
        removed: codesOf(d.diff?.removedCodesJson),
        flagged: codesOf(d.flaggedControlIdsJson),
    }));
    const allCodes = [...new Set(coded.flatMap((c) => [...c.added, ...c.changed, ...c.removed]))];
    const requirements = allCodes.length === 0 || frameworks.length === 0
        ? []
        : await prisma.frameworkRequirement.findMany({
            where: { frameworkId: { in: frameworks.map((f) => f.id) }, code: { in: allCodes } },
            select: { frameworkId: true, code: true, title: true },
            take: allCodes.length * frameworks.length,
        });
    const titleOf = new Map(requirements.map((r) => [`${r.frameworkId}:${r.code}`, r.title]));

    const flaggedIds = [...new Set(coded.flatMap((c) => c.flagged))];
    const controls = flaggedIds.length === 0
        ? []
        : await runInTenantContext(ctx, (db) =>
            db.control.findMany({
                where: { tenantId: ctx.tenantId, id: { in: flaggedIds }, deletedAt: null },
                select: { id: true, code: true, name: true },
                take: flaggedIds.length,
            }),
        );
    const controlById = new Map(controls.map((c) => [c.id, c]));

    return coded.map(({ delta, added, changed, removed, flagged }) => {
        const framework = frameworkByKey.get(delta.frameworkKey);
        const ref = (code: string): FrameworkUpdateRequirement => ({
            code,
            title: framework ? titleOf.get(`${framework.id}:${code}`) ?? null : null,
        });
        return {
            id: delta.id,
            frameworkKey: delta.frameworkKey,
            frameworkName: framework?.name ?? null,
            fromVersion: delta.fromVersion,
            toVersion: delta.toVersion,
            newGapCount: delta.newGapCount,
            flaggedControlCount: delta.flaggedControlCount,
            status: delta.status,
            createdAt: delta.createdAt.toISOString(),
            changelog: delta.diff?.changelog ?? null,
            added: added.map(ref),
            changed: changed.map(ref),
            removed: removed.map(ref),
            flaggedControls: flagged
                .map((id) => controlById.get(id))
                .filter((c): c is FrameworkUpdateFlaggedControl => c !== undefined),
        };
    });
}

/**
 * How many framework updates wait for review (#4736), for the frameworks
 * list's banner: the review page was reachable only from its notification.
 */
export async function countNewTenantFrameworkDeltas(ctx: RequestContext): Promise<number> {
    assertCanViewFrameworks(ctx);
    return runInTenantContext(ctx, (db) =>
        db.tenantFrameworkDelta.count({ where: { tenantId: ctx.tenantId, status: FrameworkDeltaStatus.NEW } }),
    );
}
