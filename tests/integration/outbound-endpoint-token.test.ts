/**
 * AN OUTBOUND ENDPOINT ADMITS ONLY A TOKEN INFLECT ISSUED FOR IT.
 *
 * `/api/mcp/entra-grant` and `/api/mcp/entra-service-principal` answer our own
 * dispatch and nobody else. Their credential is therefore a value Inflect
 * generated for one connection and one endpoint path — never one typed into the
 * connection form, however well formed — and their write tools answer only
 * while that connection's rung is one a write may be sent at.
 *
 * Driven through the routes' real `POST` against a real database. Only the two
 * modules that talk to Microsoft Graph are replaced, so "the directory was not
 * asked" is observed rather than inferred.
 */
const grantSpy = jest.fn();
const revokeSpy = jest.fn();
const readGrantSpy = jest.fn();
jest.mock('@/app-layer/usecases/entra-grant-dispatch', () => ({
    ...jest.requireActual('@/app-layer/usecases/entra-grant-dispatch'),
    grantTimeBoundedAccess: (...a: unknown[]) => grantSpy(...a),
    revokeAccessAssignment: (...a: unknown[]) => revokeSpy(...a),
    readAccessAssignments: (...a: unknown[]) => readGrantSpy(...a),
}));
const disableSpy = jest.fn();
const readPrincipalSpy = jest.fn();
jest.mock('@/app-layer/usecases/entra-service-principal-dispatch', () => ({
    ...jest.requireActual('@/app-layer/usecases/entra-service-principal-dispatch'),
    disableServicePrincipal: (...a: unknown[]) => disableSpy(...a),
    readServicePrincipalState: (...a: unknown[]) => readPrincipalSpy(...a),
}));

import { MembershipStatus, Role, type PrismaClient } from '@prisma/client';
import { NextRequest } from 'next/server';

import { prismaTestClient, resetDatabase } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';
import { upsertIntegrationConnection } from '@/app-layer/usecases/integrations';
import { mintMcpServerToken, readOutboundTokenState } from '@/app-layer/usecases/mcp-server-token';
import { POST as grantPost } from '@/app/api/mcp/entra-grant/route';
import { POST as principalPost } from '@/app/api/mcp/entra-service-principal/route';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const T = 'outtok-tenant';
const ORIGIN = 'https://inflect.example.test';
const GRANT = '/api/mcp/entra-grant';
const PRINCIPAL = '/api/mcp/entra-service-principal';
const TYPED = 'typed-into-the-form-by-hand-0001'; // pragma: allowlist secret — a fixture

const WRITES = [
    { path: GRANT, tool: 'grant_time_bounded_access', spy: grantSpy },
    { path: GRANT, tool: 'revoke_access_assignment', spy: revokeSpy },
    { path: PRINCIPAL, tool: 'disable_service_principal', spy: disableSpy },
] as const;
const READS = [
    { path: GRANT, tool: 'read_access_assignments', spy: readGrantSpy },
    { path: PRINCIPAL, tool: 'read_service_principal_state', spy: readPrincipalSpy },
] as const;
const ALL_SPIES = [...WRITES, ...READS].map((t) => t.spy);

let ctx: ReturnType<typeof makeRequestContext>;

beforeAll(async () => {
    await resetDatabase(prisma);
    const email = `owner@${T}.test`;
    await prisma.tenant.deleteMany({ where: { id: T } });
    await prisma.user.deleteMany({ where: { emailHash: hashForLookup(email) } });
    await createTenantWithDek({ id: T, name: T, slug: T });
    const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } });
    await prisma.tenantMembership.create({
        data: { tenantId: T, userId: user.id, role: Role.OWNER, status: MembershipStatus.ACTIVE },
    });
    ctx = makeRequestContext('OWNER', { tenantId: T, tenantSlug: T, userId: user.id });
});

afterAll(async () => {
    await deleteAuditRowsForTenants(prisma, [T]);
    await prisma.$disconnect();
});

beforeEach(async () => {
    for (const spy of ALL_SPIES) {
        spy.mockReset();
        spy.mockResolvedValue({ ok: true, requestId: 'req-1', assignments: {}, servicePrincipal: {} });
    }
    await prisma.integrationConnection.deleteMany({ where: { tenantId: T } });
});

let made = 0;
async function connectionTo(url: string): Promise<string> {
    const saved = await upsertIntegrationConnection(ctx, {
        provider: 'mcp-server',
        name: `outbound ${++made}`,
        configJson: { url },
    });
    return saved.id;
}

/** The connection form's own path: an administrator types the whole header. */
async function typeCredential(id: string, header: string): Promise<void> {
    await upsertIntegrationConnection(ctx, {
        id,
        provider: 'mcp-server',
        secrets: { authorization: header },
    });
}

async function setRung(id: string, externalWriteMode: string | null): Promise<void> {
    await prisma.integrationConnection.update({ where: { id }, data: { externalWriteMode } });
}

async function issue(id: string): Promise<string> {
    const minted = await mintMcpServerToken(ctx, id, ORIGIN);
    if (!minted.ok) throw new Error(`mint refused: ${minted.refusal.kind}`);
    return minted.token;
}

async function call(path: string, header: string, tool: string): Promise<{
    status: number;
    challenge: string | null;
    refused: string | null;
}> {
    const req = new NextRequest(`${ORIGIN}${path}`, {
        method: 'POST',
        headers: { authorization: header, 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: {} } }),
    });
    const post = path === GRANT ? grantPost : principalPost;
    const res = await post(req, { params: Promise.resolve({}) });
    const body = (await res.json()) as { result?: { isError?: boolean; content: { text: string }[] } };
    return {
        status: res.status,
        challenge: res.headers.get('www-authenticate'),
        refused: body.result?.isError ? body.result.content[0].text : null,
    };
}

async function deniedReasons(connectionId: string): Promise<unknown[]> {
    const rows = await prisma.auditLog.findMany({
        where: { tenantId: T, entityId: connectionId, action: 'AUTHZ_DENIED' },
        orderBy: { createdAt: 'asc' },
    });
    return rows.map((r) => (r.detailsJson as { reason?: unknown }).reason);
}

describe('a credential typed into the connection form', () => {
    it.each([...WRITES, ...READS])('is not accepted at $path for $tool', async ({ path, tool, spy }) => {
        const id = await connectionTo(`${ORIGIN}${path}`);
        await setRung(id, 'AUTOMATIC');
        await typeCredential(id, `Bearer ${id}.${TYPED}`);

        const answer = await call(path, `Bearer ${id}.${TYPED}`, tool);

        expect(answer.status).toBe(401);
        expect(spy).not.toHaveBeenCalled();
        expect(await deniedReasons(id)).toEqual(['token_not_issued']);
        // What the Test button and a journal row show an operator.
        expect(answer.challenge).toBe('Bearer error="token_not_issued"');
    });

    it('is not accepted after a token was issued, and ends the issued one', async () => {
        const id = await connectionTo(`${ORIGIN}${GRANT}`);
        await setRung(id, 'PROPOSE_ONLY');
        const issued = await issue(id);
        await typeCredential(id, `Bearer ${id}.${TYPED}`);

        expect((await call(GRANT, `Bearer ${id}.${TYPED}`, 'grant_time_bounded_access')).status).toBe(401);
        expect((await call(GRANT, issued, 'grant_time_bounded_access')).status).toBe(401);
        expect(grantSpy).not.toHaveBeenCalled();
    });
});

describe('an issued token', () => {
    it.each([...WRITES, ...READS])('reaches $tool at $path', async ({ path, tool, spy }) => {
        const id = await connectionTo(`${ORIGIN}${path}`);
        await setRung(id, 'PROPOSE_ONLY');

        const answer = await call(path, await issue(id), tool);

        expect(answer).toMatchObject({ status: 200, refused: null });
        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy.mock.calls[0][0]).toMatchObject({ tenantId: T });
    });

    it('stops working when another is issued', async () => {
        const id = await connectionTo(`${ORIGIN}${GRANT}`);
        const first = await issue(id);
        const second = await issue(id);

        expect((await call(GRANT, first, 'read_access_assignments')).status).toBe(401);
        expect((await call(GRANT, second, 'read_access_assignments')).status).toBe(200);
    });

    it.each([
        { issuedFor: GRANT, presentedAt: PRINCIPAL, tool: 'disable_service_principal', spy: disableSpy },
        { issuedFor: PRINCIPAL, presentedAt: GRANT, tool: 'grant_time_bounded_access', spy: grantSpy },
    ])('issued for $issuedFor is refused at $presentedAt', async ({ issuedFor, presentedAt, tool, spy }) => {
        const id = await connectionTo(`${ORIGIN}${issuedFor}`);
        await setRung(id, 'AUTOMATIC');
        const token = await issue(id);

        expect((await call(presentedAt, token, tool)).status).toBe(401);

        // And the connection naming the other endpoint does not carry it over.
        await prisma.integrationConnection.update({
            where: { id },
            data: { configJson: { url: `${ORIGIN}${presentedAt}` } },
        });
        expect((await call(presentedAt, token, tool)).status).toBe(401);

        expect(spy).not.toHaveBeenCalled();
        expect(await deniedReasons(id)).toEqual(['wrong_endpoint', 'token_not_issued']);
    });

    it('is issued only for one of these endpoints on this deployment', async () => {
        for (const url of [
            `https://elsewhere.example.test${GRANT}`,
            `${ORIGIN}/api/mcp`,
            `${ORIGIN}${GRANT}/more`,
            `${ORIGIN}:8443${GRANT}`,
        ]) {
            const id = await connectionTo(url);
            const minted = await mintMcpServerToken(ctx, id, ORIGIN);
            expect({ url, ok: minted.ok }).toEqual({ url, ok: false });
            const row = await prisma.integrationConnection.findUniqueOrThrow({ where: { id } });
            expect(row.secretEncrypted).toBeNull();
        }
    });
});

describe('what the external-write page says about the token', () => {
    it('is what the endpoint itself would decide, at every step', async () => {
        const id = await connectionTo(`${ORIGIN}${GRANT}`);
        const state = () => readOutboundTokenState(ctx, id);
        expect(await state()).toBe('NOT_ISSUED');

        await typeCredential(id, `Bearer ${id}.${TYPED}`);
        expect(await state()).toBe('NOT_ISSUED');

        await issue(id);
        expect(await state()).toBe('ISSUED');

        await prisma.integrationConnection.update({
            where: { id },
            data: { configJson: { url: `${ORIGIN}${PRINCIPAL}` } },
        });
        expect(await state()).toBe('NOT_ISSUED');

        await issue(id);
        expect(await state()).toBe('ISSUED');
        await typeCredential(id, `Bearer ${id}.${TYPED}`);
        expect(await state()).toBe('NOT_ISSUED');
    });

    it('is nothing for a connection to another server', async () => {
        expect(await readOutboundTokenState(ctx, await connectionTo('https://mcp.example.test/x'))).toBeNull();
        expect(await readOutboundTokenState(ctx, 'no-such-connection')).toBeNull();
    });
});

describe("the connection's rung", () => {
    // NULL is a connection nobody has moved; PROPOSE is a rung that no longer
    // exists and must not read as one that does.
    it.each([null, 'DISABLED', 'DRY_RUN', 'PROPOSE'])('%s refuses every write tool and still reads', async (mode) => {
        for (const { path, tool, spy } of WRITES) {
            const id = await connectionTo(`${ORIGIN}${path}`);
            await setRung(id, mode);
            const answer = await call(path, await issue(id), tool);

            expect(answer.status).toBe(200);
            expect(answer.refused).toMatch(/external-write/i);
            expect(spy).not.toHaveBeenCalled();
            expect(await deniedReasons(id)).toEqual(['write_not_permitted_at_rung']);
        }
        for (const { path, tool, spy } of READS) {
            const id = await connectionTo(`${ORIGIN}${path}`);
            await setRung(id, mode);
            expect(await call(path, await issue(id), tool)).toMatchObject({ status: 200, refused: null });
            expect(spy).toHaveBeenCalledTimes(1);
        }
    });

    it.each(['PROPOSE_ONLY', 'AUTOMATIC'])('%s admits every write tool', async (mode) => {
        for (const { path, tool, spy } of WRITES) {
            const id = await connectionTo(`${ORIGIN}${path}`);
            await setRung(id, mode);
            expect(await call(path, await issue(id), tool)).toMatchObject({ status: 200, refused: null });
            expect(spy).toHaveBeenCalledTimes(1);
        }
    });
});
