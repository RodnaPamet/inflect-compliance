/**
 * What an administrator is shown about the keys and links of people who leave
 * (owner decisions, 2026-12-29): before a membership ends, what will stop and
 * what goes on; and, after, what people who had left already still have.
 *
 * The first reads the same rows the act stops (`usecases/leaver-access.ts`),
 * for the memberships the act would end, which each act's own where clause
 * names. The second is the answer to "whose keys still work here though they
 * have gone": from before this rule, from the release before it while both ran,
 * and what goes on by decision.
 *
 * A name is shown only to a reader who may open the record it names. A record
 * of a module is counted and never named, whoever asks.
 */
import type { Prisma } from '@prisma/client';

import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { isMemberScope } from '@/lib/access-review/scope';
import { mayShareAuditPacks } from '@/lib/audit-readiness/access';
import { badRequest, forbidden, notFound } from '@/lib/errors/types';
import {
    DORMANT_WITHOUT_MAKER,
    NAMES_SHOWN,
    STAYING_KINDS,
    STOPPING_KINDS,
    type LeaverAccessGroup,
    type LeaverAccessKind,
    type LeaverAccessPreview,
    type LeftBehind,
} from '@/lib/leaver-access/kinds';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { isOrgAdminTier } from '@/lib/org-roles';
import prisma from '@/lib/prisma';
import { tenantSystemUserId } from '@/lib/tenant-system-user';
import { assertCanManageMembers } from '../policies/admin.policies';
import { AccessReviewRepository } from '../repositories/AccessReviewRepository';
import type { OrgContext, RequestContext } from '../types';
import { leaverClientsWhere, staffAssignmentsWhere } from './firm-client-team';
import { readLeaverAccess, readStayingAccess } from './leaver-access';
import { fanOutWhere } from './org-provisioning';

/** How many memberships one preview reads. A larger selection is asked in parts. */
export const LEAVER_PREVIEW_MAX = 200;
/** How many things left behind the list shows, the oldest first. */
export const LEFT_BEHIND_MAX = 200;

interface Leaving {
    readonly tenantId: string;
    readonly userId: string;
    readonly role: string;
}

/** Whether this reader may be told the name of a thing of this kind. */
type MayName = (kind: LeaverAccessKind) => boolean;

const mayNameIn = (ctx: RequestContext): MayName => {
    const p = ctx.appPermissions;
    const agents = p.admin.agent_registry || p.admin.agent_registry_view;
    const without: Partial<Record<LeaverAccessKind, boolean>> = {
        AUDIT_PACK_LINK: !p.audits.view,
        SUPPLIER_LINK: !p.vendors.view,
        INVITATION: !p.admin.members,
        PEER_INVITATION: !agents,
        PEER_CREDENTIAL: !agents,
        HOST_CONSUMER: !agents,
        SCANNER_KEY: !agents,
        PROBER_KEY: !agents,
        APPROVER_KEY: !agents,
    };
    return (kind) => !without[kind];
};

const groupsOf = <K extends LeaverAccessKind>(kinds: readonly K[], rows: ReadonlyArray<{ kind: K; name: string | null }>, mayName: MayName): Array<LeaverAccessGroup<K>> =>
    kinds.flatMap((kind) => {
        const of = rows.filter((r) => r.kind === kind);
        if (of.length === 0) return [];
        const names = mayName(kind) ? of.flatMap((r) => (r.name ? [r.name] : [])).slice(0, NAMES_SHOWN) : [];
        return [{ kind, count: of.length, names }];
    });

/** What ending these memberships would do. */
async function previewOf(db: PrismaTx, leaving: readonly Leaving[], mayName: MayName): Promise<LeaverAccessPreview> {
    const now = new Date();
    const pair = (r: { tenantId: string; userId: string }) => `${r.tenantId}:${r.userId}`;
    const pairs = new Set(leaving.map(pair));
    // A directory sync token of an unrecorded maker is one of whoever ran the workspace.
    const ranIt = new Set(leaving.filter((m) => m.role === 'OWNER' || m.role === 'ADMIN').map((m) => m.tenantId));
    const scope = {
        tenantIds: [...new Set(leaving.map((m) => m.tenantId))],
        makers: { in: [...new Set(leaving.map((m) => m.userId))] },
    };
    const stops = (await readLeaverAccess(db, scope, now)).filter((r) => pairs.has(pair(r)));
    const staying = (await readStayingAccess(db, scope, now)).filter(({ userId, tenantId }) =>
        userId === null ? ranIt.has(tenantId) : pairs.has(pair({ tenantId, userId })),
    );
    return { people: leaving.length, stops: groupsOf(STOPPING_KINDS, stops, mayName), staying: groupsOf(STAYING_KINDS, staying, mayName) };
}

/** Members page: before one or several members are removed or deactivated. */
export async function previewMembersLeaving(ctx: RequestContext, membershipIds: readonly string[]): Promise<LeaverAccessPreview> {
    assertCanManageMembers(ctx);
    const ids = [...new Set(membershipIds)];
    if (ids.length === 0 || ids.length > LEAVER_PREVIEW_MAX) {
        throw badRequest(`Name between 1 and ${LEAVER_PREVIEW_MAX} members.`);
    }
    return runInTenantContext(ctx, async (db) => {
        const leaving = await db.tenantMembership.findMany({
            where: { tenantId: ctx.tenantId, id: { in: ids } },
            select: { tenantId: true, userId: true, role: true },
            take: LEAVER_PREVIEW_MAX,
        });
        return previewOf(db, leaving, mayNameIn(ctx));
    });
}

/** Access review: before a campaign closes, over the memberships its decisions would end. */
export async function previewAccessReviewClose(ctx: RequestContext, accessReviewId: string): Promise<LeaverAccessPreview> {
    if (!ctx.appPermissions.access_reviews.close) {
        throw forbidden('You do not have permission to close access reviews.');
    }
    return runInTenantContext(ctx, async (db) => {
        const review = await db.accessReview.findFirst({ where: { id: accessReviewId, tenantId: ctx.tenantId, deletedAt: null }, select: { scope: true } });
        if (!review) throw notFound('Access review not found');
        // Only a review of members ends a membership when it closes.
        const decisions = isMemberScope(review.scope) ? await AccessReviewRepository.getDecisionsForExecution(db, ctx, accessReviewId) : [];
        const leaving = decisions.flatMap((d) =>
            d.decision === 'REVOKE' && d.membership ? [{ tenantId: ctx.tenantId, userId: d.membership.userId, role: d.membership.role }] : [],
        );
        return previewOf(db, leaving, mayNameIn(ctx));
    });
}

/** What is about to be done to a member of the organization. */
export type OrgLeaverAct =
    | { readonly act: 'remove' | 'demote'; readonly userId: string }
    | { readonly act: 'unassign'; readonly userId: string; readonly tenantId: string };

/**
 * Organization page: before a member is removed, loses the organization's
 * administration, or is taken off a client. The memberships are read with the
 * where clauses those acts delete by, so this names what they will end.
 */
export async function previewOrgMemberLeaving(ctx: OrgContext, asked: OrgLeaverAct): Promise<LeaverAccessPreview> {
    if (!ctx.permissions.canManageMembers) {
        throw forbidden('You do not have permission to manage members of this organization');
    }
    const { organizationId, edition } = ctx;
    const { userId } = asked;
    return prisma.$transaction(async (tx) => {
        const member = await tx.orgMembership.findUnique({ where: { organizationId_userId: { organizationId, userId } }, select: { role: true } });
        if (!member) throw notFound('Org membership not found');
        const ending: Prisma.TenantMembershipWhereInput[] = [];
        if (asked.act === 'unassign') {
            ending.push({ ...staffAssignmentsWhere(organizationId, userId, edition), tenantId: asked.tenantId });
        } else {
            if (isOrgAdminTier(member.role)) ending.push(fanOutWhere(organizationId, userId));
            if (edition === 'AUDIT') ending.push(leaverClientsWhere(organizationId, userId));
            else if (asked.act === 'remove') ending.push(staffAssignmentsWhere(organizationId, userId, edition));
        }
        const leaving = await tx.tenantMembership.findMany({ where: { OR: ending }, select: { tenantId: true, userId: true, role: true } });
        return previewOf(tx, leaving, () => true);
    });
}

/** Kinds that hang on a module, listed only where the workspace still holds it. */
const MODULE_OF: Partial<Record<LeaverAccessKind, GrantedModuleId>> = { QUOTE_LINK: 'CRM', PUBLIC_LINK: 'PM', IMPORT_SOURCE: 'PM' };

/**
 * What people who are no active members any more still have here, the oldest
 * first. A link or a pending invitation that is refused without its maker is
 * left out: it does nothing, and this list is of what still works.
 */
export async function listLeftBehindAccess(ctx: RequestContext): Promise<LeftBehind> {
    assertCanManageMembers(ctx);
    return runInTenantContext(ctx, async (db) => {
        const members = await db.tenantMembership.findMany({ where: { tenantId: ctx.tenantId, status: 'ACTIVE' }, select: { userId: true } });
        // What a directory's own sync sent is the workspace's, and nobody left it.
        const scope = { tenantIds: [ctx.tenantId], makers: { notIn: [...members.map((m) => m.userId), tenantSystemUserId(ctx.tenantId)] } };
        const now = new Date();
        const rows = [...(await readLeaverAccess(db, scope, now)), ...(await readStayingAccess(db, scope, now))]
            .flatMap((r) => (r.userId === null || DORMANT_WITHOUT_MAKER.has(r.kind) ? [] : [{ ...r, userId: r.userId }]))
            .filter((r) => {
                const module = MODULE_OF[r.kind];
                return !module || (ctx.heldModules ?? []).includes(module);
            })
            .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
        const shown = rows.slice(0, LEFT_BEHIND_MAX);
        const makers = await db.user.findMany({
            where: { id: { in: [...new Set(shown.map((r) => r.userId))] } },
            select: { id: true, name: true, email: true },
        });
        const nameOf = new Map(makers.map((u) => [u.id, u.name ?? u.email]));
        const mayName = mayNameIn(ctx);
        const mayStop = mayStopHere(ctx);
        return {
            items: shown.map((r) => ({
                id: r.id,
                kind: r.kind,
                name: mayName(r.kind) ? r.name : null,
                madeBy: { id: r.userId, name: nameOf.get(r.userId) ?? null },
                createdAt: r.createdAt.toISOString(),
                lastUsedAt: r.lastUsedAt?.toISOString() ?? null,
                parentId: r.parentId ?? null,
                canStop: mayStop(r.kind),
            })),
            truncated: rows.length > shown.length,
        };
    });
}

/** The existing revoke acts the list offers, each as its own route decides it. The rest are stopped on their own page. */
const mayStopHere = (ctx: RequestContext): ((kind: LeaverAccessKind) => boolean) => {
    const p = ctx.appPermissions;
    const runsWorkspace = ctx.permissions.canAdmin;
    const here: Partial<Record<LeaverAccessKind, boolean>> = {
        API_KEY: p.admin.manage && runsWorkspace,
        AUDIT_PACK_LINK: mayShareAuditPacks(ctx.role) && p.audits.view,
        INVITATION: p.admin.members && runsWorkspace,
        SCIM_TOKEN: p.admin.scim,
        DEVICE_TOKEN: p.admin.manage,
        SUPPLIER_LINK: p.vendors.edit,
        HOST_CONSUMER: p.admin.agent_registry,
    };
    return (kind) => here[kind] ?? false;
};
