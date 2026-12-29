'use client';

/**
 * The PM module's settings → Webhooks (Islestone module A37d; Islestone's
 * `WebhooksSettings.tsx`, sub-phase 5.2c, same licensor; its owner decisions 653
 * to 658): the workspace's webhooks, each with its host and never its path, its
 * events, the workspace or the one project it serves, whether it is on, on hold
 * (and why, with what it did not send) and when it last delivered. Add one,
 * change it, turn it on or off, send a test, replace its secret, open its
 * delivery log, and delete it through the undo toast. Whether the person may is
 * asked on the server (`canManage`); without it the page says so and reads
 * nothing.
 */
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import dynamic from 'next/dynamic';
import { useState } from 'react';

import { DashboardLayout } from '@/components/layout/DashboardLayout';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { ProjectName } from '@/components/pm/projects/access/PrivateMark';
import { PM_SETTINGS_PAGES } from '@/components/pm/settings/settings-data';
import { WhoMayChange } from '@/components/pm/settings/WhoMayChange';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { TextLink } from '@/components/ui/text-link';
import { publicEventName } from '@/lib/pm/webhooks/events';
import { WEBHOOK_LIMITS, type WebhookData, type WebhookWithSecret } from '@/lib/pm/webhooks/types';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { Card } from '@inflect/ui/components/ui/card';
import { Heading } from '@inflect/ui/components/ui/typography';

import { useWebhooks, useWebhookWrites } from './use-webhooks';
import type { WebhookDialog } from './WebhookDialogs';
import { useHoldText, WebhookStatus } from './webhook-text';

const WebhookDialogs = dynamic(() => import('./WebhookDialogs').then((m) => m.WebhookDialogs), { ssr: false });

function WebhookCard({ webhook, writes, onEdit, onReplace }: { webhook: WebhookData; writes: ReturnType<typeof useWebhookWrites>; onEdit: () => void; onReplace: () => void }) {
    const t = useTranslations('modules.pm.webhooks');
    const tenantHref = useTenantHref();
    const toast = useToast();
    const holdText = useHoldText();
    const [busy, setBusy] = useState<'status' | 'test' | null>(null);
    const headingId = `pm-webhook-${webhook.id}`;
    const name = webhook.name;
    const on = webhook.status === 'ENABLED' && !webhook.heldAt;
    const hold = holdText(webhook);

    const run = async (what: 'status' | 'test', send: () => Promise<string | null>, done: string) => {
        setBusy(what);
        const refused = await send();
        setBusy(null);
        if (refused) toast.error(refused);
        else toast.success(done);
    };

    return (
        <Card as="section" aria-labelledby={headingId} className="space-y-default" data-testid="pm-webhook">
            <div className="flex flex-wrap items-center justify-between gap-tight">
                <span className="flex min-w-0 flex-wrap items-center gap-tight">
                    <Heading level={2} id={headingId}>
                        {name}
                    </Heading>
                    <WebhookStatus webhook={webhook} />
                </span>
                <TextLink href={tenantHref(PM_SETTINGS_PAGES.webhook(webhook.id))} tone="underline" className="text-sm text-content-emphasis" aria-label={t('openLogNamed', { name })}>
                    {t('openLog')}
                </TextLink>
            </div>
            {hold && (
                <p className="text-sm text-content-warning" data-testid="pm-webhook-hold">
                    {hold}
                </p>
            )}
            <dl className="grid grid-cols-1 gap-default text-sm md:grid-cols-2">
                <div>
                    <dt className="text-content-muted">{t('url')}</dt>
                    <dd className="break-all font-mono">{webhook.urlMasked}</dd>
                </div>
                <div>
                    <dt className="text-content-muted">{t('scope')}</dt>
                    <dd>{webhook.project ? <ProjectName isPrivate={webhook.project.isPrivate}>{t('scopeProject', { name: webhook.project.name })}</ProjectName> : t('scopeWorkspace')}</dd>
                </div>
                <div>
                    <dt className="text-content-muted">{t('events')}</dt>
                    <dd className="break-words font-mono text-xs">{webhook.eventNames.map(publicEventName).join(', ')}</dd>
                </div>
                <div>
                    <dt className="text-content-muted">{t('lastSucceeded')}</dt>
                    <dd>{webhook.lastSucceededAt ? formatDateTime(webhook.lastSucceededAt) : t('neverSucceeded')}</dd>
                </div>
                {webhook.previousSecretEndsAt && (
                    <div>
                        <dt className="text-content-muted">{t('previousSecret')}</dt>
                        <dd>{t('previousSecretUntil', { when: formatDateTime(webhook.previousSecretEndsAt) })}</dd>
                    </div>
                )}
            </dl>
            <div role="group" aria-label={t('actionsOf', { name })} className="flex flex-wrap items-center gap-tight">
                <Button variant="secondary" size="sm" text={t('edit')} aria-label={t('editNamed', { name })} onClick={onEdit} />
                <Button
                    variant="secondary"
                    size="sm"
                    loading={busy === 'status'}
                    text={on ? t('turnOff') : t('turnOn')}
                    aria-label={on ? t('turnOffNamed', { name }) : t('turnOnNamed', { name })}
                    onClick={() => void run('status', () => writes.update(webhook, { status: on ? 'DISABLED' : 'ENABLED' }), on ? t('turnedOff', { name }) : t('turnedOn', { name }))}
                />
                {on && (
                    <Button
                        variant="secondary"
                        size="sm"
                        loading={busy === 'test'}
                        text={t('sendTest')}
                        aria-label={t('sendTestNamed', { name })}
                        onClick={() => void run('test', () => writes.sendTest(webhook), t('testQueued', { name }))}
                    />
                )}
                <Button variant="secondary" size="sm" text={t('replaceSecret')} aria-label={t('replaceSecretNamed', { name })} onClick={onReplace} />
                <Button variant="ghost" size="sm" text={t('delete')} aria-label={t('deleteNamed', { name })} onClick={() => writes.remove(webhook)} />
            </div>
        </Card>
    );
}

export function WebhooksSettings({ canManage, back }: { canManage: boolean; back?: PageHeaderBack }) {
    const t = useTranslations('modules.pm.webhooks');
    const { data, error, isLoading } = useWebhooks(canManage);
    const writes = useWebhookWrites();
    const [dialog, setDialog] = useState<WebhookDialog | null>(null);
    const [created, setCreated] = useState<WebhookWithSecret | null>(null);
    const webhooks = data?.webhooks ?? [];
    const full = data !== undefined && webhooks.length >= data.limit;

    return (
        <DashboardLayout
            header={{
                title: t('title'),
                description: t('description'),
                back,
                actions:
                    canManage && data && !full ? (
                        <Button id="pm-new-webhook-btn" variant="primary" icon={<Plus className="size-4" aria-hidden />} text={t('create')} onClick={() => setDialog({ kind: 'create' })} />
                    ) : undefined,
            }}
            data-testid="pm-webhooks-settings"
        >
            {canManage ? <p className="text-sm text-content-muted">{t('standing', { days: WEBHOOK_LIMITS.logDays })}</p> : <WhoMayChange unseen>{t('managersOnly')}</WhoMayChange>}
            {full && <p className="text-sm text-content-muted">{t('atLimit', { limit: data.limit })}</p>}
            {error && (
                <p role="alert" className="text-sm text-content-error">
                    {t('loadFailed')}
                </p>
            )}
            {canManage && isLoading && <p className="text-sm text-content-muted">{t('loading')}</p>}
            {data && webhooks.length === 0 && <p className="text-sm text-content-muted">{t('empty')}</p>}
            {webhooks.map((w) => (
                <WebhookCard key={w.id} webhook={w} writes={writes} onEdit={() => setDialog({ kind: 'edit', webhook: w })} onReplace={() => setDialog({ kind: 'replace', webhook: w })} />
            ))}
            {(dialog || created) && (
                <WebhookDialogs dialog={dialog} onDialogClose={() => setDialog(null)} created={created} onCreated={setCreated} onSecretClose={() => setCreated(null)} />
            )}
        </DashboardLayout>
    );
}
