import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { getTenantCtx } from '@/app-layer/context';
import { PageBreadcrumbs } from '@/components/layout/PageBreadcrumbs';
import { BackAffordance } from '@/components/nav/BackAffordance';
import { buttonVariants } from '@/components/ui/button';
import { Heading } from '@/components/ui/typography';
import { mayOpenExternalAuditorsPane } from '@/lib/external-audit/pane-access';

export const dynamic = 'force-dynamic';

/**
 * The retired "auditor accounts" list (#6045, auditor step 16).
 *
 * The list recorded named auditors and gave them nothing; External auditors
 * are now invited from Admin → External auditors, where an invitation carries
 * a grant. Share links are unchanged and stay on each pack's page.
 *
 * Somebody who can open that pane is sent there, and it says the list moved.
 * Anybody else is told where it went rather than sent to a page the admin
 * console would refuse them. The list's tables were dropped in #6046; the
 * audit log labels its historical rows as a removed list entry.
 */
export default async function AuditorsMovedPage({
    params,
}: {
    params: Promise<{ tenantSlug: string }>;
}) {
    const { tenantSlug } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    if (mayOpenExternalAuditorsPane(ctx)) {
        redirect(`/t/${tenantSlug}/admin/external-auditors?moved=auditors`);
    }
    const t = await getTranslations('audits');
    return (
        <div className="space-y-default max-w-prose" data-testid="auditors-moved-notice">
            <BackAffordance />
            <div>
                <PageBreadcrumbs
                    items={[
                        { label: t('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
                        { label: t('crumb.audits'), href: `/t/${tenantSlug}/audits` },
                        { label: t('auditorsMoved.title') },
                    ]}
                    className="mb-1"
                />
                <Heading level={1} id="auditors-moved-heading">{t('auditorsMoved.title')}</Heading>
            </div>
            <p className="text-sm text-content-muted">{t('auditorsMoved.body')}</p>
            <Link href={`/t/${tenantSlug}/audits`} className={buttonVariants({ variant: 'secondary' })} id="auditors-moved-back">
                {t('auditorsMoved.back')}
            </Link>
        </div>
    );
}
