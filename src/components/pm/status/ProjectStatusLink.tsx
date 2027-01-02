'use client';

/**
 * A PM project page's link to its status (Islestone module 7.4a), in the page
 * header's actions beside its other pages, offered only to a reader of
 * analytics (asked on the server). A guest of the project has the reports that were
 * filed, and not the page they are drawn from (`reportsOnly`, 8.4g).
 */
import { useTranslations } from 'next-intl';

import Link from '@/components/pm/links';
import { statusReportsPath } from '@/lib/pm/status/report-types';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { PROJECT_LINK_CLASS } from '../projects/project-link';

export function ProjectStatusLink({ keyPrefix, reportsOnly = false }: { keyPrefix: string; reportsOnly?: boolean }) {
    const tLink = useTranslations('modules.pm.projectStatus');
    const tReports = useTranslations('modules.pm.statusReports');
    const tenantHref = useTenantHref();
    return (
        <Link
            href={tenantHref(reportsOnly ? statusReportsPath(keyPrefix) : `/pm/projects/${encodeURIComponent(keyPrefix)}/status`)}
            className={PROJECT_LINK_CLASS}
        >
            {reportsOnly ? tReports('open') : tLink('open')}
        </Link>
    );
}
