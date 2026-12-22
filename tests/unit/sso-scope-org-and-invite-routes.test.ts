/**
 * The flat routes that name no workspace: an organization list, a new
 * organization, and joining through an invitation.
 *
 * A session opened by a workspace's single sign-on reaches that workspace and
 * nothing else (`src/lib/auth/sso-session.ts`), so `getOrgCtx` refuses it every
 * organization. These routes build no context, so they ask for themselves, and
 * they ask before anything is read, created or claimed: a refused invitation is
 * still there for the person to accept from a session of their own.
 */
import { NextRequest } from 'next/server';

const authMock = jest.fn();
const orgMembershipFindMany = jest.fn();
const transaction = jest.fn();
const redeemInviteMock = jest.fn();
const redeemOrgInviteMock = jest.fn();

jest.mock('@/auth', () => ({
    __esModule: true,
    auth: (...a: unknown[]) => authMock(...a),
    authOptions: {},
    signOut: jest.fn(),
}));

jest.mock('@/lib/prisma', () => {
    const client = {
        orgMembership: { findMany: (...a: unknown[]) => orgMembershipFindMany(...a) },
        $transaction: (...a: unknown[]) => transaction(...a),
    };
    return { __esModule: true, default: client, prisma: client };
});

jest.mock('@/app-layer/usecases/org-provisioning', () => ({
    __esModule: true,
    provisionOrgAdminToTenants: jest.fn(async () => ({ created: 0, skipped: 0, totalConsidered: 0 })),
}));
jest.mock('@/app-layer/usecases/org-dashboard-presets', () => ({
    __esModule: true,
    seedDefaultOrgDashboard: jest.fn(async () => undefined),
}));
jest.mock('@/app-layer/usecases/tenant-invites', () => ({
    __esModule: true,
    previewInviteByToken: jest.fn(),
    redeemInvite: (...a: unknown[]) => redeemInviteMock(...a),
}));
jest.mock('@/app-layer/usecases/org-invites', () => ({
    __esModule: true,
    previewOrgInviteByToken: jest.fn(),
    redeemOrgInvite: (...a: unknown[]) => redeemOrgInviteMock(...a),
}));

import { GET as listOrgs, POST as createOrg } from '@/app/api/org/route';
import { POST as acceptInvite } from '@/app/api/invites/[token]/route';
import { POST as acceptOrgInvite } from '@/app/api/org/invite/[token]/route';
import { inviteRefusal } from '@/lib/invite-refusals';

const WORKSPACES = [
    { slug: 'acme', role: 'EDITOR', tenantId: 't-acme' },
    { slug: 'beta', role: 'ADMIN', tenantId: 't-beta' },
];

function signedIn(over: Record<string, unknown> = {}) {
    authMock.mockResolvedValue({
        user: {
            id: 'u1',
            email: 'person@example.com',
            tenantId: 't-acme',
            role: 'EDITOR',
            memberships: WORKSPACES,
            ssoTenantId: null,
            mfaPending: false,
            mfaPendingTenantIds: [],
            ...over,
        },
        expires: new Date(Date.now() + 60_000).toISOString(),
    });
}

const get = () => listOrgs(new NextRequest('http://localhost/api/org'), { params: Promise.resolve({}) });
const create = () =>
    createOrg(
        new NextRequest('http://localhost/api/org', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name: 'New Org', slug: 'new-org' }),
        }),
        { params: Promise.resolve({}) },
    );
const token = { params: Promise.resolve({ token: 'tok' }) };
const accept = () =>
    acceptInvite(new NextRequest('http://localhost/api/invites/tok', { method: 'POST' }), token);
const acceptOrg = () =>
    acceptOrgInvite(new NextRequest('http://localhost/api/org/invite/tok', { method: 'POST' }), token);

beforeEach(() => {
    jest.clearAllMocks();
    orgMembershipFindMany.mockResolvedValue([
        {
            role: 'ORG_OWNER',
            organization: { id: 'o1', slug: 'org-one', name: 'Org One', createdAt: new Date() },
        },
    ]);
    transaction.mockResolvedValue({ id: 'o2', name: 'New Org', slug: 'new-org' });
    redeemInviteMock.mockResolvedValue({ tenantId: 't-new', slug: 'new', role: 'READER' });
    redeemOrgInviteMock.mockResolvedValue({ organizationId: 'o3', organizationSlug: 'joined', role: 'ORG_READER' });
});

describe('a session of the person’s own', () => {
    beforeEach(() => signedIn());

    it('lists its organizations and creates one', async () => {
        const listed = await get();
        expect(listed.status).toBe(200);
        expect((await listed.json()).organizations).toHaveLength(1);
        expect((await create()).status).toBe(201);
    });

    it('joins through both kinds of invitation', async () => {
        expect((await accept()).status).toBe(200);
        expect((await acceptOrg()).status).toBe(200);
    });
});

describe('a session one workspace’s single sign-on opened', () => {
    beforeEach(() => signedIn({ ssoTenantId: 't-acme', memberships: [WORKSPACES[0]] }));

    it('is refused the organization list, unread', async () => {
        const res = await get();
        expect(res.status).toBe(403);
        expect(orgMembershipFindMany).not.toHaveBeenCalled();
    });

    it('creates no organization', async () => {
        const res = await create();
        expect(res.status).toBe(403);
        expect(transaction).not.toHaveBeenCalled();
    });

    it.each([
        ['a workspace', accept, redeemInviteMock],
        ['an organization', acceptOrg, redeemOrgInviteMock],
    ])('leaves an invitation to %s unclaimed, and says why', async (_what, act, redeem) => {
        const res = await act();
        expect(res.status).toBe(403);
        expect(redeem).not.toHaveBeenCalled();
        expect(inviteRefusal(await res.json())).toBe('INVITE_SSO_SESSION');
    });
});

describe('a session that still owes a workspace its code', () => {
    it.each([
        ['the primary workspace', { mfaPending: true }],
        ['another workspace', { mfaPendingTenantIds: ['t-beta'] }],
    ])('reaches no organization while %s waits', async (_which, owed) => {
        signedIn(owed);
        const listed = await get();
        const created = await create();
        expect([listed.status, created.status]).toEqual([403, 403]);
        expect((await listed.json()).error.message).toBe('MFA verification required');
        expect(orgMembershipFindMany).not.toHaveBeenCalled();
        expect(transaction).not.toHaveBeenCalled();
    });
});
