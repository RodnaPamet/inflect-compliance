/**
 * The stateless protocol revision, 2026-07-28, beside the handshake ones
 * (#6119): which era a POST speaks, what a stateless one must carry to be
 * admitted, and what its answers carry that a handshake answer does not.
 *
 * Pure protocol: `admitMcpPayload` and `dispatchMcp` over plain values. The
 * three routes that call them are exercised in `mcp-route-stateless.test.ts`.
 */
import {
    admitMcpPayload,
    ALL_PROTOCOL_VERSIONS,
    dispatchMcp,
    httpStatusOf,
    RpcErrorCode,
    SERVER_INFO,
    type HeaderReader,
    type JsonRpcError,
    type JsonRpcRequest,
    type JsonRpcResponse,
    type JsonRpcSuccess,
    type McpHandlers,
} from '@/lib/mcp/protocol';

const MODERN = '2026-07-28';

/** A header reader over a plain map, which (unlike `Headers`) can hold any character. */
function headersOf(map: Record<string, string>): HeaderReader {
    const lower = Object.fromEntries(Object.entries(map).map(([k, v]) => [k.toLowerCase(), v]));
    return { get: (name) => lower[name.toLowerCase()] ?? null };
}

function modernRequest(
    method: string,
    params: Record<string, unknown> = {},
    version: unknown = MODERN,
): JsonRpcRequest {
    return {
        jsonrpc: '2.0',
        id: 1,
        method,
        params: {
            ...params,
            _meta: {
                'io.modelcontextprotocol/protocolVersion': version,
                'io.modelcontextprotocol/clientCapabilities': {},
            },
        },
    };
}

/** The headers a conforming client sends with `request`. */
function mirroredHeaders(request: JsonRpcRequest, overrides: Record<string, string | null> = {}) {
    const params = (request.params ?? {}) as Record<string, unknown>;
    const name = (params.name ?? params.uri) as string | undefined;
    const base: Record<string, string | null> = {
        'MCP-Protocol-Version': MODERN,
        'Mcp-Method': request.method,
        ...(name !== undefined ? { 'Mcp-Name': name } : {}),
        ...overrides,
    };
    return headersOf(
        Object.fromEntries(Object.entries(base).filter(([, v]) => v !== null)) as Record<string, string>,
    );
}

function refusalOf(admission: ReturnType<typeof admitMcpPayload>): { status: number; error: JsonRpcError['error'] } {
    if (admission.ok) throw new Error('expected a refusal, got admission');
    return { status: admission.status, error: admission.body.error };
}

const handlers: McpHandlers = {
    listTools: () => [{ name: 'list_risks', description: 'Risks', inputSchema: { type: 'object' } }],
    callTool: async () => ({ content: [{ type: 'text', text: '{"items":[]}' }] }),
    listResources: () => [{ uri: 'ic://frameworks', name: 'Frameworks' }],
    readResource: async (uri) => ({ contents: [{ uri, text: '[]' }] }),
};

function success(res: JsonRpcResponse | null): Record<string, unknown> {
    expect(res).not.toBeNull();
    expect(res).toHaveProperty('result');
    return (res as JsonRpcSuccess).result as Record<string, unknown>;
}

describe('which era a POST speaks', () => {
    it('a body with no _meta version and no header is the handshake era, batches included', () => {
        const single = admitMcpPayload({ jsonrpc: '2.0', id: 1, method: 'initialize' }, headersOf({}));
        const batch = admitMcpPayload(
            [
                { jsonrpc: '2.0', id: 1, method: 'tools/list' },
                { jsonrpc: '2.0', id: 2, method: 'ping' },
            ],
            headersOf({}),
        );
        expect(single).toMatchObject({ ok: true, modern: false, batch: false });
        expect(batch).toMatchObject({ ok: true, modern: false, batch: true });
    });

    it.each(['2025-06-18', '2024-11-05', '2025-11-25'])(
        'a handshake client sending MCP-Protocol-Version: %s is left alone, whatever else its headers say',
        (version) => {
            const admitted = admitMcpPayload(
                { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_risks' } },
                headersOf({ 'MCP-Protocol-Version': version, 'Mcp-Method': 'something/else' }),
            );
            expect(admitted).toMatchObject({ ok: true, modern: false });
        },
    );

    it('a conforming stateless request is admitted as one message', () => {
        const request = modernRequest('tools/call', { name: 'list_risks', arguments: {} });
        expect(admitMcpPayload(request, mirroredHeaders(request))).toEqual({
            ok: true,
            requests: [request],
            batch: false,
            modern: true,
        });
    });
});

describe('what a stateless request must carry (-32020, HTTP 400)', () => {
    const call = modernRequest('tools/call', { name: 'list_risks', arguments: {} });

    it.each([
        ['MCP-Protocol-Version is missing', { 'MCP-Protocol-Version': null }],
        ['MCP-Protocol-Version disagrees with _meta', { 'MCP-Protocol-Version': '2027-01-01' }],
        ['Mcp-Method is missing', { 'Mcp-Method': null }],
        ['Mcp-Method names another method', { 'Mcp-Method': 'tools/list' }],
        ['Mcp-Name is missing on tools/call', { 'Mcp-Name': null }],
        ['Mcp-Name names another tool', { 'Mcp-Name': 'list_controls' }],
        ['Mcp-Name holds a character a header may not', { 'Mcp-Name': 'list_risks\u0000' }],
        ['Mcp-Name is a sentinel that is not UTF-8', { 'Mcp-Name': `=?base64?${Buffer.from([0xff, 0xfe]).toString('base64')}?=` }],
    ])('refuses when %s', (_label, overrides) => {
        const { status, error } = refusalOf(admitMcpPayload(call, mirroredHeaders(call, overrides)));
        expect(status).toBe(400);
        expect(error.code).toBe(RpcErrorCode.HeaderMismatch);
        expect(error.message).toMatch(/^Header mismatch: /);
    });

    it('refuses a modern header over a body that names no version', () => {
        const bare = { jsonrpc: '2.0', id: 3, method: 'tools/list' };
        const { error } = refusalOf(
            admitMcpPayload(bare, headersOf({ 'MCP-Protocol-Version': MODERN, 'Mcp-Method': 'tools/list' })),
        );
        expect(error.code).toBe(RpcErrorCode.HeaderMismatch);
    });

    it('reads Mcp-Name through its base64 sentinel before comparing', () => {
        const read = modernRequest('resources/read', { uri: 'ic://frameworks/ISO27001 ü/requirements' });
        const encoded = `=?base64?${Buffer.from('ic://frameworks/ISO27001 ü/requirements', 'utf8').toString('base64')}?=`;
        expect(admitMcpPayload(read, mirroredHeaders(read, { 'Mcp-Name': encoded }))).toMatchObject({ ok: true });
        expect(
            refusalOf(admitMcpPayload(read, mirroredHeaders(read, { 'Mcp-Name': '=?base64?aWM6Ly9vdGhlcg==?=' })))
                .error.code,
        ).toBe(RpcErrorCode.HeaderMismatch);
    });

    it('needs no Mcp-Name for a method that carries no name', () => {
        const list = modernRequest('tools/list');
        expect(admitMcpPayload(list, mirroredHeaders(list))).toMatchObject({ ok: true, modern: true });
    });

    it('refuses a stateless batch: the transport carries one message per POST', () => {
        const a = modernRequest('tools/list');
        const { status, error } = refusalOf(admitMcpPayload([a, { ...a, id: 2 }], mirroredHeaders(a)));
        expect(status).toBe(400);
        expect(error.code).toBe(RpcErrorCode.InvalidRequest);
    });
});

describe('a version this server does not serve (-32022, HTTP 400)', () => {
    it.each([
        ['an unknown date', '2027-01-01'],
        ['a handshake version sent in the stateless shape', '2025-06-18'],
    ])('answers %s with every version it does serve, and the one asked for', (_label, version) => {
        const request = modernRequest('tools/list', {}, version);
        const { status, error } = refusalOf(
            admitMcpPayload(request, mirroredHeaders(request, { 'MCP-Protocol-Version': version })),
        );
        expect(status).toBe(400);
        expect(error).toEqual({
            code: RpcErrorCode.UnsupportedProtocolVersion,
            message: 'Unsupported protocol version',
            data: { supported: [...ALL_PROTOCOL_VERSIONS], requested: version },
        });
        expect(ALL_PROTOCOL_VERSIONS).toEqual(['2026-07-28', '2025-06-18', '2024-11-05']);
    });

    it('dispatch refuses it too, for a caller that skipped admission', async () => {
        const res = await dispatchMcp(modernRequest('tools/list', {}, 42), handlers);
        expect((res as JsonRpcError).error.code).toBe(RpcErrorCode.UnsupportedProtocolVersion);
        expect((res as JsonRpcError).error.data).toEqual({ supported: [...ALL_PROTOCOL_VERSIONS], requested: '42' });
    });
});

describe('a stateless answer', () => {
    it('server/discover names every served version, the capabilities and the server', async () => {
        const result = success(await dispatchMcp(modernRequest('server/discover'), handlers));
        expect(result).toEqual({
            supportedVersions: [...ALL_PROTOCOL_VERSIONS],
            capabilities: { tools: {}, resources: {} },
            instructions: expect.any(String),
            ttlMs: 3_600_000,
            cacheScope: 'public',
            resultType: 'complete',
            _meta: { 'io.modelcontextprotocol/serverInfo': SERVER_INFO },
        });
    });

    it('is the handshake answer plus resultType, the server, and for a list or read the cache hints', async () => {
        const legacy = success(await dispatchMcp({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, handlers));
        const modern = success(await dispatchMcp(modernRequest('tools/list'), handlers));
        expect(legacy).toEqual({ tools: handlers.listTools() });
        expect(modern).toEqual({
            ...legacy,
            ttlMs: 0,
            cacheScope: 'private',
            resultType: 'complete',
            _meta: { 'io.modelcontextprotocol/serverInfo': SERVER_INFO },
        });

        const read = success(await dispatchMcp(modernRequest('resources/read', { uri: 'ic://frameworks' }), handlers));
        expect(read).toMatchObject({ contents: [{ uri: 'ic://frameworks', text: '[]' }], ttlMs: 0, cacheScope: 'private' });
    });

    it('a tool call carries resultType and the server, and no cache hint', async () => {
        const result = success(
            await dispatchMcp(modernRequest('tools/call', { name: 'list_risks', arguments: {} }), handlers),
        );
        expect(result).toEqual({
            content: [{ type: 'text', text: '{"items":[]}' }],
            resultType: 'complete',
            _meta: { 'io.modelcontextprotocol/serverInfo': SERVER_INFO },
        });
    });

    it.each(['initialize', 'ping', 'logging/setLevel'])(
        '%s is not a method of this era: method-not-found, HTTP 404',
        async (method) => {
            const res = (await dispatchMcp(modernRequest(method), handlers)) as JsonRpcError;
            expect(res.error.code).toBe(RpcErrorCode.MethodNotFound);
            expect(httpStatusOf(res, true)).toBe(404);
        },
    );

    it('a handshake answer keeps its HTTP 200 whatever it says, and gets no envelope', async () => {
        const notFound = await dispatchMcp({ jsonrpc: '2.0', id: 1, method: 'nope' }, handlers);
        expect(httpStatusOf(notFound as JsonRpcResponse, false)).toBe(200);
        const discover = success(await dispatchMcp({ jsonrpc: '2.0', id: 1, method: 'server/discover' }, handlers));
        expect(discover).not.toHaveProperty('resultType');
        expect(discover.supportedVersions).toEqual([...ALL_PROTOCOL_VERSIONS]);
    });

    it('maps each stateless refusal to its HTTP status', () => {
        const err = (code: number): JsonRpcError => ({ jsonrpc: '2.0', id: 1, error: { code, message: 'x' } });
        expect(httpStatusOf(err(RpcErrorCode.HeaderMismatch), true)).toBe(400);
        expect(httpStatusOf(err(RpcErrorCode.MissingRequiredClientCapability), true)).toBe(400);
        expect(httpStatusOf(err(RpcErrorCode.UnsupportedProtocolVersion), true)).toBe(400);
        expect(httpStatusOf(err(RpcErrorCode.InvalidParams), true)).toBe(200);
        expect(httpStatusOf({ jsonrpc: '2.0', id: 1, result: {} }, true)).toBe(200);
    });
});
