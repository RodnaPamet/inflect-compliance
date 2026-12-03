/**
 * The External auditors pane (#6044, auditor step 15): who the workspace has
 * shared with, and what.
 *
 * The ONLY writer of an External auditor's grant (`ExternalAuditorGrant` and
 * its areas and cycles) and of the tenant's default for one
 * (`ExternalAuditorGrantTemplate`), beside `tenant-invites.ts`, which moves a
 * grant from its invitation to the membership at redemption.
 * `tests/guards/external-auditor-grant-single-write-seam.test.ts` holds that.
 *
 * Rules, each easy to undo:
 *   - An invitation and its grant are written in ONE transaction
 *     (`inviteExternalAuditor`). An External auditor's invitation never
 *     exists without one, and redeems only while it stands.
 *   - Every verb takes `admin.members` (the route's literal key; the usecase
 *     asks the coarse admin floor, as the members page does).
 *   - The expiry is required, in the future, and at most a year out.
 *   - Revoking stamps the grant and nothing else (owner decision 2026-12-03):
 *     the membership stays, and reads "nothing has been shared". A revoked
 *     grant is final; to give access back, remove the member on the Members
 *     page and invite them again. A pending invitation is revoked with it.
 *   - The template is configuration: it is copied into the pane's invite form
 *     and never read for authority.
 *   - Every change is an audit row with its before and after, naming the
 *     person by id (the membership's user, or the invitation), never by
 *     address (#5950).
 *
 * @module usecases/external-auditors
 */
import type { ExternalAuditArea, ExternalAuditScopeMode, TenantInvite } from '@prisma/client';
import type { RequestContext } from '../types';
import { assertCanManageMembers } from '../policies/admin.policies';
import { logEvent } from '../events/audit';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { parseGrantTemplateAreas, type GrantTemplateArea } from '@/lib/external-audit/grant-template';
import type { ExternalAuditAreaName } from '@/lib/external-audit/areas';
import { MAX_GRANT_CYCLES } from '@/lib/external-audit/authority';
import type {
    ExternalAuditorGrantInput,
    ExternalAuditorGrantTemplateInput,
} from '../schemas/external-auditor.schemas';
import { revokePendingInviteInTx, writeExternalAuditorInviteInTx } from './tenant-invites';

const DAY_MS = 24 * 60 * 60 * 1000;
/** The longest a grant may run from the moment it is written. */
export const MAX_EXTERNAL_AUDIT_GRANT_DAYS = 365;
/** The default expiry when the tenant has saved no template. */
export const DEFAULT_EXTERNAL_AUDIT_GRANT_DAYS = 90;
/** At most this many grants are listed. */
const LIST_TAKE = 200;
/** At most this many audit cycles are offered. */
const CYCLE_TAKE = 200;

export const EXTERNAL_AUDITOR_GRANT_REVOKED = 'EXTERNAL_AUDITOR_GRANT_REVOKED' as const;
export const EXTERNAL_AUDITOR_GRANT_CLOSED = 'EXTERNAL_AUDITOR_GRANT_CLOSED' as const;

// ─── Reads ───────────────────────────────────────────────────────────

/** Where a grant stands, as the pane shows it. */
export type ExternalAuditorGrantState =
    /** Its invitation is waiting to be accepted. */
    | 'INVITED'
    /** Its invitation expired unaccepted. */
    | 'INVITE_EXPIRED'
    /** Held by an ACTIVE membership, unexpired, unrevoked. */
    | 'ACTIVE'
    /** Held by a membership that is no longer ACTIVE. */
    | 'INACTIVE'
    | 'EXPIRED'
    | 'REVOKED'
    /** Its invitation was spent without becoming a membership. */
    | 'CLOSED';

export interface ExternalAuditorRow {
    grantId: string;
    state: ExternalAuditorGrantState;
    /** The membership's user, or null for a pending invitation. */
    userId: string | null;
    name: string | null;
    email: string | null;
    inviteId: string | null;
    scopeMode: ExternalAuditScopeMode;
    areas: GrantTemplateArea[];
    cycles: { id: string; name: string }[];
    expiresAt: string;
    revokedAt: string | null;
    createdAt: string;
}

export interface ExternalAuditorTemplate {
    scopeMode: ExternalAuditScopeMode;
    expiryDays: number;
    areas: GrantTemplateArea[];
    /** False while the tenant has saved none (these are the defaults). */
    saved: boolean;
}

export interface ExternalAuditorsView {
    auditors: ExternalAuditorRow[];
    /** The audit cycles a grant may name (live ones, newest first). */
    cycles: { id: string; name: string; status: string }[];
    template: ExternalAuditorTemplate;
}

function stateOf(
    grant: {
        expiresAt: Date;
        revokedAt: Date | null;
        membership: { status: string } | null;
        invite: { acceptedAt: Date | null; revokedAt: Date | null; expiresAt: Date } | null;
    },
    now: Date,
): ExternalAuditorGrantState {
    if (grant.revokedAt) return 'REVOKED';
    if (grant.invite) {
        if (grant.invite.revokedAt || grant.invite.acceptedAt) return 'CLOSED';
        if (grant.invite.expiresAt <= now) return 'INVITE_EXPIRED';
        return 'INVITED';
    }
    if (grant.expiresAt <= now) return 'EXPIRED';
    if (grant.membership?.status !== 'ACTIVE') return 'INACTIVE';
    return 'ACTIVE';
}

function areasOf(rows: { area: ExternalAuditArea; canView: boolean; canDownload: boolean }[]): GrantTemplateArea[] {
    return rows
        .map((r) => ({ area: r.area as ExternalAuditAreaName, canView: r.canView, canDownload: r.canDownload }))
        .sort((a, b) => a.area.localeCompare(b.area));
}

/** The pane's one read: every grant, the cycles a grant may name, and the template. */
export async function listExternalAuditors(ctx: RequestContext): Promise<ExternalAuditorsView> {
    assertCanManageMembers(ctx);
    const now = new Date();
    return runInTenantContext(ctx, async (db) => {
        const grants = await db.externalAuditorGrant.findMany({
            where: { tenantId: ctx.tenantId },
            orderBy: { createdAt: 'desc' },
            take: LIST_TAKE,
            select: {
                id: true,
                scopeMode: true,
                expiresAt: true,
                revokedAt: true,
                createdAt: true,
                inviteId: true,
                areas: { select: { area: true, canView: true, canDownload: true } },
                cycles: {
                    select: { auditCycleId: true, cycle: { select: { name: true, deletedAt: true } } },
                    take: MAX_GRANT_CYCLES,
                },
                membership: {
                    select: { status: true, userId: true, user: { select: { name: true, email: true } } },
                },
                invite: { select: { email: true, acceptedAt: true, revokedAt: true, expiresAt: true } },
            },
        });
        const cycles = await db.auditCycle.findMany({
            where: { tenantId: ctx.tenantId, deletedAt: null },
            orderBy: { createdAt: 'desc' },
            take: CYCLE_TAKE,
            select: { id: true, name: true, status: true },
        });
        const template = await readTemplate(db, ctx.tenantId);

        return {
            auditors: grants.map((g) => ({
                grantId: g.id,
                state: stateOf(g, now),
                userId: g.membership?.userId ?? null,
                name: g.membership?.user.name ?? null,
                email: g.membership?.user.email ?? g.invite?.email ?? null,
                inviteId: g.inviteId,
                scopeMode: g.scopeMode,
                areas: areasOf(g.areas),
                cycles: g.cycles
                    .filter((c) => c.cycle.deletedAt === null)
                    .map((c) => ({ id: c.auditCycleId, name: c.cycle.name })),
                expiresAt: g.expiresAt.toISOString(),
                revokedAt: g.revokedAt?.toISOString() ?? null,
                createdAt: g.createdAt.toISOString(),
            })),
            cycles: cycles.map((c) => ({ id: c.id, name: c.name, status: c.status })),
            template,
        };
    });
}

async function readTemplate(db: PrismaTx, tenantId: string): Promise<ExternalAuditorTemplate> {
    const row = await db.externalAuditorGrantTemplate.findUnique({
        where: { tenantId },
        select: { scopeMode: true, expiryDays: true, areasJson: true },
    });
    if (!row) return { scopeMode: 'WORKSPACE', expiryDays: DEFAULT_EXTERNAL_AUDIT_GRANT_DAYS, areas: [], saved: false };
    return {
        scopeMode: row.scopeMode,
        expiryDays: row.expiryDays,
        areas: parseGrantTemplateAreas(row.areasJson),
        saved: true,
    };
}

// ─── Writes ──────────────────────────────────────────────────────────

/** A grant's areas as stored: only those it opens. */
function storedAreas(input: ExternalAuditorGrantInput): GrantTemplateArea[] {
    return input.areas
        .filter((a) => a.canView)
        .map((a) => ({ area: a.area, canView: true, canDownload: a.canDownload }))
        .sort((a, b) => a.area.localeCompare(b.area));
}

function assertExpiryInBounds(expiresAt: Date, now: Date): void {
    if (!(expiresAt.getTime() > now.getTime())) {
        throw badRequest('The access must end in the future.');
    }
    if (expiresAt.getTime() > now.getTime() + MAX_EXTERNAL_AUDIT_GRANT_DAYS * DAY_MS) {
        throw badRequest('Access can be shared for at most a year.');
    }
}

async function assertCyclesLive(db: PrismaTx, tenantId: string, cycleIds: string[]): Promise<void> {
    if (cycleIds.length === 0) return;
    const found = await db.auditCycle.count({
        where: { tenantId, id: { in: cycleIds }, deletedAt: null },
    });
    if (found !== cycleIds.length) throw badRequest('An audit cycle was not found.');
}

/** What an audit row records of a grant: never a person's address. */
function grantFacts(g: { scopeMode: ExternalAuditScopeMode; expiresAt: Date; areas: GrantTemplateArea[]; cycleIds: string[] }) {
    return {
        scopeMode: g.scopeMode,
        expiresAt: g.expiresAt.toISOString(),
        areas: g.areas.map((a) => `${a.area}${a.canDownload ? '+download' : ''}`),
        cycleIds: [...g.cycleIds].sort(),
    };
}

async function writeGrantChildren(
    db: PrismaTx,
    tenantId: string,
    grantId: string,
    areas: GrantTemplateArea[],
    cycleIds: string[],
): Promise<void> {
    await db.externalAuditorGrantArea.createMany({
        data: areas.map((a) => ({ tenantId, grantId, area: a.area, canView: true, canDownload: a.canDownload })),
    });
    if (cycleIds.length > 0) {
        await db.externalAuditorGrantCycle.createMany({
            data: cycleIds.map((auditCycleId) => ({ tenantId, grantId, auditCycleId })),
        });
    }
}

export interface InviteExternalAuditorResult {
    invite: TenantInvite;
    url: string;
    grantId: string;
}

/**
 * Invite an External auditor: the invitation and its grant, in one
 * transaction. The invitation carries the role; redemption moves the grant to
 * the membership (`tenant-invites.ts`).
 */
export async function inviteExternalAuditor(
    ctx: RequestContext,
    input: { email: string; grant: ExternalAuditorGrantInput },
): Promise<InviteExternalAuditorResult> {
    assertCanManageMembers(ctx);
    const now = new Date();
    assertExpiryInBounds(input.grant.expiresAt, now);
    const areas = storedAreas(input.grant);

    return runInTenantContext(ctx, async (db) => {
        await assertCyclesLive(db, ctx.tenantId, input.grant.cycleIds);
        const invite = await writeExternalAuditorInviteInTx(db, ctx, input.email, now);
        const grant = await db.externalAuditorGrant.create({
            data: {
                tenantId: ctx.tenantId,
                inviteId: invite.id,
                scopeMode: input.grant.scopeMode,
                expiresAt: input.grant.expiresAt,
                createdByUserId: ctx.userId,
            },
            select: { id: true },
        });
        await writeGrantChildren(db, ctx.tenantId, grant.id, areas, input.grant.cycleIds);

        await logEvent(db, ctx, {
            action: 'EXTERNAL_AUDITOR_GRANT_CREATED',
            entityType: 'ExternalAuditorGrant',
            entityId: grant.id,
            details: 'Shared access with an External auditor (invitation)',
            detailsJson: {
                category: 'access',
                entityName: 'ExternalAuditorGrant',
                operation: 'created',
                after: {
                    inviteId: invite.id,
                    ...grantFacts({ ...input.grant, areas }),
                },
                summary: 'Shared access with an External auditor (invitation)',
            },
        });

        return { invite, url: `/invite/${invite.token}`, grantId: grant.id };
    });
}

/** Read a grant the pane may change, or refuse. */
async function readChangeableGrant(db: PrismaTx, tenantId: string, grantId: string) {
    const grant = await db.externalAuditorGrant.findFirst({
        where: { id: grantId, tenantId },
        select: {
            id: true,
            scopeMode: true,
            expiresAt: true,
            revokedAt: true,
            inviteId: true,
            membership: { select: { userId: true } },
            invite: { select: { acceptedAt: true, revokedAt: true } },
            areas: { select: { area: true, canView: true, canDownload: true } },
            cycles: { select: { auditCycleId: true }, take: MAX_GRANT_CYCLES + 1 },
        },
    });
    if (!grant) throw notFound('External auditor not found');
    if (grant.revokedAt) {
        throw new ConflictError(
            'This access was revoked. To give access back, remove the member on the Members page and invite them again.',
            { reason: EXTERNAL_AUDITOR_GRANT_REVOKED },
        );
    }
    if (grant.invite && (grant.invite.acceptedAt || grant.invite.revokedAt)) {
        throw new ConflictError('This invitation is closed. Invite the person again.', {
            reason: EXTERNAL_AUDITOR_GRANT_CLOSED,
        });
    }
    return grant;
}

/** The person a grant's audit row names: the membership's user, or the invitation. */
function holderRef(grant: { inviteId: string | null; membership: { userId: string } | null }) {
    return grant.membership ? { targetUserId: grant.membership.userId } : { inviteId: grant.inviteId };
}

/** Change what a grant opens, its scope or its expiry. A revoked grant is final. */
export async function updateExternalAuditorGrant(
    ctx: RequestContext,
    grantId: string,
    input: ExternalAuditorGrantInput,
): Promise<void> {
    assertCanManageMembers(ctx);
    const now = new Date();
    assertExpiryInBounds(input.expiresAt, now);
    const areas = storedAreas(input);

    await runInTenantContext(ctx, async (db) => {
        const grant = await readChangeableGrant(db, ctx.tenantId, grantId);
        await assertCyclesLive(db, ctx.tenantId, input.cycleIds);

        await db.externalAuditorGrant.update({
            where: { id: grant.id },
            data: { scopeMode: input.scopeMode, expiresAt: input.expiresAt },
        });
        await db.externalAuditorGrantArea.deleteMany({ where: { tenantId: ctx.tenantId, grantId: grant.id } });
        await db.externalAuditorGrantCycle.deleteMany({ where: { tenantId: ctx.tenantId, grantId: grant.id } });
        await writeGrantChildren(db, ctx.tenantId, grant.id, areas, input.cycleIds);

        await logEvent(db, ctx, {
            action: 'EXTERNAL_AUDITOR_GRANT_UPDATED',
            entityType: 'ExternalAuditorGrant',
            entityId: grant.id,
            details: 'Changed what an External auditor can see',
            detailsJson: {
                category: 'access',
                entityName: 'ExternalAuditorGrant',
                operation: 'updated',
                before: {
                    ...holderRef(grant),
                    ...grantFacts({
                        scopeMode: grant.scopeMode,
                        expiresAt: grant.expiresAt,
                        areas: areasOf(grant.areas).filter((a) => a.canView),
                        cycleIds: grant.cycles.map((c) => c.auditCycleId),
                    }),
                },
                after: { ...holderRef(grant), ...grantFacts({ ...input, areas }) },
                summary: 'Changed what an External auditor can see',
            },
        });
    });
}

/**
 * Revoke a grant: stamped, final, and nothing else (owner decision
 * 2026-12-03). The membership stays ACTIVE and reads "nothing has been
 * shared"; a pending invitation is revoked with it.
 */
export async function revokeExternalAuditorGrant(ctx: RequestContext, grantId: string): Promise<void> {
    assertCanManageMembers(ctx);
    const now = new Date();
    await runInTenantContext(ctx, async (db) => {
        const grant = await db.externalAuditorGrant.findFirst({
            where: { id: grantId, tenantId: ctx.tenantId },
            select: { id: true, revokedAt: true, inviteId: true, membership: { select: { userId: true } } },
        });
        if (!grant) throw notFound('External auditor not found');
        if (grant.revokedAt) {
            throw new ConflictError('This access is already revoked.', { reason: EXTERNAL_AUDITOR_GRANT_REVOKED });
        }
        const claimed = await db.externalAuditorGrant.updateMany({
            where: { id: grant.id, tenantId: ctx.tenantId, revokedAt: null },
            data: { revokedAt: now },
        });
        if (claimed.count !== 1) {
            throw new ConflictError('This access is already revoked.', { reason: EXTERNAL_AUDITOR_GRANT_REVOKED });
        }
        const inviteRevoked = grant.inviteId
            ? await revokePendingInviteInTx(db, ctx.tenantId, grant.inviteId, now)
            : false;

        await logEvent(db, ctx, {
            action: 'EXTERNAL_AUDITOR_GRANT_REVOKED',
            entityType: 'ExternalAuditorGrant',
            entityId: grant.id,
            details: 'Revoked an External auditor’s access',
            detailsJson: {
                category: 'access',
                entityName: 'ExternalAuditorGrant',
                operation: 'updated',
                before: { ...holderRef(grant), revokedAt: null },
                after: { ...holderRef(grant), revokedAt: now.toISOString(), inviteRevoked },
                summary: 'Revoked an External auditor’s access',
            },
        });
    });
}

/** Save the tenant's default for a new External auditor's grant. */
export async function setExternalAuditorGrantTemplate(
    ctx: RequestContext,
    input: ExternalAuditorGrantTemplateInput,
): Promise<ExternalAuditorTemplate> {
    assertCanManageMembers(ctx);
    const areas = input.areas
        .filter((a) => a.canView)
        .map((a) => ({ area: a.area, canView: true, canDownload: a.canDownload }))
        .sort((a, b) => a.area.localeCompare(b.area));

    return runInTenantContext(ctx, async (db) => {
        const before = await readTemplate(db, ctx.tenantId);
        await db.externalAuditorGrantTemplate.upsert({
            where: { tenantId: ctx.tenantId },
            create: { tenantId: ctx.tenantId, scopeMode: input.scopeMode, expiryDays: input.expiryDays, areasJson: areas },
            update: { scopeMode: input.scopeMode, expiryDays: input.expiryDays, areasJson: areas },
        });
        const after: ExternalAuditorTemplate = { scopeMode: input.scopeMode, expiryDays: input.expiryDays, areas, saved: true };

        const facts = (t: ExternalAuditorTemplate) => ({
            scopeMode: t.scopeMode,
            expiryDays: t.expiryDays,
            areas: t.areas.map((a) => `${a.area}${a.canDownload ? '+download' : ''}`),
            saved: t.saved,
        });
        await logEvent(db, ctx, {
            action: 'EXTERNAL_AUDITOR_TEMPLATE_UPDATED',
            entityType: 'ExternalAuditorGrantTemplate',
            entityId: ctx.tenantId,
            details: 'Changed the default for a new External auditor',
            detailsJson: {
                category: 'access',
                entityName: 'ExternalAuditorGrantTemplate',
                operation: before.saved ? 'updated' : 'created',
                before: facts(before),
                after: facts(after),
                summary: 'Changed the default for a new External auditor',
            },
        });
        return after;
    });
}
