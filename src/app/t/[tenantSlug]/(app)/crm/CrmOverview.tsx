'use client';

/**
 * The CRM module's dashboard (Inflect Business P01.2). Counts over the
 * synthetic preview, and the way into the accounts list.
 */
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Building2, CircleDot, Handshake, Sparkles } from 'lucide-react';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import KpiCard from '@/components/ui/KpiCard';
import { StatusBadge } from '@/components/ui/status-badge';
import { buttonVariants } from '@/components/ui/button-variants';
import type { CrmPreviewOverview } from '@/app-layer/usecases/crm/accounts-preview';

export function CrmOverview({ overview, tenantSlug }: { overview: CrmPreviewOverview; tenantSlug: string }) {
    const t = useTranslations('modules');
    return (
        <DashboardLayout
            data-testid="crm-overview"
            header={{
                title: t('crm.overview.title'),
                description: t('crm.overview.description'),
                meta: <StatusBadge variant="info">{t('preview.badge')}</StatusBadge>,
                actions: (
                    <Link href={`/t/${tenantSlug}/crm/accounts`} prefetch={false} className={buttonVariants({ variant: 'secondary' })} id="crm-open-accounts">
                        {t('crm.overview.openAccounts')}
                    </Link>
                ),
            }}
        >
            <p className="text-sm text-content-muted">{t('preview.notice')}</p>
            <div className="grid grid-cols-1 gap-default sm:grid-cols-2 lg:grid-cols-4">
                <KpiCard label={t('crm.overview.kpiAccounts')} value={overview.accounts} icon={Building2} id="crm-kpi-accounts" />
                <KpiCard label={t('crm.overview.kpiActive')} value={overview.active} icon={CircleDot} id="crm-kpi-active" />
                <KpiCard label={t('crm.overview.kpiProspects')} value={overview.prospects} icon={Sparkles} id="crm-kpi-prospects" />
                <KpiCard label={t('crm.overview.kpiOpenOpportunities')} value={overview.openOpportunities} icon={Handshake} id="crm-kpi-opportunities" />
            </div>
        </DashboardLayout>
    );
}
