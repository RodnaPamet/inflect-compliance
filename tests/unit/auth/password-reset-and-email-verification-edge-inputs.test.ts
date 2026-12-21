/**
 * Password reset and email verification at their edges: an absent or blank
 * address or token is refused before any lookup, a mailer that throws a
 * non-Error is logged by its string and still never fails the request, a
 * verification link for a deleted account is spent and refused, and an
 * already-verified address keeps its first verification time.
 */
const mockPrisma = {
    user: { findUnique: jest.fn(), update: jest.fn() },
    passwordResetToken: { findUnique: jest.fn(), create: jest.fn(), deleteMany: jest.fn(), updateMany: jest.fn(), update: jest.fn() },
    verificationToken: { findUnique: jest.fn(), create: jest.fn(), deleteMany: jest.fn(), delete: jest.fn() },
    userSession: { updateMany: jest.fn() },
    $transaction: jest.fn(),
};
jest.mock('@/lib/prisma', () => ({ __esModule: true, default: mockPrisma }));

const mockSendEmail = jest.fn();
jest.mock('@/lib/mailer', () => ({ sendEmail: (...args: unknown[]) => mockSendEmail(...args) }));

const mockWarn = jest.fn();
jest.mock('@/lib/observability/logger', () => ({
    logger: { warn: (...args: unknown[]) => mockWarn(...args), info: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const mockDelivery = jest.fn();
jest.mock('@/lib/observability/metrics', () => ({
    recordVerificationEmailDelivery: (...args: unknown[]) => mockDelivery(...args),
}));

const mockEmailVerified = jest.fn();
jest.mock('@/lib/auth/security-events', () => ({
    recordPasswordResetRequested: jest.fn(async () => undefined),
    recordPasswordResetCompleted: jest.fn(async () => undefined),
    recordPasswordChanged: jest.fn(async () => undefined),
    recordEmailVerificationIssued: jest.fn(async () => undefined),
    recordEmailVerified: (...args: unknown[]) => mockEmailVerified(...args),
}));
jest.mock('@/lib/security/encryption', () => ({ hashForLookup: (s: string) => `lookup:${s}` }));
jest.mock('@/lib/auth/passwords', () => ({ hashPassword: jest.fn(async () => 'NEW_HASH'), verifyPassword: jest.fn() }));

import {
    accountHasPassword,
    consumePasswordReset,
    issuePasswordReset,
} from '@/lib/auth/password-management';
import { consumeEmailVerification, issueEmailVerification } from '@/lib/auth/email-verification';

beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.$transaction.mockImplementation((ops: Promise<unknown>[]) => Promise.all(ops));
    mockPrisma.verificationToken.delete.mockResolvedValue({});
    mockEmailVerified.mockResolvedValue(undefined);
});

describe('issuePasswordReset', () => {
    it('does nothing for an absent or blank address', async () => {
        await expect(issuePasswordReset(undefined as unknown as string)).resolves.toBeUndefined();
        await expect(issuePasswordReset('   ')).resolves.toBeUndefined();
        expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
        expect(mockSendEmail).not.toHaveBeenCalled();
    });

    it('logs a non-Error mailer failure by its string and still resolves', async () => {
        mockPrisma.user.findUnique.mockResolvedValue({ id: 'u1', email: 'elena@example.com', passwordHash: 'h' });
        mockSendEmail.mockRejectedValue('smtp refused');
        await expect(issuePasswordReset('Elena@Example.com')).resolves.toBeUndefined();
        expect(mockPrisma.passwordResetToken.create).toHaveBeenCalledTimes(1);
        expect(mockWarn).toHaveBeenCalledWith('password-reset email send failed', {
            component: 'auth',
            userId: 'u1',
            error: 'smtp refused',
        });
    });
});

describe('consumePasswordReset', () => {
    it('refuses an absent token as invalid without a lookup', async () => {
        await expect(consumePasswordReset(undefined as unknown as string, 'new-pass')).resolves.toEqual({
            ok: false,
            reason: 'invalid',
        });
        expect(mockPrisma.passwordResetToken.findUnique).not.toHaveBeenCalled();
    });
});

describe('accountHasPassword', () => {
    it('is true only for an account holding a password hash', async () => {
        mockPrisma.user.findUnique.mockResolvedValueOnce({ passwordHash: 'h' });
        await expect(accountHasPassword('u1')).resolves.toBe(true);
        mockPrisma.user.findUnique.mockResolvedValueOnce({ passwordHash: null });
        await expect(accountHasPassword('u1')).resolves.toBe(false);
        mockPrisma.user.findUnique.mockResolvedValueOnce(null);
        await expect(accountHasPassword('missing')).resolves.toBe(false);
    });
});

describe('issueEmailVerification', () => {
    it('throws for an absent or blank address and stores no token', async () => {
        await expect(issueEmailVerification(undefined as unknown as string, { userId: 'u1' })).rejects.toThrow(
            'issueEmailVerification: empty email',
        );
        await expect(issueEmailVerification('  ', { userId: 'u1' })).rejects.toThrow('issueEmailVerification: empty email');
        expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });

    it('counts a failed send and logs a non-Error failure by its string', async () => {
        mockSendEmail.mockRejectedValue('mailbox full');
        await expect(issueEmailVerification('elena@example.com', { userId: 'u1', flow: 'resend' })).resolves.toBeUndefined();
        expect(mockDelivery).toHaveBeenCalledWith({ outcome: 'failed', flow: 'resend' });
        expect(mockWarn).toHaveBeenCalledWith(
            'verification email send failed',
            expect.objectContaining({ userId: 'u1', flow: 'resend', error: 'mailbox full' }),
        );
    });
});

describe('consumeEmailVerification', () => {
    it('refuses an absent or blank token as invalid without a lookup', async () => {
        await expect(consumeEmailVerification(undefined as unknown as string)).resolves.toEqual({ ok: false, reason: 'invalid' });
        await expect(consumeEmailVerification('   ')).resolves.toEqual({ ok: false, reason: 'invalid' });
        expect(mockPrisma.verificationToken.findUnique).not.toHaveBeenCalled();
    });

    it('spends and refuses a link whose account no longer exists', async () => {
        mockPrisma.verificationToken.findUnique.mockResolvedValue({
            identifier: 'gone@example.com',
            token: 'hash',
            expires: new Date(Date.now() + 60_000),
        });
        mockPrisma.user.findUnique.mockResolvedValue(null);
        await expect(consumeEmailVerification('raw-token')).resolves.toEqual({ ok: false, reason: 'invalid' });
        expect(mockPrisma.verificationToken.delete).toHaveBeenCalledTimes(1);
        expect(mockPrisma.$transaction).not.toHaveBeenCalled();
        expect(mockEmailVerified).not.toHaveBeenCalled();
    });

    it('keeps the first verification time of an already-verified address', async () => {
        mockPrisma.verificationToken.findUnique.mockResolvedValue({
            identifier: 'georgi@example.com',
            token: 'hash',
            expires: new Date(Date.now() + 60_000),
        });
        mockPrisma.user.findUnique.mockResolvedValue({
            id: 'u2',
            email: 'georgi@example.com',
            emailVerified: new Date('2026-01-01T00:00:00Z'),
        });
        await expect(consumeEmailVerification('raw-token')).resolves.toEqual({
            ok: true,
            userId: 'u2',
            email: 'georgi@example.com',
        });
        expect(mockPrisma.user.update).not.toHaveBeenCalled();
        expect(mockPrisma.$transaction.mock.calls[0][0]).toHaveLength(1);
        expect(mockEmailVerified).toHaveBeenCalledWith({ userId: 'u2', email: 'georgi@example.com' });
    });
});
