/**
 * The PM module's change-notice channels and its one publish function
 * (Islestone; module map, F2; Islestone's owner decisions 360, 427 and 428).
 *
 * A change notice is a content-free hint the module publishes after a commit:
 * which work item, project, page or person changed, never what it now says
 * (`./notice-schema.ts` is strict). It is a HINT: a stream's client re-reads
 * through the normal authorised API, and a lost notice is caught by the
 * stream's periodic re-check or a revalidation.
 *
 * One channel per workspace (`pmNoticeChannel`: `pm:notices:<tenantId>`),
 * Redis pub/sub, at most once. Its prefix is the module's own, so nothing
 * else on the Redis instance shares it.
 *
 * `publishChangeNotices` is the ONE publish function, and only the collector
 * (`./collector.ts`) calls it: writers record notices into their
 * transaction's collector, which publishes after the commit, so a rolled-back
 * write never notifies (`tests/guards/pm-change-notice-seams.test.ts`). It
 * never throws, because the write it follows has already committed.
 *
 * Server-only. Copied from Islestone (`src/lib/collab/notices.ts`), same
 * licensor; the channel prefix is the module's.
 */
import { getRedis } from '@/lib/redis';
import { logger } from '@/lib/observability/logger';

import { ChangeNoticeSchema, NoticeId, type ChangeNotice } from './notice-schema';

const CHANNEL_PREFIX = 'pm:notices:';
/** The pattern a subscriber listens on: every workspace's channel. */
export const PM_NOTICE_CHANNEL_PATTERN = `${CHANNEL_PREFIX}*`;

/** At most this many notices per call; a larger change is caught by the re-check and the revalidations. */
export const NOTICE_BATCH_MAX = 2_000;

/** A workspace's channel. */
export function pmNoticeChannel(tenantId: string): string {
    if (!NoticeId.safeParse(tenantId).success) throw new Error('pmNoticeChannel: not a workspace id');
    return `${CHANNEL_PREFIX}${tenantId}`;
}

/** The workspace a channel names, or `null`. */
export function tenantOfPmChannel(channel: string): string | null {
    if (!channel.startsWith(CHANNEL_PREFIX)) return null;
    const tenantId = channel.slice(CHANNEL_PREFIX.length);
    return NoticeId.safeParse(tenantId).success ? tenantId : null;
}

/**
 * Publish notices on the workspace's channel, after the commit. Every notice
 * is checked against the strict schema first; a notice that does not parse is
 * a programming error and throws before anything is sent. A Redis failure is
 * logged and swallowed; the answer says whether the notices were sent.
 */
export async function publishChangeNotices(tenantId: string, notices: readonly ChangeNotice[]): Promise<boolean> {
    if (notices.length === 0) return true;
    const channel = pmNoticeChannel(tenantId);
    const messages = notices.slice(0, NOTICE_BATCH_MAX).map((n) => JSON.stringify(ChangeNoticeSchema.parse(n)));
    const redis = getRedis();
    if (!redis) return false;
    try {
        const pipeline = redis.pipeline();
        for (const message of messages) pipeline.publish(channel, message);
        await pipeline.exec();
    } catch (err) {
        logger.warn('PM change notices not published; the re-check and the revalidations catch up', {
            component: 'pm-change-notices',
            count: messages.length,
            error: err instanceof Error ? err.message : String(err),
        });
        return false;
    }
    return true;
}
