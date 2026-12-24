/**
 * One finished agent run as OTLP/HTTP JSON for Microsoft Agent 365
 * observability (Step 3b of docs/microsoft-agent-365-integration-design.md).
 *
 * Pure: the usecase reads the stored rows, scans every piece of content and
 * hands this module FACTS; this module only shapes them. Three owner decisions
 * of 2026-12-13 are held here:
 *
 *   - **Send what's kept.** Spans are built from stored rows alone. A prompt
 *     or a tool result Inflect does not retain is sent as an explicit
 *     placeholder naming its digest, never reconstructed and never omitted
 *     silently (`WithheldContent`).
 *   - **user.id** is the starter's Entra object id when the directory sync
 *     matches them, otherwise the agent identity's sponsor, with
 *     `microsoft.a365.caller.type` saying the caller was not a person.
 *   - **No content without its scan.** A text the egress scan held back is a
 *     placeholder too (`SECRET_SCAN`), decided by the caller.
 *
 * The span tree is one `invoke_agent` root, one `chat` span per model call and
 * one `execute_tool` span per tool call, the attribute names the service
 * documents as mandatory. Requests are split to stay under Microsoft's 1 MB per
 * request (900 KB, as the SDK does) and every text is capped so a span stays far
 * below 250 KB.
 *
 * @module lib/agentic/agent365-otlp
 */

/** A text Inflect sends, or a placeholder saying why it does not. */
export type ExportContent =
    | { kind: 'TEXT'; text: string }
    | { kind: 'WITHHELD'; reason: 'NOT_RETAINED' | 'SECRET_SCAN' | 'NOT_RECORDED' | 'PERSONAL_DATA'; digest: string | null };

export interface RunExportFacts {
    /** 32 lowercase hex. */
    traceId: string;
    entraTenantId: string;
    agent: { inflectAgentId: string; name: string; agentAppId: string; blueprintAppId: string };
    user: { id: string; isPerson: boolean };
    /** The host the agent runs on (Inflect's own), for `server.address`. */
    serverAddress: string;
    run: {
        id: string;
        workflowKey: string;
        status: string;
        startMs: number;
        endMs: number;
        input: ExportContent;
        output: ExportContent;
        /** True when a stored list was longer than what was read. */
        truncated: boolean;
    };
    chats: readonly {
        spanId: string;
        startMs: number;
        endMs: number;
        model: string | null;
        provider: string;
        tokensIn: number | null;
        tokensOut: number | null;
        input: ExportContent;
        output: ExportContent;
    }[];
    tools: readonly {
        spanId: string;
        startMs: number;
        endMs: number;
        name: string;
        callId: string;
        failed: boolean;
        arguments: ExportContent;
        result: ExportContent;
    }[];
}

export interface OtlpRequest {
    body: string;
    spanCount: number;
}

/** Per text. A span carries at most four, so a span stays well under 250 KB. */
export const MAX_CONTENT_CHARS = 32_000;
/** Per request, the SDK's own margin under the service's 1 MB. */
export const MAX_REQUEST_BYTES = 900_000;

const TRUNCATED_MARK = '…[truncated by Inflect]';
const KIND_INTERNAL = 1;
const STATUS_OK = 1;
const STATUS_ERROR = 2;

/** What a placeholder says, in the text a reader in Defender sees. */
export function placeholderText(content: Extract<ExportContent, { kind: 'WITHHELD' }>): string {
    const why =
        content.reason === 'NOT_RETAINED'
            ? 'not retained by Inflect'
            : content.reason === 'SECRET_SCAN'
              ? 'withheld by Inflect: it looked like a secret'
              : content.reason === 'PERSONAL_DATA'
                ? 'withheld by Inflect: it may repeat records that are a person’s own'
                : 'not recorded by Inflect';
    return content.digest ? `[${why}; sha256:${content.digest}]` : `[${why}]`;
}

export function contentText(content: ExportContent): string {
    if (content.kind === 'WITHHELD') return placeholderText(content);
    return content.text.length > MAX_CONTENT_CHARS
        ? content.text.slice(0, MAX_CONTENT_CHARS - TRUNCATED_MARK.length) + TRUNCATED_MARK
        : content.text;
}

function messages(role: 'user' | 'assistant' | 'tool', content: ExportContent): string {
    return JSON.stringify([{ role, parts: [{ type: 'text', content: contentText(content) }] }]);
}

type Attr = { key: string; value: { stringValue: string } | { intValue: string } | { boolValue: boolean } };
const s = (key: string, v: string): Attr => ({ key, value: { stringValue: v } });
const i = (key: string, v: number): Attr => ({ key, value: { intValue: String(Math.trunc(v)) } });
const b = (key: string, v: boolean): Attr => ({ key, value: { boolValue: v } });
const nanos = (ms: number): string => `${BigInt(Math.max(0, Math.trunc(ms))) * BigInt(1_000_000)}`;

/** Deterministic 16-hex span id for the root, from the trace id. */
export function rootSpanIdOf(traceId: string): string {
    return traceId.slice(0, 16);
}

/** The OTLP requests for one run, in order: the root is in the first. */
export function buildRunExport(f: RunExportFacts): OtlpRequest[] {
    const rootSpanId = rootSpanIdOf(f.traceId);
    const common: Attr[] = [
        s('microsoft.tenant.id', f.entraTenantId),
        s('gen_ai.agent.id', f.agent.agentAppId),
        s('gen_ai.agent.name', f.agent.name),
        s('microsoft.a365.agent.blueprint.id', f.agent.blueprintAppId),
        s('microsoft.a365.agent.platform.id', f.agent.inflectAgentId),
        s('user.id', f.user.id),
        s('microsoft.a365.caller.type', f.user.isPerson ? 'person' : 'agent_sponsor'),
        s('gen_ai.conversation.id', f.run.id),
        s('microsoft.session.id', f.run.id),
        s('microsoft.channel.name', 'inflect'),
    ];
    const endpoint = (address: string): Attr[] => [s('server.address', address), i('server.port', 443), s('client.address', '0.0.0.0')];

    const spans: object[] = [];
    spans.push({
        traceId: f.traceId,
        spanId: rootSpanId,
        name: `invoke_agent ${f.agent.name}`,
        kind: KIND_INTERNAL,
        startTimeUnixNano: nanos(f.run.startMs),
        endTimeUnixNano: nanos(Math.max(f.run.endMs, f.run.startMs)),
        attributes: [
            s('gen_ai.operation.name', 'invoke_agent'),
            ...common,
            ...endpoint(f.serverAddress),
            s('gen_ai.input.messages', messages('user', f.run.input)),
            s('gen_ai.output.messages', messages('assistant', f.run.output)),
            s('inflect.workflow.key', f.run.workflowKey),
            s('inflect.run.status', f.run.status),
            b('inflect.export.truncated', f.run.truncated),
        ],
        status: { code: f.run.status === 'COMPLETED' ? STATUS_OK : STATUS_ERROR },
    });
    for (const c of f.chats) {
        spans.push({
            traceId: f.traceId,
            spanId: c.spanId,
            parentSpanId: rootSpanId,
            name: `chat ${c.model ?? c.provider}`,
            kind: KIND_INTERNAL,
            startTimeUnixNano: nanos(c.startMs),
            endTimeUnixNano: nanos(Math.max(c.endMs, c.startMs)),
            attributes: [
                s('gen_ai.operation.name', 'chat'),
                ...common,
                ...endpoint(providerHost(c.provider)),
                s('gen_ai.request.model', c.model ?? 'unknown'),
                s('gen_ai.provider.name', c.provider),
                ...(c.tokensIn !== null ? [i('gen_ai.usage.input_tokens', c.tokensIn)] : []),
                ...(c.tokensOut !== null ? [i('gen_ai.usage.output_tokens', c.tokensOut)] : []),
                s('gen_ai.input.messages', messages('user', c.input)),
                s('gen_ai.output.messages', messages('assistant', c.output)),
            ],
            status: { code: STATUS_OK },
        });
    }
    for (const t of f.tools) {
        spans.push({
            traceId: f.traceId,
            spanId: t.spanId,
            parentSpanId: rootSpanId,
            name: `execute_tool ${t.name}`,
            kind: KIND_INTERNAL,
            startTimeUnixNano: nanos(t.startMs),
            endTimeUnixNano: nanos(Math.max(t.endMs, t.startMs)),
            attributes: [
                s('gen_ai.operation.name', 'execute_tool'),
                ...common,
                ...endpoint(f.serverAddress),
                s('gen_ai.tool.name', t.name),
                s('gen_ai.tool.type', 'function'),
                s('gen_ai.tool.call.id', t.callId),
                s('gen_ai.tool.call.arguments', contentText(t.arguments)),
                s('gen_ai.tool.call.result', contentText(t.result)),
            ],
            status: { code: t.failed ? STATUS_ERROR : STATUS_OK },
        });
    }

    const envelope = (batch: object[]): string =>
        JSON.stringify({
            resourceSpans: [
                {
                    resource: { attributes: [s('service.name', 'inflect'), s('service.namespace', 'inflect.agents')] },
                    scopeSpans: [{ scope: { name: 'inflect.agent365', version: '1' }, spans: batch }],
                },
            ],
        });
    const overhead = Buffer.byteLength(envelope([]), 'utf8');
    const requests: OtlpRequest[] = [];
    let batch: object[] = [];
    let size = overhead;
    for (const span of spans) {
        const bytes = Buffer.byteLength(JSON.stringify(span), 'utf8') + 1;
        if (batch.length > 0 && size + bytes > MAX_REQUEST_BYTES) {
            requests.push({ body: envelope(batch), spanCount: batch.length });
            batch = [];
            size = overhead;
        }
        batch.push(span);
        size += bytes;
    }
    if (batch.length > 0) requests.push({ body: envelope(batch), spanCount: batch.length });
    return requests;
}

/** The host a model call went to, by the provider the decision row names. */
function providerHost(provider: string): string {
    const p = provider.toLowerCase();
    if (p.startsWith('anthropic')) return 'api.anthropic.com';
    if (p.startsWith('openai')) return 'api.openai.com';
    return p.replace(/[^a-z0-9.-]/g, '-').slice(0, 100) || 'unknown';
}
