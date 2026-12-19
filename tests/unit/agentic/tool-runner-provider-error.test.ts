/**
 * The Tool Runner's pure readers of what the model provider sent back
 * (`src/lib/agentic/tool-runner/execute.ts`): the provider refusal a run's log
 * line carries, the refused-resume sentence, the text of a reply, and the
 * transcript a deferral parks on. The engine's own tests reach these through
 * a scripted conversation, which never throws the shapes the SDK does.
 */
jest.mock('@/env', () => ({
    env: {
        NODE_ENV: 'test',
        ANTHROPIC_API_KEY: 'sk-ant-provider-error', // pragma: allowlist secret -- a placeholder; nothing is sent
    },
}));

import type { BetaMessage, BetaMessageParam } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import type { BetaToolRunnerParams } from '@anthropic-ai/sdk/lib/tools/BetaToolRunner';
import {
    PROVIDER_ERROR_MESSAGE_MAX_CHARS,
    providerErrorOf,
    resumeTranscriptRefusedMessage,
    textOf,
    transcriptOfTurn,
} from '@/lib/agentic/tool-runner/execute';
import { TRANSCRIPT_FORMAT } from '@/lib/agentic/tool-runner/transcript';

const NOTHING = { status: null, type: null, message: null, requestId: null };

describe('providerErrorOf — what the provider said when it refused', () => {
    it('reads nothing from a value that is not an object', () => {
        expect(providerErrorOf(undefined)).toEqual(NOTHING);
        expect(providerErrorOf(null)).toEqual(NOTHING);
        expect(providerErrorOf('overloaded')).toEqual(NOTHING);
        expect(providerErrorOf(529)).toEqual(NOTHING);
    });

    it("reads the SDK error's own fields first", () => {
        expect(
            providerErrorOf({
                status: 400,
                type: 'invalid_request_error',
                apiMessage: 'messages.1.content.0: thinking block signature is invalid',
                requestID: 'req_011',
                error: { error: { type: 'ignored', message: 'ignored too' } },
            }),
        ).toEqual({
            status: 400,
            type: 'invalid_request_error',
            message: 'messages.1.content.0: thinking block signature is invalid',
            requestId: 'req_011',
        });
    });

    it('falls back to the response body when the error carries no type or message of its own', () => {
        expect(
            providerErrorOf({
                status: 529,
                type: '',
                apiMessage: '',
                error: { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } },
            }),
        ).toEqual({ status: 529, type: 'overloaded_error', message: 'Overloaded', requestId: null });
    });

    it("takes a body's top-level type only when it is not the envelope's 'error'", () => {
        expect(providerErrorOf({ error: { type: 'rate_limit_error' } })).toEqual({
            ...NOTHING,
            type: 'rate_limit_error',
        });
        expect(providerErrorOf({ error: { type: 'error' } })).toEqual(NOTHING);
    });

    it('reads no body when the error has none, and ignores fields of the wrong kind', () => {
        expect(providerErrorOf({ status: '500', type: 7, apiMessage: ['x'], requestID: 12 })).toEqual(NOTHING);
        expect(providerErrorOf(new Error('socket hang up'))).toEqual(NOTHING);
    });

    it(`cuts a message past ${PROVIDER_ERROR_MESSAGE_MAX_CHARS} characters and marks the cut`, () => {
        const long = 'x'.repeat(PROVIDER_ERROR_MESSAGE_MAX_CHARS + 50);
        const read = providerErrorOf({ apiMessage: long });
        expect(read.message).toHaveLength(PROVIDER_ERROR_MESSAGE_MAX_CHARS);
        expect(read.message?.endsWith('…')).toBe(true);

        const exact = 'y'.repeat(PROVIDER_ERROR_MESSAGE_MAX_CHARS);
        expect(providerErrorOf({ apiMessage: exact }).message).toBe(exact);
    });
});

describe('resumeTranscriptRefusedMessage', () => {
    it("names the provider's error type, or says none was given", () => {
        expect(resumeTranscriptRefusedMessage('invalid_request_error')).toMatch(
            /^tool_runner_resume_transcript_refused: .*\(invalid_request_error\)\. Nothing was stripped or retried\.$/,
        );
        expect(resumeTranscriptRefusedMessage(null)).toContain('(no error type given)');
    });
});

describe('textOf — the text a model call produced', () => {
    it('joins the text blocks and leaves every other block out', () => {
        const reply = {
            content: [
                { type: 'thinking', thinking: 'private', signature: 'sig' },
                { type: 'text', text: 'First line.' },
                { type: 'tool_use', id: 'toolu_1', name: 'list_risks', input: {} },
                { type: 'text', text: 'Second line.' },
            ],
        } as unknown as Pick<BetaMessage, 'content'>;
        expect(textOf(reply)).toBe('First line.\nSecond line.');
        expect(textOf({ content: [] } as unknown as Pick<BetaMessage, 'content'>)).toBe('');
    });
});

describe('transcriptOfTurn — the transcript a deferral parks on', () => {
    const request = {
        model: 'claude-sonnet-5-5',
        max_tokens: 1024,
        system: [{ type: 'text', text: 'You review risks.' }],
        tools: [
            {
                name: 'propose_finding',
                description: 'Propose a finding.',
                input_schema: { type: 'object', properties: {} },
                run: () => 'never called here',
            },
        ],
        messages: [{ role: 'user', content: 'Review the open risks.' }],
    } as unknown as BetaToolRunnerParams;
    const reply = {
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: 'claude-sonnet-5-5',
        content: [
            { type: 'thinking', thinking: 'two calls', signature: 'sig-1' },
            { type: 'tool_use', id: 'toolu_a', name: 'list_risks', input: {} },
            { type: 'tool_use', id: 'toolu_b', name: 'propose_finding', input: { title: 'T' } },
        ],
        stop_reason: 'tool_use',
        usage: { input_tokens: 10, output_tokens: 5 },
    } as unknown as BetaMessage;

    it("keeps the request as sent and leaves the deferred call's slot open", () => {
        const toolResults = {
            role: 'user',
            content: [
                { type: 'tool_result', tool_use_id: 'toolu_a', content: '3 risks' },
                { type: 'tool_result', tool_use_id: 'toolu_b', content: 'queued proposal p-1' },
            ],
        } as unknown as BetaMessageParam;

        const transcript = transcriptOfTurn({ request, reply, toolResults }, 'toolu_b');

        expect(transcript.format).toBe(TRANSCRIPT_FORMAT);
        expect(transcript.model).toBe('claude-sonnet-5-5');
        expect(transcript.system).toBe(request.system);
        expect(transcript.toolUseId).toBe('toolu_b');
        // The tool definition goes as the API reads it: its runnable is not part of it.
        expect(transcript.tools).toEqual([
            { name: 'propose_finding', description: 'Propose a finding.', input_schema: { type: 'object', properties: {} } },
        ]);
        expect(transcript.messages).toEqual([
            { role: 'user', content: 'Review the open risks.' },
            { role: 'assistant', content: reply.content },
        ]);
        expect(transcript.pendingResults).toEqual([
            { type: 'tool_result', tool_use_id: 'toolu_a', content: '3 risks' },
            { type: 'tool_result', tool_use_id: 'toolu_b', content: '' },
        ]);
    });

    it('keeps a block that is not a tool result as it was', () => {
        const toolResults = {
            role: 'user',
            content: [
                { type: 'text', text: 'note beside the results' },
                { type: 'tool_result', tool_use_id: 'toolu_b', content: 'queued' },
            ],
        } as unknown as BetaMessageParam;
        expect(transcriptOfTurn({ request, reply, toolResults }, 'toolu_b').pendingResults).toEqual([
            { type: 'text', text: 'note beside the results' },
            { type: 'tool_result', tool_use_id: 'toolu_b', content: '' },
        ]);
    });

    it('carries no pending results when the turn sent its results as plain text', () => {
        const toolResults = { role: 'user', content: 'plain text' } as unknown as BetaMessageParam;
        expect(transcriptOfTurn({ request, reply, toolResults }, 'toolu_b').pendingResults).toEqual([]);
    });
});
