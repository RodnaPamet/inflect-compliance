/**
 * The credentials chokepoint's progressive layer at its edges: missing input
 * is refused before any rate-limit read, a lockout attributes its failure to
 * the account when one exists (and to nobody when the lookup fails), and with
 * the layer switched off or its key unavailable no progressive state is read,
 * counted or reset.
 */
const mockEnv: Record<string, string | undefined> = {
    AUTH_TEST_MODE: '0',
    RATE_LIMIT_ENABLED: '1',
    AUTH_REQUIRE_EMAIL_VERIFICATION: '0',
};
jest.mock('@/env', () => ({ env: mockEnv }));

const mockCheckAttempt = jest.fn();
jest.mock('@/lib/auth/credential-rate-limit', () => ({
    checkCredentialsAttempt: (...args: unknown[]) => mockCheckAttempt(...args),
    resetCredentialsBackoff: jest.fn(async () => undefined),
}));

const mockRecordFailure = jest.fn();
const mockRecordSuccess = jest.fn();
jest.mock('@/lib/auth/security-events', () => ({
    recordLoginFailure: (...args: unknown[]) => mockRecordFailure(...args),
    recordLoginSuccess: (...args: unknown[]) => mockRecordSuccess(...args),
}));

const mockVerify = jest.fn();
const mockDummyVerify = jest.fn();
jest.mock('@/lib/auth/passwords', () => ({
    verifyPasswordWithScheme: (...args: unknown[]) => mockVerify(...args),
    dummyVerify: (...args: unknown[]) => mockDummyVerify(...args),
    needsRehash: () => false,
    hashPassword: async () => 'hashed',
}));

const mockFindUnique = jest.fn();
jest.mock('@/lib/prisma', () => {
    const client = { user: { findUnique: (...args: unknown[]) => mockFindUnique(...args), update: jest.fn() } };
    return { __esModule: true, default: client, prisma: client };
});

const mockEvaluate = jest.fn();
const mockRecordProgressive = jest.fn();
const mockResetProgressive = jest.fn();
jest.mock('@/lib/security/rate-limit', () => ({
    ...jest.requireActual('@/lib/security/rate-limit'),
    evaluateProgressiveRateLimit: (...args: unknown[]) => mockEvaluate(...args),
    recordProgressiveFailure: (...args: unknown[]) => mockRecordProgressive(...args),
    resetProgressiveFailures: (...args: unknown[]) => mockResetProgressive(...args),
}));

import { authenticateWithPassword, type AuthenticateInput } from '@/lib/auth/credentials';

const USER = {
    id: 'user-1',
    email: 'maria@example.com',
    name: 'Maria',
    passwordHash: '$2b$12$stored',
    emailVerified: new Date('2026-01-01T00:00:00Z'),
};
const PASSWORD = 'correct-horse-battery-staple'; // pragma: allowlist secret — test-only password literal

beforeEach(() => {
    jest.clearAllMocks();
    mockEnv.AUTH_TEST_MODE = '0';
    mockEnv.RATE_LIMIT_ENABLED = '1';
    mockCheckAttempt.mockResolvedValue({ ok: true });
    mockRecordFailure.mockResolvedValue(undefined);
    mockRecordSuccess.mockResolvedValue(undefined);
    mockDummyVerify.mockResolvedValue(undefined);
    mockEvaluate.mockReturnValue({ allowed: true, delayMs: 0, retryAfterSeconds: 0 });
});

afterEach(() => {
    jest.restoreAllMocks();
});

describe('missing input', () => {
    it('refuses an absent email or password before reading any rate limit', async () => {
        const input = { requestId: 'r1' } as unknown as AuthenticateInput;
        await expect(authenticateWithPassword(input)).resolves.toEqual({ ok: false, reason: 'credentials_invalid' });
        expect(mockDummyVerify).toHaveBeenCalledWith('');
        expect(mockCheckAttempt).not.toHaveBeenCalled();
        expect(mockFindUnique).not.toHaveBeenCalled();
    });
});

describe('a progressive lockout', () => {
    beforeEach(() => {
        mockEvaluate.mockReturnValue({ allowed: false, delayMs: 0, retryAfterSeconds: 900 });
    });

    it('attributes the failure to the account the email belongs to', async () => {
        mockFindUnique.mockResolvedValue({ id: 'user-1' });
        const result = await authenticateWithPassword({ email: USER.email, password: PASSWORD });
        expect(result).toEqual({ ok: false, reason: 'rate_limited', retryAfterSeconds: 900 });
        expect(mockRecordFailure).toHaveBeenCalledWith(
            expect.objectContaining({ userId: 'user-1', reason: 'rate_limited', method: 'credentials' }),
        );
        expect(mockDummyVerify).toHaveBeenCalledWith(PASSWORD);
        expect(mockVerify).not.toHaveBeenCalled();
    });

    it('attributes the failure to nobody when the account lookup fails', async () => {
        mockFindUnique.mockRejectedValue(new Error('db down'));
        const result = await authenticateWithPassword({ email: USER.email, password: PASSWORD });
        expect(result).toEqual({ ok: false, reason: 'rate_limited', retryAfterSeconds: 900 });
        expect(mockRecordFailure).toHaveBeenCalledWith(expect.objectContaining({ userId: null, reason: 'rate_limited' }));
    });
});

describe('with the progressive layer switched off', () => {
    beforeEach(() => {
        mockEnv.AUTH_TEST_MODE = '1';
    });

    it('neither evaluates nor counts a failure for an unknown email', async () => {
        mockFindUnique.mockResolvedValue(null);
        const result = await authenticateWithPassword({ email: 'nobody@example.com', password: PASSWORD });
        expect(result).toEqual({ ok: false, reason: 'credentials_invalid' });
        expect(mockEvaluate).not.toHaveBeenCalled();
        expect(mockRecordProgressive).not.toHaveBeenCalled();
        expect(mockRecordFailure).toHaveBeenCalledWith(expect.objectContaining({ reason: 'unknown_email', userId: null }));
    });

    it('neither evaluates nor counts a wrong password', async () => {
        mockFindUnique.mockResolvedValue(USER);
        mockVerify.mockResolvedValue({ ok: false, legacyScheme: false });
        const result = await authenticateWithPassword({ email: USER.email, password: 'wrong' });
        expect(result).toEqual({ ok: false, reason: 'credentials_invalid' });
        expect(mockEvaluate).not.toHaveBeenCalled();
        expect(mockRecordProgressive).not.toHaveBeenCalled();
        expect(mockRecordFailure).toHaveBeenCalledWith(expect.objectContaining({ userId: 'user-1', reason: 'credentials_invalid' }));
    });

    it('also stays off when rate limiting is disabled', async () => {
        mockEnv.AUTH_TEST_MODE = '0';
        mockEnv.RATE_LIMIT_ENABLED = '0';
        mockFindUnique.mockResolvedValue(USER);
        mockVerify.mockResolvedValue({ ok: false, legacyScheme: false });
        await authenticateWithPassword({ email: USER.email, password: 'wrong' });
        expect(mockEvaluate).not.toHaveBeenCalled();
        expect(mockRecordProgressive).not.toHaveBeenCalled();
    });
});

describe('when the progressive key cannot be computed', () => {
    it('signs a correct password in without reading or resetting progressive state', async () => {
        jest.spyOn(crypto.subtle, 'digest').mockRejectedValue(new Error('no digest'));
        mockFindUnique.mockResolvedValue(USER);
        mockVerify.mockResolvedValue({ ok: true, legacyScheme: false });
        const result = await authenticateWithPassword({ email: ' Maria@Example.com ', password: PASSWORD });
        expect(result).toEqual({ ok: true, userId: 'user-1', email: USER.email, name: 'Maria' });
        expect(mockEvaluate).not.toHaveBeenCalled();
        expect(mockResetProgressive).not.toHaveBeenCalled();
        expect(mockRecordSuccess).toHaveBeenCalledWith(expect.objectContaining({ userId: 'user-1', method: 'credentials' }));
    });
});
