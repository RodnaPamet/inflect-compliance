/**
 * Procedure 1 (`iam.leaver_timeliness`) over a fake transaction: which
 * accounts are considered for a leaver (live links plus the email join, on
 * enabled connections), the undated-leaver population exception, sync
 * freshness, and each of L1–L3 judged against the write journal.
 */
import type { PrismaTx } from '@/lib/db-context';
import { leaverTimeliness } from '@/app-layer/services/audit-procedures/leaver-timeliness';
import type { ProcedureReadContext } from '@/app-layer/services/audit-procedures/shared';

const T = 'tenant-leaver';
const NOW = new Date('2026-10-05T00:00:00Z');
const END = new Date('2026-08-01T00:00:00Z');
const HOUR = 3_600_000;

interface Employee {
    id: string;
    workEmail: string;
    endDate: Date | null;
    status: string;
}
interface Link {
    id: string;
    employeeId: string;
    connectedAccountId: string;
    contradictedAt: Date | null;
}
interface Account {
    id: string;
    provider: string;
    externalUserId: string;
    email: string;
    status: string;
    connectionId: string;
}
interface Journal {
    linkId: string | null;
    provider: string;
    externalUserId: string;
    outcome: string;
    settledAt: Date | null;
}
interface Fixture {
    dated: Employee[];
    undated: Employee[];
    links: Link[];
    accounts: Account[];
    connections: { id: string; provider: string; isEnabled: boolean }[];
    syncs: { connectionId: string | null; automationKey: string }[];
    journal: Journal[];
}

function fixture(over: Partial<Fixture> = {}): Fixture {
    return { dated: [], undated: [], links: [], accounts: [], connections: [], syncs: [], journal: [], ...over };
}

function employee(id: string, over: Partial<Employee> = {}): Employee {
    return { id, workEmail: `${id}@example.com`, endDate: END, status: 'TERMINATED', ...over };
}
function account(id: string, over: Partial<Account> = {}): Account {
    return { id, provider: 'okta', externalUserId: `ext-${id}`, email: `${id}@example.test`, status: 'SUSPENDED', connectionId: 'conn-1', ...over };
}

type InWhere = { in: string[] };

function fakeDb(f: Fixture): PrismaTx {
    const ids = (w: InWhere | undefined) => new Set(w?.in ?? []);
    const db = {
        employee: {
            findMany: async (args: { where: { endDate?: unknown; id?: InWhere } }) => {
                if (args.where.id) {
                    const wanted = ids(args.where.id);
                    return [...f.dated, ...f.undated].filter((e) => wanted.has(e.id));
                }
                return args.where.endDate === null ? f.undated : f.dated;
            },
        },
        identityAccountLink: {
            findMany: async (args: { where: { employeeId?: InWhere; connectedAccountId?: InWhere } }) => {
                if (args.where.employeeId) {
                    const wanted = ids(args.where.employeeId);
                    return f.links.filter((l) => wanted.has(l.employeeId));
                }
                const wanted = ids(args.where.connectedAccountId);
                return f.links.filter((l) => wanted.has(l.connectedAccountId));
            },
        },
        connectedIdentityAccount: {
            findMany: async (args: { where: { email?: InWhere; id?: InWhere } }) => {
                if (args.where.email) {
                    const wanted = ids(args.where.email);
                    return f.accounts.filter((a) => wanted.has(a.email.toLowerCase()));
                }
                const wanted = ids(args.where.id);
                return f.accounts.filter((a) => wanted.has(a.id));
            },
        },
        integrationConnection: {
            findMany: async (args: { where: { id: InWhere } }) => {
                const wanted = ids(args.where.id);
                return f.connections.filter((c) => wanted.has(c.id));
            },
        },
        integrationExecution: { findMany: async () => f.syncs },
        identityWriteJournal: { findMany: async () => f.journal },
    };
    return db as unknown as PrismaTx;
}

function rc(db: PrismaTx): ProcedureReadContext {
    return {
        db,
        tenantId: T,
        periodLabel: '2026-Q3',
        periodStart: new Date('2026-07-01T00:00:00Z'),
        periodEnd: new Date('2026-10-01T00:00:00Z'),
        now: NOW,
        parameters: { leaverWindowHours: 24 },
    };
}

async function judge(f: Fixture, sampled: string[]) {
    const reading = await leaverTimeliness.read(rc(fakeDb(f)));
    const out = await reading.evaluate(sampled);
    return { reading, out, byId: new Map(out.units.map((u) => [u.unitId, u] as const)) };
}

const enabled = [{ id: 'conn-1', provider: 'okta', isEnabled: true }];

describe('read', () => {
    it('with no leavers reads no accounts, states zero facts and needs no fresh sync', async () => {
        const reading = await leaverTimeliness.read(rc(fakeDb(fixture())));
        expect(reading.unitIds).toEqual([]);
        expect(reading.truncated).toBe(false);
        expect(reading.populationExceptions).toEqual([]);
        expect(reading.facts).toEqual(['undatedLeavers=0', 'accountsOnDisabledConnections=0', 'contradictedLinks=0']);
        await expect(reading.preconditions()).resolves.toBeNull();
    });

    it('a population read past its cap considers no account and claims nothing about the population', async () => {
        const dated = Array.from({ length: 5001 }, (_, i) => employee(`e${i}`));
        const reading = await leaverTimeliness.read(rc(fakeDb(fixture({ dated }))));
        expect(reading.truncated).toBe(true);
        expect(reading.unitIds).toHaveLength(5000);
        expect(reading.facts).toEqual([]);
        expect(reading.populationExceptions).toEqual([]);
        // No account was considered, so no connection is owed a fresh sync.
        await expect(reading.preconditions()).resolves.toBeNull();
    });

    it('raises the undated leaver still holding an ACTIVE account, and counts excluded accounts and contradicted links', async () => {
        const f = fixture({
            dated: [employee('e-dated', { workEmail: '  ' })],
            undated: [
                employee('e-undated', { endDate: null }),
                employee('e-quiet', { endDate: null }),
            ],
            links: [
                { id: 'lk-1', employeeId: 'e-dated', connectedAccountId: 'a-dated', contradictedAt: null },
                { id: 'lk-2', employeeId: 'e-dated', connectedAccountId: 'a-other', contradictedAt: new Date() },
                // A live link to an account that no longer exists is no account.
                { id: 'lk-3', employeeId: 'e-quiet', connectedAccountId: 'a-missing', contradictedAt: null },
            ],
            accounts: [
                account('a-dated'),
                account('a-undated', { email: 'E-Undated@Example.com', status: 'ACTIVE' }),
                account('a-off', { email: 'e-quiet@example.com', status: 'ACTIVE', connectionId: 'conn-off' }),
            ],
            connections: [...enabled, { id: 'conn-off', provider: 'okta', isEnabled: false }],
        });
        const reading = await leaverTimeliness.read(rc(fakeDb(f)));
        expect(reading.unitIds).toEqual(['e-dated']);
        expect(reading.populationExceptions).toEqual([{ unitId: 'e-undated', code: 'LEAVER_ACCOUNT_ACTIVE_UNDATED' }]);
        expect(reading.facts).toEqual(['undatedLeavers=2', 'accountsOnDisabledConnections=1', 'contradictedLinks=1']);
        await expect(reading.preconditions()).resolves.toBe('SYNC_NOT_FRESH');

        const fresh = await leaverTimeliness.read(
            rc(fakeDb({ ...f, syncs: [{ connectionId: 'conn-1', automationKey: 'okta.sync' }] })),
        );
        await expect(fresh.preconditions()).resolves.toBeNull();
    });

    it('is truncated when the per-employee link read passes its cap', async () => {
        const links = Array.from({ length: 20_001 }, (_, i) => ({
            id: `lk-${i}`,
            employeeId: 'e1',
            connectedAccountId: `nowhere-${i}`,
            contradictedAt: null,
        }));
        const reading = await leaverTimeliness.read(rc(fakeDb(fixture({ dated: [employee('e1', { workEmail: '' })], links }))));
        expect(reading.truncated).toBe(true);
        expect(reading.facts).toContain('contradictedLinks=0');
    });
});

describe('evaluate', () => {
    const base = {
        dated: [employee('e1')],
        links: [{ id: 'lk-1', employeeId: 'e1', connectedAccountId: 'a1', contradictedAt: null }],
        accounts: [account('a1')],
        connections: enabled,
    };
    const applied = (hoursAfterEnd: number, over: Partial<Journal> = {}): Journal => ({
        linkId: 'lk-1',
        provider: 'okta',
        externalUserId: 'ext-a1',
        outcome: 'APPLIED',
        settledAt: new Date(END.getTime() + hoursAfterEnd * HOUR),
        ...over,
    });

    it('is UNIT_NOT_FOUND for an employee the read no longer finds', async () => {
        const { byId, out } = await judge(fixture(), ['ghost']);
        expect(byId.get('ghost')).toMatchObject({ outcome: 'UNTESTABLE', code: 'UNIT_NOT_FOUND' });
        expect(out.facts).toEqual(['sampledAccountsConsidered=0']);
    });

    it('is NOT_APPLICABLE for a leaver with no considered account', async () => {
        const { byId } = await judge(fixture({ dated: [employee('e1')] }), ['e1']);
        expect(byId.get('e1')).toEqual({
            unitId: 'e1',
            outcome: 'PASS',
            code: 'NO_CONSIDERED_ACCOUNT',
            exceptionCodes: [],
        });
    });

    it('raises LEAVER_ACCOUNT_ACTIVE for an account still active', async () => {
        const { byId } = await judge(fixture({ ...base, accounts: [account('a1', { status: 'ACTIVE' })] }), ['e1']);
        expect(byId.get('e1')).toMatchObject({ outcome: 'EXCEPTION', code: 'LEAVER_ACCOUNT_ACTIVE' });
    });

    it('passes a disable applied inside the window, judged on the latest applied write', async () => {
        const { byId, out } = await judge(
            fixture({ ...base, journal: [applied(30), applied(5), applied(100, { outcome: 'FAILED' })] }),
            ['e1'],
        );
        // Latest APPLIED is 30h after the end date: late.
        expect(byId.get('e1')).toMatchObject({ outcome: 'EXCEPTION', code: 'LEAVER_DISABLED_LATE' });
        expect(out.facts).toEqual(['sampledAccountsConsidered=1']);

        const inside = await judge(fixture({ ...base, journal: [applied(5)] }), ['e1']);
        expect(inside.byId.get('e1')).toEqual({ unitId: 'e1', outcome: 'PASS', code: null, exceptionCodes: [] });
    });

    it('cannot time a disable with no applied write, and says whether one is still unsettled', async () => {
        const none = await judge(fixture({ ...base, journal: [applied(5, { settledAt: null })] }), ['e1']);
        expect(none.byId.get('e1')).toMatchObject({ outcome: 'UNTESTABLE', code: 'DISABLE_TIME_UNKNOWN' });

        const pending = await judge(fixture({ ...base, journal: [applied(5, { outcome: 'PENDING' })] }), ['e1']);
        expect(pending.byId.get('e1')).toMatchObject({ outcome: 'UNTESTABLE', code: 'WRITE_OUTCOME_UNKNOWN' });

        const indeterminate = await judge(
            fixture({ ...base, journal: [applied(5, { outcome: 'INDETERMINATE' })] }),
            ['e1'],
        );
        expect(indeterminate.byId.get('e1')).toMatchObject({ code: 'WRITE_OUTCOME_UNKNOWN' });

        // A journal row naming another link is not this account's.
        const otherLink = await judge(fixture({ ...base, journal: [applied(5, { linkId: 'lk-9' })] }), ['e1']);
        expect(otherLink.byId.get('e1')).toMatchObject({ code: 'DISABLE_TIME_UNKNOWN' });
    });

    it('matches a journal row with no link by provider and external id, for an account joined by email', async () => {
        const f = fixture({
            dated: [employee('e1')],
            accounts: [account('a1', { email: 'e1@example.com' })],
            connections: enabled,
        });
        const matched = await judge(
            { ...f, journal: [applied(5, { linkId: null }), applied(1, { linkId: null, provider: 'entra-id' })] },
            ['e1'],
        );
        expect(matched.byId.get('e1')?.outcome).toBe('PASS');

        const wrongUser = await judge({ ...f, journal: [applied(5, { linkId: null, externalUserId: 'ext-x' })] }, ['e1']);
        expect(wrongUser.byId.get('e1')).toMatchObject({ code: 'DISABLE_TIME_UNKNOWN' });
    });

    it('is END_DATE_REMOVED when a sampled leaver has lost the end date it was drawn by', async () => {
        const { byId } = await judge(
            fixture({ ...base, dated: [], undated: [employee('e1', { endDate: null })], journal: [applied(5)] }),
            ['e1'],
        );
        expect(byId.get('e1')).toMatchObject({ outcome: 'UNTESTABLE', code: 'END_DATE_REMOVED' });
    });
});
