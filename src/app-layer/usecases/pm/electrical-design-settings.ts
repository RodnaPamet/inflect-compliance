/**
 * Settings, Electrical design (Islestone module A34b; Islestone's
 * `src/app-layer/usecases/electrical-design-settings.ts`, sub-phase 4.6a, same
 * licensor; its owner decision 411; its `docs/electrical.md`, "The setting").
 * The only module that writes `TenantElectricalDesignSettings`.
 *
 *   - **Read** (`pm_admin.view`): whether the setting is on, and its version.
 *   - **Change** (`pm_admin.manage`): on or off; `If-Match` the version read
 *     (409 `VERSION_CONFLICT`; `0` while no row is saved); audited
 *     `ELECTRICAL_DESIGN_SETTINGS_CHANGED` with the value before and after.
 *     Nothing stored changes: the setting decides what is offered, never what
 *     a stored drawing keeps or shows (decision 411).
 */
import { logEvent } from '@/app-layer/events/audit';
import { assertCanManageElectricalDesignSettings, assertCanReadElectricalDesignSettings } from '@/app-layer/policies/pm/electrical';
import { assertCanReadPages } from '@/app-layer/policies/pm/page';
import { ElectricalDesignSettingsRepository, type ElectricalDesignSettingsRow } from '@/app-layer/repositories/pm/ElectricalDesignSettingsRepository';
import type { RequestContext } from '@/app-layer/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import type { ElectricalDesignSettingsData } from '@/lib/pm/electrical/types';
import { ConflictError } from '@/lib/errors/types';
import type { ElectricalDesignSettingsInput } from '@/app-layer/schemas/pm/electrical.schemas';

function toData(row: ElectricalDesignSettingsRow | null): ElectricalDesignSettingsData {
    return { enabled: row?.enabled === true, version: row?.version ?? 0 };
}

export async function getElectricalDesignSettings(ctx: RequestContext): Promise<ElectricalDesignSettingsData> {
    await assertCanReadElectricalDesignSettings(ctx);
    return toData(await runInPmReadContext(ctx, (db) => ElectricalDesignSettingsRepository.get(db, ctx)));
}

/**
 * Is electrical design offered in this workspace? What a page view asks to offer
 * the kind and the tools: whoever reads pages may be told, without the setting's
 * own `pm_admin.view`.
 */
export async function isElectricalDesignOn(ctx: RequestContext): Promise<boolean> {
    await assertCanReadPages(ctx);
    return runInPmReadContext(ctx, (db) => ElectricalDesignSettingsRepository.enabled(db, ctx));
}

export async function setElectricalDesignSettings(
    ctx: RequestContext,
    input: ElectricalDesignSettingsInput,
    expectedVersion?: number,
): Promise<ElectricalDesignSettingsData> {
    await assertCanManageElectricalDesignSettings(ctx);
    return runInPmContext(ctx, async (db) => {
        await ElectricalDesignSettingsRepository.lock(db, ctx);
        const before = await ElectricalDesignSettingsRepository.get(db, ctx);
        const beforeVersion = before?.version ?? 0;
        if (expectedVersion !== undefined && expectedVersion !== beforeVersion) {
            throw new ConflictError('This changed since you read it.', { reason: 'VERSION_CONFLICT', current: toData(before) });
        }
        let after: ElectricalDesignSettingsRow;
        if (!before) {
            after = await ElectricalDesignSettingsRepository.create(db, ctx, input.enabled);
        } else {
            const count = await ElectricalDesignSettingsRepository.updateVersioned(db, ctx, before.version, input.enabled);
            if (count !== 1) throw new ConflictError('This changed since you read it.', { reason: 'VERSION_CONFLICT', current: toData(before) });
            after = { enabled: input.enabled, version: before.version + 1 };
        }
        const wasOn = before?.enabled === true;
        await logEvent(db, ctx, {
            action: 'ELECTRICAL_DESIGN_SETTINGS_CHANGED',
            entityType: 'TenantElectricalDesignSettings',
            entityId: ctx.tenantId,
            details: input.enabled ? 'Electrical design turned on' : 'Electrical design turned off',
            detailsJson: {
                category: 'entity_lifecycle',
                entityName: 'TenantElectricalDesignSettings',
                operation: before ? 'updated' : 'created',
                changedFields: wasOn !== input.enabled ? ['enabled'] : [],
                before: { enabled: wasOn },
                after: { enabled: input.enabled },
            },
        });
        return toData(after);
    });
}
