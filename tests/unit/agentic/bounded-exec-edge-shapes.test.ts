/**
 * Bounded tool execution — the shapes the behaviour suite does not reach.
 *
 * `tests/unit/agent-tool-execution-bounds.test.ts` proves the deadline and the
 * output cap with an injected executor and clock. This file covers what sits
 * around them:
 *
 *   - the default wiring: a caller that passes no `deps` gets the real
 *     executor and the system clock, and the real executor hands `execFile`
 *     the env, timeout, buffer cap and abort signal it was given;
 *   - the real executor turning a missing stream into an empty string rather
 *     than the text "undefined";
 *   - the error messages naming every part of the exit triple, and saying
 *     "unknown" rather than a number when no byte count is held;
 *   - a clean-up that rejects with something that is not an Error, after the
 *     result was captured: the result is still returned.
 *
 * No subprocess is spawned: `node:child_process` is mocked.
 */
import type { ChildExit } from '@/app-layer/integrations/cloud-posture/powerpipe-exit';
import {
    nodeToolExecutor,
    runBoundedTool,
    ToolExecutionFailedError,
    ToolExecutionOutputCapError,
    type ToolExecutor,
} from '@/lib/agentic/bounded-exec';
import { logger } from '@/lib/observability/logger';

jest.mock('@/lib/observability/logger', () => ({
    logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

type ExecFileCallback = (error: unknown, stdout: unknown, stderr: unknown) => void;

const mockExecFile = jest.fn();
jest.mock('node:child_process', () => ({
    execFile: (...args: unknown[]) => mockExecFile(...args),
}));

beforeEach(() => {
    mockExecFile.mockReset();
    jest.mocked(logger.warn).mockClear();
});

describe('the default wiring (no deps)', () => {
    it('runs the real executor under the system clock and returns its output', async () => {
        mockExecFile.mockImplementation(
            (_file: string, _args: string[], _opts: unknown, cb: ExecFileCallback) => {
                cb(null, 'hello\n', '');
            },
        );

        const result = await runBoundedTool({
            tool: 'echo-tool',
            file: '/usr/bin/echo',
            args: ['hello'],
            env: { NODE_ENV: 'test', PATH: '/usr/bin' },
            timeoutMs: 5_000,
            maxOutputBytes: 1_024,
        });

        expect(result.stdout).toBe('hello\n');
        expect(result.stderr).toBe('');
        expect(result.exit.code).toBe(0);
        expect(result.stdoutBytes).toBe(6);

        expect(mockExecFile).toHaveBeenCalledTimes(1);
        const [file, args, options] = mockExecFile.mock.calls[0] as [
            string,
            string[],
            { env: unknown; timeout: number; maxBuffer: number; signal: AbortSignal },
        ];
        expect(file).toBe('/usr/bin/echo');
        expect(args).toEqual(['hello']);
        expect(options.env).toEqual({ NODE_ENV: 'test', PATH: '/usr/bin' });
        expect(options.timeout).toBe(5_000);
        expect(options.maxBuffer).toBe(1_024);
        expect(options.signal).toBeInstanceOf(AbortSignal);
        // The tool answered in time, so the deadline never aborted it.
        expect(options.signal.aborted).toBe(false);
    });
});

describe('nodeToolExecutor', () => {
    it('reads a missing stream as an empty string, never as "undefined"', async () => {
        const boom = Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' });
        mockExecFile.mockImplementation(
            (_file: string, _args: string[], _opts: unknown, cb: ExecFileCallback) => {
                cb(boom, undefined, undefined);
            },
        );

        const result = await nodeToolExecutor('/nope', [], {
            timeout: 1_000,
            maxBuffer: 1_024,
            signal: new AbortController().signal,
        });

        expect(result).toEqual({ error: boom, stdout: '', stderr: '' });
    });

    it('copies the argument list rather than handing execFile the caller\'s array', async () => {
        mockExecFile.mockImplementation(
            (_file: string, _args: string[], _opts: unknown, cb: ExecFileCallback) => {
                cb(null, 'a', 'b');
            },
        );
        const args = Object.freeze(['--json']);

        const result = await nodeToolExecutor('/bin/tool', args, {
            timeout: 1_000,
            maxBuffer: 1_024,
            signal: new AbortController().signal,
        });

        expect(result).toEqual({ error: null, stdout: 'a', stderr: 'b' });
        const passed = mockExecFile.mock.calls[0][1] as string[];
        expect(passed).toEqual(['--json']);
        expect(passed).not.toBe(args);
    });
});

describe('error messages', () => {
    it('says "unknown" when no byte count is held for a capped stream', () => {
        const err = new ToolExecutionOutputCapError({
            tool: 'scanner',
            stream: 'stderr',
            limitBytes: 100,
            observedBytes: null,
            digest: 'abc123',
            detectedBy: 'child-report',
        });

        expect(err.message).toContain('exceeded its 100-byte stderr cap');
        expect(err.message).toContain('(unknown bytes observed, digest abc123)');
        expect(err.observedBytes).toBeNull();
        expect(err.name).toBe('ToolExecutionOutputCapError');
    });

    it('names a killed child with its code, signal and an absent failure', () => {
        const exit: ChildExit = { code: 137, signal: 'SIGKILL', failure: null };
        const err = new ToolExecutionFailedError('scanner', 'signal-killed', exit);

        expect(err.message).toBe('Tool "scanner" was killed (code=137 signal=SIGKILL failure=none).');
        expect(err.outcome).toBe('signal-killed');
        expect(err.exit).toBe(exit);
    });

    it('names a child that never started with every absent part as "none"', () => {
        const exit: ChildExit = { code: null, signal: null, failure: 'ENOENT' };
        const err = new ToolExecutionFailedError('scanner', 'did-not-start', exit);

        expect(err.message).toBe('Tool "scanner" did not start (code=none signal=none failure=ENOENT).');
    });
});

describe('a clean-up that fails after the result was captured', () => {
    it('keeps the result and logs a rejection that is not an Error as text', async () => {
        const exec: ToolExecutor = async (_file, _args, options) => {
            options.onResultCaptured?.({ error: null, stdout: 'done', stderr: '' });
            // A clean-up that throws a bare string, not an Error.
            throw 'sandbox delete refused';
        };

        const result = await runBoundedTool({
            tool: 'sandboxed',
            file: '/bin/tool',
            deps: { exec },
        });

        expect(result.stdout).toBe('done');
        expect(result.exit.code).toBe(0);
        expect(logger.warn).toHaveBeenCalledWith(
            'tool executor clean-up failed after its result was captured',
            expect.objectContaining({ tool: 'sandboxed', error: 'sandbox delete refused' }),
        );
    });
});
