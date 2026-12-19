/**
 * The PM module's one Redis subscriber per process (Islestone; module map,
 * F2d): a pattern subscription to every workspace's channel
 * (`pm:notices:*`), each message parsed by the strict schema; anything that
 * is not exactly a notice is dropped. Delivery is at most once: a message
 * published while the connection was down is lost, and `onReconnect` tells
 * the streams their notices may have gaps.
 *
 * Server-only. Copied from Islestone (`src/lib/live/notice-subscriber.ts`),
 * same licensor; the channel is the module's.
 */
import Redis from 'ioredis';

import { logger } from '@/lib/observability/logger';
import { parseChangeNotice, type ChangeNotice } from './notice-schema';
import { PM_NOTICE_CHANNEL_PATTERN, tenantOfPmChannel } from './publish';

export interface NoticeSubscription {
    /** Resolves once the subscription is in place. */
    ready: Promise<void>;
    close(): Promise<void>;
}

export interface NoticeSubscriptionOptions {
    /** The connection's name in `CLIENT LIST` (`inflect-pm-notices` for the app). */
    connectionName: string;
    /** The component its log lines name. */
    component: string;
    /** After the connection came back: whatever was published meanwhile was lost. */
    onReconnect?: () => void;
}

export function subscribeToChangeNotices(
    redisUrl: string,
    onNotice: (tenantId: string, notice: ChangeNotice) => void,
    opts: NoticeSubscriptionOptions = { connectionName: 'inflect-pm-notices', component: 'pm-live' },
): NoticeSubscription {
    const redis = new Redis(redisUrl, {
        maxRetriesPerRequest: null,
        enableReadyCheck: true,
        connectTimeout: 10_000,
        connectionName: opts.connectionName,
        // RESP2, as every ioredis client here: ioredis 6 defaults to RESP3,
        // which changes the replies a subscriber reads
        // (tests/guards/ioredis-resp2-protocol.test.ts).
        protocol: 2,
        retryStrategy: (times: number) => Math.min(times * 100, 5_000),
    });
    let readyCount = 0;
    redis.on('ready', () => {
        readyCount += 1;
        if (readyCount > 1) opts.onReconnect?.();
    });
    redis.on('error', (err) => {
        logger.warn('PM change-notice subscription error; delivery is at most once', { component: opts.component, error: err.message });
    });
    redis.on('pmessage', (_pattern: string, channel: string, message: string) => {
        const tenantId = tenantOfPmChannel(channel);
        const notice = tenantId ? parseChangeNotice(message) : null;
        if (tenantId && notice) onNotice(tenantId, notice);
    });
    const ready = redis.psubscribe(PM_NOTICE_CHANNEL_PATTERN).then(() => undefined);
    return {
        ready,
        async close() {
            try {
                await redis.quit();
            } catch {
                redis.disconnect();
            }
        },
    };
}
