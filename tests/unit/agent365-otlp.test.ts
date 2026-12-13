/**
 * One finished run as OTLP JSON for Microsoft Agent 365 (#6338, Step 3b).
 *
 * Held here: the mandatory attribute set on every span; one root, one `chat`
 * per model call and one `execute_tool` per tool call, children of the root;
 * a withheld text goes as a placeholder naming why and its digest, never as an
 * empty string; `microsoft.a365.caller.type` says whether `user.id` is a
 * person; texts are capped; and a large run is split into requests that each
 * stay under the 900 KB budget with the root in the first.
 */
import {
    buildRunExport,
    MAX_CONTENT_CHARS,
    MAX_REQUEST_BYTES,
    rootSpanIdOf,
    type RunExportFacts,
} from '@/lib/agentic/agent365-otlp';

const TRACE = 'a'.repeat(32);

function facts(over: Partial<RunExportFacts> = {}): RunExportFacts {
    return {
        traceId: TRACE,
        entraTenantId: '11111111-2222-4333-8444-555555555555',
        agent: {
            inflectAgentId: 'agent_1',
            name: 'Posture reviewer',
            agentAppId: '22222222-2222-4333-8444-555555555555',
            blueprintAppId: '33333333-2222-4333-8444-555555555555',
        },
        user: { id: '44444444-2222-4333-8444-555555555555', isPerson: true },
        serverAddress: 'app.example.test',
        run: {
            id: 'run_1',
            workflowKey: 'posture-review',
            status: 'COMPLETED',
            startMs: 1_000,
            endMs: 9_000,
            input: { kind: 'TEXT', text: '{"scope":"all"}' },
            output: { kind: 'TEXT', text: 'Two findings.' },
            truncated: false,
        },
        chats: [
            {
                spanId: 'b'.repeat(16),
                startMs: 2_000,
                endMs: 3_000,
                model: 'claude-opus-5-5',
                provider: 'anthropic',
                tokensIn: 10,
                tokensOut: 20,
                input: { kind: 'WITHHELD', reason: 'NOT_RETAINED', digest: 'd'.repeat(64) },
                output: { kind: 'TEXT', text: 'Reading controls.' },
            },
        ],
        tools: [
            {
                spanId: 'c'.repeat(16),
                startMs: 4_000,
                endMs: 4_000,
                name: 'list_controls',
                callId: 'step_1',
                failed: false,
                arguments: { kind: 'TEXT', text: '{"limit":5}' },
                result: { kind: 'WITHHELD', reason: 'NOT_RETAINED', digest: null },
            },
        ],
        ...over,
    };
}

type Span = { name: string; spanId: string; parentSpanId?: string; attributes: { key: string; value: Record<string, unknown> }[]; status: { code: number } };
const spansOf = (body: string): Span[] => JSON.parse(body).resourceSpans[0].scopeSpans[0].spans;
const attr = (span: Span, key: string): unknown => {
    const a = span.attributes.find((x) => x.key === key);
    return a ? Object.values(a.value)[0] : undefined;
};

describe('buildRunExport', () => {
    it('builds one root, one chat and one execute_tool, children of the root', () => {
        const [request] = buildRunExport(facts());
        const spans = spansOf(request.body);
        expect(request.spanCount).toBe(3);
        expect(spans.map((s) => attr(s, 'gen_ai.operation.name'))).toEqual(['invoke_agent', 'chat', 'execute_tool']);
        expect(spans[0].spanId).toBe(rootSpanIdOf(TRACE));
        expect(spans.slice(1).every((s) => s.parentSpanId === spans[0].spanId)).toBe(true);
    });

    it('carries every mandatory attribute on every span', () => {
        const spans = spansOf(buildRunExport(facts())[0].body);
        for (const span of spans) {
            for (const key of [
                'microsoft.tenant.id',
                'gen_ai.agent.id',
                'gen_ai.agent.name',
                'microsoft.a365.agent.blueprint.id',
                'user.id',
                'gen_ai.conversation.id',
                'microsoft.channel.name',
                'server.address',
                'server.port',
            ]) {
                expect([span.name, key, attr(span, key)]).not.toContain(undefined);
            }
        }
        expect(attr(spans[1], 'gen_ai.request.model')).toBe('claude-opus-5-5');
        expect(attr(spans[1], 'server.address')).toBe('api.anthropic.com');
        expect(attr(spans[2], 'gen_ai.tool.name')).toBe('list_controls');
        expect(attr(spans[0], 'gen_ai.agent.id')).toBe('22222222-2222-4333-8444-555555555555');
    });

    it('sends a placeholder naming why and the digest, never an empty text', () => {
        const spans = spansOf(buildRunExport(facts())[0].body);
        const chatInput = JSON.parse(attr(spans[1], 'gen_ai.input.messages') as string);
        expect(chatInput[0].parts[0].content).toBe(`[not retained by Inflect; sha256:${'d'.repeat(64)}]`);
        expect(attr(spans[2], 'gen_ai.tool.call.result')).toBe('[not retained by Inflect]');
        expect(attr(spans[2], 'gen_ai.tool.call.arguments')).toBe('{"limit":5}');
        const withheld = buildRunExport(
            facts({ run: { ...facts().run, output: { kind: 'WITHHELD', reason: 'SECRET_SCAN', digest: 'e'.repeat(64) } } }),
        );
        const out = JSON.parse(attr(spansOf(withheld[0].body)[0], 'gen_ai.output.messages') as string);
        expect(out[0].parts[0].content).toMatch(/withheld by Inflect: it looked like a secret; sha256:e{64}/);
    });

    it('says when user.id is the sponsor rather than a person', () => {
        const person = spansOf(buildRunExport(facts())[0].body)[0];
        expect(attr(person, 'microsoft.a365.caller.type')).toBe('person');
        const sponsor = spansOf(buildRunExport(facts({ user: { id: 'x', isPerson: false } }))[0].body)[0];
        expect(attr(sponsor, 'microsoft.a365.caller.type')).toBe('agent_sponsor');
    });

    it('marks a run that did not complete as an error, and a failed tool too', () => {
        const spans = spansOf(
            buildRunExport(facts({ run: { ...facts().run, status: 'FAILED' }, tools: [{ ...facts().tools[0], failed: true }] }))[0].body,
        );
        expect(spans[0].status.code).toBe(2);
        expect(spans[2].status.code).toBe(2);
        expect(spans[1].status.code).toBe(1);
    });

    it('caps each text', () => {
        const long = 'x'.repeat(MAX_CONTENT_CHARS * 2);
        const spans = spansOf(buildRunExport(facts({ run: { ...facts().run, output: { kind: 'TEXT', text: long } } }))[0].body);
        const out = JSON.parse(attr(spans[0], 'gen_ai.output.messages') as string)[0].parts[0].content as string;
        expect(out.length).toBe(MAX_CONTENT_CHARS);
        expect(out.endsWith('…[truncated by Inflect]')).toBe(true);
    });

    it('splits a large run into requests under the budget, root first, losing no span', () => {
        const big = 'y'.repeat(MAX_CONTENT_CHARS);
        const chats = Array.from({ length: 60 }, (_, n) => ({
            ...facts().chats[0],
            spanId: n.toString(16).padStart(16, '0'),
            output: { kind: 'TEXT' as const, text: big },
        }));
        const requests = buildRunExport(facts({ chats }));
        expect(requests.length).toBeGreaterThan(1);
        for (const r of requests) expect(Buffer.byteLength(r.body, 'utf8')).toBeLessThanOrEqual(MAX_REQUEST_BYTES);
        expect(requests.reduce((n, r) => n + r.spanCount, 0)).toBe(62);
        expect(attr(spansOf(requests[0].body)[0], 'gen_ai.operation.name')).toBe('invoke_agent');
    });
});
