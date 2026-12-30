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
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { isMemberScope } from '@/lib/access-review/scope';
import { mayShareAuditPacks } from '@/lib/audit-readiness/access';
import { badRequest, forbidden, notFound } from '@/lib/errors/types';
import {
    LEFT_BEHIND_ORDER,
    LISTED_MAX,
    STAYING_KINDS,
    STOPPING_KINDS,
    type LeaverAccessGroup,
    type LeaverAccessItem,
    type LeaverAccessKind,
    type LeaverAccessPreview,
    type LeftBehind,
    type StayingKind,
    type StoppingKind,
} from '@/lib/leaver-access/kinds';
import type { MemberLeaverAct } from '@/lib/leaver-access/preview';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { isOwnerManagedRole } from '@/lib/roles';
import { tenantSystemUserId } from '@/lib/tenant-system-user';
import { assertCanManageMembers } from '../policies/admin.policies';
import { AccessReviewRepository } from '../repositories/AccessReviewRepository';
import type { RequestContext } from '../types';
import { countLeaverAccess, readLeaverAccess } from './leaver-access';
import { countStayingAccess, readStayingAccess } from './leaver-access-staying';
import type { LeaverAccessRow } from './leaver-access-types';

/** How many memberships one preview reads. A larger selection is asked in parts. */
export const LEAVER_PREVIEW_MAX = 200;
/** How many things left behind the list shows, in the order of `LEFT_BEHIND_ORDER`. */
export const LEFT_BEHIND_MAX = 200;

export interface Leaving {
    readonly tenantId: string;
    readonly userId: string;
    readonly role: string;
}

/** Whether this reader may be told the name of a thing of this kind, in this workspace. */
type MayName = (kind: LeaverAccessKind, tenantId: string) => boolean;

const mayNameIn = (ctx: RequestContext): MayName => {
    const p = ctx.appPermissions;
    const agents = p.admin.agent_registry || p.admin.agent_registry_view;
    const without: Partial<Record<LeaverAccessKind, boolean>> = {
        API_KEY: !p.admin.manage,
        DEVICE_TOKEN: !p.admin.manage,
        SCIM_TOKEN: !p.admin.scim,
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

interface Told {
    readonly mayName: MayName;
    /** What each workspace is called, where the dialog is about more than one. */
    readonly workspaceNames?: ReadonlyMap<string, string>;
    readonly skipped?: number;
}

/** What a dialog is told of each. Nothing, where that would be nothing a reader could tell it by. */
const itemsOf = (rows: readonly LeaverAccessRow[], { mayName, workspaceNames }: Told): LeaverAccessItem[] =>
    rows.flatMap((r) => {
        const named = mayName(r.kind, r.tenantId);
        const item = {
            name: named ? r.name : null,
            hint: named ? (r.hint ?? null) : null,
            workspace: workspaceNames?.get(r.tenantId) ?? null,
            lastUsedAt: r.lastUsedAt?.toISOString() ?? null,
            makerUnknown: r.userId === null,
        };
        return item.name === null && item.workspace === null && !item.makerUnknown ? [] : [item];
    });

/**
 * What ending these memberships would do: several people's of one workspace, or
 * one person's of several. The organization's own preview is
 * `previewOrgMemberLeaving` (`org-members.ts`).
 *
 * How many is counted by the database and only the first are read: how many
 * things a person made is theirs to decide.
 */
export async function previewOf(db: PrismaTx, leaving: readonly Leaving[], told: Told): Promise<LeaverAccessPreview> {
    const now = new Date();
    const scope = {
        tenantIds: [...new Set(leaving.map((m) => m.tenantId))],
        makers: { in: [...new Set(leaving.map((m) => m.userId))] },
        // A directory sync token of an unrecorded maker is one of whoever ran the workspace.
        unrecordedIn: [...new Set(leaving.filter((m) => m.role === 'OWNER' || m.role === 'ADMIN').map((m) => m.tenantId))],
    };
    const counted = await countLeaverAccess(db, scope, now);
    const made = STOPPING_KINDS.flatMap((kind) => {
        const count = counted.reduce((sum, c) => (c.kind === kind ? sum + c.count : sum), 0);
        return count > 0 ? [{ kind, count }] : [];
    });
    const rows = await readLeaverAccess(db, scope, now, { kinds: made.map((m) => m.kind), take: LISTED_MAX });
    const stops = made.map(({ kind, count }) => ({ kind, count, items: itemsOf(rows.filter((r) => r.kind === kind), told) }));

    const staying: Array<LeaverAccessGroup<StayingKind>> = [];
    for (const kind of leaving.length > 0 ? STAYING_KINDS : []) {
        const count = await countStayingAccess(db, kind, scope, now);
        if (count > 0) staying.push({ kind, count, items: itemsOf(await readStayingAccess(db, kind, scope, now, LISTED_MAX), told) });
    }
    return { people: leaving.length, skipped: told.skipped ?? 0, stops, staying };
}

/**
 * Members page: before one or several members are removed or deactivated. Whom
 * the act will refuse is left out, with everything they made, and counted: a
 * selection of everybody holds the reader too.
 */
export async function previewMembersLeaving(ctx: RequestContext, act: MemberLeaverAct, membershipIds: readonly string[]): Promise<LeaverAccessPreview> {
    assertCanManageMembers(ctx);
    const ids = [...new Set(membershipIds)];
    if (ids.length === 0 || ids.length > LEAVER_PREVIEW_MAX) {
        throw badRequest(`Name between 1 and ${LEAVER_PREVIEW_MAX} members.`);
    }
    return runInTenantContext(ctx, async (db) => {
        const chosen = await db.tenantMembership.findMany({
            where: { tenantId: ctx.tenantId, id: { in: ids } },
            select: { tenantId: true, userId: true, role: true, status: true },
            take: LEAVER_PREVIEW_MAX,
        });
        const leaving = chosen.filter(
            (m) =>
                m.userId !== ctx.userId &&
                (act === 'remove' || m.status === 'ACTIVE') &&
                (!isOwnerManagedRole(m.role) || ctx.appPermissions.admin.owner_management),
        );
        return previewOf(db, leaving, { mayName: mayNameIn(ctx), skipped: chosen.length - leaving.length });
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
        return previewOf(db, leaving, { mayName: mayNameIn(ctx) });
    });
}

const isStopping = (kind: LeaverAccessKind): kind is StoppingKind => (STOPPING_KINDS as readonly string[]).includes(kind);

/** Kinds that hang on a module, listed only where the workspace still holds it. */
const MODULE_OF: Partial<Record<LeaverAccessKind, GrantedModuleId>> = { PUBLIC_LINK: 'PM', IMPORT_SOURCE: 'PM' };

/**
 * What people who are no active members any more still have here, what the
 * owner's decision 5 is about first (`LEFT_BEHIND_ORDER`). A link or a pending
 * invitation that is refused without its maker is left out: it does nothing,
 * and this list is of what still works.
 */
export async function listLeftBehindAccess(ctx: RequestContext): Promise<LeftBehind> {
    assertCanManageMembers(ctx);
    return runInTenantContext(ctx, async (db) => {
        const members = await db.tenantMembership.findMany({ where: { tenantId: ctx.tenantId, status: 'ACTIVE' }, select: { userId: true } });
        // What a directory's own sync sent is the workspace's, and nobody left it.
        const scope = { tenantIds: [ctx.tenantId], makers: { notIn: [...members.map((m) => m.userId), tenantSystemUserId(ctx.tenantId)] } };
        const now = new Date();
        const rows: Array<LeaverAccessRow & { userId: string }> = [];
        for (const kind of LEFT_BEHIND_ORDER) {
            const held = MODULE_OF[kind];
            if (held && !(ctx.heldModules ?? []).includes(held)) continue;
            // One past the most the list shows, so that a cut is known.
            const take = LEFT_BEHIND_MAX + 1 - rows.length;
            if (take <= 0) break;
            const found = isStopping(kind)
                ? await readLeaverAccess(db, scope, now, { kinds: [kind], take })
                : await readStayingAccess(db, kind, scope, now, take);
            rows.push(...found.flatMap((r) => (r.userId === null ? [] : [{ ...r, userId: r.userId }])));
        }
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
                name: mayName(r.kind, r.tenantId) ? r.name : null,
                hint: mayName(r.kind, r.tenantId) ? (r.hint ?? null) : null,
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

/** Whether the reader may act on one from the list: revoke it as its own route decides, or replace a directory sync token. The rest are stopped on their own page. */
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
