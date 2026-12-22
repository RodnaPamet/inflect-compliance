/**
 * Settings, Files (Islestone module A31a; Islestone's `file-settings.ts`,
 * sub-phase 4.4a, same licensor; its owner decision 453).
 *
 *   - The limits (NULL: the deployment's ceiling) and the switch, read under
 *     `pm_admin.view` with the ceilings and the limits in force.
 *   - Changed under `pm_admin.manage`: each limit at or below the ceiling read
 *     now, the per-file one within the total, `If-Match` the version read;
 *     audited `FILE_SETTINGS_CHANGED` with the fields before and after. Nothing
 *     stored changes: a lower limit refuses new uploads only.
 *   - The usage (`pm_admin.view`): stored and reserved bytes, and whether this
 *     deployment has a store and a scanner.
 */
import { logEvent } from '@/app-layer/events/audit';
import { assertCanManageFileSettings, assertCanReadFileSettings } from '@/app-layer/policies/pm/file';
import { FileRepository, type FileSettingsRow } from '@/app-layer/repositories/pm/FileRepository';
import type { FileSettingsInput } from '@/app-layer/schemas/pm/file.schemas';
import type { RequestContext } from '@/app-layer/types';
import { env } from '@/env';
import { badRequest, ConflictError } from '@/lib/errors/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { fileCeilings } from '@/lib/pm/files/config';
import { effectiveLimits, limitsRefusal } from '@/lib/pm/files/limits';
import { configuredFileStore } from '@/lib/pm/files/storage';
import type { FileSettingsData, FileUsageData } from '@/lib/pm/files/types';

type Values = Omit<FileSettingsRow, 'version'>;
const DEFAULTS: Values = { maxFileBytes: null, maxWorkspaceBytes: null, attachmentsOn: true };

const REFUSALS = {
    LIMIT_NOT_POSITIVE: () => badRequest('A limit is at least one byte.', { reason: 'LIMIT_NOT_POSITIVE' }),
    FILE_LIMIT_ABOVE_CEILING: () => badRequest('The per-file limit is above what this deployment allows.', { reason: 'FILE_LIMIT_ABOVE_CEILING' }),
    WORKSPACE_LIMIT_ABOVE_CEILING: () => badRequest('The workspace total is above what this deployment allows.', { reason: 'WORKSPACE_LIMIT_ABOVE_CEILING' }),
    FILE_LIMIT_ABOVE_WORKSPACE_LIMIT: () => badRequest('The per-file limit is above the workspace total.', { reason: 'FILE_LIMIT_ABOVE_WORKSPACE_LIMIT' }),
} as const;

const numberOf = (bytes: bigint | null) => (bytes === null ? null : Number(bytes));
const plain = (v: Values) => ({ maxFileBytes: numberOf(v.maxFileBytes), maxWorkspaceBytes: numberOf(v.maxWorkspaceBytes), attachmentsOn: v.attachmentsOn });

function toData(row: FileSettingsRow | null): FileSettingsData {
    const ceilings = fileCeilings();
    const effective = effectiveLimits(ceilings, row);
    return {
        ...plain(row ?? DEFAULTS),
        version: row?.version ?? 0,
        ceilings: { maxFileBytes: Number(ceilings.maxFileBytes), maxWorkspaceBytes: Number(ceilings.maxWorkspaceBytes) },
        effective: { maxFileBytes: Number(effective.maxFileBytes), maxWorkspaceBytes: Number(effective.maxWorkspaceBytes) },
    };
}

export async function getFileSettings(ctx: RequestContext): Promise<FileSettingsData> {
    await assertCanReadFileSettings(ctx);
    return toData(await runInPmReadContext(ctx, (db) => FileRepository.settings(db, ctx)));
}

export async function setFileSettings(ctx: RequestContext, input: FileSettingsInput, expectedVersion?: number): Promise<FileSettingsData> {
    await assertCanManageFileSettings(ctx);
    const bytes = (n: number | null) => (n === null ? null : BigInt(n));
    const next: Values = { maxFileBytes: bytes(input.maxFileBytes), maxWorkspaceBytes: bytes(input.maxWorkspaceBytes), attachmentsOn: input.attachmentsOn };
    const refusal = limitsRefusal(fileCeilings(), next);
    if (refusal) throw REFUSALS[refusal]();
    return runInPmContext(ctx, async (db) => {
        // The counter's lock serialises the changes of one workspace, its first one included, which has no row to lock.
        await FileRepository.lockUsage(db, ctx);
        const before = await FileRepository.settings(db, ctx);
        const moved = () => new ConflictError('This changed since you read it.', { reason: 'VERSION_CONFLICT', current: toData(before) });
        if (expectedVersion !== undefined && expectedVersion !== (before?.version ?? 0)) throw moved();
        if (!before) await FileRepository.createSettings(db, ctx, next);
        else if ((await FileRepository.updateSettings(db, ctx, before.version, next)) !== 1) throw moved();
        const [was, is] = [plain(before ?? DEFAULTS), plain(next)];
        await logEvent(db, ctx, {
            action: 'FILE_SETTINGS_CHANGED',
            entityType: 'TenantFileSettings',
            entityId: ctx.tenantId,
            details: 'File settings changed',
            detailsJson: {
                category: 'entity_lifecycle',
                entityName: 'TenantFileSettings',
                operation: before ? 'updated' : 'created',
                changedFields: (Object.keys(is) as Array<keyof typeof is>).filter((k) => was[k] !== is[k]),
                before: was,
                after: is,
            },
        });
        return toData({ ...next, version: before ? before.version + 1 : 1 });
    });
}

export async function getFileUsage(ctx: RequestContext): Promise<FileUsageData> {
    await assertCanReadFileSettings(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const usage = await FileRepository.usage(db, ctx);
        const effective = effectiveLimits(fileCeilings(), await FileRepository.settings(db, ctx));
        return {
            byteCount: Number(usage.byteCount),
            reservedByteCount: Number(usage.reservedByteCount),
            maxWorkspaceBytes: Number(effective.maxWorkspaceBytes),
            storageConfigured: configuredFileStore() !== null,
            scannerConfigured: Boolean(env.CLAMAV_HOST),
        };
    });
}
