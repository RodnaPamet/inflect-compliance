'use client';

/** On the task of a company paper (Inflect Business P38): which paper it is, what belongs on it and what never does. */
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { InlineNotice } from '@/components/ui/inline-notice';
import { textLinkVariants } from '@/components/ui/typography';
import type { CompanyPaperKey } from '@/lib/company-papers/catalogue';
import { useTenantHref } from '@/lib/tenant-context-provider';

export function CompanyPaperNotice({ paper }: { paper: CompanyPaperKey }) {
    const t = useTranslations('companyPapers');
    const tenantHref = useTenantHref();
    return (
        <InlineNotice variant="info" id="task-company-paper">
            {t('task.notice', { title: t(`papers.${paper}.title`) })}{' '}
            <Link href={tenantHref('/company-papers')} className={textLinkVariants({ tone: 'link' })}>
                {t('task.open')}
            </Link>
        </InlineNotice>
    );
}
