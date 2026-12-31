'use client';

/**
 * A PM project page's link to its checklists (Islestone module A33c; Islestone's
 * `ProjectChecklistsLink.tsx`, its owner decision 479, same licensor), in the page
 * header's actions, offered only to a reader of checklists (asked on the server). A guest
 * of the project has its records, and not the checklists themselves (`recordsOnly`, 8.4g).
 */
import { useTranslations } from 'next-intl';

import Link from '@/components/pm/links';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { PROJECT_LINK_CLASS } from '../projects/project-link';

export function ProjectChecklistsLink({ keyPrefix, recordsOnly = false }: { keyPrefix: string; recordsOnly?: boolean }) {
    const tLink = useTranslations('modules.pm.checklists');
    const tenantHref = useTenantHref();
    return (
        <Link
            href={tenantHref(`/pm/projects/${encodeURIComponent(keyPrefix)}/checklists${recordsOnly ? '/records' : ''}`)}
            className={PROJECT_LINK_CLASS}
        >
            {tLink('open')}
        </Link>
    );
}
