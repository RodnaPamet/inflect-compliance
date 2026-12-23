/**
 * The audit stream's PRODUCTION transport and tenant-config resolver.
 *
 * `tests/unit/audit-trail-stream.test.ts` swaps both seams out
 * (`__setStreamPost`, `__setTenantStreamConfigResolver`) to test batching
 * and retry. That leaves the two defaults themselves untested, and they hold
 * the parts that decide whether a tenant's SIEM is safe to dial:
 *
 *   - the resolver streams only when BOTH a URL and a secret are stored; a
 *     URL with no secret would otherwise send an unsigned batch, and is a
 *     failure to report, not a tenant that streams nothing;
 *   - the transport goes through `safeFetch`, and maps an SSRF refusal and a
 *     refused redirect to a NON-retryable 403, so a blocked destination is
 *     tried once rather than three times. Any other transport error is
 *     rethrown, which the retry loop reads as status 0 and does retry.
 */
import { strictMock } from '../helpers/strict-mock';

jest.mock('@/lib/observability/metrics', () => {
    const actual = jest.requireActual('@/lib/observability/metrics');
    return {
        ...actual,
        recordAuditStreamDelivery: jest.fn(),
        recordAuditStreamBufferOverflow: jest.fn(),
        startAuditStreamBufferReporting: jest.fn(),
    };
});

const mockFindUnique = jest.fn();
jest.mock('@/lib/prisma', () =>
    strictMock('@/lib/prisma', jest.requireActual('@/lib/prisma'), {
        prisma: { tenantSecuritySettings: { findUnique: (...a: unknown[]) => mockFindUnique(...a) } },
    }),
);

const mockSafeFetch = jest.fn();
jest.mock('@/app-layer/automation/webhook-safety', () => {
    const actual = jest.requireActual('@/app-layer/automation/webhook-safety');
    return strictMock('@/app-layer/automation/webhook-safety', actual, {
        safeFetch: (...a: unknown[]) => mockSafeFetch(...a),
        SsrfBlockedError: actual.SsrfBlockedError,
        RedirectNotAllowedError: actual.RedirectNotAllowedError,
    });
});

import { computeHmacSha256 } from '@/app-layer/integrations/webhook-crypto';
import {
    recordAuditStreamDelivery,
    startAuditStreamBufferReporting,
} from '@/lib/observability/metrics';
import {
    SsrfBlockedError,
    RedirectNotAllowedError,
} from '@/app-layer/automation/webhook-safety';
import {
    streamAuditEvent,
    flushAllAuditStreams,
    __setStreamPost,
    __setTenantStreamConfigResolver,
    __resetAuditStreamForTests,
    __setRetryBaseDelayMs,
    __resetRetryBaseDelayMs,
    type StreamedAuditEvent,
} from '@/app-layer/events/audit-stream';

const mockRecordDelivery = recordAuditStreamDelivery as jest.MockedFunction<
    typeof recordAuditStreamDelivery
>;

// The module registers the `audit_stream.buffer.depth` gauge once, at load.
// Read the callback it handed over now, before any per-test mock reset.
const bufferDepth = (startAuditStreamBufferReporting as jest.Mock).mock.calls[0]?.[0] as
    | (() => number)
    | undefined;

function event(tenantId: string, id = 'evt-1'): StreamedAuditEvent {
    return {
        id,
        entryHash: 'h1',
        previousHash: null,
        tenantId,
        userId: 'user-1',
        actorType: 'USER',
        entity: 'Control',
        entityId: 'ctrl-1',
        action: 'CONTROL_CREATED',
        detailsJson: { category: 'entity_lifecycle' },
        metadataJson: null,
        requestId: 'req-1',
        occurredAt: '2026-12-19T10:00:00.000Z',
    };
}

function okResponse(status = 200): Response {
    return new Response(null, { status, statusText: status === 200 ? 'OK' : 'Err' });
}

beforeEach(() => {
    __resetAuditStreamForTests();
    __setRetryBaseDelayMs(0);
    mockFindUnique.mockReset();
    mockSafeFetch.mockReset();
    mockRecordDelivery.mockClear();
});

afterEach(() => {
    __resetAuditStreamForTests();
    __resetRetryBaseDelayMs();
    __setStreamPost(null);
    __setTenantStreamConfigResolver(null);
});

describe('the default tenant-config resolver', () => {
    beforeEach(() => {
        // The real resolver; the transport is captured so nothing dials out.
        __setTenantStreamConfigResolver(null);
    });

    it('streams nothing for a tenant with no security settings row', async () => {
        const post = jest.fn();
        __setStreamPost(post);
        mockFindUnique.mockResolvedValue(null);

        streamAuditEvent(event('t-none'));
        await flushAllAuditStreams();

        expect(mockFindUnique).toHaveBeenCalledWith({
            where: { tenantId: 't-none' },
            select: { auditStreamUrl: true, auditStreamSecretEncrypted: true },
        });
        expect(post).not.toHaveBeenCalled();
        expect(mockRecordDelivery).not.toHaveBeenCalled();
    });

    it('streams nothing when a URL is stored without a signing secret', async () => {
        const post = jest.fn();
        __setStreamPost(post);
        mockFindUnique.mockResolvedValue({
            auditStreamUrl: 'https://siem.example/ingest',
            auditStreamSecretEncrypted: null,
        });

        streamAuditEvent(event('t-unsigned'));
        await flushAllAuditStreams();

        expect(post).not.toHaveBeenCalled();
        expect(mockRecordDelivery).toHaveBeenCalledWith(
            expect.objectContaining({ outcome: 'failure', status: 0, attempts: 0 }),
        );
    });

    it('streams nothing when a secret is stored without a URL', async () => {
        const post = jest.fn();
        __setStreamPost(post);
        mockFindUnique.mockResolvedValue({
            auditStreamUrl: null,
            auditStreamSecretEncrypted: 'secret',
        });

        streamAuditEvent(event('t-no-url'));
        await flushAllAuditStreams();

        expect(post).not.toHaveBeenCalled();
    });

    it('posts to the stored URL, signed with the stored secret, when both are set', async () => {
        const post = jest.fn().mockResolvedValue({ ok: true, status: 202 });
        __setStreamPost(post);
        mockFindUnique.mockResolvedValue({
            auditStreamUrl: 'https://siem.example/ingest',
            auditStreamSecretEncrypted: 'tenant-secret',
        });

        streamAuditEvent(event('t-on'));
        await flushAllAuditStreams();

        expect(post).toHaveBeenCalledTimes(1);
        const [url, body, headers] = post.mock.calls[0];
        expect(url).toBe('https://siem.example/ingest');
        expect(headers['X-Inflect-Signature']).toBe(
            `sha256=${computeHmacSha256(body, 'tenant-secret', 'hex')}`,
        );
    });

    it('a read that throws is counted, does not reach the caller, and the batch goes with the next flush', async () => {
        const post = jest.fn().mockResolvedValue({ ok: true, status: 200 });
        __setStreamPost(post);
        mockFindUnique.mockRejectedValue(new Error('db down'));

        streamAuditEvent(event('t-db-down'));
        await expect(flushAllAuditStreams()).resolves.toBeUndefined();

        expect(post).not.toHaveBeenCalled();
        expect(mockRecordDelivery).toHaveBeenCalledWith(
            expect.objectContaining({ outcome: 'failure', status: 0, attempts: 0 }),
        );

        mockFindUnique.mockResolvedValue({
            auditStreamUrl: 'https://siem.example/ingest',
            auditStreamSecretEncrypted: 'tenant-secret',
        });
        await flushAllAuditStreams();
        expect(JSON.parse(post.mock.calls[0][1]).events.map((e: { id: string }) => e.id)).toEqual(['evt-1']);
    });
});

describe('the default transport', () => {
    beforeEach(() => {
        __setStreamPost(null);
        __setTenantStreamConfigResolver(async () => ({
            url: 'https://siem.example/ingest',
            secret: 's',
        }));
    });

    it('POSTs the signed body through safeFetch and records a success', async () => {
        mockSafeFetch.mockResolvedValue(okResponse(200));

        streamAuditEvent(event('t-1'));
        await flushAllAuditStreams();

        expect(mockSafeFetch).toHaveBeenCalledTimes(1);
        const [url, init] = mockSafeFetch.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('https://siem.example/ingest');
        expect(init.method).toBe('POST');
        expect(init.signal).toBeInstanceOf(AbortSignal);
        expect(JSON.parse(init.body as string).events[0].id).toBe('evt-1');
        expect(mockRecordDelivery).toHaveBeenCalledWith(
            expect.objectContaining({ outcome: 'success', status: 200, attempts: 1 }),
        );
    });

    it('a 5xx answer from the endpoint is retried up to three attempts', async () => {
        mockSafeFetch.mockResolvedValue(okResponse(503));

        streamAuditEvent(event('t-1'));
        await flushAllAuditStreams();

        expect(mockSafeFetch).toHaveBeenCalledTimes(3);
        expect(mockRecordDelivery).toHaveBeenCalledWith(
            expect.objectContaining({ outcome: 'failure', status: 503, attempts: 3 }),
        );
    });

    it('an SSRF refusal is a 403 and is tried ONCE, never retried', async () => {
        mockSafeFetch.mockRejectedValue(new SsrfBlockedError('private address'));

        streamAuditEvent(event('t-1'));
        await flushAllAuditStreams();

        expect(mockSafeFetch).toHaveBeenCalledTimes(1);
        expect(mockRecordDelivery).toHaveBeenCalledWith(
            expect.objectContaining({ outcome: 'failure', status: 403, attempts: 1 }),
        );
    });

    it('a refused redirect is a 403 and is tried ONCE, never retried', async () => {
        mockSafeFetch.mockRejectedValue(
            new RedirectNotAllowedError(302, 'https://elsewhere.example/'),
        );

        streamAuditEvent(event('t-1'));
        await flushAllAuditStreams();

        expect(mockSafeFetch).toHaveBeenCalledTimes(1);
        expect(mockRecordDelivery).toHaveBeenCalledWith(
            expect.objectContaining({ outcome: 'failure', status: 403, attempts: 1 }),
        );
    });

    it('any other transport error is rethrown, read as status 0 and retried', async () => {
        mockSafeFetch
            .mockRejectedValueOnce(new Error('ECONNRESET'))
            .mockRejectedValueOnce('a non-Error rejection')
            .mockResolvedValueOnce(okResponse(200));

        streamAuditEvent(event('t-1'));
        await flushAllAuditStreams();

        expect(mockSafeFetch).toHaveBeenCalledTimes(3);
        expect(mockRecordDelivery).toHaveBeenCalledWith(
            expect.objectContaining({ outcome: 'success', status: 200, attempts: 3 }),
        );
    });
});

describe('the buffer-depth gauge', () => {
    it('is registered once, when the module loads', () => {
        expect(typeof bufferDepth).toBe('function');
    });

    it('counts every event still waiting, across tenants, and nothing once delivered', async () => {
        const post = jest.fn().mockResolvedValue({ ok: true, status: 200, statusText: 'OK' });
        __setTenantStreamConfigResolver(async () => ({
            url: 'https://siem.example/ingest',
            secret: 's',
        }));
        __setStreamPost(post);

        expect(bufferDepth!()).toBe(0);
        streamAuditEvent(event('tenant-a', 'evt-1'));
        streamAuditEvent(event('tenant-a', 'evt-2'));
        streamAuditEvent(event('tenant-b', 'evt-3'));
        expect(bufferDepth!()).toBe(3);

        await flushAllAuditStreams();
        expect(post).toHaveBeenCalledTimes(2);
        expect(bufferDepth!()).toBe(0);
    });
});
