/**
 * The sentences the Managed Agents engine settles a run with
 * (`src/lib/agentic/managed-agents/execute.ts`). Each one is the only thing an
 * operator reads on the run page about why a run stopped, so each must name
 * its own reason by code, say whether anything reached the session, and give
 * the remedy that works. The engine's own tests reach a few of them through a
 * scripted session; the rest arrive only from a real workspace.
 */
jest.mock('@/env', () => ({
    env: {
        NODE_ENV: 'test',
        ANTHROPIC_API_KEY: 'sk-ant-refusal-messages', // pragma: allowlist secret -- a placeholder; nothing is sent
    },
}));

import {
    AGENT_DRIFTED_PREFIX,
    ENVIRONMENT_DRIFTED_PREFIX,
    SESSION_NOT_CREATED_PREFIX,
    WORKSPACE_MISMATCH_PREFIX,
    agentDriftedMessage,
    environmentDriftedMessage,
    reconnectRefusalMessage,
    sessionNotCreatedMessage,
    workspaceMismatchMessage,
} from '@/lib/agentic/managed-agents/execute';
import { PAUSED_SESSION_HOLD_HOURS, PAUSED_SESSION_RESUME_WINDOW_MS } from '@/lib/agentic/managed-agents/session-ledger';

const FRESH = 'Nothing was sent.';
const RECONNECTING = 'The run had begun in a session before its worker stopped, and it was not continued there.';
const START_AGAIN = 'A run never starts a second session for the same segment, so it stopped. Start the run again.';

describe('agentDriftedMessage', () => {
    it('says nothing was sent when the run had not begun in a session', () => {
        const message = agentDriftedMessage('VERSION_AHEAD');
        expect(message.startsWith(`${AGENT_DRIFTED_PREFIX}: `)).toBe(true);
        expect(message).toContain('(VERSION_AHEAD)');
        expect(message).toContain(FRESH);
        expect(message).not.toContain(RECONNECTING);
        expect(message).toContain('Approve a new version of this profile');
    });

    it('says the run was not continued when it had begun in a session', () => {
        const message = agentDriftedMessage('ARCHIVED', true);
        expect(message).toContain(RECONNECTING);
        expect(message).not.toContain(FRESH);
    });
});

describe('environmentDriftedMessage', () => {
    it('tells an archived environment apart: no approval can replace it', () => {
        const message = environmentDriftedMessage('ARCHIVED');
        expect(message.startsWith(`${ENVIRONMENT_DRIFTED_PREFIX}: `)).toBe(true);
        expect(message).toContain('(ARCHIVED)');
        expect(message).toContain('does not make another, so no run can start in it');
        expect(message).not.toContain('Set it back');
        expect(message).toContain(FRESH);
    });

    it('tells an edited environment to be set back, and runs start again', () => {
        const message = environmentDriftedMessage('NETWORKING_CHANGED', true);
        expect(message).toContain('(NETWORKING_CHANGED)');
        expect(message).toContain('Set it back to limited networking with no allowed hosts');
        expect(message).not.toContain('does not make another');
        expect(message).toContain(RECONNECTING);
        expect(message).not.toContain(FRESH);
    });
});

describe('sessionNotCreatedMessage — codes, never the provider text', () => {
    it('names the status and the error type', () => {
        expect(sessionNotCreatedMessage({ status: 429, type: 'rate_limit_error' })).toBe(
            `${SESSION_NOT_CREATED_PREFIX}: provider status 429 (rate_limit_error). Nothing was run.`,
        );
    });

    it('names the status alone when the provider gave no type', () => {
        expect(sessionNotCreatedMessage({ status: 500, type: null })).toBe(
            `${SESSION_NOT_CREATED_PREFIX}: provider status 500. Nothing was run.`,
        );
    });

    it('says the provider did not answer when no response arrived', () => {
        expect(sessionNotCreatedMessage({ status: null, type: 'overloaded_error' })).toBe(
            `${SESSION_NOT_CREATED_PREFIX}: the provider did not answer. Nothing was run.`,
        );
    });
});

describe('reconnectRefusalMessage — one sentence per reason a segment did not continue', () => {
    const p = 'managed_agents_reconnect';

    it('a session no longer in the workspace', () => {
        const message = reconnectRefusalMessage('SESSION_GONE');
        expect(message.startsWith(`${p}_session_gone: `)).toBe(true);
        expect(message.endsWith(START_AGAIN)).toBe(true);
    });

    it('a session Anthropic had ended', () => {
        const message = reconnectRefusalMessage('SESSION_TERMINATED');
        expect(message.startsWith(`${p}_session_terminated: `)).toBe(true);
        expect(message).toContain('Anthropic had ended the session');
        expect(message.endsWith(START_AGAIN)).toBe(true);
    });

    it('a session that could not be read is not continued unchecked', () => {
        const message = reconnectRefusalMessage('SESSION_UNREADABLE');
        expect(message.startsWith(`${p}_session_unreadable: `)).toBe(true);
        expect(message).toContain('not continued unchecked');
        expect(message.endsWith(START_AGAIN)).toBe(true);
    });

    it('a session an earlier attempt had already settled', () => {
        const message = reconnectRefusalMessage('SESSION_SETTLED_EARLIER');
        expect(message.startsWith(`${p}_session_settled: `)).toBe(true);
        expect(message).toContain('already deleted or kept its session');
        expect(message.endsWith(START_AGAIN)).toBe(true);
    });

    it('a paused session settled before the resume names the hold it waited', () => {
        const message = reconnectRefusalMessage('SESSION_SETTLED_WHILE_PAUSED');
        expect(message.startsWith(`${p}_session_settled_while_paused: `)).toBe(true);
        expect(message).toContain(`once the run has waited ${PAUSED_SESSION_HOLD_HOURS} hours for a resume`);
        expect(message.endsWith(START_AGAIN)).toBe(true);
    });

    it('a resume past the window names the window in whole hours', () => {
        const hours = Math.floor(PAUSED_SESSION_RESUME_WINDOW_MS / 3_600_000);
        const message = reconnectRefusalMessage('RESUMED_TOO_LATE');
        expect(message.startsWith(`${p}_resumed_too_late: `)).toBe(true);
        expect(message).toContain(`resumed more than ${hours} hours after it was paused`);
        expect(message.endsWith(START_AGAIN)).toBe(true);
    });

    it('a session an earlier attempt had stopped is not continued, and not offered again', () => {
        const message = reconnectRefusalMessage('SESSION_STOPPED_EARLIER');
        expect(message.startsWith(`${p}_session_stopped: `)).toBe(true);
        expect(message).toContain('a kill, an abort, a cap or a guard verdict');
        expect(message).not.toContain(START_AGAIN);
    });

    it('a session that belongs to another workspace connection', () => {
        const message = reconnectRefusalMessage('WORKSPACE_CHANGED');
        expect(message.startsWith(`${p}_workspace_changed: `)).toBe(true);
        expect(message).toContain('different Anthropic workspace connection');
        expect(message.endsWith(START_AGAIN)).toBe(true);
    });

    it('a ledger longer than one read cannot tell the session for certain', () => {
        const message = reconnectRefusalMessage('LEDGER_TRUNCATED');
        expect(message.startsWith(`${p}_ledger_truncated: `)).toBe(true);
        expect(message.endsWith(START_AGAIN)).toBe(true);
    });

    it('an unreadable record of the calls stops rather than guess which ran', () => {
        const message = reconnectRefusalMessage('CHECKPOINT_UNREADABLE');
        expect(message.startsWith(`${p}_checkpoint_unreadable: `)).toBe(true);
        expect(message).toContain('rather than guess which calls had run');
        expect(message).not.toContain(START_AGAIN);
    });
});

describe('workspaceMismatchMessage — names no workspace either way', () => {
    it('a response naming another workspace', () => {
        const message = workspaceMismatchMessage('MISMATCH');
        expect(message.startsWith(`${WORKSPACE_MISMATCH_PREFIX}: `)).toBe(true);
        expect(message).toContain('named a different workspace than the one this connection is for');
        expect(message).toContain('run its Test');
    });

    it('a response naming no workspace', () => {
        const message = workspaceMismatchMessage('MISSING');
        expect(message.startsWith(`${WORKSPACE_MISMATCH_PREFIX}: `)).toBe(true);
        expect(message).toContain('named no workspace, so it could not be shown to come from');
        expect(message).not.toContain('named a different workspace');
    });
});
