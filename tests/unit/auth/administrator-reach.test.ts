/**
 * How far an administrator's act on a member's ACCOUNT may reach: everywhere
 * when the person joined this workspace themselves or belongs to no other
 * customer, and only this workspace otherwise.
 */
const tenantFindUnique = jest.fn();
const membershipFindMany = jest.fn();
const orgMembershipFindMany = jest.fn();
jest.mock('@/lib/prisma', () => ({
    __esModule: true,
    prisma: {
        tenant: { findUnique: (...a: unknown[]) => tenantFindUnique(...a) },
        tenantMembership: { findMany: (...a: unknown[]) => membershipFindMany(...a) },
        orgMembership: { findMany: (...a: unknown[]) => orgMembershipFindMany(...a) },
    },
}));

import { belongingToAnotherCustomer, readPersonReach, splitByReach } from '@/lib/auth/membership-agreement';

interface MembershipRead {
    where: { acceptedAt?: unknown; userId: { in: string[] }; tenant?: Record<string, unknown> };
}

let agreed: string[];
let inOtherWorkspaces: string[];
let inOtherOrganizations: string[];

beforeEach(() => {
    jest.clearAllMocks();
    agreed = [];
    inOtherWorkspaces = [];
    inOtherOrganizations = [];
    tenantFindUnique.mockResolvedValue({ organizationId: 'org' });
    membershipFindMany.mockImplementation(async ({ where }: MembershipRead) =>
        (where.acceptedAt ? agreed : inOtherWorkspaces)
            .filter((id) => where.userId.in.includes(id))
            .map((userId) => ({ userId })),
    );
    orgMembershipFindMany.mockImplementation(async ({ where }: MembershipRead) =>
        inOtherOrganizations.filter((id) => where.userId.in.includes(id)).map((userId) => ({ userId })),
    );
});

it('asks nothing about nobody', async () => {
    await expect(belongingToAnotherCustomer('t', [])).resolves.toEqual(new Set());
    await expect(splitByReach('t', [])).resolves.toEqual({ everywhere: [], thisWorkspace: [] });
    expect(tenantFindUnique).not.toHaveBeenCalled();
    expect(membershipFindMany).not.toHaveBeenCalled();
});

it('counts a workspace outside the organization, one of no organization included, and another organization', async () => {
    inOtherWorkspaces = ['u1'];
    inOtherOrganizations = ['u2'];
    await expect(belongingToAnotherCustomer('t', ['u1', 'u2', 'u3'])).resolves.toEqual(new Set(['u1', 'u2']));
    expect(membershipFindMany.mock.calls[0][0].where).toMatchObject({
        tenantId: { not: 't' },
        tenant: { deletedAt: null, OR: [{ organizationId: null }, { organizationId: { not: 'org' } }] },
    });
    expect(orgMembershipFindMany.mock.calls[0][0].where).toMatchObject({ organizationId: { not: 'org' } });
});

it.each([
    ['belongs to no organization', { organizationId: null }],
    ['is not found', null],
])('treats every other workspace and organization as another customer when this one %s', async (_name, tenant) => {
    tenantFindUnique.mockResolvedValue(tenant);
    await belongingToAnotherCustomer('t', ['u1']);
    expect(membershipFindMany.mock.calls[0][0].where.tenant).toEqual({ deletedAt: null });
    expect(orgMembershipFindMany.mock.calls[0][0].where).toEqual({ userId: { in: ['u1'] } });
});

it('reaches everywhere the person who agreed, and the person with no other customer', async () => {
    agreed = ['joined'];
    inOtherWorkspaces = ['joined', 'provisioned'];
    await expect(splitByReach('t', ['joined', 'provisioned', 'only-here'])).resolves.toEqual({
        everywhere: ['joined', 'only-here'],
        thisWorkspace: ['provisioned'],
    });
    expect(membershipFindMany.mock.calls[0][0].where).toMatchObject({
        tenantId: 't',
        status: 'ACTIVE',
        acceptedAt: { not: null },
    });
});

it('answers for one person', async () => {
    inOtherOrganizations = ['provisioned'];
    await expect(readPersonReach('t', 'provisioned')).resolves.toBe('THIS_WORKSPACE');
    await expect(readPersonReach('t', 'only-here')).resolves.toBe('EVERYWHERE');
});
