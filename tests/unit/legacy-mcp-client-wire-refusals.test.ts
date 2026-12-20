/**
 * The legacy MCP client's refusals that the fault catalogue does not reach.
 *
 * `legacy-mcp-client.test.ts` drives the thirteen-plus faults the fake server
 * knows how to produce. A real server can be wrong in more ways than that: it can
 * answer with a server error, a JSON-RPC error, a response carrying no result, an
 * `initialize` that names no version or no resources, or a read with no text in
 * it. Each of those must still end the read with a typed reason and
 * `complete: false`, never a throw and never a partial read reported as whole.
 *
 * The fake server still answers everything a case does not rewrite, so the
 * handshake, the session and every page a case leaves alone are the real,
 * conforming ones; a case changes exactly one response.
 *
 * It also covers `probeManifest`, which the other file never calls: the Test
 * button's read, which stops after the manifest.
 */

import {
    pullSnapshot,
    probeManifest,
    profileFirstPage,
    type FetchImpl,
} from '@/lib/mcp/client';
import {
    createLegacyMcpFakeServer,
    type LegacyMcpFakeServer,
} from '../helpers/legacy-mcp-fake-server';

const URL_ = 'https://legacy.example.test/mcp';
const TOKEN = 'fixture-bearer-token-for-refusals'; // pragma: allowlist secret — a fixture

interface Call {
    method: string;
    uri?: string;
}

type Override = (
    call: Call,
    forward: () => Promise<Response>,
) => Promise<Response | undefined> | Response | undefined;

/** The fake server's fetch, with one response replaced where `override` says so. */
function scripted(server: LegacyMcpFakeServer, override: Override): FetchImpl {
    return async (input, init) => {
        const sent = JSON.parse(String(init?.body ?? '{}')) as {
            method?: string;
            params?: { uri?: string };
        };
        const forward = () => server.fetch(input, init);
        const answer = await override({ method: sent.method ?? '', uri: sent.params?.uri }, forward);
        return answer ?? forward();
    };
}

/** The server's real answer, with its JSON-RPC body edited and its headers kept. */
async function edited(
    forward: () => Promise<Response>,
    edit: (body: Record<string, unknown>) => unknown,
): Promise<Response> {
    const real = await forward();
    const body = (await real.json()) as Record<string, unknown>;
    const headers = new Headers(real.headers);
    headers.delete('content-length');
    return new Response(JSON.stringify(edit(body)), { status: real.status, headers });
}

/** A read's real answer with the resource's JSON payload replaced. */
function withPayload(forward: () => Promise<Response>, payload: unknown): Promise<Response> {
    return edited(forward, (body) => ({
        ...body,
        result: { contents: [{ uri: 'inflect-access://x', text: JSON.stringify(payload) }] },
    }));
}

function json(value: unknown, status = 200): Response {
    return new Response(JSON.stringify(value), {
        status,
        headers: { 'content-type': 'application/json' },
    });
}

function pull(fetchImpl: FetchImpl, over: Partial<Parameters<typeof pullSnapshot>[0]> = {}) {
    return pullSnapshot({
        url: URL_,
        token: TOKEN,
        fetchImpl,
        requestTimeoutMs: 1_000,
        pullTimeoutMs: 5_000,
        ...over,
    });
}

async function expectRefused(res: Awaited<ReturnType<typeof pullSnapshot>>, kind: string, message: string) {
    expect(res.complete).toBe(false);
    expect(res.rows).toEqual([]);
    expect(res.reason).toEqual({ kind, message });
}

describe('legacy MCP client — egress failures', () => {
    it('reduces a fetch that throws to a typed egress refusal', async () => {
        const res = await pull(async () => {
            throw new Error('connect ECONNREFUSED');
        });
        await expectRefused(res, 'ssrf-blocked', 'egress refused: egress failed');
    });

    it('reads the cause a refused address carries, not the wrapper around it', async () => {
        const res = await pull(async () => {
            throw new Error('target resolves to a private address');
        });
        await expectRefused(res, 'ssrf-blocked', 'egress refused: address is not public');
    });

    it.each([
        ['nothing at all', null],
        ['an object with no headers', { status: 200, ok: true, headers: null, body: null }],
    ])('still answers with a reason when the fetch returns %s', async (_label, answer) => {
        // A defect in the injected seam must not escape as an exception: the
        // caller records the reason, so the read has to end in one.
        const res = await pull(async () => answer as unknown as Response);
        await expectRefused(res, 'ssrf-blocked', 'egress refused: egress failed');
    });
});

describe('legacy MCP client — a JSON-RPC answer that is not a result', () => {
    it('refuses a server error status', async () => {
        const server = createLegacyMcpFakeServer();
        const res = await pull(
            scripted(server, (call) => (call.method === 'initialize' ? json({}, 500) : undefined)),
        );
        await expectRefused(res, 'contract-violation', 'contract violation at http status: 500');
    });

    it('refuses a JSON-RPC error, naming only its code', async () => {
        const server = createLegacyMcpFakeServer();
        const res = await pull(
            scripted(server, (call) =>
                call.method === 'initialize'
                    ? json({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'secret detail' } })
                    : undefined,
            ),
        );
        await expectRefused(res, 'contract-violation', 'contract violation at rpc error: code -32601');
    });

    it('reads past an error member that is null when a result is there', async () => {
        const server = createLegacyMcpFakeServer({ accounts: 2, rowsPerPage: 2 });
        const res = await pull(
            scripted(server, (call, forward) =>
                call.method === 'initialize' ? edited(forward, (body) => ({ ...body, error: null })) : undefined,
            ),
        );
        expect(res.reason).toBeUndefined();
        expect(res.complete).toBe(true);
        expect(res.rows).toHaveLength(2);
    });

    it('refuses an answer carrying no result', async () => {
        const server = createLegacyMcpFakeServer();
        const res = await pull(
            scripted(server, (call) => (call.method === 'initialize' ? json({ jsonrpc: '2.0', id: 1 }) : undefined)),
        );
        await expectRefused(res, 'contract-violation', 'contract violation at rpc response: no result');
    });
});

describe('legacy MCP client — an initialize the client cannot use', () => {
    const initializeAnswering = (result: (real: Record<string, unknown>) => unknown) => {
        const server = createLegacyMcpFakeServer();
        return scripted(server, (call, forward) =>
            call.method === 'initialize'
                ? edited(forward, (body) => ({ ...body, result: result(body.result as Record<string, unknown>) }))
                : undefined,
        );
    };

    it('refuses a null result', async () => {
        const res = await pull(initializeAnswering(() => null));
        await expectRefused(res, 'contract-violation', 'contract violation at initialize: no result object');
    });

    it('refuses a result that names no protocol version', async () => {
        const res = await pull(initializeAnswering((real) => ({ ...real, protocolVersion: 20250618 })));
        await expectRefused(res, 'contract-violation', 'contract violation at initialize: protocolVersion missing');
    });

    it('refuses a server advertising no capabilities at all', async () => {
        const res = await pull(initializeAnswering((real) => ({ ...real, capabilities: undefined })));
        await expectRefused(
            res,
            'contract-violation',
            'contract violation at initialize: server advertises no resources',
        );
    });

    it('refuses a server whose capabilities leave out resources', async () => {
        const res = await pull(initializeAnswering((real) => ({ ...real, capabilities: { tools: {} } })));
        await expectRefused(
            res,
            'contract-violation',
            'contract violation at initialize: server advertises no resources',
        );
    });
});

describe('legacy MCP client — a read with no text in it', () => {
    const manifestAnswering = (result: unknown) => {
        const server = createLegacyMcpFakeServer();
        return scripted(server, (call, forward) =>
            call.method === 'resources/read' && call.uri === 'inflect-access://manifest'
                ? edited(forward, (body) => ({ ...body, result }))
                : undefined,
        );
    };

    it.each([
        ['a null result', null],
        ['a result with no contents', {}],
        ['contents whose text is not a string', { contents: [{ uri: 'inflect-access://manifest', text: 5 }] }],
    ])('refuses %s', async (_label, result) => {
        const res = await pull(manifestAnswering(result));
        await expectRefused(res, 'contract-violation', 'contract violation at resources/read: no text content');
        expect(res.manifest).toBeNull();
    });

    it('refuses text that is not JSON, without quoting it', async () => {
        const res = await pull(
            manifestAnswering({ contents: [{ uri: 'inflect-access://manifest', text: '{"contract": secret' }] }),
        );
        await expectRefused(res, 'contract-violation', 'contract violation at resource payload: not valid JSON');
    });
});

describe('legacy MCP client — pages', () => {
    it('reads with the documented budgets when the caller names none', async () => {
        const server = createLegacyMcpFakeServer({ accounts: 3, rowsPerPage: 3 });
        const res = await pullSnapshot({ url: URL_, token: TOKEN, fetchImpl: server.fetch });
        expect(res.reason).toBeUndefined();
        expect(res.complete).toBe(true);
        expect(res.rows).toHaveLength(3);
    });

    it('refuses a page holding more rows than the caller allows, keeping none of them', async () => {
        const server = createLegacyMcpFakeServer({ accounts: 5, rowsPerPage: 3 });
        const res = await pull(server.fetch, { maxRowsPerPage: 2 });
        await expectRefused(res, 'cap-exceeded', 'cap exceeded: rows-per-page limit 2, observed 3');
        // The manifest was read before the refusal, and is reported.
        expect(res.manifest).not.toBeNull();
    });

    it('refuses a page that fails the page schema', async () => {
        const server = createLegacyMcpFakeServer({ accounts: 2, rowsPerPage: 2 });
        const res = await pull(
            scripted(server, (call, forward) =>
                call.method === 'resources/read' && call.uri?.startsWith('inflect-access://accounts/')
                    ? withPayload(forward, { snapshotId: 'snap-1', page: 1, rows: 'not rows' })
                    : undefined,
            ),
        );
        await expectRefused(res, 'contract-violation', 'contract violation at page: failed schema validation');
    });
});

describe('legacy MCP client — the Test button read (probeManifest)', () => {
    it('returns the manifest after the handshake, with the documented budgets', async () => {
        const server = createLegacyMcpFakeServer({ accounts: 4, rowsPerPage: 2 });
        const manifest = await probeManifest({ url: URL_, token: TOKEN, fetchImpl: server.fetch });

        expect(manifest.pages).toHaveLength(2);
        // Nothing past the manifest: a probe never reads a page.
        const reads = server.requests.filter((r) => r.method === 'resources/read');
        expect(reads.map((r) => r.uri)).toEqual(['inflect-access://manifest']);
    });

    it('honours the budgets a caller names', async () => {
        const server = createLegacyMcpFakeServer();
        const manifest = await probeManifest({
            url: URL_,
            token: TOKEN,
            fetchImpl: server.fetch,
            requestTimeoutMs: 2_000,
            maxBytesPerResponse: 64 * 1024,
        });
        expect(manifest.snapshot.id).toBe(server.snapshotId());
    });

    it('throws a typed refusal for a manifest that fails the schema', async () => {
        const server = createLegacyMcpFakeServer();
        const fetchImpl = scripted(server, (call, forward) =>
            call.method === 'resources/read' ? withPayload(forward, { contract: 'nothing like it' }) : undefined,
        );
        await expect(probeManifest({ url: URL_, token: TOKEN, fetchImpl })).rejects.toMatchObject({
            kind: 'contract-violation',
            message: 'contract violation at manifest: failed schema validation',
        });
    });

    it('throws a typed refusal for a handshake that fails', async () => {
        const server = createLegacyMcpFakeServer();
        const fetchImpl = scripted(server, (call) => (call.method === 'initialize' ? json({}, 502) : undefined));
        await expect(probeManifest({ url: URL_, token: TOKEN, fetchImpl })).rejects.toMatchObject({
            kind: 'contract-violation',
            message: 'contract violation at http status: 502',
        });
    });
});

describe('legacy MCP client — the profile read (profileFirstPage)', () => {
    it('reads page one with the documented request budget and a caller-named byte cap', async () => {
        const server = createLegacyMcpFakeServer({ accounts: 5, rowsPerPage: 2 });
        const res = await profileFirstPage({
            url: URL_,
            token: TOKEN,
            fetchImpl: server.fetch,
            maxBytesPerResponse: 64 * 1024,
        });
        expect(res.rows).toHaveLength(2);
        expect(res.truncated).toBe(true);
    });

    it('throws a typed refusal for a first page that fails the page schema', async () => {
        const server = createLegacyMcpFakeServer({ accounts: 2, rowsPerPage: 2 });
        const fetchImpl = scripted(server, (call, forward) =>
            call.method === 'resources/read' && call.uri?.startsWith('inflect-access://accounts/')
                ? withPayload(forward, { snapshotId: server.snapshotId(), page: 1 })
                : undefined,
        );
        await expect(
            profileFirstPage({ url: URL_, token: TOKEN, fetchImpl, requestTimeoutMs: 1_000 }),
        ).rejects.toMatchObject({
            kind: 'contract-violation',
            message: 'contract violation at page: failed schema validation',
        });
    });
});
