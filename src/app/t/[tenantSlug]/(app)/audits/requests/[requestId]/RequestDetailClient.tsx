'use client';

/**
 * ONE EVIDENCE REQUEST (#6039).
 *
 * What is asked, of whom and by whom, its history, the response and the
 * evidence given, and the discussion. The buttons come from the request's own
 * `actions`, so this page offers exactly what the server would take from this
 * viewer. A draft the viewer may not see reads as not found, as the API answers.
 */
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';

import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { LazyCommentThread } from '@/components/comments/LazyCommentThread';
import { MetaStrip } from '@/components/ui/meta-strip';
import { Heading } from '@/components/ui/typography';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { extractMutationError } from '@/lib/mutations';

import { RequestItemList } from '@/components/evidence-requests/RequestItemList';

import { EvidenceLinker } from '../_components/EvidenceLinker';
import { RequestActions } from '../_components/RequestActions';
import { RequestFormModal } from '../_components/RequestFormModal';
import {
    EVIDENCE_REQUESTS_ENDPOINT,
    STATUS_VARIANT,
    personName,
    useRequestStatusLabel,
    type EvidenceRequestRow,
} from '../_components/request-types';

interface TimelineEvent {
    at: string;
    label: string;
    note?: string | null;
}

/** The request's history, oldest first, from the stamps the API returns. */
export function requestTimeline(
    r: EvidenceRequestRow,
    label: (key: string, values?: Record<string, string>) => string,
    someone: string,
): TimelineEvent[] {
    const people = [...r.requesters, ...r.requestees];
    const nameOf = (id: string | null) => personName(people.find((p) => p.id === id), someone);
    const events: TimelineEvent[] = [{ at: r.createdAt, label: label('created') }];
    if (r.openedAt) events.push({ at: r.openedAt, label: label('opened') });
    if (r.submittedAt) events.push({ at: r.submittedAt, label: label('submitted', { name: nameOf(r.submittedByUserId) }) });
    if (r.decidedAt) {
        events.push({
            at: r.decidedAt,
            label: label('decided', { name: nameOf(r.decidedByUserId) }),
            note: r.status === 'RETURNED' ? r.returnReason : null,
        });
    }
    if (r.cancelledAt) events.push({ at: r.cancelledAt, label: label('cancelled') });
    return events.sort((a, b) => a.at.localeCompare(b.at));
}

export function RequestDetailClient({ tenantSlug, requestId }: { tenantSlug: string; requestId: string }) {
    const t = useTranslations('audits');
    const statusLabel = useRequestStatusLabel();
    const key = `${EVIDENCE_REQUESTS_ENDPOINT}/${encodeURIComponent(requestId)}`;
    const { data, error, isLoading, mutate } = useTenantSWR<EvidenceRequestRow>(key);
    const [optimistic, setOptimistic] = useState<EvidenceRequestRow | null>(null);
    const [editOpen, setEditOpen] = useState(false);
    const r = optimistic ?? data;

    const onChanged = (row: EvidenceRequestRow) => {
        setOptimistic(null);
        void mutate(row, { revalidate: false });
    };

    const timeline = useMemo(
        () =>
            r
                ? requestTimeline(r, (k, v) => t(`evidenceRequests.detail.event.${k}`, v), t('evidenceRequests.detail.someone'))
                : [],
        [r, t],
    );

    const notFound = (error as { status?: number } | undefined)?.status === 404;
    const crumbs = [
        { label: t('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
        { label: t('crumb.audits'), href: `/t/${tenantSlug}/audits` },
        { label: t('evidenceRequests.crumb'), href: `/t/${tenantSlug}/audits/requests` },
        { label: r ? r.label : t('evidenceRequests.detail.titleFallback') },
    ];

    return (
        <EntityDetailLayout
            back={{ smart: true }}
            breadcrumbs={crumbs}
            title={r ? `${r.label} · ${r.title}` : t('evidenceRequests.detail.titleFallback')}
            meta={
                r ? (
                    <MetaStrip
                        items={[
                            {
                                kind: 'status',
                                label: t('evidenceRequests.detail.metaStatus'),
                                value: statusLabel(r.status),
                                variant: STATUS_VARIANT[r.status],
                            },
                            { label: t('evidenceRequests.detail.metaAudit'), value: r.auditTitle },
                            {
                                label: t('evidenceRequests.detail.metaDue'),
                                value: r.dueDate
                                    ? `${formatDate(r.dueDate)}${r.overdue ? ` · ${t('evidenceRequests.overdue')}` : ''}`
                                    : t('evidenceRequests.noDue'),
                            },
                        ]}
                    />
                ) : undefined
            }
            actions={r ? <RequestActions request={r} onChanged={onChanged} onEdit={() => setEditOpen(true)} /> : undefined}
            loading={isLoading || (!data && !error)}
            error={
                error && !notFound
                    ? { message: extractMutationError(error, t('evidenceRequests.loadFailed')), onRetry: () => void mutate() }
                    : null
            }
            empty={notFound ? { message: t('evidenceRequests.detail.notFound') } : undefined}
            id="evidence-request-detail"
        >
            {r ? (
                <div className="space-y-section" data-testid="evidence-request-detail">
                    <section className="space-y-default" aria-labelledby="evidence-request-details-heading">
                        <Heading level={2} id="evidence-request-details-heading">
                            {t('evidenceRequests.detail.sectionDetails')}
                        </Heading>
                        <p className="whitespace-pre-wrap text-sm text-content-default" id="evidence-request-description">
                            {r.description || t('evidenceRequests.detail.noDescription')}
                        </p>
                    </section>

                    <section className="space-y-default" aria-labelledby="evidence-request-people-heading">
                        <Heading level={2} id="evidence-request-people-heading">
                            {t('evidenceRequests.detail.sectionPeople')}
                        </Heading>
                        <dl className="grid grid-cols-1 gap-default text-sm md:grid-cols-2">
                            <div>
                                <dt className="text-content-muted">{t('evidenceRequests.detail.requesters')}</dt>
                                <dd className="text-content-default" id="evidence-request-requesters">
                                    {r.requesters.map((p) => personName(p, t('evidenceRequests.detail.someone'))).join(', ')}
                                </dd>
                            </div>
                            <div>
                                <dt className="text-content-muted">{t('evidenceRequests.detail.requestees')}</dt>
                                <dd className="text-content-default" id="evidence-request-requestees">
                                    {r.requestees.length > 0
                                        ? r.requestees.map((p) => personName(p, t('evidenceRequests.detail.someone'))).join(', ')
                                        : t('evidenceRequests.nobody')}
                                </dd>
                            </div>
                        </dl>
                    </section>

                    <section className="space-y-default" aria-labelledby="evidence-request-evidence-heading">
                        <Heading level={2} id="evidence-request-evidence-heading">
                            {t('evidenceRequests.detail.sectionEvidence')}
                        </Heading>
                        <EvidenceLinker tenantSlug={tenantSlug} request={r} onChanged={onChanged} setOptimistic={setOptimistic} />
                        {r.responseNote && (
                            <div className="space-y-tight">
                                <p className="text-xs font-medium uppercase tracking-widest text-content-subtle">
                                    {t('evidenceRequests.detail.sectionResponse')}
                                </p>
                                <p className="whitespace-pre-wrap text-sm text-content-default" id="evidence-request-response">
                                    {r.responseNote}
                                </p>
                            </div>
                        )}
                    </section>

                    {(r.clientItems?.length ?? 0) > 0 && (
                        <section className="space-y-default" aria-labelledby="evidence-request-client-items-heading">
                            <Heading level={2} id="evidence-request-client-items-heading">
                                {t('evidenceRequests.detail.sectionClientItems')}
                            </Heading>
                            <p className="text-sm text-content-muted">{t('evidenceRequests.detail.clientItemsHint')}</p>
                            <RequestItemList
                                idPrefix="evidence-request-client-items"
                                items={(r.clientItems ?? []).map((i) => ({ ...i, accepted: i.promotedEvidenceId !== null }))}
                                downloadHref={(item) =>
                                    `/api/t/${encodeURIComponent(tenantSlug)}/audits/evidence-requests/${encodeURIComponent(r.id)}/client-items/${encodeURIComponent(item.id)}/download`
                                }
                            />
                        </section>
                    )}

                    <section className="space-y-default" aria-labelledby="evidence-request-history-heading">
                        <Heading level={2} id="evidence-request-history-heading">
                            {t('evidenceRequests.detail.sectionTimeline')}
                        </Heading>
                        <ol className="space-y-tight border-l border-border-subtle pl-default" id="evidence-request-timeline">
                            {timeline.map((e, i) => (
                                <li key={`${e.at}-${i}`} className="text-sm" data-testid="evidence-request-event">
                                    <span className="text-content-default">{e.label}</span>
                                    <span className="text-content-muted"> · {formatDateTime(e.at)}</span>
                                    {e.note && (
                                        <p className="whitespace-pre-wrap text-content-muted">
                                            {t('evidenceRequests.detail.returnReason')}: {e.note}
                                        </p>
                                    )}
                                </li>
                            ))}
                        </ol>
                    </section>

                    <section className="space-y-default" aria-labelledby="evidence-request-comments-heading">
                        <Heading level={2} id="evidence-request-comments-heading">
                            {t('evidenceRequests.detail.sectionComments')}
                        </Heading>
                        <LazyCommentThread targetType="EVIDENCE_REQUEST" targetId={r.id} idPrefix="evidence-request-comments" />
                    </section>

                    {data && (
                        <RequestFormModal
                            open={editOpen}
                            setOpen={setEditOpen}
                            tenantSlug={tenantSlug}
                            auditId={data.auditId}
                            existing={data}
                            onSaved={onChanged}
                        />
                    )}
                </div>
            ) : null}
        </EntityDetailLayout>
    );
}
