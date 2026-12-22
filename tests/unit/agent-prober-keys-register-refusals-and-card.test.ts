/**
 * The prober-key register: who may manage it, every refusal of a new key
 * (not a key, a bad ML-DSA half, no agent, a retired agent, a duplicate, a key
 * live in the approver register, and the database triggers' refusals), adding
 * a half once, revoking, and the card's read with its caps and retired names.
 */
const mockLogEvent = jest.fn();
jest.mock('@/app-layer/events/audit', () => ({ logEvent: (...a: unknown[]) => mockLogEvent(...a) }));

const mockDb = {
    registeredAgent: { findFirst: jest.fn(), findMany: jest.fn() },
    agentProberKey: { findFirst: jest.fn(), create: jest.fn(), updateMany: jest.fn(), findMany: jest.fn() },
    probeApproverKey: { findFirst: jest.fn() },
};
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_ctx: unknown, fn: (db: unknown) => unknown) => fn(mockDb)),
}));

import {
    addAgentProberKey,
    addAgentProberKeyMlDsaHalf,
    getProberKeysView,
    isProbeKeyOverlapDbRefusal,
    listAgentProberKeys,
    revokeAgentProberKey,
    revokeProberKeysForAgentInTx,
} from '@/app-layer/usecases/agent-prober-keys';
import { ConflictError, NotFoundError, ValidationError, ForbiddenError } from '@/lib/errors/types';
import { HALF_FIXED_MESSAGE, HALF_ON_REVOKED_MESSAGE, NOT_AN_ML_DSA_KEY_MESSAGE } from '@/lib/agentic/signer-key-halves';
import { createHybridFakeScanner } from '../helpers/agent-harness-fake-scanner';
import { makeRequestContext } from '../helpers/make-context';
import type { PrismaTx } from '@/lib/db-context';

const ctx = makeRequestContext('ADMIN');
const scanner = createHybridFakeScanner();
const IN_APPROVER = 'This key is registered as a probe approver key: the party that runs probes never authorises them';
const RETIRED = 'A retired agent cannot be given a prober key';

beforeEach(() => {
    jest.clearAllMocks();
    for (const group of Object.values(mockDb)) for (const fn of Object.values(group)) fn.mockReset();
});

describe('isProbeKeyOverlapDbRefusal', () => {
    it('recognises only the disjointness trigger message on an Error', () => {
        expect(isProbeKeyOverlapDbRefusal(new Error('PROBE_KEY_IN_OTHER_REGISTER: x'))).toBe(true);
        expect(isProbeKeyOverlapDbRefusal(new Error('something else'))).toBe(false);
        expect(isProbeKeyOverlapDbRefusal('PROBE_KEY_IN_OTHER_REGISTER: x')).toBe(false);
    });
});

describe('addAgentProberKey', () => {
    const live = () => {
        mockDb.registeredAgent.findFirst.mockResolvedValue({ id: 'agent-p', status: 'ACTIVE' });
        mockDb.agentProberKey.findFirst.mockResolvedValue(null);
        mockDb.probeApproverKey.findFirst.mockResolvedValue(null);
    };

    it('refuses a caller without admin.agent_registry', async () => {
        await expect(
            addAgentProberKey(makeRequestContext('EDITOR'), { agentId: 'a', publicKey: scanner.publicKeyHex }),
        ).rejects.toBeInstanceOf(ForbiddenError);
    });

    it('refuses a value that is not an Ed25519 key', async () => {
        await expect(addAgentProberKey(ctx, { agentId: 'a', publicKey: 'not-a-key' })).rejects.toThrow(
            'publicKey is not an Ed25519 public key (raw 32 bytes, hex or base64)',
        );
        expect(mockDb.registeredAgent.findFirst).not.toHaveBeenCalled();
    });

    it('refuses an ML-DSA half that is not one', async () => {
        await expect(
            addAgentProberKey(ctx, { agentId: 'a', publicKey: scanner.publicKeyHex, publicKeyMlDsa: 'abcd' }),
        ).rejects.toThrow(NOT_AN_ML_DSA_KEY_MESSAGE);
    });

    it('refuses an agent the tenant does not hold', async () => {
        mockDb.registeredAgent.findFirst.mockResolvedValue(null);
        await expect(addAgentProberKey(ctx, { agentId: 'gone', publicKey: scanner.publicKeyHex })).rejects.toBeInstanceOf(NotFoundError);
    });

    it('refuses a retired agent', async () => {
        mockDb.registeredAgent.findFirst.mockResolvedValue({ id: 'agent-p', status: 'RETIRED' });
        await expect(addAgentProberKey(ctx, { agentId: 'agent-p', publicKey: scanner.publicKeyHex })).rejects.toThrow(RETIRED);
    });

    it('refuses a key already in this register', async () => {
        live();
        mockDb.agentProberKey.findFirst.mockResolvedValue({ id: 'k-old' });
        const err = await addAgentProberKey(ctx, { agentId: 'agent-p', publicKey: scanner.publicKeyHex }).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(ConflictError);
        expect((err as Error).message).toBe('This key is already registered as a prober key for this tenant');
    });

    it('refuses a key live in the approver register', async () => {
        live();
        mockDb.probeApproverKey.findFirst.mockResolvedValue({ id: 'ap-1' });
        await expect(addAgentProberKey(ctx, { agentId: 'agent-p', publicKey: scanner.publicKeyHex })).rejects.toThrow(IN_APPROVER);
        expect(mockDb.agentProberKey.create).not.toHaveBeenCalled();
    });

    it('maps the retirement trigger to the retired refusal', async () => {
        live();
        mockDb.agentProberKey.create.mockRejectedValue(new Error('AGENT_RETIRED: agent-p'));
        const err = await addAgentProberKey(ctx, { agentId: 'agent-p', publicKey: scanner.publicKeyHex }).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(ValidationError);
        expect((err as Error).message).toBe(RETIRED);
    });

    it('maps the disjointness trigger to the approver-register conflict', async () => {
        live();
        mockDb.agentProberKey.create.mockRejectedValue(new Error('PROBE_KEY_IN_OTHER_REGISTER: k'));
        const err = await addAgentProberKey(ctx, { agentId: 'agent-p', publicKey: scanner.publicKeyHex }).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(ConflictError);
        expect((err as Error).message).toBe(IN_APPROVER);
    });

    it('rethrows any other insert failure as it was', async () => {
        live();
        const boom = new Error('connection lost');
        mockDb.agentProberKey.create.mockRejectedValue(boom);
        await expect(addAgentProberKey(ctx, { agentId: 'agent-p', publicKey: scanner.publicKeyHex })).rejects.toBe(boom);
        expect(mockLogEvent).not.toHaveBeenCalled();
    });

    it('stores both halves, audits without the key and answers mlDsa true', async () => {
        live();
        mockDb.agentProberKey.create.mockImplementation(async (args: { data: { publicKeyMlDsa: string | null; keyFingerprint: string } }) => ({
            id: 'k-1',
            agentId: 'agent-p',
            keyFingerprint: args.data.keyFingerprint,
            publicKeyMlDsa: args.data.publicKeyMlDsa,
            createdAt: new Date('2026-12-01T00:00:00Z'),
        }));
        const out = await addAgentProberKey(ctx, {
            agentId: 'agent-p',
            publicKey: `  ${scanner.publicKeyHex}  `,
            publicKeyMlDsa: scanner.mlDsaPublicKeyHex,
        });
        expect(out.mlDsa).toBe(true);
        expect(out).not.toHaveProperty('publicKeyMlDsa');
        const data = mockDb.agentProberKey.create.mock.calls[0][0].data;
        expect(data.publicKey).toBe(scanner.publicKeyHex);
        expect(data.publicKeyMlDsa).toBe(scanner.mlDsaPublicKeyHex);
        const entry = mockLogEvent.mock.calls[0][2];
        expect(entry.action).toBe('AGENT_PROBER_KEY_ADDED');
        expect(entry.detailsJson.after).toEqual({ agentId: 'agent-p', keyFingerprint: data.keyFingerprint, mlDsa: true });
    });
});

describe('addAgentProberKeyMlDsaHalf', () => {
    const input = () => ({ keyId: 'k-1', publicKeyMlDsa: scanner.mlDsaPublicKeyHex });
    const row = (over: Record<string, unknown> = {}) => ({
        id: 'k-1', agentId: 'agent-p', keyFingerprint: 'fp', revokedAt: null, publicKeyMlDsa: null, ...over,
    });

    it('refuses a value that is not an ML-DSA key', async () => {
        await expect(addAgentProberKeyMlDsaHalf(ctx, { keyId: 'k-1', publicKeyMlDsa: 'zz' })).rejects.toThrow(NOT_AN_ML_DSA_KEY_MESSAGE);
    });

    it('refuses a key the tenant does not hold', async () => {
        mockDb.agentProberKey.findFirst.mockResolvedValue(null);
        await expect(addAgentProberKeyMlDsaHalf(ctx, input())).rejects.toThrow('Prober key not found');
    });

    it('refuses a revoked key', async () => {
        mockDb.agentProberKey.findFirst.mockResolvedValue(row({ revokedAt: new Date() }));
        await expect(addAgentProberKeyMlDsaHalf(ctx, input())).rejects.toThrow(HALF_ON_REVOKED_MESSAGE);
    });

    it('refuses a key that already holds a half', async () => {
        mockDb.agentProberKey.findFirst.mockResolvedValue(row({ publicKeyMlDsa: 'aa' }));
        await expect(addAgentProberKeyMlDsaHalf(ctx, input())).rejects.toThrow(HALF_FIXED_MESSAGE);
    });

    it.each([
        ['SIGNER_KEY_ML_DSA_HALF_FIXED: k-1', ConflictError, HALF_FIXED_MESSAGE],
        ['SIGNER_KEY_ML_DSA_HALF_ON_REVOKED: k-1', ValidationError, HALF_ON_REVOKED_MESSAGE],
    ])('maps the trigger refusal %s', async (message, type, expected) => {
        mockDb.agentProberKey.findFirst.mockResolvedValue(row());
        mockDb.agentProberKey.updateMany.mockRejectedValue(new Error(message));
        const err = await addAgentProberKeyMlDsaHalf(ctx, input()).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(type);
        expect((err as Error).message).toBe(expected);
    });

    it('rethrows an unrecognised update failure', async () => {
        mockDb.agentProberKey.findFirst.mockResolvedValue(row());
        const boom = new Error('deadlock');
        mockDb.agentProberKey.updateMany.mockRejectedValue(boom);
        await expect(addAgentProberKeyMlDsaHalf(ctx, input())).rejects.toBe(boom);
    });

    it('refuses when the key changed between the read and the write', async () => {
        mockDb.agentProberKey.findFirst.mockResolvedValue(row());
        mockDb.agentProberKey.updateMany.mockResolvedValue({ count: 0 });
        await expect(addAgentProberKeyMlDsaHalf(ctx, input())).rejects.toThrow(
            'The key was revoked or given a half meanwhile; read it again',
        );
        expect(mockLogEvent).not.toHaveBeenCalled();
    });

    it('adds the half once and audits the change', async () => {
        mockDb.agentProberKey.findFirst.mockResolvedValue(row());
        mockDb.agentProberKey.updateMany.mockResolvedValue({ count: 1 });
        const out = await addAgentProberKeyMlDsaHalf(ctx, input());
        expect(out).toEqual({ id: 'k-1', agentId: 'agent-p', keyFingerprint: 'fp', mlDsa: true });
        expect(mockDb.agentProberKey.updateMany.mock.calls[0][0].where).toEqual({
            id: 'k-1', tenantId: ctx.tenantId, revokedAt: null, publicKeyMlDsa: null,
        });
        expect(mockLogEvent.mock.calls[0][2].action).toBe('AGENT_PROBER_KEY_ML_DSA_ADDED');
    });
});

describe('listing and revoking', () => {
    it('lists keys with a boolean half and no key material', async () => {
        mockDb.agentProberKey.findMany.mockResolvedValue([
            { id: 'k-1', publicKeyMlDsa: 'aa', agentId: 'a' },
            { id: 'k-2', publicKeyMlDsa: null, agentId: 'a' },
        ]);
        const rows = await listAgentProberKeys(ctx);
        expect(rows).toEqual([
            { id: 'k-1', agentId: 'a', mlDsa: true },
            { id: 'k-2', agentId: 'a', mlDsa: false },
        ]);
    });

    it('refuses to revoke a key that is not active', async () => {
        mockDb.agentProberKey.updateMany.mockResolvedValue({ count: 0 });
        await expect(revokeAgentProberKey(ctx, { keyId: 'k-9' })).rejects.toThrow('Active prober key not found');
        expect(mockLogEvent).not.toHaveBeenCalled();
    });

    it('revokes an active key and audits it', async () => {
        mockDb.agentProberKey.updateMany.mockResolvedValue({ count: 1 });
        await expect(revokeAgentProberKey(ctx, { keyId: 'k-1' })).resolves.toEqual({ id: 'k-1', revoked: true });
        expect(mockLogEvent.mock.calls[0][2]).toMatchObject({ action: 'AGENT_PROBER_KEY_REVOKED', entityId: 'k-1' });
    });

    it('revokes every live key of a retiring agent in the caller transaction', async () => {
        mockDb.agentProberKey.findMany.mockResolvedValue([{ id: 'k-1' }, { id: 'k-2' }]);
        mockDb.agentProberKey.updateMany.mockResolvedValue({ count: 2 });
        const now = new Date('2026-12-02T00:00:00Z');
        const out = await revokeProberKeysForAgentInTx(mockDb as unknown as PrismaTx, ctx, 'agent-p', now);
        expect(out).toEqual({ count: 2, ids: ['k-1', 'k-2'] });
        expect(mockDb.agentProberKey.updateMany.mock.calls[0][0]).toEqual({
            where: { tenantId: ctx.tenantId, agentId: 'agent-p', revokedAt: null },
            data: { revokedAt: now, revokedByUserId: ctx.userId },
        });
    });
});

describe('getProberKeysView', () => {
    const key = (i: number, over: Record<string, unknown> = {}) => ({
        id: `k-${i}`,
        agentId: 'agent-p',
        keyFingerprint: `fp-${i}`,
        publicKeyMlDsa: null,
        createdAt: new Date('2026-12-01T00:00:00Z'),
        revokedAt: null,
        agent: { name: 'Prober', deletedAt: null },
        ...over,
    });

    it('withholds a deleted agent name and reports revocation and the half', async () => {
        mockDb.agentProberKey.findMany.mockResolvedValue([
            key(1, { agent: { name: 'Old prober', deletedAt: new Date() }, revokedAt: new Date('2026-12-03T00:00:00Z'), publicKeyMlDsa: 'aa' }),
            key(2),
        ]);
        mockDb.registeredAgent.findMany.mockResolvedValue([{ id: 'agent-p', name: 'Prober' }]);
        const view = await getProberKeysView(ctx);
        expect(view.keys.truncated).toBe(false);
        expect(view.keys.rows[0]).toMatchObject({ agentName: null, mlDsa: true, revokedAt: '2026-12-03T00:00:00.000Z' });
        expect(view.keys.rows[1]).toMatchObject({ agentName: 'Prober', mlDsa: false, revokedAt: null });
        expect(view.candidates).toEqual({ rows: [{ id: 'agent-p', name: 'Prober' }], truncated: false });
    });

    it('reports truncation past the card caps', async () => {
        mockDb.agentProberKey.findMany.mockResolvedValue(Array.from({ length: 201 }, (_, i) => key(i)));
        mockDb.registeredAgent.findMany.mockResolvedValue(Array.from({ length: 201 }, (_, i) => ({ id: `a-${i}`, name: `A${i}` })));
        const view = await getProberKeysView(ctx);
        expect(view.keys.rows).toHaveLength(200);
        expect(view.keys.truncated).toBe(true);
        expect(view.candidates.rows).toHaveLength(200);
        expect(view.candidates.truncated).toBe(true);
    });
});
