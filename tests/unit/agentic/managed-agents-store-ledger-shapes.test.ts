/**
 * The Managed Agents engine's store reads (`src/lib/agentic/managed-agents/store.ts`):
 * the shapes a stored row can take that the engine's own tests never write.
 *
 * - `readWorkspaceConnection` refuses two enabled connections by name, and
 *   reads a row with no config, no secret, a secret with no key, or a key
 *   that is not text, as unreadable, never as a workspace to run in.
 * - `readRecordedSessionIds` keeps only steps that name a session lifecycle
 *   and a session id, whatever else a SYNTHESIS step carries.
 * - `readSegmentLedger` latches every non-CLEAN verdict (with or without rule
 *   ids), reads a MODEL_CALL's span id only when it is text, ignores a step
 *   whose input is empty, an array or not JSON, and gives a session no
 *   connection when its step names none.
 *
 * The database is a fake handed in by the tenant-context wrapper, so each
 * test states exactly the rows a read returned.
 */
const mockFindMany = jest.fn();
const mockOpenTenantSecret = jest.fn();

jest.mock('@/lib/db/rls-middleware', () => ({
    runInTenantContext: (_ctx: unknown, fn: (db: unknown) => unknown) =>
        fn({
            integrationConnection: { findMany: mockFindMany },
            workflowStep: { findMany: mockFindMany },
        }),
}));

jest.mock('@/lib/security/tenant-sealed', () => ({
    openTenantSecret: (...args: unknown[]) => mockOpenTenantSecret(...args),
}));

import {
    readRecordedSessionIds,
    readSegmentLedger,
    readWorkspaceConnection,
} from '@/lib/agentic/managed-agents/store';

import { makeRequestContext } from '../../helpers/make-context';

const ctx = makeRequestContext('OWNER', { tenantId: 'tenant-a' });

beforeEach(() => {
    mockFindMany.mockReset();
    mockOpenTenantSecret.mockReset();
});

describe('readWorkspaceConnection', () => {
    it('refuses two enabled connections by name, decrypting nothing', async () => {
        mockFindMany.mockResolvedValueOnce([
            { id: 'conn-1', configJson: { workspaceId: 'ws-1' }, secretEncrypted: 'sealed-1' },
            { id: 'conn-2', configJson: { workspaceId: 'ws-2' }, secretEncrypted: 'sealed-2' },
        ]);
        await expect(readWorkspaceConnection(ctx)).resolves.toEqual({ ok: false, reason: 'AMBIGUOUS_CONNECTION' });
        expect(mockOpenTenantSecret).not.toHaveBeenCalled();
    });

    it('reads a row with no config as unreadable', async () => {
        mockFindMany.mockResolvedValueOnce([{ id: 'conn-1', configJson: null, secretEncrypted: 'sealed' }]);
        mockOpenTenantSecret.mockResolvedValueOnce(JSON.stringify({ apiKey: 'sk-live' }));
        await expect(readWorkspaceConnection(ctx)).resolves.toEqual({ ok: false, reason: 'CONNECTION_UNREADABLE' });
    });

    it('reads a workspace id that is not text as unreadable', async () => {
        mockFindMany.mockResolvedValueOnce([{ id: 'conn-1', configJson: { workspaceId: 42 }, secretEncrypted: 'sealed' }]);
        mockOpenTenantSecret.mockResolvedValueOnce(JSON.stringify({ apiKey: 'sk-live' }));
        await expect(readWorkspaceConnection(ctx)).resolves.toEqual({ ok: false, reason: 'CONNECTION_UNREADABLE' });
    });

    it('reads a row with no secret as unreadable, without opening anything', async () => {
        mockFindMany.mockResolvedValueOnce([{ id: 'conn-1', configJson: { workspaceId: 'ws-1' }, secretEncrypted: null }]);
        await expect(readWorkspaceConnection(ctx)).resolves.toEqual({ ok: false, reason: 'CONNECTION_UNREADABLE' });
        expect(mockOpenTenantSecret).not.toHaveBeenCalled();
    });

    it('reads a secret whose key is not text as unreadable', async () => {
        mockFindMany.mockResolvedValueOnce([{ id: 'conn-1', configJson: { workspaceId: 'ws-1' }, secretEncrypted: 'sealed' }]);
        mockOpenTenantSecret.mockResolvedValueOnce(JSON.stringify({ apiKey: 12345 }));
        await expect(readWorkspaceConnection(ctx)).resolves.toEqual({ ok: false, reason: 'CONNECTION_UNREADABLE' });
    });

    it('reads a secret that is JSON null as unreadable', async () => {
        mockFindMany.mockResolvedValueOnce([{ id: 'conn-1', configJson: { workspaceId: 'ws-1' }, secretEncrypted: 'sealed' }]);
        mockOpenTenantSecret.mockResolvedValueOnce('null');
        await expect(readWorkspaceConnection(ctx)).resolves.toEqual({ ok: false, reason: 'CONNECTION_UNREADABLE' });
    });

    it('trims the workspace id and the key, and keeps sessions only on a literal true', async () => {
        mockFindMany.mockResolvedValueOnce([
            { id: 'conn-1', configJson: { workspaceId: '  ws-1  ', keepSessions: 'true' }, secretEncrypted: 'sealed' },
        ]);
        mockOpenTenantSecret.mockResolvedValueOnce(JSON.stringify({ apiKey: '  sk-live  ' }));
        await expect(readWorkspaceConnection(ctx)).resolves.toEqual({
            ok: true,
            connection: { connectionId: 'conn-1', workspaceId: 'ws-1', keepSessions: false, apiKey: 'sk-live' },
        });
    });
});

describe('readRecordedSessionIds', () => {
    it('keeps only steps naming a session lifecycle and a session id', async () => {
        mockFindMany.mockResolvedValueOnce([
            { inputJson: JSON.stringify({ lifecycle: 'SESSION_CREATED', sessionId: 'sesn-1' }) },
            { inputJson: null },
            { inputJson: JSON.stringify({ lifecycle: 'COMPACTED', sessionId: 'sesn-2' }) },
            { inputJson: JSON.stringify({ lifecycle: 'SESSION_DELETED', sessionId: 7 }) },
            { inputJson: JSON.stringify({ sessionId: 'sesn-3' }) },
            { inputJson: JSON.stringify(null) },
            { inputJson: 'not json' },
            { inputJson: JSON.stringify({ lifecycle: 'SESSION_KEPT', sessionId: 'sesn-4' }) },
        ]);
        const read = await readRecordedSessionIds(ctx, 'run-1');
        expect([...read.sessionIds].sort()).toEqual(['sesn-1', 'sesn-4']);
        expect(read.truncated).toBe(false);
    });
});

describe('readSegmentLedger', () => {
    it('latches every verdict that is not CLEAN, with its rule ids or none', async () => {
        mockFindMany.mockResolvedValueOnce([
            { seq: 3, kind: 'MODEL_CALL', inputJson: null, guardVerdict: 'FLAGGED', guardRuleIds: ['inj.override'] },
            { seq: 4, kind: 'TOOL_CALL', inputJson: null, guardVerdict: 'QUARANTINED', guardRuleIds: null },
            { seq: 5, kind: 'TOOL_CALL', inputJson: null, guardVerdict: 'CLEAN', guardRuleIds: [] },
            { seq: 6, kind: 'MODEL_CALL', inputJson: null, guardVerdict: null, guardRuleIds: null },
        ]);
        const ledger = await readSegmentLedger(ctx, 'run-1', 3);
        expect(ledger.verdicts).toEqual([
            { seq: 3, verdict: 'FLAGGED', ruleIds: ['inj.override'] },
            { seq: 4, verdict: 'QUARANTINED', ruleIds: [] },
        ]);
        expect(ledger.sessions).toEqual([]);
        expect(ledger.spanEventIds.size).toBe(0);
    });

    it('reads a span id only when it is text, and ignores an input that is not an object', async () => {
        mockFindMany.mockResolvedValueOnce([
            { seq: 1, kind: 'MODEL_CALL', inputJson: JSON.stringify({ spanEventId: 'sevt-1' }), guardVerdict: 'CLEAN', guardRuleIds: [] },
            { seq: 2, kind: 'MODEL_CALL', inputJson: JSON.stringify({ spanEventId: 99 }), guardVerdict: 'CLEAN', guardRuleIds: [] },
            { seq: 3, kind: 'MODEL_CALL', inputJson: JSON.stringify(['sevt-2']), guardVerdict: 'CLEAN', guardRuleIds: [] },
            { seq: 4, kind: 'MODEL_CALL', inputJson: '{broken', guardVerdict: 'CLEAN', guardRuleIds: [] },
            { seq: 5, kind: 'MODEL_CALL', inputJson: JSON.stringify('sevt-3'), guardVerdict: 'CLEAN', guardRuleIds: [] },
        ]);
        const ledger = await readSegmentLedger(ctx, 'run-1', 1);
        expect([...ledger.spanEventIds]).toEqual(['sevt-1']);
    });

    it('skips a TOOL_CALL input and a SYNTHESIS step that names no session', async () => {
        mockFindMany.mockResolvedValueOnce([
            { seq: 1, kind: 'TOOL_CALL', inputJson: JSON.stringify({ lifecycle: 'SESSION_CREATED', sessionId: 'sesn-x' }), guardVerdict: 'CLEAN', guardRuleIds: [] },
            { seq: 2, kind: 'SYNTHESIS', inputJson: JSON.stringify({ lifecycle: 'DELEGATE', sessionId: 'sesn-y' }), guardVerdict: null, guardRuleIds: null },
            { seq: 3, kind: 'SYNTHESIS', inputJson: JSON.stringify({ lifecycle: 'SESSION_CREATED' }), guardVerdict: null, guardRuleIds: null },
            { seq: 4, kind: 'SYNTHESIS', inputJson: JSON.stringify({ lifecycle: 9, sessionId: 'sesn-z' }), guardVerdict: null, guardRuleIds: null },
        ]);
        const ledger = await readSegmentLedger(ctx, 'run-1', 1);
        expect(ledger.sessions).toEqual([]);
    });

    it('gives a session no connection when its first step names none, and keeps its latest lifecycle', async () => {
        mockFindMany.mockResolvedValueOnce([
            { seq: 2, kind: 'SYNTHESIS', inputJson: JSON.stringify({ lifecycle: 'SESSION_CREATED', sessionId: 'sesn-1', connectionId: 5 }), guardVerdict: null, guardRuleIds: null },
            { seq: 1, kind: 'SYNTHESIS', inputJson: JSON.stringify({ lifecycle: 'SESSION_CREATED', sessionId: 'sesn-0', connectionId: 'conn-1', foundUnrecorded: 'segment-start' }), guardVerdict: null, guardRuleIds: null },
            { seq: 3, kind: 'SYNTHESIS', inputJson: JSON.stringify({ lifecycle: 'SESSION_DELETED', sessionId: 'sesn-1' }), guardVerdict: null, guardRuleIds: null },
        ]);
        const ledger = await readSegmentLedger(ctx, 'run-1', 1);
        expect(ledger.sessions).toEqual([
            { sessionId: 'sesn-0', connectionId: 'conn-1', createdSeq: 1, latest: 'SESSION_CREATED', foundUnrecorded: true },
            { sessionId: 'sesn-1', connectionId: null, createdSeq: 2, latest: 'SESSION_DELETED', foundUnrecorded: false },
        ]);
        expect(ledger.truncated).toBe(false);
    });
});
