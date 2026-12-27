/**
 * Epic C.4 — outbound audit-event streaming.
 *
 * Forwards every committed audit entry to a tenant-configured stream
 * endpoint (typically a SIEM ingest endpoint — Splunk HEC, Datadog Logs,
 * an S3-backed Lambda, etc.). Three things make this safe to put in front
 * of the audit writer:
 *
 *   1. **Out-of-band.** `streamAuditEvent` enqueues the event into a
 *      per-tenant in-memory buffer and returns immediately. The
 *      audit-insert path never awaits HTTP. A thrown error inside the
 *      streamer is caught at the call site so the audit row stays
 *      committed even if streaming is broken.
 *
 *   2. **Batched + bounded.** Per-tenant buffers flush on whichever
 *      comes first: 100 events OR 5 seconds. A flush that's already in
 *      flight blocks new flushes for the same tenant — eliminates
 *      thundering-herd POSTs during burst traffic.
 *
 *   3. **HMAC-signed.** Each batch carries an `X-Inflect-Signature:
 *      sha256=<hex>` header computed over the JSON body using the
 *      tenant's HMAC secret (which the schema stores encrypted via the
 *      Epic B field-encryption manifest). The same shape the existing
 *      `verifyHmacSha256` helper expects — tenants can plug it into a
 *      receiver they wrote against any other Inflect webhook.
 *
 * Reading the settings
 * --------------------
 *   A flush runs from a timer, and a timer keeps the async context of the
 *   event that armed it: a request, a job, a sign-in with no tenant yet.
 *   The settings are therefore read in a context of the flush's own, naming
 *   the tenant the buffer belongs to; the signing secret is sealed under
 *   that tenant's key and reads as nothing anywhere else.
 *
 *   When they cannot be read, or name a URL and no secret, the batch is
 *   counted as a failed delivery, logged, and put back for a later flush.
 *   Nothing was sent, so no receiver sees an event twice. Only a tenant with
 *   no URL has its events dropped without a record: it streams nothing.
 *
 * Privacy + payload shape
 * -----------------------
 *   - Free-text `details` is dropped from the payload — that field
 *     occasionally carries PII for human-readable audit-log rendering;
 *     SIEMs should consume the structured `detailsJson`.
 *   - Actor email is NEVER included; only the opaque `userId` and the
 *     `actorType`.
 *   - IP address is included when available (from the audit row's
 *     metadata), since it's already part of the existing audit shape.
 *
 * Process model
 * -------------
 *   The buffer is per-process. In a multi-process deployment, each Node
 *   process has its own buffer, which is fine for at-least-once-per-
 *   process semantics. A future hardening pass can move the buffer to
 *   Redis if cross-process coalescing becomes necessary.
 */

import { computeHmacSha256 } from '@/app-layer/integrations/webhook-crypto';
import { safeFetch, SsrfBlockedError, RedirectNotAllowedError } from '@/app-layer/automation/webhook-safety';
import { runWithAuditContext } from '@/lib/audit-context';
import { configurationError } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { buildOutboundHeaders, computeBatchId } from '@/app-layer/events/webhook-headers';
import {
    recordAuditStreamDelivery,
    recordAuditStreamBufferOverflow,
    startAuditStreamBufferReporting,
} from '@/lib/observability/metrics';
import { env } from '@/env';

// ─── Public payload shape ──────────────────────────────────────────

export interface StreamedAuditEvent {
    /** Audit row id (cuid). Stable across replays. */
    id: string;
    /** Hash-chain hash for the row — receiver can verify chain integrity. */
    entryHash: string;
    /** Previous row's entryHash; null for the first row in the chain. */
    previousHash: string | null;
    /** Tenant the event belongs to. */
    tenantId: string;
    /** Acting principal — opaque id. Email is intentionally omitted. */
    userId: string | null;
    /** "USER" | "API_KEY" | "SYSTEM" — narrow string union, not enforced here. */
    actorType: string;
    /** e.g. "Control", "Permission", "UserSession". */
    entity: string;
    /** Identifier of the entity acted upon. */
    entityId: string;
    /** Action verb (CONTROL_CREATED, AUTHZ_DENIED, …). */
    action: string;
    /** Structured event payload — the SIEM-friendly source of truth. */
    detailsJson: unknown;
    /** Free-form metadata bag (request id, target user id, …). */
    metadataJson: unknown;
    /** Request id for correlation with logs / traces. */
    requestId: string | null;
    /** ISO timestamp when the row was committed. */
    occurredAt: string;
}

export interface AuditStreamPayload {
    /** Schema version — increment on breaking shape changes. */
    schemaVersion: 1;
    /** Tenant the entire batch belongs to (per-tenant batches). */
    tenantId: string;
    /** ISO timestamp when this batch was sent. */
    sentAt: string;
    /** Number of events in the batch. */
    count: number;
    events: StreamedAuditEvent[];
}

// ─── Configuration ─────────────────────────────────────────────────

/** Flush whenever this many events accumulate for a single tenant. */
const FLUSH_AT_COUNT = 100;
/** Flush every N ms even if FLUSH_AT_COUNT hasn't been hit. */
const FLUSH_INTERVAL_MS = 5_000;
/** HTTP timeout for an individual POST. */
const POST_TIMEOUT_MS = 10_000;
/** Hard cap on buffered events per tenant — drops oldest above this. */
const BUFFER_HARD_CAP = 1_000;
/** Longest wait between flushes while a tenant's settings cannot be read. */
const UNREADABLE_RETRY_MAX_MS = 5 * 60_000;
/** Audit-context `source` of the settings read. Not a KEK-bypass source. */
const STREAM_SOURCE = 'audit-stream';

const USER_AGENT = 'Inflect-Audit-Stream/1';
const SCHEMA_VERSION = 1;

// ─── Tenant config resolver (overridable for tests) ────────────────

export interface TenantStreamConfig {
    url: string;
    secret: string;
}

/**
 * Resolve a tenant's audit-stream config. Returns null when streaming
 * is disabled for this tenant, and throws when it is on and cannot be
 * used. Lazy-imports prisma + the tenant key-manager so a unit test can
 * stub the resolver without dragging the whole DB layer in.
 */
async function defaultResolveTenantStreamConfig(
    tenantId: string,
): Promise<TenantStreamConfig | null> {
    const { prisma } = await import('@/lib/prisma');
    const settings = await prisma.tenantSecuritySettings.findUnique({
        where: { tenantId },
        select: {
            auditStreamUrl: true,
            auditStreamSecretEncrypted: true,
        },
    });
    if (!settings?.auditStreamUrl) return null;
    // The settings page refuses a URL without a secret, so this is a secret
    // that was not read back, not a tenant that streams nothing.
    if (!settings.auditStreamSecretEncrypted) {
        throw configurationError('audit stream: a URL is set and no signing secret could be read');
    }
    // Field-encryption middleware decrypts on read, so the value here
    // is already plaintext. (See `encrypted-fields.ts` manifest.)
    return {
        url: settings.auditStreamUrl,
        secret: settings.auditStreamSecretEncrypted,
    };
}

let resolveTenantStreamConfig:
    (tenantId: string) => Promise<TenantStreamConfig | null> =
    defaultResolveTenantStreamConfig;

/**
 * Test-only seam — swap in a deterministic resolver. Production code
 * should never call this (and there's no public re-export from a
 * barrel file, so app-layer code can't reach it accidentally).
 */
export function __setTenantStreamConfigResolver(
    fn: ((tenantId: string) => Promise<TenantStreamConfig | null>) | null,
): void {
    resolveTenantStreamConfig = fn ?? defaultResolveTenantStreamConfig;
}

// ─── HTTP transport (overridable for tests) ────────────────────────

export type StreamPostFn = (
    url: string,
    body: string,
    headers: Record<string, string>,
) => Promise<{ ok: boolean; status: number; statusText?: string }>;

const defaultPost: StreamPostFn = async (url, body, headers) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), POST_TIMEOUT_MS);
    try {
        // SSRF guard: the audit-stream URL is tenant-controlled, so route it
        // through safeFetch (https-only + private/metadata block + DNS-rebinding
        // re-check + IP-pin) rather than fetching it directly.
        const res = await safeFetch(url, {
            method: 'POST',
            body,
            headers,
            signal: controller.signal,
        });
        return { ok: res.ok, status: res.status, statusText: res.statusText };
    } catch (err) {
        if (err instanceof SsrfBlockedError) {
            // Permanently unsafe destination — 403 is non-retryable so the
            // batch fails fast rather than retrying a blocked URL.
            return { ok: false, status: 403, statusText: `SSRF blocked: ${err.message}` };
        }
        if (err instanceof RedirectNotAllowedError) {
            // Same class: a CONFIGURATION error, not a transient one. Mapped to
            // 403 for the same reason — the retry loop treats 4xx as
            // non-retryable, and re-POSTing a signed batch two more times to an
            // endpoint that will redirect again is pure waste. Reported
            // distinctly from the SSRF case so the operator sees "your endpoint
            // redirects" rather than "your endpoint is forbidden".
            return { ok: false, status: 403, statusText: `Redirect refused: ${err.message}` };
        }
        throw err;
    } finally {
        clearTimeout(timer);
    }
};

let postFn: StreamPostFn = defaultPost;

export function __setStreamPost(fn: StreamPostFn | null): void {
    postFn = fn ?? defaultPost;
}

// ─── Retry helpers ─────────────────────────────────────────────────

/**
 * Returns true for status codes that warrant a retry attempt.
 * Status 0 is our synthetic "network throw" sentinel.
 */
function isRetryable(status: number): boolean {
    return status === 0 || status === 408 || status === 429 || status >= 500;
}

/**
 * Base delay (ms) between retry attempts. Tests override this to 0
 * so the retry loop runs synchronously without waiting.
 */
let _retryBaseDelayMs = 1_000;

/** Test-only seam — set to 0 to skip real-time backoff waits. */
export function __setRetryBaseDelayMs(ms: number): void {
    _retryBaseDelayMs = ms;
}

/** Restore production delay. Called in afterEach. */
export function __resetRetryBaseDelayMs(): void {
    _retryBaseDelayMs = 1_000;
}

// ─── Per-tenant buffer ─────────────────────────────────────────────

interface TenantBuffer {
    events: StreamedAuditEvent[];
    timer: NodeJS.Timeout | null;
    flushInFlight: Promise<void> | null;
    /** Flushes in a row that could not read the tenant's settings. */
    unreadable: number;
}

const buffers = new Map<string, TenantBuffer>();

function getBuffer(tenantId: string): TenantBuffer {
    let buf = buffers.get(tenantId);
    if (!buf) {
        buf = { events: [], timer: null, flushInFlight: null, unreadable: 0 };
        buffers.set(tenantId, buf);
    }
    return buf;
}

/**
 * Total events buffered across every per-tenant buffer — the source
 * for the `audit_stream.buffer.depth` observable gauge. A sustained
 * high value means delivery is not keeping up with ingestion.
 */
function totalBufferedEventCount(): number {
    let total = 0;
    for (const buf of buffers.values()) total += buf.events.length;
    return total;
}

// Register the buffer-depth gauge once, on module init. The gauge
// callback only runs at metric-scrape time, so this is cheap even
// for processes that never stream a single event.
startAuditStreamBufferReporting(totalBufferedEventCount);

// ─── Public API ────────────────────────────────────────────────────

/**
 * Enqueue an event for streaming. Returns synchronously after the
 * event is buffered. Never throws — the call site wraps this anyway,
 * but defence-in-depth so a future caller refactor can't accidentally
 * break the audit writer.
 *
 * Tenants with no webhook URL still buffer (cheap) — the flush short-
 * circuits when the resolver returns null. This matters because the
 * settings can be enabled without a process restart.
 */
export function streamAuditEvent(event: StreamedAuditEvent): void {
    if (!event.tenantId) return;
    try {
        const buf = getBuffer(event.tenantId);

        buf.events.push(event);
        shedOverflow(event.tenantId, buf);

        // Schedule the periodic flush on first event.
        scheduleFlush(event.tenantId, buf);

        // A full batch goes at once, unless the settings could not be read:
        // then every event would ask for them again.
        if (buf.events.length >= FLUSH_AT_COUNT && buf.unreadable === 0) {
            void flushTenant(event.tenantId);
        }
    } catch (err) {
        logger.warn('audit-stream enqueue failed', {
            component: 'audit-stream',
            error: err instanceof Error ? err.message : String(err),
        });
    }
}

/**
 * Hard-cap defence: drop the oldest events above the cap, each one counted.
 * The alternative (block / throw) would propagate back into the audit writer.
 */
function shedOverflow(tenantId: string, buf: TenantBuffer): void {
    const dropped = buf.events.length - BUFFER_HARD_CAP;
    if (dropped <= 0) return;
    buf.events.splice(0, dropped);
    for (let i = 0; i < dropped; i++) recordAuditStreamBufferOverflow();
    logger.warn('audit-stream buffer overflow — dropped oldest event', {
        component: 'audit-stream',
        tenantId,
        dropped,
    });
}

/**
 * Arm the periodic flush for a tenant's buffer, unless one is armed. While the
 * tenant's settings cannot be read the wait doubles, up to a bound.
 *
 * The callback clears `buf.timer` FIRST (#5247). A timer that fired while a
 * flush was in flight used to join that flush and leave `buf.timer` set,
 * already spent; every later event then saw a timer and armed none, so a
 * quiet tenant's events sat in memory until the next restart lost them.
 */
function scheduleFlush(tenantId: string, buf: TenantBuffer): void {
    if (buf.timer) return;
    buf.timer = setTimeout(() => {
        buf.timer = null;
        void flushTenant(tenantId);
    }, Math.min(FLUSH_INTERVAL_MS * 2 ** buf.unreadable, UNREADABLE_RETRY_MAX_MS));
    // Don't keep the Node event loop alive just for the flush —
    // graceful shutdown should still happen on SIGTERM.
    buf.timer.unref?.();
}

/**
 * Flush every tenant immediately. Awaits the in-flight POSTs.
 *
 * Used by:
 *   - Tests, to deterministically push a buffer without waiting 5s.
 *   - The future graceful-shutdown hook, to drain on SIGTERM.
 */
export async function flushAllAuditStreams(): Promise<void> {
    await Promise.all(
        Array.from(buffers.keys()).map(async (tenantId) => {
            await flushTenant(tenantId);
            // An in-flight flush carries only the batch it snapshotted.
            // Events buffered while it ran are sent now, not left for a
            // timer a shutdown will not wait for (#5247).
            if ((buffers.get(tenantId)?.events.length ?? 0) > 0) {
                await flushTenant(tenantId);
            }
        }),
    );
}

/**
 * Drop all buffered events without sending. Test convenience — never
 * call from app code.
 */
export function __resetAuditStreamForTests(): void {
    for (const buf of buffers.values()) {
        if (buf.timer) clearTimeout(buf.timer);
    }
    buffers.clear();
}

/**
 * Drop what waits for the given tenants and wait for a flush already under
 * way, so that nothing asks for them later. A flush reads the tenant's
 * settings; the first such read makes a missing data key, and that write is
 * audited. Test clean-up only, never app code.
 */
export async function __dropAuditStreamsForTests(tenantIds: readonly string[]): Promise<void> {
    const drop = (tenantId: string): Promise<void> | null => {
        const buf = buffers.get(tenantId);
        if (!buf) return null;
        if (buf.timer) clearTimeout(buf.timer);
        buf.timer = null;
        buf.events = [];
        return buf.flushInFlight;
    };
    await Promise.all(tenantIds.map(drop));
    // The entry of a key made meanwhile was buffered, and a flush that could
    // not read the settings puts its events back.
    tenantIds.forEach(drop);
}

// ─── Flush ─────────────────────────────────────────────────────────

async function flushTenant(tenantId: string): Promise<void> {
    const buf = buffers.get(tenantId);
    if (!buf) return;

    // Coalesce concurrent flushes so a 5s timer + a 100-event trigger
    // don't both POST the same batch.
    if (buf.flushInFlight) {
        return buf.flushInFlight;
    }

    buf.flushInFlight = (async () => {
        const startedAt = Date.now();
        let batch: StreamedAuditEvent[] = [];
        try {
            // Snapshot + clear the buffer atomically (single-threaded JS).
            // Future events accumulate against the empty buffer.
            if (buf.timer) {
                clearTimeout(buf.timer);
                buf.timer = null;
            }
            batch = buf.events;
            buf.events = [];
            if (batch.length === 0) return;

            let config: TenantStreamConfig | null;
            try {
                config = await runWithAuditContext({ tenantId, source: STREAM_SOURCE }, () =>
                    resolveTenantStreamConfig(tenantId),
                );
            } catch (err) {
                // Nothing was sent: the batch goes back in front of what
                // arrived meanwhile, and a later flush asks again.
                buf.unreadable++;
                buf.events = [...batch, ...buf.events];
                shedOverflow(tenantId, buf);
                recordUndelivered(tenantId, batch.length, startedAt, err, { kept: true });
                return;
            }
            buf.unreadable = 0;
            if (!config) {
                // Streaming disabled for this tenant — events are
                // silently dropped (still in the audit table; not lost).
                return;
            }

            await deliverBatch(tenantId, config, batch);
        } catch (err) {
            // `deliverBatch` records every outcome of a request itself, so
            // this is a batch no request could be made of.
            recordUndelivered(tenantId, batch.length, startedAt, err, { kept: false });
        } finally {
            buf.flushInFlight = null;
            // Events that arrived during the flush are not in this batch.
            // Re-arm for them, or flush now if they already fill one
            // (#5247); otherwise nothing would ever send them.
            if (buf.events.length >= FLUSH_AT_COUNT && buf.unreadable === 0) {
                void flushTenant(tenantId);
            } else if (buf.events.length > 0) {
                scheduleFlush(tenantId, buf);
            }
        }
    })();

    return buf.flushInFlight;
}

/** A batch for which no request was made: `attempts: 0`, and no HTTP status. */
function recordUndelivered(
    tenantId: string,
    count: number,
    startedAt: number,
    err: unknown,
    { kept }: { kept: boolean },
): void {
    recordAuditStreamDelivery({
        outcome: 'failure',
        status: 0,
        attempts: 0,
        durationMs: Date.now() - startedAt,
    });
    logger.warn('audit-stream flush failed', {
        component: 'audit-stream',
        tenantId,
        count,
        kept,
        error: err instanceof Error ? err.message : String(err),
    });
}

async function deliverBatch(
    tenantId: string,
    config: TenantStreamConfig,
    batch: StreamedAuditEvent[],
): Promise<void> {
    const startedAt = Date.now();
    const payload: AuditStreamPayload = {
        schemaVersion: SCHEMA_VERSION,
        tenantId,
        sentAt: new Date().toISOString(),
        count: batch.length,
        events: batch,
    };
    const body = JSON.stringify(payload);
    const signatureHex = computeHmacSha256(body, config.secret, 'hex');
    const batchId = computeBatchId({
        tenantId,
        schemaVersion: SCHEMA_VERSION,
        eventIds: batch.map((e) => e.id),
    });

    const headers = buildOutboundHeaders({
        batchId,
        signatureHex,
        userAgent: USER_AGENT,
        schemaVersion: SCHEMA_VERSION,
    });

    // Retry loop — the same batchId rides every attempt so consumer
    // SIEMs can deduplicate without any retry-aware code on their side.
    const retryEnabled = env.AUDIT_STREAM_RETRY_ENABLED !== '0';
    const maxAttempts = retryEnabled ? 3 : 1;

    let result: { ok: boolean; status: number; statusText?: string };
    try {
        result = await postFn(config.url, body, headers);
    } catch (err) {
        result = {
            ok: false,
            status: 0,
            statusText: err instanceof Error ? err.message : String(err),
        };
    }

    let attempts = 1;
    while (!result.ok && isRetryable(result.status) && attempts < maxAttempts) {
        // Linear backoff: baseDelay * attempts (1×, 2×). Tests set baseDelay to 0.
        await new Promise<void>((r) => setTimeout(r, _retryBaseDelayMs * attempts));
        try {
            result = await postFn(config.url, body, headers);
        } catch (err) {
            result = {
                ok: false,
                status: 0,
                statusText: err instanceof Error ? err.message : String(err),
            };
        }
        attempts += 1;
    }

    // One delivery-outcome record per batch — success OR failure,
    // with the attempt count (retry pressure) and wall-clock latency.
    recordAuditStreamDelivery({
        outcome: result.ok ? 'success' : 'failure',
        status: result.status,
        attempts,
        durationMs: Date.now() - startedAt,
    });

    if (!result.ok) {
        logger.warn('audit-stream POST returned non-2xx', {
            component: 'audit-stream',
            tenantId,
            batchId,
            status: result.status,
            statusText: result.statusText,
            count: batch.length,
            attempts,
        });
    } else {
        logger.info('audit-stream batch delivered', {
            component: 'audit-stream',
            tenantId,
            batchId,
            status: result.status,
            count: batch.length,
            attempts,
        });
    }
}
