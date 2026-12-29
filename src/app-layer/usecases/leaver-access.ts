/**
 * WHAT SOMEBODY WHO LEAVES MADE ENDS WITH THEIR MEMBERSHIP (owner decisions,
 * 2026-12-29).
 *
 * An API key and a shared audit pack link go on working after the person who
 * made them has left: nothing at use reads the maker's membership. So the act
 * that ends the membership stops them, in its own transaction, through ONE
 * function on every path (`stopLeaverAccessInTx`). It stops the kinds in
 * `STOPPING_KINDS` and touches none of `STAYING_KINDS`, which serve the
 * workspace, a supplier or another system and are only warned about.
 *
 *   - DECIDED BY WHAT IS LEFT, never by a row that was deleted: whoever still
 *     has an ACTIVE membership of the workspace when the act is done keeps
 *     everything. A promotion in an organization deletes a membership and
 *     makes it again, and a manual membership outlives the fan-in.
 *   - FINAL. Nothing here is undone when the person is brought back, and the
 *     dialogs say so.
 *   - WHAT IS SHOWN IS WHAT IS DONE. `readLeaverAccess` is the one read: the
 *     preview words its answer and the act stops exactly its answer.
 *   - NOTHING IS MADE BEHIND ITS BACK. Whoever makes one of these holds their
 *     own membership first (`lockActiveMaker`); this locks it `FOR UPDATE`
 *     before it reads. So a key made at the same moment is read here, or is
 *     refused there.
 *   - NO CHECK AT USE. Keys of people who had left before this rule go on
 *     working until an administrator stops each one from the list
 *     (`usecases/leaver-access-views.ts`); a check at use would stop them all
 *     at once.
 *
 * Order in the transaction: the caller's locks and membership writes first,
 * ALL of them, then this once. A maker holds their membership and then takes
 * an invitation's row, so an act on several people that stopped one before it
 * ended the next could wait on a maker who waits on it.
 *
 * The caller records what was stopped: inside a workspace's own transaction
 * with `recordStoppedAccess`, and after the commit where the act is the
 * organization's (`recordStoppedAccessAcross`).
 * `tests/guards/ended-membership-clears-its-standing.test.ts` holds every file
 * that ends a membership to both.
 */
import type { Prisma } from '@prisma/client';

import { appendAuditEntry } from '@/lib/audit';
import { getAuditContext, runWithAuditContext } from '@/lib/audit-context';
import type { PrismaTx } from '@/lib/db-context';
import { STOPPING_KINDS, type LeaverAccessKind, type StayingKind, type StoppingKind } from '@/lib/leaver-access/kinds';
import { logger } from '@/lib/observability/logger';
import { buildSystemContext } from '../context-system';
import { logEvent } from '../events/audit';
import type { RequestContext } from '../types';
import { leaverAccessHooks } from './leaver-access-hooks';
import type { LeaverAccessRow, LeaverScope } from './leaver-access-types';
import { revokePendingInviteInTx } from './tenant-invites';

/** What one person made in one workspace that an act stopped, by id. */
export interface StoppedAccess {
    readonly tenantId: string;
    readonly userId: string;
    readonly stopped: ReadonlyArray<{ readonly kind: StoppingKind; readonly ids: readonly string[] }>;
}

/** Why something stopped, as its audit row says it. */
export type LeaverAct =
    | 'MEMBER_REMOVED'
    | 'MEMBER_DEACTIVATED'
    | 'DIRECTORY_SYNC'
    | 'ACCESS_REVIEW'
    | 'ORG_MEMBER_REMOVED'
    | 'ORG_ROLE_CHANGED'
    | 'TAKEN_OFF_CLIENT'
    | 'WORKSPACE_REMOVED';

type Reader<K extends LeaverAccessKind> = (db: PrismaTx, scope: LeaverScope, now: Date) => Promise<Array<LeaverAccessRow<K>>>;

const inScope = ({ tenantIds, makers }: LeaverScope) => ({ tenantId: { in: tenantIds }, by: makers });

const isEmpty = ({ tenantIds, makers }: LeaverScope) => tenantIds.length === 0 || (makers !== undefined && 'in' in makers && makers.in.length === 0);

/** Not revoked and not past its day: what still works, or would. */
const unexpired = (now: Date) => ({ revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] });

// No read below is capped: an act stops everything it finds, and a dialog
// that counted part of it would be wrong. One person's keys and links are few.

const readApiKeys: Reader<'API_KEY'> = async (db, scope, now) => {
    const { tenantId, by } = inScope(scope);
    const rows = await db.tenantApiKey.findMany({
        where: { tenantId, createdById: by, ...unexpired(now) },
        select: { id: true, tenantId: true, createdById: true, name: true, createdAt: true, lastUsedAt: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map(({ createdById, ...r }) => ({ ...r, kind: 'API_KEY', userId: createdById }));
};

const readShares: Reader<'AUDIT_PACK_LINK'> = async (db, scope, now) => {
    const { tenantId, by } = inScope(scope);
    const rows = await db.auditPackShare.findMany({
        where: { tenantId, createdByUserId: by, ...unexpired(now) },
        select: { id: true, tenantId: true, createdByUserId: true, auditPackId: true, pack: { select: { name: true } }, createdAt: true, lastOpenedAt: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((r) => ({
        kind: 'AUDIT_PACK_LINK', id: r.id, tenantId: r.tenantId, userId: r.createdByUserId, name: r.pack.name,
        createdAt: r.createdAt, lastUsedAt: r.lastOpenedAt, parentId: r.auditPackId,
    }));
};

const readInvitations: Reader<'INVITATION'> = async (db, scope, now) => {
    const { tenantId, by } = inScope(scope);
    const rows = await db.tenantInvite.findMany({
        where: { tenantId, invitedById: by, acceptedAt: null, revokedAt: null, expiresAt: { gt: now } },
        select: { id: true, tenantId: true, invitedById: true, email: true, createdAt: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((r) => ({ kind: 'INVITATION', id: r.id, tenantId: r.tenantId, userId: r.invitedById, name: r.email, createdAt: r.createdAt, lastUsedAt: null }));
};

const readPeerInvitations: Reader<'PEER_INVITATION'> = async (db, scope, now) => {
    const { tenantId, by } = inScope(scope);
    const rows = await db.peerInvitation.findMany({
        where: { tenantId, createdByUserId: by, status: 'PENDING', expiresAt: { gt: now } },
        select: { id: true, tenantId: true, createdByUserId: true, codePrefix: true, createdAt: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((r) => ({ kind: 'PEER_INVITATION', id: r.id, tenantId: r.tenantId, userId: r.createdByUserId, name: r.codePrefix, createdAt: r.createdAt, lastUsedAt: null }));
};

/** Everything that stops, for these people in these workspaces. The one read behind the preview and the act. */
export async function readLeaverAccess(db: PrismaTx, scope: LeaverScope, now: Date): Promise<Array<LeaverAccessRow<StoppingKind>>> {
    if (isEmpty(scope)) return [];
    const rows: Array<LeaverAccessRow<StoppingKind>> = [
        ...(await readApiKeys(db, scope, now)),
        ...(await readShares(db, scope, now)),
        ...(await readInvitations(db, scope, now)),
        ...(await readPeerInvitations(db, scope, now)),
    ];
    for (const hook of leaverAccessHooks()) rows.push(...(await hook.read(db, scope, now)));
    return rows;
}

/**
 * What goes on without its maker, for the warnings. `userId` is null for a
 * directory sync token made before its maker was recorded, read when somebody
 * is asked about by name: a caller shows it only of whoever could have made it.
 */
export async function readStayingAccess(
    db: PrismaTx,
    scope: LeaverScope,
    now: Date,
): Promise<Array<Omit<LeaverAccessRow<StayingKind>, 'userId'> & { userId: string | null }>> {
    if (isEmpty(scope)) return [];
    const { tenantId, by } = inScope(scope);
    const createdByUserId = by;
    const orderBy = [{ createdAt: 'asc' as const }, { id: 'asc' as const }];
    const made = { id: true, tenantId: true, createdByUserId: true, createdAt: true } as const;
    const scim = await db.tenantScimToken.findMany({
        where: { tenantId, revokedAt: null, ...(by && 'in' in by ? { OR: [{ createdByUserId: by }, { createdByUserId: null }] } : { createdByUserId: by }) },
        select: { ...made, label: true, lastUsedAt: true },
        orderBy,
    });
    const devices = await db.tenantDeviceToken.findMany({
        where: { tenantId, createdById: by, ...unexpired(now) },
        select: { id: true, tenantId: true, createdById: true, name: true, createdAt: true, lastUsedAt: true },
        orderBy,
    });
    const suppliers = await db.vendorAssessment.findMany({
        where: {
            tenantId,
            sentByUserId: by ?? { not: null },
            externalAccessTokenHash: { not: null },
            revokedAt: null,
            status: { in: ['SENT', 'IN_PROGRESS'] },
            OR: [{ externalAccessTokenExpiresAt: null }, { externalAccessTokenExpiresAt: { gt: now } }],
        },
        select: { id: true, tenantId: true, sentByUserId: true, sentAt: true, createdAt: true, vendor: { select: { name: true } } },
        orderBy,
    });
    const peers = await db.peerAgentInboundCredential.findMany({
        where: { tenantId, createdByUserId, revokedAt: null },
        select: { ...made, peer: { select: { name: true } } },
        orderBy,
    });
    const hosts = await db.hostConsumer.findMany({ where: { tenantId, createdByUserId, revokedAt: null }, select: { ...made, name: true }, orderBy });
    const signer = { ...made, agent: { select: { name: true } } } as const;
    const scanners = await db.agentHarnessScannerKey.findMany({ where: { tenantId, createdByUserId, revokedAt: null }, select: signer, orderBy });
    const probers = await db.agentProberKey.findMany({ where: { tenantId, createdByUserId, revokedAt: null }, select: signer, orderBy });
    const approvers = await db.probeApproverKey.findMany({ where: { tenantId, createdByUserId, revokedAt: null }, select: { ...made, label: true }, orderBy });

    const row = <K extends StayingKind>(
        kind: K,
        r: { id: string; tenantId: string; createdAt: Date },
        userId: string | null,
        name: string,
        lastUsedAt: Date | null = null,
    ) => ({ kind, id: r.id, tenantId: r.tenantId, userId, name, createdAt: r.createdAt, lastUsedAt });
    return [
        ...scim.map((r) => row('SCIM_TOKEN', r, r.createdByUserId, r.label, r.lastUsedAt)),
        ...devices.map((r) => row('DEVICE_TOKEN', r, r.createdById, r.name, r.lastUsedAt)),
        ...suppliers.map((r) => row('SUPPLIER_LINK', { ...r, createdAt: r.sentAt ?? r.createdAt }, r.sentByUserId, r.vendor.name)),
        ...peers.map((r) => row('PEER_CREDENTIAL', r, r.createdByUserId, r.peer.name)),
        ...hosts.map((r) => row('HOST_CONSUMER', r, r.createdByUserId, r.name)),
        ...scanners.map((r) => row('SCANNER_KEY', r, r.createdByUserId, r.agent.name)),
        ...probers.map((r) => row('PROBER_KEY', r, r.createdByUserId, r.agent.name)),
        ...approvers.map((r) => row('APPROVER_KEY', r, r.createdByUserId, r.label)),
    ];
}

const pairOf = (r: { tenantId: string; userId: string }) => `${r.tenantId}:${r.userId}`;

/**
 * Who of the scope has no ACTIVE membership now. Their rows are locked for the
 * rest of the transaction, in one order, so whoever is making something under
 * one of them is waited for, and is seen by the read that follows.
 */
async function whoHasLeft(db: PrismaTx, tenantIds: readonly string[], userIds: readonly string[]): Promise<Set<string>> {
    const rows = await db.$queryRawUnsafe<Array<{ tenantId: string; userId: string; status: string }>>(
        `SELECT "tenantId", "userId", "status"::text AS "status" FROM "TenantMembership"
          WHERE "tenantId" = ANY($1::text[]) AND "userId" = ANY($2::text[])
          ORDER BY "tenantId", "userId" FOR UPDATE`,
        [...tenantIds],
        [...userIds],
    );
    const active = new Set(rows.filter((r) => r.status === 'ACTIVE').map(pairOf));
    return new Set(tenantIds.flatMap((tenantId) => userIds.map((userId) => pairOf({ tenantId, userId }))).filter((pair) => !active.has(pair)));
}

/** Whether the person is an active member now, their membership held until the transaction ends. */
export async function isActiveMemberLocked(db: PrismaTx, tenantId: string, userId: string): Promise<boolean> {
    return (await whoHasLeft(db, [tenantId], [userId])).size === 0;
}

/**
 * Stop what these people made in these workspaces, for whoever of them is no
 * active member any more. Once, after every membership write of the act.
 *
 * Without `userIds` the whole workspace has ended, and everything in it stops,
 * whoever made it.
 */
export async function stopLeaverAccessInTx(
    db: PrismaTx,
    actor: Pick<RequestContext, 'userId' | 'requestId' | 'actorType'>,
    scope: { readonly tenantIds: readonly string[]; readonly userIds?: readonly string[] },
): Promise<StoppedAccess[]> {
    const tenantIds = [...new Set(scope.tenantIds)];
    const userIds = scope.userIds && [...new Set(scope.userIds)];
    if (tenantIds.length === 0 || userIds?.length === 0) return [];
    const left = userIds && (await whoHasLeft(db, tenantIds, userIds));
    if (left?.size === 0) return [];

    const now = new Date();
    const rows = (await readLeaverAccess(db, { tenantIds, makers: userIds && { in: userIds } }, now)).filter((r) => !left || left.has(pairOf(r)));
    const stopped = new Map<string, { tenantId: string; userId: string; byKind: Map<StoppingKind, string[]> }>();
    for (const tenantId of tenantIds) {
        const here = rows.filter((r) => r.tenantId === tenantId);
        if (here.length === 0) continue;
        const stop = () => stopRows(db, actor, tenantId, here, now);
        // An act of the organization has no workspace of its own: each write is this one's.
        const done = getAuditContext()?.tenantId === tenantId ? await stop() : await runWithAuditContext({ tenantId, actorUserId: actor.userId, requestId: actor.requestId, source: 'system' }, stop);
        for (const r of here) {
            if (!done.has(r.id)) continue;
            const person = stopped.get(pairOf(r)) ?? { tenantId, userId: r.userId, byKind: new Map() };
            person.byKind.set(r.kind, [...(person.byKind.get(r.kind) ?? []), r.id]);
            stopped.set(pairOf(r), person);
        }
    }
    return [...stopped.values()].map(({ tenantId, userId, byKind }) => ({
        tenantId,
        userId,
        stopped: STOPPING_KINDS.flatMap((kind) => (byKind.has(kind) ? [{ kind, ids: byKind.get(kind)! }] : [])),
    }));
}

/** Stop the rows of one workspace; answers with the ids that this stopped. A colleague who has just taken one over keeps it. */
async function stopRows(
    db: PrismaTx,
    actor: Pick<RequestContext, 'userId' | 'requestId' | 'actorType'>,
    tenantId: string,
    rows: ReadonlyArray<LeaverAccessRow<StoppingKind>>,
    now: Date,
): Promise<Set<string>> {
    const of = (kind: StoppingKind) => rows.filter((r) => r.kind === kind);
    const live = (kind: StoppingKind) => ({ id: { in: of(kind).map((r) => r.id) }, tenantId, revokedAt: null });
    const done: Array<{ id: string }> = [];
    if (of('API_KEY').length > 0) {
        done.push(...(await db.tenantApiKey.updateManyAndReturn({ where: live('API_KEY'), data: { revokedAt: now }, select: { id: true } })));
    }
    if (of('AUDIT_PACK_LINK').length > 0) {
        done.push(...(await db.auditPackShare.updateManyAndReturn({ where: live('AUDIT_PACK_LINK'), data: { revokedAt: now }, select: { id: true } })));
    }
    if (of('PEER_INVITATION').length > 0) {
        const data = { status: 'REVOKED', revokedAt: now, revokedByUserId: actor.userId } satisfies Prisma.PeerInvitationUncheckedUpdateManyInput;
        done.push(...(await db.peerInvitation.updateManyAndReturn({ where: { ...live('PEER_INVITATION'), status: 'PENDING' }, data, select: { id: true } })));
    }
    for (const invite of of('INVITATION')) {
        // One at a time: each hands back the module seat it reserved.
        if (await revokePendingInviteInTx(db, tenantId, invite.id, now, invite.userId)) done.push({ id: invite.id });
    }
    const system = { ...buildSystemContext({ tenantId, job: 'membership-end', requestId: actor.requestId }), userId: actor.userId, actorType: actor.actorType };
    for (const hook of leaverAccessHooks()) {
        const theirs = rows.filter((r) => hook.kinds.includes(r.kind));
        if (theirs.length > 0) done.push(...(await hook.stop(db, system, theirs, now)).map((id) => ({ id })));
    }
    return new Set(done.map((r) => r.id));
}

const entryOf = (act: LeaverAct, { userId, stopped }: StoppedAccess) => ({
    entity: 'User',
    entityId: userId,
    action: 'MEMBER_KEYS_AND_LINKS_STOPPED',
    details: 'Stopped the keys and links a member who left had made',
    // The person and everything stopped by id only (#5950).
    detailsJson: { category: 'access' as const, event: 'member_keys_and_links_stopped', because: act, targetUserId: userId, stopped },
});

/** One entry per person, naming each thing by its id. Inside a workspace's own transaction, after the writes. */
export async function recordStoppedAccess(db: PrismaTx, ctx: RequestContext, act: LeaverAct, stopped: readonly StoppedAccess[]): Promise<void> {
    for (const person of stopped) {
        const { entity, entityId, ...entry } = entryOf(act, person);
        await logEvent(db, ctx, { ...entry, entityType: entity, entityId });
    }
}

/**
 * The same for an act that is not one workspace's request: the organization's,
 * after its commit, or a directory's. A failure is logged: the act stands.
 */
export async function recordStoppedAccessAcross(
    actor: { userId: string | null; actorType: 'USER' | 'SCIM'; requestId?: string },
    act: LeaverAct,
    stopped: readonly StoppedAccess[],
): Promise<void> {
    for (const person of stopped) {
        await appendAuditEntry({ tenantId: person.tenantId, ...actor, ...entryOf(act, person) }).catch((err: unknown) => {
            logger.warn('leaver-access.audit_emit_failed', {
                component: 'leaver-access',
                tenantId: person.tenantId,
                error: err instanceof Error ? err.message : String(err),
            });
        });
    }
}
