/**
 * The list and dashboard caches fail OPEN: a Redis that refuses a command
 * never breaks the read it was meant to speed up, and never breaks the write
 * whose invalidation it carries. `tests/unit/list-cache.test.ts` drives the
 * caches against a working in-memory Redis; this file drives them against
 * one that fails a chosen command, and checks what each failure costs.
 *
 * Each failure is tried with an `Error` and with a thrown value that is not
 * one, because the warning names whichever it got.
 */

type Op = 'get' | 'set' | 'incr' | 'expire';

const mockStore = new Map<string, string>();
const mockFaults: Array<{ op: Op; keyIncludes: string; error: unknown }> = [];

function mockFaultFor(op: Op, key: string): void {
    const fault = mockFaults.find((f) => f.op === op && key.includes(f.keyIncludes));
    if (fault) throw fault.error;
}

const mockRedis = {
    get: jest.fn(async (key: string) => {
        mockFaultFor('get', key);
        return mockStore.get(key) ?? null;
    }),
    set: jest.fn(async (key: string, value: string) => {
        mockFaultFor('set', key);
        mockStore.set(key, value);
        return 'OK';
    }),
    incr: jest.fn(async (key: string) => {
        mockFaultFor('incr', key);
        const next = Number(mockStore.get(key) ?? '0') + 1;
        mockStore.set(key, String(next));
        return next;
    }),
    expire: jest.fn(async (key: string) => {
        mockFaultFor('expire', key);
        return 1;
    }),
};

let mockRedisConfigured = true;

jest.mock('@/lib/redis', () => ({ getRedis: () => (mockRedisConfigured ? mockRedis : null) }));

import {
    bumpEntityCacheVersion,
    cachedDashboardRead,
    cachedListRead,
    taskRowScopeKey,
} from '@/lib/cache/list-cache';
import { logger } from '@/lib/observability/logger';
import type { RequestContext } from '@/app-layer/types';

function ctxFor(tenantId: string, userId = 'u-1'): RequestContext {
    return { tenantId, userId, role: 'EDITOR', permissions: {}, appPermissions: {} } as unknown as RequestContext;
}

/** A context that names no person (a default parameter would swallow an explicit `undefined`). */
function anonymousCtx(tenantId: string): RequestContext {
    return { ...ctxFor(tenantId), userId: undefined } as unknown as RequestContext;
}

const FAILURES: Array<[string, unknown, string]> = [
    ['an Error', new Error('ECONNRESET'), 'ECONNRESET'],
    ['a thrown value that is not an Error', 'socket closed', 'socket closed'],
];

const VERSION_KEY = ':ver:risk:';
const RISK_ENTRY = ':risk:list:';
const DASHBOARD_ENTRY = ':dashboard:executive:';
const TENANT_VERSION_KEY = ':tv:';

function storedKeys(fragment: string): string[] {
    return [...mockStore.keys()].filter((k) => k.includes(fragment));
}

let warn: jest.SpyInstance;

beforeEach(() => {
    mockStore.clear();
    mockFaults.length = 0;
    mockRedisConfigured = true;
    jest.clearAllMocks();
    warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
    warn.mockRestore();
});

function readRisks(loader: () => Promise<unknown>) {
    return cachedListRead({ ctx: ctxFor('t-1'), entity: 'risk', operation: 'list', params: { status: 'OPEN' }, loader });
}

describe('cachedListRead against a failing Redis', () => {
    it.each(FAILURES)(
        'answers from the database when the version counter cannot be read (%s), and caches nothing',
        async (_label, error, named) => {
            mockFaults.push({ op: 'get', keyIncludes: VERSION_KEY, error });
            const loader = jest.fn(async () => ['risk from the database']);

            await expect(readRisks(loader)).resolves.toEqual(['risk from the database']);

            expect(loader).toHaveBeenCalledTimes(1);
            expect(mockRedis.set).not.toHaveBeenCalled();
            expect(warn).toHaveBeenCalledWith('list-cache version-read failed', {
                component: 'list-cache',
                entity: 'risk',
                error: named,
            });
        },
    );

    it.each(FAILURES)(
        'treats an entry it cannot read as a miss (%s): loads, and caches the answer for the next read',
        async (_label, error, named) => {
            mockFaults.push({ op: 'get', keyIncludes: RISK_ENTRY, error });
            const loader = jest.fn(async () => ['risk from the database']);

            await expect(readRisks(loader)).resolves.toEqual(['risk from the database']);

            expect(warn).toHaveBeenCalledWith('list-cache get failed', {
                component: 'list-cache',
                entity: 'risk',
                error: named,
            });
            const [entry] = storedKeys(RISK_ENTRY);
            expect(JSON.parse(mockStore.get(entry) ?? 'null')).toEqual(['risk from the database']);

            mockFaults.length = 0;
            const second = jest.fn(async () => ['should not be loaded']);
            await expect(readRisks(second)).resolves.toEqual(['risk from the database']);
            expect(second).not.toHaveBeenCalled();
        },
    );

    it('reloads a corrupted entry and writes a good one over it', async () => {
        const loader = jest.fn(async () => ['risk from the database']);
        await readRisks(loader);
        const [entry] = storedKeys(RISK_ENTRY);
        mockStore.set(entry, '{not json');

        await expect(readRisks(loader)).resolves.toEqual(['risk from the database']);

        expect(loader).toHaveBeenCalledTimes(2);
        expect(warn).toHaveBeenCalledWith('list-cache parse error — refreshing', {
            component: 'list-cache',
            entity: 'risk',
            tenantId: 't-1',
        });
        expect(JSON.parse(mockStore.get(entry) ?? 'null')).toEqual(['risk from the database']);
    });

    it.each(FAILURES)(
        'still returns what it loaded when the entry cannot be written (%s); the next read loads again',
        async (_label, error, named) => {
            mockFaults.push({ op: 'set', keyIncludes: RISK_ENTRY, error });
            const loader = jest.fn(async () => ['risk from the database']);

            await expect(readRisks(loader)).resolves.toEqual(['risk from the database']);
            expect(warn).toHaveBeenCalledWith('list-cache set failed', {
                component: 'list-cache',
                entity: 'risk',
                error: named,
            });

            await readRisks(loader);
            expect(loader).toHaveBeenCalledTimes(2);
        },
    );
});

describe('cachedDashboardRead against a failing Redis', () => {
    function readDashboard(loader: () => Promise<unknown>, ctx: RequestContext = ctxFor('t-1')) {
        return cachedDashboardRead({ ctx, operation: 'executive', loader });
    }

    it.each(FAILURES)(
        'answers from the database when the entry cannot be read (%s), and does not try to write one',
        async (_label, error, named) => {
            mockFaults.push({ op: 'get', keyIncludes: DASHBOARD_ENTRY, error });
            const loader = jest.fn(async () => ({ openRisks: 4 }));

            await expect(readDashboard(loader)).resolves.toEqual({ openRisks: 4 });

            expect(mockRedis.set).not.toHaveBeenCalled();
            expect(warn).toHaveBeenCalledWith('dashboard-cache get failed', {
                component: 'dashboard-cache',
                operation: 'executive',
                error: named,
            });
        },
    );

    it('reloads a corrupted entry and writes a good one over it', async () => {
        const loader = jest.fn(async () => ({ openRisks: 4 }));
        await readDashboard(loader);
        const [entry] = storedKeys(DASHBOARD_ENTRY);
        mockStore.set(entry, 'garbage');

        await expect(readDashboard(loader)).resolves.toEqual({ openRisks: 4 });

        expect(loader).toHaveBeenCalledTimes(2);
        expect(warn).toHaveBeenCalledWith('dashboard-cache parse error — refreshing', {
            component: 'dashboard-cache',
            operation: 'executive',
            tenantId: 't-1',
        });
        expect(JSON.parse(mockStore.get(entry) ?? 'null')).toEqual({ openRisks: 4 });
    });

    it.each(FAILURES)(
        'still returns what it loaded when the entry cannot be written (%s)',
        async (_label, error, named) => {
            mockFaults.push({ op: 'set', keyIncludes: DASHBOARD_ENTRY, error });
            const loader = jest.fn(async () => ({ openRisks: 4 }));

            await expect(readDashboard(loader)).resolves.toEqual({ openRisks: 4 });
            expect(warn).toHaveBeenCalledWith('dashboard-cache set failed', {
                component: 'dashboard-cache',
                operation: 'executive',
                error: named,
            });
            expect(storedKeys(DASHBOARD_ENTRY)).toEqual([]);
        },
    );

    it('keeps an entry for the TTL it was given, 30 seconds when none is', async () => {
        await cachedDashboardRead({ ctx: ctxFor('t-1'), operation: 'executive', loader: async () => 1 });
        await cachedDashboardRead({ ctx: ctxFor('t-2'), operation: 'executive', ttlSeconds: 5, loader: async () => 2 });

        expect(mockRedis.set.mock.calls.map((call) => (call as unknown[]).slice(2))).toEqual([
            ['EX', 30],
            ['EX', 5],
        ]);
    });

    it('keys on the params, so two trend windows are two entries', async () => {
        const loader = jest.fn(async () => ({ trend: [] }));
        const ctx = ctxFor('t-1');

        await cachedDashboardRead({ ctx, operation: 'executive', params: { days: 30 }, loader });
        await cachedDashboardRead({ ctx, operation: 'executive', params: { days: 90 }, loader });
        await cachedDashboardRead({ ctx, operation: 'executive', params: { days: 30 }, loader });

        expect(loader).toHaveBeenCalledTimes(2);
        expect(storedKeys(DASHBOARD_ENTRY)).toHaveLength(2);
    });

    it('keys a context that names nobody as "anon", apart from any named person', async () => {
        const anonymous = jest.fn(async () => ({ unread: 0 }));
        const named = jest.fn(async () => ({ unread: 3 }));

        await readDashboard(anonymous, anonymousCtx('t-1'));
        await expect(readDashboard(named, ctxFor('t-1', 'u-1'))).resolves.toEqual({ unread: 3 });

        expect(named).toHaveBeenCalledTimes(1);
        expect(storedKeys(':t-1:anon:')).toHaveLength(1);
    });
});

describe('bumpEntityCacheVersion against a failing Redis', () => {
    it.each(FAILURES)(
        'never throws into the write that called it when both counters fail (%s), and names each failure',
        async (_label, error, named) => {
            mockFaults.push({ op: 'incr', keyIncludes: VERSION_KEY, error });
            mockFaults.push({ op: 'incr', keyIncludes: TENANT_VERSION_KEY, error });

            await expect(bumpEntityCacheVersion(ctxFor('t-1'), 'risk')).resolves.toBeUndefined();

            expect(warn).toHaveBeenCalledWith('list-cache version-bump failed', {
                component: 'list-cache',
                entity: 'risk',
                error: named,
            });
            expect(warn).toHaveBeenCalledWith('tenant-cache version-bump failed', {
                component: 'ssr-cache',
                tenantId: 't-1',
                error: named,
            });
        },
    );

    it('still invalidates when only the TTL refresh fails: the counter had already moved', async () => {
        const loader = jest.fn(async () => ['risk']);
        await readRisks(loader);
        mockFaults.push({ op: 'expire', keyIncludes: VERSION_KEY, error: new Error('READONLY') });

        await bumpEntityCacheVersion(ctxFor('t-1'), 'risk');
        await readRisks(loader);

        expect(warn).toHaveBeenCalledWith(
            'list-cache version-bump failed',
            expect.objectContaining({ error: 'READONLY' }),
        );
        expect(loader).toHaveBeenCalledTimes(2);
    });
});

describe('bumpEntityCacheVersion with no Redis configured', () => {
    it('is a no-op: nothing to invalidate, nothing sent, nothing thrown', async () => {
        mockRedisConfigured = false;

        await expect(bumpEntityCacheVersion(ctxFor('t-1'), 'risk')).resolves.toBeUndefined();

        expect(mockRedis.incr).not.toHaveBeenCalled();
        expect(mockRedis.expire).not.toHaveBeenCalled();
        expect(warn).not.toHaveBeenCalled();
    });
});

describe('the task row scope of a context that names nobody', () => {
    it('is the readable modules and "anon", never the empty string a missing id would give', () => {
        const reader = {
            ...anonymousCtx('t-1'),
            heldModules: ['CRM'],
            appPermissions: { crm: { view: true } },
        } as unknown as RequestContext;

        expect(taskRowScopeKey(reader)).toBe('CRM:uanon');
    });
});
