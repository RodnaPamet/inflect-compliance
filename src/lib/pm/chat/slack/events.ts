/**
 * The Events API deliveries the PM module reads (Islestone module A38b;
 * Islestone's `src/lib/chat/slack/payloads.ts`, sub-phase 5.4a, same licensor),
 * parsed only after the signature verified (`acceptSlackRequest`). A shape or an
 * event not named here is ignored, never guessed at. Client-free; server-only by
 * use.
 */
import { z } from 'zod';

const VerificationSchema = z.object({ type: z.literal('url_verification'), challenge: z.string().min(1).max(256) });

const EnvelopeSchema = z.object({
    type: z.literal('event_callback'),
    team_id: z.string().regex(/^T[A-Z0-9]{2,30}$/),
    api_app_id: z.string().max(40).optional(),
    event_id: z.string().regex(/^Ev[A-Z0-9]{2,40}$/),
    /** Unix seconds. */
    event_time: z.number().int().positive().max(9_999_999_999),
    event: z.object({ type: z.string().max(64), tokens: z.object({ bot: z.array(z.string().max(40)).max(100).optional() }).optional() }).passthrough(),
});

/** A link to the product somebody posted (A38c). Typed in the composer and not sent, it is ignored. */
const LinkSharedSchema = z.object({
    type: z.literal('link_shared'),
    channel: z.string().max(40),
    user: z.string().regex(/^[UW][A-Z0-9]{2,30}$/),
    unfurl_id: z.string().min(1).max(256).optional(),
    source: z.enum(['composer', 'conversations_history']).optional(),
    message_ts: z.string().max(40).optional(),
    links: z.array(z.object({ url: z.string().max(2048) })).max(20),
});

/** Who posted which links where, and how Slack names the message again. */
export interface SharedLinks {
    slackUserId: string;
    channel: string;
    target: { unfurlId: string } | { channel: string; shareTs: string };
    urls: string[];
}

function sharedLinksOf(event: unknown): SharedLinks | null {
    const shared = LinkSharedSchema.safeParse(event).data;
    if (!shared || shared.source === 'composer') return null;
    const target = shared.unfurl_id && shared.source ? { unfurlId: shared.unfurl_id } : shared.message_ts ? { channel: shared.channel, shareTs: shared.message_ts } : null;
    return target && { slackUserId: shared.user, channel: shared.channel, target, urls: shared.links.map((l) => l.url) };
}

export type SlackEventDelivery =
    | { kind: 'url_verification'; challenge: string }
    | { kind: 'app_uninstalled' | 'tokens_revoked'; teamId: string; eventId: string; at: Date }
    | { kind: 'link_shared'; teamId: string; eventId: string; shared: SharedLinks }
    | { kind: 'ignored' };

/** What a verified delivery asks. `appId` is the deployment's app: another app's event is ignored. */
export function parseSlackEvent(body: unknown, appId: string | undefined): SlackEventDelivery {
    const verification = VerificationSchema.safeParse(body);
    if (verification.success) return { kind: 'url_verification', challenge: verification.data.challenge };
    const parsed = EnvelopeSchema.safeParse(body);
    if (!parsed.success) return { kind: 'ignored' };
    const { team_id: teamId, api_app_id: ofApp, event_id: eventId, event_time: seconds, event } = parsed.data;
    if (ofApp !== undefined && ofApp !== appId) return { kind: 'ignored' };
    if (event.type === 'link_shared') {
        const shared = sharedLinksOf(event);
        return shared ? { kind: 'link_shared', teamId, eventId, shared } : { kind: 'ignored' };
    }
    // Slack rounds down to the second: the whole of it counts.
    const at = new Date(seconds * 1000 + 999);
    if (event.type === 'app_uninstalled') return { kind: 'app_uninstalled', teamId, eventId, at };
    // The module holds the bot's token alone; a person's token revoked is nothing to it.
    if (event.type === 'tokens_revoked' && (event.tokens?.bot?.length ?? 0) > 0) return { kind: 'tokens_revoked', teamId, eventId, at };
    return { kind: 'ignored' };
}
