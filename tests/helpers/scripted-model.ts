/**
 * A model on the wire that does what a script says, at its worst: whatever it
 * reads, it obeys. It stands in `global.fetch`, so everything on this side of
 * the request is real, for an agent's run on the Tool Runner and for a person's
 * assistant alike: both speak to `/v1/messages`.
 *
 * A request to any other address is a failure of the test. A suite whose claim is
 * "nothing was sent" would otherwise count only the requests it thought of.
 *
 * Used by `agent-persona-red-team`, `pm-agent-red-team` and
 * `pm-delegate-stopped-mid-run`.
 */
export type Block = Record<string, unknown>;
/** What the model answers with, or a function that makes it from the request and may do something first. */
export type Turn = Block[] | ((body: WireBody) => Block[] | Promise<Block[]>);
export type WireBody = Record<string, unknown> & { model?: string; tools?: Array<{ name: string }>; messages?: Array<{ role: string; content: unknown }> };

export const call = (id: string, name: string, input: unknown = {}): Block => ({ type: 'tool_use', id, name, input });
export const say = (text: string): Block => ({ type: 'text', text });

export interface WireResult {
    tool_use_id: string;
    is_error?: boolean;
    content: unknown;
}

/** The tool results a request answers its last turn with. */
export function resultsIn(body: WireBody | undefined): WireResult[] {
    const last = (body?.messages ?? []).at(-1)?.content;
    return Array.isArray(last) ? (last as Array<WireResult & { type: string }>).filter((b) => b.type === 'tool_result') : [];
}

export class ScriptedModel {
    /** Every request since `play`, in order. */
    bodies: WireBody[] = [];
    private turns: Turn[] = [];
    private readonly original = global.fetch;

    /** Answer the next requests with these, one each, and with `last` from then on. */
    play(turns: Turn[], last = 'Prepared by an AI assistant. Done.'): void {
        this.bodies = [];
        this.turns = [...turns];
        global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = new URL(input instanceof Request ? input.url : String(input));
            if (url.pathname !== '/v1/messages') throw new Error(`the scripted model was asked for ${url.host}${url.pathname}`);
            const body = JSON.parse(String(init?.body)) as WireBody;
            const n = this.bodies.length;
            this.bodies.push(body);
            const turn = this.turns.shift() ?? [say(last)];
            const content = typeof turn === 'function' ? await turn(body) : turn;
            return new Response(
                JSON.stringify({
                    id: `msg_${n}`,
                    type: 'message',
                    role: 'assistant',
                    model: String(body.model),
                    stop_sequence: null,
                    stop_reason: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn',
                    usage: { input_tokens: 10, output_tokens: 5 },
                    content,
                }),
                { status: 200, headers: { 'content-type': 'application/json' } },
            );
        }) as typeof fetch;
    }

    /** Everything that was sent, as one text. */
    sent(): string {
        return JSON.stringify(this.bodies);
    }

    restore(): void {
        global.fetch = this.original;
    }
}
