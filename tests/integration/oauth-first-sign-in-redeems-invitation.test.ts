/**
 * An invitation is redeemed only for an account that exists.
 *
 * NextAuth runs the `signIn` callback of an OAuth sign-in BEFORE it creates a
 * new person's `User`, so the callback used to redeem with the provider's
 * subject as the user id: the claim committed, the membership insert failed on
 * its foreign key, and the invitation was used up with nobody joined.
 *
 * This drives next-auth's REAL handler over the application's own
 * `authOptions` (callbacks, adapter, provider profiles) and the real database.
 * Only the identity provider is ours: a local OpenID Connect server that signs
 * the ID token, so the state, PKCE and token checks are next-auth's own.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createSign, generateKeyPairSync } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import { NextRequest } from 'next/server';

const current = new AsyncLocalStorage<NextRequest>();
jest.mock('next/headers', () => ({
    headers: async () => current.getStore()?.headers ?? new Headers(),
    cookies: async () => ({
        getAll: () => current.getStore()?.cookies.getAll() ?? [],
        get: (name: string) => current.getStore()?.cookies.get(name),
    }),
}));

import type { AuthOptions } from 'next-auth';
import { decode, type JWT } from 'next-auth/jwt';
import type { OrgContext } from '@/app-layer/types';
import { authOptions } from '@/auth';
import { POST as register } from '@/app/api/auth/register/route';
import { inviteClientPerson } from '@/app-layer/usecases/client-people';
import { inviteExternalAuditor } from '@/app-layer/usecases/external-auditors';
import { createOrgInviteToken, redeemOrgInvite } from '@/app-layer/usecases/org-invites';
import { createInviteToken, redeemInvite, redeemPendingInvitesByEmail } from '@/app-layer/usecases/tenant-invites';
import { handleNextAuthRequest } from '@/lib/auth/next-auth-host-route';
import { hashInviteToken } from '@/lib/auth/invite-token';
import { getOrgPermissions } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';
import { deleteAuditRowsForTenants, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { inviteTokenOf } from '../helpers/invite-link';
import { makeRequestContext } from '../helpers/make-context';

const prisma = prismaTestClient();
const TAG = `first-oauth-${Date.now()}`;
const APP = 'http://localhost:3000';
const DIRECTORY = '11111111-2222-4333-8444-555555555555';
const GROUP = '99999999-2222-4333-8444-555555555555';

/** The audit firm, its client's workspace, a plain workspace, one that enforces SSO, one with an Entra gate. */
const FIRM = `${TAG}-firm`;
const CLIENT_WS = `${TAG}-client`;
const PLAIN = `${TAG}-plain`;
const ENFORCING = `${TAG}-sso`;
const GATED = `${TAG}-gate`;
const TENANTS = [CLIENT_WS, PLAIN, ENFORCING, GATED];
const INVITER = `inviter@${TAG}.test`;
const emails: string[] = [INVITER];
let inviterId = '';

// ─── The identity provider ──────────────────────────────────────────

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
let idp: http.Server;
let idpOrigin = '';
/** What the next token answer says about the person. */
let person: Record<string, unknown> = {};

function idToken(issuer: string, clientId: string): string {
    const now = Math.floor(Date.now() / 1000);
    const body = `${b64({ alg: 'RS256', typ: 'JWT', kid: 'k1' })}.${b64({
        iss: issuer,
        aud: clientId,
        iat: now,
        exp: now + 300,
        ...person,
    })}`;
    return `${body}.${createSign('RSA-SHA256').update(body).sign(privateKey, 'base64url')}`;
}

type Provider = 'google' | 'microsoft-entra-id';

function options(): AuthOptions {
    return {
        ...authOptions,
        providers: authOptions.providers.map((p) => {
            if (p.id !== 'google' && p.id !== 'azure-ad' && p.id !== 'microsoft-entra-id') return p;
            const given = (p as { options?: Record<string, unknown> }).options;
            const id = (given?.id as string | undefined) ?? p.id;
            const wellKnown = `${idpOrigin}/${id}/.well-known/openid-configuration`;
            return { ...p, options: { ...given, wellKnown, clientId: id, clientSecret: 'secret' } } as unknown as typeof p; // pragma: allowlist secret
        }),
    };
}

// ─── A browser ──────────────────────────────────────────────────────

async function send(jar: Map<string, string>, path: string, form?: Record<string, string>): Promise<Response> {
    const req = new NextRequest(`${APP}${path}`, {
        method: form ? 'POST' : 'GET',
        headers: {
            host: 'localhost:3000',
            cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
            ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
        },
        body: form ? new URLSearchParams(form).toString() : undefined,
    });
    const nextauth = new URL(req.url).pathname.replace('/api/auth/', '').split('/');
    const res = await current.run(req, () => handleNextAuthRequest(req, nextauth, options()));
    keepCookies(jar, res);
    return res;
}

/** Keep the response's cookies as a browser does: one that expires at once is removed. */
function keepCookies(jar: Map<string, string>, res: Response): void {
    for (const c of res.headers.getSetCookie()) {
        const [pair] = c.split(';');
        const at = pair.indexOf('=');
        if (/;\s*max-age=0(;|$)/i.test(c)) jar.delete(pair.slice(0, at));
        else jar.set(pair.slice(0, at), decodeURIComponent(pair.slice(at + 1)));
    }
}

/** Sign in from start to finish; the claims are null when no session opened. */
async function signIn(
    provider: Provider,
    profile: Record<string, unknown>,
    inviteCookies: Record<string, string> = {},
): Promise<{ location: string; claims: JWT | null; jar: Map<string, string> }> {
    person = profile;
    const jar = new Map(Object.entries(inviteCookies));
    const { csrfToken } = (await (await send(jar, '/api/auth/csrf')).json()) as { csrfToken: string };
    const started = await send(jar, `/api/auth/signin/${provider}`, { csrfToken, callbackUrl: `${APP}/tenants`, json: 'true' });
    const authorize = new URL(((await started.json()) as { url: string }).url);
    expect(authorize.origin).toBe(idpOrigin);
    const query = new URLSearchParams({ code: 'code-1', state: authorize.searchParams.get('state') ?? '' });
    const done = await send(jar, `/api/auth/callback/${provider}?${query}`);
    return { location: done.headers.get('location') ?? '', claims: await claimsOf(jar), jar };
}

/** The claims in the browser's session cookie, which is all the edge reads. */
async function claimsOf(jar: Map<string, string>): Promise<JWT | null> {
    const session = jar.get('next-auth.session-token');
    return session ? decode({ token: session, secret: authOptions.secret! }) : null;
}

const slugsOf = (claims: JWT | null) => (claims?.memberships ?? []).map((m) => m.slug);

// ─── Fixtures ───────────────────────────────────────────────────────

function address(name: string): string {
    const email = `${name}@${TAG}.test`;
    emails.push(email);
    return email;
}

const admin = (tenantId: string) =>
    makeRequestContext('ADMIN', { tenantId, tenantSlug: tenantId, userId: inviterId });

async function workspaceInvite(tenantId: string, email: string, role: 'EDITOR' | 'READER' | 'AUDITOR' = 'EDITOR') {
    const { invite, url } = await createInviteToken(admin(tenantId), { email, role });
    return { id: invite.id, token: inviteTokenOf(url) };
}

async function firmInvite(email: string): Promise<{ id: string; token: string }> {
    const ctx: OrgContext = {
        requestId: TAG,
        userId: inviterId,
        organizationId: FIRM,
        orgSlug: FIRM,
        orgRole: 'ORG_OWNER',
        permissions: getOrgPermissions('ORG_OWNER'),
    };
    const { invite, url } = await createOrgInviteToken(ctx, { email, role: 'ORG_READER' });
    return { id: invite.id, token: inviteTokenOf(url) };
}

const userOf = (email: string) =>
    prisma.user.findUnique({
        where: { emailHash: hashForLookup(email) },
        include: { accounts: true, tenantMemberships: true, orgMemberships: true },
    });

const acceptedRows = (tenantId: string, userId: string) =>
    prisma.auditLog.count({ where: { tenantId, userId, action: 'MEMBER_INVITE_ACCEPTED' } });

const google = (email: string, extra: Record<string, unknown> = {}) => ({
    sub: `google-${email}`,
    name: 'New Person',
    email,
    email_verified: true,
    ...extra,
});
const microsoft = (email: string, extra: Record<string, unknown> = {}) => ({
    sub: `ms-${email}`,
    name: 'New Person',
    email,
    xms_edov: true,
    tid: DIRECTORY,
    ...extra,
});

const savedUrl = process.env.NEXTAUTH_URL;
const realFetch = global.fetch;

beforeAll(async () => {
    process.env.NEXTAUTH_URL = APP;
    // Only the Microsoft profile photo is asked over `fetch`; there is none.
    global.fetch = jest.fn(async () => new Response(null, { status: 404 })) as unknown as typeof fetch;
    idp = http.createServer((req, res) => {
        const [, id, ...rest] = (req.url ?? '').split('?')[0].split('/');
        const issuer = `${idpOrigin}/${id}`;
        const answer = (v: unknown) => {
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify(v));
        };
        if (rest[0] === '.well-known') {
            return answer({
                issuer,
                authorization_endpoint: `${issuer}/authorize`,
                token_endpoint: `${issuer}/token`,
                jwks_uri: `${issuer}/jwks`,
                id_token_signing_alg_values_supported: ['RS256'],
                response_types_supported: ['code'],
                subject_types_supported: ['public'],
            });
        }
        if (rest[0] === 'jwks') {
            return answer({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }] });
        }
        return answer({
            access_token: 'at',
            token_type: 'Bearer',
            expires_in: 3600,
            // Microsoft sends it, and no `Account` column holds it.
            ...(id === 'microsoft-entra-id' ? { ext_expires_in: 3600 } : {}),
            scope: 'openid',
            id_token: idToken(issuer, id),
        });
    });
    await new Promise<void>((resolve) => idp.listen(0, '127.0.0.1', resolve));
    idpOrigin = `http://127.0.0.1:${(idp.address() as AddressInfo).port}`;

    await prisma.organization.create({ data: { id: FIRM, name: 'Audit firm', slug: FIRM, productEdition: 'AUDIT' } });
    for (const id of TENANTS) {
        await prisma.tenant.create({ data: { id, name: id, slug: id, organizationId: id === CLIENT_WS ? FIRM : null } });
    }
    inviterId = (await prisma.user.create({ data: { email: INVITER, name: 'Inviter' } })).id;
    await prisma.tenantMembership.createMany({
        data: TENANTS.map((tenantId) => ({ tenantId, userId: inviterId, role: 'ADMIN' as const })),
    });
    await prisma.orgMembership.create({ data: { organizationId: FIRM, userId: inviterId, role: 'ORG_ADMIN' } });
    await prisma.tenantIdentityProvider.create({
        data: { tenantId: ENFORCING, type: 'OIDC', name: 'Own SSO', isEnabled: true, isEnforced: true, configJson: {} },
    });
    await prisma.tenantIdentityProvider.create({
        data: {
            tenantId: GATED,
            type: 'ENTRA_ID',
            name: 'Entra',
            isEnabled: true,
            configJson: { aadTenantId: DIRECTORY, clientId: DIRECTORY, enforceGroupGate: true },
        },
    });
    await prisma.tenantEntraGroupMapping.create({ data: { tenantId: GATED, aadGroupId: GROUP, role: 'AUDITOR' } });
}, 60_000);

afterAll(async () => {
    global.fetch = realFetch;
    if (savedUrl === undefined) delete process.env.NEXTAUTH_URL;
    else process.env.NEXTAUTH_URL = savedUrl;
    await new Promise((resolve) => idp.close(resolve));
    await prisma.externalAuditorGrant.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.tenantInvite.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.tenantEntraGroupMapping.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.tenantIdentityProvider.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.userSession.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await deleteOrgAuditRowsForOrganizations(prisma, [FIRM]);
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: FIRM } });
    await prisma.user.deleteMany({ where: { emailHash: { in: emails.map(hashForLookup) } } });
    await prisma.$disconnect();
});

// ─── The first sign-in of a new account ─────────────────────────────

describe('a brand-new account joins on its first sign-in', () => {
    it.each([
        ['google', google],
        ['microsoft-entra-id', microsoft],
    ] as const)('by a workspace link, with %s', async (provider, profileOf) => {
        const email = address(`link-${provider}`);
        const { id, token } = await workspaceInvite(PLAIN, email);

        const { location, claims } = await signIn(provider, profileOf(email), { inflect_invite_token: token });

        expect(location).toBe(`${APP}/tenants`);
        const user = await userOf(email);
        expect(user?.accounts).toEqual([
            expect.objectContaining({ provider, providerAccountId: profileOf(email).sub }),
        ]);
        expect(user?.tenantMemberships).toEqual([
            expect.objectContaining({ tenantId: PLAIN, role: 'EDITOR', status: 'ACTIVE', acceptedAt: expect.any(Date) }),
        ]);
        expect((await prisma.tenantInvite.findUnique({ where: { id } }))?.acceptedAt).not.toBeNull();
        // The session knows the workspace at once, and owes it a code.
        expect(claims?.userId).toBe(user!.id);
        expect(slugsOf(claims)).toEqual([PLAIN]);
        expect(claims?.mfaPending).toBe(true);
        expect(await acceptedRows(PLAIN, user!.id)).toBe(1);
    });

    it.each([
        ['google', google],
        ['microsoft-entra-id', microsoft],
    ] as const)('by a firm link, with %s', async (provider, profileOf) => {
        const email = address(`firm-${provider}`);
        const { token } = await firmInvite(email);

        const { claims } = await signIn(provider, profileOf(email), { inflect_org_invite_token: token });

        expect((await userOf(email))?.orgMemberships).toEqual([
            expect.objectContaining({ organizationId: FIRM, role: 'ORG_READER', acceptedAt: expect.any(Date) }),
        ]);
        expect(claims?.orgMemberships?.map((m) => m.slug)).toEqual([FIRM]);
    });

    it('by a Client link, at the level it carries', async () => {
        const email = address('client');
        const { url } = await inviteClientPerson(admin(CLIENT_WS), { email, level: 'MANAGER' });

        const { claims } = await signIn('google', google(email), { inflect_invite_token: inviteTokenOf(url) });

        expect((await userOf(email))?.tenantMemberships).toEqual([
            expect.objectContaining({ tenantId: CLIENT_WS, role: 'CLIENT', clientLevel: 'MANAGER', status: 'ACTIVE' }),
        ]);
        expect(claims?.memberships).toEqual([
            expect.objectContaining({ slug: CLIENT_WS, role: 'CLIENT', edition: 'AUDIT' }),
        ]);
        expect(claims?.mfaPending).toBe(true);
    });

    it('by an External auditor link, with its grant moved onto the membership', async () => {
        const email = address('external');
        const { url, grantId } = await inviteExternalAuditor(admin(PLAIN), {
            email,
            grant: {
                areas: [{ area: 'CONTROLS', canView: true, canDownload: false }],
                scopeMode: 'WORKSPACE',
                cycleIds: [],
                expiresAt: new Date(Date.now() + 86_400_000),
            },
        });

        await signIn('google', google(email), { inflect_invite_token: inviteTokenOf(url) });

        const [membership] = (await userOf(email))!.tenantMemberships;
        expect(membership).toMatchObject({ role: 'EXTERNAL_AUDITOR', status: 'ACTIVE' });
        expect(await prisma.externalAuditorGrant.findUnique({ where: { id: grantId } })).toMatchObject({
            membershipId: membership.id,
            inviteId: null,
        });
    });

    it.each([
        ['google', google],
        ['microsoft-entra-id', microsoft],
    ] as const)('by address, with no link, when %s vouches for it', async (provider, profileOf) => {
        const email = address(`address-${provider}`);
        await workspaceInvite(PLAIN, email, 'READER');
        const { claims } = await signIn(provider, profileOf(email));
        expect((await userOf(email))?.tenantMemberships).toEqual([
            expect.objectContaining({ tenantId: PLAIN, role: 'READER', status: 'ACTIVE' }),
        ]);
        expect(slugsOf(claims)).toEqual([PLAIN]);
    });

    it('not by address when Microsoft does not vouch for it, and the invitation stays open', async () => {
        const email = address('unvouched');
        const { id, token } = await workspaceInvite(PLAIN, email);
        const profile = microsoft(email, { xms_edov: false });

        const { claims } = await signIn('microsoft-entra-id', profile);
        expect(slugsOf(claims)).toEqual([]);
        expect((await prisma.tenantInvite.findUnique({ where: { id } }))?.acceptedAt).toBeNull();
        expect((await userOf(email))?.emailVerified).toBeNull();

        // The link still works: it proves the address by itself.
        expect(slugsOf((await signIn('microsoft-entra-id', profile, { inflect_invite_token: token })).claims)).toEqual([PLAIN]);
    });

    it('with the role the workspace maps its Microsoft group to', async () => {
        const email = address('mapped');
        const { token } = await workspaceInvite(GATED, email, 'READER');
        const { claims } = await signIn('microsoft-entra-id', microsoft(email, { groups: [GROUP] }), { inflect_invite_token: token });
        expect(claims?.memberships).toEqual([expect.objectContaining({ slug: GATED, role: 'AUDITOR' })]);
    });

    it('and is refused by that workspace’s group gate when no group matches', async () => {
        const email = address('gated');
        const { token } = await workspaceInvite(GATED, email, 'READER');
        const { claims } = await signIn('microsoft-entra-id', microsoft(email, { groups: [] }), { inflect_invite_token: token });
        expect((await userOf(email))?.tenantMemberships).toHaveLength(1);
        expect(claims?.entraGateDeniedTenantIds).toEqual([GATED]);
    });
});

describe('a new person invited to a workspace that enforces its own sign-in', () => {
    it('joins it and is sent to that workspace’s sign-in, with no session', async () => {
        const email = address('sso');
        const { token } = await workspaceInvite(ENFORCING, email);
        const { location, claims } = await signIn('google', google(email), { inflect_invite_token: token });
        expect(claims).toBeNull();
        expect(new URL(location, APP).searchParams.get('error')).toBe(`sso_required:${ENFORCING}`);
        // What its SSO needs to admit them: the account and the membership.
        expect((await userOf(email))?.tenantMemberships).toEqual([
            expect.objectContaining({ tenantId: ENFORCING, status: 'ACTIVE' }),
        ]);
    });
});

// ─── Accounts that existed already ──────────────────────────────────

describe('an existing account', () => {
    it('holding the same address is linked and joins, once', async () => {
        const email = address('existing');
        const before = await prisma.user.create({ data: { email, name: 'Existing', emailVerified: new Date() } });
        const { token } = await workspaceInvite(PLAIN, email);

        const { claims } = await signIn('google', google(email), { inflect_invite_token: token });

        const user = await userOf(email);
        expect(user?.id).toBe(before.id);
        expect(user?.name).toBe('Existing');
        expect(user?.accounts).toHaveLength(1);
        expect(user?.tenantMemberships).toHaveLength(1);
        expect(slugsOf(claims)).toEqual([PLAIN]);
        expect(await acceptedRows(PLAIN, before.id)).toBe(1);
    });

    it('returning with the same provider keeps one account, and a second sign-in redeems nothing more', async () => {
        const email = address('returning');
        const first = await signIn('google', google(email));
        expect(slugsOf(first.claims)).toEqual([]);
        const { token } = await workspaceInvite(PLAIN, email);

        await signIn('google', google(email), { inflect_invite_token: token });
        const again = await signIn('google', google(email), { inflect_invite_token: token });

        const user = await userOf(email);
        expect(user?.id).toBe(first.claims?.userId);
        expect(user?.accounts).toHaveLength(1);
        expect(slugsOf(again.claims)).toEqual([PLAIN]);
        expect(await acceptedRows(PLAIN, user!.id)).toBe(1);
    });
});

// ─── A password account for a firm's invitation ─────────────────────

describe('a firm invitation answered with a password', () => {
    /** Register with the browser's cookies, then sign in with the password. */
    async function registerAndSignIn(jar: Map<string, string>, email: string): Promise<JWT | null> {
        const password = 'a long enough passphrase 42';
        const req = new NextRequest(`${APP}/api/auth/register`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') },
            body: JSON.stringify({ action: 'register', email, password, name: 'Firm Person' }),
        });
        const res = await current.run(req, () => register(req, { params: Promise.resolve({}) } as never));
        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({ tenant: null });
        keepCookies(jar, res);

        const { csrfToken } = (await (await send(jar, '/api/auth/csrf')).json()) as { csrfToken: string };
        await send(jar, '/api/auth/callback/credentials', { csrfToken, email, password, json: 'true' });
        return claimsOf(jar);
    }

    it('registers the account, and the sign-in after it joins the firm', async () => {
        const email = address('firm-password');
        const { token } = await firmInvite(email);
        const claims = await registerAndSignIn(new Map([['inflect_org_invite_token', token]]), email);
        expect(claims?.orgMemberships?.map((m) => m.slug)).toEqual([FIRM]);
        expect((await userOf(email))?.tenantMemberships).toEqual([]);
    });

    it('leaves open an invitation the same browser holds for somebody else', async () => {
        const email = address('shared-browser');
        const { token } = await firmInvite(email);
        const other = await workspaceInvite(PLAIN, address('shared-browser-other'));
        const claims = await registerAndSignIn(
            new Map([['inflect_invite_token', other.token], ['inflect_org_invite_token', token]]),
            email,
        );
        expect(claims?.orgMemberships?.map((m) => m.slug)).toEqual([FIRM]);
        expect((await prisma.tenantInvite.findUnique({ where: { id: other.id } }))?.acceptedAt).toBeNull();
    });
});

// ─── An organization joined while signed in (/no-tenant) ────────────

describe('a membership granted after the session opened', () => {
    it('reaches the cookie the edge reads through the session update, not a plain read', async () => {
        const email = address('granted-later');
        const { jar, claims } = await signIn('google', google(email));
        await prisma.orgMembership.create({ data: { organizationId: FIRM, userId: claims!.userId!, role: 'ORG_READER' } });

        await send(jar, '/api/auth/session');
        expect((await claimsOf(jar))?.orgMemberships).toEqual([]);

        // What `refreshSessionClaims` posts.
        const { csrfToken } = (await (await send(jar, '/api/auth/csrf')).json()) as { csrfToken: string };
        await send(jar, '/api/auth/session', { csrfToken, data: '' });
        expect((await claimsOf(jar))?.orgMemberships?.map((m) => m.slug)).toEqual([FIRM]);
    });
});

// ─── The second line ────────────────────────────────────────────────

describe('a user id that names no account', () => {
    it('never uses up an invitation', async () => {
        const email = address('nobody');
        const workspace = await workspaceInvite(PLAIN, email);
        const firm = await firmInvite(email);
        const userId = 'google-subject-108';

        await expect(redeemInvite({ token: workspace.token, userId, userEmail: email })).rejects.toMatchObject({ status: 404 });
        await expect(redeemOrgInvite({ token: firm.token, userId, userEmail: email })).rejects.toMatchObject({ status: 404 });
        await expect(redeemPendingInvitesByEmail({ userId, userEmail: email })).rejects.toMatchObject({ status: 404 });

        const open = { acceptedAt: null, revokedAt: null };
        expect(await prisma.tenantInvite.findUnique({ where: { tokenHash: hashInviteToken(workspace.token) } })).toMatchObject(open);
        expect(await prisma.orgInvite.findUnique({ where: { tokenHash: hashInviteToken(firm.token) } })).toMatchObject(open);
    });
});
