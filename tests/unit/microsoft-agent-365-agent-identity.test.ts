/**
 * The three Graph calls on an Entra agent identity (Agent 365 Step 2), over a
 * faux `safeFetch`. What it holds: the fixed host and paths; an answer that
 * does not carry a boolean `accountEnabled` for the identity asked about is
 * UNEXPECTED, never "enabled"; a 404 delete is success; non-GUID ids never
 * reach a URL; Graph's text never leaves the module.
 */
const mockSafeFetch = jest.fn<Promise<Response>, [string, RequestInit | undefined]>();
jest.mock('@/app-layer/automation/webhook-safety', () => ({
    ...jest.requireActual('@/app-layer/automation/webhook-safety'),
    safeFetch: (url: string, init?: RequestInit) => mockSafeFetch(url, init),
}));

import {
    createAgentIdentity,
    deleteAgentIdentity,
    readAgentIdentity,
} from '@/app-layer/integrations/providers/microsoft-agent-365/agent-identity';

const OID = '0f0f0f0f-1111-4222-8333-444444444444';
const APP = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => mockSafeFetch.mockReset());

describe('readAgentIdentity', () => {
    it('reads accountEnabled from the fixed host', async () => {
        mockSafeFetch.mockResolvedValue(json(200, { id: OID, appId: APP, accountEnabled: false }));
        expect(await readAgentIdentity('t', OID)).toEqual({ kind: 'FOUND', accountEnabled: false });
        expect(mockSafeFetch.mock.calls[0][0]).toBe(
            `https://graph.microsoft.com/v1.0/servicePrincipals/${OID}?$select=id,appId,accountEnabled`,
        );
    });

    it('reads a missing accountEnabled, or an answer about another object, as UNEXPECTED — never enabled', async () => {
        mockSafeFetch.mockResolvedValueOnce(json(200, { id: OID }));
        expect(await readAgentIdentity('t', OID)).toEqual({ kind: 'FAILED', failure: 'UNEXPECTED_RESPONSE' });
        mockSafeFetch.mockResolvedValueOnce(json(200, { id: APP, accountEnabled: true }));
        expect(await readAgentIdentity('t', OID)).toEqual({ kind: 'FAILED', failure: 'UNEXPECTED_RESPONSE' });
    });

    it('maps 404, 403, 429, 5xx and a thrown transport', async () => {
        mockSafeFetch.mockResolvedValueOnce(json(404, {}));
        expect(await readAgentIdentity('t', OID)).toEqual({ kind: 'NOT_FOUND' });
        mockSafeFetch.mockResolvedValueOnce(json(403, {}));
        expect(await readAgentIdentity('t', OID)).toEqual({ kind: 'FAILED', failure: 'FORBIDDEN' });
        mockSafeFetch.mockResolvedValueOnce(json(429, {}));
        expect(await readAgentIdentity('t', OID)).toEqual({ kind: 'FAILED', failure: 'RATE_LIMITED' });
        mockSafeFetch.mockResolvedValueOnce(json(502, {}));
        expect(await readAgentIdentity('t', OID)).toEqual({ kind: 'FAILED', failure: 'UNREACHABLE' });
        mockSafeFetch.mockRejectedValueOnce(new Error('reset'));
        expect(await readAgentIdentity('t', OID)).toEqual({ kind: 'FAILED', failure: 'UNREACHABLE' });
    });

    it('never builds a URL from something that is not a GUID', async () => {
        expect(await readAgentIdentity('t', '../users')).toEqual({ kind: 'FAILED', failure: 'REJECTED' });
        expect(await deleteAgentIdentity('t', 'x?y')).toEqual({ ok: false, failure: 'REJECTED' });
        expect(await createAgentIdentity('t', { displayName: 'a', blueprintAppId: 'nope', sponsorObjectId: OID })).toEqual({
            ok: false, failure: 'REJECTED',
        });
        expect(mockSafeFetch).not.toHaveBeenCalled();
    });
});

describe('createAgentIdentity', () => {
    it('posts the documented body with the OData-Version header and returns the ids', async () => {
        mockSafeFetch.mockResolvedValue(json(201, { id: OID, appId: APP }));
        const r = await createAgentIdentity('tok', { displayName: 'Inflect: A (x)', blueprintAppId: APP, sponsorObjectId: OID });
        expect(r).toEqual({ ok: true, identity: { objectId: OID, appId: APP } });
        const [url, init] = mockSafeFetch.mock.calls[0];
        expect(url).toBe('https://graph.microsoft.com/beta/servicePrincipals/microsoft.graph.agentIdentity');
        expect((init?.headers as Record<string, string>)['OData-Version']).toBe('4.0');
        expect(JSON.parse(String(init?.body))).toEqual({
            displayName: 'Inflect: A (x)',
            agentIdentityBlueprintId: APP,
            'sponsors@odata.bind': [`https://graph.microsoft.com/v1.0/users/${OID}`],
        });
    });

    it('refuses a 201 whose ids are not GUIDs', async () => {
        mockSafeFetch.mockResolvedValue(json(201, { id: 'x', appId: APP }));
        expect(await createAgentIdentity('t', { displayName: 'a', blueprintAppId: APP, sponsorObjectId: OID })).toEqual({
            ok: false, failure: 'UNEXPECTED_RESPONSE',
        });
    });
});

describe('deleteAgentIdentity', () => {
    it('treats 204 as deleted and 404 as already gone', async () => {
        mockSafeFetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
        expect(await deleteAgentIdentity('t', OID)).toEqual({ ok: true, alreadyGone: false });
        mockSafeFetch.mockResolvedValueOnce(new Response(null, { status: 404 }));
        expect(await deleteAgentIdentity('t', OID)).toEqual({ ok: true, alreadyGone: true });
    });
});
