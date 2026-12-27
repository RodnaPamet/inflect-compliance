'use client';

/**
 * The file of one month or year (Inflect Business P19): what is still
 * missing first, then the files prepared, then what the product cannot say
 * yet. While something is missing the panel says so in place of its button;
 * whether this person may prepare a file at all is the server's answer.
 */
import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Skeleton } from '@/components/ui/skeleton';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { SAFT_VALIDATOR_STATUS } from '@/lib/erp/filing/brake';
import type { SaftReadiness } from '@/lib/erp/saft/contract';
import { saftReadinessPath, type SaftPlace } from '@/lib/erp/saft/saft-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { PacketPanel } from '../packets/PacketPanel';
import { useFilingPeriod } from '../use-filing-words';
import { PageBody, Section } from './fields';
import { GapList, WarningList } from './GapList';
import type { SaftViewProps } from './SaftClient';
import { saftReadReason, useSaftRefusal } from './use-saft-send';

export function FileView({
    tenantSlug,
    bookId,
    filterDefs,
    strip,
    header,
    noBook,
    period,
    periodsLoading,
    periodsFailed,
    onGo,
}: SaftViewProps & {
    period: string | null;
    periodsLoading: boolean;
    periodsFailed: ReactNode;
    onGo: (place: Partial<SaftPlace>) => void;
}) {
    const t = useTranslations('modules.erp.saft');
    return (
        <EntityListPage
            header={{ ...header, description: t('file.description') }}
            kpis={strip}
            banner={periodsFailed}
            filters={{ defs: filterDefs }}
            body={
                !bookId ? (
                    noBook
                ) : period ? (
                    <PeriodFile tenantSlug={tenantSlug} bookId={bookId} period={period} onGo={onGo} />
                ) : periodsLoading ? (
                    <Skeleton className="h-40 w-full" />
                ) : periodsFailed ? null : (
                    <EmptyState icon={BulletList} title={t('noPeriods')} description={t('noPeriodsDesc')} />
                )
            }
        />
    );
}

function PeriodFile({ tenantSlug, bookId, period, onGo }: { tenantSlug: string; bookId: string; period: string; onGo: (place: Partial<SaftPlace>) => void }) {
    const t = useTranslations('modules.erp.saft');
    const refusal = useSaftRefusal();
    const words = useFilingPeriod();
    const readiness = useTenantSWR<SaftReadiness>(saftReadinessPath(bookId, period));
    const label = period.length === 4 ? t('period.year', { year: period }) : words(period, true);
    const read = readiness.data ?? null;
    const failed = readiness.error && !read ? refusal(saftReadReason(readiness.error)) : null;
    const gaps = read?.gaps ?? [];
    const warnings = read?.warnings ?? [];
    const blockedNote = failed ? t('file.blockedUnread') : !read ? t('file.blockedReading') : gaps.length > 0 ? t('file.blockedGaps') : undefined;
    return (
        <PageBody>
            <Section id="erp-saft-readiness" title={t('file.readiness', { period: label })} description={gaps.length > 0 ? t('file.gapsDesc') : undefined}>
                {failed ? (
                    <InlineNotice variant="error">{failed}</InlineNotice>
                ) : !read ? (
                    <div role="status" aria-label={t('file.blockedReading')}>
                        <Skeleton className="h-24 w-full" />
                    </div>
                ) : (
                    <div className="space-y-default">
                        {gaps.length > 0 ? (
                            <GapList tenantSlug={tenantSlug} gaps={gaps} onGo={onGo} />
                        ) : (
                            <InlineNotice variant={read.complete ? 'success' : 'info'}>{t(read.complete ? 'file.ready' : 'file.nothingFound')}</InlineNotice>
                        )}
                        {!read.complete && gaps.length > 0 && <InlineNotice variant="info">{t('file.notAll')}</InlineNotice>}
                    </div>
                )}
            </Section>
            {warnings.length > 0 && (
                <Section id="erp-saft-worth-checking" title={t('warnings.title')}>
                    <WarningList warnings={warnings} />
                </Section>
            )}
            <PacketPanel
                tenantSlug={tenantSlug}
                bookId={bookId}
                service="SAF_T"
                periodLabel={period}
                canPrepare={blockedNote === undefined}
                blockedNote={blockedNote}
            />
            <Section id="erp-saft-limits" title={t('file.limits')}>
                <ul className="list-disc space-y-compact pl-5 text-sm text-content-default">
                    {SAFT_VALIDATOR_STATUS !== 'VERIFIED' && <li>{t('file.notConfirmed')}</li>}
                    <li>{t('file.stock')}</li>
                </ul>
            </Section>
        </PageBody>
    );
}
