'use client';

/**
 * The PM module's settings → Export everything (Islestone module 8.3a): what an
 * export holds and does not hold, the button that asks for one, and the last ones
 * with their files. An export is made in the background, so the page reads again
 * while one is under way. Whether the deployment lets exports out is asked on the
 * server; closed, the page says so and reads nothing. Who may open the page is the
 * page's own question (`pm.export`).
 */
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';

import { DashboardLayout } from '@/components/layout/DashboardLayout';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import { formatBytes } from '@/lib/format-bytes';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { pmSend } from '@/lib/pm/data/api-client';
import type { WorkspaceExportData, WorkspaceExportsData, WorkspaceExportStatusName } from '@/lib/pm/export/types';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { Card } from '@inflect/ui/components/ui/card';
import { Heading } from '@inflect/ui/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';

import { refusalText } from './settings-data';

const LIST = '/pm/exports';
/** How often an export under way is read again. */
export const EXPORT_POLL_MS = 10_000;

const BADGE: Record<WorkspaceExportStatusName, StatusBadgeVariant> = { QUEUED: 'info', RUNNING: 'info', READY: 'success', FAILED: 'error', EXPIRED: 'neutral' };
const underWay = (e: WorkspaceExportData) => e.status === 'QUEUED' || e.status === 'RUNNING';

export function WorkspaceExport({ open, back }: { /** The deployment's switch, `PM_WORKSPACE_EXPORT`. */ open: boolean; back?: PageHeaderBack }) {
    const t = useTranslations('modules.pm.settings.export');
    const apiUrl = useTenantApiUrl();
    const { data, error, mutate } = useTenantSWR<WorkspaceExportsData>(open ? LIST : null);
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const waits = data?.exports.some(underWay) === true;

    // A timer of its own: SWR asks a function `refreshInterval` only when it mounts.
    useEffect(() => {
        if (!waits) return;
        const timer = setInterval(() => void mutate(), EXPORT_POLL_MS);
        return () => clearInterval(timer);
    }, [waits, mutate]);

    const ask = async () => {
        setBusy(true);
        setRefusal(null);
        try {
            await pmSend('POST', apiUrl(LIST));
        } catch (err) {
            setRefusal(refusalText(err, t('askFailed')));
        } finally {
            await mutate();
            setBusy(false);
        }
    };

    return (
        <DashboardLayout header={{ title: t('title'), description: t('description'), back }} data-testid="pm-workspace-export">
            {!open && <p className="text-sm text-content-muted">{t('closed')}</p>}
            {open && (
                <Card as="section" aria-labelledby="pm-export-ask" className="space-y-default">
                    <Heading level={2} id="pm-export-ask">
                        {t('askHeading')}
                    </Heading>
                    <div className="max-w-prose space-y-tight text-sm">
                        <p>{t('holds')}</p>
                        <p>{t('leavesOut')}</p>
                        <p>{t('fileBytes')}</p>
                        <p>{t('care')}</p>
                    </div>
                    {data && (
                        <div className="space-y-tight">
                            <Button id="pm-export-start" variant="primary" text={t('ask')} disabled={busy || data.wait !== null} onClick={() => void ask()} />
                            <p className="text-sm text-content-muted" role="status">
                                {data.wait === null ? t('onceADay') : data.wait.until === null ? t('underWay') : t('again', { when: formatDateTime(data.wait.until) })}
                            </p>
                        </div>
                    )}
                    {refusal && <InlineNotice variant="error">{refusal}</InlineNotice>}
                </Card>
            )}
            {error && (
                <p role="alert" className="text-sm text-content-error">
                    {t('loadFailed')}
                </p>
            )}
            {data && (
                <Card as="section" aria-labelledby="pm-export-list" className="space-y-default">
                    <Heading level={2} id="pm-export-list">
                        {t('listHeading')}
                    </Heading>
                    {data.exports.length === 0 ? (
                        <p className="text-sm text-content-muted">{t('listEmpty')}</p>
                    ) : (
                        <ul className="divide-y divide-border-subtle" data-testid="pm-export-list">
                            {data.exports.map((e) => (
                                <ExportRow key={e.id} item={e} keptDays={data.keptDays} hrefOf={(part) => apiUrl(`${LIST}/${encodeURIComponent(e.id)}/parts/${part}`)} />
                            ))}
                        </ul>
                    )}
                </Card>
            )}
        </DashboardLayout>
    );
}

function ExportRow({ item, keptDays, hrefOf }: { item: WorkspaceExportData; keptDays: number; hrefOf: (part: number) => string }) {
    const t = useTranslations('modules.pm.settings.export');
    const locale = useLocale();
    const asked = formatDateTime(item.requestedAt);
    return (
        <li className="space-y-tight py-default">
            <div className="flex flex-wrap items-center gap-tight">
                <span className="text-content-emphasis">{item.requestedByName ? t('askedBy', { when: asked, name: item.requestedByName }) : asked}</span>
                <StatusBadge variant={BADGE[item.status]}>{t(`status.${item.status}`)}</StatusBadge>
            </div>
            <p className="text-sm text-content-muted">
                {underWay(item) && t('soFar', { count: item.records })}
                {item.status === 'READY' && item.keptUntil && t('ready', { count: item.records, until: formatDateTime(item.keptUntil) })}
                {item.status === 'EXPIRED' && t('expired', { count: item.records, days: keptDays })}
                {item.failure && t(`failure.${item.failure}`)}
            </p>
            {item.parts.length > 0 && (
                <ul className="flex flex-wrap gap-tight">
                    {item.parts.map((p) => (
                        <li key={p.number}>
                            <a href={hrefOf(p.number)} className={buttonVariants({ variant: 'secondary', size: 'sm', className: 'min-h-11 sm:min-h-0' })} data-testid={`pm-export-part-${p.number}`}>
                                {item.parts.length === 1 ? t('download', { size: formatBytes(p.byteCount, locale) }) : t('downloadOf', { number: p.number, total: item.parts.length, size: formatBytes(p.byteCount, locale) })}
                            </a>
                        </li>
                    ))}
                </ul>
            )}
        </li>
    );
}
