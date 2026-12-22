/**
 * The Events API deliveries the PM module reads (Islestone module A38b;
 * Islestone's `src/lib/chat/slack/payloads.ts`, sub-phase 5.4a, same licensor),
 * parsed only after the signature verified (`acceptSlackRequest`). A shape or an
 * event not named here is ignored, never guessed at. `link_shared` joins with
 * previews (A38c). Client-free; server-only by use.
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
    event: z.object({ type: z.string().max(64), tokens: z.object({ bot: z.array(z.string().max(40)).max(100).optional() }).optional() }),
});

export type SlackEventDelivery =
    | { kind: 'url_verification'; challenge: string }
    | { kind: 'app_uninstalled' | 'tokens_revoked'; teamId: string; eventId: string; at: Date }
    | { kind: 'ignored' };

/** What a verified delivery asks. `appId` is the deployment's app: another app's event is ignored. */
export function parseSlackEvent(body: unknown, appId: string | undefined): SlackEventDelivery {
    const verification = VerificationSchema.safeParse(body);
    if (verification.success) return { kind: 'url_verification', challenge: verification.data.challenge };
    const parsed = EnvelopeSchema.safeParse(body);
    if (!parsed.success) return { kind: 'ignored' };
    const { team_id: teamId, api_app_id: ofApp, event_id: eventId, event_time: seconds, event } = parsed.data;
    if (ofApp !== undefined && ofApp !== appId) return { kind: 'ignored' };
    // Slack rounds down to the second: the whole of it counts.
    const at = new Date(seconds * 1000 + 999);
    if (event.type === 'app_uninstalled') return { kind: 'app_uninstalled', teamId, eventId, at };
    // The module holds the bot's token alone; a person's token revoked is nothing to it.
    if (event.type === 'tokens_revoked' && (event.tokens?.bot?.length ?? 0) > 0) return { kind: 'tokens_revoked', teamId, eventId, at };
    return { kind: 'ignored' };
}
