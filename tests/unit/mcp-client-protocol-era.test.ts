/**
 * The external-tools MCP client speaks 2026-07-28 first and falls back to the
 * handshake era (#6119; owner decision 2026-12-05: this client only, the
 * legacy-access client keeps its handshake).
 *
 * What is pinned: which shape each request goes out in, what makes the client
 * fall back (and send a request twice) or refuse (and send it once), that the
 * answer is remembered per endpoint, and that a stateless result reads the same
 * as a handshake one. The last suite drives the client against this
 * repository's own server admission and dispatch, so the headers the client
 * mirrors are proved to be the ones the server checks.
 */
const safeFetchMock = jest.fn();
jest.mock('@/app-layer/automation/webhook-safety', () => ({
    safeFetch: (...a: unknown[]) => safeFetchMock(...a),
}));

import {
    callTool,
    forgetMcpProtocolEras,
    knownMcpProtocolEra,
    listTools,
    McpClientError,
    negotiateProtocol,
} from '@/app-layer/integrations/mcp/client';
import { admitMcpPayload, dispatchMcp, httpStatusOf, type McpHandlers } from '@/lib/mcp/protocol';

const URL_A = 'https://mcp.example.com/rpc';
const OPTS = { url: URL_A };

/** A Response double carrying `body` with `status`. */
function respond(body: unknown, status = 200) {
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    return {
        ok: status >= 200 && status < 300,
        status,
        headers: { get: (k: string) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
        body: {
            getReader() {
                let sent = false;
                return {
                    read: async () =>
                        sent
                            ? { done: true, value: undefined }
                            : ((sent = true), { done: false, value: new TextEncoder().encode(text) }),
                    cancel: async () => undefined,
                };
            },
        },
    };
}

/** What the client sent on call `i`: its body and its headers, header names lower-cased. */
function sent(i: number): { body: { id: string; method: string; params?: Record<string, unknown> }; headers: Record<string, string> } {
    const init = safeFetchMock.mock.calls[i][1] as { body: string; headers: Record<string, string> };
    const headers = Object.fromEntries(Object.entries(init.headers).map(([k, v]) => [k.toLowerCase(), v]));
    return { body: JSON.parse(init.body), headers };
}

/** Answer each request with `reply(id)`, at `status`. */
function answering(reply: (id: string) => unknown, status = 200) {
    return (_url: string, init: { body: string }) => Promise.resolve(respond(reply(JSON.parse(init.body).id), status));
}

const modernResult = (result: Record<string, unknown>) => (id: string) => ({
    jsonrpc: '2.0',
    id,
    result: { ...result, resultType: 'complete', _meta: { 'io.modelcontextprotocol/serverInfo': { name: 's', version: '1' } } },
});
const legacyResult = (result: Record<string, unknown>) => (id: string) => ({ jsonrpc: '2.0', id, result });

beforeEach(() => {
    jest.clearAllMocks();
    safeFetchMock.mockReset();
    forgetMcpProtocolEras();
});

describe('a server that answers the stateless form', () => {
    it('is sent 2026-07-28 with its mirrored headers, and is remembered as stateless', async () => {
        safeFetchMock.mockImplementation(answering(modernResult({ content: [{ type: 'text', text: 'ok' }] })));

        const result = await callTool(OPTS, 'get_user', { id: 'u1' });

        expect(safeFetchMock).toHaveBeenCalledTimes(1);
        const { body, headers } = sent(0);
        expect(body.params).toEqual({
            name: 'get_user',
            arguments: { id: 'u1' },
            _meta: {
                'io.modelcontextprotocol/protocolVersion': '2026-07-28',
                'io.modelcontextprotocol/clientCapabilities': {},
                'io.modelcontextprotocol/clientInfo': { name: 'inflect-compliance', version: '1.0.0' },
            },
        });
        expect(headers).toMatchObject({
            'mcp-protocol-version': '2026-07-28',
            'mcp-method': 'tools/call',
            'mcp-name': 'get_user',
        });
        // The framing is removed: the result reads as a handshake server's would.
        expect(result).toEqual({
            content: [{ type: 'text', text: 'ok' }],
            _meta: { 'io.modelcontextprotocol/serverInfo': { name: 's', version: '1' } },
        });
        expect(knownMcpProtocolEra(URL_A)).toBe('modern');
    });

    it('carries a tool name that is not plain ASCII in the base64 sentinel', async () => {
        safeFetchMock.mockImplementation(answering(modernResult({ content: [] })));
        await callTool(OPTS, 'réservation', {});
        expect(sent(0).headers['mcp-name']).toBe(`=?base64?${Buffer.from('réservation', 'utf8').toString('base64')}?=`);
    });

    it('refuses a result that asks for input this client cannot give', async () => {
        safeFetchMock.mockImplementation(
            answering((id) => ({ jsonrpc: '2.0', id, result: { resultType: 'input_required', inputRequests: {} } })),
        );
        await expect(callTool(OPTS, 'get_user', {})).rejects.toThrow(/cannot act on \(input_required\)/);
    });

    it('negotiates without a handshake: one server/discover, no initialize', async () => {
        safeFetchMock.mockImplementation(
            answering(modernResult({ supportedVersions: ['2026-07-28', '2025-06-18'], capabilities: { tools: {} } })),
        );
        await expect(negotiateProtocol(OPTS)).resolves.toEqual({ protocolVersion: '2026-07-28' });
        expect(safeFetchMock.mock.calls.map((_c, i) => sent(i).body.method)).toEqual(['server/discover']);
    });
});

describe('a handshake-era server', () => {
    it('that ignores the stateless shape is answered once and remembered; the next call goes out in the old form', async () => {
        safeFetchMock.mockImplementation(answering(legacyResult({ tools: [] })));

        await listTools(OPTS);
        await listTools(OPTS);

        expect(safeFetchMock).toHaveBeenCalledTimes(2);
        expect(sent(0).headers['mcp-protocol-version']).toBe('2026-07-28');
        const second = sent(1);
        expect(second.headers['mcp-protocol-version']).toBe('2025-06-18');
        expect(second.headers).not.toHaveProperty('mcp-method');
        expect(second.body.params).toBeUndefined();
        expect(knownMcpProtocolEra(URL_A)).toBe('legacy');
    });

    it.each([400, 404, 405])(
        'that refuses the stateless shape with a bare %i is sent the request once more, in the old form',
        async (status) => {
            safeFetchMock
                .mockImplementationOnce(() => Promise.resolve(respond('Bad Request', status)))
                .mockImplementation(answering(legacyResult({ content: [{ type: 'text', text: 'ok' }] })));

            await expect(callTool(OPTS, 'get_user', {})).resolves.toEqual({ content: [{ type: 'text', text: 'ok' }] });
            expect(safeFetchMock).toHaveBeenCalledTimes(2);
            expect(sent(1).body.params).toEqual({ name: 'get_user', arguments: {} });
            expect(knownMcpProtocolEra(URL_A)).toBe('legacy');
        },
    );

    it('is negotiated by its handshake when it does not know server/discover', async () => {
        safeFetchMock.mockImplementation((_u: string, init: { body: string }) => {
            const { id, method } = JSON.parse(init.body);
            return Promise.resolve(
                respond(
                    method === 'initialize'
                        ? { jsonrpc: '2.0', id, result: { protocolVersion: '2025-06-18' } }
                        : { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } },
                ),
            );
        });
        await expect(negotiateProtocol(OPTS)).resolves.toEqual({ protocolVersion: '2025-06-18' });
        expect(safeFetchMock.mock.calls.map((_c, i) => sent(i).body.method)).toEqual(['server/discover', 'initialize']);
    });

    it('that is dual-era and answers -32022 naming a handshake version is spoken to in that one', async () => {
        safeFetchMock
            .mockImplementationOnce(
                answering(
                    (id) => ({
                        jsonrpc: '2.0',
                        id,
                        error: { code: -32022, message: 'Unsupported', data: { supported: ['2025-06-18'], requested: '2026-07-28' } },
                    }),
                    400,
                ),
            )
            .mockImplementation(answering(legacyResult({ tools: [] })));

        await listTools(OPTS);
        expect(safeFetchMock).toHaveBeenCalledTimes(2);
        expect(sent(1).headers['mcp-protocol-version']).toBe('2025-06-18');
    });
});

describe('a refusal that says nothing about the era, or names a stateless fault, is sent once', () => {
    it('a -32020 header refusal is reported with its code, and the server is remembered as stateless', async () => {
        safeFetchMock.mockImplementation(
            answering((id) => ({ jsonrpc: '2.0', id, error: { code: -32020, message: 'Header mismatch: x' } }), 400),
        );
        const err = await callTool(OPTS, 'get_user', {}).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(McpClientError);
        expect((err as McpClientError).code).toBe(-32020);
        expect(safeFetchMock).toHaveBeenCalledTimes(1);
        expect(knownMcpProtocolEra(URL_A)).toBe('modern');
    });

    it('a -32022 naming no version this client speaks is reported, not retried', async () => {
        safeFetchMock.mockImplementation(
            answering(
                (id) => ({
                    jsonrpc: '2.0',
                    id,
                    error: { code: -32022, message: 'Unsupported', data: { supported: ['2027-01-01'], requested: '2026-07-28' } },
                }),
                400,
            ),
        );
        await expect(listTools(OPTS)).rejects.toMatchObject({ code: -32022 });
        expect(safeFetchMock).toHaveBeenCalledTimes(1);
    });

    it.each([401, 403, 500])('an HTTP %i is reported by its status, and teaches nothing about the era', async (status) => {
        safeFetchMock.mockImplementation(() => Promise.resolve(respond('', status)));
        await expect(callTool(OPTS, 'get_user', {})).rejects.toThrow(new RegExp(`HTTP ${status}`));
        expect(safeFetchMock).toHaveBeenCalledTimes(1);
        expect(knownMcpProtocolEra(URL_A)).toBeUndefined();
    });
});

describe('against this repository’s own server', () => {
    /** The routes' own two steps, admission then dispatch, behind the fetch seam. */
    const handlers: McpHandlers = {
        listTools: () => [{ name: 'get_user', description: 'A user', inputSchema: { type: 'object' } }],
        callTool: async (name) => ({ content: [{ type: 'text', text: `called ${name}` }] }),
        listResources: () => [],
        readResource: async () => ({ contents: [] }),
    };

    beforeEach(() => {
        safeFetchMock.mockImplementation(async (_url: string, init: { body: string; headers: Record<string, string> }) => {
            const payload = JSON.parse(init.body);
            const admitted = admitMcpPayload(payload, new Headers(init.headers));
            if (!admitted.ok) return respond(admitted.body, admitted.status);
            const reply = await dispatchMcp(payload, handlers);
            return respond(reply, httpStatusOf(reply!, admitted.modern));
        });
    });

    it('is admitted in the stateless form and stays in it', async () => {
        await expect(negotiateProtocol(OPTS)).resolves.toEqual({ protocolVersion: '2026-07-28' });
        const tools = await listTools(OPTS);
        const result = await callTool(OPTS, 'get_user', {});

        expect(tools.tools.map((t) => t.name)).toEqual(['get_user']);
        expect(result.content).toEqual([{ type: 'text', text: 'called get_user' }]);
        expect(safeFetchMock.mock.calls.map((_c, i) => sent(i).headers['mcp-protocol-version'])).toEqual([
            '2026-07-28',
            '2026-07-28',
            '2026-07-28',
        ]);
        expect(knownMcpProtocolEra(URL_A)).toBe('modern');
    });
});
