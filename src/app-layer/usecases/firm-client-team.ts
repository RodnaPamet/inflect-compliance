/**
 * An audit firm's staff on its clients (Infleqt Audit 1b).
 *
 * Owner decisions (2026-12-10, roadmap 7, 20, 31–33):
 *   - a staff auditor is a member of the firm's organization as a Reader
 *     ("Staff"), and reaches a client only once assigned to it;
 *   - a firm Owner or Admin (a partner or manager) assigns staff from the
 *     firm's people, on the client's Team panel: assigning makes the staff
 *     member an Auditor in the client's workspace at once;
 *   - unassigning removes that membership at once; what they did stays
 *     attributed to them in the trail.
 *
 * An assignment is an AUDITOR `TenantMembership` tagged with the firm
 * (`provisionedByOrgId`), the way the org-admin fan-out tags its ADMIN rows,
 * so the firm's own machinery can tell its assignments from every other
 * membership: leaving the firm releases them (`releaseFirmStaffAssignments`,
 * called by `removeOrgMember`), and being promoted to the firm's Admin
 * replaces them with the fan-out. A membership the client workspace made
 * itself (an invitation, a client user) is never read, changed or removed
 * here: unassigning deletes only a tagged AUDITOR row.
 *
 * GLOBAL PRISMA, as the other org usecases: an assignment crosses from the
 * organization into a workspace the caller need not be a member of, so there
 * is no tenant context to read within.
 */
import { Prisma, Role } from '@prisma/client';

import prisma from '@/lib/prisma';
import { appendAuditEntry } from '@/lib/audit';
import { ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import type { OrgContext } from '../types';
import { lockTenantOwners } from './tenant-owner-lock';
import { lockAuditorIndependenceAcross } from './auditor-independence';
import { readStandingInTx, reportAuditorsAcrossInTx, standingClearedDetails } from './membership-standing';
import { BUILT_IN_SCOPE_REFUSAL } from '@/lib/roles';

/** The workspace role a firm's staff hold on a client (decision 7). */
export const FIRM_STAFF_CLIENT_ROLE = Role.AUDITOR;

/** The firm role that is staff: the organization's Reader (decision 31). */
export const FIRM_STAFF_ORG_ROLE = 'ORG_READER' as const;

/** A firm with more staff than this lists the first page; none is near it. */
const FIRM_STAFF_PAGE = 500;

export interface FirmStaffMember {
    userId: string;
    name: string | null;
    email: string;
}

export interface ClientTeam {
    tenantId: string;
    clientName: string;
    /** Staff assigned to the client, by name. */
    assigned: FirmStaffMember[];
    /** Staff with no membership of the client, who can be assigned. */
    available: FirmStaffMember[];
}

type Db = Prisma.TransactionClient | typeof prisma;

/**
 * The staff assignment surface is the audit edition's, and a partner's or
 * manager's (`canManageMembers`, held by the firm's Owners and Admins).
 */
function assertMayManageClientTeam(ctx: OrgContext): void {
    if (ctx.edition !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
    if (!ctx.permissions.canManageMembers) {
        throw forbidden('Only a firm Owner or Admin can assign staff to a client.');
    }
}

async function readClient(db: Db, ctx: OrgContext, tenantId: string) {
    const client = await db.tenant.findFirst({
        where: { id: tenantId, organizationId: ctx.organizationId, deletedAt: null },
        select: { id: true, name: true },
    });
    if (!client) throw notFound('Client not found');
    return client;
}

function byName(a: FirmStaffMember, b: FirmStaffMember): number {
    return (a.name ?? a.email).localeCompare(b.name ?? b.email) || a.userId.localeCompare(b.userId);
}

/** Who is on a client, and which of the firm's staff could be. */
export async function listClientTeam(ctx: OrgContext, tenantId: string): Promise<ClientTeam> {
    assertMayManageClientTeam(ctx);
    const client = await readClient(prisma, ctx, tenantId);
    const staff = await prisma.orgMembership.findMany({
        where: { organizationId: ctx.organizationId, role: FIRM_STAFF_ORG_ROLE },
        orderBy: { createdAt: 'asc' },
        take: FIRM_STAFF_PAGE,
        select: { user: { select: { id: true, name: true, email: true } } },
    });
    const memberships = await prisma.tenantMembership.findMany({
        where: { tenantId, userId: { in: staff.map((s) => s.user.id) } },
        select: { userId: true, role: true, status: true, provisionedByOrgId: true },
    });
    const byUser = new Map(memberships.map((m) => [m.userId, m]));
    const assigned: FirmStaffMember[] = [];
    const available: FirmStaffMember[] = [];
    for (const { user } of staff) {
        const person = { userId: user.id, name: user.name, email: user.email };
        const membership = byUser.get(user.id);
        if (!membership) {
            available.push(person);
        } else if (
            membership.role === FIRM_STAFF_CLIENT_ROLE &&
            membership.status === 'ACTIVE' &&
            membership.provisionedByOrgId === ctx.organizationId
        ) {
            assigned.push(person);
        }
        // Any other membership of the client (made in the workspace itself)
        // is neither an assignment nor assignable here.
    }
    return { tenantId, clientName: client.name, assigned: assigned.sort(byName), available: available.sort(byName) };
}

/**
 * Put a member of the firm's staff on a client as an Auditor. Idempotent for
 * a staff member already assigned; refused for anybody who is not the firm's
 * staff, and for a person the client's workspace already holds another way.
 */
export async function assignStaffToClient(ctx: OrgContext, tenantId: string, userId: string): Promise<{ assigned: boolean }> {
    assertMayManageClientTeam(ctx);
    const outcome = await prisma.$transaction(async (tx) => {
        await readClient(tx, ctx, tenantId);
        const staff = await tx.orgMembership.findUnique({
            where: { organizationId_userId: { organizationId: ctx.organizationId, userId } },
            select: { role: true, acceptedAt: true },
        });
        if (!staff || staff.role !== FIRM_STAFF_ORG_ROLE) {
            throw forbidden('Only a member of the firm’s staff can be assigned to a client.');
        }
        const existing = await tx.tenantMembership.findUnique({
            where: { tenantId_userId: { tenantId, userId } },
            select: { role: true, status: true, provisionedByOrgId: true },
        });
        if (existing) {
            if (
                existing.role === FIRM_STAFF_CLIENT_ROLE &&
                existing.status === 'ACTIVE' &&
                existing.provisionedByOrgId === ctx.organizationId
            ) {
                return { assigned: false };
            }
            throw new ConflictError('That person is already a member of this client’s workspace.');
        }
        await tx.tenantMembership.create({
            data: {
                tenantId,
                userId,
                role: FIRM_STAFF_CLIENT_ROLE,
                status: 'ACTIVE',
                provisionedByOrgId: ctx.organizationId,
                acceptedAt: staff.acceptedAt,
            },
        });
        return { assigned: true };
    });
    if (outcome.assigned) {
        await appendAuditEntry({
            tenantId,
            userId: ctx.userId,
            entity: 'TenantMembership',
            entityId: userId,
            action: 'FIRM_STAFF_ASSIGNED',
            requestId: ctx.requestId,
            detailsJson: {
                category: 'access',
                targetUserId: userId,
                role: FIRM_STAFF_CLIENT_ROLE,
                organizationId: ctx.organizationId,
            },
        });
    }
    return outcome;
}

/** Take a staff member off a client: their assignment is removed at once. */
export async function unassignStaffFromClient(ctx: OrgContext, tenantId: string, userId: string): Promise<void> {
    assertMayManageClientTeam(ctx);
    await readClient(prisma, ctx, tenantId);
    const ended = await prisma.$transaction(async (tx) => {
        // First, before any row: they may own an auditor agent there.
        await lockAuditorIndependenceAcross(tx, [tenantId]);
        const held = await readStandingInTx(tx, { tenantId, userId });
        const removed = await tx.tenantMembership.deleteMany({
            where: { tenantId, userId, role: FIRM_STAFF_CLIENT_ROLE, provisionedByOrgId: ctx.organizationId },
        });
        if (removed.count === 0) throw notFound('That person is not assigned to this client.');
        await reportAuditorsAcrossInTx(tx, ctx.requestId, held);
        return held;
    });
    await appendAuditEntry({
        tenantId,
        userId: ctx.userId,
        entity: 'TenantMembership',
        entityId: userId,
        action: 'FIRM_STAFF_UNASSIGNED',
        requestId: ctx.requestId,
        detailsJson: {
            category: 'access',
            targetUserId: userId,
            role: FIRM_STAFF_CLIENT_ROLE,
            organizationId: ctx.organizationId,
            ...standingClearedDetails(ended[0]),
        },
    });
}

/**
 * Release every client assignment the firm made for one person: on leaving
 * the firm, and on promotion to its Admin (whose fan-out then gives every
 * client). Only rows the firm tagged as staff assignments; returns the
 * workspaces released, for the caller's audit.
 */
export async function releaseFirmStaffAssignments(
    db: Prisma.TransactionClient,
    organizationId: string,
    userId: string,
): Promise<string[]> {
    const where = { userId, provisionedByOrgId: organizationId, role: FIRM_STAFF_CLIENT_ROLE };
    const rows = await db.tenantMembership.findMany({ where, select: { tenantId: true } });
    if (rows.length === 0) return [];
    await db.tenantMembership.deleteMany({ where });
    return rows.map((r) => r.tenantId);
}

/** A client's ownership moved when a partner left the firm (Infleqt Audit 1H, decision 41). */
export interface ClientOwnershipHandover {
    tenantId: string;
    /** The remover was made the client's Owner: the leaver was its only one. */
    promoted: boolean;
}

/** Why a partner's leaving is refused until somebody can take their clients. */
export const CLIENT_OWNERSHIP_NEEDS_HANDOVER = 'CLIENT_OWNERSHIP_NEEDS_HANDOVER' as const;

/**
 * A partner or manager who opened a client holds its Owner membership, and
 * that row is not the firm's (`provisionedByOrgId` is unset), so the fan-in
 * never takes it. When such a person leaves an audit firm (decision 41), the
 * person removing them takes each client they were the only Owner of (their
 * own ACTIVE membership there becomes Owner, and stops being the firm's
 * fan-out row so it outlives their own role), and the leaver's Owner
 * membership goes. Nobody who left keeps a client, and no client is left
 * without an Owner. Runs in `removeOrgMember`'s transaction, which has
 * already taken the organization's lock; each client's owner lock is taken
 * in id order before its rows are read.
 *
 * Refused, writing nothing, when the remover is the leaver (somebody else must
 * take the clients), holds no ACTIVE membership in a client to promote, or
 * holds one carrying a custom role: an Owner carries none, and this never
 * clears one, as no other promotion to Owner does.
 */
export async function handOverLeaverClientOwnership(
    db: Prisma.TransactionClient,
    organizationId: string,
    leaverId: string,
    removerId: string,
): Promise<ClientOwnershipHandover[]> {
    const owned = await db.tenantMembership.findMany({
        where: {
            userId: leaverId,
            role: Role.OWNER,
            provisionedByOrgId: null,
            tenant: { organizationId },
        },
        select: { id: true, tenantId: true },
        orderBy: { tenantId: 'asc' },
    });
    if (owned.length === 0) return [];
    if (removerId === leaverId) {
        throw new ConflictError(
            'You own clients of this firm. Another partner or manager must remove you, and takes your clients.',
            { reason: CLIENT_OWNERSHIP_NEEDS_HANDOVER, tenantIds: owned.map((o) => o.tenantId) },
        );
    }

    const out: ClientOwnershipHandover[] = [];
    for (const row of owned) { // guardrail-allow: n+1 — each client's owners are counted only after its own owner lock (#5388); one pass per client the leaver opened
        await lockTenantOwners(db, row.tenantId);
        const otherOwners = await db.tenantMembership.count({
            where: { tenantId: row.tenantId, role: Role.OWNER, status: 'ACTIVE', userId: { not: leaverId } },
        });
        let promoted = false;
        if (otherOwners === 0) {
            const remover = await db.tenantMembership.findUnique({
                where: { tenantId_userId: { tenantId: row.tenantId, userId: removerId } },
                select: { id: true, status: true, customRoleId: true },
            });
            if (!remover || remover.status !== 'ACTIVE') {
                throw new ConflictError(
                    'You hold no active membership in a client this person owns, so it cannot be handed to you.',
                    { reason: CLIENT_OWNERSHIP_NEEDS_HANDOVER, tenantIds: [row.tenantId] },
                );
            }
            // An Owner carries no custom role, so a remover who holds one is
            // refused, as every other promotion to Owner is, and the custom
            // role is never cleared here.
            if (remover.customRoleId) {
                throw new ConflictError(
                    'Your membership in a client this person owns carries a custom role, which an Owner cannot hold. Remove it first.',
                    { reason: BUILT_IN_SCOPE_REFUSAL, tenantIds: [row.tenantId] },
                );
            }
            // An Owner row is never the firm's fan-out, which leaving the firm would delete.
            await db.tenantMembership.update({
                where: { id: remover.id },
                data: { role: Role.OWNER, provisionedByOrgId: null },
            });
            promoted = true;
        }
        await db.tenantMembership.delete({ where: { id: row.id } });
        out.push({ tenantId: row.tenantId, promoted });
    }
    return out;
}
