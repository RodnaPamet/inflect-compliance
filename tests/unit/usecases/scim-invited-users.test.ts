/**
 * SCIM users who have an account and have not joined
 * (`src/app-layer/usecases/scim-invited-users.ts`).
 *
 * The round trip runs against the database in
 * tests/integration/scim-existing-account-joins-by-invitation.test.ts. This
 * suite holds what a real sequence cannot put in order: the invitation
 * changing between the read and the withdrawal.
 */
const mockInviteThroughScim = jest.fn();
const mockWithdrawScimInvite = jest.fn();
const mockAudit = jest.fn();
const mockMail = jest.fn();
const mockFindInvite = jest.fn();

jest.mock('@/lib/prisma', () => ({
    __esModule: true,
    default: {
        tenantInvite: { findFirst: (...args: unknown[]) => mockFindInvite(...args) },
        tenant: { findUnique: async () => ({ slug: 'acme' }) },
    },
}));
jest.mock('@/lib/email/invite-email', () => ({ sendInviteEmail: (...args: unknown[]) => mockMail(...args) }));
jest.mock('@/app-layer/events/scim-audit', () => ({ emitScimAudit: (...args: unknown[]) => mockAudit(...args) }));
jest.mock('@/app-layer/usecases/tenant-invites', () => ({
    ...jest.requireActual('@/app-layer/usecases/tenant-invites'),
    inviteThroughScim: (...args: unknown[]) => mockInviteThroughScim(...args),
    withdrawScimInvite: (...args: unknown[]) => mockWithdrawScimInvite(...args),
}));

import {
    changeInvitedScimUser,
    toInvitedScimUser,
    withdrawScimUser,
} from '@/app-layer/usecases/scim-invited-users';
import type { ScimInvite } from '@/app-layer/usecases/tenant-invites';

const ctx = { tenantId: 'tenant-1', tokenId: 'tok-1', tokenLabel: 'directory' };
const base = 'https://app.example.test';
const at = new Date('2026-12-01T09:00:00.000Z');

function invitation(over: Partial<ScimInvite> = {}): ScimInvite {
    return {
        id: 'invite-1',
        email: 'person@example.test',
        role: 'READER',
        acceptedAt: null,
        revokedAt: null,
        expiresAt: new Date(Date.now() + 3_600_000),
        createdAt: at,
        updatedAt: at,
        ...over,
    };
}

beforeEach(() => {
    jest.clearAllMocks();
    mockFindInvite.mockImplementation(async () => invitation());
});

describe('a SCIM user who has not joined', () => {
    it('is the invitation and what this request sent, and never active', () => {
        expect(toInvitedScimUser(invitation(), base, 'Sent Name')).toEqual({
            schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
            id: 'invite-1',
            userName: 'person@example.test',
            name: { formatted: 'Sent Name', givenName: 'Sent', familyName: 'Name' },
            displayName: 'Sent Name',
            emails: [{ value: 'person@example.test', type: 'work', primary: true }],
            active: false,
            meta: {
                resourceType: 'User',
                created: at.toISOString(),
                lastModified: at.toISOString(),
                location: `${base}/api/scim/v2/Users/invite-1`,
            },
        });
        // Not even an accepted invitation reads as active: a member does.
        expect(toInvitedScimUser(invitation({ acceptedAt: at }), base).active).toBe(false);
    });

    it('answers 409 when the person joined while the withdrawal ran, and records no withdrawal', async () => {
        mockWithdrawScimInvite.mockResolvedValue(false);
        await expect(withdrawScimUser(ctx, invitation(), 'DELETE')).rejects.toMatchObject({ status: 409 });
        expect(mockAudit).not.toHaveBeenCalled();
    });

    it('withdraws nothing when no invitation is in force', async () => {
        await withdrawScimUser(ctx, invitation({ revokedAt: at }), 'DELETE');
        await withdrawScimUser(ctx, invitation({ expiresAt: at }), 'DELETE');
        expect(mockWithdrawScimInvite).not.toHaveBeenCalled();
    });

    it('is not written to again by `active: true` while the invitation stands', async () => {
        const user = await changeInvitedScimUser(ctx, invitation(), { active: true, operation: 'PATCH' }, base);
        expect(user.active).toBe(false);
        expect(mockInviteThroughScim).not.toHaveBeenCalled();
        expect(mockMail).not.toHaveBeenCalled();
    });
});
