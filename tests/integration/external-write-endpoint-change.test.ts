/**
 * WHAT WAS GRANTED AND REVIEWED FOR ONE SERVER ENDS WHEN THE CONNECTION MOVES.
 *
 * The rung, the accepted tool definitions, the approved parameter sets and the
 * prior-state pairings are keyed by the connection, and each was a decision
 * about the server it called at the time. A save that names another address
 * ends all four; a save that keeps the address ends none. A write authorised
 * for the old address is not sent to the new one.
 */
const callToolMock = jest.fn();
jest.mock('@/app-layer/integrations/mcp/client', () => ({
    ...jest.requireActual('@/app-layer/integrations/mcp/client'),
    callTool: (...a: unknown[]) => callToolMock(...a),
}));
jest.mock('@/app-layer/integrations/mcp/token', () => ({
    ...jest.requireActual('@/app-layer/integrations/mcp/token'),
    authorizationFor: jest.fn(async () => 'Bearer test-token'),
}));

import { MembershipStatus, Role, type PrismaClient } from '@prisma/client';

import { prismaTestClient, resetDatabase } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';
import { externalToolName } from '@/lib/mcp/external-tool-name';
import { upsertIntegrationConnection } from '@/app-layer/usecases/integrations';
import { getExternalWritePolicy } from '@/app-layer/usecases/external-write-policy';
import { openApprovedExternalWrite } from '@/app-layer/usecases/external-write-approval';
import { getJournalWrite } from '@/app-layer/usecases/external-write-journal';
import { runExternalWriteDispatch } from '@/app-layer/usecases/external-write-dispatch';
import { reconcileAcceptedExternalWrites } from '@/app-layer/usecases/external-write-reconcile';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const T = 'extmove-tenant';
const FIRST_URL = 'https://first.example.test/mcp';
const SECOND_URL = 'https://second.example.test/mcp';
const AUTH = { authorization: 'Bearer fixture-value-19c4' }; // pragma: allowlist secret — a fixture
const HASH = 'a'.repeat(64);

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

beforeEach(() => {
    callToolMock.mockReset();
});

/** A connection an owner took to AUTOMATIC, with everything reviewed for it. */
async function reviewedConnection(name: string): Promise<{ id: string; write: string; read: string }> {
    const saved = await upsertIntegrationConnection(ctx, {
        provider: 'mcp-server',
        name,
        configJson: { url: FIRST_URL },
        secrets: AUTH,
    });
    const write = externalToolName(saved.id, 'set_work_email');
    const read = externalToolName(saved.id, 'get_worker');
    await prisma.integrationConnection.update({
        where: { id: saved.id },
        data: { externalWriteMode: 'AUTOMATIC', externalWriteModeSince: new Date('2026-01-01T00:00:00Z') },
    });
    for (const toolName of [write, read]) {
        await prisma.mcpToolManifestPin.create({
            data: {
                tenantId: T,
                toolName,
                descriptionHash: HASH,
                schemaHash: HASH,
                manifestHash: HASH,
                approvalSource: 'APPROVED',
                approvedByUserId: ctx.userId,
            },
        });
    }
    await prisma.externalToolParameterSet.create({
        data: {
            tenantId: T,
            toolName: write,
            label: 'offboard',
            parameters: { reason: 'offboarding' },
            parametersHash: HASH,
            approvalSource: 'BASELINE',
        },
    });
    await prisma.externalToolPriorStateRead.create({
        data: { tenantId: T, writeToolName: write, readToolName: read, approvedByUserId: ctx.userId },
    });
    return { id: saved.id, write, read };
}

async function reviewedFor(connection: { write: string; read: string }) {
    const names = [connection.write, connection.read];
    return {
        pins: await prisma.mcpToolManifestPin.count({ where: { tenantId: T, toolName: { in: names } } }),
        parameterSets: await prisma.externalToolParameterSet.count({ where: { tenantId: T, toolName: { in: names } } }),
        pairings: await prisma.externalToolPriorStateRead.count({ where: { tenantId: T, writeToolName: { in: names } } }),
    };
}

async function openWrite(
    connection: { id: string; write: string },
    asked: { advertisedToolName: string; priorState: unknown } = {
        advertisedToolName: 'set_work_email',
        priorState: { workEmail: 'a@example.test' },
    },
): Promise<string> {
    return openApprovedExternalWrite(ctx, {
        id: `prp_${connection.id}`,
        payloadJson: JSON.stringify({
            connectionId: connection.id,
            connectionName: 'moved',
            endpointUrl: FIRST_URL,
            toolName: connection.write,
            arguments: { employeeEmail: 'a@example.test' },
            ...asked,
        }),
        agentId: null,
        runId: null,
    });
}

describe('saving a connection with another address', () => {
    it('ends the rung and everything reviewed for the old server, and only for that connection', async () => {
        const moved = await reviewedConnection('moved');
        const untouched = await reviewedConnection('untouched');
        const before = new Date();

        await upsertIntegrationConnection(ctx, {
            id: moved.id,
            provider: 'mcp-server',
            configJson: { url: SECOND_URL },
            secrets: AUTH,
        });

        const policy = await getExternalWritePolicy(ctx, moved.id);
        expect(policy.mode).toBe('DISABLED');
        expect(policy.modeSince?.getTime()).toBeGreaterThanOrEqual(before.getTime());
        expect(await reviewedFor(moved)).toEqual({ pins: 0, parameterSets: 0, pairings: 0 });

        expect((await getExternalWritePolicy(ctx, untouched.id)).mode).toBe('AUTOMATIC');
        expect(await reviewedFor(untouched)).toEqual({ pins: 2, parameterSets: 1, pairings: 1 });
    });

    it('records the change, naming the connection and what ended', async () => {
        const moved = await reviewedConnection('recorded');
        await upsertIntegrationConnection(ctx, {
            id: moved.id,
            provider: 'mcp-server',
            configJson: { url: SECOND_URL },
            secrets: AUTH,
        });

        const rows = await prisma.auditLog.findMany({
            where: { tenantId: T, entityId: moved.id, action: 'EXTERNAL_WRITE_MODE_CHANGED' },
        });
        expect(rows).toHaveLength(1);
        expect(rows[0].detailsJson).toMatchObject({
            category: 'access',
            operation: 'revoke',
            cause: 'ENDPOINT_CHANGED',
            from: 'AUTOMATIC',
            to: 'DISABLED',
            removedPins: 2,
            removedParameterSets: 1,
            removedPairings: 1,
        });
    });

    it('keeps all of it when the address did not change', async () => {
        const kept = await reviewedConnection('kept');
        // The form sends the address on every save, and a rename changes nothing
        // the review was about.
        await upsertIntegrationConnection(ctx, {
            id: kept.id,
            provider: 'mcp-server',
            name: 'kept, renamed',
            configJson: { url: ` ${FIRST_URL} ` },
        });
        // A new credential for the same server is a rotation, not another server.
        await upsertIntegrationConnection(ctx, {
            id: kept.id,
            provider: 'mcp-server',
            configJson: { url: FIRST_URL },
            secrets: { authorization: 'Bearer rotated-fixture-5d21' }, // pragma: allowlist secret — a fixture
        });
        await upsertIntegrationConnection(ctx, { id: kept.id, provider: 'mcp-server', isEnabled: true });

        expect((await getExternalWritePolicy(ctx, kept.id)).mode).toBe('AUTOMATIC');
        expect(await reviewedFor(kept)).toEqual({ pins: 2, parameterSets: 1, pairings: 1 });
    });
});

describe('a write authorised for one address', () => {
    /** The connection's address moved, and its rung was climbed again since. */
    async function movedAndClimbed(name: string, asked?: Parameters<typeof openWrite>[1]) {
        const connection = await reviewedConnection(name);
        const journalId = await openWrite(connection, asked);
        await prisma.integrationConnection.update({
            where: { id: connection.id },
            data: { configJson: { url: SECOND_URL } },
        });
        return journalId;
    }

    it('is not sent once the connection calls another, and nothing is read there either', async () => {
        const journalId = await movedAndClimbed('send');
        callToolMock.mockResolvedValue({ workEmail: 'a@example.test' });

        await runExternalWriteDispatch({ tenantId: T });

        expect(callToolMock).not.toHaveBeenCalled();
        const row = await getJournalWrite(ctx, journalId);
        expect(row?.outcome).toBe('FAILED');
        expect(row?.detail).toMatch(/address/i);
    });

    it('is sent while the connection still calls it', async () => {
        const connection = await reviewedConnection('same');
        const journalId = await openWrite(connection);
        callToolMock.mockResolvedValue({ workEmail: 'a@example.test' });

        await runExternalWriteDispatch({ tenantId: T });

        expect(callToolMock.mock.calls.map((c) => [c[0].url, c[1]])).toEqual([
            [FIRST_URL, 'get_worker'],
            [FIRST_URL, 'set_work_email'],
        ]);
        expect((await getJournalWrite(ctx, journalId))?.outcome).toBe('APPLIED');
    });

    it('is not confirmed from what another server answers', async () => {
        const answer = (all: unknown[]) => ({
            content: [{ type: 'text', text: JSON.stringify({ assignments: { all } }) }],
        });
        const journalId = await movedAndClimbed('confirm', {
            advertisedToolName: 'grant_time_bounded_access',
            priorState: answer([]),
        });
        await prisma.externalWriteJournal.update({
            where: { id: journalId },
            data: { outcome: 'ACCEPTED', claimedAt: new Date(), settledAt: new Date() },
        });
        callToolMock.mockResolvedValue(answer([{ assignmentId: 'as-1', liveness: 'live' }]));

        const result = await reconcileAcceptedExternalWrites({ tenantId: T });

        expect(result).toMatchObject({ scanned: 1, promoted: 0, unreadable: 1 });
        expect(callToolMock).not.toHaveBeenCalled();
        expect((await getJournalWrite(ctx, journalId))?.outcome).toBe('ACCEPTED');
    });
});
