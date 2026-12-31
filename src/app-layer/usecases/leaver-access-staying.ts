/**
 * What goes on working after whoever made it has left, and is only warned about
 * (owner decision 2026-12-29, 2 to 4): it serves the workspace, a supplier or
 * another system. `usecases/leaver-access.ts` stops none of it; the dialogs
 * name it, and the Members page lists it, so that a colleague replaces or
 * stops it.
 */
import type { Prisma } from '@prisma/client';

import type { PrismaTx } from '@/lib/db-context';
import type { StayingKind } from '@/lib/leaver-access/kinds';
import type { LeaverAccessRow, LeaverScope } from './leaver-access-types';

export interface StayingScope extends LeaverScope {
    /** Workspaces where a directory sync token whose maker was not recorded is one of the leaver's to show: they could have made it. */
    readonly unrecordedIn?: string[];
}

interface StayingSource {
    count(db: PrismaTx, scope: StayingScope, now: Date): Promise<number>;
    read(db: PrismaTx, scope: StayingScope, now: Date, take: number): Promise<Array<Omit<LeaverAccessRow, 'kind'>>>;
}

const OLDEST = [{ createdAt: 'asc' as const }, { id: 'asc' as const }];
const IN_USE_FIRST = [{ lastUsedAt: { sort: 'desc' as const, nulls: 'last' as const } }, ...OLDEST];

const scimOf = ({ tenantIds, makers, unrecordedIn }: StayingScope) =>
    ({
        revokedAt: null,
        OR: [
            { tenantId: { in: tenantIds }, createdByUserId: makers ?? { not: null } },
            ...(unrecordedIn?.length ? [{ tenantId: { in: unrecordedIn }, createdByUserId: null }] : []),
        ],
    }) satisfies Prisma.TenantScimTokenWhereInput;
const devicesOf = ({ tenantIds, makers }: StayingScope, now: Date) =>
    ({ tenantId: { in: tenantIds }, createdById: makers, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }) satisfies Prisma.TenantDeviceTokenWhereInput;
const suppliersOf = ({ tenantIds, makers }: StayingScope, now: Date) =>
    ({
        tenantId: { in: tenantIds },
        sentByUserId: makers ?? { not: null },
        externalAccessTokenHash: { not: null },
        revokedAt: null,
        status: { in: ['SENT', 'IN_PROGRESS'] },
        OR: [{ externalAccessTokenExpiresAt: null }, { externalAccessTokenExpiresAt: { gt: now } }],
    }) satisfies Prisma.VendorAssessmentWhereInput;
/** The agent credentials, which name their maker alike and never expire. */
const agentsOf = ({ tenantIds, makers }: StayingScope) => ({ tenantId: { in: tenantIds }, createdByUserId: makers, revokedAt: null });

const made = { id: true, tenantId: true, createdByUserId: true, createdAt: true } as const;
const row = (r: { id: string; tenantId: string; createdAt: Date }, userId: string | null, name: string, lastUsedAt: Date | null = null) => ({
    id: r.id, tenantId: r.tenantId, userId, name, createdAt: r.createdAt, lastUsedAt,
});

const SOURCES: Readonly<Record<StayingKind, StayingSource>> = {
    SCIM_TOKEN: {
        count: (db, s) => db.tenantScimToken.count({ where: scimOf(s) }),
        read: async (db, s, _now, take) =>
            (await db.tenantScimToken.findMany({ where: scimOf(s), select: { ...made, label: true, lastUsedAt: true }, orderBy: IN_USE_FIRST, take })).map((r) =>
                row(r, r.createdByUserId, r.label, r.lastUsedAt)),
    },
    DEVICE_TOKEN: {
        count: (db, s, now) => db.tenantDeviceToken.count({ where: devicesOf(s, now) }),
        read: async (db, s, now, take) =>
            (await db.tenantDeviceToken.findMany({
                where: devicesOf(s, now), select: { id: true, tenantId: true, createdById: true, name: true, createdAt: true, lastUsedAt: true }, orderBy: IN_USE_FIRST, take,
            })).map((r) => row(r, r.createdById, r.name, r.lastUsedAt)),
    },
    SUPPLIER_LINK: {
        count: (db, s, now) => db.vendorAssessment.count({ where: suppliersOf(s, now) }),
        read: async (db, s, now, take) =>
            (await db.vendorAssessment.findMany({
                where: suppliersOf(s, now), select: { id: true, tenantId: true, sentByUserId: true, sentAt: true, createdAt: true, vendor: { select: { name: true } } }, orderBy: OLDEST, take,
            })).map((r) => row({ ...r, createdAt: r.sentAt ?? r.createdAt }, r.sentByUserId, r.vendor.name)),
    },
    PEER_CREDENTIAL: {
        count: (db, s) => db.peerAgentInboundCredential.count({ where: agentsOf(s) }),
        read: async (db, s, _now, take) =>
            (await db.peerAgentInboundCredential.findMany({ where: agentsOf(s), select: { ...made, peer: { select: { name: true } } }, orderBy: OLDEST, take })).map((r) =>
                row(r, r.createdByUserId, r.peer.name)),
    },
    HOST_CONSUMER: {
        count: (db, s) => db.hostConsumer.count({ where: agentsOf(s) }),
        read: async (db, s, _now, take) =>
            (await db.hostConsumer.findMany({ where: agentsOf(s), select: { ...made, name: true }, orderBy: OLDEST, take })).map((r) => row(r, r.createdByUserId, r.name)),
    },
    SCANNER_KEY: {
        count: (db, s) => db.agentHarnessScannerKey.count({ where: agentsOf(s) }),
        read: async (db, s, _now, take) =>
            (await db.agentHarnessScannerKey.findMany({ where: agentsOf(s), select: { ...made, agent: { select: { name: true } } }, orderBy: OLDEST, take })).map((r) =>
                row(r, r.createdByUserId, r.agent.name)),
    },
    PROBER_KEY: {
        count: (db, s) => db.agentProberKey.count({ where: agentsOf(s) }),
        read: async (db, s, _now, take) =>
            (await db.agentProberKey.findMany({ where: agentsOf(s), select: { ...made, agent: { select: { name: true } } }, orderBy: OLDEST, take })).map((r) =>
                row(r, r.createdByUserId, r.agent.name)),
    },
    APPROVER_KEY: {
        count: (db, s) => db.probeApproverKey.count({ where: agentsOf(s) }),
        read: async (db, s, _now, take) =>
            (await db.probeApproverKey.findMany({ where: agentsOf(s), select: { ...made, label: true }, orderBy: OLDEST, take })).map((r) => row(r, r.createdByUserId, r.label)),
    },
};

/** How many of one kind go on. */
export const countStayingAccess = (db: PrismaTx, kind: StayingKind, scope: StayingScope, now: Date): Promise<number> => SOURCES[kind].count(db, scope, now);

/** The first `take` of one kind that go on, those in use first. */
export const readStayingAccess = async (db: PrismaTx, kind: StayingKind, scope: StayingScope, now: Date, take: number): Promise<LeaverAccessRow[]> =>
    (await SOURCES[kind].read(db, scope, now, take)).map((r) => ({ ...r, kind }));
