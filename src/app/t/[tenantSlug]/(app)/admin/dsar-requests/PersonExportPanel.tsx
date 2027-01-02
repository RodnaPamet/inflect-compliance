'use client';

/**
 * The one-person export of an access request (F4 step 8), inside the
 * request's sheet on the register.
 *
 * A handler prepares the export; a second person releases it and is shown its
 * one-time link, once, with a download as the fallback. The panel shows each
 * export's counts and state, never a value: what the file holds is for the
 * person it is about. Where an owner has let one person both prepare and
 * release, the preparer may release their own, and the export says so.
 *
 * Every rule is the server's (`usecases/person-export/person-exports.ts`): the
 * panel offers an act only where it can succeed and shows the server's refusal
 * otherwise.
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { formatDate } from '@inflect/ui/lib/format-date';

import { Button } from '@/components/ui/button';
import { CopyText } from '@/components/ui/copy-text';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Heading } from '@/components/ui/typography';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import { Switch } from '@/components/ui/switch';
import { apiRefusalMessage } from '@/lib/api-error';
import { useTenantContext } from '@/lib/tenant-context-provider';

type ExportStatus = 'PREPARED' | 'RELEASED' | 'DELIVERED' | 'EXPIRED' | 'DISCARDED';

export interface PersonExportRow {
    id: string;
    status: ExportStatus;
    preparedByUserId: string;
    preparedAt: string;
    releasedByUserId: string | null;
    releasedAt: string | null;
    releasedAlone: boolean;
    linkExpiresAt: string | null;
    deliveredAt: string | null;
    deliveredBy: 'LINK' | 'HANDLER' | null;
    sealedBy: string[];
    summary: { totalRows: number; truncated: boolean };
}

const TONE: Record<ExportStatus, StatusBadgeVariant> = {
    PREPARED: 'warning',
    RELEASED: 'info',
    DELIVERED: 'success',
    EXPIRED: 'neutral',
    DISCARDED: 'neutral',
};

async function refusalOf(res: Response, fallback: string): Promise<string> {
    if (res.status >= 500) return fallback;
    const body: unknown = await res.json().catch(() => null);
    return apiRefusalMessage(body, fallback);
}

/** Save the bytes of a response as a file. */
async function saveFile(res: Response, fileName: string): Promise<void> {
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
}

export function PersonExportPanel({
    tenantSlug,
    requestId,
    canManage,
    mayPrepare,
}: {
    tenantSlug: string;
    requestId: string;
    canManage: boolean;
    /** The request is verified or in progress. */
    mayPrepare: boolean;
}) {
    const t = useTranslations('admin');
    const ctx = useTenantContext();
    const userId = ctx.userId;
    const isOwner = ctx.appPermissions?.admin?.owner_management === true;
    const base = `/api/t/${tenantSlug}/admin/dsar-requests`;
    const [rows, setRows] = useState<PersonExportRow[] | null>(null);
    const [setting, setSetting] = useState<{ onePersonMayRelease: boolean; version: number } | null>(null);
    const [link, setLink] = useState<{ id: string; url: string } | null>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);

    const load = useCallback(async () => {
        try {
            const [list, set] = await Promise.all([fetch(`${base}/${requestId}/exports`), fetch(`${base}/export-setting`)]);
            const listBody = list.ok ? ((await list.json()) as { exports?: PersonExportRow[] }) : null;
            setRows(Array.isArray(listBody?.exports) ? listBody.exports : []);
            const setBody = set.ok ? ((await set.json()) as { onePersonMayRelease?: boolean; version?: number }) : null;
            if (typeof setBody?.onePersonMayRelease === 'boolean' && typeof setBody.version === 'number') {
                setSetting({ onePersonMayRelease: setBody.onePersonMayRelease, version: setBody.version });
            }
        } catch {
            setRows([]);
        }
    }, [base, requestId]);

    useEffect(() => {
        void load();
    }, [load]);

    async function act(key: string, path: string, fallback: string, after?: (res: Response) => Promise<void>) {
        setBusy(key);
        setError(null);
        try {
            const res = await fetch(path, { method: 'POST' });
            if (!res.ok) {
                setError(await refusalOf(res, fallback));
                return;
            }
            if (after) await after(res);
            await load();
        } catch {
            setError(fallback);
        } finally {
            setBusy(null);
        }
    }

    async function switchSetting(on: boolean) {
        if (!setting) return;
        setBusy('setting');
        setError(null);
        try {
            const res = await fetch(`${base}/export-setting`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ onePersonMayRelease: on, version: setting.version }),
            });
            if (!res.ok) {
                setError(await refusalOf(res, t('dsar.export.failed')));
                return;
            }
            setSetting((await res.json()) as { onePersonMayRelease: boolean; version: number });
        } catch {
            setError(t('dsar.export.failed'));
        } finally {
            setBusy(null);
        }
    }

    const open = rows?.some((r) => r.status === 'PREPARED' || r.status === 'RELEASED') ?? false;

    return (
        <section className="space-y-default" id="dsar-person-export" aria-labelledby="dsar-person-export-title">
            <Heading level={3} id="dsar-person-export-title">{t('dsar.export.title')}</Heading>
            <p className="text-sm text-content-muted">{t('dsar.export.intro')}</p>
            {error && <InlineNotice variant="error" icon={null}><span data-testid="dsar-export-error">{error}</span></InlineNotice>}
            {link && (
                <InlineNotice variant="info" icon={null}>
                    <div className="space-y-tight text-sm" data-testid="dsar-export-link">
                        <p>{t('dsar.export.linkOnce')}</p>
                        <CopyText value={link.url} label={t('dsar.export.copyLink')} truncate>{link.url}</CopyText>
                    </div>
                </InlineNotice>
            )}
            {rows === null ? (
                <p className="text-sm text-content-muted">{t('dsar.export.loading')}</p>
            ) : rows.length === 0 ? (
                <p className="text-sm text-content-muted" id="dsar-export-none">{t('dsar.export.none')}</p>
            ) : (
                <ul className="space-y-default">
                    {rows.map((row) => (
                        <ShadedRow as="li" key={row.id} className="space-y-tight p-3 text-sm" data-testid={`dsar-export-${row.id}`}>
                            <div className="flex flex-wrap items-center justify-between gap-tight">
                                <StatusBadge variant={TONE[row.status]}>{t(`dsar.export.status.${row.status}`)}</StatusBadge>
                                <span className="text-content-muted">{t('dsar.export.prepared', { date: formatDate(row.preparedAt) })}</span>
                            </div>
                            <p>{t('dsar.export.rows', { count: row.summary.totalRows })}</p>
                            {row.summary.truncated && <p className="text-content-warning">{t('dsar.export.truncated')}</p>}
                            {row.sealedBy.length > 0 && (
                                <p className="text-content-muted">{t('dsar.export.sealed', { keys: row.sealedBy.map((k) => t(`dsar.export.key.${k.replace('.', '_')}`)).join(', ') })}</p>
                            )}
                            {row.releasedAlone && <p className="text-content-muted" data-testid="dsar-export-alone">{t('dsar.export.alone')}</p>}
                            {row.status === 'RELEASED' && row.linkExpiresAt && (
                                <p className="text-content-muted">{t('dsar.export.linkUntil', { date: formatDate(row.linkExpiresAt) })}</p>
                            )}
                            {row.deliveredAt && (
                                <p className="text-content-muted">{t(`dsar.export.delivered.${row.deliveredBy ?? 'LINK'}`, { date: formatDate(row.deliveredAt) })}</p>
                            )}
                            {canManage && row.status === 'PREPARED' && (
                                <div className="flex flex-wrap gap-tight">
                                    {(row.preparedByUserId !== userId || setting?.onePersonMayRelease) && (
                                        <Button
                                            variant="secondary"
                                            size="sm"
                                            id={`dsar-export-release-${row.id}`}
                                            loading={busy === `release-${row.id}`}
                                            disabled={busy !== null}
                                            onClick={() =>
                                                void act(`release-${row.id}`, `${base}/${requestId}/exports/${row.id}/release`, t('dsar.export.failed'), async (res) => {
                                                    const body = (await res.json()) as { url?: string };
                                                    if (typeof body.url === 'string') setLink({ id: row.id, url: body.url });
                                                })
                                            }
                                        >
                                            {t('dsar.export.release')}
                                        </Button>
                                    )}
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        id={`dsar-export-discard-${row.id}`}
                                        loading={busy === `discard-${row.id}`}
                                        disabled={busy !== null}
                                        onClick={() => void act(`discard-${row.id}`, `${base}/${requestId}/exports/${row.id}/discard`, t('dsar.export.failed'))}
                                    >
                                        {t('dsar.export.discard')}
                                    </Button>
                                </div>
                            )}
                            {canManage && row.status === 'RELEASED' && row.releasedByUserId === userId && (
                                <Button
                                    variant="secondary"
                                    size="sm"
                                    id={`dsar-export-download-${row.id}`}
                                    loading={busy === `download-${row.id}`}
                                    disabled={busy !== null}
                                    onClick={() =>
                                        void act(`download-${row.id}`, `${base}/${requestId}/exports/${row.id}/download`, t('dsar.export.failed'), async (res) => {
                                            await saveFile(res, `person-export-${requestId}.zip`);
                                            setLink(null);
                                        })
                                    }
                                >
                                    {t('dsar.export.download')}
                                </Button>
                            )}
                        </ShadedRow>
                    ))}
                </ul>
            )}
            {canManage && mayPrepare && !open && rows !== null && (
                <Button
                    variant="secondary"
                    size="sm"
                    id="dsar-export-prepare"
                    loading={busy === 'prepare'}
                    disabled={busy !== null}
                    onClick={() => void act('prepare', `${base}/${requestId}/exports`, t('dsar.export.failed'))}
                >
                    {t('dsar.export.prepare')}
                </Button>
            )}
            {setting && (
                <FormField label={t('dsar.export.onePerson')}>
                    <Switch
                        id="dsar-export-one-person"
                        checked={setting.onePersonMayRelease}
                        disabled={!isOwner || busy !== null}
                        onCheckedChange={(on) => void switchSetting(on)}
                    />
                </FormField>
            )}
        </section>
    );
}
