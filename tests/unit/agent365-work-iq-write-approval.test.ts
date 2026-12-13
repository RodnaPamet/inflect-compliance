/**
 * Approving a Work IQ write with the approver's own Microsoft sign-in (Agent
 * 365 Step 5b4b).
 *
 *   FLOW      the approval rides the Work IQ flow cookie with its purpose and
 *             proposal sealed in; an approval naming no proposal is refused.
 *   START     Microsoft is asked nothing for a proposal that is not a
 *             pending Work IQ write, or for a person who could not approve it.
 *   COMPLETE  the token must be the approver's own; only then is the ordinary
 *             approval called, with that token, and its journal row read back.
 */
const exchangeMock = jest.fn();
jest.mock('@/app-layer/integrations/providers/microsoft-agent-365/work-iq-consent', () => ({
    buildWorkIqAuthorizeUrl: jest.fn(() => 'https://login.microsoftonline.com/authorize?x'),
    exchangeWorkIqCode: (...a: unknown[]) => exchangeMock(...a),
}));
const sponsorMock = jest.fn();
jest.mock('@/app-layer/usecases/agent-entra-identity', () => ({
    resolveOwnerSponsor: (...a: unknown[]) => sponsorMock(...a),
}));
const readClientMock = jest.fn();
jest.mock('@/app-layer/usecases/agent-365-work-iq', () => ({
    ...jest.requireActual('@/app-layer/usecases/agent-365-work-iq'),
    readWorkIqClient: (...a: unknown[]) => readClientMock(...a),
    tenantDb: () => ({}),
}));
const approveMock = jest.fn();
const getProposalMock = jest.fn();
jest.mock('@/app-layer/usecases/agent-proposals', () => ({
    approveAgentProposal: (...a: unknown[]) => approveMock(...a),
    getAgentProposal: (...a: unknown[]) => getProposalMock(...a),
    wasApplied: (o: { status: string }) => o.status !== 'AWAITING_APPROVAL',
}));
const logEventMock = jest.fn(async () => undefined);
jest.mock('@/app-layer/events/audit', () => ({ logEvent: (...a: unknown[]) => logEventMock(...(a as [])) }));
const mockTx = { externalWriteJournal: { findFirst: jest.fn() } };
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_c: unknown, fn: (db: unknown) => unknown) => fn(mockTx)),
}));

import { createHmac, hkdfSync } from 'crypto';
import { NextRequest, NextResponse } from 'next/server';

import { env } from '@/env';
import {
    WORK_IQ_CALLBACK_PATH,
    WORK_IQ_FLOW_COOKIE,
    prepareWorkIqOAuthFlow,
    readWorkIqOAuthFlow,
} from '@/app-layer/integrations/providers/microsoft-agent-365/work-iq-flow';
import {
    completeWorkIqWriteApproval,
    isWorkIqWriteProposal,
    startWorkIqWriteApproval,
} from '@/app-layer/usecases/agent-365-work-iq-write-approval';
import { makeRequestContext } from '../helpers/make-context';

const NOW = 1_800_000_000_000;
const OID = '0f0f0f0f-1111-4222-8333-444444444444';
const WIQ_URL = 'https://workiq.svc.cloud.microsoft/mcp';
const ctx = makeRequestContext('OWNER', { tenantId: 't1', userId: 'u1' });

const payload = (endpointUrl: string) =>
    JSON.stringify({
        connectionId: 'conn_1',
        connectionName: 'Work IQ',
        endpointUrl,
        toolName: 'mcp__conn_1__do_action',
        advertisedToolName: 'do_action',
        arguments: { action: 'send' },
        priorState: { workIq: 'NOTHING_TO_READ', reason: 'ACTS' },
    });
const workIqProposal = { id: 'prp_1', kind: 'EXTERNAL_WRITE', operation: 'CREATE', status: 'PENDING', payloadJson: payload(WIQ_URL) };

const requestWith = (value: string) => {
    const req = new NextRequest(`https://app.example${WORK_IQ_CALLBACK_PATH}`);
    req.cookies.set(WORK_IQ_FLOW_COOKIE, value);
    return req;
};
const cookieOf = (bind: (res: NextResponse) => void) => {
    const res = NextResponse.json({});
    bind(res);
    return res.cookies.get(WORK_IQ_FLOW_COOKIE)!.value;
};
const sealed = (body: Record<string, unknown>) => {
    const key = Buffer.from(hkdfSync('sha256', env.AUTH_SECRET, '', 'inflect-agent365-work-iq-flow-v1', 32));
    const b = Buffer.from(JSON.stringify(body)).toString('base64url');
    return `${b}.${createHmac('sha256', key).update(b).digest('base64url')}`;
};

beforeEach(() => {
    jest.clearAllMocks();
    readClientMock.mockResolvedValue({
        ok: true,
        client: { entraTenantId: 'tid', clientId: 'cid', clientSecret: 's' },
    });
    exchangeMock.mockResolvedValue({ ok: true, accessToken: 'approver-token', objectId: OID });
    sponsorMock.mockResolvedValue({ ok: true, sponsorObjectId: OID.toUpperCase() });
    getProposalMock.mockResolvedValue(workIqProposal);
});

describe('the flow cookie carries a write approval', () => {
    it('seals the purpose and the proposal, and reads them back', () => {
        const flow = prepareWorkIqOAuthFlow({ tenantSlug: 'acme', userId: 'u1', purpose: 'APPROVE_WRITE', proposalId: 'prp_1' }, () => NOW);
        expect(readWorkIqOAuthFlow(requestWith(cookieOf(flow.bind)), flow.state, () => NOW)).toMatchObject({
            ok: true,
            flow: { purpose: 'APPROVE_WRITE', proposalId: 'prp_1', connectionId: null },
        });
    });

    it('refuses an approval that names no proposal', () => {
        const base = { id: 'state-1', tenantSlug: 'acme', userId: 'u1', agentId: null, codeVerifier: 'v'.repeat(43), exp: NOW / 1000 + 60 };
        expect(readWorkIqOAuthFlow(requestWith(sealed({ ...base, purpose: 'APPROVE_WRITE', proposalId: null })), 'state-1', () => NOW))
            .toMatchObject({ ok: false, reason: 'MALFORMED' });
        expect(() => prepareWorkIqOAuthFlow({ tenantSlug: 'acme', userId: 'u1', purpose: 'APPROVE_WRITE' })).toThrow();
    });
});

describe('which proposals are Work IQ writes', () => {
    it('is an external write to Work IQ\'s address, and nothing else', () => {
        expect(isWorkIqWriteProposal(workIqProposal)).toBe(true);
        expect(isWorkIqWriteProposal({ kind: 'EXTERNAL_WRITE', payloadJson: payload('https://mcp.example.com') })).toBe(false);
        expect(isWorkIqWriteProposal({ kind: 'RISK', payloadJson: payload(WIQ_URL) })).toBe(false);
        expect(isWorkIqWriteProposal({ kind: 'EXTERNAL_WRITE', payloadJson: '{not json' })).toBe(false);
    });
});

describe('starting an approval sign-in', () => {
    const input = { proposalId: 'prp_1', redirectUri: 'https://app.example/cb', state: 's', codeChallenge: 'c' };

    it('returns the Microsoft sign-in address for a pending Work IQ write', async () => {
        await expect(startWorkIqWriteApproval(ctx, input)).resolves.toEqual({
            authorizeUrl: 'https://login.microsoftonline.com/authorize?x',
        });
    });

    it.each([
        ['another kind of proposal', { ...workIqProposal, kind: 'RISK' }],
        ['a write to another server', { ...workIqProposal, payloadJson: payload('https://mcp.example.com') }],
        ['a decided proposal', { ...workIqProposal, status: 'ACCEPTED' }],
    ])('refuses %s before asking Microsoft', async (_label, proposal) => {
        getProposalMock.mockResolvedValue(proposal);
        await expect(startWorkIqWriteApproval(ctx, input)).rejects.toThrow();
        expect(readClientMock).not.toHaveBeenCalled();
    });

    it('refuses a person who could not approve, and an API key', async () => {
        const reader = makeRequestContext('READER', { tenantId: 't1', userId: 'u2' });
        await expect(startWorkIqWriteApproval(reader, input)).rejects.toMatchObject({ details: { reason: 'MAY_NOT_APPROVE' } });
        const key = makeRequestContext('OWNER', { tenantId: 't1', userId: 'u1', apiKeyId: 'key_1' });
        await expect(startWorkIqWriteApproval(key, input)).rejects.toMatchObject({ details: { reason: 'WORK_IQ_NOT_A_PERSON' } });
    });
});

describe('completing an approval sign-in', () => {
    const input = { proposalId: 'prp_1', code: 'code', codeVerifier: 'v'.repeat(43), redirectUri: 'https://app.example/cb' };

    it('approves with the approver\'s own token, and reports what the journal row says', async () => {
        approveMock.mockResolvedValue({ status: 'ACCEPTED', createdEntityId: 'jrn_1' });
        mockTx.externalWriteJournal.findFirst.mockResolvedValue({ outcome: 'APPLIED' });
        await expect(completeWorkIqWriteApproval(ctx, input)).resolves.toBe('sent');
        expect(approveMock).toHaveBeenCalledWith(ctx, 'prp_1', { workIqAuthorization: 'Bearer approver-token' });

        mockTx.externalWriteJournal.findFirst.mockResolvedValue({ outcome: 'INDETERMINATE' });
        await expect(completeWorkIqWriteApproval(ctx, input)).resolves.toBe('sent_outcome_unknown');
    });

    it('records a first signature without sending anything', async () => {
        approveMock.mockResolvedValue({ status: 'AWAITING_APPROVAL', createdEntityId: null });
        await expect(completeWorkIqWriteApproval(ctx, input)).resolves.toBe('signature_recorded');
        expect(mockTx.externalWriteJournal.findFirst).not.toHaveBeenCalled();
    });

    it('approves nothing when the token is not the approver\'s own account', async () => {
        sponsorMock.mockResolvedValue({ ok: true, sponsorObjectId: '99999999-1111-4222-8333-444444444444' });
        await expect(completeWorkIqWriteApproval(ctx, input)).resolves.toBe('not_your_account');
        expect(approveMock).not.toHaveBeenCalled();
        expect(logEventMock).toHaveBeenCalled();
    });

    it('approves nothing when Microsoft issues no token', async () => {
        exchangeMock.mockResolvedValue({ ok: false, refusal: 'CONSENT_REQUIRED' });
        await expect(completeWorkIqWriteApproval(ctx, input)).resolves.toBe('consent_required');
        expect(approveMock).not.toHaveBeenCalled();
    });

    it('names a refused approval, and a changed record apart', async () => {
        approveMock.mockRejectedValue(Object.assign(new Error('x'), { details: { reason: 'WORK_IQ_RECORD_CHANGED' } }));
        await expect(completeWorkIqWriteApproval(ctx, input)).resolves.toBe('record_changed');
        approveMock.mockRejectedValue(Object.assign(new Error('four eyes'), { details: { reason: 'SELF_APPROVAL' } }));
        await expect(completeWorkIqWriteApproval(ctx, input)).resolves.toBe('approval_refused');
    });
});
