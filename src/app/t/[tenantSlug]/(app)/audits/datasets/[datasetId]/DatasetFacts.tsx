'use client';

/** Where the data came from and what was stated about it (Infleqt Audit 6b). */
import type { ReactNode } from 'react';

import { CopyButton } from '@/components/ui/copy-button';
import { TOUCH_HIT_AREA_CLASS } from '@inflect/ui/components/ui/hit-area';
import { TextLink } from '@/components/ui/text-link';
import { Heading } from '@/components/ui/typography';
import type { DatasetDetailView } from '@/app-layer/usecases/audit-datasets';
import { formatBytes } from '@/lib/format-bytes';
import { formatDateTime } from '@inflect/ui/lib/format-date';

import { useDatasetWords } from '../_components/dataset-ui';

export function DatasetFacts({ tenantSlug, dataset: d }: { tenantSlug: string; dataset: DatasetDetailView }) {
    const { t, locale, day } = useDatasetWords();
    const complete = d.status === 'COMPLETE';
    const facts: [string, ReactNode][] = [
        [t('list.audit'), d.audit.title],
        [
            t('detail.request'),
            <TextLink key="request" href={`/t/${tenantSlug}/audits/requests/${encodeURIComponent(d.request.id)}`} className="wrap-anywhere">
                {t('detail.requestValue', { number: d.request.number, title: d.request.title })}
            </TextLink>,
        ],
        [t('detail.file'), `${d.file.name} (${formatBytes(d.file.bytes, locale)})`],
        ...(d.file.sheetName ? [[t('detail.sheet'), d.file.sheetName] as [string, ReactNode]] : []),
        ...(complete && d.firstOn && d.lastOn ? [[t('detail.daysFound'), `${day(d.firstOn)} – ${day(d.lastOn)}`] as [string, ReactNode]] : []),
        ...(d.currency ? [[t('detail.currency'), d.currency] as [string, ReactNode]] : []),
        ...(d.vatBasis ? [[t('detail.vat'), t(`new.vatOf.${d.vatBasis}`)] as [string, ReactNode]] : []),
        [complete ? t('detail.by') : t('detail.started'), t('detail.byValue', { name: d.createdBy.name ?? t('someone'), date: formatDateTime(d.sealedAt ?? d.createdAt) })],
    ];
    return (
        <section className="space-y-default" aria-labelledby="client-data-about">
            <Heading level={3} as="h2" id="client-data-about">
                {t('detail.about')}
            </Heading>
            <dl className="grid grid-cols-1 gap-default text-sm sm:grid-cols-2">
                {facts.map(([label, value]) => (
                    <div key={label} className="min-w-0">
                        <dt className="text-xs text-content-muted">{label}</dt>
                        <dd className="text-content-default wrap-anywhere">{value}</dd>
                    </div>
                ))}
                {complete && d.contentHash && (
                    <div className="min-w-0 sm:col-span-2">
                        <dt className="text-xs text-content-muted">{t('detail.hash')}</dt>
                        <dd>
                            <span className="font-mono text-xs wrap-anywhere">{d.contentHash}</span>
                            <CopyButton value={d.contentHash} size="sm" className={`relative ml-1 align-middle ${TOUCH_HIT_AREA_CLASS}`} />
                            <p className="text-xs text-content-subtle">{t('detail.hashHint')}</p>
                        </dd>
                    </div>
                )}
            </dl>
        </section>
    );
}
