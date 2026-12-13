/**
 * WHAT APPROVING AN EXTERNAL WRITE OPENS (#2861).
 *
 * The seam is small and its placement is the whole argument, so the assertions
 * are about the placement rather than the plumbing: the rung is re-checked HERE,
 * at the moment a human commits, because `beginWrite` refuses DRY_RUN and
 * DISABLED. Move this into the dispatch job and an operator's withdrawal stops
 * taking effect in front of the person approving and starts failing hours later,
 * out of their sight.
 *
 * Nothing is sent from here. The row lands PENDING and the dispatch pass is what
 * calls the far end.
 */
const beginWriteMock = jest.fn(async (..._a: unknown[]) => ({ journalId: 'jrn_9' }));
jest.mock('@/app-layer/usecases/external-write-journal', () => ({
    beginWrite: (...a: unknown[]) => beginWriteMock(...a),
}));

// Work IQ (Agent 365 Step 5b4b): the approver's own token sends the write.
const callToolMock = jest.fn();
jest.mock('@/app-layer/integrations/mcp/client', () => ({
    callTool: (...a: unknown[]) => callToolMock(...a),
}));
const getPriorStateReadMock = jest.fn();
jest.mock('@/app-layer/usecases/external-prior-state-read', () => ({
    getPriorStateRead: (...a: unknown[]) => getPriorStateReadMock(...a),
}));
const sendWorkIqWriteMock = jest.fn(async (..._a: unknown[]) => ({ outcome: 'APPLIED' }));
jest.mock('@/app-layer/usecases/external-write-work-iq', () => ({
    sendWorkIqWrite: (...a: unknown[]) => sendWorkIqWriteMock(...a),
}));

const mockTx = { integrationConnection: { findFirst: jest.fn() } };
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_c: unknown, fn: (db: unknown) => unknown) => fn(mockTx)),
}));

import { openApprovedExternalWrite } from '@/app-layer/usecases/external-write-approval';
import { makeRequestContext } from '../helpers/make-context';

const CONN = 'cmconnaaaaaaaaaaaaaaaaaa';
const ctx = makeRequestContext('OWNER', { tenantId: 't1', userId: 'u1' });

const PAYLOAD = {
    connectionId: CONN,
    connectionName: 'HRM',
    endpointUrl: 'https://hrm.example.test/mcp',
    toolName: `mcp__${CONN}__set_employee_work_email`,
    advertisedToolName: 'set_employee_work_email',
    arguments: { empNumber: 7 },
    priorState: { workEmail: 'old@example.test' },
};

const proposal = (payload: unknown = PAYLOAD) => ({
    id: 'prp_1',
    payloadJson: JSON.stringify(payload),
    agentId: 'agt_1',
    runId: null,
});

beforeEach(() => {
    jest.clearAllMocks();
    mockTx.integrationConnection.findFirst.mockResolvedValue({
        id: CONN,
        externalWriteMode: 'PROPOSE_ONLY',
    });
});

describe('the rung is re-checked at approval', () => {
    it.each(['DRY_RUN', 'DISABLED', null, 'nonsense-value'])(
        'refuses when the connection reads %s, and opens no row',
        async (mode) => {
            // `null` and an unrecognised value both coerce to DISABLED at the read
            // boundary, so an unknown stored rung fails CLOSED here rather than
            // sailing past into a write.
            mockTx.integrationConnection.findFirst.mockResolvedValue({
                id: CONN,
                externalWriteMode: mode,
            });
            await expect(openApprovedExternalWrite(ctx, proposal())).rejects.toThrow(
                /cannot be sent/,
            );
            expect(beginWriteMock).not.toHaveBeenCalled();
        },
    );

    it('opens the row at a rung that permits sending', async () => {
        // The positive control. Without it every refusal above would be satisfied
        // by a seam that refuses unconditionally.
        const journalId = await openApprovedExternalWrite(ctx, proposal());
        expect(journalId).toBe('jrn_9');
        expect(beginWriteMock).toHaveBeenCalledTimes(1);
    });
});

describe('what it writes onto the row', () => {
    it('carries the prior state the APPROVER saw, for the dispatch to compare against', async () => {
        await openApprovedExternalWrite(ctx, proposal());
        const attempt = beginWriteMock.mock.calls[0]![1] as Record<string, string>;
        expect(attempt.mode).toBe('PROPOSE_ONLY');
        expect(JSON.parse(attempt.priorStateJson)).toEqual({ workEmail: 'old@example.test' });
        expect(JSON.parse(attempt.argumentsJson)).toEqual({ empNumber: 7 });
        // Denormalised, so the row stays readable after the connection is renamed
        // or deleted — the same reason the journal denormalises them.
        expect(attempt.connectionName).toBe('HRM');
        expect(attempt.endpointUrl).toBe('https://hrm.example.test/mcp');
    });
});

describe('what it refuses outright', () => {
    it('a stored payload that no longer satisfies its own schema', async () => {
        // Dispatching on a guess is the one thing that must not happen.
        await expect(
            openApprovedExternalWrite(ctx, proposal({ empNumber: 7 })),
        ).rejects.toThrow(/well-formed external write/);
        expect(beginWriteMock).not.toHaveBeenCalled();
    });

    it('a connection deleted between proposal and approval', async () => {
        mockTx.integrationConnection.findFirst.mockResolvedValue(null);
        await expect(openApprovedExternalWrite(ctx, proposal())).rejects.toThrow(
            /no longer exists/,
        );
        expect(beginWriteMock).not.toHaveBeenCalled();
    });
});

describe('a Work IQ write is sent on the approver\'s own token, or not at all (Agent 365 Steps 5b4a, 5b4b)', () => {
    const WIQ_URL = 'https://workiq.svc.cloud.microsoft/mcp';
    const BEARER = 'Bearer approver-token';
    const workIqPayload = (advertisedToolName: string, priorState: unknown) => ({
        ...PAYLOAD,
        endpointUrl: WIQ_URL,
        toolName: `mcp__${CONN}__${advertisedToolName}`,
        advertisedToolName,
        arguments: { path: '/me/events/1' },
        priorState,
    });

    beforeEach(() => {
        mockTx.integrationConnection.findFirst.mockResolvedValue({
            id: CONN,
            externalWriteMode: 'PROPOSE_ONLY',
            configJson: { url: WIQ_URL },
        });
        getPriorStateReadMock.mockResolvedValue({ readToolName: `mcp__${CONN}__fetch` });
    });

    it('refuses without the approver\'s token, before any read or row', async () => {
        await expect(openApprovedExternalWrite(ctx, proposal(workIqPayload('do_action', {})))).rejects.toThrow(
            /Approve it from the proposals page, which asks you to sign in with Microsoft/,
        );
        expect(mockTx.integrationConnection.findFirst).not.toHaveBeenCalled();
        expect(beginWriteMock).not.toHaveBeenCalled();
        expect(sendWorkIqWriteMock).not.toHaveBeenCalled();
    });

    it('opens and sends an action with no read, on the approver\'s token', async () => {
        const id = await openApprovedExternalWrite(
            ctx,
            proposal(workIqPayload('do_action', { workIq: 'NOTHING_TO_READ', reason: 'ACTS' })),
            { workIqAuthorization: BEARER },
        );
        expect(id).toBe('jrn_9');
        expect(callToolMock).not.toHaveBeenCalled();
        expect(beginWriteMock).toHaveBeenCalledWith(ctx, expect.objectContaining({ mode: 'PROPOSE_ONLY' }));
        expect(sendWorkIqWriteMock).toHaveBeenCalledWith(ctx, {
            journalId: 'jrn_9',
            transport: { url: WIQ_URL, authorization: BEARER },
            advertisedToolName: 'do_action',
            args: { path: '/me/events/1' },
        });
    });

    it('re-reads an update with the approver\'s token, and sends it when the record is unchanged', async () => {
        callToolMock.mockResolvedValue({ subject: 'Planning', start: '09:00' });
        await openApprovedExternalWrite(ctx, proposal(workIqPayload('update_entity', { start: '09:00', subject: 'Planning' })), {
            workIqAuthorization: BEARER,
        });
        expect(callToolMock).toHaveBeenCalledWith({ url: WIQ_URL, authorization: BEARER }, 'fetch', { path: '/me/events/1' });
        expect(sendWorkIqWriteMock).toHaveBeenCalled();
    });

    it('refuses an update whose record changed since it was proposed, and opens no row', async () => {
        callToolMock.mockResolvedValue({ subject: 'Moved', start: '11:00' });
        await expect(
            openApprovedExternalWrite(ctx, proposal(workIqPayload('update_entity', { subject: 'Planning', start: '09:00' })), {
                workIqAuthorization: BEARER,
            }),
        ).rejects.toMatchObject({ details: { reason: 'WORK_IQ_RECORD_CHANGED' } });
        expect(beginWriteMock).not.toHaveBeenCalled();
        expect(sendWorkIqWriteMock).not.toHaveBeenCalled();
    });

    it('refuses when the record cannot be read, or its pairing was removed', async () => {
        callToolMock.mockRejectedValue(new Error('timeout'));
        await expect(
            openApprovedExternalWrite(ctx, proposal(workIqPayload('delete_entity', {})), { workIqAuthorization: BEARER }),
        ).rejects.toMatchObject({ details: { reason: 'WORK_IQ_PRIOR_STATE_UNREADABLE' } });
        getPriorStateReadMock.mockResolvedValue(null);
        await expect(
            openApprovedExternalWrite(ctx, proposal(workIqPayload('delete_entity', {})), { workIqAuthorization: BEARER }),
        ).rejects.toMatchObject({ details: { reason: 'WORK_IQ_PAIRING_REMOVED' } });
        expect(beginWriteMock).not.toHaveBeenCalled();
    });

    it('refuses when the connection no longer points at Work IQ', async () => {
        mockTx.integrationConnection.findFirst.mockResolvedValue({
            id: CONN,
            externalWriteMode: 'PROPOSE_ONLY',
            configJson: { url: 'https://elsewhere.example.com/mcp' },
        });
        await expect(
            openApprovedExternalWrite(ctx, proposal(workIqPayload('do_action', {})), { workIqAuthorization: BEARER }),
        ).rejects.toMatchObject({ details: { reason: 'WORK_IQ_CONNECTION_MOVED' } });
        expect(beginWriteMock).not.toHaveBeenCalled();
    });

    it('never sends another connection\'s approved write itself', async () => {
        mockTx.integrationConnection.findFirst.mockResolvedValue({ id: CONN, externalWriteMode: 'PROPOSE_ONLY', configJson: {} });
        await openApprovedExternalWrite(ctx, proposal(), { workIqAuthorization: BEARER });
        expect(beginWriteMock).toHaveBeenCalledTimes(1);
        expect(sendWorkIqWriteMock).not.toHaveBeenCalled();
        expect(callToolMock).not.toHaveBeenCalled();
    });
});
