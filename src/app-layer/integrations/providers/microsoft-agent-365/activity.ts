/**
 * THE ACTIVITY MICROSOFT DELIVERS WHEN SOMEBODY MESSAGES AN AGENT (Step 6b).
 *
 * Read strictly for the members Inflect acts on, and nothing else is kept.
 * Microsoft's Agent 365 notification docs give the shape: the addressed agent
 * in `recipient.agenticAppId` (its agent identity's app id, `role:
 * "agenticUser"`), the sender in `from` (`aadObjectId`, which the SDK reads),
 * the conversation, the root `serviceUrl` the reply goes back to, and an
 * Outlook email as an `emailNotification` entity carrying `htmlBody`.
 *
 * Teams and Outlook are one trigger (owner decision 2026-12-13, #6341); the
 * channel is recorded so the reply can say where it came from.
 *
 * Anything that is not a person's message (a conversation update, a typing
 * indicator, an install) is `IGNORED`: answered 200 and acted on not at all.
 *
 * @module app-layer/integrations/providers/microsoft-agent-365/activity
 */
import { z } from 'zod';

import { ENTRA_GUID_SHAPE } from '../../config-schema';
import { sanitizePlainText } from '@/lib/security/sanitize';

/** The body cap for a delivered activity. An email notification carries its HTML. */
export const MAX_ACTIVITY_BYTES = 256 * 1024;

const Guid = z.string().regex(ENTRA_GUID_SHAPE).transform((s) => s.toLowerCase());

const ActivitySchema = z
    .object({
        type: z.string().max(64),
        id: z.string().min(1).max(256).optional(),
        name: z.string().max(128).optional(),
        channelId: z.string().min(1).max(64),
        serviceUrl: z.string().url().max(512),
        text: z.string().max(MAX_ACTIVITY_BYTES).optional(),
        conversation: z.object({ id: z.string().min(1).max(1024), tenantId: z.string().max(64).optional() }).passthrough(),
        from: z
            .object({ id: z.string().max(512).optional(), aadObjectId: z.string().max(64).optional(), role: z.string().max(64).optional() })
            .passthrough(),
        recipient: z
            .object({
                id: z.string().max(512).optional(),
                agenticAppId: z.string().max(64).optional(),
                agenticUserId: z.string().max(64).optional(),
                tenantId: z.string().max(64).optional(),
                role: z.string().max(64).optional(),
            })
            .passthrough(),
        channelData: z.object({ tenant: z.object({ id: z.string().max(64) }).partial().optional() }).passthrough().optional(),
        entities: z.array(z.object({ type: z.string().max(64) }).passthrough()).max(50).optional(),
    })
    .passthrough();

export type MessageChannel = 'TEAMS' | 'OUTLOOK';

export interface AgentMessageActivity {
    readonly kind: 'MESSAGE';
    readonly activityId: string;
    readonly channelId: string;
    readonly channel: MessageChannel;
    readonly serviceUrl: string;
    readonly conversationId: string;
    /** The agent identity's app id the message is addressed to (lowercase GUID). */
    readonly recipientAppId: string;
    /** The Entra tenant the activity names, when it names exactly one (lowercase GUID). */
    readonly entraTenantId: string | null;
    /** The sender's Entra object id (lowercase GUID), or null when the activity gives none. */
    readonly senderObjectId: string | null;
    /** The message as plain text, trimmed. May be empty. */
    readonly text: string;
}

export type ActivityReading =
    | { readonly ok: true; readonly activity: AgentMessageActivity }
    | { readonly ok: true; readonly activity: { readonly kind: 'IGNORED'; readonly type: string } }
    | { readonly ok: false; readonly reason: 'NOT_JSON' | 'NOT_AN_ACTIVITY' | 'NO_RECIPIENT_AGENT' | 'NO_ACTIVITY_ID' | 'SERVICE_URL_NOT_HTTPS' };

/** The plain text of an email notification's HTML body, or null when there is none. */
function emailText(entities: ReadonlyArray<Record<string, unknown>> | undefined): string | null {
    const email = entities?.find((e) => e.type === 'emailNotification');
    if (!email) return null;
    return typeof email.htmlBody === 'string' ? sanitizePlainText(email.htmlBody) : '';
}

/**
 * The one tenant the activity names, or null when it names none or several
 * that disagree. Read from the three places Microsoft's samples carry it.
 */
function tenantOf(a: z.infer<typeof ActivitySchema>): string | null {
    const named = [a.recipient.tenantId, a.conversation.tenantId, a.channelData?.tenant?.id]
        .filter((t): t is string => typeof t === 'string' && t.length > 0)
        .map((t) => t.toLowerCase());
    const unique = [...new Set(named)];
    return unique.length === 1 && ENTRA_GUID_SHAPE.test(unique[0]) ? unique[0] : null;
}

export function readAgentActivity(body: string): ActivityReading {
    let raw: unknown;
    try {
        raw = JSON.parse(body);
    } catch {
        return { ok: false, reason: 'NOT_JSON' };
    }
    const parsed = ActivitySchema.safeParse(raw);
    if (!parsed.success) return { ok: false, reason: 'NOT_AN_ACTIVITY' };
    const a = parsed.data;
    if (a.type !== 'message') return { ok: true, activity: { kind: 'IGNORED', type: a.type } };

    const recipient = Guid.safeParse(a.recipient.agenticAppId ?? '');
    if (!recipient.success) return { ok: false, reason: 'NO_RECIPIENT_AGENT' };
    if (!a.id) return { ok: false, reason: 'NO_ACTIVITY_ID' };
    if (new URL(a.serviceUrl).protocol !== 'https:') return { ok: false, reason: 'SERVICE_URL_NOT_HTTPS' };

    const email = emailText(a.entities as ReadonlyArray<Record<string, unknown>> | undefined);
    const channel: MessageChannel = email !== null ? 'OUTLOOK' : 'TEAMS';
    const text = (email ?? sanitizePlainText(a.text ?? '')).trim();
    const sender = Guid.safeParse(a.from.aadObjectId ?? '');

    return {
        ok: true,
        activity: {
            kind: 'MESSAGE',
            activityId: a.id,
            channelId: a.channelId,
            channel,
            serviceUrl: a.serviceUrl,
            conversationId: a.conversation.id,
            recipientAppId: recipient.data,
            entraTenantId: tenantOf(a),
            senderObjectId: sender.success ? sender.data : null,
            text,
        },
    };
}
