'use client';

/**
 * An audience as a reviewer reads it (Inflect Business P09.1b): how many of a
 * list's people a campaign would reach, how many each rule keeps out, and the
 * eligible people a page at a time, each address shown only as its first
 * character and domain. Nobody excluded is named: a restricted or withdrawn
 * person is a count under its reason, never a row.
 *
 * The audience is decided again on every read, so it says when; being on a
 * list is never consent, which is why a list's size and its audience differ.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Heading } from '@/components/ui/typography';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { apiGet } from '@/lib/api-client';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useCrmT } from '../_shared/use-crm-ui';
import { audienceReconciles, shownExclusions, type AudienceRowWire, type AudienceWire } from './marketing-ui';

function Figure({ id, label, value }: { id: string; label: string; value: number }) {
    return (
        <div className="rounded-lg border border-border-subtle px-3 py-2" id={id}>
            <p className="text-xs text-content-muted">{label}</p>
            <p className="text-lg font-semibold tabular-nums text-content-default">{value}</p>
        </div>
    );
}

export function AudienceSummary({
    audience,
    failed,
    failedMessage,
    pageAfter,
    idPrefix,
}: {
    audience: AudienceWire | undefined;
    failed: boolean;
    /** The server's sentence when the audience was refused (an unreadable segment, a list too large). */
    failedMessage?: string | null;
    /** The API path of the eligible people after `cursor`. */
    pageAfter: (cursor: string) => string;
    idPrefix: string;
}) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const [more, setMore] = useState<{ decidedAt: string; rows: AudienceRowWire[]; cursor: string | null } | null>(null);
    const [loadingMore, setLoadingMore] = useState(false);
    const [moreFailed, setMoreFailed] = useState(false);

    if (failed) {
        return (
            <InlineNotice variant="error" id={`${idPrefix}-error`}>
                {failedMessage ?? t('crm.marketing.audience.failed')}
            </InlineNotice>
        );
    }
    if (!audience) {
        return (
            <p className="text-sm text-content-muted" aria-live="polite" id={`${idPrefix}-loading`}>
                {t('crm.marketing.audience.reading')}
            </p>
        );
    }

    // Pages loaded for an earlier decision are dropped when the audience is read again.
    const extra = more?.decidedAt === audience.decidedAt ? more : null;
    const rows = [...audience.page.rows, ...(extra?.rows ?? [])];
    const cursor = extra ? extra.cursor : audience.page.nextCursor;
    const exclusions = shownExclusions(audience);

    function loadMore() {
        if (!cursor || !audience) return;
        const decidedAt = audience.decidedAt;
        setLoadingMore(true);
        setMoreFailed(false);
        apiGet<AudienceWire>(apiUrl(pageAfter(cursor)))
            .then((page) =>
                setMore((prev) => ({
                    decidedAt,
                    rows: [...(prev?.decidedAt === decidedAt ? prev.rows : []), ...page.page.rows],
                    cursor: page.page.nextCursor,
                })),
            )
            .catch(() => setMoreFailed(true))
            .finally(() => setLoadingMore(false));
    }

    return (
        <div className="space-y-default" id={idPrefix}>
            <div className="grid grid-cols-2 gap-compact sm:grid-cols-4">
                <Figure id={`${idPrefix}-subscriptions`} label={t('crm.marketing.audience.subscriptions')} value={audience.subscriptions} />
                <Figure id={`${idPrefix}-outside`} label={t('crm.marketing.audience.outsideSegment')} value={audience.outsideSegment} />
                <Figure id={`${idPrefix}-excluded`} label={t('crm.marketing.audience.excluded')} value={audience.candidates - audience.eligible} />
                <Figure id={`${idPrefix}-eligible`} label={t('crm.marketing.audience.eligible')} value={audience.eligible} />
            </div>
            <p className="text-xs text-content-muted">
                {t('crm.marketing.audience.decidedAt', { when: formatDateTime(audience.decidedAt) })}{' '}
                {t('crm.marketing.audience.byLanguage', { bg: audience.eligibleByLanguage.bg, en: audience.eligibleByLanguage.en })}
            </p>
            {!audienceReconciles(audience) && (
                <InlineNotice variant="warning" id={`${idPrefix}-unreconciled`}>
                    {t('crm.marketing.audience.unreconciled')}
                </InlineNotice>
            )}

            <section className="space-y-tight" aria-labelledby={`${idPrefix}-reasons-title`}>
                <Heading level={3} id={`${idPrefix}-reasons-title`}>
                    {t('crm.marketing.audience.reasonsTitle')}
                </Heading>
                {exclusions.length === 0 ? (
                    <p className="text-sm text-content-muted">{t('crm.marketing.audience.reasonsNone')}</p>
                ) : (
                    <ul className="space-y-tight" id={`${idPrefix}-reasons`}>
                        {exclusions.map((e) => (
                            <li key={e.reason} className="flex items-baseline justify-between gap-default text-sm" data-reason={e.reason}>
                                <span className="text-content-default">{t(`crm.marketing.audience.reason.${e.reason}`)}</span>
                                <span className="tabular-nums text-content-muted">{e.count}</span>
                            </li>
                        ))}
                    </ul>
                )}
                <p className="text-xs text-content-muted">{t('crm.marketing.audience.consentNote')}</p>
            </section>

            <section className="space-y-tight" aria-labelledby={`${idPrefix}-people-title`}>
                <Heading level={3} id={`${idPrefix}-people-title`}>
                    {t('crm.marketing.audience.peopleTitle')}
                </Heading>
                {rows.length === 0 ? (
                    <p className="text-sm text-content-muted">{t('crm.marketing.audience.eligibleNone')}</p>
                ) : (
                    <ul className="divide-y divide-border-subtle" id={`${idPrefix}-people`}>
                        {rows.map((r) => (
                            <li key={r.personId} className="flex flex-wrap items-baseline justify-between gap-x-default gap-y-tight py-2 text-sm">
                                <span className="font-medium text-content-default">{r.fullName}</span>
                                <span className="text-content-muted">
                                    {r.addressHint ?? '—'} · {t(`crm.marketing.language.${r.language}`)} · {formatDate(r.subscribedAt)}
                                </span>
                            </li>
                        ))}
                    </ul>
                )}
                {cursor && (
                    <div className="flex flex-col items-center gap-tight pt-2">
                        <Button variant="secondary" size="sm" onClick={loadMore} disabled={loadingMore} loading={loadingMore} id={`${idPrefix}-more`}>
                            {t('crm.common.loadMore')}
                        </Button>
                        {moreFailed && (
                            <p className="text-xs text-content-error" role="alert">
                                {t('crm.common.loadMoreFailed')}
                            </p>
                        )}
                    </div>
                )}
            </section>
        </div>
    );
}
