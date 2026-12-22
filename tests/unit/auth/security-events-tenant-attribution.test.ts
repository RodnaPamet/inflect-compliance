/**
 * Auth security events: which tenant a sign-in event is filed under. A caller
 * that names the tenant is believed without a membership read; an event with
 * no user is a log line only; an audit write that fails with a non-Error is
 * logged as text; a claimed account with no active membership writes no row.
 */
import { strictMock } from '../../helpers/strict-mock';

const mockFindFirst = jest.fn();
jest.mock('@/lib/prisma', () => ({
    __esModule: true,
    default: { tenantMembership: { findFirst: (...a: unknown[]) => mockFindFirst(...a) } },
}));

const mockAppend = jest.fn();
jest.mock('@/lib/audit', () =>
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntry: (...a: unknown[]) => mockAppend(...a),
    }),
);

const mockInfo = jest.fn();
const mockWarn = jest.fn();
jest.mock('@/lib/observability/logger', () => ({
    __esModule: true,
    logger: { info: (...a: unknown[]) => mockInfo(...a), warn: (...a: unknown[]) => mockWarn(...a), error: jest.fn(), debug: jest.fn() },
}));

import {
    AUTH_ACTIONS,
    hashEmailForLog,
    recordLoginSuccess,
    recordUnverifiedAccountClaimed,
} from '@/lib/auth/security-events';

beforeEach(() => {
    mockFindFirst.mockReset();
    mockAppend.mockReset().mockResolvedValue({ id: 'a1' });
    mockInfo.mockReset();
    mockWarn.mockReset();
});

describe('recordLoginSuccess', () => {
    it('files the row under the tenant the caller named, without reading a membership', async () => {
        await recordLoginSuccess({ email: 'elena@example.com', userId: 'u-1', tenantId: 't-9', method: 'sso', requestId: 'r-1' });
        expect(mockFindFirst).not.toHaveBeenCalled();
        expect(mockInfo).toHaveBeenCalledWith('auth login succeeded', {
            component: 'auth',
            event: 'login_success',
            method: 'sso',
            userId: 'u-1',
            tenantId: 't-9',
            identifierHash: hashEmailForLog('elena@example.com'),
            requestId: 'r-1',
        });
        expect(mockAppend).toHaveBeenCalledTimes(1);
        expect(mockAppend.mock.calls[0][0]).toMatchObject({
            tenantId: 't-9',
            userId: 'u-1',
            action: AUTH_ACTIONS.LOGIN_SUCCESS,
            requestId: 'r-1',
        });
    });

    it('is a log line only when no user is known, whatever tenant is named', async () => {
        await recordLoginSuccess({ email: 'elena@example.com', tenantId: 't-9', method: 'credentials' });
        expect(mockInfo.mock.calls[0][1]).toMatchObject({ userId: undefined, tenantId: 't-9' });
        expect(mockFindFirst).not.toHaveBeenCalled();
        expect(mockAppend).not.toHaveBeenCalled();
    });

    it('logs an audit failure that is not an Error as text, and does not throw', async () => {
        mockAppend.mockRejectedValue('chain locked');
        await expect(
            recordLoginSuccess({ email: 'georgi@example.com', userId: 'u-2', tenantId: 't-2', method: 'google' }),
        ).resolves.toBeUndefined();
        expect(mockWarn).toHaveBeenCalledWith('auth audit write failed', {
            component: 'auth',
            action: AUTH_ACTIONS.LOGIN_SUCCESS,
            error: 'chain locked',
        });
    });
});

describe('recordUnverifiedAccountClaimed', () => {
    const claim = {
        userId: 'u-3',
        email: 'petar@example.com',
        method: 'microsoft-entra-id' as const,
        removedPassword: true,
        removedProviderLinks: 2,
        requestId: 'r-3',
    };

    it('writes the claim under the user\'s primary tenant, counts only', async () => {
        mockFindFirst.mockResolvedValue({ tenantId: 't-3' });
        await recordUnverifiedAccountClaimed(claim);
        expect(mockFindFirst).toHaveBeenCalledWith({
            where: { userId: 'u-3', status: 'ACTIVE' },
            orderBy: { createdAt: 'asc' },
            select: { tenantId: true },
        });
        expect(mockAppend).toHaveBeenCalledTimes(1);
        const row = mockAppend.mock.calls[0][0];
        expect(row).toMatchObject({ tenantId: 't-3', userId: 'u-3', action: AUTH_ACTIONS.UNVERIFIED_ACCOUNT_CLAIMED });
        expect(row.detailsJson.auth).toEqual({
            method: 'microsoft-entra-id',
            identifierHash: hashEmailForLog('petar@example.com'),
            reason: undefined,
            removedPassword: true,
            removedProviderLinks: 2,
        });
    });

    it('writes no row for a user with no active membership, or when the read fails', async () => {
        mockFindFirst.mockResolvedValue(null);
        await recordUnverifiedAccountClaimed(claim);
        mockFindFirst.mockRejectedValue(new Error('db down'));
        await recordUnverifiedAccountClaimed(claim);
        expect(mockAppend).not.toHaveBeenCalled();
        expect(mockWarn).toHaveBeenCalledTimes(2);
        expect(mockWarn.mock.calls[0][0]).toBe('auth unverified account claimed by verified sign-in');
    });
});
