/**
 * The shared Redis client's lifecycle (src/lib/redis.ts): created once per
 * URL, replaced when the URL changes, absent without one, and logged
 * without its password. ioredis is replaced by a recording fake so no
 * socket is opened.
 */
jest.mock('@/lib/observability/logger', () => ({
    logger: {
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
    },
}));

type Handler = (...args: unknown[]) => void;

interface FakeClient {
    url: string;
    options: Record<string, unknown>;
    handlers: Record<string, Handler>;
    on: jest.Mock;
    disconnect: jest.Mock;
    quit: jest.Mock;
    ping: jest.Mock;
    call: jest.Mock;
}

const mockClients: FakeClient[] = [];

jest.mock('ioredis', () => ({
    __esModule: true,
    default: jest.fn().mockImplementation((url: string, options: Record<string, unknown>) => {
        const client: FakeClient = {
            url,
            options,
            handlers: {},
            on: jest.fn(),
            disconnect: jest.fn(),
            quit: jest.fn().mockResolvedValue('OK'),
            ping: jest.fn().mockResolvedValue('PONG'),
            call: jest.fn().mockResolvedValue(['maxmemory-policy', 'noeviction']),
        };
        client.on.mockImplementation((event: string, handler: Handler) => {
            client.handlers[event] = handler;
            return client;
        });
        mockClients.push(client);
        return client;
    }),
}));

import {
    createRedisClient,
    disconnectRedis,
    getRedis,
    getRedisOrThrow,
    isRedisAvailable,
    verifyRedisEvictionPolicy,
} from '@/lib/redis';
import { logger } from '@/lib/observability/logger';

const mockInfo = logger.info as jest.Mock;
const mockError = logger.error as jest.Mock;

const globalForRedis = globalThis as unknown as {
    __redis_client?: unknown;
    __redis_url?: string;
};

const ORIGINAL_REDIS_URL = process.env.REDIS_URL;

function setRedisUrl(value: string | undefined): void {
    if (value === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = value;
}

function onlyClient(): FakeClient {
    expect(mockClients).toHaveLength(1);
    return mockClients[0];
}

beforeEach(() => {
    mockClients.length = 0;
    mockInfo.mockClear();
    mockError.mockClear();
    globalForRedis.__redis_client = undefined;
    globalForRedis.__redis_url = undefined;
});

afterAll(() => {
    setRedisUrl(ORIGINAL_REDIS_URL);
    globalForRedis.__redis_client = undefined;
    globalForRedis.__redis_url = undefined;
});

describe('getRedis', () => {
    it('returns null and creates nothing without REDIS_URL', () => {
        setRedisUrl(undefined);
        expect(getRedis()).toBeNull();
        expect(mockClients).toHaveLength(0);
    });

    it('creates one client per URL and returns the same one again', () => {
        setRedisUrl('redis://localhost:6379');
        const first = getRedis();
        const second = getRedis();
        expect(second).toBe(first);
        const client = onlyClient();
        expect(client.url).toBe('redis://localhost:6379');
        expect(client.options).toMatchObject({
            maxRetriesPerRequest: null,
            protocol: 2,
            connectionName: 'inflect-app',
        });
    });

    it('disconnects the cached client and makes a new one when the URL changes', () => {
        setRedisUrl('redis://first:6379');
        const first = getRedis() as unknown as FakeClient;
        setRedisUrl('redis://second:6379');
        const second = getRedis() as unknown as FakeClient;

        expect(second).not.toBe(first);
        expect(first.disconnect).toHaveBeenCalledTimes(1);
        expect(second.disconnect).not.toHaveBeenCalled();
        expect(second.url).toBe('redis://second:6379');
        expect(globalForRedis.__redis_url).toBe('redis://second:6379');
    });

    it('backs off 50 ms per retry and never waits longer than five seconds', () => {
        setRedisUrl('redis://localhost:6379');
        getRedis();
        const retryStrategy = onlyClient().options.retryStrategy as (times: number) => number;
        expect(retryStrategy(1)).toBe(50);
        expect(retryStrategy(4)).toBe(200);
        expect(retryStrategy(1000)).toBe(5000);
    });

    it('logs the connection with its password redacted', () => {
        setRedisUrl('redis://default:s3cret@cache.internal:6379');
        getRedis();
        onlyClient().handlers.connect();

        const [message, fields] = mockInfo.mock.calls.find(([m]) => m === 'Redis connected') ?? [];
        expect(message).toBe('Redis connected');
        expect(fields.url).toBe('redis://default:***@cache.internal:6379');
        expect(JSON.stringify(mockInfo.mock.calls)).not.toContain('s3cret');
    });

    it('logs a password-less URL as it is', () => {
        setRedisUrl('redis://cache.internal:6379');
        getRedis();
        onlyClient().handlers.connect();

        const fields = mockInfo.mock.calls.find(([m]) => m === 'Redis connected')?.[1];
        expect(fields.url).toBe('redis://cache.internal:6379');
    });

    it('logs a URL it cannot parse as a redacted placeholder', () => {
        setRedisUrl('not a url');
        getRedis();
        onlyClient().handlers.connect();

        const fields = mockInfo.mock.calls.find(([m]) => m === 'Redis connected')?.[1];
        expect(fields.url).toBe('redis://***');
    });

    it('logs ready and close', () => {
        setRedisUrl('redis://localhost:6379');
        getRedis();
        const client = onlyClient();
        client.handlers.ready();
        client.handlers.close();

        const messages = mockInfo.mock.calls.map(([m]) => m);
        expect(messages).toContain('Redis ready');
        expect(messages).toContain('Redis connection closed');
    });

    it('logs a connection error as the Error it was given', () => {
        setRedisUrl('redis://localhost:6379');
        getRedis();
        const failure = new Error('ECONNREFUSED');
        onlyClient().handlers.error(failure);

        expect(mockError).toHaveBeenCalledWith('Redis connection error', {
            component: 'redis',
            err: failure,
        });
    });

    it('wraps a connection error that is not an Error', () => {
        setRedisUrl('redis://localhost:6379');
        getRedis();
        onlyClient().handlers.error('socket hang up');

        const fields = mockError.mock.calls[0][1];
        expect(fields.err).toBeInstanceOf(Error);
        expect(fields.err.message).toBe('socket hang up');
    });
});

describe('getRedisOrThrow', () => {
    it('throws, naming the variable to set, without REDIS_URL', () => {
        setRedisUrl(undefined);
        expect(() => getRedisOrThrow()).toThrow('Set REDIS_URL environment variable');
    });

    it('returns the shared client with REDIS_URL', () => {
        setRedisUrl('redis://localhost:6379');
        expect(getRedisOrThrow()).toBe(getRedis());
    });
});

describe('isRedisAvailable', () => {
    it('is false without REDIS_URL', async () => {
        setRedisUrl(undefined);
        await expect(isRedisAvailable()).resolves.toBe(false);
    });

    it('is true when the client answers PONG', async () => {
        setRedisUrl('redis://localhost:6379');
        await expect(isRedisAvailable()).resolves.toBe(true);
    });

    it('is false for any other answer', async () => {
        setRedisUrl('redis://localhost:6379');
        getRedis();
        onlyClient().ping.mockResolvedValueOnce('LOADING');
        await expect(isRedisAvailable()).resolves.toBe(false);
    });

    it('is false when the ping fails', async () => {
        setRedisUrl('redis://localhost:6379');
        getRedis();
        onlyClient().ping.mockRejectedValueOnce(new Error('Command timed out'));
        await expect(isRedisAvailable()).resolves.toBe(false);
    });
});

describe('verifyRedisEvictionPolicy against the shared client', () => {
    it('reads the policy from the shared client when called with no argument', async () => {
        setRedisUrl('redis://localhost:6379');
        await expect(verifyRedisEvictionPolicy()).resolves.toBe('noeviction');
        expect(onlyClient().call).toHaveBeenCalledWith('CONFIG', 'GET', 'maxmemory-policy');
    });

    it('returns null with nothing to probe when called with no argument and no REDIS_URL', async () => {
        setRedisUrl(undefined);
        await expect(verifyRedisEvictionPolicy()).resolves.toBeNull();
        expect(mockClients).toHaveLength(0);
    });

    it('returns null and logs nothing when CONFIG answers in a shape it does not know', async () => {
        setRedisUrl('redis://localhost:6379');
        getRedis();
        onlyClient().call.mockResolvedValueOnce('noeviction');

        await expect(verifyRedisEvictionPolicy()).resolves.toBeNull();
        expect(mockInfo).not.toHaveBeenCalled();
        expect(mockError).not.toHaveBeenCalled();
    });
});

describe('disconnectRedis', () => {
    it('quits the shared client and forgets it, so the next call makes a new one', async () => {
        setRedisUrl('redis://localhost:6379');
        const first = getRedis() as unknown as FakeClient;
        await disconnectRedis();

        expect(first.quit).toHaveBeenCalledTimes(1);
        expect(globalForRedis.__redis_client).toBeUndefined();
        expect(globalForRedis.__redis_url).toBeUndefined();
        expect(getRedis()).not.toBe(first);
    });

    it('does nothing when no client was made', async () => {
        await expect(disconnectRedis()).resolves.toBeUndefined();
        expect(mockClients).toHaveLength(0);
    });
});

describe('createRedisClient', () => {
    it('makes a separate worker client for the configured URL', () => {
        setRedisUrl('redis://localhost:6379');
        const shared = getRedis();
        const worker = createRedisClient() as unknown as FakeClient;

        expect(worker).not.toBe(shared);
        expect(worker.url).toBe('redis://localhost:6379');
        expect(worker.options).toMatchObject({ protocol: 2, connectionName: 'inflect-worker' });
    });

    it('prefers the URL it is given over REDIS_URL', () => {
        setRedisUrl('redis://localhost:6379');
        const worker = createRedisClient('redis://other:6380') as unknown as FakeClient;
        expect(worker.url).toBe('redis://other:6380');
    });

    it('throws without any URL', () => {
        setRedisUrl(undefined);
        expect(() => createRedisClient()).toThrow('REDIS_URL is not configured');
    });
});
