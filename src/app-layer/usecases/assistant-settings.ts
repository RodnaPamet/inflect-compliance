/**
 * WHAT AN OWNER ALLOWS THE ASSISTANT TO DO.
 *
 * Four switches on the workspace: charts and files in answers (on), personal
 * instructions, saved chats and memory (off). They decide only whether a thing is
 * offered. What a person writes stays theirs: the owner turns the feature on or
 * off and never reads it (`usecases/assistant-profile.ts`, `assistant-chats.ts`,
 * `assistant-memory.ts`).
 *
 * THE ONLY WRITER of these columns on `TenantSecuritySettings`, by an owner in
 * their own session. Off takes effect with the next question, and deletes
 * nothing: instructions and memories wait, unsent, until it is on again, and
 * chats already saved stay with their person until they expire. How long a chat
 * is kept does delete: the daily sweep reads it, so a shorter period removes
 * everybody's older chats the next night.
 */
import { CHAT_KEEP_DAYS, type ChatKeepDays } from '@/app-layer/ai/assistant/limits';
import { runInTenantContext } from '@/lib/db-context';
import { forbidden } from '@/lib/errors/types';
import type { RequestContext } from '../types';
import { logEvent } from '../events/audit';
import { assertActingAsPerson } from '../policies/person-only.policies';

/** Each switch, and the column it is stored in. */
export const ASSISTANT_SETTING_COLUMN = {
    attachments: 'assistantAttachmentsEnabled',
    instructions: 'assistantInstructionsEnabled',
    chats: 'assistantChatsEnabled',
    chatKeepDays: 'assistantChatKeepDays',
    memory: 'assistantMemoryEnabled',
} as const;

export type AssistantSettingKey = keyof typeof ASSISTANT_SETTING_COLUMN;
export interface AssistantSettings {
    readonly attachments: boolean;
    readonly instructions: boolean;
    readonly chats: boolean;
    /** Days a saved chat is kept after its last turn. */
    readonly chatKeepDays: ChatKeepDays;
    readonly memory: boolean;
}

export const ASSISTANT_SETTING_KEYS = Object.keys(ASSISTANT_SETTING_COLUMN) as AssistantSettingKey[];

/** What a workspace with no settings row has. Equal to the column defaults, which a unit test reads. */
export const ASSISTANT_SETTINGS_DEFAULTS: AssistantSettings = { attachments: true, instructions: false, chats: false, chatKeepDays: 90, memory: false };

export const ASSISTANT_SETTINGS_SELECT = {
    assistantAttachmentsEnabled: true,
    assistantInstructionsEnabled: true,
    assistantChatsEnabled: true,
    assistantChatKeepDays: true,
    assistantMemoryEnabled: true,
} as const satisfies Record<(typeof ASSISTANT_SETTING_COLUMN)[AssistantSettingKey], true>;

const isSetting = (key: AssistantSettingKey, value: unknown): boolean =>
    key === 'chatKeepDays' ? (CHAT_KEEP_DAYS as readonly unknown[]).includes(value) : typeof value === 'boolean';

export function assistantSettingsFrom(row: Readonly<Record<string, unknown>> | null | undefined): AssistantSettings {
    return Object.fromEntries(
        ASSISTANT_SETTING_KEYS.map((key) => {
            const stored = row?.[ASSISTANT_SETTING_COLUMN[key]];
            return [key, isSetting(key, stored) ? stored : ASSISTANT_SETTINGS_DEFAULTS[key]];
        }),
    ) as unknown as AssistantSettings;
}

function assertOwnerPerson(ctx: RequestContext): void {
    if (!ctx.appPermissions?.admin?.tenant_lifecycle) {
        throw forbidden('Only an owner can view or change what the assistant may do.', { reason: 'ASSISTANT_SETTINGS_IS_OWNER_TIER' });
    }
    assertActingAsPerson(ctx, 'Changing what the assistant may do');
}

/** The switches, for the owner's admin section. */
export async function getAssistantSettings(ctx: RequestContext): Promise<AssistantSettings> {
    assertOwnerPerson(ctx);
    return runInTenantContext(ctx, async (db) =>
        assistantSettingsFrom(await db.tenantSecuritySettings.findUnique({ where: { tenantId: ctx.tenantId }, select: ASSISTANT_SETTINGS_SELECT })),
    );
}

/** Move what `patch` names. One that already stands so is neither written nor audited. */
export async function setAssistantSettings(ctx: RequestContext, patch: Partial<AssistantSettings>): Promise<AssistantSettings> {
    assertOwnerPerson(ctx);
    return runInTenantContext(ctx, async (db) => {
        const where = { tenantId: ctx.tenantId };
        const before = assistantSettingsFrom(await db.tenantSecuritySettings.findUnique({ where, select: ASSISTANT_SETTINGS_SELECT }));
        const changed = ASSISTANT_SETTING_KEYS.filter((key) => patch[key] !== undefined && patch[key] !== before[key]);
        if (changed.length === 0) return before;

        const columns = Object.fromEntries(changed.map((key) => [ASSISTANT_SETTING_COLUMN[key], patch[key]]));
        const row = await db.tenantSecuritySettings.upsert({ where, create: { ...where, ...columns }, update: columns, select: ASSISTANT_SETTINGS_SELECT });
        await logEvent(db, ctx, {
            action: 'ASSISTANT_SETTINGS_CHANGED',
            entityType: 'Tenant',
            entityId: ctx.tenantId,
            details: 'What the assistant may do was changed',
            detailsJson: { category: 'status_change', operation: 'update', summary: 'What the assistant may do was changed' },
            metadata: { switches: Object.fromEntries(changed.map((key) => [key, { from: before[key], to: patch[key] }])) },
        });
        return assistantSettingsFrom(row);
    });
}
