/**
 * A Managed Agents reconnect reads two untrusted records: the sealed session
 * checkpoint and the session's event history. A checkpoint with no results
 * kept opens with nothing kept; a sealed result of the wrong shape refuses as
 * UNREADABLE; history events with ids or names of the wrong type are ignored
 * rather than guessed at.
 */
import type { KeptCallResult } from '@/lib/agentic/managed-agents/reconnect';
import {
    openSessionCheckpoint,
    planReconnect,
    sealKeptResults,
    sealSessionCheckpoint,
} from '@/lib/agentic/managed-agents/reconnect';

const pointer = sealSessionCheckpoint({ sessionId: 'sesn_a', spanEventId: 'sevt_1' });

describe('openSessionCheckpoint', () => {
    it('opens a checkpoint that kept no results yet, with only the call in flight', () => {
        const opened = openSessionCheckpoint(
            {
                transcriptJson: pointer.json,
                transcriptHash: pointer.hash,
                resultsJson: null,
                resultsHash: null,
                inFlightToolUseId: 'toolu_7',
            },
            'sesn_a',
        );
        expect(opened).toEqual({ ok: true, checkpoint: { kept: new Map(), inFlightCallId: 'toolu_7' } });
    });

    it('refuses a sealed result whose error flag is not a boolean', () => {
        const results = sealKeptResults([{ id: 'c1', text: 'done', isError: 'no' }] as unknown as KeptCallResult[]);
        const opened = openSessionCheckpoint(
            {
                transcriptJson: pointer.json,
                transcriptHash: pointer.hash,
                resultsJson: results.json,
                resultsHash: results.hash,
                inFlightToolUseId: null,
            },
            'sesn_a',
        );
        expect(opened).toEqual({ ok: false, reason: 'UNREADABLE' });
    });
});

describe('planReconnect over events with fields of the wrong type', () => {
    it('ignores ids that are not text, names a nameless call with the empty string, and keeps no non-text answer', () => {
        const plan = planReconnect(
            [
                { id: 7, type: 'span.model_request_end' },
                { id: 'sevt_call', type: 'agent.custom_tool_use', name: 'list_risks' },
                { id: null, type: 'agent.custom_tool_use', name: 'list_assets' },
                { id: 'sevt_unnamed', type: 'agent.custom_tool_use', name: 42 },
                { id: 'sevt_res', type: 'user.custom_tool_result', custom_tool_use_id: 99 },
                { id: 12, type: 'agent.message' },
            ],
            new Set(['7']),
        );
        expect(plan).toEqual({
            stoppedEarlier: false,
            openingSent: false,
            accountedThrough: -1,
            lastEventId: null,
            answered: new Set(),
            openCalls: [
                { id: 'sevt_call', name: 'list_risks' },
                { id: 'sevt_unnamed', name: '' },
            ],
        });
    });
});
