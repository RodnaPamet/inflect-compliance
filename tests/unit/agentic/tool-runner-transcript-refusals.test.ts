/**
 * The two sealed formats a Tool Runner run continues from refuse rather than
 * guess: a parked deferral transcript and a continuation checkpoint are opened
 * seal first, then envelope, and any shape the engine did not write is
 * UNSEALED or UNREADABLE. These cases pin the refusals the happy-path suites
 * (tool-runner-deferral-transcript, managed-agents-reconnect-plan) do not
 * reach, plus the decision sentence for an UPDATE proposal and a non-Error
 * throw's result block.
 */
import {
    CHECKPOINT_FORMAT,
    TRANSCRIPT_FORMAT,
    decisionResult,
    openCheckpoint,
    openTranscript,
    sealCheckpoint,
    sealResults,
    toolResultBlockOf,
    toolUsesOf,
    transcriptHashOf,
    type ConversationCheckpoint,
} from '@/lib/agentic/tool-runner/transcript';

function sealed(value: unknown): { json: string; hash: string } {
    const json = JSON.stringify(value);
    return { json, hash: transcriptHashOf(json) };
}

const ASKING_REPLY = {
    role: 'assistant' as const,
    content: [
        { type: 'text' as const, text: 'Reading two things.' },
        { type: 'tool_use' as const, id: 'tu_1', name: 'read_risks', input: {} },
        { type: 'tool_use' as const, id: 'tu_2', name: 'read_controls', input: {} },
    ],
};

const CHECKPOINT: ConversationCheckpoint = {
    format: CHECKPOINT_FORMAT,
    model: 'claude-test-model',
    system: 'You are a test.',
    tools: [{ name: 'read_risks', input_schema: { type: 'object' } }],
    messages: [{ role: 'user', content: 'Start.' }, ASKING_REPLY],
};

function storedCheckpoint(
    checkpoint: unknown,
    results: unknown[] | null,
): { transcriptJson: string; transcriptHash: string; resultsJson: string | null; resultsHash: string | null } {
    const t = sealed(checkpoint);
    const r = results === null ? null : sealed(results);
    return { transcriptJson: t.json, transcriptHash: t.hash, resultsJson: r?.json ?? null, resultsHash: r?.hash ?? null };
}

function result(id: string): { type: 'tool_result'; tool_use_id: string; content: string } {
    return { type: 'tool_result', tool_use_id: id, content: `answer for ${id}` };
}

describe('openTranscript', () => {
    it.each([
        ['null', null],
        ['an array', [{ format: TRANSCRIPT_FORMAT }]],
        ['a string', 'inflect-tool-runner-deferral/1'],
        ['a number', 7],
    ])('refuses a correctly sealed body that is %s as UNREADABLE', (_label, value) => {
        const { json, hash } = sealed(value);
        expect(openTranscript(json, hash)).toEqual({ ok: false, reason: 'UNREADABLE' });
    });
});

describe('decisionResult', () => {
    it('says an approved UPDATE was applied to its record, not created', () => {
        expect(
            decisionResult({ kind: 'Risk', operation: 'UPDATE', status: 'ACCEPTED', createdEntityId: 'risk_9' }),
        ).toEqual({ content: 'A person approved this proposal. It was applied to Risk risk_9.', isError: false });
    });

    it('says an edited UPDATE was applied to its record, and names a missing id as such', () => {
        expect(
            decisionResult({ kind: 'Control', operation: 'UPDATE', status: 'EDITED', createdEntityId: null }),
        ).toEqual({
            content: 'A person approved this proposal with changes. It was applied to Control (no record id was returned).',
            isError: false,
        });
    });
});

describe('toolUsesOf', () => {
    it('reads nothing from no message', () => {
        expect(toolUsesOf(undefined)).toEqual([]);
    });

    it('reads nothing from a user message, even one shaped like a call', () => {
        expect(
            toolUsesOf({
                role: 'user',
                content: [{ type: 'tool_use', id: 'tu_x', name: 'read_risks', input: {} }],
            } as never),
        ).toEqual([]);
    });

    it('reads nothing from an assistant reply whose content is plain text', () => {
        expect(toolUsesOf({ role: 'assistant', content: 'No tools needed.' })).toEqual([]);
    });

    it('skips a call block with no usable id or name, and keeps the rest in order', () => {
        expect(
            toolUsesOf({
                role: 'assistant',
                content: [
                    { type: 'tool_use', id: 42, name: 'read_risks', input: {} },
                    { type: 'tool_use', id: 'tu_ok', name: 'read_controls', input: {} },
                    null,
                ],
            } as never),
        ).toEqual([{ id: 'tu_ok', name: 'read_controls' }]);
    });
});

describe('openCheckpoint', () => {
    it('opens a checkpoint with no kept results as an empty result list', () => {
        const opened = openCheckpoint(storedCheckpoint(CHECKPOINT, null));
        expect(opened).toEqual({ ok: true, checkpoint: CHECKPOINT, results: [] });
    });

    it('opens a checkpoint whose kept results answer its calls once each, in the order kept', () => {
        const opened = openCheckpoint(storedCheckpoint(CHECKPOINT, [result('tu_2'), result('tu_1')]));
        expect(opened).toEqual({ ok: true, checkpoint: CHECKPOINT, results: [result('tu_2'), result('tu_1')] });
    });

    it('refuses a checkpoint whose transcript no longer matches its seal', () => {
        const stored = storedCheckpoint(CHECKPOINT, null);
        expect(openCheckpoint({ ...stored, transcriptJson: stored.transcriptJson.replace('Start.', 'Begin.') })).toEqual({
            ok: false,
            reason: 'UNSEALED',
        });
    });

    it('refuses kept results that carry no seal at all', () => {
        const stored = storedCheckpoint(CHECKPOINT, [result('tu_1')]);
        expect(openCheckpoint({ ...stored, resultsHash: null })).toEqual({ ok: false, reason: 'UNSEALED' });
    });

    it('refuses kept results that no longer match their seal', () => {
        const stored = storedCheckpoint(CHECKPOINT, [result('tu_1')]);
        const other = sealResults([result('tu_2')]);
        expect(openCheckpoint({ ...stored, resultsHash: other.hash })).toEqual({ ok: false, reason: 'UNSEALED' });
    });

    it('refuses correctly sealed bytes that are not JSON as UNREADABLE', () => {
        const broken = '{"format":';
        expect(
            openCheckpoint({ transcriptJson: broken, transcriptHash: transcriptHashOf(broken), resultsJson: null, resultsHash: null }),
        ).toEqual({ ok: false, reason: 'UNREADABLE' });
    });

    it.each([
        ['null', null],
        ['an array', [CHECKPOINT]],
        ['a string', 'checkpoint'],
    ])('refuses a sealed checkpoint that is %s', (_label, value) => {
        expect(openCheckpoint(storedCheckpoint(value, null))).toEqual({ ok: false, reason: 'UNREADABLE' });
    });

    it('refuses sealed results that are not a list', () => {
        const stored = storedCheckpoint(CHECKPOINT, null);
        const results = sealed({ tu_1: 'answer' });
        expect(openCheckpoint({ ...stored, resultsJson: results.json, resultsHash: results.hash })).toEqual({
            ok: false,
            reason: 'UNREADABLE',
        });
    });

    it.each([
        ['another format', { ...CHECKPOINT, format: 'inflect-tool-runner-deferral/1' }],
        ['a model that is not text', { ...CHECKPOINT, model: 7 }],
        ['an empty model', { ...CHECKPOINT, model: '' }],
        ['tools that are not a list', { ...CHECKPOINT, tools: {} }],
        ['messages that are not a list', { ...CHECKPOINT, messages: 'Start.' }],
        ['only the reply, with no request before it', { ...CHECKPOINT, messages: [ASKING_REPLY] }],
    ])('refuses a checkpoint with %s', (_label, value) => {
        expect(openCheckpoint(storedCheckpoint(value, null))).toEqual({ ok: false, reason: 'UNREADABLE' });
    });

    it('refuses a checkpoint whose last message asked for no tool', () => {
        const value = {
            ...CHECKPOINT,
            messages: [ASKING_REPLY, { role: 'user', content: [result('tu_1'), result('tu_2')] }],
        };
        expect(openCheckpoint(storedCheckpoint(value, null))).toEqual({ ok: false, reason: 'UNREADABLE' });
    });

    it.each([
        ['null', null],
        ['a text block', { type: 'text', text: 'answer' }],
        ['a result naming no call', { type: 'tool_result', content: 'answer' }],
        ['a result with a numeric call id', { type: 'tool_result', tool_use_id: 1, content: 'answer' }],
    ])('refuses a kept result that is %s', (_label, block) => {
        expect(openCheckpoint(storedCheckpoint(CHECKPOINT, [result('tu_1'), block]))).toEqual({
            ok: false,
            reason: 'UNREADABLE',
        });
    });

    it('refuses a kept result for a call the reply never made', () => {
        expect(openCheckpoint(storedCheckpoint(CHECKPOINT, [result('tu_9')]))).toEqual({ ok: false, reason: 'UNREADABLE' });
    });

    it('refuses a call answered twice', () => {
        expect(openCheckpoint(storedCheckpoint(CHECKPOINT, [result('tu_1'), result('tu_1')]))).toEqual({
            ok: false,
            reason: 'UNREADABLE',
        });
    });

    it('opens what sealCheckpoint and sealResults wrote', () => {
        const t = sealCheckpoint(CHECKPOINT);
        const r = sealResults([result('tu_1')]);
        expect(
            openCheckpoint({ transcriptJson: t.json, transcriptHash: t.hash, resultsJson: r.json, resultsHash: r.hash }),
        ).toEqual({ ok: true, checkpoint: CHECKPOINT, results: [result('tu_1')] });
    });
});

describe('toolResultBlockOf', () => {
    it('writes a thrown string as the error text the SDK would send', () => {
        expect(toolResultBlockOf('tu_1', { threw: 'connection reset' })).toEqual({
            type: 'tool_result',
            tool_use_id: 'tu_1',
            content: 'Error: connection reset',
            is_error: true,
        });
    });

    it('writes a thrown non-Error object through String()', () => {
        expect(toolResultBlockOf('tu_2', { threw: { code: 503 } })).toEqual({
            type: 'tool_result',
            tool_use_id: 'tu_2',
            content: 'Error: [object Object]',
            is_error: true,
        });
    });
});
