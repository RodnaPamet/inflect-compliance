/**
 * Infleqt Audit 0H — the side doors, against the real database.
 *
 * Each surface below reaches a workspace without a tenant context builder, so
 * the edition gate in `getTenantCtx` never sees it. Owner decision (0H,
 * 2026-12-10): Infleqt Audit admits none of them. A workspace under an
 * audit-edition organization is refused at each; a workspace under an
 * Inflect Compliance organization, and one with no organization, is not.
 *
 * `tests/unit/edition-route-walk.test.ts` holds the population; this file
 * holds the behaviour, through the lookups the surfaces actually run.
 */
import { PrismaClient } from '@prisma/client';
import { NextRequest } from 'next/server';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { EDITION_SIDE_DOORS, sideDoorTenantWhere } from '@/lib/edition/edition';
import { tenantRefusesSideDoor } from '@/lib/edition/tenant-edition';
import { authorizeDeviceReport, generateDeviceToken } from '@/lib/auth/device-token-auth';
import { getPublicTrustCenter } from '@/lib/trust-center/public';
import { getPublicGatedDocuments } from '@/lib/trust-center/gated';
import { authenticateGrantCaller } from '@/app-layer/usecases/entra-grant-auth';
import { GRANT_ENDPOINT_PATH } from '@/lib/integrations/outbound-endpoint';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { exchangeMcpToken, verifyMcpCredential } from '@/lib/mcp/auth';
import { startWorkflowRun } from '@/app-layer/usecases/workflow-runs';
import { makeRequestContext } from '../helpers/make-context';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const ORG = { audit: `sd-audit-${SUITE}`, compliance: `sd-comp-${SUITE}` };
const T = {
    audit: `sd-a-${SUITE}`, // under the audit-edition organization
    compliance: `sd-c-${SUITE}`, // under an Inflect Compliance organization
    alone: `sd-n-${SUITE}`, // no organization
};
const ALL = Object.values(T);
const USER = `sd-user-${SUITE}`;
const orgIds: Record<string, string> = {};
const deviceTokens: Record<string, string> = {};
const apiKeys: Record<string, string> = {};
const connections: Record<string, string> = {};

beforeAll(async () => {
    orgIds.audit = (await prisma.organization.create({ data: { name: ORG.audit, slug: ORG.audit, productEdition: 'AUDIT' } })).id;
    orgIds.compliance = (await prisma.organization.create({ data: { name: ORG.compliance, slug: ORG.compliance } })).id;
    await prisma.user.create({ data: { id: USER, email: `${USER}@example.test`, emailHash: `h-${USER}`, name: 'Side Door' } });
    const parent: Record<string, string | null> = { [T.audit]: orgIds.audit, [T.compliance]: orgIds.compliance, [T.alone]: null };
    for (const t of ALL) {
        await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: parent[t] } });
        await prisma.tenantMembership.create({ data: { tenantId: t, userId: USER, role: 'OWNER', status: 'ACTIVE' } });
        await prisma.trustCenter.create({ data: { tenantId: t, slug: `tc-${t}`, displayName: t, enabled: true } });

        const device = generateDeviceToken();
        await prisma.tenantDeviceToken.create({
            data: { tenantId: t, name: 'laptop agent', tokenHash: device.tokenHash, tokenPrefix: device.tokenPrefix, createdById: USER },
        });
        deviceTokens[t] = device.plaintext;

        const key = generateApiKey();
        await prisma.tenantApiKey.create({
            data: { tenantId: t, name: 'mcp', keyHash: key.keyHash, keyPrefix: key.keyPrefix, scopes: ['mcp:read'], createdById: USER },
        });
        apiKeys[t] = key.plaintext;

        connections[t] = (
            await prisma.integrationConnection.create({
                data: { tenantId: t, provider: 'mcp-server', name: 'grant endpoint', isEnabled: true, configJson: {} },
            })
        ).id;
    }
});

afterAll(async () => {
    await deleteAuditRowsForTenants(prisma, ALL);
    await prisma.integrationConnection.deleteMany({ where: { tenantId: { in: ALL } } });
    await prisma.tenantApiKey.deleteMany({ where: { tenantId: { in: ALL } } });
    await prisma.tenantDeviceToken.deleteMany({ where: { tenantId: { in: ALL } } });
    await prisma.trustCenter.deleteMany({ where: { tenantId: { in: ALL } } });
    // The last-OWNER trigger refuses deleting a workspace's only OWNER, so the
    // memberships go with triggers off, as the other suites tear them down.
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = ANY($1::text[])`, ALL);
    });
    await prisma.tenant.deleteMany({ where: { id: { in: ALL } } });
    await prisma.user.deleteMany({ where: { id: USER } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgIds) } } });
    await prisma.$disconnect();
});

const mcpReq = (key: string) =>
    new NextRequest('http://localhost/api/mcp', { method: 'POST', headers: new Headers({ authorization: `Bearer ${key}` }) });
const reasonOf = (err: unknown) => (err as { details?: { reason?: string } }).details?.reason;

describe('the lookup fragment, as the database reads it', () => {
    it.each([...EDITION_SIDE_DOORS])('%s: an audit-edition workspace is not found; the others are', async (door) => {
        const found = await prisma.tenant.findMany({
            where: { id: { in: ALL }, ...sideDoorTenantWhere(door) },
            select: { id: true },
        });
        expect(found.map((t) => t.id).sort()).toEqual([T.alone, T.compliance].sort());
    });

    it('the direct read agrees', async () => {
        expect(await tenantRefusesSideDoor({ tenantId: T.audit }, 'a2a')).toBe(true);
        expect(await tenantRefusesSideDoor({ tenantId: T.compliance }, 'a2a')).toBe(false);
        expect(await tenantRefusesSideDoor({ tenantId: T.alone }, 'a2a')).toBe(false);
    });
});

describe('device-agent reports', () => {
    it('are refused for an audit-edition workspace, as an authenticated caller refused', async () => {
        expect(await authorizeDeviceReport(deviceTokens[T.audit], T.audit)).toEqual({ ok: false, status: 403 });
    });

    it('are accepted for every other workspace', async () => {
        for (const t of [T.compliance, T.alone]) {
            expect(await authorizeDeviceReport(deviceTokens[t], t)).toEqual({ ok: true, tenantId: t });
        }
    });
});

describe('the public trust center', () => {
    it('reads as unpublished for an audit-edition workspace, and as published otherwise', async () => {
        expect(await getPublicTrustCenter(`tc-${T.audit}`)).toBeNull();
        expect(await getPublicGatedDocuments(`tc-${T.audit}`)).toBeNull();
        for (const t of [T.compliance, T.alone]) {
            expect(await getPublicTrustCenter(`tc-${t}`)).not.toBeNull();
            expect(await getPublicGatedDocuments(`tc-${t}`)).not.toBeNull();
        }
    });
});

describe('MCP', () => {
    it('refuses an audit-edition workspace’s key at the endpoint and at the token exchange', async () => {
        await expect(verifyMcpCredential(mcpReq(apiKeys[T.audit]))).rejects.toMatchObject({ details: { reason: 'NOT_IN_EDITION' } });
        await expect(
            exchangeMcpToken(apiKeys[T.audit], { audience: ['get_harness_register'] }, { method: 'POST', path: '/api/mcp/token' }),
        ).rejects.toMatchObject({ details: { reason: 'NOT_IN_EDITION' } });
    });

    it('verifies every other workspace’s key', async () => {
        for (const t of [T.compliance, T.alone]) {
            const verified = await verifyMcpCredential(mcpReq(apiKeys[t]));
            expect(verified.keyCtx.tenantId).toBe(t);
        }
    });
});

describe('the grant endpoints', () => {
    it('refuse a connection in an audit-edition workspace before its secret is opened', async () => {
        const auth = await authenticateGrantCaller(`Bearer ${connections[T.audit]}.not-the-secret`, GRANT_ENDPOINT_PATH);
        expect(auth).toEqual({ ok: false, refusal: { kind: 'not_in_edition', attributable: true, tenantId: T.audit } });
    });

    it('carry on to the secret check for every other workspace', async () => {
        for (const t of [T.compliance, T.alone]) {
            const auth = await authenticateGrantCaller(`Bearer ${connections[t]}.not-the-secret`, GRANT_ENDPOINT_PATH);
            expect(auth.ok).toBe(false);
            expect(!auth.ok && auth.refusal.kind).not.toBe('not_in_edition');
        }
    });
});

describe('agent runs', () => {
    const ctxFor = (tenantId: string) => ({ ...makeRequestContext('OWNER', { tenantId, userId: USER }), tenantSlug: tenantId });

    it('start none in an audit-edition workspace, whatever is asked for', async () => {
        await expect(startWorkflowRun(ctxFor(T.audit), 'no-such-workflow')).rejects.toMatchObject({ details: { reason: 'NOT_IN_EDITION' } });
    });

    it('are refused for their own reasons, never the edition, elsewhere', async () => {
        for (const t of [T.compliance, T.alone]) {
            const outcome = await startWorkflowRun(ctxFor(t), 'no-such-workflow').then(
                () => 'started',
                (err: unknown) => reasonOf(err) ?? 'other refusal',
            );
            expect(outcome).not.toBe('NOT_IN_EDITION');
        }
    });
});
