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
 *   - WHAT IS SHOWN IS WHAT IS DONE. Each kind is ONE source (`leaverAccessSources`): its
 *     count, its rows and its stop share one where clause, which names the
 *     maker. A preview words the count and the first rows; the act stops by
 *     the maker.
 *   - NEVER BY A LIST OF IDS. How many there are is the leaver's to decide, and
 *     somebody with forty thousand links must not be somebody nobody can
 *     remove. So nothing reads them all, and each kind is one statement a
 *     workspace. It is also what keeps a colleague's: whoever invites an
 *     address again takes the invitation over, and the statement asks for its
 *     sender in the row it writes.
 *   - NOTHING IS MADE BEHIND ITS BACK. Whoever makes one of these holds their
 *     own membership first (`lockActiveMaker`); this locks it `FOR UPDATE`
 *     before it reads. So a key made at the same moment is counted here, or is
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
import { STOPPING_KINDS, type StoppingKind } from '@/lib/leaver-access/kinds';
import { logger } from '@/lib/observability/logger';
import { buildSystemContext } from '../context-system';
import { logEvent } from '../events/audit';
import type { RequestContext } from '../types';
import { handOverLeaversPapersInTx } from './company-papers-tasks';
import { leaverAccessHooks } from './leaver-access-hooks';
import type { LeaverAccessCount, LeaverAccessRow, LeaverAccessSource, LeaverScope } from './leaver-access-types';
import { sentPeerInvitations } from './peer-invitations';
import { sentInvitations } from './tenant-invites';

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

/** Not revoked and not past its day: what still works, or would. */
const unexpired = (now: Date) => ({ revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] });

/** In use before unused, then the oldest: what a cut leaves out is what nobody would miss. */
const IN_USE_FIRST = { sort: 'desc', nulls: 'last' } as const;
const OLDEST = [{ createdAt: 'asc' as const }, { id: 'asc' as const }];

const keysOf = ({ tenantIds, makers }: LeaverScope, now: Date) =>
    ({ tenantId: { in: tenantIds }, createdById: makers, ...unexpired(now) }) satisfies Prisma.TenantApiKeyWhereInput;
const sharesOf = ({ tenantIds, makers }: LeaverScope, now: Date) =>
    ({ tenantId: { in: tenantIds }, createdByUserId: makers, ...unexpired(now) }) satisfies Prisma.AuditPackShareWhereInput;

const API_KEY: LeaverAccessSource = {
    count: async (db, scope, now) =>
        (await db.tenantApiKey.groupBy({ by: ['tenantId', 'createdById'], where: keysOf(scope, now), _count: true })).map((r) => ({
            tenantId: r.tenantId, userId: r.createdById, count: r._count,
        })),
    read: async (db, scope, now, take) =>
        (await db.tenantApiKey.findMany({
            where: keysOf(scope, now),
            select: { id: true, tenantId: true, createdById: true, name: true, keyPrefix: true, createdAt: true, lastUsedAt: true },
            orderBy: [{ lastUsedAt: IN_USE_FIRST }, ...OLDEST],
            take,
        })).map(({ createdById, keyPrefix, ...r }) => ({ ...r, userId: createdById, hint: keyPrefix })),
    stop: async (db, { tenantId }, makers, now) =>
        (await db.tenantApiKey.updateManyAndReturn({
            where: keysOf({ tenantIds: [tenantId], makers: { in: makers } }, now),
            data: { revokedAt: now },
            select: { id: true, createdById: true },
        })).map((r) => ({ id: r.id, userId: r.createdById })),
};

const AUDIT_PACK_LINK: LeaverAccessSource = {
    count: async (db, scope, now) =>
        (await db.auditPackShare.groupBy({ by: ['tenantId', 'createdByUserId'], where: sharesOf(scope, now), _count: true })).map((r) => ({
            tenantId: r.tenantId, userId: r.createdByUserId, count: r._count,
        })),
    read: async (db, scope, now, take) =>
        (await db.auditPackShare.findMany({
            where: sharesOf(scope, now),
            select: { id: true, tenantId: true, createdByUserId: true, auditPackId: true, pack: { select: { name: true } }, createdAt: true, lastOpenedAt: true },
            orderBy: [{ lastOpenedAt: IN_USE_FIRST }, ...OLDEST],
            take,
        })).map((r) => ({
            id: r.id, tenantId: r.tenantId, userId: r.createdByUserId, name: r.pack.name, createdAt: r.createdAt, lastUsedAt: r.lastOpenedAt, parentId: r.auditPackId,
        })),
    stop: async (db, { tenantId }, makers, now) =>
        (await db.auditPackShare.updateManyAndReturn({
            where: sharesOf({ tenantIds: [tenantId], makers: { in: makers } }, now),
            data: { revokedAt: now },
            select: { id: true, createdByUserId: true },
        })).map((r) => ({ id: r.id, userId: r.createdByUserId })),
};

/** Where each kind that stops is counted, read and stopped. A module's own are its hook's. */
export const leaverAccessSources = (): Readonly<Record<StoppingKind, LeaverAccessSource>> => ({
    API_KEY,
    AUDIT_PACK_LINK,
    INVITATION: sentInvitations,
    PEER_INVITATION: sentPeerInvitations,
    ...leaverAccessHooks(),
});

/** A scope that names nobody, or no workspace: nothing is asked for it. */
const isEmpty = ({ tenantIds, makers }: LeaverScope) => tenantIds.length === 0 || (makers !== undefined && 'in' in makers && makers.in.length === 0);

/** How many of each kind these people made in these workspaces, by person and workspace: what an act would stop. */
export async function countLeaverAccess(db: PrismaTx, scope: LeaverScope, now: Date): Promise<Array<LeaverAccessCount & { kind: StoppingKind }>> {
    if (isEmpty(scope)) return [];
    const sources = leaverAccessSources();
    const counts: Array<LeaverAccessCount & { kind: StoppingKind }> = [];
    for (const kind of STOPPING_KINDS) counts.push(...(await sources[kind].count(db, scope, now)).map((c) => ({ ...c, kind })));
    return counts;
}

/** The first `take` of each of these kinds, those in use first. */
export async function readLeaverAccess(
    db: PrismaTx,
    scope: LeaverScope,
    now: Date,
    { kinds, take }: { kinds: readonly StoppingKind[]; take: number },
): Promise<LeaverAccessRow[]> {
    if (isEmpty(scope)) return [];
    const sources = leaverAccessSources();
    const rows: LeaverAccessRow[] = [];
    for (const kind of kinds) rows.push(...(await sources[kind].read(db, scope, now, take)).map((r) => ({ ...r, kind })));
    return rows;
}

const pairOf = (r: { tenantId: string; userId: string }) => `${r.tenantId}:${r.userId}`;

/**
 * Who of the scope has no ACTIVE membership now. Their rows are locked for the
 * rest of the transaction, in one order, so whoever is making something under
 * one of them, or bringing them back, is waited for, and what they committed is
 * what the count that follows reads. An act that has just written the
 * membership holds it already.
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
    // What they were to DO goes to somebody, where what they MADE stops: their
    // company papers (Inflect Business P38). A workspace that ended has nobody.
    if (left && userIds) {
        await handOverLeaversPapersInTx(db, actor, tenantIds.flatMap((tenantId) => userIds.map((userId) => ({ tenantId, userId }))).filter((p) => left.has(pairOf(p))));
    }

    const now = new Date();
    const counts = (await countLeaverAccess(db, { tenantIds, makers: userIds && { in: userIds } }, now)).filter((r) => !left || left.has(pairOf(r)));
    const stopped = new Map<string, { tenantId: string; userId: string; byKind: Map<StoppingKind, string[]> }>();
    for (const tenantId of tenantIds) {
        const here = counts.filter((r) => r.tenantId === tenantId);
        if (here.length === 0) continue;
        const stop = () => stopHere(db, actor, tenantId, here, now);
        // An act of the organization has no workspace of its own: each write is this one's.
        const done = getAuditContext()?.tenantId === tenantId ? await stop() : await runWithAuditContext({ tenantId, actorUserId: actor.userId, requestId: actor.requestId, source: 'system' }, stop);
        for (const { kind, id, userId } of done) {
            const person = stopped.get(pairOf({ tenantId, userId })) ?? { tenantId, userId, byKind: new Map() };
            const ids = person.byKind.get(kind);
            if (ids) ids.push(id);
            else person.byKind.set(kind, [id]);
            stopped.set(pairOf(person), person);
        }
    }
    return [...stopped.values()].map(({ tenantId, userId, byKind }) => ({
        tenantId,
        userId,
        stopped: STOPPING_KINDS.flatMap((kind) => (byKind.has(kind) ? [{ kind, ids: byKind.get(kind)! }] : [])),
    }));
}

/** Stop what the people counted made in one workspace: one statement a kind, by its maker. Answers what this stopped. */
async function stopHere(
    db: PrismaTx,
    actor: Pick<RequestContext, 'userId' | 'requestId' | 'actorType'>,
    tenantId: string,
    counts: ReadonlyArray<LeaverAccessCount & { kind: StoppingKind }>,
    now: Date,
): Promise<Array<{ kind: StoppingKind; id: string; userId: string }>> {
    const ctx = { ...buildSystemContext({ tenantId, job: 'membership-end', requestId: actor.requestId }), userId: actor.userId, actorType: actor.actorType };
    const sources = leaverAccessSources();
    const done: Array<{ kind: StoppingKind; id: string; userId: string }> = [];
    for (const kind of STOPPING_KINDS) {
        const makers = counts.filter((r) => r.kind === kind).map((r) => r.userId);
        if (makers.length === 0) continue;
        for (const row of await sources[kind].stop(db, ctx, makers, now)) done.push({ ...row, kind });
    }
    return done;
}

/** What stopped, as the audit log's own page can say it: how many of each kind, and nobody's name. */
const WORDS: Record<StoppingKind, readonly [one: string, many: string]> = {
    API_KEY: ['API key', 'API keys'],
    AUDIT_PACK_LINK: ['shared audit pack link', 'shared audit pack links'],
    INVITATION: ['open invitation', 'open invitations'],
    PEER_INVITATION: ["invitation to another workspace's agent", "invitations to other workspaces' agents"],
    QUOTE_LINK: ['link to a quote', 'links to quotes'],
    PUBLIC_LINK: ['public link to a project or page', 'public links to projects or pages'],
    IMPORT_SOURCE: ['import connection', 'import connections'],
};
function sentenceOf(stopped: StoppedAccess['stopped']): string {
    const parts = stopped.map(({ kind, ids }) => `${ids.length} ${WORDS[kind][ids.length === 1 ? 0 : 1]}`);
    const last = parts.pop();
    return `Stopped ${parts.length > 0 ? `${parts.join(', ')} and ${last}` : last} of a member who left`;
}

const entryOf = (act: LeaverAct, { userId, stopped }: StoppedAccess) => ({
    entity: 'User',
    entityId: userId,
    action: 'MEMBER_KEYS_AND_LINKS_STOPPED',
    details: sentenceOf(stopped),
    // The person and everything stopped by id only (#5950).
    detailsJson: { category: 'access' as const, event: 'member_keys_and_links_stopped', because: act, targetUserId: userId, stopped },
});

/** One entry per person, naming each thing by its id. Inside a workspace's own transaction, after the writes. */
export async function recordStoppedAccess(db: PrismaTx, ctx: RequestContext, act: LeaverAct, stopped: readonly StoppedAccess[]): Promise<void> {
    for (const person of stopped) {
        const { entity, detailsJson, ...entry } = entryOf(act, person);
        await logEvent(db, ctx, { ...entry, entityType: entity, detailsJson });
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
