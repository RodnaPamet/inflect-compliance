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
            select: { role: true },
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
    const removed = await prisma.tenantMembership.deleteMany({
        where: { tenantId, userId, role: FIRM_STAFF_CLIENT_ROLE, provisionedByOrgId: ctx.organizationId },
    });
    if (removed.count === 0) throw notFound('That person is not assigned to this client.');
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
