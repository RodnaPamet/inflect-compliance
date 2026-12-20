/**
 * The v1.0 wire translation, at the edges of what a caller can send and what
 * a task can carry (#6149).
 *
 * `a2a-v1-wire.test.ts` holds the translation to the vendored proto. This file
 * covers the shapes that are not the happy path: a part that is not an object,
 * a role that is not a string, a configuration that names both spellings of
 * blocking, and a task whose status, artifacts and history are partly absent
 * or partly malformed. The translation relabels; it never invents a member and
 * never drops one it does not own.
 */
import {
    v1ConfigurationToV03,
    v1MessageToV03,
    v1WireTask,
} from '@/lib/agentic/a2a/v1-wire';

describe('an incoming v1.0 message', () => {
    it('is refused when one of its parts is not an object', () => {
        expect(
            v1MessageToV03({ role: 'ROLE_USER', parts: [{ text: 'hello' }, 'hello'] }),
        ).toBeNull();
    });

    it('keeps a part\'s metadata on the v0.3 part', () => {
        expect(
            v1MessageToV03({
                role: 'ROLE_USER',
                messageId: 'm-1',
                parts: [
                    { text: 'hello', metadata: { origin: 'chat' } },
                    { data: { n: 1 }, metadata: { schema: 'v1' } },
                ],
            }),
        ).toEqual({
            kind: 'message',
            role: 'user',
            messageId: 'm-1',
            parts: [
                { kind: 'text', text: 'hello', metadata: { origin: 'chat' } },
                { kind: 'data', data: { n: 1 }, metadata: { schema: 'v1' } },
            ],
        });
    });

    it('is refused when its role is not a string', () => {
        expect(v1MessageToV03({ role: 1, parts: [{ text: 'hello' }] })).toBeNull();
    });
});

describe('an incoming v1.0 SendMessageConfiguration', () => {
    it.each([null, 'blocking', 7, [{ returnImmediately: true }]])(
        'passes %p through for the strict schema to refuse',
        (configuration) => {
            expect(v1ConfigurationToV03(configuration)).toBe(configuration);
        },
    );

    it('lets an explicit blocking win over returnImmediately, and drops the v1.0 name', () => {
        expect(
            v1ConfigurationToV03({ blocking: true, returnImmediately: true, historyLength: 2 }),
        ).toEqual({ blocking: true, historyLength: 2 });
    });
});

describe('an outgoing task', () => {
    it.each([null, 'task', 3, [{ kind: 'task' }]])('leaves %p as it is', (task) => {
        expect(v1WireTask(task)).toBe(task);
    });

    it('leaves a status with no message as it is', () => {
        const status = { state: 'TASK_STATE_WORKING', timestamp: '2026-12-06T12:00:00.000Z' };

        const out = v1WireTask({ kind: 'task', id: 'run-1', status }) as Record<string, unknown>;

        expect(out).toEqual({ id: 'run-1', status });
        expect(out.status).toBe(status);
    });

    it('carries no artifacts member when the task has none', () => {
        const out = v1WireTask({ kind: 'task', id: 'run-1' }) as Record<string, unknown>;

        expect(out).toEqual({ id: 'run-1' });
        expect('artifacts' in out).toBe(false);
        expect('history' in out).toBe(false);
    });

    it('relabels the history in v1.0, leaving what it cannot read as it was', () => {
        const notAMessage = 'not a message';
        const out = v1WireTask({
            kind: 'task',
            id: 'run-1',
            history: [
                {
                    kind: 'message',
                    role: 'user',
                    messageId: 'h-1',
                    parts: [{ kind: 'text', text: 'review this' }, 'stray'],
                },
                { kind: 'message', role: 'system', messageId: 'h-2', parts: [] },
                { kind: 'message', role: 3, messageId: 'h-3' },
                notAMessage,
            ],
        }) as { history: unknown[] };

        expect(out.history).toEqual([
            {
                role: 'ROLE_USER',
                messageId: 'h-1',
                parts: [{ text: 'review this' }, 'stray'],
            },
            { role: 'ROLE_UNSPECIFIED', messageId: 'h-2', parts: [] },
            { role: 3, messageId: 'h-3' },
            notAMessage,
        ]);
    });

    it('relabels each artifact\'s parts, and leaves an artifact without parts or a non-object as it was', () => {
        const noParts = { artifactId: 'a-2', name: 'summary' };
        const out = v1WireTask({
            kind: 'task',
            id: 'run-1',
            artifacts: [
                { artifactId: 'a-1', parts: [{ kind: 'data', data: { ok: true } }] },
                noParts,
                null,
            ],
        }) as { artifacts: unknown[] };

        expect(out.artifacts).toEqual([
            { artifactId: 'a-1', parts: [{ data: { ok: true } }] },
            noParts,
            null,
        ]);
        expect(out.artifacts[1]).toBe(noParts);
    });
});
