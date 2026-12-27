'use client';

/**
 * WHICH FILE TO IMPORT (Infleqt Audit 6b): the ones the client sent on the
 * audit's accepted requests. Choosing one opens the import page for it.
 */
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Paperclip } from 'lucide-react';

import { PageHeader } from '@/components/layout/PageHeader';
import { buttonVariants } from '@/components/ui/button-variants';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Skeleton } from '@/components/ui/skeleton';
import { TextLink } from '@/components/ui/text-link';
import type { DatasetSourceView } from '@/app-layer/usecases/audit-dataset-import';
import { formatBytes } from '@/lib/format-bytes';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { extractMutationError } from '@/lib/mutations';
import { formatDate } from '@inflect/ui/lib/format-date';

import { AuditPicker, useAuditChoice } from '../_components/AuditPicker';
import { DATASETS_ENDPOINT, chooseHref, datasetsHref, importHref, useDatasetWords } from '../_components/dataset-ui';

export function ChooseFileClient({ tenantSlug, initialAuditId }: { tenantSlug: string; initialAuditId?: string }) {
    const { t, locale } = useDatasetWords();
    const ta = useTranslations('audits');
    const { audits, auditId, error: auditsError, choose } = useAuditChoice(initialAuditId, (id) => chooseHref(tenantSlug, id), true);
    const query = useTenantSWR<{ sources: DatasetSourceView[]; cut: boolean; closed: boolean }>(auditId ? `${DATASETS_ENDPOINT}/sources?auditId=${encodeURIComponent(auditId)}` : null, { keepPreviousData: false });
    const sources = query.data?.sources;
    const error = auditsError ?? query.error;
    const none = audits !== undefined && audits.length === 0 && !auditId;

    return (
        <div className="space-y-section" id="client-data-choose">
            <PageHeader
                back={{ smart: true }}
                breadcrumbs={[
                    { label: ta('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
                    { label: ta('crumb.audits'), href: `/t/${tenantSlug}/audits` },
                    { label: t('title'), href: datasetsHref(tenantSlug, auditId) },
                    { label: t('new.crumb') },
                ]}
                title={t('choose.title')}
                description={t('choose.description')}
            />
            {none ? (
                <EmptyState title={t('list.noAuditsTitle')} description={t('list.noAuditsDesc')} primaryAction={{ label: t('list.toAudits'), href: `/t/${tenantSlug}/audits` }} />
            ) : (
                <AuditPicker audits={audits} auditId={auditId} onChoose={choose} />
            )}
            {error ? (
                <InlineNotice variant="error" id="client-data-choose-error">
                    {extractMutationError(error, t('loadFailed'))}
                </InlineNotice>
            ) : none ? null : !sources ? (
                <Skeleton className="h-48" />
            ) : query.data?.closed ? (
                <InlineNotice variant="info" id="client-data-choose-closed">
                    {t('list.closed')}
                </InlineNotice>
            ) : sources.length === 0 ? (
                <EmptyState
                    icon={Paperclip}
                    title={t('choose.emptyTitle')}
                    description={t('choose.emptyDesc')}
                    primaryAction={{ label: t('choose.toRequests'), href: `/t/${tenantSlug}/audits/requests` }}
                />
            ) : (
                <>
                    {query.data?.cut && (
                        <InlineNotice variant="info" id="client-data-choose-cut">
                            {t('choose.cut', { count: sources.length })}
                        </InlineNotice>
                    )}
                    <ul className="divide-y divide-border-subtle rounded-lg border border-border-subtle" id="client-data-files">
                        {sources.map((source) => (
                            <li key={source.itemId} className="flex flex-wrap items-center justify-between gap-default px-4 py-3" data-testid="client-data-file">
                                <div className="min-w-0 flex-1 space-y-tight max-md:basis-full">
                                    <p className="flex items-start gap-tight font-medium text-content-emphasis">
                                        <Paperclip className="mt-1 size-4 shrink-0 text-content-muted" aria-hidden="true" />
                                        <span className="wrap-anywhere">{source.name}</span>
                                    </p>
                                    <p className="text-sm text-content-muted wrap-anywhere">{t('choose.request', { number: source.request.number, title: source.request.title })}</p>
                                    <p className="text-xs text-content-subtle">
                                        {formatBytes(source.bytes, locale)} · {t('choose.sent', { date: formatDate(source.promotedAt) })}
                                    </p>
                                    {source.imported.length > 0 && (
                                        <p className="text-sm text-content-muted wrap-anywhere">
                                            {t.rich('choose.imported', {
                                                list: () =>
                                                    source.imported.map(({ id, label }, i) => (
                                                        <span key={id}>
                                                            {i > 0 && ', '}
                                                            <TextLink href={`/t/${tenantSlug}/audits/datasets/${encodeURIComponent(id)}`}>{label}</TextLink>
                                                        </span>
                                                    )),
                                            })}
                                        </p>
                                    )}
                                </div>
                                <Link
                                    href={importHref(tenantSlug, source.itemId)}
                                    className={buttonVariants({ variant: 'secondary', size: 'sm' })}
                                    aria-label={t('choose.pickNamed', { name: source.name })}
                                >
                                    {t('choose.pick')}
                                </Link>
                            </li>
                        ))}
                    </ul>
                </>
            )}
        </div>
    );
}
