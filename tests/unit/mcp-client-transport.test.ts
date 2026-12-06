/**
 * THE OUTBOUND MCP TRANSPORT, AND THE BOUNDS THAT MAKE IT SAFE TO POINT AT A
 * URL SOMEBODY ELSE CHOSE.
 *
 * An MCP server URL is tenant-supplied. The SSRF question — https only, no
 * private addresses, no DNS rebinding, no redirects — is `safeFetch`'s, and
 * this file asserts the client GOES THROUGH it rather than re-testing what
 * `webhook-safety` already proves. A client that called `fetch` directly would
 * pass every test below while being the exact primitive that module exists to
 * deny, so the first test is that the seam is used at all.
 *
 * What IS this file's own subject: the two bounds, and the refusal to trust
 * what comes back.
 */
const safeFetchMock = jest.fn();
jest.mock('@/app-layer/automation/webhook-safety', () => ({
    safeFetch: (...a: unknown[]) => safeFetchMock(...a),
}));

import {
    negotiateProtocol,
    forgetMcpProtocolEras,
    listTools,
    callTool,
    describeAuthChallenge,
    McpClientError,
    MCP_MAX_RESPONSE_BYTES,
} from '@/app-layer/integrations/mcp/client';
import { MCP_TOOL_NAME_MAX_LENGTH } from '@/lib/mcp/external-tool-name';

/** A Response whose body streams `text` in one chunk. */
const bodyOf = (
    text: string,
    ok = true,
    status = 200,
    contentType = 'application/json',
    // Same reasoning as the content-type below, one header along: a challenge
    // the double cannot express is a code path no test can reach.
    extraHeaders: Record<string, string> = {},
) => ({
    ok,
    status,
    // Headers are part of the CONTRACT, not decoration. This double carried
    // none until #2906's proving run: streamable HTTP lets a server answer in
    // either JSON or SSE and the content-type is how a client tells them apart,
    // so a double without headers could not express the difference — and the
    // SSE path shipped untested because no test could have reached it.
    headers: {
        get: (k: string) => {
            const key = k.toLowerCase();
            if (key === 'content-type') return contentType;
            const found = Object.entries(extraHeaders).find(([h]) => h.toLowerCase() === key);
            return found ? found[1] : null;
        },
    },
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
});

const OPTS = { url: 'https://mcp.example.com/rpc' };

beforeEach(() => {
    jest.clearAllMocks();
    // The era each endpoint speaks is remembered across calls (#6119); every
    // case here starts from a client that has met no server.
    forgetMcpProtocolEras();
});

describe('every request goes through the SSRF-safe seam', () => {
    it('calls safeFetch, never a bare fetch', async () => {
        safeFetchMock.mockResolvedValue(
            bodyOf(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-06-18' } })),
        );

        await negotiateProtocol(OPTS);

        // THE ASSERTION WITH TEETH. `webhook-safety` resolves DNS, re-checks
        // every address, pins the connection to them and refuses redirects.
        // None of that applies to a client that reached for global fetch.
        // Two requests against this handshake-era server: `server/discover`,
        // then `initialize` (#6119). Both went through the seam.
        expect(safeFetchMock.mock.calls.map((c) => c[0])).toEqual([OPTS.url, OPTS.url]);
    });

    it('sends the authorization the caller resolved, and nothing when there is none', async () => {
        safeFetchMock.mockResolvedValue(
            bodyOf(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: [] } })),
        );

        await listTools({ ...OPTS, authorization: 'Bearer x' });
        expect((safeFetchMock.mock.calls[0][1] as { headers: Record<string, string> }).headers)
            .toHaveProperty('Authorization', 'Bearer x');

        safeFetchMock.mockClear();
        await listTools(OPTS);
        expect((safeFetchMock.mock.calls[0][1] as { headers: Record<string, string> }).headers)
            .not.toHaveProperty('Authorization');
    });
});

describe('what comes back is bounded and distrusted', () => {
    it('refuses a body over the cap instead of buffering it', async () => {
        // The failure this prevents is an OOM in a worker, which surfaces as
        // an infrastructure incident rather than as a bad connection.
        safeFetchMock.mockResolvedValue(bodyOf('x'.repeat(MCP_MAX_RESPONSE_BYTES + 1)));

        await expect(listTools(OPTS)).rejects.toThrow(/exceeded .* bytes/);
    });

    it('accepts a body just under the cap', async () => {
        // The other side of the boundary. A cap that refused everything would
        // satisfy the test above while breaking every real call.
        const tools = [{ name: 'q', description: 'd', inputSchema: {} }];
        const payload = JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools } });
        expect(payload.length).toBeLessThan(MCP_MAX_RESPONSE_BYTES);
        safeFetchMock.mockResolvedValue(bodyOf(payload));

        await expect(listTools(OPTS)).resolves.toEqual({ tools, refusedNames: 0, truncated: false });
    });

    it('does not echo a non-JSON body into the error', async () => {
        // Attacker-influenced text of unknown shape, and an error string is one
        // of the few things that reliably reaches a log.
        safeFetchMock.mockResolvedValue(bodyOf('<html>secret-ish garbage</html>'));

        await expect(listTools(OPTS)).rejects.toThrow(/non-JSON body/);
        await expect(listTools(OPTS)).rejects.not.toThrow(/secret-ish/);
    });

    it('surfaces a JSON-RPC error as a refusal, with its code', async () => {
        safeFetchMock.mockResolvedValue(
            bodyOf(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'no such tool' } })),
        );

        await expect(callTool(OPTS, 'nope', {})).rejects.toMatchObject({
            name: 'McpClientError',
            code: -32601,
        });
    });

    it('BOUNDS a JSON-RPC error message, and strips its control characters', async () => {
        // The rule the non-JSON test above states, applied to the other place
        // a server supplies text. `error.message` was interpolated verbatim,
        // and the body cap was its only limit — so most of a megabyte of
        // arbitrary text could reach the thrown error, the API error response,
        // the logs, and any run step or audit text built from them.
        const flood = 'A'.repeat(5000);
        safeFetchMock.mockResolvedValue(
            bodyOf(JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                error: { code: -32000, message: `head\u0007\u0000${flood}` },
            })),
        );

        // `then(_, onRejected)` rather than `.catch`, so the captured value is
        // typed `Error | null` instead of `Error | McpToolResult` — the latter
        // does not narrow to `.message` and is a Typecheck failure, not a test
        // failure, so it passes locally under jest and fails in CI.
        const err = await callTool(OPTS, 'nope', {}).then(
            () => null,
            (e: unknown) => e as Error,
        );
        expect(err).toBeInstanceOf(Error);
        if (!err) throw new Error('expected a rejection');
        // Bounded: nowhere near the 5000 the server sent, and the ellipsis says
        // it was cut rather than that the server was terse.
        expect(err.message.length).toBeLessThan(400);
        expect(err.message).toContain('…');
        // The readable head survives — a bound that threw the diagnosis away
        // would be worse than the flood.
        expect(err.message).toContain('head');
        // No control characters reach whatever reads this.
        expect(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(err.message)).toBe(false);
    });

    it('keeps a short error message intact, and says so when there is none', async () => {
        // The other side of the boundary: a bound that mangled ordinary
        // messages would satisfy the test above while making every real
        // refusal unreadable.
        safeFetchMock.mockResolvedValue(
            bodyOf(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'no such tool' } })),
        );
        await expect(callTool(OPTS, 'nope', {})).rejects.toThrow(/no such tool/);

        // A server that sends no message at all is reported as that, rather
        // than as a truncated-looking blank.
        safeFetchMock.mockResolvedValue(
            bodyOf(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32601 } })),
        );
        await expect(callTool(OPTS, 'nope', {})).rejects.toThrow(/\(no message\)/);
    });

    it('refuses a handshake that names no protocol version', async () => {
        // A handshake that agreed nothing is not a handshake. Carrying on
        // would mean every later call assumed a dialect neither side stated.
        safeFetchMock.mockResolvedValue(bodyOf(JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} })));

        await expect(negotiateProtocol(OPTS)).rejects.toThrow(/did not name a protocol version/);
    });

    it('treats a missing tools array as EMPTY, not as everything', async () => {
        // Fail-closed on a malformed catalogue: an absent list must not read
        // as "no restriction". Nothing is callable on the strength of this
        // list anyway — it is input to a pin — but the direction matters.
        safeFetchMock.mockResolvedValue(bodyOf(JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} })));

        await expect(listTools(OPTS)).resolves.toEqual({ tools: [], refusedNames: 0, truncated: false });
    });

    it('refuses an unusable tool NAME and counts it, keeping the order of the rest (#4238)', async () => {
        // Another party's text becomes the qualified name everywhere downstream,
        // including the source of a hash-chained audit row that streams to the
        // tenant's SIEM. The MCP specification's own limit is 128 characters.
        // A name past it is refused, never truncated: two long names sharing a
        // prefix would truncate to one name, and a pin keyed on it would belong
        // to whichever came first.
        const at = (name: unknown) => ({ name, description: 'd', inputSchema: {} });
        const longest = 'n'.repeat(MCP_TOOL_NAME_MAX_LENGTH);
        const advertised = [
            at('first'),
            at('n'.repeat(MCP_TOOL_NAME_MAX_LENGTH + 1)),
            at(longest),
            at(''),
            at(42),
            { description: 'no name at all', inputSchema: {} },
            at('last'),
        ];
        safeFetchMock.mockResolvedValue(
            bodyOf(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: advertised } })),
        );

        const read = await listTools(OPTS);
        expect({ names: read.tools.map((t) => t.name), refusedNames: read.refusedNames }).toEqual({
            names: ['first', longest, 'last'],
            refusedNames: 4,
        });
    });

    it('refuses a tool NAME carrying a control, line-break or invisible character, and counts it', async () => {
        // A line break forges a line in any reader that prints the name as
        // text; a bidi override or a zero-width character makes one name read
        // as another on screen; a lone surrogate is stored as U+FFFD, so two
        // names would become one. Other printable characters are accepted
        // (owner decision, 2026-10-25), because a real server may use them.
        const refused = {
            'line feed': 'a\nb',
            'carriage return': 'a\rb',
            tab: 'a\tb',
            NUL: 'a\u0000b',
            DEL: 'a\u007fb',
            'C1 next line': 'a\u0085b',
            'line separator': 'a b',
            'paragraph separator': 'a b',
            'right-to-left override': 'a‮b',
            'left-to-right isolate': 'a⁦b',
            'left-to-right mark': 'a‎b',
            'zero-width space': 'a​b',
            'zero-width joiner': 'a‍b',
            'byte order mark': '﻿ab',
            'soft hyphen': 'a­b',
            'variation selector': 'a️b',
            'Hangul filler': 'aㅤb',
            'tag character': 'a\u{E0041}b',
            'lone high surrogate': 'a\ud800b',
            'lone low surrogate': 'a\udc00b',
        };
        const accepted = ['ns/tool', 'ns:tool', 'two words', 'café', 'café', '工具', '\u{1F527}tool', 'v1.2-x_y'];
        const at = (name: string) => ({ name, description: 'd', inputSchema: {} });
        safeFetchMock.mockResolvedValue(
            bodyOf(JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                result: { tools: [...Object.values(refused).map(at), ...accepted.map(at)] },
            })),
        );

        const read = await listTools(OPTS);
        expect({ names: read.tools.map((t) => t.name), refusedNames: read.refusedNames }).toEqual({
            names: accepted,
            refusedNames: Object.keys(refused).length,
        });
    });

    it('turns a non-2xx into a client error rather than parsing the body', async () => {
        safeFetchMock.mockResolvedValue(bodyOf('{}', false, 503));

        await expect(listTools(OPTS)).rejects.toThrow(/HTTP 503/);
    });
});

/**
 * SSE REPLIES — the half of streamable HTTP this client advertised and could
 * not read.
 *
 * A server chooses whether to answer a POST with `application/json` or
 * `text/event-stream`; this client sends an `Accept` naming both, so refusing
 * one was a promise it did not keep. Microsoft's Entra MCP server answers every
 * call in SSE, and the whole transport failed against it with "non-JSON body"
 * until #2906's proving run drove a real handshake.
 *
 * The rule worth pinning is not "parse SSE" but "find OUR reply in it". An
 * event stream legitimately carries notifications and log messages beside the
 * answer, so taking the first `data:` line works against a quiet server and
 * fails against a chatty one.
 */
const sse = (...frames: string[]) => frames.map((f) => `event: message\ndata: ${f}\n`).join('\n');

/** The id this client actually sent — echoed back, as a real server does. */
const idOf = (call: unknown[]): string =>
    JSON.parse((call[1] as { body: string }).body).id as string;

/** Answer whatever arrives, in SSE, with `frames(id)` built from the real id. */
const sseReplying = (frames: (id: string) => string[]) =>
    safeFetchMock.mockImplementation((...call: unknown[]) =>
        Promise.resolve(bodyOf(sse(...frames(idOf(call))), true, 200, 'text/event-stream')),
    );

describe('a reply delivered as an event stream', () => {
    it('is parsed when the server answers in SSE', async () => {
        sseReplying((id) => [
            JSON.stringify({ jsonrpc: '2.0', id, result: { protocolVersion: '2025-06-18' } }),
        ]);
        await expect(negotiateProtocol({ url: 'https://mcp.example.com' })).resolves.toEqual({
            protocolVersion: '2025-06-18',
        });
    });

    /**
     * The discriminator. All three frames are well-formed JSON-RPC; only one is
     * the answer to this call. A reader that took the first would return the
     * notification's payload and silently succeed.
     */
    it('takes OUR reply, not the first message in the stream', async () => {
        sseReplying((id) => [
            JSON.stringify({ jsonrpc: '2.0', method: 'notifications/message', params: { level: 'info' } }),
            JSON.stringify({ jsonrpc: '2.0', id: `${id}-someone-else`, result: { protocolVersion: 'wrong-call' } }),
            JSON.stringify({ jsonrpc: '2.0', id, result: { protocolVersion: '2025-06-18' } }),
        ]);
        await expect(negotiateProtocol({ url: 'https://mcp.example.com' })).resolves.toEqual({
            protocolVersion: '2025-06-18',
        });
    });

    it('skips a malformed event rather than losing the good one beside it', async () => {
        sseReplying((id) => [
            '{not json at all',
            JSON.stringify({ jsonrpc: '2.0', id, result: { protocolVersion: '2025-06-18' } }),
        ]);
        await expect(negotiateProtocol({ url: 'https://mcp.example.com' })).resolves.toEqual({
            protocolVersion: '2025-06-18',
        });
    });

    it('surfaces a JSON-RPC error carried over SSE', async () => {
        sseReplying((id) => [
            JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: 'no such method' } }),
        ]);
        await expect(negotiateProtocol({ url: 'https://mcp.example.com' })).rejects.toThrow(/no such method/);
    });

    it('says the stream carried no reply, rather than "non-JSON body"', async () => {
        sseReplying(() => [
            JSON.stringify({ jsonrpc: '2.0', method: 'notifications/message', params: {} }),
        ]);
        // The two failures call for different remedies — a protocol mismatch
        // versus a server that answered something else — so they read
        // differently.
        await expect(negotiateProtocol({ url: 'https://mcp.example.com' })).rejects.toThrow(
            /no reply to server\/discover in its event stream/,
        );
    });

    it('still parses a plain JSON answer', async () => {
        safeFetchMock.mockImplementation((...call: unknown[]) =>
            Promise.resolve(
                bodyOf(
                    JSON.stringify({ jsonrpc: '2.0', id: idOf(call), result: { protocolVersion: '2025-06-18' } }),
                ),
            ),
        );
        await expect(negotiateProtocol({ url: 'https://mcp.example.com' })).resolves.toEqual({
            protocolVersion: '2025-06-18',
        });
    });
});

/**
 * WHAT THE SERVER SAID ABOUT THE CREDENTIAL.
 *
 * "MCP server answered HTTP 401" names nothing an operator can act on. A real
 * 401 from Microsoft's Entra MCP server cost three wrong theories — scope
 * breadth, confidential-vs-public client, token lifetime — before the cause
 * turned out to be a credential resolved from the wrong field. The server's own
 * `WWW-Authenticate` challenge is where a resource server says WHICH credential
 * problem it had, and the client was discarding it.
 */
describe('describeAuthChallenge — the safe part of a challenge', () => {
    it.each([null, undefined, ''])('returns null for %p', (h) => {
        expect(describeAuthChallenge(h)).toBeNull();
    });

    it('names the scheme', () => {
        expect(describeAuthChallenge('Bearer')).toBe('Bearer');
    });

    it('carries the error TOKEN, which is a closed vocabulary', () => {
        expect(describeAuthChallenge('Bearer realm="mcp", error="invalid_token"'))
            .toBe('Bearer error=invalid_token');
    });

    it('carries the required scope, the most actionable thing a server can say', () => {
        expect(
            describeAuthChallenge('Bearer error="insufficient_scope", scope="MCP.User.Read.All"'),
        ).toBe('Bearer error=insufficient_scope scope=MCP.User.Read.All');
    });

    it('NEVER carries error_description, which can echo our own request back', () => {
        // The same rule `postToTokenEndpoint` applies to the identical field on
        // a token response. A description is free text chosen by the far end.
        const out = describeAuthChallenge(
            'Bearer error="invalid_token", error_description="token for user alice@example.com expired"',
        );
        expect(out).toBe('Bearer error=invalid_token');
        expect(out).not.toMatch(/alice@example\.com/);
        expect(out).not.toMatch(/error_description/);
    });

    it('drops realm as noise', () => {
        expect(describeAuthChallenge('Bearer realm="https://mcp.example.com"')).toBe('Bearer');
    });

    it('bounds a hostile value rather than pasting it into every log line', () => {
        const huge = 'x'.repeat(5000);
        const out = describeAuthChallenge(`Bearer error="${huge}"`);
        expect(out).not.toBeNull();
        expect((out as string).length).toBeLessThan(260);
    });
});

describe('an HTTP failure reports the challenge', () => {
    beforeEach(() => safeFetchMock.mockReset());

    it('includes what the server said about the credential', async () => {
        safeFetchMock.mockResolvedValueOnce(
            bodyOf('', false, 401, 'application/json', {
                'WWW-Authenticate': 'Bearer error="insufficient_scope", scope="MCP.User.Read.All"',
            }),
        );
        await expect(listTools({ url: 'https://mcp.example.com' })).rejects.toThrow(
            /401.*insufficient_scope.*MCP\.User\.Read\.All/,
        );
    });

    it('still reports the status when the server sends no challenge', async () => {
        safeFetchMock.mockResolvedValueOnce(bodyOf('', false, 503));
        await expect(listTools({ url: 'https://mcp.example.com' })).rejects.toThrow(
            /answered HTTP 503/,
        );
    });
});


// ─── tools/list is paginated (#5311) ──────────────────────────────────────

describe('listTools follows nextCursor', () => {
    /**
     * It read ONE page and dropped `nextCursor`. Against a server that
     * paginates its catalogue, every tool on a later page was invisible —
     * never offered for pinning or granting — and nothing said so, because
     * `refusedNames` counts bad names rather than missing pages. A tool nobody
     * can see cannot be granted, so this was a silent hole in the catalogue the
     * operator approves from.
     */
    const page = (tools: string[], nextCursor?: unknown) =>
        bodyOf(JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: {
                tools: tools.map((name) => ({ name, description: 'd', inputSchema: {} })),
                ...(nextCursor === undefined ? {} : { nextCursor }),
            },
        }));

    it('concatenates every page and sends the cursor back as a param', async () => {
        safeFetchMock
            .mockResolvedValueOnce(page(['a'], 'C1'))
            .mockResolvedValueOnce(page(['b'], 'C2'))
            .mockResolvedValueOnce(page(['c']));

        const out = await listTools(OPTS);

        expect(out.tools.map((t) => t.name)).toEqual(['a', 'b', 'c']);
        expect(out.truncated).toBe(false);
        // The cursor travels in the JSON-RPC params, not in a URL — there is no
        // URL here to put it in, which is why this needs no host validation.
        // (The first page went out in the 2026-07-28 shape and was answered by
        // a handshake-era server, so the later pages go out in the old one,
        // with no `_meta` (#6119).)
        const second = JSON.parse(safeFetchMock.mock.calls[1][1].body as string);
        expect(second.params).toEqual({ cursor: 'C1' });
        // The FIRST call sends no cursor, or a server would page from the wrong
        // place on every fresh read.
        const first = JSON.parse(safeFetchMock.mock.calls[0][1].body as string);
        expect(Object.keys(first.params ?? {})).toEqual(['_meta']);
    });

    it('reports truncation when it runs out of PAGES, with a server that keeps advancing', async () => {
        // DISTINCT cursors on purpose. The first version of this test reused one
        // cursor, which trips the repeated-cursor check at page 2 — so it never
        // reached the page bound and the bound's `truncated = true` was
        // untested. A mutation removing that flag passed the whole suite, which
        // is how I found out.
        let n = 0;
        safeFetchMock.mockImplementation(async () => page(['x'], `C${n++}`));

        const out = await listTools(OPTS);

        expect(out.truncated).toBe(true);
        // It really did walk to the bound rather than stopping early.
        expect(safeFetchMock.mock.calls.length).toBe(20);
    });

    it('stops at once on a REPEATED cursor, and still calls the catalogue incomplete', async () => {
        // A server that does not advance. The page bound would catch it
        // eventually; stopping here makes it 2 requests instead of 20 — and the
        // flag matters more than the saving, because otherwise hitting the
        // bound looks like a natural end.
        safeFetchMock
            .mockResolvedValueOnce(page(['a'], 'SAME'))
            .mockResolvedValue(page(['b'], 'SAME'));

        const out = await listTools(OPTS);

        expect(out.truncated).toBe(true);
        expect(safeFetchMock.mock.calls.length).toBe(2);
    });

    it('treats a non-string nextCursor as the END, not as "keep going"', async () => {
        // The spec says a string or absent. Following a number or an object
        // would hand the far end a way to make us loop on a value we cannot
        // even send — and this is a COMPLETE read, so it must not be flagged.
        safeFetchMock.mockResolvedValueOnce(page(['only'], 42));

        const out = await listTools(OPTS);

        expect(out.tools.map((t) => t.name)).toEqual(['only']);
        expect(out.truncated).toBe(false);
        expect(safeFetchMock.mock.calls.length).toBe(1);
    });

    it('treats an EMPTY-STRING cursor as the end too', async () => {
        safeFetchMock.mockResolvedValueOnce(page(['only'], ''));
        const out = await listTools(OPTS);
        expect(out.truncated).toBe(false);
        expect(safeFetchMock.mock.calls.length).toBe(1);
    });
});
