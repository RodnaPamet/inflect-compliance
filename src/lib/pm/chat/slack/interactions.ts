/**
 * What a person does in Slack, as the PM module reads it (Islestone module A38c;
 * Islestone's `src/lib/chat/slack/payloads.ts`, sub-phase 5.4a, same licensor):
 * "Create work item" on a message's menu, the form's submit and its project
 * choices, and `/islestone`. Parsed only after the signature verified
 * (`acceptSlackRequest`), over exactly the fields used; a shape not named here is
 * ignored, never guessed at. Pure.
 */
import { z } from 'zod';

const TEAM_ID = z.string().regex(/^T[A-Z0-9]{2,30}$/);
const USER_ID = z.string().regex(/^[UW][A-Z0-9]{2,30}$/);
const BY = { team: z.object({ id: TEAM_ID }), user: z.object({ id: USER_ID }) };

const MessageShortcutSchema = z.object({
    type: z.literal('message_action'),
    callback_id: z.string().max(255),
    trigger_id: z.string().min(1).max(255),
    response_url: z.string().max(512).optional(),
    ...BY,
    channel: z.object({ id: z.string().regex(/^[CDG][A-Z0-9]{2,30}$/) }),
    message: z.object({ ts: z.string().regex(/^[0-9]{1,12}\.[0-9]{1,8}$/), text: z.string().max(40_000).optional() }),
});

const FieldSchema = z.object({
    value: z.string().max(4000).nullable().optional(),
    selected_option: z.object({ value: z.string().max(150) }).nullable().optional(),
});

const ViewSubmissionSchema = z.object({
    type: z.literal('view_submission'),
    ...BY,
    view: z.object({
        callback_id: z.string().max(255),
        private_metadata: z.string().max(3000).optional(),
        state: z.object({ values: z.record(z.string().max(255), z.record(z.string().max(255), FieldSchema)) }),
    }),
});

const OptionsLoadSchema = z.object({ type: z.literal('block_suggestion'), ...BY, action_id: z.string().max(255), value: z.string().max(200) });

const SlashCommandSchema = z.object({
    team_id: TEAM_ID,
    user_id: USER_ID,
    text: z.string().max(4000).default(''),
    trigger_id: z.string().min(1).max(255),
    /** Where it was typed: a channel, or a direct message, which is none (A38e). */
    channel_id: z.string().max(64).default(''),
});

export type MessageShortcut = z.infer<typeof MessageShortcutSchema>;
export type ViewSubmission = z.infer<typeof ViewSubmissionSchema>;
export type OptionsLoad = z.infer<typeof OptionsLoadSchema>;
export type SlashCommand = z.infer<typeof SlashCommandSchema>;

/** The JSON an interaction's form carries in its one field, or null. */
function interactionOf(form: unknown): unknown {
    const raw = (form as { payload?: unknown } | null)?.payload;
    if (typeof raw !== 'string') return null;
    try {
        return JSON.parse(raw) as unknown;
    } catch {
        return null;
    }
}

export type SlackInteraction = { kind: 'message_shortcut'; payload: MessageShortcut } | { kind: 'view_submission'; payload: ViewSubmission } | { kind: 'ignored' };

export function parseSlackInteraction(form: unknown): SlackInteraction {
    const body = interactionOf(form);
    const shortcut = MessageShortcutSchema.safeParse(body);
    if (shortcut.success) return { kind: 'message_shortcut', payload: shortcut.data };
    const submission = ViewSubmissionSchema.safeParse(body);
    return submission.success ? { kind: 'view_submission', payload: submission.data } : { kind: 'ignored' };
}

export function parseOptionsLoad(form: unknown): OptionsLoad | null {
    return OptionsLoadSchema.safeParse(interactionOf(form)).data ?? null;
}

export function parseSlashCommand(form: unknown): SlashCommand | null {
    return SlashCommandSchema.safeParse(form).data ?? null;
}

/** `/islestone`'s words: `new <title>`, `link`, `channel add` and `channel remove` (A38e), and help for anything else. */
export type SlashIntent = { word: 'new'; title: string } | { word: 'link' | 'channelAdd' | 'channelRemove' | 'help' };

export function slashIntent(text: string): SlashIntent {
    const trimmed = text.trim();
    const [first = '', ...rest] = trimmed.split(/\s+/);
    if (first.toLowerCase() === 'new') return { word: 'new', title: trimmed.slice(first.length).trim() };
    const words: Record<string, 'link' | 'channelAdd' | 'channelRemove'> = { link: 'link', 'channel add': 'channelAdd', 'channel remove': 'channelRemove' };
    return { word: words[[first, ...rest].join(' ').toLowerCase()] ?? 'help' };
}
