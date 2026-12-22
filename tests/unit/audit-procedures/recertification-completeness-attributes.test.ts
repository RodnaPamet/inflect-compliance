/**
 * Procedure 2 (`iam.recertification_completeness`) judged attribute by
 * attribute over a fake transaction: which campaign covers each population,
 * that zero decided rows is never complete, and that a revocation counts only
 * when the membership row, the directory mirror or a later snapshot shows it.
 */
import type { PrismaTx } from '@/lib/db-context';
import { recertificationCompleteness } from '@/app-layer/services/audit-procedures/recertification-completeness';
import type { ProcedureReadContext } from '@/app-layer/services/audit-procedures/shared';

const T = 'tenant-recert';
const Q_START = new Date('2026-07-01T00:00:00Z');
const Q_END = new Date('2026-10-01T00:00:00Z');
const CLOSED = new Date('2026-08-01T00:00:00Z');
const DAY = 86_400_000;
const after = (days: number) => new Date(CLOSED.getTime() + days * DAY);

type Scope = 'ALL_USERS' | 'CONNECTED_APP' | 'LEGACY_APP';
interface Campaign {
    id: string;
    scope: Scope;
    closedAt: Date;
    dueAt: Date | null;
    snapshotTruncated: boolean;
    evidenceFileRecordId: string | null;
}
interface ConnectedRow {
    id: string;
    accessReviewId: string;
    connectedAccountId: string | null;
    subjectRef: string;
    snapshotJson: unknown;
    decision: string | null;
    decidedAt: Date | null;
    decidedByUserId: string | null;
}
interface MembershipRow {
    id: string;
    membershipId: string | null;
    subjectUserId: string;
    decision: string | null;
    decidedAt: Date | null;
    decidedByUserId: string | null;
    modifiedToRole: string | null;
    modifiedToCustomRoleId: string | null;
}
interface Fixture {
    activeMemberships: number;
    identityConns: { id: string; provider: string }[];
    legacyConns: { id: string }[];
    withActive: { connectionId: string }[];
    withSnapshot: { connectionId: string }[];
    campaigns: Campaign[];
    connectedRows: ConnectedRow[];
    accounts: { id: string; connectionId: string; status: string }[];
    membershipRows: MembershipRow[];
    memberships: { id: string; status: string; role: string; customRoleId: string | null }[];
    executedRows: { detailsJson: unknown }[];
    deciders: { id: string; email: string | null }[];
    syncs: { connectionId: string | null; automationKey: string; completedAt: Date | null }[];
    snapshots: { id: string; connectionId: string; completedAt: Date | null }[];
    legacyAccounts: { snapshotId: string; accountKey: string; status: string }[];
}

function campaign(over: Partial<Campaign> & { id: string; scope: Scope }): Campaign {
    return {
        closedAt: CLOSED,
        dueAt: after(1),
        snapshotTruncated: false,
        evidenceFileRecordId: 'file-1',
        ...over,
    };
}

function mrow(over: Partial<MembershipRow> & { id: string }): MembershipRow {
    return {
        membershipId: null,
        subjectUserId: 'u-subject',
        decision: 'KEEP',
        decidedAt: CLOSED,
        decidedByUserId: 'u-reviewer',
        modifiedToRole: null,
        modifiedToCustomRoleId: null,
        ...over,
    };
}

function crow(over: Partial<ConnectedRow> & { id: string; accessReviewId: string }): ConnectedRow {
    return {
        connectedAccountId: null,
        subjectRef: 'x',
        snapshotJson: {},
        decision: 'KEEP',
        decidedAt: CLOSED,
        decidedByUserId: 'u-reviewer',
        ...over,
    };
}

function fixture(over: Partial<Fixture> = {}): Fixture {
    return {
        activeMemberships: 3,
        identityConns: [],
        legacyConns: [],
        withActive: [],
        withSnapshot: [],
        campaigns: [],
        connectedRows: [],
        accounts: [],
        membershipRows: [],
        memberships: [],
        executedRows: [],
        deciders: [],
        syncs: [],
        snapshots: [],
        legacyAccounts: [],
        ...over,
    };
}

interface Calls {
    groupBy: number;
    connectedReads: number;
    membershipReads: number;
    legacyAccountReads: number;
}

function fakeDb(f: Fixture): { db: PrismaTx; calls: Calls } {
    const calls: Calls = { groupBy: 0, connectedReads: 0, membershipReads: 0, legacyAccountReads: 0 };
    const byIds = <R extends { id: string }>(rows: R[], args: { where: { id?: { in: string[] } } }) =>
        rows.filter((r) => args.where.id?.in.includes(r.id));
    const db = {
        tenantMembership: {
            count: async () => f.activeMemberships,
            findMany: async (args: { where: { id?: { in: string[] } } }) => byIds(f.memberships, args),
        },
        integrationConnection: {
            findMany: async (args: { where: { provider: unknown } }) =>
                args.where.provider === 'legacy-mcp' ? f.legacyConns : f.identityConns,
        },
        connectedIdentityAccount: {
            groupBy: async () => {
                calls.groupBy += 1;
                return f.withActive;
            },
            findMany: async (args: { where: { id?: { in: string[] } } }) => byIds(f.accounts, args),
        },
        legacyAccessSnapshot: {
            groupBy: async () => {
                calls.groupBy += 1;
                return f.withSnapshot;
            },
            findMany: async () => f.snapshots,
        },
        accessReview: { findMany: async () => f.campaigns },
        accessReviewConnectedDecision: {
            findMany: async () => {
                calls.connectedReads += 1;
                return f.connectedRows;
            },
        },
        accessReviewDecision: {
            findMany: async () => {
                calls.membershipReads += 1;
                return f.membershipRows;
            },
        },
        auditLog: { findMany: async () => f.executedRows },
        user: { findMany: async () => f.deciders },
        integrationExecution: { findMany: async () => f.syncs },
        legacyAccount: {
            findMany: async () => {
                calls.legacyAccountReads += 1;
                return f.legacyAccounts;
            },
        },
    };
    return { db: db as unknown as PrismaTx, calls };
}

function rc(db: PrismaTx): ProcedureReadContext {
    return {
        db,
        tenantId: T,
        periodLabel: '2026-Q3',
        periodStart: Q_START,
        periodEnd: Q_END,
        now: new Date('2026-10-05T00:00:00Z'),
        parameters: { remediationWindowDays: 7 },
    };
}

async function evaluate(f: Fixture, sampled: string[]) {
    const { db, calls } = fakeDb(f);
    const reading = await recertificationCompleteness.read(rc(db));
    const out = await reading.evaluate(sampled);
    return { reading, out, calls, byId: new Map(out.units.map((u) => [u.unitId, u] as const)) };
}

describe('read', () => {
    it('makes one unit per population that must be recertified, and reports the connections left out', async () => {
        const { db, calls } = fakeDb(
            fixture({
                identityConns: [
                    { id: 'c1', provider: 'okta' },
                    { id: 'c2', provider: 'entra-id' },
                ],
                legacyConns: [{ id: 'l1' }, { id: 'l2' }],
                withActive: [{ connectionId: 'c1' }],
                withSnapshot: [{ connectionId: 'l2' }],
            }),
        );
        const reading = await recertificationCompleteness.read(rc(db));
        expect(reading.unitIds).toEqual(['memberships', 'connection:c1', 'legacy:l2']);
        expect(reading.truncated).toBe(false);
        expect(reading.facts).toEqual([
            'identityConnectionsWithoutActiveAccounts=1',
            'legacyConnectionsWithoutCompleteSnapshot=1',
        ]);
        expect(calls.groupBy).toBe(2);
        await expect(reading.preconditions()).resolves.toBeNull();
    });

    it('asks no grouping of a tenant with no connection, and holds no memberships unit with no active member', async () => {
        const { db, calls } = fakeDb(fixture({ activeMemberships: 0 }));
        const reading = await recertificationCompleteness.read(rc(db));
        expect(reading.unitIds).toEqual([]);
        expect(calls.groupBy).toBe(0);
    });

    it('is truncated when the identity or legacy connections come back past the cap', async () => {
        const many = Array.from({ length: 5001 }, (_, i) => ({ id: `c${i}`, provider: 'okta' }));
        const identity = await recertificationCompleteness.read(rc(fakeDb(fixture({ identityConns: many })).db));
        expect(identity.truncated).toBe(true);
        const legacy = await recertificationCompleteness.read(
            rc(fakeDb(fixture({ legacyConns: many.map((c) => ({ id: c.id })) })).db),
        );
        expect(legacy.truncated).toBe(true);
    });
});

describe('the memberships unit', () => {
    const allUsers = campaign({ id: 'rev-all', scope: 'ALL_USERS' });

    it('raises NOT_RECERTIFIED_IN_PERIOD with no closed ALL_USERS campaign', async () => {
        const { byId, out, calls } = await evaluate(fixture(), ['memberships']);
        expect(byId.get('memberships')).toEqual({
            unitId: 'memberships',
            outcome: 'EXCEPTION',
            code: 'NOT_RECERTIFIED_IN_PERIOD',
            exceptionCodes: ['NOT_RECERTIFIED_IN_PERIOD'],
        });
        expect(calls.connectedReads).toBe(0);
        expect(calls.membershipReads).toBe(0);
        expect(out.facts).toEqual(['campaignsClosedInPeriod=0', 'connectedOrLegacyModifyDecisions=0']);
    });

    it('passes a complete, timely campaign whose revocations and modifications the membership rows show', async () => {
        const { byId, out } = await evaluate(
            fixture({
                campaigns: [allUsers],
                membershipRows: [
                    mrow({ id: 'd1' }),
                    mrow({ id: 'd2', decision: 'REVOKE', membershipId: 'm2' }),
                    mrow({ id: 'd3', decision: 'MODIFY', membershipId: 'm3', modifiedToRole: 'READER' }),
                    mrow({ id: 'd4', decision: 'MODIFY', membershipId: 'm4', modifiedToCustomRoleId: 'cr-1' }),
                    // A modify whose membership is gone, and one naming none, say nothing.
                    mrow({ id: 'd5', decision: 'MODIFY', membershipId: 'gone', modifiedToRole: 'READER' }),
                    mrow({ id: 'd6', decision: 'MODIFY', membershipId: null, modifiedToRole: 'READER' }),
                    mrow({ id: 'd7', decision: 'REVOKE', membershipId: null }),
                ],
                memberships: [
                    { id: 'm2', status: 'REMOVED', role: 'EDITOR', customRoleId: null },
                    { id: 'm3', status: 'ACTIVE', role: 'READER', customRoleId: null },
                    { id: 'm4', status: 'ACTIVE', role: 'EDITOR', customRoleId: 'cr-1' },
                ],
                executedRows: [
                    { detailsJson: { after: { outcome: 'REVOKED' } } },
                    { detailsJson: { after: { outcome: 'REVOKED' } } },
                    { detailsJson: { after: { outcome: 7 } } },
                    { detailsJson: null },
                ],
            }),
            ['memberships'],
        );
        expect(byId.get('memberships')).toEqual({ unitId: 'memberships', outcome: 'PASS', code: null, exceptionCodes: [] });
        expect(out.facts).toEqual([
            'campaignsClosedInPeriod=1',
            'membershipCloseReported_REVOKED=2',
            'membershipCloseReported_UNRECORDED=2',
            'connectedOrLegacyModifyDecisions=0',
        ]);
    });

    it('raises REVOCATION_NOT_EXECUTED for a revoked membership still ACTIVE, or a modify not applied', async () => {
        const revoked = await evaluate(
            fixture({
                campaigns: [allUsers],
                membershipRows: [mrow({ id: 'd1', decision: 'REVOKE', membershipId: 'm1' })],
                memberships: [{ id: 'm1', status: 'ACTIVE', role: 'EDITOR', customRoleId: null }],
            }),
            ['memberships'],
        );
        expect(revoked.byId.get('memberships')?.exceptionCodes).toEqual(['REVOCATION_NOT_EXECUTED']);

        const role = await evaluate(
            fixture({
                campaigns: [allUsers],
                membershipRows: [mrow({ id: 'd1', decision: 'MODIFY', membershipId: 'm1', modifiedToRole: 'READER' })],
                memberships: [{ id: 'm1', status: 'ACTIVE', role: 'EDITOR', customRoleId: null }],
            }),
            ['memberships'],
        );
        expect(role.byId.get('memberships')?.exceptionCodes).toEqual(['REVOCATION_NOT_EXECUTED']);

        const customRole = await evaluate(
            fixture({
                campaigns: [allUsers],
                membershipRows: [
                    mrow({ id: 'd1', decision: 'MODIFY', membershipId: 'm1', modifiedToCustomRoleId: 'cr-2' }),
                ],
                memberships: [{ id: 'm1', status: 'ACTIVE', role: 'EDITOR', customRoleId: 'cr-1' }],
            }),
            ['memberships'],
        );
        expect(customRole.byId.get('memberships')?.exceptionCodes).toEqual(['REVOCATION_NOT_EXECUTED']);
    });

    it('raises SELF_REVIEW, CLOSED_AFTER_DUE, CAMPAIGN_TRUNCATED and EVIDENCE_NOT_GENERATED together', async () => {
        const { byId } = await evaluate(
            fixture({
                campaigns: [
                    campaign({
                        id: 'rev-all',
                        scope: 'ALL_USERS',
                        dueAt: new Date(CLOSED.getTime() - DAY),
                        snapshotTruncated: true,
                        evidenceFileRecordId: null,
                    }),
                ],
                membershipRows: [mrow({ id: 'd1', decidedByUserId: 'u-subject' })],
            }),
            ['memberships'],
        );
        expect(byId.get('memberships')?.exceptionCodes).toEqual([
            'CAMPAIGN_TRUNCATED',
            'CLOSED_AFTER_DUE',
            'SELF_REVIEW',
            'EVIDENCE_NOT_GENERATED',
        ]);
    });

    it('a campaign with no due date is never late', async () => {
        const { byId } = await evaluate(
            fixture({ campaigns: [campaign({ id: 'rev-all', scope: 'ALL_USERS', dueAt: null })], membershipRows: [mrow({ id: 'd1' })] }),
            ['memberships'],
        );
        expect(byId.get('memberships')?.outcome).toBe('PASS');
    });

    it('zero is never complete: an empty campaign and an undecided row are CAMPAIGN_INCOMPLETE', async () => {
        const empty = await evaluate(fixture({ campaigns: [allUsers] }), ['memberships']);
        expect(empty.byId.get('memberships')?.exceptionCodes).toEqual(['CAMPAIGN_INCOMPLETE']);
        const undecided = await evaluate(
            fixture({ campaigns: [allUsers], membershipRows: [mrow({ id: 'd1', decision: null, decidedAt: null })] }),
            ['memberships'],
        );
        expect(undecided.byId.get('memberships')?.exceptionCodes).toEqual(['CAMPAIGN_INCOMPLETE']);
    });

    it('is UNTESTABLE when the decision read comes back past its cap', async () => {
        const membershipRows = Array.from({ length: 50_001 }, (_, i) => mrow({ id: `d${i}` }));
        const { byId } = await evaluate(fixture({ campaigns: [allUsers], membershipRows }), ['memberships']);
        expect(byId.get('memberships')).toEqual({
            unitId: 'memberships',
            outcome: 'UNTESTABLE',
            code: 'DECISION_READ_TRUNCATED',
            exceptionCodes: [],
        });
    });
});

describe('a connection unit', () => {
    const connected = campaign({ id: 'rev-conn', scope: 'CONNECTED_APP' });
    const base = {
        identityConns: [
            { id: 'c1', provider: 'okta' },
            { id: 'c2', provider: 'entra-id' },
        ],
        withActive: [{ connectionId: 'c1' }],
        campaigns: [connected],
        accounts: [
            { id: 'acc-1', connectionId: 'c1', status: 'DISABLED' },
            { id: 'acc-2', connectionId: 'c2', status: 'ACTIVE' },
        ],
        deciders: [{ id: 'u-reviewer', email: 'Maria@Example.com' }],
    };
    const ownRow = (over: Partial<ConnectedRow> = {}) =>
        crow({ id: 'r1', accessReviewId: 'rev-conn', connectedAccountId: 'acc-1', snapshotJson: { email: 'petar@example.com' }, ...over });

    it('is not covered by a campaign whose rows reach only another connection', async () => {
        const { byId } = await evaluate(
            fixture({
                ...base,
                connectedRows: [crow({ id: 'r9', accessReviewId: 'rev-conn', connectedAccountId: 'acc-2' })],
            }),
            ['connection:c1'],
        );
        expect(byId.get('connection:c1')?.exceptionCodes).toEqual(['NOT_RECERTIFIED_IN_PERIOD']);
    });

    it('is judged on its own rows only: another connection\'s undecided row does not count against it', async () => {
        const { byId, out } = await evaluate(
            fixture({
                ...base,
                connectedRows: [
                    ownRow({ decision: 'MODIFY' }),
                    crow({ id: 'r2', accessReviewId: 'rev-conn', connectedAccountId: 'acc-2', decision: null, decidedAt: null }),
                    crow({ id: 'r3', accessReviewId: 'rev-conn', connectedAccountId: null }),
                ],
            }),
            ['connection:c1'],
        );
        expect(byId.get('connection:c1')).toEqual({ unitId: 'connection:c1', outcome: 'PASS', code: null, exceptionCodes: [] });
        expect(out.facts).toContain('connectedOrLegacyModifyDecisions=1');
    });

    it('raises SELF_REVIEW when the decider\'s address is the subject\'s, compared case-insensitively', async () => {
        const { byId } = await evaluate(
            fixture({ ...base, connectedRows: [ownRow({ snapshotJson: { email: ' maria@example.com ' } })] }),
            ['connection:c1'],
        );
        expect(byId.get('connection:c1')?.exceptionCodes).toEqual(['SELF_REVIEW']);
    });

    it('is not self-review when the decider is unknown or the subject carries no address', async () => {
        const { byId } = await evaluate(
            fixture({
                ...base,
                connectedRows: [
                    ownRow({ decidedByUserId: null }),
                    ownRow({ id: 'r2', decidedByUserId: 'u-unknown' }),
                    ownRow({ id: 'r3', snapshotJson: { email: 42 } }),
                    ownRow({ id: 'r4', snapshotJson: ['maria@example.com'] }),
                    ownRow({ id: 'r5', snapshotJson: null }),
                ],
            }),
            ['connection:c1'],
        );
        expect(byId.get('connection:c1')?.outcome).toBe('PASS');
    });

    it('a revocation with no sync after the remediation window is UNTESTABLE', async () => {
        const noSync = await evaluate(fixture({ ...base, connectedRows: [ownRow({ decision: 'REVOKE' })] }), ['connection:c1']);
        expect(noSync.byId.get('connection:c1')).toMatchObject({ outcome: 'UNTESTABLE', code: 'NO_OBSERVATION_AFTER_CLOSE' });

        const tooEarly = await evaluate(
            fixture({
                ...base,
                connectedRows: [ownRow({ decision: 'REVOKE' })],
                syncs: [{ connectionId: 'c1', automationKey: 'okta.sync', completedAt: after(3) }],
            }),
            ['connection:c1'],
        );
        expect(tooEarly.byId.get('connection:c1')).toMatchObject({ outcome: 'UNTESTABLE', code: 'NO_OBSERVATION_AFTER_CLOSE' });

        // A sync recorded under another provider's key is not this connection's.
        const wrongKey = await evaluate(
            fixture({
                ...base,
                connectedRows: [ownRow({ decision: 'REVOKE' })],
                syncs: [{ connectionId: 'c1', automationKey: 'entra-id.sync', completedAt: after(10) }],
            }),
            ['connection:c1'],
        );
        expect(wrongKey.byId.get('connection:c1')).toMatchObject({ outcome: 'UNTESTABLE', code: 'NO_OBSERVATION_AFTER_CLOSE' });
    });

    it('a revocation observed after the window passes when the account is gone, and fails while it is ACTIVE', async () => {
        const sync = [{ connectionId: 'c1', automationKey: 'okta.sync', completedAt: after(10) }];
        const done = await evaluate(fixture({ ...base, connectedRows: [ownRow({ decision: 'REVOKE' })], syncs: sync }), [
            'connection:c1',
        ]);
        expect(done.byId.get('connection:c1')?.outcome).toBe('PASS');

        const still = await evaluate(
            fixture({
                ...base,
                accounts: [{ id: 'acc-1', connectionId: 'c1', status: 'ACTIVE' }],
                connectedRows: [ownRow({ decision: 'REVOKE' })],
                syncs: sync,
            }),
            ['connection:c1'],
        );
        expect(still.byId.get('connection:c1')?.exceptionCodes).toEqual(['REVOKED_ACCESS_STILL_ACTIVE']);
    });

    it('skips a campaign with no rows, a row whose account is not mirrored, and a sync naming no connection', async () => {
        const { byId } = await evaluate(
            fixture({
                ...base,
                campaigns: [campaign({ id: 'rev-empty', scope: 'CONNECTED_APP' }), connected],
                connectedRows: [
                    ownRow({ decision: 'REVOKE' }),
                    crow({ id: 'r2', accessReviewId: 'rev-conn', connectedAccountId: 'acc-unknown' }),
                ],
                syncs: [
                    { connectionId: null, automationKey: '.sync', completedAt: after(10) },
                    { connectionId: 'c1', automationKey: 'okta.sync', completedAt: after(10) },
                ],
            }),
            ['connection:c1'],
        );
        expect(byId.get('connection:c1')).toEqual({ unitId: 'connection:c1', outcome: 'PASS', code: null, exceptionCodes: [] });
    });

    it('is UNTESTABLE when the connected decision read comes back past its cap', async () => {
        const connectedRows = Array.from({ length: 50_001 }, (_, i) => ownRow({ id: `r${i}` }));
        const { byId } = await evaluate(fixture({ ...base, connectedRows }), ['connection:c1']);
        expect(byId.get('connection:c1')).toMatchObject({ outcome: 'UNTESTABLE', code: 'DECISION_READ_TRUNCATED' });
    });
});

describe('a legacy application unit', () => {
    const legacy = campaign({ id: 'rev-leg', scope: 'LEGACY_APP' });
    const verified = (accountKey: unknown, email = 'georgi@example.com') => ({
        accountKey,
        email,
        provenance: { populationCoverage: 'VERIFIED' },
    });
    const base = {
        legacyConns: [{ id: 'l1' }],
        withSnapshot: [{ connectionId: 'l1' }],
        campaigns: [legacy],
    };
    const row = (over: Partial<ConnectedRow> = {}) =>
        crow({ id: 'r1', accessReviewId: 'rev-leg', subjectRef: 'l1:acct-1', snapshotJson: verified('acct-1'), ...over });

    it('passes a verified, complete campaign with nothing revoked', async () => {
        const { byId, calls } = await evaluate(fixture({ ...base, connectedRows: [row()] }), ['legacy:l1']);
        expect(byId.get('legacy:l1')?.outcome).toBe('PASS');
        expect(calls.legacyAccountReads).toBe(0);
    });

    it('raises POPULATION_COVERAGE_UNVERIFIED when the frozen subjects do not say VERIFIED', async () => {
        const { byId } = await evaluate(
            fixture({ ...base, connectedRows: [row({ snapshotJson: { accountKey: 'acct-1' } })] }),
            ['legacy:l1'],
        );
        expect(byId.get('legacy:l1')?.exceptionCodes).toEqual(['POPULATION_COVERAGE_UNVERIFIED']);
    });

    it('a revocation with no COMPLETE snapshot after the window is UNTESTABLE', async () => {
        const { byId } = await evaluate(
            fixture({
                ...base,
                connectedRows: [row({ decision: 'REVOKE' })],
                snapshots: [
                    { id: 's-early', connectionId: 'l1', completedAt: after(2) },
                    { id: 's-other', connectionId: 'l9', completedAt: after(20) },
                    { id: 's-null', connectionId: 'l1', completedAt: null },
                ],
            }),
            ['legacy:l1'],
        );
        expect(byId.get('legacy:l1')).toMatchObject({ outcome: 'UNTESTABLE', code: 'NO_OBSERVATION_AFTER_CLOSE' });
    });

    it('reads the revoked account in the first snapshot after the window: ACTIVE fails, gone passes', async () => {
        const snapshots = [{ id: 's-late', connectionId: 'l1', completedAt: after(10) }];
        const still = await evaluate(
            fixture({
                ...base,
                connectedRows: [row({ decision: 'REVOKE' })],
                snapshots,
                legacyAccounts: [{ snapshotId: 's-late', accountKey: 'acct-1', status: 'ACTIVE' }],
            }),
            ['legacy:l1'],
        );
        expect(still.byId.get('legacy:l1')?.exceptionCodes).toEqual(['REVOKED_ACCESS_STILL_ACTIVE']);

        const gone = await evaluate(
            fixture({
                ...base,
                connectedRows: [row({ decision: 'REVOKE' })],
                snapshots,
                legacyAccounts: [{ snapshotId: 's-late', accountKey: 'acct-1', status: 'DISABLED' }],
            }),
            ['legacy:l1'],
        );
        expect(gone.byId.get('legacy:l1')?.outcome).toBe('PASS');
    });

    it('a revoked row whose account key is empty is read for nothing and cannot fail R6', async () => {
        const { byId, calls } = await evaluate(
            fixture({
                ...base,
                connectedRows: [row({ decision: 'REVOKE', snapshotJson: verified('') })],
                snapshots: [{ id: 's-late', connectionId: 'l1', completedAt: after(10) }],
            }),
            ['legacy:l1'],
        );
        expect(byId.get('legacy:l1')?.outcome).toBe('PASS');
        expect(calls.legacyAccountReads).toBe(0);
    });

    it('an uncovered legacy unit is NOT_RECERTIFIED_IN_PERIOD', async () => {
        const { byId } = await evaluate(fixture({ ...base, campaigns: [] }), ['legacy:l1']);
        expect(byId.get('legacy:l1')?.exceptionCodes).toEqual(['NOT_RECERTIFIED_IN_PERIOD']);
    });
});
