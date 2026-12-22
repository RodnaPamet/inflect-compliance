/**
 * `boundSessionOf`: the sign-in session a short-lived credential is bound to
 * (Islestone module A25a), from the claims of the request's own session JWT.
 */
import type { NextRequest } from 'next/server';

const mockFindUser = jest.fn();
jest.mock('@/lib/prisma', () => ({ __esModule: true, prisma: { user: { findUnique: mockFindUser } }, default: {} }));
const mockGetToken = jest.fn();
jest.mock('next-auth/jwt', () => ({ getToken: (...args: unknown[]) => mockGetToken(...args) }));

import { boundSessionOf } from '@/lib/security/session-tracker';

const req = {} as NextRequest;

beforeEach(() => jest.resetAllMocks());

describe('boundSessionOf', () => {
    it('names the session and the version its token was minted with, and reads nobody', async () => {
        mockGetToken.mockResolvedValue({ sub: 'u1', userSessionId: 'sess-1', sessionVersion: 3 });
        await expect(boundSessionOf(req, 'u1')).resolves.toEqual({ userSessionId: 'sess-1', sessionVersion: 3 });
        expect(mockFindUser).not.toHaveBeenCalled();
    });

    it("binds a token that predates the version to the person's present one", async () => {
        mockGetToken.mockResolvedValue({ sub: 'u1', userSessionId: 'sess-1' });
        mockFindUser.mockResolvedValue({ sessionVersion: 7 });
        await expect(boundSessionOf(req, 'u1')).resolves.toEqual({ userSessionId: 'sess-1', sessionVersion: 7 });
        expect(mockFindUser).toHaveBeenCalledWith({ where: { id: 'u1' }, select: { sessionVersion: true } });
    });

    it.each([
        ['no session token', null],
        ['a token minted without a session row', { sub: 'u1', sessionVersion: 3 }],
    ])('is null for %s', async (_name, token) => {
        mockGetToken.mockResolvedValue(token);
        await expect(boundSessionOf(req, 'u1')).resolves.toBeNull();
    });

    it('is null when the person is gone', async () => {
        mockGetToken.mockResolvedValue({ sub: 'u1', userSessionId: 'sess-1' });
        mockFindUser.mockResolvedValue(null);
        await expect(boundSessionOf(req, 'u1')).resolves.toBeNull();
    });
});
