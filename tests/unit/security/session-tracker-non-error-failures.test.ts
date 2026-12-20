/**
 * `src/lib/security/session-tracker.ts` when a dependency fails with
 * something that is not an `Error`, when the session JWT is read from a
 * server component's cookies, and when the sign-in aggregate has no date.
 *
 * Every degradation path in the tracker logs the failure and carries on
 * ("never block sign-in"). A driver or a mock that rejects with a plain
 * string must still produce a readable log line, never `undefined` and
 * never a thrown TypeError from reading `.message` off a string.
 */

type SessionRow = {
    id: string;
    revokedAt?: Date | null;
    lastActiveAt?: Date;
    expiresAt?: Date;
};

const mockUserSession = {
    create: jest.fn<Promise<{ id: string }>, [unknown]>(),
    findUnique: jest.fn<Promise<SessionRow | null>, [unknown]>(),
    update: jest.fn<Promise<unknown>, [unknown]>(),
    updateMany: jest.fn<Promise<unknown>, [unknown]>(),
    findMany: jest.fn<Promise<{ id: string }[]>, [unknown]>(),
    groupBy: jest.fn<Promise<unknown[]>, [unknown]>(),
};

const mockTenantSecuritySettings = {
    findUnique: jest.fn<
        Promise<{ sessionMaxAgeMinutes: number | null; maxConcurrentSessions: number | null } | null>,
        [unknown]
    >(),
};

jest.mock('@/lib/prisma', () => ({
    __esModule: true,
    default: {
        userSession: mockUserSession,
        tenantSecuritySettings: mockTenantSecuritySettings,
    },
    prisma: {
        userSession: mockUserSession,
        tenantSecuritySettings: mockTenantSecuritySettings,
    },
}));

const mockLoggerWarn = jest.fn<void, [string, Record<string, unknown>?]>();
const mockLoggerError = jest.fn<void, [string, Record<string, unknown>?]>();
jest.mock('@/lib/observability/logger', () => ({
    __esModule: true,
    logger: {
        info: jest.fn(),
        debug: jest.fn(),
        warn: mockLoggerWarn,
        error: mockLoggerError,
    },
}));

const mockRecordSessionPolicyResolution = jest.fn<void, [{ outcome: 'ok' | 'failed' }]>();
jest.mock('@/lib/observability/metrics', () => ({
    __esModule: true,
    recordSessionPolicyResolution: (a: { outcome: 'ok' | 'failed' }) =>
        mockRecordSessionPolicyResolution(a),
}));

/** The request's cookies and headers, as a server component would see them. */
let mockCookieJar: { name: string; value: string }[] = [];
let mockRequestHeaders = new Headers();
jest.mock(
    'next/headers',
    () => ({
        headers: async (): Promise<Headers> => mockRequestHeaders,
        cookies: async () => ({ getAll: () => mockCookieJar }),
    }),
    { virtual: true },
);

const mockGetToken = jest.fn<Promise<Record<string, unknown> | null>, [unknown]>();
jest.mock('next-auth/jwt', () => ({
    __esModule: true,
    getToken: (args: unknown) => mockGetToken(args),
}));

import {
    currentSessionIdFromCookies,
    latestSignInByUser,
    recordNewSession,
    verifyAndTouchSession,
} from '@/lib/security/session-tracker';

/** The fields of the first log call carrying `message`. */
function fieldsOf(
    mock: jest.Mock<void, [string, Record<string, unknown>?]>,
    message: string,
): Record<string, unknown> | undefined {
    return mock.mock.calls.find(([m]) => m.startsWith(message))?.[1];
}

const inAnHour = (): Date => new Date(Date.now() + 3600_000);

beforeEach(() => {
    Object.values(mockUserSession).forEach((fn) => fn.mockReset());
    mockTenantSecuritySettings.findUnique.mockReset();
    mockLoggerWarn.mockReset();
    mockLoggerError.mockReset();
    mockRecordSessionPolicyResolution.mockReset();
    mockGetToken.mockReset();

    mockCookieJar = [];
    mockRequestHeaders = new Headers();
    mockTenantSecuritySettings.findUnique.mockResolvedValue(null);
    mockUserSession.findMany.mockResolvedValue([]);
    mockUserSession.create.mockResolvedValue({ id: 'row-1' });
});

describe('recordNewSession — failures that are not Errors', () => {
    it('logs the policy read failure as text when both attempts reject with a string', async () => {
        mockTenantSecuritySettings.findUnique.mockRejectedValue('connection reset by peer');

        const recorded = await recordNewSession({
            userId: 'u1',
            tenantId: 't1',
            expiresAt: inAnHour(),
        });

        expect(recorded.rowId).toBe('row-1');
        expect(mockTenantSecuritySettings.findUnique).toHaveBeenCalledTimes(2);
        expect(fieldsOf(mockLoggerError, 'session-tracker: could not resolve tenant session policy')).toEqual({
            component: 'session-tracker',
            tenantId: 't1',
            error: 'connection reset by peer',
        });
        expect(mockRecordSessionPolicyResolution).toHaveBeenCalledWith({ outcome: 'failed' });
    });

    it('logs an eviction failure as text and still records the session', async () => {
        mockTenantSecuritySettings.findUnique.mockResolvedValue({
            sessionMaxAgeMinutes: null,
            maxConcurrentSessions: 2,
        });
        mockUserSession.findMany.mockRejectedValue('lock timeout');

        const recorded = await recordNewSession({
            userId: 'u1',
            tenantId: 't1',
            expiresAt: inAnHour(),
        });

        expect(recorded.rowId).toBe('row-1');
        expect(fieldsOf(mockLoggerWarn, 'session-tracker: eviction failed')).toEqual({
            component: 'session-tracker',
            error: 'lock timeout',
        });
    });

    it('logs a failed insert as text and returns the empty row id', async () => {
        mockUserSession.create.mockRejectedValue('unique violation');

        const recorded = await recordNewSession({
            userId: 'u1',
            tenantId: null,
            expiresAt: inAnHour(),
        });

        expect(recorded.rowId).toBe('');
        expect(recorded.sessionId).toMatch(/^[0-9a-f]{32}$/);
        expect(fieldsOf(mockLoggerWarn, 'session-tracker: failed to record session')).toEqual({
            component: 'session-tracker',
            error: 'unique violation',
        });
    });
});

describe('verifyAndTouchSession — a failure that is not an Error', () => {
    it('fails open and logs the rejection as text', async () => {
        mockUserSession.findUnique.mockRejectedValue('pool exhausted');

        await expect(verifyAndTouchSession('sess-1')).resolves.toEqual({
            revoked: false,
            rowId: null,
            touched: false,
        });
        expect(fieldsOf(mockLoggerWarn, 'session-tracker: verify/touch failed')).toEqual({
            component: 'session-tracker',
            error: 'pool exhausted',
        });
    });
});

describe('currentSessionIdFromCookies', () => {
    it('reads the token from the request cookies and headers and returns its session id', async () => {
        mockCookieJar = [
            { name: 'next-auth.session-token', value: 'jwt-value' },
            { name: 'inflect_locale', value: 'bg' },
        ];
        mockRequestHeaders = new Headers({ 'user-agent': 'browser' });
        mockGetToken.mockResolvedValue({ sub: 'u1', userSessionId: 'sess-42' });

        await expect(currentSessionIdFromCookies()).resolves.toBe('sess-42');

        const args = mockGetToken.mock.calls[0][0] as {
            req: { cookies: Record<string, string>; headers: Record<string, string> };
        };
        expect(args.req.cookies).toEqual({
            'next-auth.session-token': 'jwt-value',
            inflect_locale: 'bg',
        });
        expect(args.req.headers).toEqual({ 'user-agent': 'browser' });
    });

    it('is null when there is no session token', async () => {
        mockGetToken.mockResolvedValue(null);
        await expect(currentSessionIdFromCookies()).resolves.toBeNull();
    });

    it('is null when the token carries no session id', async () => {
        mockGetToken.mockResolvedValue({ sub: 'u1' });
        await expect(currentSessionIdFromCookies()).resolves.toBeNull();
    });

    it('is null when the session id is empty', async () => {
        mockGetToken.mockResolvedValue({ sub: 'u1', userSessionId: '' });
        await expect(currentSessionIdFromCookies()).resolves.toBeNull();
    });

    it('is null when the session id is not a string', async () => {
        mockGetToken.mockResolvedValue({ sub: 'u1', userSessionId: 42 });
        await expect(currentSessionIdFromCookies()).resolves.toBeNull();
    });

    it('is null when the token cannot be read', async () => {
        mockGetToken.mockRejectedValue(new Error('JWEDecryptionFailed'));
        await expect(currentSessionIdFromCookies()).resolves.toBeNull();
    });
});

describe('latestSignInByUser', () => {
    it('reads nothing for no users', async () => {
        await expect(latestSignInByUser([])).resolves.toEqual({});
        expect(mockUserSession.groupBy).not.toHaveBeenCalled();
    });

    it('returns each user’s latest sign-in and leaves out a user with no date', async () => {
        const latest = new Date(Date.now() - 60_000);
        mockUserSession.groupBy.mockResolvedValue([
            { userId: 'u1', _max: { createdAt: latest } },
            { userId: 'u2', _max: { createdAt: null } },
        ]);

        await expect(latestSignInByUser(['u1', 'u2', 'u1'])).resolves.toEqual({ u1: latest });

        const query = mockUserSession.groupBy.mock.calls[0][0] as {
            where: { userId: { in: string[] } };
        };
        expect(query.where.userId.in).toEqual(['u1', 'u2']);
    });
});
