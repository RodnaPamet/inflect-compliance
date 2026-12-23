/**
 * SENDING AN APPROVED EXTERNAL WRITE — and the four ways it is refused (#2861).
 *
 * Every assertion here is about what does NOT leave. The rung was checked at
 * approval and the human already said yes, so this pass adds no authority; what
 * it adds is the last chance to notice that the world moved.
 *
 * The drift test has a twin that matters as much: a refusal firing on KEY ORDER
 * would make the rung unusable while looking like a safety feature, so the
 * comparison is over canonical JSON and there is a test that proves reordering
 * is not drift. A detector that cannot tell "changed" from "serialised
 * differently" is worse than none, because it is believed.
 */
const callToolMock = jest.fn();
jest.mock('@/app-layer/integrations/mcp/client', () => ({
    callTool: (...a: unknown[]) => callToolMock(...a),
}));
jest.mock('@/app-layer/integrations/mcp/token', () => ({
    authorizationFor: jest.fn(async () => 'Bearer abc'),
}));
const settleWriteMock = jest.fn(async (..._a: unknown[]) => undefined);
jest.mock('@/app-layer/usecases/external-write-journal', () => ({
    settleWrite: (...a: unknown[]) => settleWriteMock(...a),
}));
const getPriorStateReadMock = jest.fn();
jest.mock('@/app-layer/usecases/external-prior-state-read', () => ({
    getPriorStateRead: (...a: unknown[]) => getPriorStateReadMock(...a),
}));
jest.mock('@/lib/security/encryption', () => ({
    ...jest.requireActual('@/lib/security/encryption'),
    decryptField: (s: string) => s,
}));

const resolveKillStateMock = jest.fn();
jest.mock('@/lib/agentic/kill-switch', () => ({
    ...jest.requireActual('@/lib/agentic/kill-switch'),
    resolveKillState: (...a: unknown[]) => resolveKillStateMock(...a),
}));

const readBreakerLatchMock = jest.fn();
jest.mock('@/lib/agentic/circuit-breaker-store', () => ({
    readBreakerLatch: (...a: unknown[]) => readBreakerLatchMock(...a),
}));

const mockTx = {
    registeredAgent: { findFirst: jest.fn() },
    // `updateMany` is the CLAIM (#5256), taken immediately before the send.
    // Defaulted to a won race in `beforeEach`; a test that wants the lost-race
    // path overrides it with `{ count: 0 }`.
    externalWriteJournal: { findMany: jest.fn(), updateMany: jest.fn() },
    integrationConnection: { findMany: jest.fn() },
};
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_c: unknown, fn: (db: unknown) => unknown) => fn(mockTx)),
}));

import {
    ASYNC_DELIVERY_TOOLS,
    runExternalWriteDispatch,
} from '@/app-layer/usecases/external-write-dispatch';
import { repoRelativeFiles } from '../helpers/repo-files';

const T = 'tenant-x';
const CONN = 'cmconnaaaaaaaaaaaaaaaaaa';
const WRITE = `mcp__${CONN}__set_alert_owner`;
const READ = `mcp__${CONN}__get_alert`;

const journalRow = (over: Record<string, unknown> = {}) => ({
    id: 'jrn_1',
    tenantId: T,
    connectionId: CONN,
    toolName: WRITE,
    advertisedToolName: 'set_alert_owner',
    agentId: 'agt_1',
    // Opened when a person approved the proposal, unless a test says otherwise.
    mode: 'PROPOSE_ONLY',
    endpointUrl: 'https://mcp.example.test/endpoint',
    argumentsJson: JSON.stringify({ id: 'a-1', owner: 'bob' }),
    priorStateJson: JSON.stringify({ owner: 'alice', tier: 2 }),
    ...over,
});

const connectionRow = (mode: string | null = 'PROPOSE_ONLY') => ({
    id: CONN,
    isEnabled: true,
    configJson: { url: 'https://mcp.example.test/endpoint' },
    secretEncrypted: JSON.stringify({ authorization: 'Bearer abc' }),
    externalWriteMode: mode,
});

/** The outcome settleWrite was called with, and its reason. */
const settled = () => {
    const c = settleWriteMock.mock.calls[0] as unknown[] | undefined;
    return c ? { outcome: c[2] as string, detail: (c[3] ?? null) as string | null } : null;
};
/** Did the WRITE tool leave? The read is allowed; the write is the question. */
const writeWasSent = () =>
    callToolMock.mock.calls.some((c) => c[1] === 'set_alert_owner');

/** The claim's WHERE, so a test can assert what it was conditioned on. */
const claimWhere = () => {
    const c = mockTx.externalWriteJournal.updateMany.mock.calls[0] as Array<{ where: unknown }> | undefined;
    return c ? (c[0].where as Record<string, unknown>) : null;
};
/** Was a claim attempted at all? Every refusal must leave the row unclaimed. */
const claimAttempted = () => mockTx.externalWriteJournal.updateMany.mock.calls.length > 0;

beforeEach(() => {
    jest.clearAllMocks();
    resolveKillStateMock.mockResolvedValue(null);
    readBreakerLatchMock.mockResolvedValue(null);
    mockTx.registeredAgent.findFirst.mockResolvedValue({ status: 'ACTIVE' });
    mockTx.externalWriteJournal.updateMany.mockResolvedValue({ count: 1 });
    mockTx.externalWriteJournal.findMany.mockResolvedValue([journalRow()]);
    mockTx.integrationConnection.findMany.mockResolvedValue([connectionRow()]);
    getPriorStateReadMock.mockResolvedValue({ writeToolName: WRITE, readToolName: READ });
    callToolMock.mockResolvedValue({ owner: 'alice', tier: 2 });
});

describe('the happy path', () => {
    it('re-reads, matches, sends, and settles APPLIED', async () => {
        const r = await runExternalWriteDispatch({ tenantId: T });
        expect(writeWasSent()).toBe(true);
        expect(settled()).toEqual({ outcome: 'APPLIED', detail: null });
        expect(r.applied).toBe(1);
    });

    it('sends the READ first, carrying the write\'s own arguments', async () => {
        await runExternalWriteDispatch({ tenantId: T });
        expect(callToolMock.mock.calls[0][1]).toBe('get_alert');
        expect(callToolMock.mock.calls[0][2]).toEqual({ id: 'a-1', owner: 'bob' });
    });
});

describe('drift', () => {
    it('REFUSES when the record changed, and sends nothing', async () => {
        callToolMock.mockResolvedValue({ owner: 'carol', tier: 2 });
        const r = await runExternalWriteDispatch({ tenantId: T });
        expect(writeWasSent()).toBe(false);
        expect(settled()!.outcome).toBe('FAILED');
        expect(settled()!.detail).toMatch(/no longer what would happen/);
        expect(r.refused).toBe(1);
    });

    it('does NOT fire on key order alone — the false positive that would kill the rung', async () => {
        // Same content, different serialisation. A refusal here would make every
        // approved write fail on a difference that is not one, and it would look
        // like the safety feature working.
        callToolMock.mockResolvedValue({ tier: 2, owner: 'alice' });
        const r = await runExternalWriteDispatch({ tenantId: T });
        expect(writeWasSent()).toBe(true);
        expect(r.applied).toBe(1);
    });

    it('DOES fire on a nested change, so the comparison is not shallow', async () => {
        mockTx.externalWriteJournal.findMany.mockResolvedValue([
            journalRow({ priorStateJson: JSON.stringify({ owner: 'alice', meta: { sla: 'gold' } }) }),
        ]);
        callToolMock.mockResolvedValue({ owner: 'alice', meta: { sla: 'bronze' } });
        const r = await runExternalWriteDispatch({ tenantId: T });
        expect(writeWasSent()).toBe(false);
        expect(r.refused).toBe(1);
    });
});

describe('what else refuses before sending', () => {
    it('a rung narrowed after approval', async () => {
        mockTx.integrationConnection.findMany.mockResolvedValue([connectionRow('DRY_RUN')]);
        await runExternalWriteDispatch({ tenantId: T });
        expect(writeWasSent()).toBe(false);
        expect(settled()!.detail).toMatch(/now at DRY_RUN/);
    });

    it('a pairing withdrawn after approval', async () => {
        getPriorStateReadMock.mockResolvedValue(null);
        await runExternalWriteDispatch({ tenantId: T });
        expect(writeWasSent()).toBe(false);
        expect(settled()!.detail).toMatch(/pairing was removed/);
    });

    it('a prior-state read that will not run', async () => {
        callToolMock.mockRejectedValue(new Error('boom'));
        await runExternalWriteDispatch({ tenantId: T });
        expect(writeWasSent()).toBe(false);
        expect(settled()!.outcome).toBe('FAILED');
    });

    it('a deleted connection', async () => {
        mockTx.integrationConnection.findMany.mockResolvedValue([]);
        await runExternalWriteDispatch({ tenantId: T });
        expect(writeWasSent()).toBe(false);
        expect(settled()!.detail).toMatch(/gone or disabled/);
    });

    it('a connection that now calls a different address, before anything is asked of it', async () => {
        mockTx.externalWriteJournal.findMany.mockResolvedValue([
            journalRow({ endpointUrl: 'https://mcp.old.example.test/endpoint' }),
        ]);
        await runExternalWriteDispatch({ tenantId: T });
        expect(callToolMock).not.toHaveBeenCalled();
        expect(claimAttempted()).toBe(false);
        expect(settled()).toEqual({
            outcome: 'FAILED',
            detail: expect.stringMatching(/different address/),
        });
    });
});

describe('a stop that cannot be read', () => {
    it('sends nothing, claims nothing and settles nothing', async () => {
        resolveKillStateMock.mockRejectedValue(new Error('unreachable'));
        await expect(runExternalWriteDispatch({ tenantId: T })).rejects.toThrow('unreachable');
        expect(callToolMock).not.toHaveBeenCalled();
        expect(claimAttempted()).toBe(false);
        expect(settled()).toBeNull();
    });
});

describe('a send that throws', () => {
    it('settles INDETERMINATE, never FAILED', async () => {
        // FAILED is a positive claim that the far end changed NOTHING. A lost
        // answer cannot support it: the request may have arrived and been
        // applied. An operator filtering on FAILED to find what needs no action
        // would skip exactly the row that does.
        callToolMock.mockImplementation(async (_t: unknown, name: string) => {
            if (name === 'get_alert') return { owner: 'alice', tier: 2 };
            throw new Error('socket hang up');
        });
        const r = await runExternalWriteDispatch({ tenantId: T });
        expect(settled()!.outcome).toBe('INDETERMINATE');
        expect(r.indeterminate).toBe(1);
        expect(r.refused).toBe(0);
    });
});

// ═════════════════════════════════════════════════════════════════════
// ACCEPTED IS NOT APPLIED — #3324
// ═════════════════════════════════════════════════════════════════════

/**
 * WHAT IS BEING PROTECTED
 * ───────────────────────
 * `callTool` returns when the far end TAKES the request. For entitlement
 * management that is acceptance, not delivery — measured at 3m09s apart against
 * a live licensed tenant, and a request can still fail after acceptance.
 *
 * So `APPLIED` there is a positive claim that the far end changed, which is the
 * exact mirror of the claim the catch arm is careful NOT to make:
 *
 *     INDETERMINATE, not FAILED. … FAILED is a positive claim that the far end
 *     changed nothing — which nobody here can make.
 *
 * Nobody at the POST site can make the inverse claim either. The asymmetry was
 * the bug: the failure path reasoned about what is knowable and the success
 * path assumed.
 */
describe('a tool whose far end delivers asynchronously settles ACCEPTED', () => {
    const GRANT = 'grant_time_bounded_access';

    beforeEach(() => {
        // Same harness, one field different: the tool this row names.
        mockTx.externalWriteJournal.findMany.mockResolvedValue([
            journalRow({ advertisedToolName: GRANT, toolName: `mcp__${CONN}__${GRANT}` }),
        ]);
        getPriorStateReadMock.mockResolvedValue({
            writeToolName: `mcp__${CONN}__${GRANT}`,
            readToolName: READ,
        });
    });

    it('settles ACCEPTED, not APPLIED', async () => {
        const r = await runExternalWriteDispatch({ tenantId: T });
        expect(settled()?.outcome).toBe('ACCEPTED');
        expect(r.accepted).toBe(1);
        // The load-bearing half: it must not ALSO be counted as applied, or an
        // operator reading "1 applied" believes a change happened.
        expect(r.applied).toBe(0);
    });

    it('carries a detail saying what is NOT yet known', async () => {
        // The row is terminal until something promotes it, and the operator
        // reading it has no other source for that distinction — so a null
        // detail here would be the whole defect with a different enum value.
        await runExternalWriteDispatch({ tenantId: T });
        const detail = settled()?.detail ?? '';
        expect(detail).toContain('accepted');
        expect(detail).toContain('not yet known');
        expect(detail.length).toBeGreaterThan(40);
    });

    it('the write WAS sent — this is not a refusal wearing a new name', async () => {
        await runExternalWriteDispatch({ tenantId: T });
        expect(callToolMock.mock.calls.some((c) => c[1] === GRANT)).toBe(true);
    });
});

describe('ASYNC_DELIVERY_TOOLS tracks what the endpoint actually advertises', () => {
    /**
     * A literal string in the dispatch goes stale the moment the endpoint
     * renames its tool, and the failure is SILENT: the grant would settle
     * `APPLIED` again with nothing reddening. This is the check that catches a
     * rename — the same shape as pinning a property rather than a token.
     *
     * Found by GLOB, not by path, because the route has already moved once
     * (#3323 relocated it off `/api/t/**`) and a pinned path would have broken
     * on that move while the thing it protects was still correct.
     */
    const routeFiles = repoRelativeFiles().filter(
        (f) => /^src\/app\/api\/.*entra-grant\/route\.ts$/.test(f),
    );

    it('found the grant endpoint at all — otherwise the check below is vacuous', () => {
        // The positive control. Without it, a glob that matches nothing makes
        // every assertion over it pass by having no subject.
        expect(routeFiles.length).toBeGreaterThanOrEqual(1);
    });

    it('declares every tool name the endpoint advertises as its WRITE verb', () => {
        const { readFileSync } = require('node:fs') as typeof import('node:fs');
        const { join } = require('node:path') as typeof import('node:path');
        const { REPO_ROOT } = require('../helpers/repo-files') as { REPO_ROOT: string };
        for (const rel of routeFiles) {
            const src = readFileSync(join(REPO_ROOT, rel), 'utf8');
            // BOTH write verbs. The READ tool is read-only and never reaches a
            // journal row, so it is deliberately not required here — but
            // #3374 added a second WRITE, and a check that only knew about the
            // grant would let the withdrawal settle APPLIED on a 200 that only
            // means "request taken", which is the exact defect #3324 fixed for
            // the grant.
            for (const decl of ['GRANT_TOOL', 'REVOKE_TOOL'] as const) {
                const m = new RegExp(`export const ${decl} = '([^']+)'`).exec(src);
                expect(m).not.toBeNull();
                expect(ASYNC_DELIVERY_TOOLS.has(m![1])).toBe(true);
            }
        }
    });
});

describe('the claim — one send per row, however many passes (#5256)', () => {
    it('claims the row before sending, conditioned on it being PENDING and unclaimed', async () => {
        await runExternalWriteDispatch({ tenantId: T });
        // The condition IS the mechanism: without both terms two overlapping
        // passes would each come back with count 1 and both would send.
        expect(claimWhere()).toEqual({
            id: 'jrn_1',
            tenantId: T,
            outcome: 'PENDING',
            claimedAt: null,
        });
    });

    it('sends NOTHING when another pass won the claim', async () => {
        // count 0 is the losing pass. That the write does not leave is also the
        // proof the claim is taken BEFORE the send rather than after it — were
        // the order reversed, this row would already be gone.
        mockTx.externalWriteJournal.updateMany.mockResolvedValue({ count: 0 });
        const r = await runExternalWriteDispatch({ tenantId: T });
        expect(writeWasSent()).toBe(false);
        expect(r.inFlight).toBe(1);
        expect(r.applied).toBe(0);
        // Not settled either: the row belongs to the pass that won it.
        expect(settleWriteMock).not.toHaveBeenCalled();
    });

    it('leaves a row a LIVE pass holds completely alone', async () => {
        mockTx.externalWriteJournal.findMany.mockResolvedValue([
            journalRow({ claimedAt: new Date(Date.now() - 60_000) }),
        ]);
        const r = await runExternalWriteDispatch({ tenantId: T });
        expect(writeWasSent()).toBe(false);
        expect(r.inFlight).toBe(1);
        // Neither settled nor re-stamped — its owner is still working on it.
        expect(settleWriteMock).not.toHaveBeenCalled();
        expect(claimAttempted()).toBe(false);
    });

    it('settles a STALE claim INDETERMINATE and never re-sends it', async () => {
        mockTx.externalWriteJournal.findMany.mockResolvedValue([
            journalRow({ claimedAt: new Date(Date.now() - 61 * 60_000) }),
        ]);
        const r = await runExternalWriteDispatch({ tenantId: T });
        // The whole point of the finding: this is the row a crash after a
        // successful `callTool` leaves behind, and re-sending it is what applied
        // an approved grant or disable twice.
        expect(writeWasSent()).toBe(false);
        expect(settled()!.outcome).toBe('INDETERMINATE');
        expect(settled()!.detail).toMatch(/NOT re-sent/);
        expect(r.indeterminate).toBe(1);
        expect(r.inFlight).toBe(0);
    });

    it('a refusal leaves the row UNCLAIMED, so it stays freely retryable', async () => {
        // The claim sits after every check on purpose. A row refused for drift
        // provably never reached the far end, so it must not inherit the
        // "may have been sent" treatment a claim implies.
        callToolMock.mockResolvedValue({ owner: 'carol', tier: 2 });
        const r = await runExternalWriteDispatch({ tenantId: T });
        expect(r.refused).toBe(1);
        expect(claimAttempted()).toBe(false);
    });
});

describe('a Work IQ write is never sent by this pass (Agent 365 Step 5b4)', () => {
    const WIQ_URL = 'https://workiq.svc.cloud.microsoft/mcp';
    const workIqRow = (ageMs: number, over: Record<string, unknown> = {}) =>
        journalRow({
            endpointUrl: WIQ_URL,
            advertisedToolName: 'do_action',
            attemptedAt: new Date(Date.now() - ageMs),
            claimedAt: null,
            ...over,
        });

    it('leaves a fresh, unclaimed row to its run: no read, no claim, no settle', async () => {
        mockTx.externalWriteJournal.findMany.mockResolvedValue([workIqRow(5_000)]);
        const r = await runExternalWriteDispatch({ tenantId: T });
        expect(callToolMock).not.toHaveBeenCalled();
        expect(claimAttempted()).toBe(false);
        expect(settleWriteMock).not.toHaveBeenCalled();
        expect(r.inFlight).toBe(1);
    });

    it('settles an unclaimed row its run never sent FAILED, after the grace, and sends nothing', async () => {
        mockTx.externalWriteJournal.findMany.mockResolvedValue([workIqRow(2 * 60 * 60 * 1000)]);
        const r = await runExternalWriteDispatch({ tenantId: T });
        expect(callToolMock).not.toHaveBeenCalled();
        expect(claimAttempted()).toBe(false);
        expect(settled()!.outcome).toBe('FAILED');
        expect(settled()!.detail).toMatch(/sent only inside its run, or by the person who approves it/);
        expect(r.refused).toBe(1);
    });

    it('settles a claim its run left standing INDETERMINATE, never re-sent, as for any row', async () => {
        mockTx.externalWriteJournal.findMany.mockResolvedValue([
            workIqRow(2 * 60 * 60 * 1000, { claimedAt: new Date(Date.now() - 2 * 60 * 60 * 1000) }),
        ]);
        const r = await runExternalWriteDispatch({ tenantId: T });
        expect(callToolMock).not.toHaveBeenCalled();
        expect(settled()!.outcome).toBe('INDETERMINATE');
        expect(r.indeterminate).toBe(1);
    });
});
