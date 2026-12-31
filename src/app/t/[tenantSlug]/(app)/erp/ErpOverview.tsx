'use client';

/**
 * The ERP module's home: what is posted in the company's books, per currency,
 * and the way into the general ledger. A book with nothing posted, or a
 * reader without access to the books, is told so instead of being shown zeros.
 */
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { BookOpen } from 'lucide-react';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import KpiCard from '@/components/ui/KpiCard';
import { MetricCard } from '@/components/ui/MetricCard';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { buttonVariants } from '@/components/ui/button-variants';
import type { ErpOverview as ErpOverviewData } from '@/app-layer/usecases/erp/overview';
import { ledgerAmountText } from '@/lib/erp/ledger-ui';

/** The words for a home with no figures, or null when it has some. */
function emptyKeyOf(overview: ErpOverviewData): 'noBooks' | 'noPeriods' | 'noPostings' | null {
    if (!overview.book) return 'noBooks';
    if (!overview.window) return 'noPeriods';
    return overview.currencies.length === 0 ? 'noPostings' : null;
}

function Figures({ overview }: { overview: ErpOverviewData }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    if (overview.tooLarge) {
        return (
            <InlineNotice variant="warning" id="erp-overview-too-large">
                {t('erp.ledger.tooLarge')}
            </InlineNotice>
        );
    }
    const empty = emptyKeyOf(overview);
    if (empty) {
        return (
            <EmptyState
                icon={BookOpen}
                title={t(`erp.ledger.${empty}`)}
                description={empty === 'noPostings' ? t('erp.overview.noPostingsDesc') : t(`erp.ledger.${empty}Desc`)}
                data-testid="erp-overview-empty"
            />
        );
    }
    return (
        <>
            {overview.currencies.map((c) => (
                <section key={c.currency} className="space-y-default" aria-labelledby={`erp-overview-${c.currency}`}>
                    <Heading level={2} id={`erp-overview-${c.currency}`}>{c.currency}</Heading>
                    <div className="grid grid-cols-1 gap-default sm:grid-cols-2 lg:grid-cols-4">
                        <KpiCard label={t('erp.overview.kpiAccounts')} value={c.accounts} icon={BookOpen} id={`erp-kpi-accounts-${c.currency}`} />
                        <MetricCard eyebrow={t('erp.overview.kpiDebit')} id={`erp-kpi-debit-${c.currency}`}>
                            {ledgerAmountText(c.debit, c.currency, locale)}
                        </MetricCard>
                        <MetricCard eyebrow={t('erp.overview.kpiCredit')} id={`erp-kpi-credit-${c.currency}`}>
                            {ledgerAmountText(c.credit, c.currency, locale)}
                        </MetricCard>
                        <MetricCard eyebrow={t('erp.overview.kpiBalance')} id={`erp-kpi-balance-${c.currency}`}>
                            <StatusBadge variant={c.balanced ? 'success' : 'error'}>
                                {c.balanced ? t('erp.overview.balanced') : t('erp.overview.unbalanced')}
                            </StatusBadge>
                        </MetricCard>
                    </div>
                </section>
            ))}
        </>
    );
}

export function ErpOverview({ overview, tenantSlug }: { overview: ErpOverviewData | null; tenantSlug: string }) {
    const t = useTranslations('modules');
    const book = overview?.book ?? null;
    return (
        <DashboardLayout
            data-testid="erp-overview"
            header={{
                title: t('erp.overview.title'),
                description: book ? t('erp.overview.descriptionOf', { book: `${book.code} · ${book.entityLabel}` }) : t('erp.overview.description'),
                actions: overview ? (
                    <Link href={`/t/${tenantSlug}/erp/ledger`} prefetch={false} className={buttonVariants({ variant: 'secondary' })} id="erp-open-ledger">
                        {t('erp.overview.openLedger')}
                    </Link>
                ) : undefined,
            }}
        >
            {overview ? (
                <>
                    {(overview.window || overview.otherBooks > 0) && (
                        <p className="text-sm text-content-muted" id="erp-overview-scope">
                            {overview.window && t('erp.overview.period', { from: overview.window.from, to: overview.window.to })}{' '}
                            {overview.otherBooks > 0 && t('erp.overview.otherBooks', { count: overview.otherBooks })}
                        </p>
                    )}
                    <Figures overview={overview} />
                </>
            ) : (
                <InlineNotice variant="info" id="erp-overview-forbidden">
                    {t('erp.overview.forbidden')}
                </InlineNotice>
            )}
        </DashboardLayout>
    );
}
