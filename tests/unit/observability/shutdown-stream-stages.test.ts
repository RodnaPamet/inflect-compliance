/**
 * The shutdown handler's stream stages, reported and guarded.
 *
 * `shutdown.test.ts` proves the stage ORDER and that a thrown Error in the
 * audit, run-pause, run-stream and MCP-listen stages skips nothing after it.
 * This file covers what it leaves out:
 *
 *   - each stream stage that closed something says how many in an info line,
 *     and says nothing when it closed none;
 *   - the assistant-stream cut, the A2A close and the registered-stream close
 *     are guarded too: an Error from any of them still lets OTel and Sentry
 *     run;
 *   - a stage that throws something that is not an Error (a string) is logged
 *     with that text, not with `undefined`.
 *
 * Every stage is mocked, so the handler's own guards are the only thing under
 * test.
 */

jest.mock('@/app-layer/events/audit-stream', () => ({
    flushAllAuditStreams: jest.fn(),
}));
jest.mock('@/lib/observability/instrumentation', () => ({
    shutdownTelemetry: jest.fn(),
}));
jest.mock('@/lib/observability/sentry', () => ({
    shutdownSentry: jest.fn(),
}));
jest.mock('@/lib/agentic/in-flight-runs', () => ({
    pauseInFlightRuns: jest.fn(),
}));
jest.mock('@/lib/agentic/open-run-streams', () => ({
    closeOpenRunStreams: jest.fn(),
}));
jest.mock('@/app-layer/ai/assistant/stream-capacity', () => ({
    cutAllOpenStreams: jest.fn(),
}));
jest.mock('@/lib/mcp/open-subscriptions', () => ({
    closeOpenListenStreams: jest.fn(),
}));
jest.mock('@/lib/agentic/a2a/stream', () => ({
    closeOpenA2aStreams: jest.fn(),
}));
jest.mock('@/lib/observability/stream-shutdown-registry', () => ({
    closeRegisteredStreams: jest.fn(),
}));
jest.mock('@/lib/observability/logger', () => ({
    logger: { info: jest.fn(), warn: jest.fn() },
}));

import { cutAllOpenStreams } from '@/app-layer/ai/assistant/stream-capacity';
import { flushAllAuditStreams } from '@/app-layer/events/audit-stream';
import { closeOpenA2aStreams } from '@/lib/agentic/a2a/stream';
import { pauseInFlightRuns } from '@/lib/agentic/in-flight-runs';
import { closeOpenRunStreams } from '@/lib/agentic/open-run-streams';
import { closeOpenListenStreams } from '@/lib/mcp/open-subscriptions';
import { shutdownTelemetry } from '@/lib/observability/instrumentation';
import { logger } from '@/lib/observability/logger';
import { shutdownSentry } from '@/lib/observability/sentry';
import {
    _resetShutdownInstalledForTesting,
    installShutdownHandlers,
} from '@/lib/observability/shutdown';
import { closeRegisteredStreams } from '@/lib/observability/stream-shutdown-registry';

const mockFlush = jest.mocked(flushAllAuditStreams);
const mockPauseRuns = jest.mocked(pauseInFlightRuns);
const mockCloseRunStreams = jest.mocked(closeOpenRunStreams);
const mockCut = jest.mocked(cutAllOpenStreams);
const mockCloseListen = jest.mocked(closeOpenListenStreams);
const mockCloseA2a = jest.mocked(closeOpenA2aStreams);
const mockCloseRegistered = jest.mocked(closeRegisteredStreams);
const mockOtel = jest.mocked(shutdownTelemetry);
const mockSentry = jest.mocked(shutdownSentry);
const mockInfo = jest.mocked(logger.info);
const mockWarn = jest.mocked(logger.warn);

async function settle(): Promise<void> {
    await new Promise<void>((r) => setImmediate(r));
}

/** The second argument of the one log call with this message, or undefined. */
function fieldsOf(mock: jest.Mock, message: string): Record<string, unknown> | undefined {
    const call = mock.mock.calls.find((c) => c[0] === message);
    return call?.[1] as Record<string, unknown> | undefined;
}

beforeEach(() => {
    mockFlush.mockResolvedValue(undefined);
    mockPauseRuns.mockResolvedValue({ attempted: 0, paused: 0, timedOut: false });
    mockCloseRunStreams.mockReturnValue({ closed: 0, failed: 0 });
    mockCut.mockReturnValue(0);
    mockCloseListen.mockReturnValue({ closed: 0, failed: 0 });
    mockCloseA2a.mockReturnValue({ closed: 0, failed: 0 });
    mockCloseRegistered.mockReturnValue({});
    mockOtel.mockResolvedValue(undefined);
    mockSentry.mockResolvedValue(undefined);
});

afterEach(() => {
    process.removeAllListeners('SIGTERM');
    process.removeAllListeners('SIGINT');
    _resetShutdownInstalledForTesting();
    jest.clearAllMocks();
});

describe('stream stages that closed something', () => {
    it('reports each count, with the registered closers named', async () => {
        mockCut.mockReturnValue(2);
        mockCloseListen.mockReturnValue({ closed: 3, failed: 0 });
        mockCloseA2a.mockReturnValue({ closed: 1, failed: 0 });
        mockCloseRegistered.mockReturnValue({ pm: 4, other: 1 });

        installShutdownHandlers();
        process.emit('SIGINT');
        await settle();

        expect(mockCut).toHaveBeenCalledWith(expect.stringContaining('The server is restarting'));
        expect(fieldsOf(mockInfo, 'shutdown: cut open assistant streams')).toEqual({
            component: 'shutdown',
            count: 2,
        });
        expect(fieldsOf(mockInfo, 'shutdown: closed MCP listen streams')).toEqual({
            component: 'shutdown',
            count: 3,
        });
        expect(fieldsOf(mockInfo, 'shutdown: closed A2A streams')).toEqual({
            component: 'shutdown',
            count: 1,
        });
        expect(fieldsOf(mockInfo, 'shutdown: closed registered streams')).toEqual({
            component: 'shutdown',
            count: 5,
            pm: 4,
            other: 1,
        });
        expect(fieldsOf(mockInfo, 'graceful shutdown complete')).toEqual({
            component: 'shutdown',
            signal: 'SIGINT',
        });
        expect(mockWarn).not.toHaveBeenCalled();
    });

    it('says nothing about a stage that closed nothing', async () => {
        installShutdownHandlers();
        process.emit('SIGTERM');
        await settle();

        const messages = mockInfo.mock.calls.map((c) => c[0]);
        expect(messages).toEqual(['graceful shutdown initiated', 'graceful shutdown complete']);
        expect(mockOtel).toHaveBeenCalledTimes(1);
        expect(mockSentry).toHaveBeenCalledTimes(1);
    });
});

describe('stream stages that throw an Error', () => {
    it('logs each message and still runs OTel and Sentry', async () => {
        mockCut.mockImplementation(() => {
            throw new Error('cut exploded');
        });
        mockCloseA2a.mockImplementation(() => {
            throw new Error('a2a exploded');
        });
        mockCloseRegistered.mockImplementation(() => {
            throw new Error('registry exploded');
        });

        installShutdownHandlers();
        process.emit('SIGTERM');
        await settle();

        expect(fieldsOf(mockWarn, 'shutdown: cutting assistant streams threw')?.error).toBe('cut exploded');
        expect(fieldsOf(mockWarn, 'shutdown: closing A2A streams threw')?.error).toBe('a2a exploded');
        expect(fieldsOf(mockWarn, 'shutdown: closing registered streams threw')?.error).toBe(
            'registry exploded',
        );
        // The stages AFTER the throwers still ran.
        expect(mockCloseListen).toHaveBeenCalledTimes(1);
        expect(mockOtel).toHaveBeenCalledTimes(1);
        expect(mockSentry).toHaveBeenCalledTimes(1);
    });
});

describe('stages that throw something that is not an Error', () => {
    it('logs the thrown text for every stage and still runs OTel and Sentry', async () => {
        mockFlush.mockRejectedValue('audit refused');
        mockPauseRuns.mockRejectedValue('pause refused');
        mockCloseRunStreams.mockImplementation(() => {
            throw 'run streams refused';
        });
        mockCut.mockImplementation(() => {
            throw 'cut refused';
        });
        mockCloseListen.mockImplementation(() => {
            throw 'listen refused';
        });
        mockCloseA2a.mockImplementation(() => {
            throw 'a2a refused';
        });
        mockCloseRegistered.mockImplementation(() => {
            throw 'registry refused';
        });

        installShutdownHandlers();
        process.emit('SIGTERM');
        await settle();

        const warned = Object.fromEntries(
            mockWarn.mock.calls.map((c) => [c[0], (c[1] as { error: unknown }).error]),
        );
        expect(warned).toEqual({
            'shutdown: audit flush failed': 'audit refused',
            'shutdown: pausing in-flight agentic runs threw': 'pause refused',
            'shutdown: closing run streams threw': 'run streams refused',
            'shutdown: cutting assistant streams threw': 'cut refused',
            'shutdown: closing MCP listen streams threw': 'listen refused',
            'shutdown: closing A2A streams threw': 'a2a refused',
            'shutdown: closing registered streams threw': 'registry refused',
        });
        expect(mockOtel).toHaveBeenCalledTimes(1);
        expect(mockSentry).toHaveBeenCalledTimes(1);
    });
});
