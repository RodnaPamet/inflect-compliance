/**
 * WHAT AN OWNER ALLOWS THE ASSISTANT TO DO.
 *
 * Two switches on the workspace: charts and files in answers (on), and personal
 * instructions (off). They decide only whether a thing is offered. What a person
 * writes stays theirs: the owner turns the feature on or off and never reads it
 * (`usecases/assistant-profile.ts`).
 *
 * THE ONLY WRITER of the two columns on `TenantSecuritySettings`, by an owner in
 * their own session. Off takes effect with the next question, and deletes
 * nothing: instructions already written wait, unsent, until it is on again.
 */
import { runInTenantContext } from '@/lib/db-context';
import { forbidden } from '@/lib/errors/types';
import type { RequestContext } from '../types';
import { logEvent } from '../events/audit';
import { assertActingAsPerson } from '../policies/person-only.policies';

/** Each switch, and the column it is stored in. */
export const ASSISTANT_SETTING_COLUMN = {
    attachments: 'assistantAttachmentsEnabled',
    instructions: 'assistantInstructionsEnabled',
} as const;

export type AssistantSettingKey = keyof typeof ASSISTANT_SETTING_COLUMN;
export type AssistantSettings = Readonly<Record<AssistantSettingKey, boolean>>;

export const ASSISTANT_SETTING_KEYS = Object.keys(ASSISTANT_SETTING_COLUMN) as AssistantSettingKey[];

/** What a workspace with no settings row has. Equal to the column defaults, which a unit test reads. */
export const ASSISTANT_SETTINGS_DEFAULTS: AssistantSettings = { attachments: true, instructions: false };

export const ASSISTANT_SETTINGS_SELECT = { assistantAttachmentsEnabled: true, assistantInstructionsEnabled: true } as const satisfies Record<
    (typeof ASSISTANT_SETTING_COLUMN)[AssistantSettingKey],
    true
>;

export function assistantSettingsFrom(row: Readonly<Record<string, unknown>> | null | undefined): AssistantSettings {
    return Object.fromEntries(
        ASSISTANT_SETTING_KEYS.map((key) => {
            const stored = row?.[ASSISTANT_SETTING_COLUMN[key]];
            return [key, typeof stored === 'boolean' ? stored : ASSISTANT_SETTINGS_DEFAULTS[key]];
        }),
    ) as Record<AssistantSettingKey, boolean>;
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

/** Move the switches named in `patch`. One that already stands so is neither written nor audited. */
export async function setAssistantSettings(ctx: RequestContext, patch: Partial<AssistantSettings>): Promise<AssistantSettings> {
    assertOwnerPerson(ctx);
    return runInTenantContext(ctx, async (db) => {
        const where = { tenantId: ctx.tenantId };
        const before = assistantSettingsFrom(await db.tenantSecuritySettings.findUnique({ where, select: ASSISTANT_SETTINGS_SELECT }));
        const changed = ASSISTANT_SETTING_KEYS.filter((key) => patch[key] !== undefined && patch[key] !== before[key]);
        if (changed.length === 0) return before;

        const columns = Object.fromEntries(changed.map((key) => [ASSISTANT_SETTING_COLUMN[key], patch[key] as boolean]));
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
