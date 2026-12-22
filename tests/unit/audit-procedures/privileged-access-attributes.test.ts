/**
 * Procedure 4 (`iam.privileged_access`) over a fake transaction: the
 * admin-signal and sync-freshness preconditions, and each of PD1–PD3 and
 * PM1–PM2 judged from the raw flags, links, decisions and roster.
 */
import type { PrismaTx } from '@/lib/db-context';
import {
    DIRECTORY_PREFIX,
    MEMBERSHIP_PREFIX,
    privilegedAccess,
} from '@/app-layer/services/audit-procedures/privileged-access';
import type { ProcedureReadContext } from '@/app-layer/services/audit-procedures/shared';

const T = 'tenant-priv';
const NOW = new Date('2026-10-05T00:00:00Z');
const START = new Date('2026-07-01T00:00:00Z');
const END = new Date('2026-10-01T00:00:00Z');

interface Account {
    id: string;
    connectionId: string;
    provider: string;
    mfaEnrolled: boolean;
    isProtected: boolean;
    protectionReason: string | null;
}
interface Fixture {
    connections: { id: string; provider: string }[];
    admins: Account[];
    signal: { connectionId: string; isAdmin: boolean }[];
    memberships: { id: string; email: string | null }[];
    links: { connectedAccountId: string; status: string }[];
    accountDecisions: string[];
    memberDecisions: string[];
    employees: { workEmail: string; status: string }[];
    freshSyncs: { connectionId: string; automationKey: string }[];
}

function fixture(over: Partial<Fixture> = {}): Fixture {
    return {
        connections: [],
        admins: [],
        signal: [],
        memberships: [],
        links: [],
        accountDecisions: [],
        memberDecisions: [],
        employees: [],
        freshSyncs: [],
        ...over,
    };
}

function account(id: string, over: Partial<Account> = {}): Account {
    return {
        id,
        connectionId: 'conn-g',
        provider: 'google-workspace',
        mfaEnrolled: true,
        isProtected: false,
        protectionReason: null,
        ...over,
    };
}

type InWhere = { in: string[] };

function fakeDb(f: Fixture): { db: PrismaTx; employeeFindMany: jest.Mock } {
    const employeeFindMany = jest.fn(async () => f.employees);
    const db = {
        integrationConnection: { findMany: async () => f.connections },
        connectedIdentityAccount: {
            findMany: async (args: { where: { id?: InWhere } }) => {
                if (args.where.id) {
                    const wanted = new Set(args.where.id.in);
                    return f.admins.filter((a) => wanted.has(a.id));
                }
                return f.admins.map((a) => ({ id: a.id, connectionId: a.connectionId }));
            },
            groupBy: async () => f.signal,
        },
        tenantMembership: {
            findMany: async (args: { where: { id?: InWhere } }) => {
                if (args.where.id) {
                    const wanted = new Set(args.where.id.in);
                    return f.memberships
                        .filter((m) => wanted.has(m.id))
                        .map((m) => ({ id: m.id, user: { email: m.email } }));
                }
                return f.memberships.map((m) => ({ id: m.id }));
            },
        },
        identityAccountLink: {
            findMany: async () =>
                f.links.map((l) => ({ connectedAccountId: l.connectedAccountId, employee: { status: l.status } })),
        },
        accessReviewConnectedDecision: {
            findMany: async () => f.accountDecisions.map((connectedAccountId) => ({ connectedAccountId })),
        },
        accessReviewDecision: {
            findMany: async () => f.memberDecisions.map((membershipId) => ({ membershipId })),
        },
        employee: { findMany: employeeFindMany },
        integrationExecution: { findMany: async () => f.freshSyncs },
    };
    return { db: db as unknown as PrismaTx, employeeFindMany };
}

function rc(db: PrismaTx): ProcedureReadContext {
    return { db, tenantId: T, periodLabel: '2026-Q3', periodStart: START, periodEnd: END, now: NOW, parameters: {} };
}

describe('privileged access: population and preconditions', () => {
    it('reads nothing from the directory when no identity connection is enabled', async () => {
        const { db } = fakeDb(fixture({ memberships: [{ id: 'm1', email: 'petar@example.com' }] }));
        const reading = await privilegedAccess.read(rc(db));
        expect(reading.unitIds).toEqual([`${MEMBERSHIP_PREFIX}m1`]);
        expect(reading.subPopulations).toEqual({ directory: [], membership: [`${MEMBERSHIP_PREFIX}m1`] });
        expect(reading.facts).toEqual(['directoryPrivileged=0', 'membershipPrivileged=1']);
        await expect(reading.preconditions()).resolves.toBeNull();
    });

    it('is ADMIN_SIGNAL_ABSENT for a directory with users and no administrator', async () => {
        const { db } = fakeDb(
            fixture({
                connections: [
                    { id: 'conn-g', provider: 'google-workspace' },
                    { id: 'conn-o', provider: 'okta' },
                ],
                admins: [account('a1')],
                signal: [
                    { connectionId: 'conn-g', isAdmin: true },
                    { connectionId: 'conn-g', isAdmin: false },
                    { connectionId: 'conn-o', isAdmin: false },
                ],
            }),
        );
        const reading = await privilegedAccess.read(rc(db));
        await expect(reading.preconditions()).resolves.toBe('ADMIN_SIGNAL_ABSENT');
    });

    it('is SYNC_NOT_FRESH when a connection holding an administrator has no fresh sync', async () => {
        const { db } = fakeDb(
            fixture({
                connections: [
                    { id: 'conn-g', provider: 'google-workspace' },
                    { id: 'conn-o', provider: 'okta' },
                ],
                admins: [account('a1'), account('a2', { connectionId: 'conn-o', provider: 'okta' })],
                signal: [
                    { connectionId: 'conn-g', isAdmin: true },
                    { connectionId: 'conn-o', isAdmin: true },
                ],
                freshSyncs: [{ connectionId: 'conn-g', automationKey: 'google-workspace.sync' }],
            }),
        );
        const reading = await privilegedAccess.read(rc(db));
        await expect(reading.preconditions()).resolves.toBe('SYNC_NOT_FRESH');
    });

    it('passes the preconditions when every administrator-holding connection synced freshly', async () => {
        const { db } = fakeDb(
            fixture({
                connections: [{ id: 'conn-g', provider: 'google-workspace' }],
                admins: [account('a1')],
                signal: [{ connectionId: 'conn-g', isAdmin: true }],
                freshSyncs: [{ connectionId: 'conn-g', automationKey: 'google-workspace.sync' }],
            }),
        );
        const reading = await privilegedAccess.read(rc(db));
        await expect(reading.preconditions()).resolves.toBeNull();
    });
});

describe('privileged access: directory units (PD1–PD3)', () => {
    async function judge(f: Fixture, sampled: string[]) {
        const { db } = fakeDb(f);
        const reading = await privilegedAccess.read(rc(db));
        return reading.evaluate(sampled);
    }

    it('is untestable for a sampled account that no longer exists', async () => {
        const { units } = await judge(fixture(), [`${DIRECTORY_PREFIX}gone`]);
        expect(units).toEqual([
            { unitId: `${DIRECTORY_PREFIX}gone`, outcome: 'UNTESTABLE', code: 'UNIT_NOT_FOUND', exceptionCodes: [] },
        ]);
    });

    it('raises a departing holder, missing MFA on google-workspace and a missing recertification', async () => {
        const { units } = await judge(
            fixture({
                admins: [account('a1', { mfaEnrolled: false })],
                links: [{ connectedAccountId: 'a1', status: 'OFFBOARDING' }],
            }),
            [`${DIRECTORY_PREFIX}a1`],
        );
        expect(units[0].outcome).toBe('EXCEPTION');
        expect(units[0].exceptionCodes).toEqual([
            'PRIVILEGED_HOLDER_DEPARTING',
            'PRIVILEGED_WITHOUT_MFA',
            'PRIVILEGE_NOT_RECERTIFIED',
        ]);
    });

    it('passes a linked current holder with MFA and a recertification', async () => {
        const { units } = await judge(
            fixture({
                admins: [account('a1')],
                links: [{ connectedAccountId: 'a1', status: 'ACTIVE' }],
                accountDecisions: ['a1'],
            }),
            [`${DIRECTORY_PREFIX}a1`],
        );
        expect(units[0]).toEqual({ unitId: `${DIRECTORY_PREFIX}a1`, outcome: 'PASS', code: null, exceptionCodes: [] });
    });

    it('attributes an unlinked account to a recorded break-glass reason, and not to a blank one', async () => {
        const { units } = await judge(
            fixture({
                admins: [
                    account('bg', { isProtected: true, protectionReason: 'Break-glass, sealed envelope' }),
                    account('blank', { isProtected: true, protectionReason: '   ' }),
                    account('none', { isProtected: true, protectionReason: null }),
                ],
                accountDecisions: ['bg', 'blank', 'none'],
            }),
            [`${DIRECTORY_PREFIX}bg`, `${DIRECTORY_PREFIX}blank`, `${DIRECTORY_PREFIX}none`],
        );
        expect(units.map((u) => u.outcome)).toEqual(['PASS', 'EXCEPTION', 'EXCEPTION']);
        expect(units[1].exceptionCodes).toEqual(['PRIVILEGED_UNATTRIBUTED']);
        expect(units[2].exceptionCodes).toEqual(['PRIVILEGED_UNATTRIBUTED']);
    });

    it('reads no MFA for active-directory and an ambiguous one for okta', async () => {
        const { units } = await judge(
            fixture({
                admins: [
                    account('ad', { provider: 'active-directory', mfaEnrolled: false }),
                    account('ok', { provider: 'okta', mfaEnrolled: false }),
                ],
                links: [
                    { connectedAccountId: 'ad', status: 'ACTIVE' },
                    { connectedAccountId: 'ok', status: 'ACTIVE' },
                ],
                accountDecisions: ['ad', 'ok'],
            }),
            [`${DIRECTORY_PREFIX}ad`, `${DIRECTORY_PREFIX}ok`],
        );
        expect(units[0]).toEqual({ unitId: `${DIRECTORY_PREFIX}ad`, outcome: 'PASS', code: null, exceptionCodes: [] });
        expect(units[1]).toEqual({
            unitId: `${DIRECTORY_PREFIX}ok`,
            outcome: 'UNTESTABLE',
            code: 'MFA_SIGNAL_AMBIGUOUS',
            exceptionCodes: [],
        });
    });
});

describe('privileged access: membership units (PM1–PM2)', () => {
    it('is untestable for a sampled membership that no longer exists, and asks no roster for nobody', async () => {
        const { db, employeeFindMany } = fakeDb(fixture());
        const reading = await privilegedAccess.read(rc(db));
        const { units, facts } = await reading.evaluate([`${MEMBERSHIP_PREFIX}gone`]);
        expect(units[0]).toEqual({
            unitId: `${MEMBERSHIP_PREFIX}gone`,
            outcome: 'UNTESTABLE',
            code: 'UNIT_NOT_FOUND',
            exceptionCodes: [],
        });
        expect(facts).toEqual(['membershipsWithoutRosterMatch=0']);
        expect(employeeFindMany).not.toHaveBeenCalled();
    });

    it('judges recertification and the holder against the roster, counting members with no roster match', async () => {
        const { db } = fakeDb(
            fixture({
                memberships: [
                    { id: 'm-maria', email: 'Maria@Example.com' },
                    { id: 'm-georgi', email: 'georgi@example.com' },
                    { id: 'm-elena', email: 'elena@example.com' },
                ],
                memberDecisions: ['m-maria', 'm-elena'],
                employees: [
                    { workEmail: 'maria@example.com', status: 'ACTIVE' },
                    { workEmail: 'georgi@example.com', status: 'TERMINATED' },
                ],
            }),
        );
        const reading = await privilegedAccess.read(rc(db));
        const { units, facts } = await reading.evaluate([
            `${MEMBERSHIP_PREFIX}m-maria`,
            `${MEMBERSHIP_PREFIX}m-georgi`,
            `${MEMBERSHIP_PREFIX}m-elena`,
        ]);
        expect(units[0]).toEqual({ unitId: `${MEMBERSHIP_PREFIX}m-maria`, outcome: 'PASS', code: null, exceptionCodes: [] });
        expect(units[1].exceptionCodes).toEqual(['PRIVILEGE_NOT_RECERTIFIED', 'PRIVILEGED_HOLDER_DEPARTING']);
        expect(units[2]).toEqual({ unitId: `${MEMBERSHIP_PREFIX}m-elena`, outcome: 'PASS', code: null, exceptionCodes: [] });
        expect(facts).toEqual(['membershipsWithoutRosterMatch=1']);
    });
});
