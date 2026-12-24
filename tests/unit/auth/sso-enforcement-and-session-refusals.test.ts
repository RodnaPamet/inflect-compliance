/**
 * "Enforce SSO" at its edges, and the SSO session's parsers: a break-glass
 * password session whose account cannot be read is refused, a sign-in that
 * enforcement would leave with no workspace names the enforcing workspace,
 * and only a known hand-off refusal or a well-formed workspace slug is read.
 */
const mockUserFindUnique = jest.fn();
const mockProviderFindMany = jest.fn();

jest.mock('@/lib/prisma', () => {
    const client = {
        user: { findUnique: (...args: unknown[]) => mockUserFindUnique(...args) },
        tenantIdentityProvider: { findMany: (...args: unknown[]) => mockProviderFindMany(...args) },
    };
    return { __esModule: true, default: client, prisma: client };
});

import {
    assertSsoEnforcementAdmits,
    SSO_REQUIRED_REFUSAL,
    workspaceRequiringSso,
} from '@/lib/auth/sso-enforcement';
import { parseSsoHandoffRefusal, ssoHandoffRefusalCode, ssoWorkspaceParam } from '@/lib/auth/sso-session';
import { ForbiddenError } from '@/lib/errors/types';

function enforcing(...tenantIds: string[]) {
    mockProviderFindMany.mockImplementation(async ({ where }: { where: { tenantId: { in: string[] } } }) =>
        tenantIds.filter((t) => where.tenantId.in.includes(t)).map((tenantId) => ({ tenantId })),
    );
}

beforeEach(() => {
    mockUserFindUnique.mockReset();
    mockProviderFindMany.mockReset();
});

describe('assertSsoEnforcementAdmits', () => {
    it('refuses a break-glass password session whose account cannot be read, as having no password', async () => {
        enforcing('t1');
        mockUserFindUnique.mockResolvedValue(null);
        const attempt = assertSsoEnforcementAdmits({ userId: 'u1', signInMethod: 'credentials' }, 't1', 'OWNER');
        await expect(attempt).rejects.toBeInstanceOf(ForbiddenError);
        await expect(
            assertSsoEnforcementAdmits({ userId: 'u1', signInMethod: 'credentials' }, 't1', 'OWNER'),
        ).rejects.toThrow(SSO_REQUIRED_REFUSAL);
        expect(mockUserFindUnique).toHaveBeenCalledWith({ where: { id: 'u1' }, select: { passwordHash: true } });
    });

    it('admits a break-glass ADMIN who signed in with a password they hold', async () => {
        enforcing('t1');
        mockUserFindUnique.mockResolvedValue({ passwordHash: '$2b$10$hash' });
        await expect(
            assertSsoEnforcementAdmits({ userId: 'u1', signInMethod: 'credentials' }, 't1', 'ADMIN'),
        ).resolves.toBeUndefined();
    });
});

describe('workspaceRequiringSso', () => {
    it('is null for an account that cannot be read, and asks nothing about enforcement', async () => {
        mockUserFindUnique.mockResolvedValue(null);
        await expect(workspaceRequiringSso('u1', 'credentials')).resolves.toBeNull();
        expect(mockProviderFindMany).not.toHaveBeenCalled();
    });

    it('names the enforcing workspace when enforcement leaves the person no workspace', async () => {
        enforcing('t2');
        mockUserFindUnique.mockResolvedValue({
            passwordHash: '$2b$10$hash',
            tenantMemberships: [{ tenantId: 't2', role: 'EDITOR', tenant: { slug: 'acme' } }],
        });
        await expect(workspaceRequiringSso('u1', 'credentials')).resolves.toBe('acme');
    });

    it('is null when a break-glass OWNER keeps the enforcing workspace with their password', async () => {
        enforcing('t2');
        mockUserFindUnique.mockResolvedValue({
            passwordHash: '$2b$10$hash',
            tenantMemberships: [{ tenantId: 't2', role: 'OWNER', tenant: { slug: 'acme' } }],
        });
        await expect(workspaceRequiringSso('u1', 'credentials')).resolves.toBeNull();
    });

    it('still refuses an OWNER signing in with Google', async () => {
        enforcing('t2');
        mockUserFindUnique.mockResolvedValue({
            passwordHash: '$2b$10$hash',
            tenantMemberships: [{ tenantId: 't2', role: 'OWNER', tenant: { slug: 'acme' } }],
        });
        await expect(workspaceRequiringSso('u1', 'oauth')).resolves.toBe('acme');
    });
});

describe('parseSsoHandoffRefusal', () => {
    it('reads each known refusal from its code', () => {
        expect(parseSsoHandoffRefusal(ssoHandoffRefusalCode('EXPIRED'))).toBe('EXPIRED');
    });

    it('is null for an unknown reason behind the prefix, and for another error', () => {
        expect(parseSsoHandoffRefusal('sso_handoff_STOLEN')).toBeNull();
        expect(parseSsoHandoffRefusal('CredentialsSignin')).toBeNull();
        expect(parseSsoHandoffRefusal(undefined)).toBeNull();
    });
});

describe('ssoWorkspaceParam', () => {
    it('takes a well-formed workspace slug', () => {
        expect(ssoWorkspaceParam('acme-corp-2')).toBe('acme-corp-2');
    });

    it('refuses a value that is not a string, is too long or is not slug-shaped', () => {
        expect(ssoWorkspaceParam(['acme'])).toBeNull();
        expect(ssoWorkspaceParam('a'.repeat(101))).toBeNull();
        expect(ssoWorkspaceParam('-acme')).toBeNull();
        expect(ssoWorkspaceParam('Acme')).toBeNull();
        expect(ssoWorkspaceParam('acme/../x')).toBeNull();
    });
});
