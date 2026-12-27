'use client';

/**
 * The PM module's settings → Files (Islestone module A31c; Islestone's
 * `components/settings/FileSettings.tsx`, sub-phase 4.4a, same licensor; its
 * owner decision 453): the storage used against the workspace's total, the two
 * limits (each empty for the deployment's own, never above it) and the
 * workspace's switch, which stops new uploads and hides nothing. A change goes
 * with the version it was made on. Whether the person may change them and
 * whether the deployment opened attachments are asked on the server; closed,
 * the page says so and reads nothing.
 */
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { useSWRConfig } from 'swr';

import { DashboardLayout } from '@/components/layout/DashboardLayout';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { formatBytes } from '@/lib/format-bytes';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { pmSend } from '@/lib/pm/data/api-client';
import type { FileSettingsData, FileUsageData } from '@/lib/pm/files/types';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { Card } from '@inflect/ui/components/ui/card';
import { Heading } from '@inflect/ui/components/ui/typography';

import { refusalText } from './settings-data';
import { WhoMayChange } from './WhoMayChange';

const PATHS = { settings: '/pm/file-settings', usage: '/pm/file-usage' } as const;
const MB = 1_048_576;

type Values = Pick<FileSettingsData, 'maxFileBytes' | 'maxWorkspaceBytes' | 'attachmentsOn'>;

/** A limit typed in megabytes: empty is `null`, the deployment's own; anything else is a whole number of at least one, or `undefined`. */
export function parseMegabytes(raw: string): number | null | undefined {
    const text = raw.trim();
    if (text === '') return null;
    return /^[1-9]\d{0,8}$/.test(text) ? Number(text) * MB : undefined;
}

export function FileSettings({ canManage, open, back }: { /** `pm_admin.manage`. */ canManage: boolean; /** The deployment's switch, `PM_FILES`. */ open: boolean; back?: PageHeaderBack }) {
    const t = useTranslations('modules.pm.settings.files');
    const locale = useLocale();
    const toast = useToast();
    const apiUrl = useTenantApiUrl();
    const { mutate } = useSWRConfig();
    const settings = useTenantSWR<FileSettingsData>(open ? PATHS.settings : null);
    const usage = useTenantSWR<FileUsageData>(open ? PATHS.usage : null);
    const [busy, setBusy] = useState(false);
    const { data } = settings;
    const size = (bytes: number) => formatBytes(bytes, locale);

    /** Save the settings with `change`; whether they were taken. */
    const save = async (change: Partial<Values>) => {
        if (!data) return false;
        setBusy(true);
        try {
            const { maxFileBytes, maxWorkspaceBytes, attachmentsOn } = data;
            await pmSend('PUT', apiUrl(PATHS.settings), { maxFileBytes, maxWorkspaceBytes, attachmentsOn, ...change }, data.version > 0 ? { ifMatch: data.version } : {});
            toast.success(t('saved'));
            return true;
        } catch (err) {
            toast.error(refusalText(err, t('failed')));
            return false;
        } finally {
            await Promise.all([mutate(apiUrl(PATHS.settings)), mutate(apiUrl(PATHS.usage))]);
            setBusy(false);
        }
    };

    return (
        <DashboardLayout header={{ title: t('title'), description: t('description'), back }} data-testid="pm-file-settings">
            {!open && <p className="text-sm text-content-muted">{t('closed')}</p>}
            {open && !canManage && <WhoMayChange>{t('readOnly')}</WhoMayChange>}
            {(settings.error || usage.error) && (
                <p role="alert" className="text-sm text-content-error">
                    {t('loadFailed')}
                </p>
            )}
            {usage.data && (
                <Card as="section" aria-labelledby="pm-files-usage" className="space-y-tight">
                    <Heading level={2} id="pm-files-usage">
                        {t('usage')}
                    </Heading>
                    <p className="text-sm">{t('usageLine', { used: size(usage.data.byteCount), total: size(usage.data.maxWorkspaceBytes) })}</p>
                    {usage.data.reservedByteCount > 0 && <p className="text-xs text-content-muted">{t('reservedLine', { reserved: size(usage.data.reservedByteCount) })}</p>}
                    {!usage.data.storageConfigured ? (
                        <p className="text-sm text-content-muted">{t('storageMissing')}</p>
                    ) : (
                        !usage.data.scannerConfigured && <p className="text-sm text-content-muted">{t('scannerMissing')}</p>
                    )}
                </Card>
            )}
            {data && <Limits settings={data} disabled={!canManage || busy} canManage={canManage} size={size} onSave={save} />}
            {data && (
                <Card as="section" aria-labelledby="pm-files-switch" className="space-y-default">
                    <Heading level={2} id="pm-files-switch">
                        {t('switch')}
                    </Heading>
                    <div className="flex items-start justify-between gap-default">
                        <div>
                            <p className="text-sm font-medium text-content-emphasis">{t('attachmentsOn')}</p>
                            <p className="text-xs text-content-muted">{t('attachmentsOnHint')}</p>
                        </div>
                        <Switch id="pm-files-attachments-on" checked={data.attachmentsOn} disabled={!canManage || busy} onCheckedChange={(attachmentsOn) => void save({ attachmentsOn })} aria-label={t('attachmentsOn')} />
                    </div>
                </Card>
            )}
        </DashboardLayout>
    );
}

/** The two limits, typed in megabytes; what is typed stays until it is saved. */
function Limits({ settings, disabled, canManage, size, onSave }: { settings: FileSettingsData; disabled: boolean; canManage: boolean; size: (bytes: number) => string; onSave: (change: Partial<Values>) => Promise<boolean> }) {
    const t = useTranslations('modules.pm.settings.files');
    const typedOf = (bytes: number | null) => (bytes === null ? '' : String(Math.floor(bytes / MB)));
    const [typed, setTyped] = useState<{ file?: string; workspace?: string }>({});
    const [checked, setChecked] = useState(false);
    const file = typed.file ?? typedOf(settings.maxFileBytes);
    const workspace = typed.workspace ?? typedOf(settings.maxWorkspaceBytes);
    const maxFileBytes = parseMegabytes(file);
    const maxWorkspaceBytes = parseMegabytes(workspace);
    const errorOf = (bytes: number | null | undefined) => (checked && bytes === undefined ? t('limitInvalid') : undefined);

    const submit = async (e: FormEvent) => {
        e.preventDefault();
        setChecked(true);
        if (maxFileBytes === undefined || maxWorkspaceBytes === undefined || !(await onSave({ maxFileBytes, maxWorkspaceBytes }))) return;
        setTyped({});
        setChecked(false);
    };

    return (
        <Card as="section" aria-labelledby="pm-files-limits" className="space-y-default">
            <Heading level={2} id="pm-files-limits">
                {t('limits')}
            </Heading>
            <p className="text-sm text-content-muted">{t('limitsHint')}</p>
            <form onSubmit={(e) => void submit(e)} className="space-y-default">
                <FormField label={t('maxFile')} description={t('ceiling', { ceiling: size(settings.ceilings.maxFileBytes), inForce: size(settings.effective.maxFileBytes) })} error={errorOf(maxFileBytes)}>
                    <Input id="pm-files-max-file" inputMode="numeric" autoComplete="off" value={file} disabled={disabled} onChange={(e) => setTyped((x) => ({ ...x, file: e.target.value }))} />
                </FormField>
                <FormField label={t('maxWorkspace')} description={t('ceiling', { ceiling: size(settings.ceilings.maxWorkspaceBytes), inForce: size(settings.effective.maxWorkspaceBytes) })} error={errorOf(maxWorkspaceBytes)}>
                    <Input id="pm-files-max-workspace" inputMode="numeric" autoComplete="off" value={workspace} disabled={disabled} onChange={(e) => setTyped((x) => ({ ...x, workspace: e.target.value }))} />
                </FormField>
                {canManage && <Button id="pm-files-save-limits" type="submit" variant="primary" text={t('saveLimits')} disabled={disabled} />}
            </form>
        </Card>
    );
}
