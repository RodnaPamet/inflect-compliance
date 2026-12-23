'use client';

/**
 * The CRM module's home (Inflect Business P03.2b). Every count is read with
 * the caller's own scope, so it never counts a record the caller could not
 * open; the review queue (open leads with no owner) is shown only to a sales
 * manager, never as a zero to anybody else. A finance reviewer is offered the
 * finance queue (P06.3d); nobody else is shown it. Fulfilment is offered its
 * orders (P10.3b).
 *
 * With nothing in CRM yet (no account and no open lead the caller can see),
 * the home offers a first lead to a person who may add one, and the import
 * to one who may import (P12.3c): a workspace that bought CRM alone starts
 * here, with nothing of GRC or Audit to set up first.
 */
import Link from 'next/link';
import { Building2, Inbox, MailQuestion, UserCheck, Handshake, Sparkles } from 'lucide-react';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import KpiCard from '@/components/ui/KpiCard';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { Input } from '@/components/ui/input';
import { InlineNotice } from '@/components/ui/inline-notice';
import type { CrmOverview as CrmOverviewData } from '@/app-layer/usecases/crm/overview';
import { useCrmHref, useCrmT } from './_shared/use-crm-ui';

export function CrmOverview({
    overview,
    managesTeam,
    reviewsFinance,
    readsMarketing,
    fulfils,
    mayCreateLeads,
    mayImport,
}: {
    overview: CrmOverviewData;
    managesTeam: boolean;
    /** Holds `crm.finance_review` as a person: the home links to the finance queue. */
    reviewsFinance: boolean;
    /** A marketer, or a sales manager who reads the stop list (P09.1b). */
    readsMarketing: boolean;
    /** Holds `crm.fulfilment` as a person: the home links to fulfilment's orders. */
    fulfils: boolean;
    /** Holds `crm.leads_manage`: an empty CRM offers the first lead. */
    mayCreateLeads: boolean;
    /** Holds `crm.import`: an empty CRM offers the import. */
    mayImport: boolean;
}) {
    const t = useCrmT();
    const href = useCrmHref();
    const empty = overview.accounts.total === 0 && overview.leads.open === 0;
    return (
        <DashboardLayout
            data-testid="crm-overview"
            header={{
                title: t('crm.overview.title'),
                description: t('crm.overview.description'),
                actions: (
                    <div className="flex flex-wrap gap-compact">
                        <Link href={href('crm/leads?status=OPEN')} prefetch={false} className={buttonVariants({ variant: 'secondary' })} id="crm-open-leads">
                            {t('crm.overview.openLeads')}
                        </Link>
                        <Link href={href('crm/accounts')} prefetch={false} className={buttonVariants({ variant: 'secondary' })} id="crm-open-accounts">
                            {t('crm.overview.openAccounts')}
                        </Link>
                        <Link href={href('crm/reports')} prefetch={false} className={buttonVariants({ variant: 'secondary' })} id="crm-open-reports">
                            {t('crm.overview.openReports')}
                        </Link>
                        {reviewsFinance && (
                            <Link href={href('crm/finance')} prefetch={false} className={buttonVariants({ variant: 'secondary' })} id="crm-open-finance">
                                {t('crm.overview.openFinance')}
                            </Link>
                        )}
                        {fulfils && (
                            <Link href={href('crm/fulfilment')} prefetch={false} className={buttonVariants({ variant: 'secondary' })} id="crm-open-fulfilment">
                                {t('crm.overview.openFulfilment')}
                            </Link>
                        )}
                        {readsMarketing && (
                            <Link href={href('crm/marketing')} prefetch={false} className={buttonVariants({ variant: 'secondary' })} id="crm-open-marketing">
                                {t('crm.overview.openMarketing')}
                            </Link>
                        )}
                    </div>
                ),
            }}
        >
            {empty && (
                <InlineNotice variant="info" title={t('crm.overview.firstTitle')} id="crm-first-steps">
                    <div className="space-y-compact">
                        <p>{mayCreateLeads || mayImport ? t('crm.overview.firstBody') : t('crm.overview.firstBodyView')}</p>
                        {(mayCreateLeads || mayImport) && (
                            <div className="flex flex-wrap gap-compact">
                                {mayCreateLeads && (
                                    <Link href={href('crm/leads?new=1')} prefetch={false} className={buttonVariants({ variant: 'secondary' })} id="crm-first-lead">
                                        {t('crm.overview.firstLead')}
                                    </Link>
                                )}
                                {mayImport && (
                                    <Link href={href('crm/imports')} prefetch={false} className={buttonVariants({ variant: 'secondary' })} id="crm-first-import">
                                        {t('crm.overview.firstImport')}
                                    </Link>
                                )}
                            </div>
                        )}
                    </div>
                </InlineNotice>
            )}
            <form method="get" action={href('crm/search')} className="flex flex-col gap-compact sm:flex-row sm:items-end" role="search">
                <label className="flex-1 space-y-tight text-sm">
                    <span className="text-content-muted">{t('crm.search.label')}</span>
                    <Input id="crm-overview-search" name="q" maxLength={200} placeholder={t('crm.search.placeholder')} autoComplete="off" />
                </label>
                <Button type="submit" variant="secondary" id="crm-overview-search-submit">
                    {t('crm.search.submit')}
                </Button>
            </form>
            <div className="grid grid-cols-1 gap-default sm:grid-cols-2 lg:grid-cols-3">
                <KpiCard label={t('crm.overview.kpiOpenLeads')} value={overview.leads.open} icon={Inbox} id="crm-kpi-open-leads" />
                <KpiCard label={t('crm.overview.kpiMyLeads')} value={overview.leads.mine} icon={UserCheck} id="crm-kpi-my-leads" />
                {managesTeam && overview.leads.unassigned !== null && (
                    <KpiCard label={t('crm.overview.kpiUnassigned')} value={overview.leads.unassigned} icon={MailQuestion} id="crm-kpi-unassigned" />
                )}
                <KpiCard label={t('crm.overview.kpiCustomers')} value={overview.accounts.CUSTOMER} icon={Handshake} id="crm-kpi-customers" />
                <KpiCard label={t('crm.overview.kpiProspects')} value={overview.accounts.PROSPECT} icon={Sparkles} id="crm-kpi-prospects" />
                <KpiCard label={t('crm.overview.kpiAccounts')} value={overview.accounts.total} icon={Building2} id="crm-kpi-accounts" />
            </div>
        </DashboardLayout>
    );
}
