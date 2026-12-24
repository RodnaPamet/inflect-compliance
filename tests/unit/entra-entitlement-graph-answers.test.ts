/**
 * How the Entra entitlement client reads Graph's answers: an error with and
 * without a code, an empty 204 body, a request or removal accepted with no id,
 * a removal carrying a justification, and discovery rows with missing or
 * wrongly typed fields. Graph is a scripted fetch double; nothing leaves.
 */
import { createEntraEntitlementClient } from '@/app-layer/integrations/providers/entra-id/entitlement';

const TARGET = '46184453-e63b-4f20-86c2-c557ed5d5df9';
const PACKAGE = 'a914b616-e04e-476b-aa37-91038f0b165b';
const POLICY = '2264bf65-76ba-417b-a27d-54d291f0cbc8';
const NOW = new Date('2026-10-08T12:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;

const CONNECTION = {
    tenantId: '0fc6f345-0eee-4408-89a9-96fdd1b6439d',
    clientId: 'e8c77dc2-69b3-43f4-bc51-3213c9d915b4',
    clientSecret: 'not-a-real-secret', // pragma: allowlist secret -- test fixture
};

interface Reply { status: number; body?: unknown }

function scriptedGraph(replies: Reply[]) {
    const sent: Array<{ url: string; body: unknown }> = [];
    const queue = [...replies];
    const impl = (async (url: unknown, init?: RequestInit) => {
        if (String(url).includes('/oauth2/v2.0/token')) {
            return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            });
        }
        sent.push({ url: String(url), body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
        const next = queue.shift() ?? { status: 500 };
        if (next.status === 204) return new Response(null, { status: 204 });
        return new Response(next.body === undefined ? '' : JSON.stringify(next.body), {
            status: next.status,
            headers: { 'Content-Type': 'application/json' },
        });
    }) as unknown as typeof fetch;
    return { impl, sent };
}

function clientFor(replies: Reply[], withClock = true) {
    const graph = scriptedGraph(replies);
    const client = createEntraEntitlementClient({
        connection: CONNECTION,
        doFetch: graph.impl,
        ...(withClock ? { now: () => NOW } : {}),
    });
    return { client, sent: graph.sent };
}

const grant = (justification?: string) => ({
    targetId: TARGET,
    accessPackageId: PACKAGE,
    assignmentPolicyId: POLICY,
    endDateTime: new Date(NOW.getTime() + 7 * DAY_MS),
    ...(justification === undefined ? {} : { justification }),
});

describe('readAssignments', () => {
    it('reads an empty 204 answer as no assignments', async () => {
        const { client } = clientFor([{ status: 204 }], false);
        await expect(client.readAssignments({ targetId: TARGET, accessPackageId: PACKAGE }))
            .resolves.toEqual({ all: [], live: [] });
    });

    it('names Graph error code when the body carries one', async () => {
        const { client } = clientFor([{ status: 403, body: { error: { code: 'Authorization_RequestDenied' } } }]);
        await expect(client.readAssignments({ targetId: TARGET, accessPackageId: PACKAGE }))
            .rejects.toThrow('Entra assignment read failed (Authorization_RequestDenied)');
    });

    it('falls back to the status when the error carries no code', async () => {
        const { client } = clientFor([{ status: 502, body: { error: {} } }]);
        await expect(client.readAssignments({ targetId: TARGET, accessPackageId: PACKAGE }))
            .rejects.toThrow('Entra assignment read failed (502)');
    });
});

describe('requestTimeBoundedAssignment', () => {
    it('sends the justification when one is given', async () => {
        const { client, sent } = clientFor([{ status: 201, body: { id: 'req-1' } }]);
        await expect(client.requestTimeBoundedAssignment(grant('Quarter close for Maria')))
            .resolves.toEqual({ requestId: 'req-1' });
        expect(sent[0].body).toEqual(expect.objectContaining({ justification: 'Quarter close for Maria' }));
    });

    it('throws on a refused request, naming the code', async () => {
        const { client } = clientFor([{ status: 400, body: { error: { code: 'InvalidPolicy' } } }]);
        await expect(client.requestTimeBoundedAssignment(grant()))
            .rejects.toThrow('Entra assignment request failed (InvalidPolicy)');
    });

    it('throws when Entra accepts the request but returns no id', async () => {
        const { client } = clientFor([{ status: 204 }]);
        await expect(client.requestTimeBoundedAssignment(grant()))
            .rejects.toThrow('returned no id');
    });
});

describe('requestAssignmentRemoval', () => {
    it('returns the request id and carries no justification when none is given', async () => {
        const { client, sent } = clientFor([{ status: 201, body: { id: 'rm-1' } }]);
        await expect(client.requestAssignmentRemoval({ assignmentId: 'as-1' }))
            .resolves.toEqual({ requestId: 'rm-1' });
        expect(sent[0].body).toEqual({ requestType: 'adminRemove', assignment: { id: 'as-1' } });
    });

    it('carries the justification when one is given', async () => {
        const { client, sent } = clientFor([{ status: 201, body: { id: 'rm-2' } }]);
        await client.requestAssignmentRemoval({ assignmentId: 'as-2', justification: 'Petar left' });
        expect(sent[0].body).toEqual({
            requestType: 'adminRemove',
            assignment: { id: 'as-2' },
            justification: 'Petar left',
        });
    });

    it('throws on a refused removal', async () => {
        const { client } = clientFor([{ status: 404, body: { error: { code: 'ResourceNotFound' } } }]);
        await expect(client.requestAssignmentRemoval({ assignmentId: 'as-3' }))
            .rejects.toThrow('Entra assignment removal failed (ResourceNotFound)');
    });

    it('throws when the removal is accepted with no id or an empty id', async () => {
        const empty = clientFor([{ status: 204 }]);
        await expect(empty.client.requestAssignmentRemoval({ assignmentId: 'as-4' }))
            .rejects.toThrow('accepted the removal request but returned no id');
        const blank = clientFor([{ status: 201, body: { id: '' } }]);
        await expect(blank.client.requestAssignmentRemoval({ assignmentId: 'as-5' }))
            .rejects.toThrow('accepted the removal request but returned no id');
    });
});

describe('discovery reads', () => {
    it('throws when a discovery page is refused', async () => {
        const { client } = clientFor([{ status: 401, body: 'not json' }]);
        await expect(client.readAccessPackages()).rejects.toThrow('Entra discovery read failed (401)');
    });

    it('reads an empty 204 page as no packages', async () => {
        const { client } = clientFor([{ status: 204 }]);
        await expect(client.readAccessPackages()).resolves.toEqual({ items: [], truncated: false });
    });

    it('keeps only typed fields of a package and drops a row with no id', async () => {
        const { client } = clientFor([{
            status: 200,
            body: {
                value: [
                    { id: 'pkg-1', displayName: 42, description: 'Finance access', isHidden: 'no' },
                    { displayName: 'No id' },
                ],
            },
        }]);
        await expect(client.readAccessPackages()).resolves.toEqual({
            items: [{ id: 'pkg-1', displayName: null, description: 'Finance access', isHidden: null }],
            truncated: false,
        });
    });

    it('drops a policy with no id and keeps a policy with no display name', async () => {
        const { client } = clientFor([{
            status: 200,
            body: {
                value: [
                    { id: '', displayName: 'Blank' },
                    { id: 'pol-1', displayName: null, accessPackage: { id: PACKAGE } },
                ],
            },
        }]);
        await expect(client.readAssignmentPolicies(PACKAGE)).resolves.toEqual({
            items: [{ id: 'pol-1', displayName: null, accessPackageId: PACKAGE }],
            truncated: false,
        });
    });
});
