'use client';

/**
 * The ERP module's dashboard (Inflect Business P01.2). Totals over the
 * synthetic trial balance, and the way into the accounting list.
 */
import { useMemo } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { BookOpen } from 'lucide-react';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import KpiCard from '@/components/ui/KpiCard';
import { MetricCard } from '@/components/ui/MetricCard';
import { StatusBadge } from '@/components/ui/status-badge';
import { buttonVariants } from '@/components/ui/button-variants';
import type { ErpPreviewOverview } from '@/app-layer/usecases/erp/accounting-preview';

export function ErpOverview({ overview, tenantSlug }: { overview: ErpPreviewOverview; tenantSlug: string }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const money = useMemo(() => new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }), [locale]);
    return (
        <DashboardLayout
            data-testid="erp-overview"
            header={{
                title: t('erp.overview.title'),
                description: t('erp.overview.description'),
                meta: <StatusBadge variant="info">{t('preview.badge')}</StatusBadge>,
                actions: (
                    <Link href={`/t/${tenantSlug}/erp/accounting`} prefetch={false} className={buttonVariants({ variant: 'secondary' })} id="erp-open-accounting">
                        {t('erp.overview.openAccounting')}
                    </Link>
                ),
            }}
        >
            <p className="text-sm text-content-muted">{t('preview.notice')}</p>
            <div className="grid grid-cols-1 gap-default sm:grid-cols-2 lg:grid-cols-4">
                <KpiCard label={t('erp.overview.kpiAccounts')} value={overview.accounts} icon={BookOpen} id="erp-kpi-accounts" />
                <MetricCard eyebrow={t('erp.overview.kpiDebit')} id="erp-kpi-debit">
                    {money.format(overview.debitCents / 100)}
                </MetricCard>
                <MetricCard eyebrow={t('erp.overview.kpiCredit')} id="erp-kpi-credit">
                    {money.format(overview.creditCents / 100)}
                </MetricCard>
                <MetricCard eyebrow={t('erp.overview.kpiBalance')} id="erp-kpi-balance">
                    <StatusBadge variant={overview.balanced ? 'success' : 'error'}>
                        {overview.balanced ? t('erp.overview.balanced') : t('erp.overview.unbalanced')}
                    </StatusBadge>
                </MetricCard>
            </div>
        </DashboardLayout>
    );
}
