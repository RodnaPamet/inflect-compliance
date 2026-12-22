/**
 * The MFA challenge checks a code against the workspace in its URL.
 *
 * It used to check every code against the session's primary workspace, the
 * only one whose policy sign-in ever asked. Now the session's other
 * workspaces can be pending too (src/lib/auth/workspace-mfa.ts). Their
 * challenge pages must verify THAT workspace's enrolment, and must refuse a
 * workspace the person is not an active member of.
 */
const verifyMfaChallenge = jest.fn(async (..._args: unknown[]): Promise<{ success: boolean; message: string; remaining?: number }> => ({
    success: true,
    message: 'ok',
    remaining: 4,
}));
jest.mock('@/app-layer/usecases/mfa-challenge', () => ({
    verifyMfaChallenge: (...args: unknown[]) => verifyMfaChallenge(...args),
}));
jest.mock('@/lib/security/session-tracker', () => ({
    currentSessionIdOf: jest.fn(async () => 'sess-1'),
}));
jest.mock('@/auth', () => ({
    auth: jest.fn(async () => ({ user: { id: 'user-1', tenantId: 't-alpha', role: 'EDITOR' } })),
}));

const memberships: Record<string, string> = {};
jest.mock('@/lib/prisma', () => ({
    __esModule: true,
    default: {
        tenant: {
            findUnique: jest.fn(async ({ where }: { where: { slug: string } }) =>
                ({ alpha: { id: 't-alpha' }, beta: { id: 't-beta' }, gamma: { id: 't-gamma' } })[where.slug] ?? null),
        },
        tenantMembership: {
            findUnique: jest.fn(async ({ where }: { where: { tenantId_userId: { tenantId: string } } }) => {
                const status = memberships[where.tenantId_userId.tenantId];
                return status ? { status } : null;
            }),
        },
    },
}));

import { NextRequest } from 'next/server';
import { POST } from '@/app/api/t/[tenantSlug]/security/mfa/challenge/verify/route';
import { clearAllRateLimits } from '@/lib/security/rate-limit';

async function verifyAt(slug: string) {
    const req = new NextRequest(`http://localhost:3000/api/t/${slug}/security/mfa/challenge/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: '123456' }),
    });
    return POST(req, { params: Promise.resolve({ tenantSlug: slug }) });
}

/** One wrong code at `slug`'s challenge: the response status. */
async function wrongCodeAt(slug: string): Promise<number> {
    verifyMfaChallenge.mockResolvedValueOnce({ success: false, message: 'Invalid', remaining: 0 });
    const { status } = await verifyAt(slug);
    // A refused request never reached the check, so its answer is still queued.
    if (status === 429) verifyMfaChallenge.mockReset().mockResolvedValue({ success: true, message: 'ok' });
    return status;
}

beforeEach(() => {
    clearAllRateLimits();
    verifyMfaChallenge.mockReset().mockResolvedValue({ success: true, message: 'ok', remaining: 4 });
    for (const k of Object.keys(memberships)) delete memberships[k];
    memberships['t-alpha'] = 'ACTIVE';
    memberships['t-beta'] = 'ACTIVE';
    memberships['t-gamma'] = 'DEACTIVATED';
});

describe("the MFA challenge verifies the URL's workspace", () => {
    it("checks a code at beta's challenge against beta, not the session's primary workspace", async () => {
        const res = await verifyAt('beta');
        expect(res.status).toBe(200);
        expect(verifyMfaChallenge).toHaveBeenCalledWith('user-1', 't-beta', '123456', expect.any(Number), 'sess-1');
    });

    it("still checks the primary workspace's code at the primary's challenge", async () => {
        await verifyAt('alpha');
        expect(verifyMfaChallenge).toHaveBeenCalledWith('user-1', 't-alpha', '123456', expect.any(Number), 'sess-1');
    });

    it('refuses a workspace the person is not an active member of, and checks no code', async () => {
        expect((await verifyAt('gamma')).status).toBe(400);
        expect((await verifyAt('nowhere')).status).toBe(400);
        expect(verifyMfaChallenge).not.toHaveBeenCalled();
    });
});

describe('the attempts at one workspace are counted for that workspace', () => {
    it('a correct code in another workspace does not clear the count', async () => {
        for (let i = 0; i < 4; i += 1) expect(await wrongCodeAt('alpha')).toBe(200);
        expect((await verifyAt('beta')).status).toBe(200);

        expect(await wrongCodeAt('alpha')).toBe(200);
        expect(await wrongCodeAt('alpha')).toBe(429);
    });

    it('a correct code in the same workspace clears it', async () => {
        for (let i = 0; i < 4; i += 1) await wrongCodeAt('alpha');
        expect((await verifyAt('alpha')).status).toBe(200);
        for (let i = 0; i < 5; i += 1) expect(await wrongCodeAt('alpha')).toBe(200);
    });

    it('running out in one workspace leaves the others open', async () => {
        for (let i = 0; i < 5; i += 1) await wrongCodeAt('alpha');
        expect(await wrongCodeAt('alpha')).toBe(429);
        expect((await verifyAt('beta')).status).toBe(200);
    });
});

describe('wrong codes are also counted for the person, across their workspaces', () => {
    it('no correct code clears that count, in any workspace', async () => {
        memberships['t-gamma'] = 'ACTIVE';
        // Ten wrong codes, with a correct one at the same workspace before
        // every two of them, so no workspace's own count ever runs out.
        for (const slug of ['alpha', 'beta', 'gamma', 'alpha', 'beta']) {
            expect((await verifyAt(slug)).status).toBe(200);
            expect(await wrongCodeAt(slug)).toBe(200);
            expect(await wrongCodeAt(slug)).toBe(200);
        }

        verifyMfaChallenge.mockClear();
        const refused = await verifyAt('gamma');
        expect(refused.status).toBe(429);
        expect((await refused.json()).retryAfterMs).toBeGreaterThan(0);
        expect(verifyMfaChallenge).not.toHaveBeenCalled();
    });

    it('a correct code spends none of it, so many workspaces can be opened in a row', async () => {
        for (let i = 0; i < 15; i += 1) {
            expect((await verifyAt(i % 2 === 0 ? 'alpha' : 'beta')).status).toBe(200);
        }
    });

    it('it ends by itself', async () => {
        const start = Date.now();
        const clock = jest.spyOn(Date, 'now').mockReturnValue(start);
        try {
            for (const slug of ['alpha', 'beta']) {
                for (let i = 0; i < 5; i += 1) await wrongCodeAt(slug);
            }
            clock.mockReturnValue(start + 10 * 60 * 1000);
            expect((await verifyAt('alpha')).status).toBe(429);
            clock.mockReturnValue(start + 31 * 60 * 1000);
            expect((await verifyAt('alpha')).status).toBe(200);
        } finally {
            clock.mockRestore();
        }
    });
});
